/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IMenuService, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { NewChatInSessionsWindowAction } from '../../../../../workbench/contrib/sessions/browser/chat/newSessionAction.js';
import { NEW_SESSION_ACTION_ID } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { AGENT_HOST_ENABLED_CONTEXT_KEY } from '../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { IAction, Separator } from '../../../../../base/common/actions.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { SessionWorkspacesEnabledContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { EDIT_SESSION_GROUP_COMMAND_ID, NEW_SESSION_GROUP_COMMAND_ID, NEW_SESSION_WORKSPACE_COMMAND_ID, SessionWorkspaceEditorAvailableContext } from '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditorCommands.js';
import { AppearanceCustomizationSettings } from '../../../../../workbench/browser/appearanceCustomization/appearanceCustomizationModel.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IInputOptions, IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IWorkbenchLayoutService } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionsHostLayoutService } from '../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { ARCHIVE_SESSION_COMMAND_ID, RENAME_CHAT_COMMAND_ID, RENAME_SESSION_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SESSIONS_LIST_INBOX_TABS_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { SessionView } from '../../../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { IAgentHostFilterService } from '../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { ISessionsListPresentation, SessionNameKind } from '../../../../../workbench/contrib/sessions/browser/sessionsListPresentation.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChatViewFactory } from '../../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { ISessionHost, SessionHostKind } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatInteractivity, IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionsChatAccessibilityHelp } from '../../../chat/browser/sessionsChatAccessibilityHelp.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { SessionsFlatList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsFlatList.js';
import { SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { GROUPS_SECTION_ID, QUICK_CHATS_SECTION_ID, WORKSPACES_SECTION_ID } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListHelpers.js';
import { createListHarness, createTestSession, TestCommandService, TestSessionsManagementService } from './sessionsListTestUtils.js';
import '../../browser/sessionsActions.js';
import '../../browser/views/sessionsViewActions.js';
import '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditor.contribution.js';
import { ITestSessionWithChat, stubMissingSessionHostsFromSessionsService, stubPaneHost, testGridPane, stubSessionsService } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

class TestQuickInputService extends mock<IQuickInputService>() {
	result: string | undefined;
	options: IInputOptions | undefined;
	calls = 0;
	inputHandler: ((options?: IInputOptions) => Promise<string | undefined>) | undefined;

	override async input(options?: IInputOptions): Promise<string | undefined> {
		this.calls++;
		this.options = options;
		if (this.inputHandler) {
			return this.inputHandler(options);
		}
		return this.result;
	}
}

function dispatchDoubleClick(target: HTMLElement, options: MouseEventInit = {}): MouseEvent {
	target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1, ...options }));
	target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 2, ...options }));
	const doubleClick = new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, detail: 2, ...options });
	target.dispatchEvent(doubleClick);
	return doubleClick;
}

suite('Sessions rename', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('list interaction', () => {
		test('group double-click opens the group editor, falls back to inline rename with the appearance setting, and preserves subgroup creation', async () => {
			const group = { id: 'group', name: 'Group', createdAt: 1 };
			const results = [];
			for (const [appearanceEnabled, editorAvailable] of [[true, true], [true, false], [false, true], [false, false]]) {
				const { session } = createTestSession('Session');
				const harness = createListHarness(disposables, [session], { groups: [group], memberships: new Map([[session.sessionId, group.id]]) });
				(harness.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(AppearanceCustomizationSettings.ENABLED, appearanceEnabled);
				const context = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
				ChatContextKeys.enabled.bindTo(context).set(true);
				SessionWorkspacesEnabledContext.bindTo(context).set(true);
				SessionWorkspaceEditorAvailableContext.bindTo(context).set(editorAvailable);
				harness.instantiationService.stub(IContextKeyService, context);
				const renamed: { groupId: string; name: string }[] = [];
				harness.instantiationService.stub(ISessionGroupsService, 'renameGroup', (groupId: string, name: string) => renamed.push({ groupId, name }));
				const container = harness.createContainer();
				const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
					grouping: () => SessionsGrouping.Date,
					sorting: () => SessionsSorting.Created,
					onSessionOpen: () => { },
				}));
				list.layout(300, 400);
				const header = container.querySelector<HTMLElement>('.session-group')!;
				dispatchDoubleClick(header.querySelector<HTMLElement>('.monaco-toolbar')!);
				const toolbarOpenedEditor = harness.commandService.calls.length > 0;
				const toolbarStartedRename = !!container.querySelector('.session-group-editing input');
				dispatchDoubleClick(header.querySelector<HTMLElement>('.session-section-label')!);
				const input = container.querySelector<HTMLInputElement>('.session-group-editing input');
				const inputValue = input?.value;
				const inputFocused = !!input && mainWindow.document.activeElement === input;
				if (input) {
					dispatchDoubleClick(input);
				}
				const inputSurvivedDoubleClick = !!input && container.querySelector('.session-group-editing input') === input;
				if (input) {
					input.value = ' Renamed ';
					input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
				}
				if (editorAvailable) {
					list.createSubgroup(group.id);
				}
				await timeout(0);
				results.push({
					appearanceEnabled, editorAvailable, toolbarOpenedEditor, toolbarStartedRename, inputValue, inputFocused, inputSurvivedDoubleClick, renamed,
					commands: harness.commandService.calls,
				});
			}

			const newSubgroup = { commandId: NEW_SESSION_GROUP_COMMAND_ID, args: [{ sessionIds: [], parentId: group.id, source: 'sessionsList' }] };
			assert.deepStrictEqual(results, [
				{ appearanceEnabled: true, editorAvailable: true, toolbarOpenedEditor: false, toolbarStartedRename: false, inputValue: undefined, inputFocused: false, inputSurvivedDoubleClick: false, renamed: [], commands: [{ commandId: EDIT_SESSION_GROUP_COMMAND_ID, args: [group.id, 'sessionsList'] }, newSubgroup] },
				{ appearanceEnabled: true, editorAvailable: false, toolbarOpenedEditor: false, toolbarStartedRename: false, inputValue: 'Group', inputFocused: true, inputSurvivedDoubleClick: true, renamed: [{ groupId: group.id, name: 'Renamed' }], commands: [] },
				{ appearanceEnabled: false, editorAvailable: true, toolbarOpenedEditor: false, toolbarStartedRename: false, inputValue: undefined, inputFocused: false, inputSurvivedDoubleClick: false, renamed: [], commands: [{ commandId: EDIT_SESSION_GROUP_COMMAND_ID, args: [group.id, 'sessionsList'] }, newSubgroup] },
				{ appearanceEnabled: false, editorAvailable: false, toolbarOpenedEditor: false, toolbarStartedRename: false, inputValue: undefined, inputFocused: false, inputSurvivedDoubleClick: false, renamed: [], commands: [] },
			]);
		});

		test('title double-click opens once and renames inline', () => {
			const { session } = createTestSession('First');
			const harness = createListHarness(disposables, [session]);
			const openCalls: URI[] = [];
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				compact: () => true,
				onSessionOpen: resource => {
					openCalls.push(resource);
				},
			}));
			list.layout(300, 400);
			const title = container.querySelector<HTMLElement>('.session-item .monaco-highlighted-label');
			assert.ok(title);
			const row = title.closest<HTMLElement>('.monaco-list-row');
			const icon = row?.querySelector<HTMLElement>('.session-icon');
			const titleRow = row?.querySelector<HTMLElement>('.session-title-row');
			assert.ok(row);
			assert.ok(icon);
			assert.ok(titleRow);
			const rowRect = row.getBoundingClientRect();
			const centerInRow = (element: HTMLElement) => {
				const rect = element.getBoundingClientRect();
				return (rect.top + rect.bottom) / 2 - rowRect.top;
			};
			const iconCenter = centerInRow(icon);

			let bubbled = 0;
			container.addEventListener('dblclick', () => bubbled++);
			const doubleClick = dispatchDoubleClick(titleRow);
			const input = container.querySelector<HTMLInputElement>('.session-title-input input');
			assert.ok(input);
			const inputBox = input.closest<HTMLElement>('.monaco-inputbox');
			assert.ok(inputBox);
			const inputValue = input.value;
			const inputFocused = mainWindow.document.activeElement === input;
			const inputStyle = mainWindow.getComputedStyle(input);
			const inputBoxStyle = mainWindow.getComputedStyle(inputBox);
			const inputGeometry = {
				paddingLeft: inputStyle.paddingLeft,
				inputHeight: inputStyle.height,
				inputBoxHeight: inputBoxStyle.height,
			};
			const compactDescription = row.querySelector<HTMLElement>('.session-compact-hover-description');
			const toolbar = row.querySelector<HTMLElement>('.session-title-toolbar');
			assert.ok(compactDescription);
			assert.ok(toolbar);
			row.classList.add('hovered');
			assert.deepStrictEqual({
				titleRowHeight: mainWindow.getComputedStyle(titleRow).height,
				inputAlignedWithIcon: centerInRow(inputBox) === iconCenter,
				compactDescriptionDisplay: mainWindow.getComputedStyle(compactDescription).display,
				hoveredToolbarDisplay: mainWindow.getComputedStyle(toolbar).display,
			}, {
				titleRowHeight: '16px',
				inputAlignedWithIcon: true,
				compactDescriptionDisplay: 'none',
				hoveredToolbarDisplay: 'none',
			});
			row.classList.remove('hovered');
			input.value = ' Renamed ';
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));

			assert.deepStrictEqual({
				openCalls: openCalls.map(resource => resource.toString()),
				inputValue,
				inputFocused,
				inputGeometry,
				renamed: harness.managementService.renamed,
				inputClosed: container.querySelector('.session-title-input input') === null,
				defaultPrevented: doubleClick.defaultPrevented,
				bubbled,
			}, {
				openCalls: [session.resource.toString()],
				inputValue: 'First',
				inputFocused: true,
				inputGeometry: {
					paddingLeft: '0px',
					inputHeight: '20px',
					inputBoxHeight: '22px',
				},
				renamed: [{ session, title: 'Renamed' }],
				inputClosed: true,
				defaultPrevented: true,
				bubbled: 0,
			});
		});

		test('reveals offscreen session and chat rename targets', () => {
			const sessions = Array.from({ length: 20 }, (_, index) => {
				const session = createTestSession(`Session ${index}`).session;
				const timestamp = new Date(index * 1_000);
				return { ...session, createdAt: timestamp, updatedAt: constObservable(timestamp) };
			});
			const chatSessionBase = createTestSession('Session with chat').session;
			const mainChat = chatSessionBase.mainChat.get();
			const peerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///offscreen-peer');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Offscreen peer');
				override readonly updatedAt = constObservable(new Date());
				override readonly status = constObservable(SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: true, canArchive: true, canDelete: true });
			}();
			const chatSession: ISession = {
				...chatSessionBase,
				createdAt: new Date(100_000),
				updatedAt: constObservable(new Date(100_000)),
				chats: constObservable([mainChat, peerChat]),
				mainChat: constObservable(mainChat),
			};
			sessions.push(chatSession);
			const harness = createListHarness(disposables, sessions);
			const container = harness.createContainer(300, 80);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				onChatOpen: () => { },
			}));
			list.layout(300, 80);

			list.reveal(chatSession.resource);
			assert.ok(![...container.querySelectorAll('.monaco-highlighted-label')].some(label => label.textContent === 'Session 0'));
			assert.strictEqual(list.beginRenameSession(sessions[0]), true);
			const sessionInput = container.querySelector<HTMLInputElement>('.session-title-input input');
			assert.ok(sessionInput);
			sessionInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));

			list.reveal(sessions[0].resource);
			assert.strictEqual(container.querySelector('.session-chat-item'), null);
			assert.strictEqual(list.beginRenameChat({ session: chatSession, chat: peerChat }), true);

			assert.deepStrictEqual({
				sessionInputValue: sessionInput.value,
				chatInputValue: container.querySelector<HTMLInputElement>('.session-chat-title-input input')?.value,
			}, {
				sessionInputValue: 'Session 0',
				chatInputValue: 'Offscreen peer',
			});
			container.querySelector<HTMLInputElement>('.session-chat-title-input input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
		});

		test('double-click open completes while inline rename keeps focus', async () => {
			const { session } = createTestSession('First');
			const pendingOpen = new DeferredPromise<void>();
			let openCompleted = false;
			let openInvocation = 0;
			const preserveFocusValues: boolean[] = [];
			const harness = createListHarness(disposables, [session]);
			const container = harness.createContainer();
			const focusTarget = container.appendChild(container.ownerDocument.createElement('button'));
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: async (_resource, preserveFocus) => {
					preserveFocusValues.push(preserveFocus);
					const invocation = ++openInvocation;
					await pendingOpen.p;
					if (invocation !== openInvocation) {
						return;
					}
					openCompleted = true;
					if (!preserveFocus) {
						focusTarget.focus();
					}
				},
			}));
			list.layout(300, 400);
			const titleRow = container.querySelector<HTMLElement>('.session-title-row');
			assert.ok(titleRow);

			dispatchDoubleClick(titleRow);
			const input = container.querySelector<HTMLInputElement>('.session-title-input input');
			assert.ok(input);
			input.value = 'Unfinished draft';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			pendingOpen.complete();
			await pendingOpen.p;

			assert.deepStrictEqual({
				openCompleted,
				preserveFocusValues,
				inputStillOpen: container.querySelector('.session-title-input input') === input,
				inputFocused: mainWindow.document.activeElement === input,
				renamed: harness.managementService.renamed,
			}, {
				openCompleted: true,
				preserveFocusValues: [false, true],
				inputStillOpen: true,
				inputFocused: true,
				renamed: [],
			});
		});

		test('rename is scoped to the unmodified title row, capability-gated, and rebound safely', () => {
			const first = createTestSession('First', { resourceId: 'shared' });
			const harness = createListHarness(disposables, [first.session]);
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(300, 400);

			for (const selector of ['.session-icon', '.session-details-row', '.session-title-toolbar']) {
				const target = container.querySelector<HTMLElement>(`.session-item ${selector}`);
				assert.ok(target);
				dispatchDoubleClick(target);
			}
			const titleRow = container.querySelector<HTMLElement>('.session-item .session-title-row');
			assert.ok(titleRow);
			dispatchDoubleClick(titleRow, { altKey: true });
			assert.strictEqual(container.querySelector('.session-title-input input'), null);

			first.capabilities.set({ supportsMultipleChats: false, supportsRename: false }, undefined);
			const unsupported = dispatchDoubleClick(titleRow);
			assert.strictEqual(unsupported.defaultPrevented, false);
			assert.strictEqual(container.querySelector('.session-title-input input'), null);

			const replacement = createTestSession('Replacement', { resourceId: 'shared' });
			harness.managementService.sessions = [replacement.session];
			list.refresh();
			list.layout(300, 400);
			const replacementTitle = container.querySelector<HTMLElement>('.session-item .monaco-highlighted-label');
			const replacementTitleRow = container.querySelector<HTMLElement>('.session-item .session-title-row');
			assert.ok(replacementTitle);
			assert.ok(replacementTitleRow);
			assert.strictEqual(replacementTitle.textContent, 'Replacement');
			dispatchDoubleClick(replacementTitleRow);

			assert.strictEqual(container.querySelector<HTMLInputElement>('.session-title-input input')?.value, 'Replacement');
		});

		test('inline rename validates blank titles and Escape cancels', () => {
			const { session } = createTestSession('First');
			const harness = createListHarness(disposables, [session]);
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(300, 400);

			assert.strictEqual(list.beginRenameSession(session), true);
			const input = container.querySelector<HTMLInputElement>('.session-title-input input');
			assert.ok(input);
			input.value = '   ';
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			const blankState = {
				inputStillOpen: container.querySelector('.session-title-input input') === input,
				ariaInvalid: input.getAttribute('aria-invalid'),
				validationMessage: mainWindow.document.querySelector('.monaco-inputbox-message')?.textContent,
				renamed: [...harness.managementService.renamed],
			};

			input.value = 'Cancelled';
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));

			assert.deepStrictEqual({
				blankState,
				inputClosed: container.querySelector('.session-title-input input') === null,
				listOwnsFocus: container.contains(mainWindow.document.activeElement),
				renamed: harness.managementService.renamed,
			}, {
				blankState: {
					inputStillOpen: true,
					ariaInvalid: 'true',
					validationMessage: 'Title cannot be empty',
					renamed: [],
				},
				inputClosed: true,
				listOwnsFocus: true,
				renamed: [],
			});
		});

		test('preserves rename drafts, focus, and selection across rerenders and clears removed targets', () => {
			const sessionData = createTestSession('Session');
			const sessionHarness = createListHarness(disposables, [sessionData.session]);
			const sessionContainer = sessionHarness.createContainer();
			const sessionList = sessionHarness.store.add(sessionHarness.instantiationService.createInstance(SessionsList, sessionContainer, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			sessionList.layout(300, 400);
			assert.strictEqual(sessionList.beginRenameSession(sessionData.session), true);
			const sessionInput = sessionContainer.querySelector<HTMLInputElement>('.session-title-input input');
			assert.ok(sessionInput);
			sessionInput.value = 'Session draft';
			sessionInput.setSelectionRange(2, 7, 'forward');
			sessionInput.dispatchEvent(new Event('input', { bubbles: true }));
			sessionList.refresh();
			sessionList.layout(300, 400);
			const rerenderedSessionInput = sessionContainer.querySelector<HTMLInputElement>('.session-title-input input');
			const sessionRerenderState = {
				draft: rerenderedSessionInput?.value,
				inputRecreated: rerenderedSessionInput !== sessionInput,
				focused: mainWindow.document.activeElement === rerenderedSessionInput,
				selectionStart: rerenderedSessionInput?.selectionStart,
				selectionEnd: rerenderedSessionInput?.selectionEnd,
				selectionDirection: rerenderedSessionInput?.selectionDirection,
			};

			sessionHarness.managementService.sessions = [];
			sessionList.refresh();
			sessionHarness.managementService.sessions = [sessionData.session];
			sessionList.refresh();

			const baseSession = createTestSession('Session with chat').session;
			const mainChat = baseSession.mainChat.get();
			const peerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///peer-draft');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Peer chat');
				override readonly updatedAt = constObservable(new Date());
				override readonly status = constObservable(SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: true, canArchive: true, canDelete: true });
			}();
			const chats = observableValue<readonly IChat[]>('renameDraftChats', [mainChat, peerChat]);
			const chatSession: ISession = { ...baseSession, chats, mainChat: constObservable(mainChat) };
			const chatHarness = createListHarness(disposables, [chatSession]);
			const chatContainer = chatHarness.createContainer();
			const chatList = chatHarness.store.add(chatHarness.instantiationService.createInstance(SessionsList, chatContainer, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				onChatOpen: () => { },
			}));
			chatList.layout(300, 400);
			const chatTitle = chatContainer.querySelector<HTMLElement>('.session-chat-title');
			assert.ok(chatTitle);
			dispatchDoubleClick(chatTitle);
			const chatInput = chatContainer.querySelector<HTMLInputElement>('.session-chat-title-input input');
			assert.ok(chatInput);
			chatInput.value = 'Chat draft';
			chatInput.setSelectionRange(1, 5, 'forward');
			chatInput.dispatchEvent(new Event('input', { bubbles: true }));
			chatList.refresh();
			chatList.layout(300, 400);
			const rerenderedChatInput = chatContainer.querySelector<HTMLInputElement>('.session-chat-title-input input');
			const chatRerenderState = {
				draft: rerenderedChatInput?.value,
				inputRecreated: rerenderedChatInput !== chatInput,
				focused: mainWindow.document.activeElement === rerenderedChatInput,
				selectionStart: rerenderedChatInput?.selectionStart,
				selectionEnd: rerenderedChatInput?.selectionEnd,
				selectionDirection: rerenderedChatInput?.selectionDirection,
			};

			chats.set([mainChat], undefined);
			chatList.refresh();
			chats.set([mainChat, peerChat], undefined);
			chatList.refresh();

			assert.deepStrictEqual({
				sessionRerenderState,
				sessionRenameClearedAfterRemoval: sessionContainer.querySelector('.session-title-input input') === null,
				chatRerenderState,
				chatRenameClearedAfterRemoval: chatContainer.querySelector('.session-chat-title-input input') === null,
			}, {
				sessionRerenderState: {
					draft: 'Session draft',
					inputRecreated: true,
					focused: true,
					selectionStart: 2,
					selectionEnd: 7,
					selectionDirection: 'forward',
				},
				sessionRenameClearedAfterRemoval: true,
				chatRerenderState: {
					draft: 'Chat draft',
					inputRecreated: true,
					focused: true,
					selectionStart: 1,
					selectionEnd: 5,
					selectionDirection: 'forward',
				},
				chatRenameClearedAfterRemoval: true,
			});
		});

		test('preserves inline rename focus across Inbox tab rerenders', () => {
			const { session } = createTestSession('Session');
			const harness = createListHarness(disposables, [session], instantiationService => {
				const configuration = instantiationService.get(IConfigurationService) as TestConfigurationService;
				void configuration.setUserConfiguration(SESSIONS_LIST_INBOX_TABS_SETTING, true);
				const contextKeys = disposables.add(new ContextKeyService(configuration));
				instantiationService.stub(IContextKeyService, contextKeys);
				ChatContextKeys.enabled.bindTo(contextKeys).set(true);
			});
			harness.instantiationService.stub(ISessionsListModelService, 'getInboxState', () => undefined);
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Inbox,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(300, 400);
			assert.strictEqual(list.beginRenameSession(session), true);
			const input = container.querySelector<HTMLInputElement>('.session-title-input input');
			assert.ok(input);
			input.value = 'Draft';
			input.setSelectionRange(1, 3);
			input.dispatchEvent(new Event('input', { bubbles: true }));
			list.refresh();
			const rerenderedInput = container.querySelector<HTMLInputElement>('.session-title-input input');
			assert.deepStrictEqual({
				draft: rerenderedInput?.value,
				focused: mainWindow.document.activeElement === rerenderedInput,
				selection: [rerenderedInput?.selectionStart, rerenderedInput?.selectionEnd],
			}, { draft: 'Draft', focused: true, selection: [1, 3] });
		});

		test('chat title double-click renames inline with aligned input text', () => {
			const baseSession = createTestSession('Session').session;
			const mainChat = baseSession.mainChat.get();
			const peerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///peer');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Peer chat');
				override readonly updatedAt = constObservable(new Date());
				override readonly status = constObservable(SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: true, canArchive: true, canDelete: true });
			}();
			const session: ISession = {
				...baseSession,
				chats: constObservable([mainChat, peerChat]),
				mainChat: constObservable(mainChat),
			};
			const harness = createListHarness(disposables, [session]);
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				onChatOpen: () => { },
			}));
			list.layout(300, 400);
			const titleContainer = container.querySelector<HTMLElement>('.session-chat-title');
			assert.ok(titleContainer);

			dispatchDoubleClick(titleContainer);
			const input = container.querySelector<HTMLInputElement>('.session-chat-title-input input');
			assert.ok(input);
			const inputBox = input.closest<HTMLElement>('.monaco-inputbox');
			assert.ok(inputBox);
			const inputStyle = mainWindow.getComputedStyle(input);
			const inputBoxStyle = mainWindow.getComputedStyle(inputBox);
			const inputGeometry = {
				paddingLeft: inputStyle.paddingLeft,
				inputHeight: inputStyle.height,
				inputBoxHeight: inputBoxStyle.height,
			};
			const row = input.closest<HTMLElement>('.monaco-list-row');
			const toolbar = row?.querySelector<HTMLElement>('.session-title-toolbar');
			assert.ok(row && toolbar);
			row.classList.add('hovered');
			const hoveredToolbarDisplay = mainWindow.getComputedStyle(toolbar).display;
			row.classList.remove('hovered');
			input.value = ' Renamed peer ';
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));

			assert.deepStrictEqual({
				inputGeometry,
				hoveredToolbarDisplay,
				renamedChats: harness.managementService.renamedChats,
				inputClosed: container.querySelector('.session-chat-title-input input') === null,
			}, {
				inputGeometry: {
					paddingLeft: '0px',
					inputHeight: '20px',
					inputBoxHeight: '22px',
				},
				hoveredToolbarDisplay: 'none',
				renamedChats: [{ session, chatResource: peerChat.resource, title: 'Renamed peer' }],
				inputClosed: true,
			});
		});

		test('phone layout gives the space reserved for row actions to the rename input', () => {
			const baseSession = createTestSession('Session').session;
			const mainChat = baseSession.mainChat.get();
			const peerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///phone-peer');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Peer chat');
				override readonly updatedAt = constObservable(new Date());
				override readonly status = constObservable(SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: true, canArchive: true, canDelete: true });
			}();
			const session: ISession = {
				...baseSession,
				chats: constObservable([mainChat, peerChat]),
				mainChat: constObservable(mainChat),
			};
			const harness = createListHarness(disposables, [session]);
			const container = harness.createContainer();
			container.classList.add('agent-sessions-workbench', 'phone-layout');
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
				onChatOpen: () => { },
			}));
			list.layout(300, 400);
			const rowLayout = (itemSelector: string, reservedSelector: string) => {
				const item = container.querySelector<HTMLElement>(itemSelector);
				const reserved = item?.querySelector<HTMLElement>(reservedSelector);
				const toolbar = item?.querySelector<HTMLElement>('.session-title-toolbar');
				assert.ok(reserved && toolbar);
				return {
					toolbarDisplay: mainWindow.getComputedStyle(toolbar).display,
					reservedPaddingRight: mainWindow.getComputedStyle(reserved).paddingRight,
				};
			};
			const cancelRename = (inputSelector: string) => container.querySelector<HTMLInputElement>(inputSelector)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));

			const idle = {
				session: rowLayout('.session-item', '.session-main'),
				chat: rowLayout('.session-chat-item', '.session-chat-title-row'),
			};
			assert.strictEqual(list.beginRenameSession(session), true);
			const renamingSession = rowLayout('.session-item.renaming', '.session-main');
			cancelRename('.session-title-input input');
			assert.strictEqual(list.beginRenameChat({ session, chat: peerChat }), true);
			const renamingChat = rowLayout('.session-chat-item.renaming', '.session-chat-title-row');
			cancelRename('.session-chat-title-input input');

			assert.deepStrictEqual({ idle, renamingSession, renamingChat }, {
				idle: {
					session: { toolbarDisplay: 'block', reservedPaddingRight: '96px' },
					chat: { toolbarDisplay: 'block', reservedPaddingRight: '44px' },
				},
				renamingSession: { toolbarDisplay: 'none', reservedPaddingRight: '0px' },
				renamingChat: { toolbarDisplay: 'none', reservedPaddingRight: '0px' },
			});
		});

		test('flat session lists do not request rename', () => {
			const { session } = createTestSession('Flat');
			const harness = createListHarness(disposables, [session]);
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsFlatList, container, {
				showSessionHover: false,
				onSessionOpen: () => { },
			}));
			list.setSessions([session]);
			list.layout(100, 400);
			const title = container.querySelector<HTMLElement>('.session-item .monaco-highlighted-label');
			assert.ok(title);

			dispatchDoubleClick(title);

			assert.strictEqual(container.querySelector('.session-title-input input'), null);
		});

		test('reports the focused session only while the Sessions list owns focus', () => {
			const { session } = createTestSession('Focused');
			const harness = createListHarness(disposables, [session]);
			const container = harness.createContainer();
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, container, {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(300, 400);
			list.reveal(session.resource);

			const beforeFocus = list.getFocusedSessions();
			list.focus();
			const whileFocused = list.getFocusedSessions()?.map(session => session.sessionId);
			const outside = mainWindow.document.createElement('button');
			mainWindow.document.body.appendChild(outside);
			harness.store.add({ dispose: () => outside.remove() });
			outside.focus();

			assert.deepStrictEqual({
				beforeFocus,
				whileFocused,
				afterBlur: list.getFocusedSessions(),
			}, {
				beforeFocus: undefined,
				whileFocused: [session.sessionId],
				afterBlur: undefined,
			});
		});
	});

	suite('list presentation', () => {
		function createPresentationHarness() {
			const baseSession = createTestSession('Session').session;
			const mainChat = baseSession.mainChat.get();
			const peerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///peer');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Peer chat');
				override readonly updatedAt = constObservable(new Date());
				override readonly status = constObservable(SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: true, canArchive: true, canDelete: true });
			}();
			const session: ISession = { ...baseSession, chats: constObservable([mainChat, peerChat]) };
			const group = { id: 'group', name: 'Group', createdAt: 1 };
			const harness = createListHarness(disposables, [session], { groups: [group] });
			const renamedGroups: { groupId: string; name: string }[] = [];
			harness.instantiationService.stub(ISessionGroupsService, 'renameGroup', (groupId: string, name: string) => {
				renamedGroups.push({ groupId, name });
			});
			const pending = new Map<SessionNameKind, (value: string) => void | Promise<void>>();
			const editName: ISessionsListPresentation['editName'] = (kind, _value, _editInline, accept) => {
				pending.set(kind, accept);
				return true;
			};
			harness.instantiationService.stub(ISessionsListPresentation, 'editName', editName);
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(), {
				grouping: () => SessionsGrouping.Date,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(300, 400);
			list.createSubgroup(group.id);
			list.beginRenameGroup(group.id);
			list.beginRenameSession(session);
			list.beginRenameChat({ session, chat: peerChat });

			return {
				list,
				async accept(value: string) {
					assert.deepStrictEqual([...pending.keys()], ['newGroup', 'group', 'session', 'chat']);
					for (const complete of pending.values()) {
						await complete(value);
					}
				},
				snapshot: () => ({
					createdGroups: harness.createdGroups,
					renamedGroups,
					renamedSessions: harness.managementService.renamed.map(({ title }) => title),
					renamedChats: harness.managementService.renamedChats.map(({ title }) => title),
				}),
			};
		}

		for (const { label, input, expected } of [
			{ label: 'trims surrounding whitespace', input: ' \tRenamed title \n ', expected: 'Renamed title' },
			{ label: 'rejects whitespace-only renames and defaults new group names', input: ' \t\n ', expected: undefined },
			{ label: 'rejects empty renames and defaults new group names', input: '', expected: undefined },
		]) {
			test(label, async () => {
				const harness = createPresentationHarness();

				await harness.accept(input);

				assert.deepStrictEqual(harness.snapshot(), {
					createdGroups: [{ name: expected ?? 'New Group', sessionIds: [], parentId: 'group' }],
					renamedGroups: expected ? [{ groupId: 'group', name: expected }] : [],
					renamedSessions: expected ? [expected] : [],
					renamedChats: expected ? [expected] : [],
				});
			});
		}

		test('creates groups, subgroups and groups of sessions in the Group editor where the window has it, also from the New menu that empty space offers', async () => {
			const session = createTestSession('Session').session;
			const group = { id: 'group', name: 'Group', createdAt: 1 };
			// Registered here unless another suite of the run has
			if (!CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID)) {
				disposables.add(registerAction2(NewChatInSessionsWindowAction));
			}
			const harness = createListHarness(disposables, [session], { groups: [group], pinnedSessionIds: new Set([session.sessionId]) });
			const contextKeyService = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
			for (const key of [SessionWorkspaceEditorAvailableContext, ChatContextKeys.enabled, SessionWorkspacesEnabledContext]) {
				key.bindTo(contextKeyService).set(true);
			}
			harness.instantiationService.stub(IContextKeyService, contextKeyService);
			harness.instantiationService.stub(IMenuService, disposables.add(harness.instantiationService.createInstance(MenuService)));
			const inlineEdits: SessionNameKind[] = [];
			harness.instantiationService.stub(ISessionsListPresentation, 'editName', ((kind: SessionNameKind) => { inlineEdits.push(kind); return true; }) as ISessionsListPresentation['editName']);
			const menus: IContextMenuDelegate[] = [];
			harness.instantiationService.stub(IContextMenuService, 'showContextMenu', (delegate: IContextMenuDelegate) => { menus.push(delegate); });
			const errors: unknown[] = [];
			harness.instantiationService.stub(INotificationService, 'error', (error: unknown) => { errors.push(error); });
			// The editor creates the group the user names, unless it fails to open
			let failure: Error | undefined;
			harness.commandService.executeCommand = async <T>(commandId: string, ...args: unknown[]) => {
				harness.commandService.calls.push({ commandId, args });
				if (failure) {
					throw failure;
				}
				return (commandId === NEW_SESSION_GROUP_COMMAND_ID ? { id: 'created', name: 'Named', createdAt: 2 } : undefined) as T;
			};
			let grouping = SessionsGrouping.Date;
			const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(), {
				grouping: () => grouping,
				sorting: () => SessionsSorting.Created,
				onSessionOpen: () => { },
			}));
			list.layout(300, 400);
			const showEmptySpaceMenu = () => {
				const shown = menus.length;
				(list as unknown as { showEmptySpaceContextMenu(anchor: HTMLElement): void }).showEmptySpaceContextMenu(mainWindow.document.body);
				return menus.length > shown ? menus[menus.length - 1].getActions() : [];
			};

			list.createGroupFromSessions([session]);
			list.createSubgroup(group.id);
			const emptySpaceActions = showEmptySpaceMenu();
			await emptySpaceActions.find(action => action.id === NEW_SESSION_WORKSPACE_COMMAND_ID)?.run();
			await emptySpaceActions.find(action => action.id === 'sessions.createGroup')?.run();
			await timeout(0);
			failure = new Error('Could not open the Group editor');
			list.createSubgroup(group.id);
			await timeout(0);
			failure = undefined;
			// Inbox lists no groups, but still offers New Workspace...
			grouping = SessionsGrouping.Inbox;
			const inboxEmptySpace = showEmptySpaceMenu().map(action => action.id === Separator.ID ? '---' : action.label);

			assert.deepStrictEqual({
				commands: harness.commandService.calls.map(({ commandId, args }) => ({ commandId, args })),
				emptySpace: emptySpaceActions.map(action => action.id === Separator.ID ? '---' : action.label),
				inboxEmptySpace,
				errors: errors.map(error => error instanceof Error ? error.message : String(error)),
				inlineEdits,
				createdInline: harness.createdGroups,
				pinChanges: harness.pinChanges,
			}, {
				// The list says it created the groups, for telemetry
				commands: [
					{ commandId: NEW_SESSION_GROUP_COMMAND_ID, args: [{ sessionIds: [session.sessionId], parentId: undefined, source: 'sessionsList' }] },
					{ commandId: NEW_SESSION_GROUP_COMMAND_ID, args: [{ sessionIds: [], parentId: group.id, source: 'sessionsList' }] },
					{ commandId: NEW_SESSION_WORKSPACE_COMMAND_ID, args: [] },
					{ commandId: NEW_SESSION_GROUP_COMMAND_ID, args: [{ sessionIds: [], parentId: undefined, source: 'sessionsList' }] },
					{ commandId: NEW_SESSION_GROUP_COMMAND_ID, args: [{ sessionIds: [], parentId: group.id, source: 'sessionsList' }] },
				],
				emptySpace: ['New Session', 'New Session in Folder...', '---', 'New Workspace...', '---', 'New Group...'],
				inboxEmptySpace: ['New Session', 'New Session in Folder...', '---', 'New Workspace...'],
				// A failure to open the editor is reported, not left unhandled
				errors: ['Could not open the Group editor'],
				inlineEdits: [],
				createdInline: [],
				// Its sessions leave Pinned for the group created
				pinChanges: [{ sessionId: session.sessionId, pinned: false }],
			});
		});

		test('empty space, and the separate navigation\'s New Session row, offer the sessions header\'s New menu, with its items, order and separators, in both sidebar layouts', () => {
			// Registered here unless another suite of the run has
			if (!CommandsRegistry.getCommand(NEW_SESSION_ACTION_ID)) {
				disposables.add(registerAction2(NewChatInSessionsWindowAction));
			}
			const menus = (navigationRowsShown: boolean, editorAvailable = true) => {
				const harness = createListHarness(disposables, [createTestSession('Session').session]);
				const contextKeyService = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
				for (const key of [ChatContextKeys.enabled, SessionWorkspacesEnabledContext, AGENT_HOST_ENABLED_CONTEXT_KEY, IsSessionsWindowContext]) {
					key.bindTo(contextKeyService).set(true);
				}
				SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(editorAvailable);
				harness.instantiationService.stub(IContextKeyService, contextKeyService);
				const menuService = disposables.add(harness.instantiationService.createInstance(MenuService));
				harness.instantiationService.stub(IMenuService, menuService);
				const shown: IContextMenuDelegate[] = [];
				harness.instantiationService.stub(IContextMenuService, 'showContextMenu', (delegate: IContextMenuDelegate) => { shown.push(delegate); });
				const container = harness.createContainer();
				const navigationContainer = mainWindow.document.createElement('div');
				const listContainer = mainWindow.document.createElement('div');
				container.append(navigationContainer, listContainer);
				const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, listContainer, {
					grouping: () => SessionsGrouping.Workspace,
					sorting: () => SessionsSorting.Created,
					showNavigationShortcuts: () => navigationRowsShown,
					navigationContainer: navigationRowsShown ? navigationContainer : undefined,
					onSessionOpen: () => { },
				}));
				(list as unknown as { showEmptySpaceContextMenu(anchor: HTMLElement): void }).showEmptySpaceContextMenu(mainWindow.document.body);
				// The separate navigation list's New Session row stands in for the header's New split button
				list.layout(300, 400);
				Array.from(navigationContainer.querySelectorAll<HTMLElement>('.monaco-list-row'))
					.find(row => row.querySelector('.session-section-label')?.textContent === 'New Session')
					?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
				const labels = (actions: readonly IAction[]) => actions.map(action => action.id === Separator.ID ? '---' : action.label);
				return {
					emptySpace: labels(shown[0]?.getActions() ?? []),
					newSessionRow: shown[1] && labels(shown[1].getActions()),
					newMenu: labels(Separator.join(...menuService.getMenuActions(Menus.SidebarSessionsNew, contextKeyService).map(([, actions]) => getFlatContextMenuActions([['', actions]])))),
				};
			};
			const separate = menus(true);
			const tree = menus(false);
			// Without the Group editor, neither offers a workspace or a group
			const noEditor = menus(true, false);

			assert.deepStrictEqual({
				separate: separate.emptySpace,
				tree: tree.emptySpace,
				noEditor: noEditor.emptySpace,
				sameAsNewMenu: [separate, tree, noEditor].every(({ emptySpace, newMenu }) => emptySpace.join('|') === newMenu.join('|')),
				newSessionRow: { separate: separate.newSessionRow, tree: tree.newSessionRow, noEditor: noEditor.newSessionRow },
			}, {
				separate: ['New Session', 'New Quick Chat', 'New Session in Folder...', '---', 'New Workspace...', '---', 'New Group...'],
				tree: ['New Session', 'New Quick Chat', 'New Session in Folder...', '---', 'New Workspace...', '---', 'New Group...'],
				noEditor: ['New Session', 'New Quick Chat', 'New Session in Folder...'],
				sameAsNewMenu: true,
				// The tree layout has no navigation list; its sessions header shows the New split button instead
				newSessionRow: { separate: separate.emptySpace, tree: undefined, noEditor: noEditor.emptySpace },
			});
		});

		test('the separate Groups and Workspaces headers offer no group or workspace creation in their context menus where the window has the Group editor, whose toolbars do, and the Chats header offers neither a group nor a quick chat', () => {
			const headerMenu = (editorAvailable: boolean, sectionId: string) => {
				const harness = createListHarness(disposables, [createTestSession('Session').session]);
				const contextKeyService = disposables.add(new ContextKeyService(harness.instantiationService.get(IConfigurationService)));
				for (const key of [ChatContextKeys.enabled, SessionWorkspacesEnabledContext, AGENT_HOST_ENABLED_CONTEXT_KEY, IsSessionsWindowContext]) {
					key.bindTo(contextKeyService).set(true);
				}
				SessionWorkspaceEditorAvailableContext.bindTo(contextKeyService).set(editorAvailable);
				harness.instantiationService.stub(IContextKeyService, contextKeyService);
				harness.instantiationService.stub(IMenuService, disposables.add(harness.instantiationService.createInstance(MenuService)));
				const menus: IContextMenuDelegate[] = [];
				harness.instantiationService.stub(IContextMenuService, 'showContextMenu', (delegate: IContextMenuDelegate) => { menus.push(delegate); });
				const list = harness.store.add(harness.instantiationService.createInstance(SessionsList, harness.createContainer(), {
					grouping: () => SessionsGrouping.Workspace,
					sorting: () => SessionsSorting.Created,
					onSessionOpen: () => { },
				}));
				(list as unknown as { showSectionContextMenu(section: { id: string; label: string; sessions: ISession[] }, anchor: HTMLElement): void }).showSectionContextMenu({ id: sectionId, label: sectionId, sessions: [] }, mainWindow.document.body);
				return (menus[0]?.getActions() ?? []).map(action => action.label).filter(label => /Group|Workspace|Quick Chat/.test(label));
			};

			assert.deepStrictEqual({
				editor: { groups: headerMenu(true, GROUPS_SECTION_ID), workspaces: headerMenu(true, WORKSPACES_SECTION_ID), chats: headerMenu(true, QUICK_CHATS_SECTION_ID) },
				// Without the editor, the Groups header's context menu still creates a group inline
				noEditor: { groups: headerMenu(false, GROUPS_SECTION_ID), workspaces: headerMenu(false, WORKSPACES_SECTION_ID), chats: headerMenu(false, QUICK_CHATS_SECTION_ID) },
			}, {
				editor: { groups: [], workspaces: [], chats: [] },
				noEditor: { groups: ['Create Group'], workspaces: ['Create Group'], chats: [] },
			});
		});

		test('ignores prompted names after the list is disposed', async () => {
			const harness = createPresentationHarness();
			harness.list.dispose();

			await harness.accept(' Renamed title ');

			assert.deepStrictEqual(harness.snapshot(), {
				createdGroups: [],
				renamedGroups: [],
				renamedSessions: [],
				renamedChats: [],
			});
		});
	});

	suite('action', () => {
		function createActionHarness(title = 'Existing', supportsRename = true) {
			const instantiationService = disposables.add(new TestInstantiationService());
			const quickInputService = new TestQuickInputService();
			const managementService = new TestSessionsManagementService([]);
			const sessionData = createTestSession(title);
			sessionData.capabilities.set({ supportsMultipleChats: false, supportsRename }, undefined);
			instantiationService.stub(IQuickInputService, quickInputService);
			instantiationService.stub(ISessionsManagementService, managementService);
			const handler = CommandsRegistry.getCommand(RENAME_SESSION_COMMAND_ID)?.handler;
			assert.ok(handler);
			return { handler, instantiationService, quickInputService, managementService, session: sessionData.session };
		}

		test('direct invocation is capability-gated', async () => {
			const harness = createActionHarness('Existing', false);

			await harness.handler(harness.instantiationService, harness.session);

			assert.deepStrictEqual({ inputCalls: harness.quickInputService.calls, renamed: harness.managementService.renamed }, { inputCalls: 0, renamed: [] });
		});

		test('validates input and ignores cancellation, whitespace, and unchanged titles', async () => {
			const cancelled = createActionHarness();
			cancelled.quickInputService.result = undefined;
			await cancelled.handler(cancelled.instantiationService, cancelled.session);

			const whitespace = createActionHarness();
			whitespace.quickInputService.result = '   ';
			await whitespace.handler(whitespace.instantiationService, whitespace.session);
			const validationMessage = await whitespace.quickInputService.options?.validateInput?.('   ');

			const unchanged = createActionHarness();
			unchanged.quickInputService.result = ' Existing ';
			await unchanged.handler(unchanged.instantiationService, unchanged.session);

			assert.deepStrictEqual({
				cancelled: cancelled.managementService.renamed,
				whitespace: whitespace.managementService.renamed,
				validationMessage,
				unchanged: unchanged.managementService.renamed,
			}, {
				cancelled: [],
				whitespace: [],
				validationMessage: 'Title cannot be empty',
				unchanged: [],
			});
		});

		test('trims changed titles and propagates provider errors', async () => {
			const success = createActionHarness();
			success.quickInputService.result = ' New title ';
			await success.handler(success.instantiationService, success.session);

			const failure = createActionHarness();
			failure.quickInputService.result = 'Fails';
			failure.managementService.renameError = new Error('rename failed');

			await assert.rejects(async () => {
				await failure.handler(failure.instantiationService, failure.session);
			}, failure.managementService.renameError);
			assert.deepStrictEqual({
				success: success.managementService.renamed,
				failure: failure.managementService.renamed,
			}, {
				success: [{ session: success.session, title: 'New title' }],
				failure: [{ session: failure.session, title: 'Fails' }],
			});
		});
	});

	suite('chat action', () => {
		function createChatHarness(options: { readonly status?: SessionStatus; readonly canRename?: boolean } = {}) {
			const instantiationService = disposables.add(new TestInstantiationService());
			const quickInputService = new TestQuickInputService();
			const managementService = new TestSessionsManagementService([]);
			const baseSession = createTestSession('Explore Jitter Issue').session;
			const mainChat = baseSession.mainChat.get();
			const peerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///grill-and-plan');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Grill and Plan');
				override readonly status = constObservable(options.status ?? SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: options.canRename ?? true, canArchive: true, canDelete: true });
			}();
			const otherPeerChat = new class extends mock<IChat>() {
				override readonly resource = URI.parse('test-chat:///other-peer');
				override readonly workspace = constObservable(undefined);
				override readonly title = constObservable('Other Peer');
				override readonly status = constObservable(SessionStatus.Completed);
				override readonly description = constObservable(undefined);
				override readonly interactivity = constObservable(ChatInteractivity.Full);
				override readonly isArchived = constObservable(false);
				override readonly isRead = constObservable(true);
				override readonly capabilities = constObservable({ canRename: true, canArchive: true, canDelete: true });
			}();
			const chats = observableValue<readonly IChat[]>('renameChats', [mainChat, peerChat, otherPeerChat]);
			const session: ISession = {
				...baseSession,
				chats,
				mainChat: constObservable(mainChat),
			};
			const activeChat = observableValue<IChat>('renameActiveChat', peerChat);
			const focusedChat = observableValue<IChat | undefined>('renameFocusedChat', peerChat);
			const activeSession = upcastPartial<ITestSessionWithChat>({
				...session,
				activeChat,
			});
			instantiationService.stub(IQuickInputService, quickInputService);
			instantiationService.stub(ISessionsManagementService, managementService);
			stubSessionsService(instantiationService, new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable<ITestSessionWithChat | undefined>(activeSession);
			}());
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override getFocusedSessionView(): SessionView {
					return upcastPartial<SessionView>({ getSession: () => activeSession, getFocusedChat: () => focusedChat.get() });
				}
			}());
			instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
				override getViewWithId() { return null; }
			}());
			instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() {
				override readonly extUri = extUri;
			}());
			const handler = CommandsRegistry.getCommand(RENAME_CHAT_COMMAND_ID)?.handler;
			assert.ok(handler);
			return { handler, instantiationService, quickInputService, managementService, session, activeSession, mainChat, peerChat, otherPeerChat, activeChat, focusedChat, chats };
		}

		test('renames the exact peer chat with the peer title as the prompt value', async () => {
			const harness = createChatHarness();
			harness.quickInputService.result = ' Renamed Peer ';

			await harness.handler(harness.instantiationService, { session: harness.session, chat: harness.peerChat });

			assert.deepStrictEqual({
				inputValue: harness.quickInputService.options?.value,
				inputPrompt: harness.quickInputService.options?.prompt,
				renamedSessions: harness.managementService.renamed,
				renamedChats: harness.managementService.renamedChats,
			}, {
				inputValue: 'Grill and Plan',
				inputPrompt: 'New chat title',
				renamedSessions: [],
				renamedChats: [{ session: harness.session, chatResource: harness.peerChat.resource, title: 'Renamed Peer' }],
			});
		});

		test('rejects main, unsupported, untitled, cancelled, blank, and unchanged chat renames', async () => {
			const main = createChatHarness();
			await main.handler(main.instantiationService, { session: main.session, chat: main.mainChat });

			const unsupported = createChatHarness({ canRename: false });
			await unsupported.handler(unsupported.instantiationService, { session: unsupported.session, chat: unsupported.peerChat });

			const untitled = createChatHarness({ status: SessionStatus.Untitled });
			await untitled.handler(untitled.instantiationService, { session: untitled.session, chat: untitled.peerChat });

			const cancelled = createChatHarness();
			cancelled.quickInputService.result = undefined;
			await cancelled.handler(cancelled.instantiationService, { session: cancelled.session, chat: cancelled.peerChat });

			const blank = createChatHarness();
			blank.quickInputService.result = '   ';
			await blank.handler(blank.instantiationService, { session: blank.session, chat: blank.peerChat });

			const unchanged = createChatHarness();
			unchanged.quickInputService.result = ' Grill and Plan ';
			await unchanged.handler(unchanged.instantiationService, { session: unchanged.session, chat: unchanged.peerChat });

			assert.deepStrictEqual({
				inputCalls: {
					main: main.quickInputService.calls,
					unsupported: unsupported.quickInputService.calls,
					untitled: untitled.quickInputService.calls,
					cancelled: cancelled.quickInputService.calls,
					blank: blank.quickInputService.calls,
					unchanged: unchanged.quickInputService.calls,
				},
				renamedChatCounts: [
					main,
					unsupported,
					untitled,
					cancelled,
					blank,
					unchanged,
				].map(harness => harness.managementService.renamedChats.length),
			}, {
				inputCalls: {
					main: 0,
					unsupported: 0,
					untitled: 0,
					cancelled: 1,
					blank: 1,
					unchanged: 1,
				},
				renamedChatCounts: [0, 0, 0, 0, 0, 0],
			});
		});

		test('captures the peer target and fails closed if it disappears while Quick Input is open', async () => {
			const harness = createChatHarness();
			const input = new DeferredPromise<string | undefined>();
			harness.quickInputService.inputHandler = async () => input.p;

			const rename = harness.handler(harness.instantiationService, { session: harness.session, chat: harness.peerChat });
			harness.chats.set([harness.mainChat], undefined);
			input.complete('Renamed Peer');
			await rename;

			assert.deepStrictEqual(harness.managementService.renamedChats, []);
		});

		test('uses and captures the focused group chat while the session active chat is stale', async () => {
			const harness = createChatHarness();
			const input = new DeferredPromise<string | undefined>();
			harness.quickInputService.inputHandler = async () => input.p;
			harness.activeChat.set(harness.mainChat, undefined);

			const rename = harness.handler(harness.instantiationService);
			harness.focusedChat.set(harness.otherPeerChat, undefined);
			input.complete('Renamed Peer');
			await rename;

			assert.deepStrictEqual(harness.managementService.renamedChats, [{
				session: harness.activeSession,
				chatResource: harness.peerChat.resource,
				title: 'Renamed Peer',
			}]);
		});

		test('propagates provider errors', async () => {
			const harness = createChatHarness();
			harness.quickInputService.result = 'Renamed Peer';
			harness.managementService.renameChatError = new Error('rename chat failed');

			await assert.rejects(
				async () => {
					await harness.handler(harness.instantiationService, { session: harness.session, chat: harness.peerChat });
				},
				harness.managementService.renameChatError,
			);
		});
	});

	suite('session header action', () => {
		function createHeaderHarness(inlineRename: boolean | undefined) {
			const instantiationService = disposables.add(new TestInstantiationService());
			const commandService = new TestCommandService();
			const sessionData = createTestSession('Existing');
			const session = upcastPartial<ITestSessionWithChat>({ ...sessionData.session });
			let inlineRenameCalls = 0;
			instantiationService.stub(ICommandService, commandService);
			// The view of the pane that shows the session: the grid's active pane.
			const viewHost = upcastPartial<ISessionHost>({ kind: SessionHostKind.Pane });
			stubSessionsService(instantiationService, new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable<ITestSessionWithChat | undefined>(session);
				override getPaneOfHost(host: ISessionHost) { return host === viewHost ? testGridPane(session) : undefined; }
			});
			stubMissingSessionHostsFromSessionsService(instantiationService);
			const view = upcastPartial<SessionView>({
				host: viewHost,
				getSession: () => session,
				startTitleEditing: () => {
					inlineRenameCalls++;
					return inlineRename ?? false;
				},
			});
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override getActiveSessionView() { return view; }
			});
			// The arguments of the header's menu: of a pane of the grid, or, for a session no pane of the grid shows, of a header
			// elsewhere, such as a chat editor's.
			const menuArgs = stubPaneHost(instantiationService, inlineRename === undefined ? { grid: false, session } : { grid: true, session, view });
			const handler = CommandsRegistry.getCommand('sessions.sessionHeader.rename')?.handler;
			assert.ok(handler);
			return { handler, instantiationService, commandService, session, menuArgs, inlineRenameCalls: () => inlineRenameCalls };
		}

		test('renames inline in the header and only prompts when that is not possible', async () => {
			const inline = createHeaderHarness(true);
			await inline.handler(inline.instantiationService, ...inline.menuArgs);

			// The header cannot show the title (e.g. the chat tabs row replaced it).
			const headerUnavailable = createHeaderHarness(false);
			await headerUnavailable.handler(headerUnavailable.instantiationService, ...headerUnavailable.menuArgs);

			// The session is not shown in the sessions part at all.
			const noView = createHeaderHarness(undefined);
			await noView.handler(noView.instantiationService, ...noView.menuArgs);

			const withoutSession = createHeaderHarness(true);
			await withoutSession.handler(withoutSession.instantiationService, undefined);

			assert.deepStrictEqual({
				inline: { calls: inline.inlineRenameCalls(), prompts: inline.commandService.calls },
				headerUnavailable: { calls: headerUnavailable.inlineRenameCalls(), prompts: headerUnavailable.commandService.calls },
				noView: { calls: noView.inlineRenameCalls(), prompts: noView.commandService.calls },
				withoutSession: { calls: withoutSession.inlineRenameCalls(), prompts: withoutSession.commandService.calls },
			}, {
				inline: { calls: 1, prompts: [] },
				headerUnavailable: { calls: 1, prompts: [{ commandId: RENAME_SESSION_COMMAND_ID, args: [headerUnavailable.session] }] },
				noView: { calls: 0, prompts: [{ commandId: RENAME_SESSION_COMMAND_ID, args: [noView.session] }] },
				withoutSession: { calls: 1, prompts: [] },
			});
		});
	});

	suite('accessibility help', () => {
		function createHelpProvider(origin: HTMLElement, removeOrigin = false, phoneLayout = false) {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IEnvironmentService, { isBuilt: true, isExtensionDevelopment: false });
			instantiationService.stub(IChatEntitlementService, { sentiment: { hidden: false } });
			instantiationService.stub(ITelemetryService, NullTelemetryService);
			instantiationService.stub(IChatViewFactory, { newSessionInput: undefined });
			instantiationService.stub(IAccessibilityService, { isScreenReaderOptimized: () => false });
			let fallbackFocusCount = 0;
			const fallbackView = new class extends mock<SessionView>() {
				override focus(): void { fallbackFocusCount++; }
			};
			const activeSession = new class extends mock<ITestSessionWithChat>() {
				override readonly sessionId = 'active';
			};
			instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() {
				override getSessionView() { return fallbackView; }
				override getActiveSessionView() { return fallbackView; }
			});
			stubSessionsService(instantiationService, new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable<ITestSessionWithChat | undefined>(activeSession);
			});
			stubMissingSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(IAgentHostFilterService, { selectedHost: undefined });
			const configurationService = new TestConfigurationService();
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(IContextKeyService, disposables.add(new ContextKeyService(configurationService)));
			const mainContainer = mainWindow.document.createElement('div');
			mainContainer.classList.toggle('phone-layout', phoneLayout);
			instantiationService.stub(IWorkbenchLayoutService, { mainContainer });
			instantiationService.stub(ISessionsHostLayoutService, {});

			mainWindow.document.body.appendChild(origin);
			disposables.add({ dispose: () => origin.remove() });
			origin.focus();
			const provider = disposables.add(new SessionsChatAccessibilityHelp().getProvider(instantiationService));
			if (removeOrigin) {
				origin.remove();
			}
			return { provider, fallbackFocusCount: () => fallbackFocusCount };
		}

		test('documents session management shortcuts and restores originating focus', () => {
			const origin = mainWindow.document.createElement('button');
			const { provider, fallbackFocusCount } = createHelpProvider(origin);

			const content = provider.provideContent();
			provider.onClose();

			assert.deepStrictEqual({
				sessionRename: content.split('\n').find(line => line.startsWith('Focus a session row and invoke Rename')),
				chatRename: content.split('\n').find(line => line.startsWith('Focus a non-main chat tab or nested row')),
				hasArchiveKeybinding: content.includes(`<keybinding:${ARCHIVE_SESSION_COMMAND_ID}>`),
				hasGlobalArchivedFilter: content.includes('Sessions list Filter menu') && content.includes('archived sessions and nested chats') && content.includes('A check mark means archived content is shown'),
				hasPermanentDelete: content.includes('open its context menu and choose Delete'),
				activeElement: mainWindow.document.activeElement,
				fallbackFocusCount: fallbackFocusCount(),
			}, {
				sessionRename: `Focus a session row and invoke Rename<keybinding:${RENAME_SESSION_COMMAND_ID}>, or choose Rename in its context menu. Enter confirms the new title; Escape cancels. From chat input or transcript, Rename edits the header or opens a prompt.`,
				chatRename: `Focus a non-main chat tab or nested row and invoke Rename<keybinding:${RENAME_CHAT_COMMAND_ID}>. Enter confirms the new title; Escape cancels.`,
				hasArchiveKeybinding: true,
				hasGlobalArchivedFilter: true,
				hasPermanentDelete: true,
				activeElement: origin,
				fallbackFocusCount: 0,
			});
		});

		test('omits the desktop customization focus command on phones', () => {
			const origin = mainWindow.document.createElement('button');
			const { provider } = createHelpProvider(origin, false, true);
			assert.strictEqual(provider.provideContent().includes('Focus Chat Customizations in the left sidebar'), false);
		});

		test('falls back to the active session when the originating element is gone', () => {
			const origin = mainWindow.document.createElement('button');
			const { provider, fallbackFocusCount } = createHelpProvider(origin, true);

			provider.onClose();

			assert.strictEqual(fallbackFocusCount(), 1);
		});
	});
});
