/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, EventType } from '../../../base/browser/dom.js';
import { SessionView } from '../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { Emitter } from '../../../base/common/event.js';
import { IViewSize } from '../../../base/browser/ui/grid/grid.js';
import { constObservable, disposableObservableValue, observableValue } from '../../../base/common/observable.js';
import { mock } from '../../../base/test/common/mock.js';
import { ISession, ISessionPreparationProgress, SessionStatus } from '../../../workbench/services/sessions/common/session.js';
import { ISelectWorkspaceOptions, WorkspaceSelectionResult } from '../../../workbench/services/sessions/common/workspaceSelection.js';
import { AbstractChatView, ChatViewKind, IChatViewOptions } from '../../../workbench/contrib/sessions/browser/parts/chatView.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ChatGroupView } from '../../../workbench/contrib/sessions/browser/parts/chatGroupView.js';
import { ChatGroupsView } from '../../../workbench/contrib/sessions/browser/parts/chatGroupsView.js';
import { GRID_GAP_SASH_CLASS } from '../../../workbench/browser/parts/partGrid/partGridGap.js';
import { URI } from '../../../base/common/uri.js';
import { ConfigurationTarget } from '../../../platform/configuration/common/configuration.js';
import { ISessionActivityBarActivityService, SessionActivityBarActivityService } from '../../../workbench/contrib/sessions/common/sessionActivityBarActivityService.js';
import { SESSION_ACTIVITY_BAR_SETTING, SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { mainWindow } from '../../../base/browser/window.js';
import { createSessionViewTestServices, createTestActiveSession, testPaneOf } from './sessionViewTestUtils.js';
import { SessionHostKind } from '../../../workbench/services/sessions/browser/sessionHost.js';
import { TestLayoutService, TestMenuService, workbenchInstantiationService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { IWorkbenchLayoutService } from '../../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IMenu, IMenuService, MenuId, MenuItemAction } from '../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { LocalSelectionTransfer } from '../../../platform/dnd/browser/dnd.js';
import { DraggedSessionIdentifier, SessionsDataTransfers } from '../../../workbench/contrib/sessions/browser/dnd.js';
import { IChatViewFactory } from '../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { stubSessionsHostLayout } from './sessionsHostLayoutTestUtils.js';
import { ISessionPaneContent } from '../../../workbench/services/sessions/common/sessionPane.js';

suite('Sessions - Session View', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class TestNewSessionView extends AbstractChatView {
		disposed = false;
		visible = false;
		visibleAtDispose: boolean | undefined;
		retainOnClear = false;

		override get preserveOnSessionClear(): boolean {
			return this.retainOnClear;
		}

		constructor(readonly kind: ChatViewKind = 'newSession') {
			super();
		}

		protected override doLayout(): void { }
		override setVisible(visible: boolean): void { this.visible = visible; }
		override toJSON(): object { return {}; }
		override focus(): void {
			this.element.tabIndex = -1;
			this.element.focus();
		}
		override dispose(): void {
			this.visibleAtDispose = this.visible;
			this.disposed = true;
			super.dispose();
		}
	}

	for (const hasDraft of [false, true]) {
		test(`new-session panes have a blank full-width drag area that preserves toolbar clicks and resize boundaries (draft: ${hasDraft})`, () => {
			const store = disposables.add(new DisposableStore());
			const { instantiationService, chatViews } = createSessionViewTestServices(store);
			const session = hasDraft ? createTestActiveSession('draft', false) : undefined;
			stubSessionsHostLayout(instantiationService);
			const view = store.add(instantiationService.createInstance(SessionView, undefined));
			const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
			append(append(workbench, $('.part.sessionspart.sessions-chat-surface')), view.element);
			store.add(toDisposable(() => workbench.remove()));
			const transfer = LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>();
			store.add(toDisposable(() => transfer.clearData(DraggedSessionIdentifier.prototype)));
			view.openPane(testPaneOf(session), {});
			view.layout(400, 200, 0, 0);
			const dragArea = view.element.querySelector<HTMLElement>('.chat-composite-bar-toolbar-floating')!;
			const toolbar = dragArea.querySelector<HTMLElement>('.chat-composite-bar-toolbar')!;
			const bounds = view.element.getBoundingClientRect();
			const dragFrom = (target: HTMLElement, x: number, y: number) => {
				target.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, clientX: bounds.left + x, clientY: bounds.top + y }));
				const event = new DragEvent(EventType.DRAG_START, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
				dragArea.dispatchEvent(event);
				const result = {
					blocked: event.defaultPrevented,
					payload: event.dataTransfer!.getData(SessionsDataTransfers.SESSION),
					identifier: transfer.getData(DraggedSessionIdentifier.prototype)?.[0],
				};
				dragArea.dispatchEvent(new DragEvent(EventType.DRAG_END));
				return result;
			};
			const positions = [[5, 16], [6, 16], [395, 16], [394, 16], [100, 5], [100, 6], [100, 16]];
			const results = positions.map(([x, y]) => dragFrom(dragArea, x, y));
			const blocked = { blocked: true, payload: '', identifier: undefined };
			const allowed = {
				blocked: false,
				payload: JSON.stringify({ sessionId: session?.sessionId, resource: session?.resource.toString() }),
				identifier: new DraggedSessionIdentifier(session?.sessionId, session?.resource),
			};
			const snapshot = {
				draggable: dragArea.draggable,
				width: dragArea.getBoundingClientRect().width,
				cursor: mainWindow.getComputedStyle(dragArea).cursor,
				label: dragArea.getAttribute('aria-label'),
				hasTitle: dragArea.querySelector('.chat-composite-bar-session-title') !== null,
				hitTarget: mainWindow.document.elementFromPoint(bounds.left + 100, bounds.top + 16) === dragArea,
				contentHeight: chatViews.at(-1)?.layouts.at(-1)?.height,
				results,
				toolbar: dragFrom(toolbar, 100, 16),
				cleaned: !transfer.hasData(DraggedSessionIdentifier.prototype),
			};
			session?.isCreated.set(true, undefined);
			assert.deepStrictEqual({ ...snapshot, hiddenAfterCreation: session ? dragArea.style.display === 'none' : false }, {
				draggable: true,
				width: 400,
				cursor: 'grab',
				label: 'New Session',
				hasTitle: false,
				hitTarget: true,
				contentHeight: 200,
				results: [blocked, allowed, blocked, allowed, blocked, allowed, allowed],
				toolbar: blocked,
				cleaned: true,
				hiddenAfterCreation: hasDraft,
			});
		});
	}

	for (const preserve of [false, true]) {
		test(`clearing a draft respects composer preservation (preserve: ${preserve})`, () => {
			const store = disposables.add(new DisposableStore());
			const { instantiationService } = createSessionViewTestServices(store);
			const createdViews: TestNewSessionView[] = [];
			instantiationService.stub(IChatViewFactory, new class extends mock<IChatViewFactory>() {
				override createNewChatView(): AbstractChatView {
					const view = new class extends TestNewSessionView {
						override get preserveOnSessionClear(): boolean { return preserve; }
					}();
					createdViews.push(view);
					return view;
				}
			}());
			stubSessionsHostLayout(instantiationService);
			const host = store.add(instantiationService.createInstance(SessionView, undefined));
			host.openPane(testPaneOf(createTestActiveSession('draft', false)), {});
			const composer = createdViews[0];
			composer.element.textContent = 'Keep this prompt';
			const observer = new MutationObserver(() => { });
			store.add(toDisposable(() => observer.disconnect()));
			observer.observe(host.element, { childList: true, subtree: true });
			host.openPane(testPaneOf(undefined), {});
			assert.deepStrictEqual({
				viewCount: createdViews.length,
				disposed: composer.disposed,
				detached: observer.takeRecords().some(record => Array.from(record.removedNodes).includes(composer.element)),
				prompt: createdViews[createdViews.length - 1].element.textContent,
			}, {
				viewCount: preserve ? 1 : 2,
				disposed: !preserve,
				detached: !preserve,
				prompt: preserve ? 'Keep this prompt' : '',
			});
		});
	}

	test('a composer that sends a draft\'s first request stays with it also as its pane clears its draft, such as for a workspace-less draft: the pane gets a composer of its own, which the next draft keeps', () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService } = createSessionViewTestServices(store);
		const createdViews: TestNewSessionView[] = [];
		instantiationService.stub(IChatViewFactory, new class extends mock<IChatViewFactory>() {
			override createNewChatView(): AbstractChatView {
				// Kept as its pane clears its draft, as a composer of a workspace-less draft is
				const view = new class extends TestNewSessionView {
					override get preserveOnSessionClear(): boolean { return true; }
				}();
				createdViews.push(view);
				return view;
			}
		}());
		stubSessionsHostLayout(instantiationService);
		const host = store.add(instantiationService.createInstance(SessionView, undefined));

		host.openPane(testPaneOf(createTestActiveSession('sending', false, { isNewSessionRequestInProgress: constObservable(true) })), {});
		host.openPane(testPaneOf(undefined), {});
		host.openPane(testPaneOf(createTestActiveSession('next', false)), {});

		assert.deepStrictEqual({
			disposed: createdViews.map(view => view.disposed),
			shown: createdViews.findIndex(view => host.element.contains(view.element)),
		}, {
			disposed: [true, false],
			shown: 1,
		});
	});

	test('is a pane host in the host it is created in, for as long as it lives', () => {
		const { instantiationService, sessionHostService } = createSessionViewTestServices(disposables);
		stubSessionsHostLayout(instantiationService);
		const view = instantiationService.createInstance(SessionView, undefined);
		view.openPane(testPaneOf(createTestActiveSession('a')), {});
		const shown = sessionHostService.hosts.get().map(host => ({ kind: host.kind, parent: host.parent?.kind, session: host.session.get()?.sessionId }));
		view.dispose();
		const disposed = sessionHostService.hosts.get().map(host => host.kind);

		assert.deepStrictEqual({ shown, disposed }, {
			shown: [{ kind: SessionHostKind.MainWindow, parent: undefined, session: undefined }, { kind: SessionHostKind.Pane, parent: SessionHostKind.MainWindow, session: 'a' }],
			disposed: [SessionHostKind.MainWindow],
		});
	});

	test('disposes what its chat groups show, such as a composer whose input clears as it goes away, while the services of its scope that created them are still there: they dispose after it', () => {
		const { instantiationService, chatViews } = createSessionViewTestServices(disposables);
		const events: string[] = [];
		// The services of the view's own scope, which what it shows is created with
		const createChild = instantiationService.createChild;
		instantiationService.createChild = (...args: Parameters<typeof createChild>) => {
			const child = createChild.apply(instantiationService, args);
			const disposeChild = child.dispose;
			child.dispose = () => {
				events.push('dispose services');
				disposeChild.apply(child);
			};
			return child;
		};
		stubSessionsHostLayout(instantiationService);
		const view = instantiationService.createInstance(SessionView, undefined);
		instantiationService.createChild = createChild;
		view.openPane(testPaneOf(createTestActiveSession('a')), {});
		// What the chat group of the session shows
		const composer = chatViews.find(chatView => !chatView.disposed)!;
		const disposeComposer = composer.dispose;
		composer.dispose = () => {
			events.push('dispose composer');
			disposeComposer.apply(composer);
		};

		view.dispose();

		assert.deepStrictEqual(events, ['dispose composer', 'dispose services']);
	});

	test('forwards workspace selection to the actual standalone or active group view', () => {
		const folder = URI.file('/requested');
		const options: ISelectWorkspaceOptions = { providerId: 'provider', isDefault: true };
		const calls: { folder: URI; options?: ISelectWorkspaceOptions }[] = [];
		const target = disposables.add(new class extends TestNewSessionView {
			override selectWorkspace(folder: URI, options?: ISelectWorkspaceOptions): WorkspaceSelectionResult {
				calls.push({ folder, options });
				return 'preserved';
			}
		}());
		const missingPicker = disposables.add(new TestNewSessionView());
		const currentView = { value: undefined as AbstractChatView | undefined };
		const group: ChatGroupView = Object.assign(Object.create(ChatGroupView.prototype), { _currentView: currentView });
		const groups: ChatGroupsView = Object.assign(Object.create(ChatGroupsView.prototype), { _activeGroup: { view: group } });
		const standalone = observableValue<AbstractChatView | undefined>('standalone', undefined);
		const sessionView: SessionView = Object.assign(Object.create(SessionView.prototype), { _headerHeight: observableValue('headerHeight', 0), _standaloneView: standalone, _preparationView: constObservable(undefined), _groupsView: groups });
		const results = [sessionView.selectWorkspace(folder, options)];
		currentView.value = missingPicker;
		results.push(sessionView.selectWorkspace(folder, options));
		currentView.value = target;
		results.push(sessionView.selectWorkspace(folder, options));
		currentView.value = missingPicker;
		standalone.set(target, undefined);
		results.push(sessionView.selectWorkspace(folder, options));
		assert.deepStrictEqual({ results, calls }, {
			results: ['notReady', 'notReady', 'preserved', 'preserved'],
			calls: [{ folder, options }, { folder, options }],
		});
	});

	test('a selection for the new chat the user saw is neither read nor made while the view is hidden, such as behind a custom view', () => {
		const selected: string[] = [];
		const view: SessionView = Object.assign(Object.create(SessionView.prototype), {
			_isPartVisible: true,
			_isLeafVisible: true,
			_standaloneView: { get: () => undefined },
			_preparationView: constObservable(undefined),
			_groupsView: {
				getWorkspaceSelectionId: () => 7,
				selectWorkspace: (folder: URI) => { selected.push(folder.path); return 'applied'; },
			},
		});
		const folder = URI.file('/work/new');
		const read = () => ({ id: view.getWorkspaceSelectionId(), expecting: view.selectWorkspace(folder, { expectedSelectionId: 7 }), plain: view.selectWorkspace(folder) });
		const shown = read();
		Reflect.set(view, '_isPartVisible', false);

		assert.deepStrictEqual({ shown, hidden: read(), selected }, {
			shown: { id: 7, expecting: 'applied', plain: 'applied' },
			hidden: { id: undefined, expecting: 'notReady', plain: 'applied' },
			selected: ['/work/new', '/work/new', '/work/new'],
		});
	});

	test('forwards effective visibility (part and grid leaf) to the hosted chat view', () => {
		const forwarded: boolean[] = [];
		// Created from the prototype so the internal visibility helpers are present.
		const view: SessionView = Object.assign(Object.create(SessionView.prototype), {
			_headerHeight: observableValue('headerHeight', 0),
			_isPartVisible: true,
			_isLeafVisible: true,
			_isVisibleObs: observableValue('visible', true),
			_lastLayout: undefined,
			_groupsView: { setSessionVisible: (visible: boolean) => forwarded.push(visible) },
			_standaloneView: { get: () => undefined },
			_preparationView: constObservable(undefined),
		});

		// A sibling session is maximized, hiding this leaf.
		view.setVisible(false);
		// The whole sessions part is hidden while the leaf is still hidden.
		view.setPartVisible(false);
		// Leaving the maximized state must not reveal the chat while the part is hidden.
		view.setVisible(true);
		// Showing the part again reveals the chat.
		view.setPartVisible(true);

		assert.deepStrictEqual(forwarded, [false, true]);
	});

	test('quiets inactive chat chrome without changing its layout and reveals it for hover or keyboard focus', () => {
		const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.monaco-reduce-motion'));
		disposables.add(toDisposable(() => workbench.remove()));
		const part = append(workbench, $('.part.sessionspart.sessions-chat-surface'));
		const session = append(part, $('.session-view.is-active'));
		const content = append(session, $('.session-view-content'));
		const group = append(content, $('.chat-group-view.active-group'));
		const surface = append(group, $('.chat-group-view-surface'));
		const header = append(surface, $('.chat-composite-bar.session-header-bar'));
		const action = append(header, $('button'));
		const chat = append(surface, $('.interactive-session'));
		const timeline = append(chat, $('.prompt-timeline-rail'));
		const input = append(chat, $('.interactive-input-part'));
		const persistentContent = append(input, $('.chat-input-persistent-content'));
		const pills = append(persistentContent, $('.chat-pills'));
		const banner = append(persistentContent, $('.session-input-banner'));
		workbench.style.setProperty('--session-view-background', 'rgb(32, 32, 32)');
		workbench.style.setProperty('--vscode-inactiveSessionView-background', 'rgb(16, 16, 16)');
		header.style.height = '32px';
		pills.style.height = '22px';

		const readChrome = () => ({
			headerOpacity: mainWindow.getComputedStyle(header).opacity,
			headerHeight: header.getBoundingClientRect().height,
			timelineVisibility: mainWindow.getComputedStyle(timeline).visibility,
			pillsVisibility: mainWindow.getComputedStyle(pills).visibility,
			pillsHeight: pills.getBoundingClientRect().height,
			bannerVisibility: mainWindow.getComputedStyle(banner).visibility,
		});
		const visible = { headerOpacity: '1', headerHeight: 32, timelineVisibility: 'visible', pillsVisibility: 'visible', pillsHeight: 22, bannerVisibility: 'visible' };
		const quiet = { ...visible, headerOpacity: '0', timelineVisibility: 'hidden', pillsVisibility: 'hidden' };
		const states = [readChrome()];
		session.classList.remove('is-active');
		states.push(readChrome());
		session.classList.add('hovered');
		group.classList.add('hovered');
		states.push(readChrome());
		session.classList.remove('hovered');
		group.classList.remove('hovered');
		action.focus();
		states.push(readChrome());
		action.blur();
		session.classList.add('is-active');
		group.classList.remove('active-group');
		states.push(readChrome());
		group.classList.add('hovered');
		states.push(readChrome());
		group.classList.remove('hovered');
		action.focus();
		states.push(readChrome());
		action.blur();
		states.push(readChrome());
		workbench.classList.add('session-comparison-grid-active');
		states.push(readChrome());
		workbench.classList.remove('session-comparison-grid-active');
		group.classList.add('active-group');
		states.push(readChrome());

		assert.deepStrictEqual(states, [visible, quiet, visible, visible, quiet, visible, visible, quiet, visible, visible]);
	});

	test('reveals only the targeted chat group while retaining session-wide outer header reveal', () => {
		const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.monaco-reduce-motion'));
		disposables.add(toDisposable(() => workbench.remove()));
		const part = append(workbench, $('.part.sessionspart.sessions-chat-surface'));
		const session = append(part, $('.session-view'));
		const headerHost = append(session, $('.session-view-centered-content'));
		const outerHeader = append(headerHost, $('.chat-composite-bar.session-header-bar'));
		const outerAction = append(outerHeader, $('button'));
		const content = append(session, $('.session-view-content'));
		const groups = [true, false].map(active => {
			const group = append(content, $(active ? '.chat-group-view.active-group' : '.chat-group-view'));
			const surface = append(group, $('.chat-group-view-surface'));
			const header = append(surface, $('.chat-composite-bar.session-header-bar'));
			const action = append(header, $('button'));
			const chat = append(surface, $('.interactive-session'));
			const list = append(chat, $('.interactive-list'));
			const transcriptAction = append(list, $('.monaco-button'));
			const timeline = append(chat, $('.prompt-timeline-rail'));
			const persistentContent = append(chat, $('.chat-input-persistent-content'));
			const pills = append(persistentContent, $('.chat-pills'));
			return { group, header, action, list, transcriptAction, timeline, pills };
		});
		const readState = () => ({
			outerHeaderOpacity: mainWindow.getComputedStyle(outerHeader).opacity,
			groups: groups.map(({ header, list, transcriptAction, timeline, pills }) => {
				const transcriptOpacity = Number.parseFloat(mainWindow.getComputedStyle(list).opacity);
				return {
					headerOpacity: mainWindow.getComputedStyle(header).opacity,
					timelineVisibility: mainWindow.getComputedStyle(timeline).visibility,
					pillsVisibility: mainWindow.getComputedStyle(pills).visibility,
					transcriptOpacity,
					bubbleOpacity: mainWindow.getComputedStyle(list).getPropertyValue('--session-view-bubble-background-opacity').trim(),
					effectiveActionOpacity: Math.round(transcriptOpacity * Number.parseFloat(mainWindow.getComputedStyle(transcriptAction).opacity) * 1000) / 1000,
				};
			}),
		});
		const quiet = { headerOpacity: '0', timelineVisibility: 'hidden', pillsVisibility: 'hidden', transcriptOpacity: 0.85, bubbleOpacity: '0', effectiveActionOpacity: 0.6 };
		const revealed = { ...quiet, headerOpacity: '1', timelineVisibility: 'visible', pillsVisibility: 'visible', transcriptOpacity: 1, bubbleOpacity: '0.75' };
		const active = { ...revealed, bubbleOpacity: '1', effectiveActionOpacity: 1 };
		for (const theme of ['vs', 'vs-dark']) {
			workbench.classList.add(theme);
			for (const sessionActive of [false, true]) {
				session.classList.toggle('is-active', sessionActive);
				const remembered = sessionActive ? active : quiet;
				const states = [readState()];
				session.classList.add('hovered');
				states.push(readState());
				groups[1].group.classList.add('hovered');
				states.push(readState());
				groups[1].group.classList.remove('hovered');
				groups[0].group.classList.add('hovered');
				states.push(readState());
				groups[0].group.classList.remove('hovered');
				session.classList.remove('hovered');
				groups[1].action.focus();
				states.push(readState());
				groups[0].action.focus();
				states.push(readState());
				outerAction.focus();
				states.push(readState());
				outerAction.blur();
				workbench.classList.add('session-comparison-grid-active');
				states.push(readState());
				workbench.classList.remove('session-comparison-grid-active');

				assert.deepStrictEqual(states, [
					{ outerHeaderOpacity: sessionActive ? '1' : '0', groups: [remembered, quiet] },
					{ outerHeaderOpacity: '1', groups: [remembered, quiet] },
					{ outerHeaderOpacity: '1', groups: [remembered, revealed] },
					{ outerHeaderOpacity: '1', groups: [sessionActive ? active : revealed, quiet] },
					{ outerHeaderOpacity: '1', groups: [remembered, revealed] },
					{ outerHeaderOpacity: '1', groups: [sessionActive ? active : revealed, quiet] },
					{ outerHeaderOpacity: '1', groups: [remembered, quiet] },
					{ outerHeaderOpacity: '1', groups: [active, active] },
				], `${theme}, active session: ${sessionActive}`);
			}
			workbench.classList.remove(theme);
		}
	});

	test('retains session-wide hover and focus reveal for standalone chats', () => {
		const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.monaco-reduce-motion'));
		disposables.add(toDisposable(() => workbench.remove()));
		const session = append(workbench, $('.session-view'));
		const headerHost = append(session, $('.session-view-centered-content'));
		const header = append(headerHost, $('.chat-composite-bar.session-header-bar'));
		const action = append(header, $('button'));
		const content = append(session, $('.session-view-content'));
		const view = append(content, $('.chat-view.sessions-chat'));
		const chat = append(view, $('.interactive-session'));
		const list = append(chat, $('.interactive-list'));
		const timeline = append(chat, $('.prompt-timeline-rail'));
		const persistentContent = append(chat, $('.chat-input-persistent-content'));
		const pills = append(persistentContent, $('.chat-pills'));
		const readState = () => ({
			headerOpacity: mainWindow.getComputedStyle(header).opacity,
			transcriptOpacity: mainWindow.getComputedStyle(list).opacity,
			timelineVisibility: mainWindow.getComputedStyle(timeline).visibility,
			pillsVisibility: mainWindow.getComputedStyle(pills).visibility,
		});
		const states = [readState()];
		session.classList.add('hovered');
		states.push(readState());
		session.classList.remove('hovered');
		action.focus();
		states.push(readState());
		action.blur();
		states.push(readState());
		session.classList.add('is-active');
		states.push(readState());
		const quiet = { headerOpacity: '0', transcriptOpacity: '0.85', timelineVisibility: 'hidden', pillsVisibility: 'hidden' };
		const revealed = { headerOpacity: '1', transcriptOpacity: '1', timelineVisibility: 'visible', pillsVisibility: 'visible' };
		assert.deepStrictEqual(states, [quiet, revealed, revealed, quiet, revealed]);
	});

	test('recesses custom chat backgrounds below content and uses solid surfaces in high contrast', () => {
		const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
		disposables.add(toDisposable(() => workbench.remove()));
		const part = append(workbench, $('.part.sessionspart.sessions-chat-surface.has-chat-background'));
		const session = append(part, $('.session-view.is-active'));
		const headerHost = append(session, $('.session-view-centered-content'));
		const header = append(headerHost, $('.chat-composite-bar.session-header-bar'));
		const action = append(header, $('button'));
		const content = append(session, $('.session-view-content'));
		const group = append(content, $('.chat-group-view.active-group'));
		const surface = append(group, $('.chat-group-view-surface'));
		const replica = append(surface, $('.sessions-chat-background-replica-viewport'));
		workbench.style.setProperty('--vscode-inactiveSessionView-background', 'rgb(0, 0, 0)');
		workbench.style.setProperty('--session-view-background', 'rgb(32, 32, 32)');
		const readVeil = (element: HTMLElement, pseudo = '::before') => {
			const style = mainWindow.getComputedStyle(element, pseudo);
			return { content: style.content, color: style.backgroundColor, pointerEvents: style.pointerEvents };
		};
		const active = readVeil(session);
		session.classList.remove('is-active');
		const inactive = readVeil(session);
		const inactiveReplica = readVeil(replica, '::after');
		const contentBackground = mainWindow.getComputedStyle(content).backgroundColor;
		const inactiveVeil = { content: '""', color: 'color(srgb 0 0 0 / 0.75)', pointerEvents: 'none' };
		const readHeader = () => ({
			hostPosition: mainWindow.getComputedStyle(headerHost).position,
			hostZIndex: mainWindow.getComputedStyle(headerHost).zIndex,
			veilZIndex: mainWindow.getComputedStyle(session, '::before').zIndex,
			opacity: mainWindow.getComputedStyle(header).opacity,
		});
		session.classList.add('hovered');
		const hoveredHeader = readHeader();
		session.classList.remove('hovered');
		const highContrast = [];
		for (const theme of ['hc-black', 'hc-light']) {
			workbench.classList.add(theme);
			action.focus();
			highContrast.push({ veil: readVeil(session), header: readHeader() });
			action.blur();
			workbench.classList.remove(theme);
		}
		session.classList.add('is-active');
		group.classList.remove('active-group');
		const splitInactive = readVeil(group);
		group.classList.add('active-group');

		assert.deepStrictEqual({
			active: active.content,
			inactive,
			inactiveReplica,
			contentBackground,
			hoveredHeader,
			highContrast,
			splitInactive,
			restored: readVeil(group).content,
		}, {
			active: 'none',
			inactive: inactiveVeil,
			inactiveReplica: inactiveVeil,
			contentBackground: 'rgba(0, 0, 0, 0)',
			hoveredHeader: { hostPosition: 'relative', hostZIndex: 'auto', veilZIndex: 'auto', opacity: '1' },
			highContrast: [
				{ veil: { content: '""', color: 'rgb(0, 0, 0)', pointerEvents: 'none' }, header: { hostPosition: 'relative', hostZIndex: 'auto', veilZIndex: 'auto', opacity: '1' } },
				{ veil: { content: '""', color: 'rgb(0, 0, 0)', pointerEvents: 'none' }, header: { hostPosition: 'relative', hostZIndex: 'auto', veilZIndex: 'auto', opacity: '1' } },
			],
			splitInactive: inactiveVeil,
			restored: 'none',
		});
	});

	test('keeps the inactive title hit target stable throughout reveal', () => {
		const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.monaco-enable-motion'));
		disposables.add(toDisposable(() => workbench.remove()));
		workbench.style.cssText = 'position: fixed; top: 0; left: 0; width: 300px; height: 100px; z-index: 1000;';
		const session = append(workbench, $('.session-view'));
		const headerHost = append(session, $('.session-view-centered-content'));
		const header = append(headerHost, $('.chat-composite-bar.session-header-bar'));
		header.style.height = '32px';
		const title = append(header, $('button', undefined, 'Chat title'));
		const bounds = title.getBoundingClientRect();
		const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
		const hiddenTarget = mainWindow.document.elementFromPoint(point.x, point.y);
		const hiddenStyle = mainWindow.getComputedStyle(header);
		const hidden = { opacity: hiddenStyle.opacity, pointerEvents: hiddenStyle.pointerEvents, transitionDuration: hiddenStyle.transitionDuration };
		session.classList.add('is-active');
		const revealedTarget = mainWindow.document.elementFromPoint(point.x, point.y);
		session.classList.remove('is-active');

		assert.deepStrictEqual({
			hidden,
			stableTarget: hiddenTarget === title && revealedTarget === title && mainWindow.document.elementFromPoint(point.x, point.y) === title,
		}, {
			hidden: { opacity: '0', pointerEvents: 'auto', transitionDuration: '0s' },
			stableTarget: true,
		});
	});

	test('exposes active state to shared editor tab presentation', () => {
		const element = document.createElement('div');
		element.classList.add('modern-ui-editor-tab-group');
		const view: SessionView = Object.assign(Object.create(SessionView.prototype), {
			_headerHeight: observableValue('headerHeight', 0),
			_isActive: true,
			element,
			themeService: { getColorTheme: () => ({ getColor: () => undefined, defines: () => false }) },
			_groupsView: { setSessionActive: () => { } },
			_standaloneView: { get: () => undefined },
			_preparationView: constObservable(undefined),
		});

		view.setActive(false);
		const inactiveClassName = element.className;
		view.setActive(true);

		assert.deepStrictEqual({
			inactiveClassName,
			activeClassName: element.className,
		}, {
			inactiveClassName: 'modern-ui-editor-tab-group',
			activeClassName: 'modern-ui-editor-tab-group modern-ui-editor-tab-group-active',
		});
	});

	test('lays out the header host and chat content at the full session width', () => {
		const element = document.createElement('div');
		const centeredContentContainer = document.createElement('div');
		const groupsLayout: number[] = [];
		const view: SessionView = Object.assign(Object.create(SessionView.prototype), {
			_headerHeight: observableValue('headerHeight', 0),
			_onDidChange: disposables.add(new Emitter<IViewSize | undefined>()),
			element,
			_isPartVisible: true,
			_isLeafVisible: true,
			_centeredContentContainer: centeredContentContainer,
			_header: { visible: true, height: 35 },
			_groupsView: { layout: (...dimensions: number[]) => groupsLayout.push(...dimensions) },
			_standaloneView: { get: () => undefined },
			_preparationView: constObservable(undefined),
		});

		view.layout(1200, 800, 10, 20);

		assert.deepStrictEqual({
			sessionSize: [element.style.width, element.style.height],
			headerHostSize: [centeredContentContainer.style.width, centeredContentContainer.style.height],
			groupsLayout,
		}, {
			sessionSize: ['1200px', '800px'],
			headerHostSize: ['1200px', '35px'],
			groupsLayout: [1200, 765, 45, 20, 0],
		});
	});

	test('deduplicates effective child sizes while respecting header and visibility changes', () => {
		const layouts: number[][] = [];
		const header = { visible: true, height: 35 };
		const element = document.createElement('div');
		const centeredContentContainer = document.createElement('div');
		const onDidChange = disposables.add(new Emitter<IViewSize | undefined>());
		const view: SessionView = Object.assign(Object.create(SessionView.prototype), {
			_headerHeight: observableValue('headerHeight', 0),
			_onDidChange: onDidChange,
			onDidChange: onDidChange.event,
			element,
			_isPartVisible: true,
			_isLeafVisible: true,
			_isVisibleObs: observableValue('visible', true),
			_centeredContentContainer: centeredContentContainer,
			_header: header,
			_groupsView: {
				layout: (...dimensions: number[]) => layouts.push(dimensions),
				setSessionVisible: () => { },
			},
			_standaloneView: { get: () => undefined },
			_preparationView: constObservable(undefined),
		});
		// The session grid re-reads the minimum height, which includes the header, when the view reports a constraint change.
		const minimumHeights = [view.minimumHeight];
		disposables.add(view.onDidChange(size => minimumHeights.push(size === undefined ? view.minimumHeight : -1)));
		view.layoutContainer(1200, 800, 10, 20);
		const beforeContents = { calls: layouts.length, headerWidth: centeredContentContainer.style.width };
		view.layoutContents();
		view.layout(1200, 800, 10, 20);
		header.height = 45;
		view.layoutContents();
		view.setVisible(false);
		view.layout(1000, 700, 30, 40);
		view.setVisible(true);
		view.layoutContents();
		header.visible = false;
		view.layoutContents();
		view.layout(1000, 0, 30, 40);
		view.layout(1000, 700, 30, 40);
		assert.deepStrictEqual({ beforeContents, layouts, minimumHeights }, {
			beforeContents: { calls: 0, headerWidth: '1200px' },
			layouts: [
				[1200, 765, 45, 20, 0],
				[1200, 755, 55, 20, 0],
				[1000, 655, 75, 40, 0],
				[1000, 700, 30, 40, 0],
				[1000, 700, 30, 40, 0],
			],
			minimumHeights: [200, 235, 245, 200],
		});
	});

	test('preserves the new-session composer while an uncreated draft is activated', () => {
		const createdViews: TestNewSessionView[] = [];
		const forwardedInstantiationServices: (IInstantiationService | undefined)[] = [];
		const forwardedOptions: IChatViewOptions[] = [];
		const hostVisible = observableValue('hostVisible', true);
		const shownSessions: Array<ISession | undefined> = [];
		const contentContainer = document.createElement('div');
		mainWindow.document.body.appendChild(contentContainer);
		disposables.add(toDisposable(() => contentContainer.remove()));
		const groupsElement = document.createElement('div');
		const groupsInput = document.createElement('textarea');
		groupsElement.appendChild(groupsInput);
		const isCreated = observableValue<boolean>('isCreated', false);
		const requestInProgress = observableValue('requestInProgress', false);
		const preparationProgress = observableValue<ISessionPreparationProgress | undefined>('preparationProgress', undefined);
		const session = new class extends mock<ISession>() {
			readonly isCreated = isCreated;
			override readonly status = isCreated.map(created => created ? SessionStatus.Completed : SessionStatus.Untitled);
			override readonly isNewSessionRequestInProgress = requestInProgress;
			override readonly preparationProgress = preparationProgress;
			override readonly mainChat = observableValue('mainChat', createTestActiveSession('draft').mainChat.get());
		}();
		const preparationViews: TestNewSessionView[] = [];
		const standaloneView = disposables.add(disposableObservableValue<AbstractChatView | undefined>('standalone', undefined));
		const openSessionDisposables = disposables.add(new DisposableStore());
		const scopedInstantiationService = new class extends mock<IInstantiationService>() { }();
		const view: SessionView = Object.assign(Object.create(SessionView.prototype), {
			_headerHeight: observableValue('headerHeight', 0),
			_bound: undefined,
			_sessionObs: observableValue<ISession | undefined>('session', undefined),
			_chatObs: observableValue('chat', undefined),
			_paneObs: observableValue('pane', undefined),
			_contentObs: observableValue<ISessionPaneContent | undefined>('content', undefined),
			_isVisibleObs: hostVisible,
			_openSessionDisposables: openSessionDisposables,
			_header: { setSession: () => { } },
			_groupsView: {
				element: groupsElement,
				setSession: (content: ISessionPaneContent | undefined) => shownSessions.push(content?.session),
				focus: () => groupsInput.focus(),
			},
			_standaloneView: standaloneView,
			_preparationView: observableValue<AbstractChatView | undefined>('preparation', undefined),
			_scopedInstantiationService: scopedInstantiationService,
			_floatingToolbar: { setSession: () => { } },
			_contentContainer: contentContainer,
			_chatViewFactory: {
				createChatView: () => {
					const created = new TestNewSessionView('chat');
					preparationViews.push(created);
					return created;
				},
				createNewChatView: (_isNewChatInSession: boolean, options: IChatViewOptions, instantiationService?: IInstantiationService) => {
					forwardedOptions.push(options);
					forwardedInstantiationServices.push(instantiationService);
					const created = new TestNewSessionView();
					createdViews.push(created);
					return created;
				},
			},
			_isActive: true,
			_isPartVisible: true,
			_isLeafVisible: true,
			_lastLayout: undefined,
			_handleContextKeys: () => ({ dispose: () => { } }),
		});

		view.openPane(testPaneOf(undefined), {});
		const initialElement = contentContainer.firstElementChild;
		view.openPane(testPaneOf(session), {});
		const draftElement = contentContainer.firstElementChild;
		createdViews[0].retainOnClear = true;
		view.openPane(testPaneOf(undefined), {});
		const preservedForClear = contentContainer.firstElementChild === initialElement;
		createdViews[0].retainOnClear = false;
		view.openPane(testPaneOf(session), {});
		view.focus();
		requestInProgress.set(true, undefined);
		const withoutPreparation = {
			retainedComposer: contentContainer.firstElementChild === initialElement,
			preparationViewCount: preparationViews.length,
			focused: mainWindow.document.activeElement === initialElement,
		};
		preparationProgress.set({ message: 'Preparing', cancel: () => { } }, undefined);
		preparationProgress.set({ message: 'Starting', cancel: () => { } }, undefined);
		const duringPreparation = {
			showsChat: contentContainer.firstElementChild === preparationViews[0].element,
			preparationViewCount: preparationViews.length,
			composerDisposed: createdViews[0].disposed,
			focused: mainWindow.document.activeElement === preparationViews[0].element,
			hostVisible: forwardedOptions[0].hostVisible?.get(),
		};
		requestInProgress.set(false, undefined);
		const afterCancellation = {
			restoredComposer: contentContainer.firstElementChild === initialElement,
			progressDisposed: preparationViews[0].disposed,
			focused: mainWindow.document.activeElement === initialElement,
		};
		requestInProgress.set(true, undefined);
		isCreated.set(true, undefined);

		assert.deepStrictEqual({
			createdViewCount: createdViews.length,
			preservedForDraft: draftElement === initialElement,
			preservedForClear,
			withoutPreparation,
			duringPreparation,
			afterCancellation,
			preparationViewsDisposed: preparationViews.every(view => view.disposed),
			disposedAfterCreation: createdViews[0].disposed,
			visibleAtDispose: createdViews[0].visibleAtDispose,
			finalElement: contentContainer.firstElementChild,
			focusedAfterCreation: mainWindow.document.activeElement === groupsInput,
			shownSessions,
			forwardedInstantiationServices,
			sameHostVisibility: forwardedOptions[0].hostVisible === hostVisible,
		}, {
			createdViewCount: 1,
			preservedForDraft: true,
			preservedForClear: true,
			withoutPreparation: { retainedComposer: true, preparationViewCount: 0, focused: true },
			duringPreparation: { showsChat: true, preparationViewCount: 1, composerDisposed: false, focused: true, hostVisible: true },
			afterCancellation: { restoredComposer: true, progressDisposed: true, focused: true },
			preparationViewsDisposed: true,
			disposedAfterCreation: true,
			visibleAtDispose: false,
			finalElement: groupsElement,
			focusedAfterCreation: true,
			shownSessions: [undefined, undefined, undefined, undefined, session],
			forwardedInstantiationServices: [scopedInstantiationService],
			sameHostVisibility: true,
		});
	});

	test('does not recreate a chat view when preparation ends during disposal', () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService } = createSessionViewTestServices(store);
		const requestInProgress = observableValue('requestInProgress', true);
		const session = createTestActiveSession('draft', true, { isNewSessionRequestInProgress: requestInProgress });
		const createdViews: TestNewSessionView[] = [];
		const requestedKinds: ChatViewKind[] = [];

		class PreparingChatView extends TestNewSessionView {
			override dispose(): void {
				super.dispose();
				if (this.kind === 'chat') {
					requestInProgress.set(false, undefined);
				}
			}
		}

		const createView = (kind: ChatViewKind, scopedInstantiationService: IInstantiationService | undefined) => {
			assert.ok(scopedInstantiationService);
			requestedKinds.push(kind);
			const view = scopedInstantiationService.createInstance(PreparingChatView, kind);
			createdViews.push(view);
			return view;
		};
		instantiationService.stub(IChatViewFactory, new class extends mock<IChatViewFactory>() {
			override createChatView(scopedInstantiationService?: IInstantiationService): AbstractChatView {
				return createView('chat', scopedInstantiationService);
			}
			override createNewChatView(isNewChatInSession: boolean, _options: IChatViewOptions, scopedInstantiationService?: IInstantiationService): AbstractChatView {
				return createView(isNewChatInSession ? 'newChatInSession' : 'newSession', scopedInstantiationService);
			}
		}());
		stubSessionsHostLayout(instantiationService);
		const view = store.add(instantiationService.createInstance(SessionView, undefined));
		view.openPane(testPaneOf(session), {});
		session.isCreated.set(false, undefined);

		view.dispose();

		assert.deepStrictEqual({
			requestedKinds,
			disposed: createdViews.map(view => view.disposed),
			requestInProgress: requestInProgress.get(),
		}, {
			requestedKinds: ['newChatInSession', 'chat'],
			disposed: [true, true],
			requestInProgress: false,
		});
	});

	test('clearing a draft normally replaces the composer unless it requests in-place reuse', () => {
		const { instantiationService, chatViews } = createSessionViewTestServices(disposables);
		stubSessionsHostLayout(instantiationService);
		const view = disposables.add(instantiationService.createInstance(SessionView, undefined));
		const session = createTestActiveSession('draft', false);
		view.openPane(testPaneOf(undefined), {});
		const original = chatViews[0];
		original.input.value = 'Previous draft';
		view.openPane(testPaneOf(session), {});
		view.openPane(testPaneOf(undefined), {});
		assert.deepStrictEqual({
			count: chatViews.length,
			disposed: original.disposed,
			draft: chatViews[chatViews.length - 1].input.value,
		}, { count: 2, disposed: true, draft: '' });
	});

	test('preserves external focus when creation replaces the preparation view', () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService, chatViews } = createSessionViewTestServices(store);
		const requestInProgress = observableValue('requestInProgress', false);
		const preparationProgress = observableValue<ISessionPreparationProgress | undefined>('preparationProgress', undefined);
		const session = createTestActiveSession('draft', false, {
			isNewSessionRequestInProgress: requestInProgress,
			preparationProgress,
		});
		stubSessionsHostLayout(instantiationService);
		const view = store.add(instantiationService.createInstance(SessionView, undefined));
		const externalControl = document.createElement('button');
		mainWindow.document.body.append(view.element, externalControl);
		store.add(toDisposable(() => {
			view.element.remove();
			externalControl.remove();
		}));

		view.openPane(testPaneOf(session), {});
		view.focus();
		requestInProgress.set(true, undefined);
		preparationProgress.set({ message: 'Preparing', cancel: () => { } }, undefined);
		const preparationView = chatViews.at(-1)!;
		const showedPreparationView = view.element.contains(preparationView.element);
		externalControl.focus();
		session.isCreated.set(true, undefined);
		const createdView = chatViews.at(-1)!;

		assert.deepStrictEqual({
			showedPreparationView,
			preparationViewDisposed: preparationView.disposed,
			showsCreatedSession: createdView !== preparationView && view.element.contains(createdView.element),
			externalFocusPreserved: mainWindow.document.activeElement === externalControl,
		}, {
			showedPreparationView: true,
			preparationViewDisposed: true,
			showsCreatedSession: true,
			externalFocusPreserved: true,
		});
	});

	test('a composer that sends a draft\'s first request stays with it: another draft in the pane gets a composer of its own, also before preparation progress shows', () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService, chatViews } = createSessionViewTestServices(store);
		stubSessionsHostLayout(instantiationService);
		const preparing = createTestActiveSession('preparing', false, {
			isNewSessionRequestInProgress: constObservable(true),
			preparationProgress: constObservable({ message: 'Starting Dev Container', cancel: () => { } }),
		});
		const sending = createTestActiveSession('sending', false, { isNewSessionRequestInProgress: constObservable(true) });
		const view = store.add(instantiationService.createInstance(SessionView, undefined));

		view.openPane(testPaneOf(preparing), {});
		view.openPane(testPaneOf(sending), {});
		view.openPane(testPaneOf(createTestActiveSession('next', false)), {});
		view.openPane(testPaneOf(createTestActiveSession('other', false)), {});

		assert.deepStrictEqual({
			views: chatViews.map(chatView => ({ kind: chatView.kind, disposed: chatView.disposed })),
			shown: chatViews.findIndex(chatView => view.element.contains(chatView.element)),
		}, {
			// The composers of the sending drafts and the preparation view go with them; the next drafts share a composer of their own.
			views: [{ kind: 'newSession', disposed: true }, { kind: 'chat', disposed: true }, { kind: 'newSession', disposed: true }, { kind: 'newSession', disposed: false }],
			shown: 3,
		});
	});

	test('shows the session activity bar in the new-session view and beside existing chats while the session is active', () => {
		const store = disposables.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkbenchLayoutService, new class extends TestLayoutService {
			readonly agentWorkbenchLayout = AgentWorkbenchLayout.Desktop;
		}());
		// Give the Session Activity Bar an entry, as the desktop Add Tab actions do.
		instantiationService.stub(IMenuService, new class extends TestMenuService {
			override createMenu(id: MenuId, contextKeyService: IContextKeyService): IMenu {
				const menu = super.createMenu(id, contextKeyService);
				return id === Menus.SessionActivityBar
					? { ...menu, getActions: () => [['navigation', [instantiationService.createInstance(MenuItemAction, { id: 'test.browser', title: 'Browser' }, undefined, undefined, undefined, undefined)]]] }
					: menu;
			}
		}());
		instantiationService.stub(ISessionActivityBarActivityService, store.add(new SessionActivityBarActivityService()));
		const { configurationService, chatViews } = createSessionViewTestServices(store, instantiationService);
		configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_SETTING, true);
		const chatLayout = () => ({
			width: chatViews.at(-1)?.layouts.at(-1)?.width,
			headerWidth: view.element.querySelector<HTMLElement>('.session-view-centered-content')?.style.width,
		});
		const session = createTestActiveSession('draft', false);
		stubSessionsHostLayout(instantiationService);
		const view = store.add(instantiationService.createInstance(SessionView, undefined));
		mainWindow.document.body.appendChild(view.element);
		store.add(toDisposable(() => view.element.remove()));
		const activityBars = () => ({
			standalone: !!view.element.querySelector(':scope > .session-activity-bar:not(.inactive)'),
			group: !!view.element.querySelector('.chat-group-view > .session-activity-bar:not(.inactive)'),
		});

		view.layout(1000, 600, 0, 0);
		view.openPane(testPaneOf(session), {});
		const draft = { ...activityBars(), chatLayout: chatLayout() };
		session.isCreated.set(true, undefined);
		const created = { ...activityBars(), chatLayout: chatLayout() };
		view.setActive(false);
		const inactiveSession = { ...activityBars(), chatLayout: chatLayout() };

		assert.deepStrictEqual({ draft, created, inactiveSession }, {
			// The chat to the left of the strip's column; the header spans the full width.
			draft: { standalone: true, group: false, chatLayout: { width: 966, headerWidth: '1000px' } },
			created: { standalone: false, group: true, chatLayout: { width: 966, headerWidth: '1000px' } },
			inactiveSession: { standalone: false, group: false, chatLayout: { width: 966, headerWidth: '1000px' } },
		});
	});

	test('updates header replacement when chat tab presentation changes', async () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService, configurationService } = createSessionViewTestServices(store);
		const session = createTestActiveSession('session');

		stubSessionsHostLayout(instantiationService);
		const view = store.add(instantiationService.createInstance(SessionView, undefined));
		mainWindow.document.body.appendChild(view.element);
		store.add({ dispose: () => view.element.remove() });
		view.openPane(testPaneOf(session), {});

		const getState = () => ({
			headerDisplay: view.element.querySelector<HTMLElement>('.session-header-bar')?.style.display,
			tabBarDisplay: view.element.querySelector<HTMLElement>('.chat-groups-view .session-chat-tabs-bar')?.style.display,
			tabsReplaceHeader: view.element.classList.contains('tabs-replace-header'),
		});
		const setChatTabsMode = async (mode: SessionsChatTabsMode) => {
			await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
				change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
				affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
			});
		};

		const multiple = getState();
		await setChatTabsMode(SessionsChatTabsMode.Single);
		const single = getState();
		const groupsView = Reflect.get(view, '_groupsView') as { _setGroupCount(count: number): void };
		groupsView._setGroupCount(2);
		const singleSideBySide = getState();
		await setChatTabsMode(SessionsChatTabsMode.Multiple);
		const multipleSideBySide = getState();
		groupsView._setGroupCount(1);
		await setChatTabsMode(SessionsChatTabsMode.Multiple);

		assert.deepStrictEqual({
			multiple,
			single,
			singleSideBySide,
			multipleSideBySide,
			restoredMultiple: getState(),
		}, {
			multiple: { headerDisplay: 'none', tabBarDisplay: '', tabsReplaceHeader: true },
			single: { headerDisplay: '', tabBarDisplay: 'none', tabsReplaceHeader: false },
			singleSideBySide: { headerDisplay: 'none', tabBarDisplay: 'none', tabsReplaceHeader: false },
			multipleSideBySide: { headerDisplay: 'none', tabBarDisplay: '', tabsReplaceHeader: true },
			restoredMultiple: { headerDisplay: 'none', tabBarDisplay: '', tabsReplaceHeader: true },
		});
	});

	test('forwards the session grid gap to split chats', async () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService } = createSessionViewTestServices(store);
		const session = createTestActiveSession('split-gap', true, { chatCount: 2 });
		stubSessionsHostLayout(instantiationService);
		const view = store.add(instantiationService.createInstance(SessionView, undefined));
		mainWindow.document.body.appendChild(view.element);
		store.add(toDisposable(() => view.element.remove()));
		view.openPane(testPaneOf(session), {});
		view.layoutContainer(800, 600, 0, 0);
		view.layoutContents(4);

		const chats = session.chats.get();
		await view.openChatToSide(chats[1].resource, chats[0].resource);

		const snapshot = () => ({
			hasGaps: view.element.querySelector('.chat-groups-view')?.classList.contains('chat-groups-view-has-gaps'),
			independentChatGroups: view.element.classList.contains('independent-chat-groups'),
			gapSashes: view.element.querySelectorAll(`.${GRID_GAP_SASH_CLASS}`).length,
		});
		const defaultDensity = snapshot();
		view.layoutContents(0);
		const compactDensity = snapshot();
		view.layoutContents(4);

		assert.deepStrictEqual({ defaultDensity, compactDensity, restoredDefaultDensity: snapshot() }, {
			defaultDensity: { hasGaps: true, independentChatGroups: true, gapSashes: 1 },
			compactDensity: { hasGaps: false, independentChatGroups: false, gapSashes: 0 },
			restoredDefaultDensity: { hasGaps: true, independentChatGroups: true, gapSashes: 1 },
		});
	});
});
