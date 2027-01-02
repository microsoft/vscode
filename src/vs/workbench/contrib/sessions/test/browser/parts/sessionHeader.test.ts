/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener, EventType } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IMenu, IMenuService, MenuId, MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { LocalSelectionTransfer } from '../../../../../../platform/dnd/browser/dnd.js';
import { DraggedSessionIdentifier, getSessionChatDragData, registerSessionChatDragEndHandler, SessionsDataTransfers } from '../../../browser/dnd.js';
import { DraggedEditorIdentifier } from '../../../../../browser/dnd.js';
import { IEditorIdentifier } from '../../../../../common/editor.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { ToggleMenuAction } from '../../../../../../base/browser/ui/toolbar/toolbar.js';
import { ChatHeader } from '../../../browser/parts/chatHeader.js';
import { SessionHeader } from '../../../browser/parts/sessionHeader.js';
import { SessionHeaderBar } from '../../../browser/parts/sessionHeaderBar.js';
import { AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID, CLOSE_CHAT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { SessionHeaderTargetsChatContext, SessionToolbarShowsSessionContext } from '../../../common/contextkeys.js';
import { ISessionsListModelService } from '../../../browser/sessionsListModelService.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { ChatOriginKind, IChat, ISession, ISessionCapabilities, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { LegacyFakePaneState, testPaneContentOf } from '../sessionHostTestUtils.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionHost, isSessionHostCommandContext } from '../../../../../services/sessions/browser/sessionHost.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { ChatConfiguration, ChatResponseStats } from '../../../../chat/common/constants.js';
import { IChatModel, IChatRequestModel, IChatResponseModel } from '../../../../chat/common/model/chatModel.js';
import { MockChatService } from '../../../../chat/test/common/chatService/mockChatService.js';
import '../../../browser/parts/media/chatCompositeBar.css';

function createHarness(disposables: Pick<DisposableStore, 'add'>, capabilities: ISessionCapabilities = { supportsMultipleChats: false }, mainChatStatus = SessionStatus.Completed) {
	const store = disposables.add(new DisposableStore());
	const instantiationService = workbenchInstantiationService(undefined, store);
	// The pane the header is in, whose command context its menus pass.
	instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>({ commandContext: { sessionHostId: 'test-pane' } }));
	const closedSessions: string[] = [];

	instantiationService.stub(IAccessibilityService, new class extends mock<IAccessibilityService>() {
		override readonly onDidChangeScreenReaderOptimized = Event.None;
		override readonly onDidChangeReducedMotion = Event.None;
		override isScreenReaderOptimized(): boolean { return false; }
		override isMotionReduced(): boolean { return false; }
	}());
	const statusIconReads: boolean[] = [];
	instantiationService.stub(ISessionsListModelService, new class extends mock<ISessionsListModelService>() {
		override readonly onDidChange = Event.None;
		override isSessionPinned(): boolean { return false; }
		override getStatusIcon(status: SessionStatus, isRead: boolean): ThemeIcon {
			statusIconReads.push(isRead);
			return status === SessionStatus.NeedsInput ? Codicon.commentUnresolved : Codicon.circle;
		}
	}());
	instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
		override readonly onDidChangeSessions = Event.None;
	}());
	instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
		override closeSession(session: ISession | undefined): void {
			if (session) {
				closedSessions.push(session.sessionId);
			}
		}
	}());
	instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
		override readonly onDidChangeProviders = Event.None;
		override getProvider() { return undefined; }
	}());

	const mainChat = new class extends mock<IChat>() {
		override readonly resource = URI.parse('test-chat://main');
		override readonly title = observableValue(this, 'Main Chat');
		override readonly status = observableValue(this, mainChatStatus);
		override readonly isRead = observableValue(this, true);
		override readonly capabilities = constObservable({ canRename: capabilities.supportsRename ?? false, canArchive: false, canDelete: false });
	}();
	const secondChat = new class extends mock<IChat>() {
		override readonly resource = URI.parse('test-chat://second');
		override readonly title = observableValue(this, 'Second Chat');
		override readonly status = observableValue(this, SessionStatus.Completed);
		override readonly isRead = observableValue(this, true);
		override readonly capabilities = constObservable({ canRename: capabilities.supportsRename ?? false, canArchive: true, canDelete: true });
	}();
	const activeChat = observableValue<IChat>('activeChat', mainChat);
	const session = new class extends mock<ISession>() {
		override readonly sessionId = 'session';
		override readonly resource = URI.parse('test-session://session');
		override readonly providerId = 'test';
		override readonly title = observableValue(this, 'My Session');
		override readonly status = observableValue<SessionStatus>(this, SessionStatus.Completed);
		override readonly isRead = observableValue(this, true);
		override readonly isArchived: IObservable<boolean> = constObservable(false);
		readonly isCreated: IObservable<boolean> = constObservable(true);
		readonly sticky: IObservable<boolean> = constObservable(false);
		override readonly mainChat: IObservable<IChat> = constObservable(mainChat);
		readonly activeChat: IObservable<IChat> = activeChat;
		override readonly chats = observableValue<readonly IChat[]>(this, [mainChat, secondChat]);
		readonly openChats: IObservable<readonly IChat[]> = constObservable([mainChat, secondChat]);
		readonly closedChats: IObservable<readonly IChat[]> = constObservable([]);
		readonly visibleChatTabs: IObservable<readonly IChat[]> = constObservable([mainChat, secondChat]);
		readonly shouldShowChatTabs: IObservable<boolean> = constObservable(true);
		override readonly capabilities: IObservable<ISessionCapabilities> = constObservable(capabilities);
	}();

	const header = store.add(instantiationService.createInstance(SessionHeader));
	// Shows a session fake in the header as its pane's content, closed through the sessions service.
	const show = (shown: LegacyFakePaneState | undefined) => header.setSession(shown && testPaneContentOf(shown, () => instantiationService.get(ISessionsService).closeSession(shown)));
	show(session);
	const container = mainWindow.document.createElement('div');
	container.appendChild(header.element);

	return { store, instantiationService, header, show, session, activeChat, mainChat, secondChat, statusIconReads, closedSessions };
}

suite('Sessions - Headers', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows high contrast hover only for editable read-mode titles', () => {
		const editable = createHarness(disposables, { supportsMultipleChats: false, supportsRename: true });
		const editing = createHarness(disposables, { supportsMultipleChats: false, supportsRename: true });
		const readOnly = createHarness(disposables);
		const root = mainWindow.document.createElement('div');
		root.className = 'monaco-workbench hc-black';
		root.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.append(editable.header.element.parentElement!, editing.header.element.parentElement!, readOnly.header.element.parentElement!);
		mainWindow.document.body.appendChild(root);
		disposables.add(toDisposable(() => root.remove()));
		const editableTitle = editable.header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title')!;
		editing.header.startTitleEditing();
		const editingTitle = editing.header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title')!;
		const readOnlyTitle = readOnly.header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title')!;
		editableTitle.classList.add('hovered');
		editingTitle.classList.add('hovered');
		readOnlyTitle.classList.add('hovered');
		const describe = (element: HTMLElement) => {
			const style = mainWindow.getComputedStyle(element);
			return {
				editable: element.classList.contains('editable'),
				editing: element.classList.contains('editing'),
				color: style.outlineStyle === 'none' ? 'none' : style.outlineColor,
				offset: style.outlineOffset,
				style: style.outlineStyle,
				width: style.outlineStyle === 'none' ? '0px' : style.outlineWidth,
			};
		};

		assert.deepStrictEqual({
			editable: describe(editableTitle),
			editing: describe(editingTitle),
			readOnly: describe(readOnlyTitle),
		}, {
			editable: { editable: true, editing: false, color: 'rgb(243, 133, 24)', offset: '-1px', style: 'dashed', width: '1px' },
			editing: { editable: true, editing: true, color: 'none', offset: '0px', style: 'none', width: '0px' },
			readOnly: { editable: false, editing: false, color: 'none', offset: '0px', style: 'none', width: '0px' },
		});
	});

	test('reports only actual integer border-box height changes, including hidden ancestors and disposal', () => {
		const { instantiationService, session, mainChat } = createHarness(disposables);
		let observer: TestResizeObserver | undefined;
		class TestResizeObserver implements ResizeObserver {
			private target: Element | undefined;
			options: ResizeObserverOptions | undefined;
			disconnected = false;
			constructor(private readonly callback: ResizeObserverCallback) { observer = this; }
			observe(target: Element, options?: ResizeObserverOptions): void { this.target = target; this.options = options; }
			unobserve(): void { }
			disconnect(): void { this.disconnected = true; }
			deliver(width: number, height: number): void {
				assert.ok(this.target);
				const size = [{ inlineSize: width, blockSize: height }];
				this.callback([{
					target: this.target,
					borderBoxSize: size,
					contentBoxSize: size,
					devicePixelContentBoxSize: size,
					contentRect: new DOMRectReadOnly(0, 0, width, height),
				}], this);
			}
		}
		const bar = disposables.add(instantiationService.createInstance(SessionHeaderBar, TestResizeObserver));
		bar.setContext({ session, chat: constObservable(mainChat) });
		bar.setVisible(true);
		let measuredHeight = 35;
		Object.defineProperty(bar.element, 'offsetHeight', { get: () => measuredHeight });
		const initialHeight = bar.height;
		const heights: number[] = [];
		disposables.add(bar.onDidChangeHeight(() => heights.push(bar.height)));
		assert.ok(observer);
		observer.deliver(200, 35);
		mainChat.title.set('A changed title with the same height', undefined);
		observer.deliver(400, 35.4);
		for (const height of [36, 0, 40]) {
			measuredHeight = height;
			observer.deliver(400, height);
		}
		bar.setVisible(false);
		const hiddenHeight = bar.height;
		observer.deliver(400, 0);
		bar.setVisible(true);
		const shownHeight = bar.height;
		observer.deliver(400, 40);
		measuredHeight = 42;
		observer.deliver(400, 42);
		bar.dispose();
		observer.deliver(400, 60);
		assert.deepStrictEqual({ initialHeight, hiddenHeight, shownHeight, heights, options: observer.options, disconnected: observer.disconnected }, {
			initialHeight: 35, hiddenHeight: 0, shownHeight: 40, heights: [36, 0, 40, 42],
			options: { box: 'border-box' }, disconnected: true,
		});
	});

	// A native drag always fires dragstart with `target` set to the draggable
	// container itself (not the descendant the gesture began on), so a real
	// mousedown must precede it for the header's exclusion logic to see it.
	function simulateDragFrom(header: SessionHeader | ChatHeader, gestureOrigin: HTMLElement, position?: MouseEventInit): DragEvent {
		disposables.add(toDisposable(() => {
			LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>().clearData(DraggedSessionIdentifier.prototype);
		}));
		gestureOrigin.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, cancelable: true, ...position }));

		const dragEvent = new DragEvent(EventType.DRAG_START, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
		header.element.dispatchEvent(dragEvent);
		return dragEvent;
	}

	test('a drag from the title of a header that drags the editor of its chat, as in a chat window, whose drag handle it is, stays the editor\'s drag, and also carries the session and its chat, so that it drops as an editor and as a chat', () => {
		const { header, session, mainChat } = createHarness(disposables);
		header.setDragsEditor(true);
		const title = header.titleElement;
		title.draggable = true;
		// As the editor's drag handle does, before the drag reaches the header
		const editorTransfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
		disposables.add(toDisposable(() => editorTransfer.clearData(DraggedEditorIdentifier.prototype)));
		disposables.add(addDisposableListener(title, EventType.DRAG_START, () => editorTransfer.setData([new DraggedEditorIdentifier(upcastPartial<IEditorIdentifier>({ groupId: 1 }))], DraggedEditorIdentifier.prototype)));

		title.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, cancelable: true }));
		const dragEvent = new DragEvent(EventType.DRAG_START, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
		title.dispatchEvent(dragEvent);
		const editorDrag = editorTransfer.hasData(DraggedEditorIdentifier.prototype);
		header.element.dispatchEvent(new DragEvent(EventType.DRAG_END));

		assert.deepStrictEqual({
			prevented: dragEvent.defaultPrevented,
			editorDrag,
			session: JSON.parse(dragEvent.dataTransfer!.getData(SessionsDataTransfers.SESSION) || '{}').sessionId,
			chat: getSessionChatDragData(dragEvent),
		}, {
			prevented: false,
			editorDrag: true,
			session: session.sessionId,
			chat: { sessionId: session.sessionId, resource: mainChat.resource.toString() },
		});
	});

	test('a header that drags the editor of its chat carries the session and its chat from anywhere but its toolbar, which keeps the mouse', () => {
		const { header, session, mainChat } = createHarness(disposables);
		header.setDragsEditor(true);
		const titleActions = header.element.querySelector<HTMLElement>('.chat-composite-bar-title-actions')!;

		const fromToolbar = simulateDragFrom(header, titleActions);
		const fromHeader = simulateDragFrom(header, header.element);

		assert.deepStrictEqual({
			toolbarPrevented: fromToolbar.defaultPrevented,
			headerPrevented: fromHeader.defaultPrevented,
			session: JSON.parse(fromHeader.dataTransfer!.getData(SessionsDataTransfers.SESSION) || '{}').sessionId,
			chat: getSessionChatDragData(fromHeader),
		}, {
			toolbarPrevented: true,
			headerPrevented: false,
			session: session.sessionId,
			chat: { sessionId: session.sessionId, resource: mainChat.resource.toString() },
		});
	});

	test('the end of a drag of the header, that of the session or its chat, is handed to the session drag-out, and not when the header drags the editor of its chat', () => {
		const ended: string[] = [];
		disposables.add(registerSessionChatDragEndHandler(async (_e, _element, session) => { ended.push(session.sessionId); return true; }));
		const { header, session } = createHarness(disposables);

		header.element.dispatchEvent(new DragEvent(EventType.DRAG_END, { bubbles: true }));
		const sessionDrag = [...ended];
		header.setDragsEditor(true);
		header.element.dispatchEvent(new DragEvent(EventType.DRAG_END, { bubbles: true }));

		assert.deepStrictEqual({ sessionDrag, afterEditorDrag: ended }, { sessionDrag: [session.sessionId], afterEditorDrag: [session.sessionId] });
	});

	test('a small pointer move over the title actions toolbar does not start a session drag', () => {
		const { header } = createHarness(disposables);

		const titleActions = header.element.querySelector<HTMLElement>('.chat-composite-bar-title-actions');
		assert.ok(titleActions, 'title actions should be rendered');

		const dragEvent = simulateDragFrom(header, titleActions);

		assert.strictEqual(dragEvent.defaultPrevented, true);
	});

	test('a drag starting elsewhere in the header, of a pane of the grid, still initiates a session drag, on the shared transfer as before', () => {
		const { header, session } = createHarness(disposables);

		const dragEvent = simulateDragFrom(header, header.element);
		const dragged = LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>().getData(DraggedSessionIdentifier.prototype);

		assert.deepStrictEqual({ prevented: dragEvent.defaultPrevented, dragged: dragged?.map(identifier => identifier.sessionId) }, { prevented: false, dragged: [session.sessionId] });
	});

	for (const paneClass of ['session-view', 'chat-group-view']) {
		test(`${paneClass} headers leave a six-pixel drag-free buffer by resize boundaries`, () => {
			const { store, instantiationService, header: sessionHeader, session, activeChat } = createHarness(disposables);
			const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
			chatHeader.setChat({ session, chat: activeChat, isDetached: false, activate: () => { }, close: () => { } });
			const header = paneClass === 'session-view' ? sessionHeader : chatHeader;
			const pane = $(`.${paneClass}`);
			pane.style.width = '400px';
			pane.style.height = '200px';
			pane.appendChild(header.element);
			mainWindow.document.body.appendChild(pane);
			store.add(toDisposable(() => pane.remove()));
			const bounds = pane.getBoundingClientRect();
			const results = [
				[5, 16], [6, 16],
				[bounds.width - 5, 16], [bounds.width - 6, 16],
				[100, 5], [100, 6], [100, 16],
			].map(([x, y]) => {
				const event = simulateDragFrom(header, header.element, { clientX: bounds.left + x, clientY: bounds.top + y });
				const result = { blocked: event.defaultPrevented, hasPayload: event.dataTransfer!.types.length > 0 };
				header.element.dispatchEvent(new DragEvent(EventType.DRAG_END));
				return result;
			});
			assert.deepStrictEqual(results, [true, false, true, false, true, false, false].map(blocked => ({ blocked, hasPayload: !blocked })));
		});
	}

	test('a sub-session header drags only its represented chat, not the parent session', () => {
		const { store, instantiationService, header, session, activeChat, secondChat } = createHarness(disposables);
		activeChat.set(secondChat, undefined);
		const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
		chatHeader.setChat({ session, chat: activeChat, isDetached: false, activate: () => { }, close: () => { } });
		const transfer = LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>();
		const describeDrag = (target: SessionHeader | ChatHeader) => {
			const event = simulateDragFrom(target, target.element);
			return {
				draggable: target.element.draggable,
				prevented: event.defaultPrevented,
				chat: getSessionChatDragData(event),
				session: event.dataTransfer?.getData(SessionsDataTransfers.SESSION),
				transfersParent: transfer.hasData(DraggedSessionIdentifier.prototype),
			};
		};
		assert.deepStrictEqual([describeDrag(header), describeDrag(chatHeader)], [0, 1].map(() => ({
			draggable: true,
			prevented: false,
			chat: { sessionId: session.sessionId, resource: secondChat.resource.toString() },
			session: '',
			transfersParent: false,
		})));
	});

	test('a main-chat group header drags its chat while the session header still drags the session', () => {
		const { store, instantiationService, header, session, activeChat, mainChat } = createHarness(disposables);
		const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
		chatHeader.setChat({ session, chat: activeChat, isDetached: false, activate: () => { }, close: () => { } });
		const chatDrag = simulateDragFrom(chatHeader, chatHeader.element);
		const sessionDrag = simulateDragFrom(header, header.element);
		header.element.dispatchEvent(new DragEvent(EventType.DRAG_END));
		// Like an editor tab's new-window drag, only `vnd.code` types: other apps such as Finder
		// reject the drop (no text clipping is created), so dropping it there opens a chat window.
		const externalTypes = (e: DragEvent) => [...e.dataTransfer!.types].filter(type => !type.startsWith('application/vnd.code.'));
		assert.deepStrictEqual({
			chat: getSessionChatDragData(chatDrag),
			session: JSON.parse(sessionDrag.dataTransfer!.getData(SessionsDataTransfers.SESSION)),
			cleaned: !LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>().hasData(DraggedSessionIdentifier.prototype),
			chatExternalTypes: externalTypes(chatDrag),
			sessionExternalTypes: externalTypes(sessionDrag),
		}, {
			chat: { sessionId: session.sessionId, resource: mainChat.resource.toString() },
			session: { sessionId: session.sessionId, resource: session.resource.toString() },
			cleaned: true,
			chatExternalTypes: [],
			sessionExternalTypes: [],
		});
	});

	test('chat header toolbar gestures and title editing do not start a drag', () => {
		const { store, instantiationService, header, session, activeChat } = createHarness(disposables, { supportsRename: true, supportsMultipleChats: true });
		const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
		chatHeader.setChat({ session, chat: activeChat, isDetached: false, activate: () => { }, close: () => { } });
		const toolbarDrag = simulateDragFrom(chatHeader, chatHeader.element.querySelector<HTMLElement>('.chat-composite-bar-title-actions')!);
		header.startTitleEditing();
		const editingDrag = simulateDragFrom(header, header.element);
		assert.deepStrictEqual([toolbarDrag.defaultPrevented, editingDrag.defaultPrevented], [true, true]);
	});

	test('headers use a drag cursor without a drag-handle icon', () => {
		const { header } = createHarness(disposables);
		const container = header.element.parentElement!;
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const title = header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title-text')!;
		const before = title.getBoundingClientRect().left;
		header.element.classList.add('hovered');
		assert.deepStrictEqual({
			hasDragHandle: header.element.querySelector('.session-header-drag-handle') !== null,
			cursor: mainWindow.getComputedStyle(header.element).cursor,
			titleMoved: title.getBoundingClientRect().left !== before,
		}, {
			hasDragHandle: false,
			cursor: 'grab',
			titleMoved: false,
		});
	});

	test('standalone header descriptions follow ancestry and parent renames and clear for the main chat', () => {
		const { header, show, session, activeChat, mainChat, secondChat } = createHarness(disposables);
		const nestedChat: IChat = {
			...secondChat,
			resource: URI.parse('test-chat://nested'),
			title: constObservable('Nested Chat'),
			origin: { kind: ChatOriginKind.SideChat, parentChat: secondChat.resource },
		};
		session.chats.set([mainChat, secondChat, nestedChat], undefined);
		show({ ...session, detachedChat: nestedChat.resource });
		const describe = () => ({
			title: header.element.querySelector('.label-name')?.textContent,
			description: header.element.querySelector('.label-description')?.textContent ?? '',
			hasSeparator: header.element.querySelector('.chat-composite-bar-session-title')?.classList.contains('has-description'),
			label: header.element.getAttribute('aria-label'),
		});
		activeChat.set(nestedChat, undefined);
		const nested = describe();
		session.title.set('Renamed Session', undefined);
		secondChat.title.set('Renamed Parent', undefined);
		const renamed = describe();
		activeChat.set(mainChat, undefined);
		assert.deepStrictEqual({ nested, renamed, main: describe() }, {
			nested: { title: 'Nested Chat', description: 'My Session / Second Chat', hasSeparator: true, label: 'Chat: My Session / Second Chat / Nested Chat' },
			renamed: { title: 'Nested Chat', description: 'Renamed Session / Renamed Parent', hasSeparator: true, label: 'Chat: Renamed Session / Renamed Parent / Nested Chat' },
			main: { title: 'Main Chat', description: '', hasSeparator: false, label: 'Chat: Main Chat' },
		});
	});

	test('ancestry tolerates missing and cyclic parents and clears with the header context', () => {
		const { header, session, activeChat, mainChat, secondChat } = createHarness(disposables);
		const child: IChat = { ...secondChat, origin: { kind: ChatOriginKind.SideChat, parentChat: secondChat.resource } };
		activeChat.set(child, undefined);
		const cyclic = header.element.getAttribute('aria-label');
		const orphan: IChat = { ...secondChat, origin: { kind: ChatOriginKind.SideChat, parentChat: URI.parse('test-chat://missing') } };
		session.chats.set([mainChat, orphan], undefined);
		activeChat.set(orphan, undefined);
		const missing = header.element.getAttribute('aria-label');
		header.setSession(undefined);
		assert.deepStrictEqual({
			cyclic, missing,
			cleared: header.element.querySelector('.label-name')?.textContent === '',
			label: header.element.getAttribute('aria-label'),
		}, {
			cyclic: 'Chat: My Session / Second Chat',
			missing: 'Chat: My Session / Second Chat',
			cleared: true,
			label: null,
		});
	});

	for (const standalone of [false, true]) {
		test(`headers use the same title, dot and parent-description pattern as tabs (standalone: ${standalone})`, () => {
			const { header, show, session, activeChat, secondChat, store } = createHarness(disposables, { supportsMultipleChats: true, supportsRename: true });
			activeChat.set(secondChat, undefined);
			show(standalone ? { ...session, detachedChat: secondChat.resource } : session);
			const container = header.element.parentElement!;
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const title = header.element.querySelector('.chat-composite-bar-session-title')!;
			const description = title.querySelector('.label-description');
			const before = {
				name: title.querySelector('.label-name')?.textContent,
				parent: description?.textContent ?? '',
				dot: description ? mainWindow.getComputedStyle(description, '::before').content : 'none',
				hasBreadcrumbs: header.element.querySelector('.session-header-breadcrumbs') !== null,
			};
			header.startTitleEditing();
			assert.deepStrictEqual({
				before,
				renameValue: header.element.querySelector<HTMLInputElement>('.chat-composite-bar-session-title-input')?.value,
			}, {
				before: { name: 'Second Chat', parent: standalone ? 'My Session' : '', dot: standalone ? '"\u00b7"' : 'none', hasBreadcrumbs: false },
				renameValue: 'Second Chat',
			});
		});
	}

	test('activates its chat group before a header action can run', () => {
		const { store, instantiationService, session, activeChat } = createHarness(disposables);
		let activationCalls = 0;
		const header = store.add(instantiationService.createInstance(ChatHeader));
		header.setChat({
			session,
			chat: activeChat,
			isDetached: false,
			activate: () => activationCalls++,
			close: () => { },
		});

		header.element.querySelector<HTMLElement>('.chat-composite-bar-title-actions')
			?.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, cancelable: true }));

		assert.strictEqual(activationCalls, 1);
	});

	test('middle-clicking session and chat titles closes their represented panes', () => {
		const { store, instantiationService, header, session, activeChat, closedSessions } = createHarness(disposables);
		const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
		let closedChats = 0;
		chatHeader.setChat({ session, chat: activeChat, isDetached: false, activate: () => { }, close: () => closedChats++ });
		const sessionMiddleClick = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 1, cancelable: true });
		const sessionRightClick = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 2, cancelable: true });
		const chatMiddleClick = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 1, cancelable: true });

		const sessionDispatchResult = header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title')!.dispatchEvent(sessionMiddleClick);
		header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title')!.dispatchEvent(sessionRightClick);
		const chatDispatchResult = chatHeader.element.querySelector<HTMLElement>('.chat-composite-bar-session-title')!.dispatchEvent(chatMiddleClick);

		assert.deepStrictEqual({
			closedSessions,
			closedChats,
			sessionMiddleClickDefaultPrevented: sessionMiddleClick.defaultPrevented,
			sessionDispatchResult,
			sessionRightClickDefaultPrevented: sessionRightClick.defaultPrevented,
			chatMiddleClickDefaultPrevented: chatMiddleClick.defaultPrevented,
			chatDispatchResult,
		}, {
			closedSessions: ['session'],
			closedChats: 1,
			sessionMiddleClickDefaultPrevented: true,
			sessionDispatchResult: false,
			sessionRightClickDefaultPrevented: false,
			chatMiddleClickDefaultPrevented: true,
			chatDispatchResult: false,
		});
	});

	test('middle-clicking a session title input preserves the rename and session', () => {
		const { header, closedSessions } = createHarness(disposables, { supportsMultipleChats: false, supportsRename: true });
		header.startTitleEditing();
		const input = header.element.querySelector<HTMLInputElement>('.chat-composite-bar-session-title-input')!;
		const middleClick = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 1, cancelable: true });

		const dispatchResult = input.dispatchEvent(middleClick);

		assert.deepStrictEqual({
			closedSessions,
			defaultPrevented: middleClick.defaultPrevented,
			dispatchResult,
			renameInputStillVisible: header.element.querySelector('.chat-composite-bar-session-title-input') === input,
		}, {
			closedSessions: [],
			defaultPrevented: false,
			dispatchResult: true,
			renameInputStillVisible: true,
		});
	});

	test('targets session actions at the session and chat actions at the represented chat', () => {
		const { store, instantiationService, header, session, activeChat, mainChat, secondChat } = createHarness(disposables);
		const contextKeyService = instantiationService.get(IContextKeyService);
		const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
		chatHeader.setChat({
			session,
			chat: activeChat,
			isDetached: false,
			activate: () => { },
			close: () => { },
		});
		const describe = (args: readonly unknown[]) => args.map(arg =>
			arg === session ? 'session'
				: arg === mainChat ? 'mainChat'
					: arg === secondChat ? 'secondChat'
						: arg === undefined ? 'no chat'
							: isSessionHostCommandContext(arg) ? `host ${arg.sessionHostId}`
								: 'unknown');
		const getMenuActionArgs = (target: SessionHeader | ChatHeader) =>
			(Reflect.get(target, '_bar') as { _menuActionArgs: readonly unknown[] })._menuActionArgs;

		const sessionArgs = describe(getMenuActionArgs(header));
		const initialChatArgs = describe(getMenuActionArgs(chatHeader));
		const mainChatContexts = {
			headerTargetsChat: SessionHeaderTargetsChatContext.getValue(contextKeyService),
			toolbarShowsSession: SessionToolbarShowsSessionContext.getValue(contextKeyService),
		};
		activeChat.set(secondChat, undefined);
		const nestedSessionArgs = describe(getMenuActionArgs(header));
		const nestedChatContexts = {
			headerTargetsChat: SessionHeaderTargetsChatContext.getValue(contextKeyService),
			toolbarShowsSession: SessionToolbarShowsSessionContext.getValue(contextKeyService),
		};

		assert.deepStrictEqual({
			sessionArgs,
			initialChatArgs,
			nestedSessionArgs,
			updatedChatArgs: describe(getMenuActionArgs(chatHeader)),
			mainChatContexts,
			nestedChatContexts,
		}, {
			sessionArgs: ['session', 'no chat', 'host test-pane'],
			initialChatArgs: ['session', 'mainChat', 'host test-pane'],
			nestedSessionArgs: ['session', 'secondChat', 'host test-pane'],
			updatedChatArgs: ['session', 'secondChat', 'host test-pane'],
			mainChatContexts: { headerTargetsChat: false, toolbarShowsSession: true },
			nestedChatContexts: { headerTargetsChat: true, toolbarShowsSession: true },
		});
	});

	test('hides the header while it is replaced by the single-group tabs row', () => {
		const { header } = createHarness(disposables);

		header.setVisible(false);
		const hiddenDisplay = header.element.style.display;
		header.setVisible(true);

		assert.deepStrictEqual({
			hiddenDisplay,
			restoredDisplay: header.element.style.display,
			hasMetadataRow: header.element.querySelector('.chat-composite-bar-meta-row') !== null,
		}, {
			hiddenDisplay: 'none',
			restoredDisplay: '',
			hasMetadataRow: false,
		});
	});

	test('shows the title of the active chat', () => {
		const { header, activeChat, secondChat } = createHarness(disposables);
		const title = () => header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title-text')?.textContent;

		const mainTitle = title();
		activeChat.set(secondChat, undefined);
		const secondTitle = title();
		secondChat.title.set('Renamed Second Chat', undefined);

		assert.deepStrictEqual({
			mainTitle,
			secondTitle,
			updatedSecondTitle: title(),
		}, {
			mainTitle: 'Main Chat',
			secondTitle: 'Second Chat',
			updatedSecondTitle: 'Renamed Second Chat',
		});
	});

	test('shows the stats of its chat\'s running response, found by the chat\'s resource, right after the title', () => {
		const { instantiationService, session, mainChat, secondChat } = createHarness(disposables);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ [ChatConfiguration.ResponseStats]: ChatResponseStats.Title }));
		const chatService = new MockChatService();
		instantiationService.stub(IChatService, chatService);
		const bar = disposables.add(instantiationService.createInstance(SessionHeaderBar, undefined));
		const chat = observableValue<IChat | undefined>('chat', mainChat);
		bar.setContext({ session, chat });
		bar.setVisible(true);
		// Laid out, with the stats set well apart in size from the title.
		bar.element.style.setProperty('--vscode-fontSize-label1', '9px');
		mainWindow.document.body.appendChild(bar.element);
		disposables.add(toDisposable(() => bar.element.remove()));
		const stats = bar.element.querySelector<HTMLElement>('.chat-live-response-stats');
		assert.ok(stats);
		const shown = () => stats.hidden ? undefined : stats.textContent;
		const baseline = (element: HTMLElement) => {
			const probe = element.appendChild($('span', { style: 'display: inline-block; width: 0; height: 0;' }));
			const y = probe.getBoundingClientRect().bottom;
			probe.remove();
			return y;
		};

		const chatNotLoaded = shown();
		// Waiting for a confirmation keeps the time still.
		const response = upcastPartial<IChatResponseModel>({
			isIncomplete: constObservable(true),
			confirmationAdjustedTimestamp: constObservable(1000),
			isPendingConfirmation: constObservable({ startedWaitingAt: 84_000 }),
			usageObs: constObservable({ kind: 'usage', promptTokens: 900, completionTokens: 310, latestModelCall: { duration: 5000 } }),
		});
		chatService.addSession(upcastPartial<IChatModel>({
			sessionResource: secondChat.resource,
			lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({ response })),
		}));
		const otherChatRunning = shown();
		chat.set(secondChat, undefined);

		assert.deepStrictEqual({
			chatNotLoaded,
			otherChatRunning,
			chatRunning: shown(),
			betweenTitleAndActions: stats.previousElementSibling?.classList.contains('chat-composite-bar-session-title') && stats.parentElement?.nextElementSibling?.classList.contains('chat-composite-bar-title-actions'),
			sharedBaseline: Math.abs(baseline(stats) - baseline(bar.element.querySelector<HTMLElement>('.chat-composite-bar-session-title .label-name')!)) < 0.25,
			separator: mainWindow.getComputedStyle(stats, '::before').content,
		}, {
			chatNotLoaded: undefined,
			otherChatRunning: undefined,
			chatRunning: '1m 23s \u00b7 62 tk/s',
			betweenTitleAndActions: true,
			sharedBaseline: true,
			separator: '"\u00b7"',
		});
	});

	test('shows the read state of the active chat instead of the session aggregate', () => {
		const { session, activeChat, mainChat, secondChat, statusIconReads } = createHarness(disposables);
		session.isRead.set(false, undefined);
		secondChat.isRead.set(false, undefined);

		activeChat.set(secondChat, undefined);
		const secondActive = statusIconReads.at(-1);
		secondChat.isRead.set(true, undefined);
		const secondRead = statusIconReads.at(-1);
		activeChat.set(mainChat, undefined);
		const mainActive = statusIconReads.at(-1);

		assert.deepStrictEqual({ secondActive, secondRead, mainActive }, {
			secondActive: false,
			secondRead: true,
			mainActive: true,
		});
	});

	test('stops the spinner when its chat completes while a peer chat keeps the session in progress', () => {
		const { store, instantiationService, session, mainChat, secondChat } = createHarness(disposables);
		session.status.set(SessionStatus.InProgress, undefined);
		mainChat.status.set(SessionStatus.InProgress, undefined);
		secondChat.status.set(SessionStatus.InProgress, undefined);
		const createChatHeader = (chat: IChat) => {
			const header = store.add(instantiationService.createInstance(ChatHeader));
			header.setChat({ session, chat: constObservable(chat), isDetached: false, activate: () => { }, close: () => { } });
			return header;
		};
		const mainHeader = createChatHeader(mainChat);
		const secondHeader = createChatHeader(secondChat);
		const spinners = () => ({
			main: mainHeader.element.querySelector('.monaco-pixel-spinner:not([data-icon-fading-out])') !== null,
			second: secondHeader.element.querySelector('.monaco-pixel-spinner:not([data-icon-fading-out])') !== null,
		});

		const bothInProgress = spinners();
		secondChat.status.set(SessionStatus.Completed, undefined);

		assert.deepStrictEqual({ bothInProgress, secondCompleted: spinners() }, {
			bothInProgress: { main: true, second: true },
			secondCompleted: { main: true, second: false },
		});
	});

	test('shows a spinning working indicator at the end of the header while its chat is in progress, only when asked to', () => {
		const { header, mainChat } = createHarness(disposables);
		const indicatorShows = () => {
			const indicator = header.element.querySelector<HTMLElement>('.chat-composite-bar-working-progress');
			return !!indicator && indicator.style.display !== 'none' && indicator.classList.contains('codicon-modifier-spin');
		};
		const states: Record<string, boolean> = {};

		mainChat.status.set(SessionStatus.InProgress, undefined);
		states.inProgressByDefault = indicatorShows();
		header.setShowsWorkingProgress(true);
		states.inProgress = indicatorShows();
		mainChat.status.set(SessionStatus.Completed, undefined);
		states.completed = indicatorShows();
		mainChat.status.set(SessionStatus.InProgress, undefined);
		header.setShowsWorkingProgress(false);
		states.turnedOff = indicatorShows();

		assert.deepStrictEqual(states, { inProgressByDefault: false, inProgress: true, completed: false, turnedOff: false });
	});

	for (const kind of [ChatOriginKind.User, ChatOriginKind.Fork, ChatOriginKind.SideChat, ChatOriginKind.Tool]) {
		test(`keeps session and pane header status independent of a ${kind} chat`, () => {
			const { store, instantiationService, header, session, activeChat, mainChat, secondChat } = createHarness(disposables);
			const child = { ...secondChat, origin: { kind } };
			session.chats.set([mainChat, child], undefined);
			const createChatHeader = (chat: IChat) => {
				const chatHeader = store.add(instantiationService.createInstance(ChatHeader));
				chatHeader.setChat({ session, chat: constObservable(chat), isDetached: false, activate: () => { }, close: () => { } });
				return chatHeader;
			};
			const mainHeader = createChatHeader(mainChat);
			const childHeader = createChatHeader(child);
			const status = (target: SessionHeader | ChatHeader) => {
				if (target.element.querySelector('.monaco-pixel-spinner:not([data-icon-fading-out])')) {
					return SessionStatus.InProgress;
				}
				return target.element.querySelector('.codicon-comment-unresolved:not([data-icon-fading-out])')
					? SessionStatus.NeedsInput : SessionStatus.Completed;
			};
			const snapshot = () => [header, mainHeader, childHeader].map(status);
			const snapshots = [snapshot()];

			child.status.set(SessionStatus.InProgress, undefined);
			session.status.set(SessionStatus.InProgress, undefined);
			snapshots.push(snapshot());
			mainChat.status.set(SessionStatus.NeedsInput, undefined);
			session.status.set(SessionStatus.NeedsInput, undefined);
			snapshots.push(snapshot());
			mainChat.status.set(SessionStatus.Completed, undefined);
			session.status.set(SessionStatus.InProgress, undefined);
			snapshots.push(snapshot());
			child.status.set(SessionStatus.NeedsInput, undefined);
			session.status.set(SessionStatus.NeedsInput, undefined);
			snapshots.push(snapshot());
			activeChat.set(child, undefined);
			snapshots.push(snapshot());
			activeChat.set(mainChat, undefined);
			mainChat.status.set(SessionStatus.InProgress, undefined);
			snapshots.push(snapshot());
			mainChat.status.set(SessionStatus.Completed, undefined);
			snapshots.push(snapshot());
			child.status.set(SessionStatus.Completed, undefined);
			session.status.set(SessionStatus.Completed, undefined);
			snapshots.push(snapshot());

			const completed = SessionStatus.Completed;
			const working = SessionStatus.InProgress;
			const waiting = SessionStatus.NeedsInput;
			assert.deepStrictEqual(snapshots, [
				[completed, completed, completed],
				[completed, completed, working],
				[waiting, waiting, working],
				[completed, completed, working],
				[completed, completed, waiting],
				[waiting, completed, waiting],
				[working, working, waiting],
				[completed, completed, waiting],
				[completed, completed, completed],
			]);
		});
	}

	for (const aggregateStatus of [SessionStatus.InProgress, SessionStatus.NeedsInput]) {
		test(`does not inherit aggregate status ${aggregateStatus} or unread state when no chat is bound`, () => {
			const { store, instantiationService, session, mainChat, statusIconReads } = createHarness(disposables);
			const chat = observableValue<IChat | undefined>('headerChat', mainChat);
			const bar = store.add(instantiationService.createInstance(SessionHeaderBar, undefined));
			bar.setContext({ session, chat });
			session.status.set(aggregateStatus, undefined);
			session.isRead.set(false, undefined);
			chat.set(undefined, undefined);

			assert.deepStrictEqual({
				title: bar.element.querySelector('.label-name')?.textContent,
				inProgress: bar.element.querySelector('.monaco-pixel-spinner:not([data-icon-fading-out])') !== null,
				needsInput: bar.element.querySelector('.codicon-comment-unresolved:not([data-icon-fading-out])') !== null,
				isRead: statusIconReads.at(-1),
			}, {
				title: 'New Session',
				inProgress: false,
				needsInput: false,
				isRead: true,
			});
		});
	}

	test('shows New Session for an untitled nested session', () => {
		const { store, instantiationService, session, activeChat, secondChat } = createHarness(disposables);
		secondChat.title.set('', undefined);
		activeChat.set(secondChat, undefined);
		const header = store.add(instantiationService.createInstance(ChatHeader));
		header.setChat({
			session,
			chat: activeChat,
			isDetached: false,
			activate: () => { },
			close: () => { },
		});

		assert.strictEqual(header.element.querySelector<HTMLElement>('.chat-composite-bar-session-title-text .label-name')?.textContent, 'New Session');
	});

	for (const closeCommandId of [CLOSE_CHAT_COMMAND_ID, AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID]) {
		test(`renders the overflow action before the small close control (${closeCommandId})`, () => {
			const { store, instantiationService, session, secondChat } = createHarness(disposables);
			instantiationService.stub(IMenuService, new class extends mock<IMenuService>() {
				override createMenu(_menuId: MenuId): IMenu {
					return {
						onDidChange: Event.None,
						dispose: () => { },
						getActions: menuOptions => [[
							'navigation',
							[
								instantiationService.createInstance(MenuItemAction, { id: 'sessions.pin', title: 'Pin', icon: Codicon.pin }, undefined, menuOptions, undefined, undefined),
								instantiationService.createInstance(MenuItemAction, { id: closeCommandId, title: 'Close', icon: Codicon.closeSmall }, undefined, menuOptions, undefined, undefined),
							],
						], [
							'secondary/4_manage',
							[
								instantiationService.createInstance(MenuItemAction, { id: 'sessions.rename', title: 'Rename' }, undefined, menuOptions, undefined, undefined),
							],
						]],
					};
				}
			});
			const bar = store.add(instantiationService.createInstance(SessionHeaderBar, undefined));
			bar.setContext({ session, chat: constObservable(secondChat), actionsTargetChat: true });
			bar.setVisible(true);
			const toolbar = Reflect.get(bar, '_toolbar') as MenuWorkbenchToolBar;
			const root = mainWindow.document.createElement('div');
			root.classList.add('monaco-workbench', 'agent-sessions-workbench');
			root.style.setProperty('--vscode-spacing-size200', '20px');
			root.appendChild(bar.element);
			mainWindow.document.body.appendChild(root);

			disposables.add(toDisposable(() => root.remove()));
			const actionIds = Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id);
			const labels = Array.from(toolbar.getElement().querySelectorAll<HTMLElement>('.action-label')).map(label => label.getAttribute('aria-label'));
			const closeLabel = toolbar.getElement().querySelector<HTMLElement>('.action-label.codicon-close-small');
			const closeStyle = closeLabel ? mainWindow.getComputedStyle(closeLabel) : undefined;

			assert.deepStrictEqual({
				actionIds,
				labels,
				closeControl: closeStyle ? {
					width: closeStyle.width,
					height: closeStyle.height,
					paddingInline: closeStyle.paddingInline,
					alignItems: closeStyle.alignItems,
					justifyContent: closeStyle.justifyContent,
				} : undefined,
			}, {
				actionIds: ['sessions.pin', ToggleMenuAction.ID, closeCommandId],
				labels: ['Pin', 'More Actions...', 'Close'],
				closeControl: {
					width: '20px',
					height: '20px',
					paddingInline: '0px',
					alignItems: 'center',
					justifyContent: 'center',
				},
			});
		});
	}

	test('uses a full-width backing surface with evenly inset titles and controls and no separator', () => {
		const { header } = createHarness(disposables);
		const container = header.element.parentElement!;
		container.classList.add('agent-sessions-workbench', 'session-view');
		container.style.setProperty('--vscode-spacing-size60', '6px');
		container.style.setProperty('--vscode-spacing-size280', '28px');
		container.style.setProperty('--vscode-spacing-size320', '32px');
		container.style.setProperty('--session-view-centered-content-max-width', '950px');
		container.style.width = '1200px';
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		const headerRow = header.element.querySelector<HTMLElement>('.chat-composite-bar-header')!;
		const getGeometry = () => {
			const barBounds = header.element.getBoundingClientRect();
			const headerBounds = headerRow.getBoundingClientRect();
			return {
				barWidth: barBounds.width,
				headerWidth: headerBounds.width,
				barHeight: mainWindow.getComputedStyle(header.element).height,
				headerHeight: mainWindow.getComputedStyle(headerRow).height,
				headerInset: headerBounds.left - barBounds.left,
				barPaddingInline: mainWindow.getComputedStyle(header.element).paddingInline,
				headerPaddingLeft: mainWindow.getComputedStyle(headerRow).paddingLeft,
				headerPaddingRight: mainWindow.getComputedStyle(headerRow).paddingRight,
				hasCompactClass: container.classList.contains('editor-tabs-compact-height'),
			};
		};

		const defaultGeometry = getGeometry();
		container.classList.add('editor-tabs-compact-height');
		const compactGeometry = getGeometry();
		container.classList.remove('editor-tabs-compact-height');
		const restoredGeometry = getGeometry();
		container.classList.add('grid-layout');
		const gridGeometry = getGeometry();
		container.classList.remove('grid-layout');
		container.classList.add('hc-black');
		const highContrastSeparatorStyle = mainWindow.getComputedStyle(headerRow).borderBottomStyle;

		assert.deepStrictEqual({ defaultGeometry, compactGeometry, restoredGeometry, gridGeometry, highContrastSeparatorStyle }, {
			defaultGeometry: {
				barWidth: 1200,
				headerWidth: 950,
				barHeight: '32px',
				headerHeight: '32px',
				headerInset: 125,
				barPaddingInline: '0px',
				headerPaddingLeft: '6px',
				headerPaddingRight: '6px',
				hasCompactClass: false,
			},
			compactGeometry: {
				barWidth: 1200,
				headerWidth: 950,
				barHeight: '28px',
				headerHeight: '28px',
				headerInset: 125,
				barPaddingInline: '0px',
				headerPaddingLeft: '6px',
				headerPaddingRight: '6px',
				hasCompactClass: true,
			},
			restoredGeometry: {
				barWidth: 1200,
				headerWidth: 950,
				barHeight: '32px',
				headerHeight: '32px',
				headerInset: 125,
				barPaddingInline: '0px',
				headerPaddingLeft: '6px',
				headerPaddingRight: '6px',
				hasCompactClass: false,
			},
			gridGeometry: {
				barWidth: 1200,
				headerWidth: 1200,
				barHeight: '32px',
				headerHeight: '32px',
				headerInset: 0,
				barPaddingInline: '0px',
				headerPaddingLeft: '6px',
				headerPaddingRight: '6px',
				hasCompactClass: false,
			},
			highContrastSeparatorStyle: 'none',
		});
	});

	test('lets configured chat backgrounds show through without fading the header content', () => {
		const { header } = createHarness(disposables);
		const workbench = mainWindow.document.createElement('div');
		workbench.classList.add('monaco-workbench', 'agent-sessions-workbench');
		workbench.style.setProperty('--session-view-background', '#202020');
		const part = mainWindow.document.createElement('div');
		part.classList.add('part', 'sessionspart', 'sessions-chat-surface', 'has-chat-background');
		part.appendChild(header.element.parentElement!);
		workbench.appendChild(part);
		mainWindow.document.body.appendChild(workbench);

		disposables.add(toDisposable(() => workbench.remove()));
		const backgroundStyle = mainWindow.getComputedStyle(header.element);
		const backgroundColor = backgroundStyle.backgroundColor;
		const opacity = backgroundStyle.opacity;
		part.classList.remove('has-chat-background');
		const plainBackgroundColor = mainWindow.getComputedStyle(header.element).backgroundColor;
		part.classList.add('has-chat-background');
		workbench.classList.add('hc-black');
		const highContrastBackgroundColor = mainWindow.getComputedStyle(header.element).backgroundColor;

		assert.deepStrictEqual({
			backgroundColor,
			opacity,
			plainBackgroundColor,
			highContrastBackgroundColor,
		}, {
			backgroundColor: 'color(srgb 0.12549 0.12549 0.12549 / 0.85)',
			opacity: '1',
			plainBackgroundColor: 'rgb(32, 32, 32)',
			highContrastBackgroundColor: 'rgb(32, 32, 32)',
		});
	});

	test('reports whether the inline rename could be started', () => {
		const renameable = createHarness(disposables, { supportsMultipleChats: false, supportsRename: true });
		const notRenameable = createHarness(disposables);
		const untitled = createHarness(disposables, { supportsMultipleChats: false, supportsRename: true }, SessionStatus.Untitled);

		const startedWhenVisible = renameable.header.startTitleEditing();
		const hasInput = renameable.header.element.querySelector('.chat-composite-bar-session-title-input') !== null;
		// The header is hidden while the single-group tabs row replaces it, so
		// there is no title to rename inline.
		renameable.header.setVisible(false);

		assert.deepStrictEqual({
			startedWhenVisible,
			hasInput,
			startedWhenHidden: renameable.header.startTitleEditing(),
			startedWhenNotRenameable: notRenameable.header.startTitleEditing(),
			hasInputWhenNotRenameable: notRenameable.header.element.querySelector('.chat-composite-bar-session-title-input') !== null,
			startedWhenUntitled: untitled.header.startTitleEditing(),
			hasInputWhenUntitled: untitled.header.element.querySelector('.chat-composite-bar-session-title-input') !== null,
		}, {
			startedWhenVisible: true,
			hasInput: true,
			startedWhenHidden: false,
			startedWhenNotRenameable: false,
			hasInputWhenNotRenameable: false,
			startedWhenUntitled: false,
			hasInputWhenUntitled: false,
		});
	});

	test('inline rename lets clipboard and editing shortcuts reach the workbench keybinding dispatcher', () => {
		const { header } = createHarness(disposables, { supportsMultipleChats: false, supportsRename: true });
		const bubbled: string[] = [];
		header.element.parentElement!.addEventListener(EventType.KEY_DOWN, e => bubbled.push(e.code));
		header.startTitleEditing();
		const input = header.element.querySelector<HTMLInputElement>('.chat-composite-bar-session-title-input')!;

		for (const code of ['KeyV', 'KeyC', 'KeyX', 'KeyA', 'KeyZ']) {
			input.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { code, key: code.slice(-1).toLowerCase(), ctrlKey: true, metaKey: true, bubbles: true }));
		}

		assert.deepStrictEqual({
			bubbled,
			stillEditing: header.element.querySelector('.chat-composite-bar-session-title-input') === input,
		}, {
			bubbled: ['KeyV', 'KeyC', 'KeyX', 'KeyA', 'KeyZ'],
			stillEditing: true,
		});
	});
});
