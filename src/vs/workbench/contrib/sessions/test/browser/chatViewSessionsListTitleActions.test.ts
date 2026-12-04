/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { registerSessionsListActions } from '../../browser/views/sessionsListActions.js';
import { SWITCH_SESSIONS_LIST_VIEW_COMMAND_ID } from '../../browser/views/sessionsListViewPicker.js';
import { Menus } from '../../browser/menus.js';
import { SessionsGrouping } from '../../browser/views/sessionsListCommon.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ChatEntitlementContextKeys } from '../../../../services/chat/common/chatEntitlementService.js';
import { bindSessionsViewGroupings, ChatViewSessionsListContext, EditorWindowSessionsContext, EditorWindowSessionsViewOffersInboxContext, SessionsView, SessionsViewGroupingContext } from '../../browser/views/sessionsView.js';
import { IsPhoneLayoutContext, SessionWorkspacesEnabledContext } from '../../common/contextkeys.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { EDITOR_WINDOW_SESSIONS_GROUPINGS } from '../../browser/agentsView/editorWindowSessionsList.js';
import { SESSIONS_LIST_INBOX_ENABLED_SETTING } from '../../common/sessionConfig.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';

suite('Chat view sessions list title actions', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('the actions of the sessions header are contributed to the Chat view title while the sessions list is shown', () => {
		const store = registerSessionsListActions();
		try {
			const describe = (id: MenuId) => MenuRegistry.getMenuItems(id).filter(isIMenuItem).map(item => item.command.id);
			const header = describe(Menus.SidebarSessionsHeader);
			const titleItems = MenuRegistry.getMenuItems(MenuId.ViewTitle).filter(item => item.when?.serialize().includes('chatViewSessionsList'));
			const title = titleItems.map(item => isIMenuItem(item) ? item.command.id : item.submenu.id);
			assert.deepStrictEqual({
				find: title.includes('sessionsViewPane.find'),
				compact: title.includes('sessionsViewPane.toggleCompact'),
				collapse: title.includes('sessionsViewPane.collapseAllGroups'),
				filter: title.includes(Menus.SessionsViewFilter.id),
				onlyForChatView: titleItems.every(item => item.when?.serialize().includes(`view == 'workbench.panel.chat.view.copilot'`)),
				gatedOnAiAndVisibleList: titleItems.every(item => {
					const when = item.when?.serialize() ?? '';
					return when.includes('chatIsEnabled') && when.includes('agentSessionsViewerVisible');
				}),
				headerKept: header.includes('sessionsViewPane.find'),
			}, { find: true, compact: true, collapse: true, filter: true, onlyForChatView: true, gatedOnAiAndVisibleList: true, headerKept: true });
		} finally {
			store.dispose();
		}
	});

	test('the Chat view title offers Toggle Inbox only with the Inbox setting on, in the sessions list, while AI is visible', () => {
		const store = registerSessionsListActions();
		try {
			const item = MenuRegistry.getMenuItems(MenuId.ViewTitle).filter(isIMenuItem).find(item => item.command.id === 'sessionsViewPane.inboxMode' && item.when?.serialize().includes('chatViewSessionsList'));
			const shows = ({ setting = true, list = true, aiEnabled = true, setupHidden = false, offered = [...EDITOR_WINDOW_SESSIONS_GROUPINGS.offered, SessionsGrouping.Inbox] }: { setting?: boolean; list?: boolean; aiEnabled?: boolean; setupHidden?: boolean; offered?: readonly SessionsGrouping[] }) => {
				const configurationService = new TestConfigurationService({ [SESSIONS_LIST_INBOX_ENABLED_SETTING]: setting });
				const contextKeyService = new ContextKeyService(configurationService);
				try {
					contextKeyService.createKey('view', 'workbench.panel.chat.view.copilot');
					ChatViewSessionsListContext.bindTo(contextKeyService).set(list);
					ChatContextKeys.enabled.bindTo(contextKeyService).set(aiEnabled);
					ChatContextKeys.agentSessionsViewerVisible.bindTo(contextKeyService).set(true);
					ChatEntitlementContextKeys.Setup.hidden.bindTo(contextKeyService).set(setupHidden);
					bindSessionsViewGroupings(contextKeyService, offered);
					return contextKeyService.contextMatchesRules(item?.when);
				} finally {
					contextKeyService.dispose();
				}
			};
			assert.deepStrictEqual({
				on: shows({}),
				settingOff: shows({ setting: false }),
				oldChatList: shows({ list: false }),
				aiDisabled: shows({ aiEnabled: false }),
				aiHidden: shows({ setupHidden: true }),
				notOffered: shows({ offered: EDITOR_WINDOW_SESSIONS_GROUPINGS.offered }),
			}, { on: true, settingOff: false, oldChatList: false, aiDisabled: false, aiHidden: false, notOffered: false });
		} finally {
			store.dispose();
		}
	});

	test('the Chat view title offers Separate Groups and Workspaces next to Compact View only while grouped by workspace with workspaces and AI enabled', () => {
		const store = registerSessionsListActions();
		try {
			const menuService = disposables.add(new MenuService(NullCommandService, new MockKeybindingService(), disposables.add(new InMemoryStorageService())));
			const offered = ({ grouping = SessionsGrouping.Workspace, workspaces = true, aiEnabled = true, phone = false, list = true }: { grouping?: SessionsGrouping; workspaces?: boolean; aiEnabled?: boolean; phone?: boolean; list?: boolean }) => {
				const contextKeyService = new ContextKeyService(new TestConfigurationService());
				try {
					contextKeyService.createKey('view', 'workbench.panel.chat.view.copilot');
					ChatViewSessionsListContext.bindTo(contextKeyService).set(list);
					ChatContextKeys.enabled.bindTo(contextKeyService).set(aiEnabled);
					ChatContextKeys.agentSessionsViewerVisible.bindTo(contextKeyService).set(true);
					SessionsViewGroupingContext.bindTo(contextKeyService).set(grouping);
					SessionWorkspacesEnabledContext.bindTo(contextKeyService).set(workspaces);
					IsPhoneLayoutContext.bindTo(contextKeyService).set(phone);
					return menuService.getMenuActions(MenuId.ViewTitle, contextKeyService)
						.find(([group]) => group === '1_view')?.[1].map(action => action.id) ?? [];
				} finally {
					contextKeyService.dispose();
				}
			};
			assert.deepStrictEqual({
				byWorkspace: offered({}),
				byTime: offered({ grouping: SessionsGrouping.Date }),
				workspacesOff: offered({ workspaces: false }),
				aiDisabled: offered({ aiEnabled: false }),
				phone: offered({ phone: true }),
				oldChatList: offered({ list: false }),
			}, {
				byWorkspace: ['sessionsViewPane.toggleCompact', 'sessionsViewPane.toggleSeparateGroupsAndWorkspaces', 'sessionsViewPane.collapseAllGroups'],
				byTime: ['sessionsViewPane.toggleCompact', 'sessionsViewPane.collapseAllGroups'],
				workspacesOff: ['sessionsViewPane.toggleCompact', 'sessionsViewPane.collapseAllGroups'],
				aiDisabled: [],
				phone: ['sessionsViewPane.collapseAllGroups'],
				oldChatList: [],
			});
		} finally {
			store.dispose();
		}
	});

	test('the Sessions header and the Chat view title offer the dropdown of saved views first, before New, while AI is enabled', () => {
		const store = registerSessionsListActions();
		try {
			const menuService = disposables.add(new MenuService(NullCommandService, new MockKeybindingService(), disposables.add(new InMemoryStorageService())));
			const shows = (menu: MenuId, aiEnabled = true) => {
				const contextKeyService = new ContextKeyService(new TestConfigurationService());
				try {
					contextKeyService.createKey('view', 'workbench.panel.chat.view.copilot');
					ChatViewSessionsListContext.bindTo(contextKeyService).set(true);
					ChatContextKeys.enabled.bindTo(contextKeyService).set(aiEnabled);
					ChatContextKeys.agentSessionsViewerVisible.bindTo(contextKeyService).set(true);
					const navigation = menuService.getMenuActions(menu, contextKeyService).find(([group]) => group === 'navigation')?.[1] ?? [];
					const index = navigation.findIndex(action => action.id === SWITCH_SESSIONS_LIST_VIEW_COMMAND_ID);
					return index === 0 ? 'first' : index > 0 ? 'later' : 'hidden';
				} finally {
					contextKeyService.dispose();
				}
			};
			assert.deepStrictEqual({
				header: { aiEnabled: shows(Menus.SidebarSessionsHeader), aiDisabled: shows(Menus.SidebarSessionsHeader, false) },
				chatViewTitle: { aiEnabled: shows(MenuId.ViewTitle), aiDisabled: shows(MenuId.ViewTitle, false) },
			}, {
				header: { aiEnabled: 'first', aiDisabled: 'hidden' },
				chatViewTitle: { aiEnabled: 'first', aiDisabled: 'hidden' },
			});
		} finally {
			store.dispose();
		}
	});

	test('Toggle Inbox from the Command Palette toggles the list of the window that offers Inbox: the Agents window\'s view, else the one the Chat view embeds, and an editor window offers it only once that list is there', () => {
		const store = registerSessionsListActions();
		try {
			const toggled: string[] = [];
			const view = (name: string, offersInbox: boolean) => upcastPartial<SessionsView>({
				offersGrouping: grouping => offersInbox || grouping !== SessionsGrouping.Inbox,
				toggleInbox: () => { toggled.push(name); return true; },
				isInboxToggleFocused: () => false, isHeaderInTitle: false, grouping: SessionsGrouping.Inbox,
			});
			const run = (registered: SessionsView | null, embedded: SessionsView | undefined) => CommandsRegistry.getCommand('sessionsViewPane.inboxMode')!.handler(upcastPartial<ServicesAccessor>({
				get: <T>(id: unknown): T => (id === IViewsService ? { getViewWithId: () => registered } : { getEmbeddedView: () => embedded }) as T,
			}));
			// The Agents window; an editor window, whose Agents view does not offer Inbox; and one whose Chat view has no list yet
			run(view('agents', true), undefined);
			run(view('editor agents', false), view('chat', true));
			run(view('editor agents', false), undefined);

			const precondition = MenuRegistry.getCommand('sessionsViewPane.inboxMode')?.precondition;
			const enabled = (window: 'agents' | 'editor', chatListOffersInbox: boolean) => {
				const contextKeyService = new ContextKeyService(new TestConfigurationService({ [SESSIONS_LIST_INBOX_ENABLED_SETTING]: true }));
				try {
					(window === 'agents' ? IsSessionsWindowContext : EditorWindowSessionsContext).bindTo(contextKeyService).set(true);
					EditorWindowSessionsViewOffersInboxContext.bindTo(contextKeyService).set(chatListOffersInbox);
					ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
					return contextKeyService.contextMatchesRules(precondition);
				} finally {
					contextKeyService.dispose();
				}
			};

			assert.deepStrictEqual({
				toggled,
				enabled: { agents: enabled('agents', false), editorBeforeChatList: enabled('editor', false), editorWithChatList: enabled('editor', true) },
			}, {
				toggled: ['agents', 'chat'],
				enabled: { agents: true, editorBeforeChatList: false, editorWithChatList: true },
			});
		} finally {
			store.dispose();
		}
	});
});

suite('Chat view sessions list focus', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('focus that Toggle Inbox in the title loses as it goes moves to the toggle that replaces it, else to the list, unless it went elsewhere or the view went too', async () => {
		const handOver = Reflect.get(SessionsView.prototype, 'handOverInboxToggleFocus') as (this: object) => void;
		const elsewhere = mainWindow.document.body.appendChild(mainWindow.document.createElement('button'));
		try {
			const lost = async ({ toggleShown = false, moveFocusElsewhere = false, viewDisposed = false }) => {
				const focused: string[] = [];
				(mainWindow.document.activeElement as HTMLElement | null)?.blur();
				handOver.call({
					inboxToggles: new Set([{ isShown: () => toggleShown, focus: () => focused.push('toggle') }]),
					_store: { isDisposed: viewDisposed },
					isBodyVisible: () => true,
					sessionsControl: { focus: () => focused.push('list') },
				});
				if (moveFocusElsewhere) {
					elsewhere.focus();
				}
				await Promise.resolve();
				return focused.join() || 'none';
			};
			assert.deepStrictEqual({
				replacementToggle: await lost({ toggleShown: true }),
				noToggle: await lost({}),
				focusMovedElsewhere: await lost({ toggleShown: true, moveFocusElsewhere: true }),
				viewGone: await lost({ viewDisposed: true }),
			}, { replacementToggle: 'toggle', noToggle: 'list', focusMovedElsewhere: 'none', viewGone: 'none' });
		} finally {
			elsewhere.remove();
		}
	});
});
