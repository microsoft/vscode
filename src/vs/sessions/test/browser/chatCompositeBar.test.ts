/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { $, addDisposableListener, append, EventType, scheduleAtNextAnimationFrame } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Separator } from '../../../base/common/actions.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Color } from '../../../base/common/color.js';
import { timeout } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { ResolvedKeybinding } from '../../../base/common/keybindings.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { constObservable, IObservable, IReader, ISettableObservable, observableValue, transaction } from '../../../base/common/observable.js';
import { isLinux } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../platform/accessibility/test/common/testAccessibilityService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { extractChatReferenceDropData } from '../../../platform/dnd/browser/dnd.js';
import { TestInstantiationService } from '../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { IMenu, IMenuService, MenuId, MenuItemAction } from '../../../platform/actions/common/actions.js';
import { DEFAULT_EDITOR_PART_OPTIONS } from '../../../workbench/browser/parts/editor/editor.js';
import { IEditorPartOptions, IEditorPartOptionsChangeEvent } from '../../../workbench/common/editor.js';
import { IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { workbenchInstantiationService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { ChatCompositeBar, IChatCompositeBarDelegate } from '../../../workbench/contrib/sessions/browser/parts/chatCompositeBar.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { getSessionChatDragData, isSessionChatDrag, registerSessionChatDragEndHandler } from '../../../workbench/contrib/sessions/browser/dnd.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ADD_CHAT_TO_SESSION_COMMAND_ID, ARCHIVE_CHAT_COMMAND_ID, CLOSE_CHAT_COMMAND_ID, CLOSE_OTHER_CHATS_COMMAND_ID, RENAME_CHAT_COMMAND_ID, RENAME_SESSION_COMMAND_ID, UNARCHIVE_CHAT_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SESSIONS_LIST_MARK_UNREAD_COMMAND_ID } from '../../../workbench/common/chatSessionCommands.js';
import { ISessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsPartService } from '../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionCapabilities, SessionStatus } from '../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ITestSessionWithChat } from '../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsProvider } from '../../../workbench/contrib/sessions/common/sessionsProvider.js';
import '../../../workbench/contrib/sessions/browser/parts/media/chatGroupsView.css';
import '../../../workbench/browser/parts/sessions/media/sessionsPart.css';
import '../../../workbench/contrib/sessions/browser/parts/media/sessionsGridContent.css';
import '../../../workbench/contrib/sessions/browser/parts/media/sessionView.css';
import '../../browser/media/workbench.css';
import '../../../workbench/contrib/sessions/browser/media/chatBackground.css';
// eslint-disable-next-line local/code-import-patterns -- Test the presentation supplied by the editor contribution.
import '../../../workbench/contrib/modernUI/browser/media/tabs.css';
// eslint-disable-next-line local/code-import-patterns -- Test the presentation supplied by the editor contribution.
import '../../../workbench/contrib/modernUI/browser/connectedEditorTabs.js';
import { ISessionHost } from '../../../workbench/services/sessions/browser/sessionHost.js';
import { ISessionPaneTabs } from '../../../workbench/services/sessions/common/sessionPane.js';
import { ColorThemeData } from '../../../workbench/services/themes/common/colorThemeData.js';
import { applySessionViewThemeColors } from '../../../workbench/contrib/sessions/browser/parts/sessionBarStyles.js';
import { activeSessionViewBackground, inactiveSessionViewBackground } from '../../../workbench/contrib/sessions/common/theme.js';
import { EDITOR_GROUP_HEADER_TABS_BACKGROUND, TAB_ACTIVE_BACKGROUND } from '../../../workbench/common/theme.js';

class TestResizeObserver implements ResizeObserver {
	static instance: TestResizeObserver | undefined;
	private observedTarget: Element | undefined;
	observedBox: ResizeObserverBoxOptions | undefined;

	constructor(private readonly callback: ResizeObserverCallback) {
		TestResizeObserver.instance = this;
	}

	observe(target: Element, options?: ResizeObserverOptions): void {
		this.observedTarget = target;
		this.observedBox = options?.box;
	}

	unobserve(): void { }
	disconnect(): void { }
	takeRecords(): ResizeObserverEntry[] { return []; }

	fire(height: number): void {
		assert.ok(this.observedTarget);
		const size: ResizeObserverSize = { inlineSize: 0, blockSize: height };
		this.callback([{
			target: this.observedTarget,
			contentRect: DOMRectReadOnly.fromRect({ height }),
			borderBoxSize: [size],
			contentBoxSize: [size],
			devicePixelContentBoxSize: [size],
		}], this);
	}
}

/** The command context of the pane the bar is in, which its menus and tab actions pass. */
const testPaneContext = { sessionHostId: 'test-pane' };

class TestCommandService extends mock<ICommandService>() {
	readonly calls: { readonly commandId: string; readonly args: readonly unknown[] }[] = [];
	onExecute: ((commandId: string, args: readonly unknown[]) => void) | undefined;

	override async executeCommand<T = unknown>(commandId: string, ...args: unknown[]): Promise<T | undefined> {
		this.calls.push({ commandId, args });
		this.onExecute?.(commandId, args);
		return undefined;
	}
}

class TestContextMenuService extends mock<IContextMenuService>() {
	override readonly onDidShowContextMenu = Event.None;
	override readonly onDidHideContextMenu = Event.None;
	delegate: IContextMenuDelegate | undefined;

	override showContextMenu(delegate: IContextMenuDelegate): void {
		this.delegate = delegate;
	}
}

class TestSessionsService extends mock<ISessionsService>() {
	readonly openedChats: URI[] = [];
	readonly closedSessions: string[] = [];

	override async openChat(_session: ISession, chatUri: URI): Promise<void> {
		this.openedChats.push(chatUri);
	}

	override closeSession(session: ISession | undefined): void {
		if (session) {
			this.closedSessions.push(session.sessionId);
		}
	}
}

class TestEditorGroupsService extends mock<IEditorGroupsService>() {
	private readonly _onDidChangeEditorPartOptions = new Emitter<IEditorPartOptionsChangeEvent>();
	override readonly onDidChangeEditorPartOptions = this._onDidChangeEditorPartOptions.event;
	private _partOptions: IEditorPartOptions = { ...DEFAULT_EDITOR_PART_OPTIONS };

	override get partOptions(): IEditorPartOptions {
		return this._partOptions;
	}

	setTabHeight(tabHeight: IEditorPartOptions['tabHeight']): void {
		const oldPartOptions = this._partOptions;
		this._partOptions = { ...oldPartOptions, tabHeight };
		this._onDidChangeEditorPartOptions.fire({ oldPartOptions, newPartOptions: this._partOptions });
	}

	dispose(): void {
		this._onDidChangeEditorPartOptions.dispose();
	}
}

function createChat(id: string, title: string, status: SessionStatus = SessionStatus.Completed, options?: { readonly isArchived?: boolean; readonly isRead?: boolean; readonly canArchive?: boolean; readonly harness?: string }): IChat {
	const resource = URI.parse(`test-chat://${id}`);
	return new class extends mock<IChat>() {
		override readonly resource = resource;
		override readonly harness = options?.harness;
		override readonly title: IObservable<string> = constObservable(title);
		override readonly status: IObservable<SessionStatus> = constObservable(status);
		override readonly isArchived: IObservable<boolean> = constObservable(options?.isArchived ?? false);
		override readonly isRead: IObservable<boolean> = constObservable(options?.isRead ?? true);
		override readonly interactivity: IObservable<ChatInteractivity> = constObservable(ChatInteractivity.Full);
		override readonly capabilities = constObservable({ canRename: true, canArchive: options?.canArchive ?? false, canDelete: true });
	}();
}

/** A session fake that carries the chat its pane shows and its tab strip. */
function createSession(chats: readonly IChat[], activeChat: IChat, isQuickChat = false, supportsRename = true): ITestSessionWithChat & Omit<ISessionPaneTabs, 'lastClosedChat'> {
	const resource = URI.parse('test-session://session');
	return new class extends mock<ISession>() {
		override readonly sessionId = 'session';
		override readonly harness = 'copilot';
		override readonly resource = resource;
		override readonly providerId = 'test';
		override readonly title = observableValue(this, 'Parent Session');
		override readonly chats: IObservable<readonly IChat[]> = constObservable(chats);
		readonly openChats: IObservable<readonly IChat[]> = constObservable(chats);
		readonly closedChats: IObservable<readonly IChat[]> = constObservable([]);
		readonly visibleChatTabs: IObservable<readonly IChat[]> = constObservable(chats);
		readonly shouldShowChatTabs: IObservable<boolean> = constObservable(true);
		override readonly mainChat: IObservable<IChat> = constObservable(chats[0]);
		readonly activeChat: IObservable<IChat> = constObservable(activeChat);
		override readonly capabilities: IObservable<ISessionCapabilities> = constObservable({ supportsMultipleChats: true, supportsRename });
		readonly isCreated: IObservable<boolean> = constObservable(true);
		override readonly status = this.isCreated.map(created => created ? SessionStatus.Completed : SessionStatus.Untitled);
		override readonly isArchived: IObservable<boolean> = constObservable(false);
		override readonly isQuickChat: IObservable<boolean> = constObservable(isQuickChat);
	}();
}

interface IChatCompositeBarHarness {
	readonly store: DisposableStore;
	readonly instantiationService: TestInstantiationService;
	readonly commandService: TestCommandService;
	readonly contextMenuService: TestContextMenuService;
	readonly sessionsService: TestSessionsService;
	readonly editorGroupsService: TestEditorGroupsService;
	readonly bar: ChatCompositeBar;
	readonly container: HTMLElement;
	readonly session: ReturnType<typeof createSession>;
	readonly tabs: readonly HTMLElement[];
	readonly chats: ISettableObservable<readonly IChat[]>;
	readonly activeChatResource: ISettableObservable<string>;
	readonly visible: ISettableObservable<boolean>;
	readonly showSessionActions: ISettableObservable<boolean>;
	readonly renamedChats: readonly string[];
}

function createHarness(disposables: Pick<DisposableStore, 'add'>, options?: { readonly isAgentHost?: boolean; readonly isQuickChat?: boolean; readonly standaloneChat?: boolean; readonly resizeObserverCtor?: typeof ResizeObserver; readonly mainIsRead?: boolean; readonly secondaryIsRead?: boolean; readonly secondaryArchived?: boolean; readonly secondaryCanArchive?: boolean; readonly terminalControls?: boolean; readonly sessionSupportsRename?: boolean; readonly secondaryHarness?: string; readonly knownHarnesses?: IObservable<readonly string[]>; readonly accessibilityService?: IAccessibilityService; readonly providerLookup?: (providerId: string, sessionId?: string) => ISessionsProvider | undefined }): IChatCompositeBarHarness {
	const store = disposables.add(new DisposableStore());
	const instantiationService = workbenchInstantiationService(undefined, store);
	// The pane the bar is in, whose command context its menus pass.
	instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>({ commandContext: testPaneContext }));
	const commandService = new TestCommandService();
	const contextMenuService = new TestContextMenuService();
	const sessionsService = new TestSessionsService();
	const editorGroupsService = store.add(new TestEditorGroupsService());
	const mainChat = createChat('main', 'Main Chat', SessionStatus.Completed, { isRead: options?.mainIsRead });
	const secondaryChat = createChat('secondary', 'Secondary Chat', SessionStatus.Completed, { isArchived: options?.secondaryArchived, isRead: options?.secondaryIsRead, canArchive: options?.secondaryCanArchive, harness: options?.secondaryHarness });
	const baseSession = createSession([mainChat, secondaryChat], mainChat, options?.isQuickChat, options?.sessionSupportsRename);
	const session = baseSession;
	const chats = observableValue<readonly IChat[]>('test.chats', [mainChat, secondaryChat]);
	const activeChatResource = observableValue('test.activeChatResource', mainChat.resource.toString());
	const mainChatResource = observableValue('test.mainChatResource', mainChat.resource.toString());
	const visible = observableValue('test.visible', true);
	const showSessionActions = observableValue('test.showSessionActions', true);
	const provider = options?.isAgentHost ? new class extends mock<ISessionsProvider>() {
		override readonly id = LOCAL_AGENT_HOST_PROVIDER_ID;
		override getHarnessPresentation(harness: string, reader?: IReader) {
			const known = options?.knownHarnesses?.read(reader) ?? ['claude'];
			return harness === 'claude' && known.includes(harness) ? { label: 'Claude', icon: Codicon.claude } : undefined;
		}
	}() : undefined;

	instantiationService.stub(ICommandService, commandService);
	instantiationService.stub(IContextMenuService, contextMenuService);
	instantiationService.stub(IAccessibilityService, options?.accessibilityService ?? new class extends TestAccessibilityService {
		override isMotionReduced(): boolean { return false; }
	}());
	instantiationService.stub(ISessionsListModelService, new class extends mock<ISessionsListModelService>() {
		override getStatusIcon() { return Codicon.sessionInProgress; }
	}());
	const keybindingService = instantiationService.get(IKeybindingService);
	const lookupKeybinding = keybindingService.lookupKeybinding.bind(keybindingService);
	keybindingService.lookupKeybinding = commandId => commandId === RENAME_CHAT_COMMAND_ID
		? upcastPartial<ResolvedKeybinding>({ getLabel: () => 'F2' })
		: lookupKeybinding(commandId);
	store.add({ dispose: () => keybindingService.lookupKeybinding = lookupKeybinding });
	instantiationService.stub(IMenuService, new class extends mock<IMenuService>() {
		override createMenu(menuId: MenuId): IMenu {
			return {
				onDidChange: Event.None,
				dispose: () => { },
				getActions: menuOptions => [['navigation', options?.terminalControls && menuId === Menus.SessionBarToolbar ? [
					instantiationService.createInstance(MenuItemAction, { id: 'sessions.chatCompositeBar.addChat', title: 'Add Chat', icon: Codicon.add }, undefined, menuOptions, undefined, undefined),
					instantiationService.createInstance(MenuItemAction, { id: 'sessions.chatCompositeBar.toggleMaximize', title: 'Maximize', icon: Codicon.screenFull }, undefined, menuOptions, undefined, undefined),
				] : [
					instantiationService.createInstance(MenuItemAction, { id: CLOSE_CHAT_COMMAND_ID, title: 'Close', icon: options?.terminalControls ? Codicon.close : undefined }, undefined, menuOptions, undefined, undefined),
				]]],
			};
		}
	});
	instantiationService.stub(ISessionsService, sessionsService);
	instantiationService.stub(IEditorGroupsService, editorGroupsService);
	const renamedChats: string[] = [];
	instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
		override readonly onDidChangeSessions = Event.None;
		override async renameChat(_session: ISession, chatResource: URI, title: string): Promise<void> {
			renamedChats.push(`${chatResource.toString()}: ${title}`);
		}
	}());
	instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() { });
	instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
		override readonly onDidChangeProviders = Event.None;
		override getProvider<T extends ISessionsProvider>(providerId: string, sessionId?: string): T | undefined {
			return (options?.providerLookup ? options.providerLookup(providerId, sessionId) : provider) as T | undefined;
		}
	}());

	const bar = store.add(instantiationService.createInstance(ChatCompositeBar, options?.resizeObserverCtor));
	const delegate: IChatCompositeBarDelegate = {
		session,
		isDetached: !!options?.standaloneChat,
		closePane: () => sessionsService.closeSession(session),
		chats,
		activeChatResource,
		mainChatResource,
		visible,
		showSessionActions,
		openChat: resource => { sessionsService.openChat(session, resource); },
	};
	bar.setGroup(delegate);
	const container = mainWindow.document.createElement('div');
	container.appendChild(bar.element);
	const tabs = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));

	return { store, instantiationService, commandService, contextMenuService, sessionsService, editorGroupsService, bar, container, session, tabs, chats, activeChatResource, visible, showSessionActions, renamedChats };
}

suite('Sessions - ChatCompositeBar', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function attachConnectedBar(harness: ReturnType<typeof createHarness>): HTMLElement {
		const root = mainWindow.document.createElement('div');
		root.className = 'monaco-workbench agent-sessions-workbench modern-ui-tabs modern-ui-connected-editor-tabs';
		for (const [name, value] of Object.entries({
			'--vscode-spacing-size20': '2px',
			'--vscode-spacing-size40': '4px',
			'--vscode-spacing-size60': '6px',
			'--vscode-spacing-size80': '8px',
			'--vscode-spacing-size160': '16px',
			'--vscode-spacing-size200': '20px',
			'--vscode-spacing-size240': '24px',
			'--vscode-spacing-size280': '28px',
			'--vscode-spacing-size320': '32px',
			'--vscode-cornerRadius-small': '4px',
			'--vscode-strokeThickness': '1px',
			'--vscode-fontSize-body1': '13px',
			'--vscode-fontWeight-regular': '400',
			'--vscode-focusBorder': '#00ff00',
			'--vscode-contrastBorder': '#ffffff',
			'--vscode-editorGroupHeader-tabsBackground': '#202122',
			'--vscode-editorGroupHeader-tabsBorder': '#445566',
			'--vscode-foreground': '#cccccc',
			'--session-view-background': '#123456',
			'--session-view-foreground': '#cccccc',
			'--session-view-centered-content-max-width': '240px',
		})) {
			root.style.setProperty(name, value);
		}
		root.style.width = '360px';
		harness.container.className = 'session-view tabs-replace-header modern-ui-editor-tab-group modern-ui-editor-tab-group-active';
		const group = mainWindow.document.createElement('div');
		group.className = 'chat-groups-view single-group';
		group.appendChild(harness.bar.element);
		harness.container.appendChild(group);
		root.appendChild(harness.container);
		mainWindow.document.body.appendChild(root);
		disposables.add({ dispose: () => root.remove() });
		return root;
	}

	test('connected chat tabs join the session surface in both heights and all theme types', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		const row = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!;
		const fill = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
		const actions = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;

		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const active of [true, false]) {
				harness.container.classList.toggle('modern-ui-editor-tab-group-active', active);
				for (const compact of [true, false]) {
					harness.editorGroupsService.setTabHeight(compact ? 'compact' : 'default');
					harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
					const fillStyle = mainWindow.getComputedStyle(fill);
					const edgeStyle = mainWindow.getComputedStyle(harness.tabs[1].querySelector<HTMLElement>('.tab-connected-edge')!);
					const shoulderStyle = mainWindow.getComputedStyle(fill, '::after');
					const border = theme.startsWith('hc-') ? active ? 'rgb(0, 255, 0)' : 'rgb(255, 255, 255)' : 'rgb(68, 85, 102)';
					assert.deepStrictEqual({
						height: row.getBoundingClientRect().height,
						width: harness.bar.element.getBoundingClientRect().width,
						stripBottomBorderWidth: mainWindow.getComputedStyle(row).borderBottomWidth,
						stripSeparator: mainWindow.getComputedStyle(row, '::after').borderBottomColor,
						background: fillStyle.backgroundColor,
						radius: fillStyle.borderTopRightRadius,
						border: edgeStyle.borderTopColor,
						strokeWidth: edgeStyle.borderTopWidth,
						bottomBorder: fillStyle.borderBottomColor,
						shoulder: [shoulderStyle.width, shoulderStyle.borderBottomColor],
						actionBackground: mainWindow.getComputedStyle(actions).backgroundColor,
						closeOpacity: mainWindow.getComputedStyle(actions.querySelector<HTMLElement>('.action-label')!).opacity,
						selected: harness.tabs[1].getAttribute('aria-selected'),
						tabIndex: harness.tabs[1].tabIndex,
					}, {
						height: compact ? 28 : 32,
						width: 360,
						stripBottomBorderWidth: '0px',
						stripSeparator: border,
						background: 'rgb(18, 52, 86)',
						radius: '5px',
						border,
						strokeWidth: '1px',
						bottomBorder: 'rgba(0, 0, 0, 0)',
						shoulder: ['5px', border],
						actionBackground: 'rgba(0, 0, 0, 0)',
						closeOpacity: '1',
						selected: 'true',
						tabIndex: 0,
					}, `${theme}, active: ${active}, compact: ${compact}`);
				}
			}
			root.classList.remove(theme);
		}

		root.classList.remove('modern-ui-connected-editor-tabs');
		assert.deepStrictEqual({
			height: row.getBoundingClientRect().height,
			radius: mainWindow.getComputedStyle(fill).borderTopRightRadius,
			shoulder: mainWindow.getComputedStyle(fill, '::after').content,
			closeOpacity: mainWindow.getComputedStyle(actions.querySelector<HTMLElement>('.action-label')!).opacity,
		}, { height: 32, radius: '4px', shoulder: 'none', closeOpacity: '0' });
	});

	test('connected tabs and actions follow the inactive split group surface', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.style.setProperty('--vscode-inactiveSessionView-background', 'rgb(16, 16, 16)');
		harness.container.classList.add('is-active');
		const groups = harness.container.querySelector<HTMLElement>('.chat-groups-view')!;
		const group = append(groups, $('.chat-group-view.active-group'));
		const surface = append(group, $('.chat-group-view-surface'));
		append(surface, harness.bar.element);
		harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
		const fill = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
		const actions = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		const readSurface = () => ({
			group: mainWindow.getComputedStyle(group).backgroundColor,
			surface: mainWindow.getComputedStyle(surface).backgroundColor,
			tab: mainWindow.getComputedStyle(fill).backgroundColor,
			actions: mainWindow.getComputedStyle(actions).backgroundColor,
		});
		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			const active = readSurface();
			group.classList.remove('active-group');
			const inactive = readSurface();
			root.classList.add('session-comparison-grid-active');
			const comparison = readSurface();
			root.classList.remove('session-comparison-grid-active');
			group.classList.add('active-group');
			assert.deepStrictEqual({ active, inactive, comparison, restored: readSurface() }, {
				active: { group: 'rgb(18, 52, 86)', surface: 'rgb(18, 52, 86)', tab: 'rgb(18, 52, 86)', actions: 'rgba(0, 0, 0, 0)' },
				inactive: { group: 'rgb(16, 16, 16)', surface: 'rgb(16, 16, 16)', tab: 'rgb(16, 16, 16)', actions: 'rgba(0, 0, 0, 0)' },
				comparison: active,
				restored: active,
			}, theme);
			root.classList.remove(theme);
		}
	});

	test('connected chat tabs apply customized backgrounds to the cap and focused action', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
		const tab = harness.tabs[1];
		const fill = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
		const edge = tab.querySelector<HTMLElement>('.tab-connected-edge')!;
		const actions = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		const action = actions.querySelector<HTMLElement>('.action-label')!;
		root.style.setProperty('--modern-ui-editor-tab-custom-active-background', '#aabbcc');
		root.style.setProperty('--modern-ui-editor-tab-custom-action-active-background', '#445566');
		root.style.setProperty('--modern-ui-editor-tab-active-border', '#012345');
		root.style.setProperty('--modern-ui-editor-tab-custom-active-border-top', '#6789ab');
		const read = () => ({
			fill: mainWindow.getComputedStyle(fill).backgroundColor,
			shoulder: mainWindow.getComputedStyle(fill, '::after').boxShadow,
			action: mainWindow.getComputedStyle(actions).backgroundColor,
			topBorder: mainWindow.getComputedStyle(edge).borderTopColor,
			bottomBorder: mainWindow.getComputedStyle(fill).boxShadow,
		});
		const unfocused = read();
		action.focus();
		const focused = read();
		root.style.removeProperty('--modern-ui-editor-tab-custom-active-background');
		root.style.removeProperty('--modern-ui-editor-tab-custom-action-active-background');
		root.style.removeProperty('--modern-ui-editor-tab-active-border');
		root.style.removeProperty('--modern-ui-editor-tab-custom-active-border-top');
		const restored = read();

		assert.deepStrictEqual({ unfocused, focused, restored }, {
			unfocused: { fill: 'rgb(170, 187, 204)', shoulder: 'rgb(170, 187, 204) -2.5px 2.5px 0px 2.5px', action: 'rgba(0, 0, 0, 0)', topBorder: 'rgb(103, 137, 171)', bottomBorder: 'rgb(1, 35, 69) 0px -1px 0px 0px inset' },
			focused: { fill: 'rgb(170, 187, 204)', shoulder: 'rgb(170, 187, 204) -2.5px 2.5px 0px 2.5px', action: 'rgb(68, 85, 102)', topBorder: 'rgb(103, 137, 171)', bottomBorder: 'rgb(1, 35, 69) 0px -1px 0px 0px inset' },
			restored: { fill: 'rgb(18, 52, 86)', shoulder: 'rgb(18, 52, 86) -2.5px 2.5px 0px 2.5px', action: 'rgba(0, 0, 0, 0)', topBorder: 'rgb(68, 85, 102)', bottomBorder: 'rgba(0, 0, 0, 0) 0px -1px 0px 0px inset' },
		});
	});

	test('connected inactive chat actions retain the unfocused hover color', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.style.setProperty('--modern-ui-editor-tab-custom-hover-background', '#112233');
		root.style.setProperty('--modern-ui-editor-tab-custom-unfocused-hover-background', '#445566');
		const actions = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		actions.querySelector<HTMLElement>('.action-label')!.focus();
		const focusedGroup = mainWindow.getComputedStyle(actions).backgroundColor;
		harness.container.classList.remove('modern-ui-editor-tab-group-active');
		const unfocusedGroup = mainWindow.getComputedStyle(actions).backgroundColor;
		harness.container.classList.add('modern-ui-editor-tab-group-active');
		assert.deepStrictEqual({ focusedGroup, unfocusedGroup, restored: mainWindow.getComputedStyle(actions).backgroundColor }, {
			focusedGroup: 'rgb(17, 34, 51)',
			unfocusedGroup: 'rgb(68, 85, 102)',
			restored: 'rgb(17, 34, 51)',
		});
	});

	test('pill chat actions composite translucent tab and strip colors over the session surface', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.classList.remove('modern-ui-connected-editor-tabs');
		const theme = ColorThemeData.createLoadedEmptyTheme('test', 'test');
		theme.setCustomColors({
			[activeSessionViewBackground]: '#102030',
			[inactiveSessionViewBackground]: '#405060',
			[EDITOR_GROUP_HEADER_TABS_BACKGROUND]: '#20406080',
			[TAB_ACTIVE_BACKGROUND]: '#a0b0c080',
		});
		const strip = theme.getColor(EDITOR_GROUP_HEADER_TABS_BACKGROUND)!;
		const tabBackground = theme.getColor(TAB_ACTIVE_BACKGROUND)!;
		root.style.setProperty('--vscode-editorGroupHeader-tabsBackground', strip.toString());
		root.style.setProperty('--modern-ui-editor-tab-active-background', tabBackground.toString());
		harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
		const fill = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
		const actions = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		const row = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!;
		actions.querySelector<HTMLElement>('.action-label')!.focus();
		for (const active of [true, false]) {
			applySessionViewThemeColors(harness.container, theme, active);
			assert.deepStrictEqual({
				tab: mainWindow.getComputedStyle(fill).backgroundColor,
				strip: mainWindow.getComputedStyle(row).backgroundImage,
				action: mainWindow.getComputedStyle(actions).backgroundColor,
			}, {
				tab: Color.Format.CSS.formatRGBA(tabBackground),
				strip: `linear-gradient(${Color.Format.CSS.formatRGBA(strip)}, ${Color.Format.CSS.formatRGBA(strip)})`,
				action: active ? 'rgb(92, 112, 132)' : 'rgb(103, 123, 144)',
			}, `active: ${active}`);
		}
	});

	test('pill chat actions use modern colors without changing legacy action colors', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.classList.remove('modern-ui-connected-editor-tabs');
		harness.container.style.setProperty('--modern-ui-editor-tab-action-active-background', '#112233');
		harness.container.style.setProperty('--chat-modern-tab-action-active-background', '#445566');
		harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
		const actions = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		actions.querySelector<HTMLElement>('.action-label')!.focus();
		const modern = mainWindow.getComputedStyle(actions).backgroundColor;
		root.classList.remove('modern-ui-tabs');
		const legacy = mainWindow.getComputedStyle(actions).backgroundColor;
		assert.deepStrictEqual({ modern, legacy }, { modern: 'rgb(68, 85, 102)', legacy: 'rgb(17, 34, 51)' });
	});

	test('keeps connected chat tab actions at the trailing edge in LTR and RTL', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		const tab = harness.tabs[1];
		const actions = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		const getSpacing = () => {
			const tabStyle = mainWindow.getComputedStyle(tab);
			const actionsStyle = mainWindow.getComputedStyle(actions);
			return {
				paddingLeft: tabStyle.paddingLeft,
				paddingRight: tabStyle.paddingRight,
				marginLeft: actionsStyle.marginLeft,
				marginRight: actionsStyle.marginRight,
			};
		};

		root.dir = 'ltr';
		const ltr = getSpacing();
		root.dir = 'rtl';
		const rtl = getSpacing();

		assert.deepStrictEqual({ ltr, rtl }, {
			ltr: { paddingLeft: '8px', paddingRight: '2px', marginLeft: '2px', marginRight: '0px' },
			rtl: { paddingLeft: '2px', paddingRight: '8px', marginLeft: '0px', marginRight: '2px' },
		});
	});

	test('connected chat tabs retain balanced insets across densities and directions', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		const tab = harness.tabs[1];
		const actions = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-actions')!;
		const results = [];
		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const compact of [false, true]) {
				root.classList.toggle('modern-ui-compact', compact);
				harness.editorGroupsService.setTabHeight(compact ? 'compact' : 'default');
				for (const direction of ['ltr', 'rtl']) {
					root.dir = direction;
					const tabBounds = tab.getBoundingClientRect();
					const actionBounds = actions.getBoundingClientRect();
					results.push({
						theme, compact, direction,
						leadingInset: direction === 'rtl' ? tabBounds.right - tab.querySelector<HTMLElement>('.chat-composite-bar-tab-label')!.getBoundingClientRect().right : tab.querySelector<HTMLElement>('.chat-composite-bar-tab-label')!.getBoundingClientRect().left - tabBounds.left,
						trailingInset: direction === 'rtl' ? actionBounds.left - tabBounds.left : tabBounds.right - actionBounds.right,
					});
				}
			}
			root.classList.remove(theme);
		}
		assert.deepStrictEqual(results, results.map(result => ({ ...result, leadingInset: 8, trailingInset: 2 })));
	});

	for (const connected of [false, true]) {
		test(`keeps ${connected ? 'connected' : 'pill'} chat tab presentation unchanged across layout densities`, () => {
			const harness = createHarness(disposables);
			const root = attachConnectedBar(harness);
			root.classList.toggle('modern-ui-connected-editor-tabs', connected);
			harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
			const row = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!;
			const fill = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;

			for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
				root.classList.add(theme);
				const capBorder = mainWindow.getComputedStyle(fill).borderTop;
				const height = row.getBoundingClientRect().height;
				const states = [false, true, false].map(compact => {
					root.classList.toggle('modern-ui-compact', compact);
					const separator = mainWindow.getComputedStyle(row, '::after');
					return {
						bottomBorder: mainWindow.getComputedStyle(row).borderBottomWidth,
						separator: separator.content !== 'none' && separator.display !== 'none',
						capBorder: mainWindow.getComputedStyle(fill).borderTop,
						height: row.getBoundingClientRect().height,
						selected: harness.tabs[1].getAttribute('aria-selected'),
						tabIndex: harness.tabs[1].tabIndex,
					};
				});

				const expected = {
					bottomBorder: connected ? '0px' : '1px',
					separator: connected,
					capBorder,
					height,
					selected: 'true',
					tabIndex: 0,
				};
				assert.deepStrictEqual(states, [expected, expected, expected], theme);
				root.classList.remove(theme);
			}
		});
	}

	test('keeps session actions six pixels from the tab bar edge', () => {
		const harness = createHarness(disposables, { terminalControls: true });
		const root = attachConnectedBar(harness);
		const actions = harness.bar.element.querySelector<HTMLElement>('.session-chat-tabs-actions')!;
		const lastAction = actions.querySelector<HTMLElement>('.action-item:last-child .action-label')!;
		const readInset = () => Math.round(harness.bar.element.getBoundingClientRect().right - lastAction.getBoundingClientRect().right);

		const connectedInset = readInset();
		root.classList.remove('modern-ui-connected-editor-tabs');
		const pillInset = readInset();

		assert.deepStrictEqual({ connectedInset, pillInset }, { connectedInset: 6, pillInset: 6 });
	});

	test('uses the side-panel border color fallback for the chat cap, shoulders, and separator', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.style.setProperty('--vscode-tab-border', '#778899');
		harness.activeChatResource.set(harness.tabs[1].dataset.chatResource!, undefined);
		const fill = harness.tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
		const row = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!;
		const readStroke = () => ({
			cap: mainWindow.getComputedStyle(harness.tabs[1].querySelector<HTMLElement>('.tab-connected-edge')!).borderTopColor,
			shoulder: mainWindow.getComputedStyle(fill, '::after').borderBottomColor,
			separator: mainWindow.getComputedStyle(row, '::after').borderBottomColor,
		});
		const headerBorder = readStroke();
		root.style.removeProperty('--vscode-editorGroupHeader-tabsBorder');
		const tabBorder = readStroke();
		root.style.removeProperty('--vscode-tab-border');

		assert.deepStrictEqual({ headerBorder, tabBorder, surfaceFallback: readStroke() }, {
			headerBorder: { cap: 'rgb(68, 85, 102)', shoulder: 'rgb(68, 85, 102)', separator: 'rgb(68, 85, 102)' },
			tabBorder: { cap: 'rgb(119, 136, 153)', shoulder: 'rgb(119, 136, 153)', separator: 'rgb(119, 136, 153)' },
			surfaceFallback: { cap: 'rgb(18, 52, 86)', shoulder: 'rgb(18, 52, 86)', separator: 'rgb(18, 52, 86)' },
		});
	});

	test('chat tabs and their card share one inset frame at fractional zoom', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.classList.add('noeditorpane');
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		root.style.setProperty('--part-border-color', '#abcdef');
		root.style.setProperty('--vscode-agentsCard-border', '#abcdef');
		const card = mainWindow.document.createElement('div');
		card.className = 'part sessionspart sessions-chat-surface agents-part-card agents-card-surface';
		card.style.transition = 'none';
		const cardContent = mainWindow.document.createElement('div');
		cardContent.className = 'content';
		cardContent.appendChild(harness.container);
		card.appendChild(cardContent);
		root.appendChild(card);
		const content = mainWindow.document.createElement('div');
		content.className = 'chat-group-view-content modern-ui-editor-tab-content';
		content.style.height = '96px';
		const group = harness.container.querySelector<HTMLElement>('.chat-groups-view')!;
		group.style.height = 'auto';
		group.appendChild(content);
		const firstFill = harness.tabs[0].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;

		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			for (const active of [true, false]) {
				harness.container.classList.toggle('modern-ui-editor-tab-group-active', active);
				const border = theme.startsWith('hc-') ? active ? 'rgb(0, 255, 0)' : 'rgb(255, 255, 255)' : 'rgb(68, 85, 102)';
				for (const compact of [false, true]) {
					harness.editorGroupsService.setTabHeight(compact ? 'compact' : 'default');
					for (const zoom of [0.8, 1, 1.25]) {
						root.style.zoom = String(zoom);
						for (const index of [0, 1]) {
							harness.activeChatResource.set(harness.tabs[index].dataset.chatResource!, undefined);
							const frame = mainWindow.getComputedStyle(harness.container, '::after');
							const fill = harness.tabs[index].querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
							const bounds = harness.container.getBoundingClientRect();
							assert.deepStrictEqual({
								outerBorder: mainWindow.getComputedStyle(card).borderTopColor,
								frame: [frame.borderTopColor, frame.borderRightColor, frame.borderBottomColor, frame.borderLeftColor],
								frameInsets: [frame.top, frame.right, frame.bottom, frame.left],
								frameCoversView: Math.abs(parseFloat(frame.width) * zoom - bounds.width) < 1 / 64 && Math.abs(parseFloat(frame.height) * zoom - bounds.height) < 1 / 64,
								frameReachesContentBottom: Math.abs(bounds.bottom - content.getBoundingClientRect().bottom) < 1 / 64,
								frameRadius: frame.borderRadius,
								frameDeviceStroke: Math.round(parseFloat(frame.borderTopWidth) * zoom * mainWindow.devicePixelRatio),
								framePointerEvents: frame.pointerEvents,
								capTop: fill.getBoundingClientRect().top - harness.container.getBoundingClientRect().top,
								capBorder: mainWindow.getComputedStyle(harness.tabs[index].querySelector<HTMLElement>('.tab-connected-edge')!).borderTopColor,
								firstCorner: mainWindow.getComputedStyle(firstFill).borderTopLeftRadius,
								firstLeftBorder: mainWindow.getComputedStyle(firstFill).borderLeftColor,
								firstBackgroundClip: mainWindow.getComputedStyle(firstFill).backgroundClip,
								duplicateContentBorder: mainWindow.getComputedStyle(content, '::after').borderLeftWidth,
							}, {
								outerBorder: 'rgba(0, 0, 0, 0)',
								frame: [border, border, border, border],
								frameInsets: ['0px', '0px', '0px', '0px'],
								frameCoversView: true,
								frameReachesContentBottom: true,
								frameRadius: '7px',
								frameDeviceStroke: Math.max(1, Math.floor(zoom * mainWindow.devicePixelRatio)),
								framePointerEvents: 'none',
								capTop: 0,
								capBorder: border,
								firstCorner: '0px',
								firstLeftBorder: 'rgba(0, 0, 0, 0)',
								firstBackgroundClip: 'border-box',
								duplicateContentBorder: '0px',
							}, `${theme}, active: ${active}, compact: ${compact}, zoom: ${zoom}, tab: ${index}`);
						}
					}
				}
			}
			root.classList.remove(theme);
		}

		root.classList.add('phone-layout');
		assert.strictEqual(mainWindow.getComputedStyle(harness.container, '::after').content, 'none');
		root.classList.remove('phone-layout', 'modern-ui-connected-editor-tabs');
		assert.deepStrictEqual({
			frame: mainWindow.getComputedStyle(harness.container, '::after').content,
			frameColor: mainWindow.getComputedStyle(harness.container, '::after').borderTopColor,
			outerBorder: mainWindow.getComputedStyle(card).borderTopColor,
		}, {
			frame: '""',
			frameColor: 'rgb(171, 205, 239)',
			outerBorder: 'rgba(0, 0, 0, 0)',
		});
	});

	test('confines shared background corner masks to session and chat group bounds', () => {
		const root = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench.modern-ui-tabs'));
		disposables.add({ dispose: () => root.remove() });
		root.style.setProperty('--vscode-cornerRadius-large', '8px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-agents-background', '#102030');
		const part = append(root, $('.part.sessionspart.sessions-chat-surface.has-chat-background'));
		const session = append(part, $('.session-view'));
		const groups = append(session, $('.chat-groups-view.chat-groups-view-has-gaps'));
		const group = append(groups, $('.chat-group-view'));
		const surface = append(group, $('.chat-group-view-surface'));
		const readFrames = () => [session, surface].map(element => {
			const style = mainWindow.getComputedStyle(element);
			return { radius: style.borderRadius, mask: style.boxShadow, clip: style.clipPath };
		});

		for (const connected of [false, true]) {
			root.classList.toggle('modern-ui-connected-editor-tabs', connected);
			for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
				root.classList.add(theme);
				assert.deepStrictEqual(readFrames(), [
					{ radius: '7px', mask: 'rgb(16, 32, 48) 0px 0px 0px 8px', clip: 'inset(0px)' },
					{ radius: '7px', mask: 'rgb(16, 32, 48) 0px 0px 0px 8px', clip: 'inset(0px)' },
				], `${theme}, connected: ${connected}`);
				root.classList.remove(theme);
			}
		}

		groups.classList.remove('chat-groups-view-has-gaps');
		const singleGroup = readFrames().map(frame => frame.mask);
		groups.classList.add('chat-groups-view-has-gaps');
		part.classList.remove('has-chat-background');
		const plainBackground = readFrames().map(frame => frame.mask);
		part.classList.add('has-chat-background');
		root.classList.add('modern-ui-compact');
		const compact = readFrames().map(frame => frame.mask);
		root.classList.add('phone-layout');
		assert.deepStrictEqual({ singleGroup, plainBackground, compact, phone: readFrames().map(frame => frame.mask) }, {
			singleGroup: ['rgb(16, 32, 48) 0px 0px 0px 8px', 'none'],
			plainBackground: ['none', 'none'],
			compact: ['rgb(16, 32, 48) 0px 0px 0px 0px', 'rgb(16, 32, 48) 0px 0px 0px 0px'],
			phone: ['none', 'none'],
		});
	});

	test('connected chat tabs retain clipped outlines and reveal the full terminal shoulder', () => {
		const harness = createHarness(disposables);
		attachConnectedBar(harness);
		const chats = Array.from({ length: 6 }, (_, index) => createChat(`chat-${index}`, `Chat with a long title ${index}`));
		harness.chats.set(chats, undefined);
		harness.activeChatResource.set(chats[2].resource.toString(), undefined);
		const tabsContainer = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
		const activeTab = tabsContainer.children[2] as HTMLElement;
		const overflowEdge = harness.bar.element.querySelector<HTMLElement>('.tab-connected-overflow-edge')!;

		tabsContainer.scrollLeft = activeTab.offsetLeft + activeTab.offsetWidth / 2;
		tabsContainer.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
		activeTab.dispatchEvent(new mainWindow.MouseEvent(EventType.MOUSE_ENTER));
		const clippedHover = overflowEdge.classList.contains('connected-tab-hovered');
		activeTab.dispatchEvent(new mainWindow.MouseEvent(EventType.MOUSE_LEAVE));
		const clippedHoverReset = overflowEdge.classList.contains('connected-tab-hovered');
		const leftClipped = {
			tab: activeTab.classList.contains('connected-tab-left-clipped'),
			cap: overflowEdge.classList.contains('connected-tab-left-clipped'),
			shoulder: mainWindow.getComputedStyle(activeTab.querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!, '::before').content,
		};
		tabsContainer.scrollLeft = activeTab.offsetLeft - tabsContainer.clientWidth + activeTab.offsetWidth / 2;
		tabsContainer.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
		const rightMaskStyle = mainWindow.getComputedStyle(overflowEdge, '::after');
		const rightClipped = {
			visible: overflowEdge.classList.contains('connected-tab-right-clipped'),
			maskRight: rightMaskStyle.right,
			maskWidth: rightMaskStyle.width,
		};

		harness.activeChatResource.set(chats[5].resource.toString(), undefined);
		const lastTab = tabsContainer.lastElementChild as HTMLElement;
		const remaining = tabsContainer.getBoundingClientRect().right - lastTab.getBoundingClientRect().right;

		assert.deepStrictEqual({
			clippedHover,
			clippedHoverReset,
			leftClipped,
			rightClipped,
			terminalShoulderVisible: remaining >= 5,
			decorativeOutline: overflowEdge.getAttribute('aria-hidden'),
			previousTabClippingCleared: activeTab.classList.contains('connected-tab-right-clipped'),
		}, {
			clippedHover: true,
			clippedHoverReset: false,
			leftClipped: { tab: true, cap: true, shoulder: 'none' },
			rightClipped: { visible: true, maskRight: '0px', maskWidth: '10px' },
			terminalShoulderVisible: true,
			decorativeOutline: 'true',
			previousTabClippingCleared: false,
		}, JSON.stringify({ remaining, scrollLeft: tabsContainer.scrollLeft, scrollWidth: tabsContainer.scrollWidth, width: tabsContainer.clientWidth }));
	});

	test('shows a draggable scrollbar only when chat tabs overflow, without changing tab height', async () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		const chats = Array.from({ length: 6 }, (_, index) => createChat(`chat-${index}`, `Chat with a long title ${index}`));
		harness.activeChatResource.set(chats[0].resource.toString(), undefined);
		const row = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!;
		const scrollable = row.querySelector<HTMLElement>('.monaco-scrollable-element')!;
		const tabs = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
		const scrollbar = scrollable.querySelector<HTMLElement>('.scrollbar.horizontal')!;
		const slider = scrollbar.querySelector<HTMLElement>('.slider')!;
		const results = [];

		for (const connected of [true, false]) {
			root.classList.toggle('modern-ui-connected-editor-tabs', connected);
			for (const compact of [false, true]) {
				harness.editorGroupsService.setTabHeight(compact ? 'compact' : 'default');
				harness.chats.set([...chats], undefined);
				scrollable.dispatchEvent(new MouseEvent(EventType.MOUSE_OVER, { bubbles: true }));
				await timeout(0);
				const thumb = slider.getBoundingClientRect();
				const point = { clientX: thumb.x + thumb.width / 2, clientY: thumb.y + thumb.height / 2 };
				const visible = scrollbar.classList.contains('visible');
				const hitTarget = mainWindow.document.elementFromPoint(point.clientX, point.clientY);
				const initialScrollLeft = tabs.scrollLeft;
				slider.dispatchEvent(new PointerEvent(EventType.POINTER_DOWN, { ...point, bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1 }));
				slider.dispatchEvent(new PointerEvent(EventType.POINTER_MOVE, { ...point, clientX: point.clientX + 30, bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: 1 }));
				slider.dispatchEvent(new PointerEvent(EventType.POINTER_UP, { ...point, bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0 }));
				results.push({
					connected,
					compact,
					visible,
					scrollbarHeight: scrollbar.getBoundingClientRect().height,
					tabHeight: row.getBoundingClientRect().height,
					thumbReceivesPointer: hitTarget === slider,
					dragScrolledTabs: tabs.scrollLeft > initialScrollLeft,
					dragFinished: !slider.classList.contains('active'),
				});
			}
		}
		root.classList.add('modern-ui-connected-editor-tabs');
		root.style.width = '2000px';
		await new Promise<void>(resolve => disposables.add(scheduleAtNextAnimationFrame(mainWindow, () => {
			disposables.add(scheduleAtNextAnimationFrame(mainWindow, () => resolve()));
		})));

		assert.deepStrictEqual({
			results,
			hiddenWhenTabsFit: !scrollbar.classList.contains('visible'),
			openedChats: harness.sessionsService.openedChats,
		}, {
			results: [true, false].flatMap(connected => [false, true].map(compact => ({
				connected,
				compact,
				visible: true,
				scrollbarHeight: 3,
				tabHeight: compact ? 28 : 32,
				thumbReceivesPointer: true,
				dragScrolledTabs: true,
				dragFinished: true,
			}))),
			hiddenWhenTabsFit: true,
			openedChats: [],
		});
	});

	test('RTL connected chat tabs preserve both clipped edges while scrolling', () => {
		const results = [];
		const expected = [];
		for (const theme of ['vs-dark', 'hc-black', 'hc-light']) {
			const harness = createHarness(disposables);
			const root = attachConnectedBar(harness);
			root.dir = 'rtl';
			root.classList.add(theme);
			const chats = [harness.session.mainChat.get(), ...Array.from({ length: 6 }, (_, index) => createChat(`rtl-${index}`, `Overflow chat ${index}`))];
			harness.chats.set(chats, undefined);
			harness.activeChatResource.set(chats[3].resource.toString(), undefined);
			const tabs = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
			const overflow = harness.bar.element.querySelector<HTMLElement>('.tab-connected-overflow-edge')!;
			const readClipping = (tab: HTMLElement, side: 'left' | 'right') => {
				const fill = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
				const fillBounds = fill.getBoundingClientRect();
				const viewport = tabs.getBoundingClientRect();
				tabs.scrollLeft += side === 'left'
					? fillBounds.left - viewport.left + fillBounds.width / 2
					: fillBounds.right - viewport.right - fillBounds.width / 2;
				tabs.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
				const label = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-label')!;
				const labelBounds = label.getBoundingClientRect();
				const rightMask = mainWindow.getComputedStyle(overflow, '::after');
				const rightCap = overflow.querySelector<HTMLElement>('.tab-connected-overflow-right')!;
				return {
					clipped: tab.classList.contains(`connected-tab-${side}-clipped`),
					visible: !tab.classList.contains('connected-tab-hidden'),
					labelVisible: labelBounds.right > viewport.left && labelBounds.left < viewport.right,
					leftCap: side !== 'left' || mainWindow.getComputedStyle(overflow, '::before').content === '""',
					rightMaskAbsent: rightMask.display === 'none' || rightMask.content === 'none' || (Number.parseFloat(rightMask.width) <= 1 && rightMask.backgroundColor === 'rgba(0, 0, 0, 0)'),
					viewportBoundary: side !== 'right' || (rightMask.borderRightWidth === '1px' && Math.abs(overflow.getBoundingClientRect().right - viewport.right) <= 1 / 64),
					rightCapHidden: mainWindow.getComputedStyle(rightCap).display === 'none' || mainWindow.getComputedStyle(rightCap, '::after').content === 'none',
					outline: mainWindow.getComputedStyle(tab.querySelector<HTMLElement>('.tab-connected-edge')!).borderTopWidth,
				};
			};
			const active = tabs.children[3] as HTMLElement;
			const left = readClipping(active, 'left');
			const right = readClipping(active, 'right');
			harness.activeChatResource.set(chats.at(-1)!.resource.toString(), undefined);
			const terminal = tabs.lastElementChild as HTMLElement;
			const terminalLeft = readClipping(terminal, 'left');
			harness.activeChatResource.set(chats[0].resource.toString(), undefined);
			results.push({
				theme, left, right, terminalLeft,
				cleared: !terminal.classList.contains('connected-tab-left-clipped') && !terminal.classList.contains('connected-tab-right-clipped'),
				truncationCleared: !overflow.classList.contains('chat-tab-right-truncated'),
				mainActions: tabs.firstElementChild?.classList.contains('has-chat-tab-actions'),
				terminalActions: terminal.classList.contains('has-chat-tab-actions'),
			});
			const clipping = { clipped: true, visible: true, labelVisible: true, leftCap: true, rightMaskAbsent: true, viewportBoundary: true, rightCapHidden: true, outline: '1px' };
			expected.push({ theme, left: clipping, right: clipping, terminalLeft: clipping, cleared: true, truncationCleared: true, mainActions: false, terminalActions: true });
			harness.activeChatResource.set(chats[3].resource.toString(), undefined);
			readClipping(active, 'right');
			harness.store.dispose();
			assert.strictEqual(overflow.classList.contains('chat-tab-right-truncated'), false);
			root.remove();
		}
		assert.deepStrictEqual(results, expected);
	});

	test('distinguishes aligned fractional RTL tabs from actual right truncation', () => {
		const harness = createHarness(disposables);
		const root = attachConnectedBar(harness);
		root.dir = 'rtl';
		harness.chats.set([harness.session.mainChat.get(), ...Array.from({ length: 6 }, (_, index) => createChat(`fractional-${index}`, `Overflow chat ${index}`))], undefined);
		const tabs = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
		tabs.parentElement!.style.flex = '0 0 300.4375px';
		tabs.style.width = '300.4375px';
		const active = tabs.firstElementChild as HTMLElement;
		const fill = active.querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
		const overflow = harness.bar.element.querySelector<HTMLElement>('.tab-connected-overflow-edge')!;
		const readTruncation = () => ({
			roundedViewport: tabs.clientWidth < tabs.getBoundingClientRect().width,
			sharedClippingFlag: active.classList.contains('connected-tab-right-clipped'),
			physicalOvershoot: fill.getBoundingClientRect().right > tabs.getBoundingClientRect().right,
			truncated: overflow.classList.contains('chat-tab-right-truncated'),
			maskDisplay: mainWindow.getComputedStyle(overflow, '::after').display,
		});
		tabs.scrollLeft = 0;
		tabs.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
		const aligned = readTruncation();
		tabs.scrollLeft -= fill.getBoundingClientRect().width / 3;
		tabs.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
		const clipped = readTruncation();
		tabs.scrollLeft = 0;
		tabs.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
		assert.deepStrictEqual({ aligned, clipped, realigned: readTruncation() }, {
			aligned: { roundedViewport: true, sharedClippingFlag: true, physicalOvershoot: false, truncated: false, maskDisplay: 'none' },
			clipped: { roundedViewport: true, sharedClippingFlag: true, physicalOvershoot: true, truncated: true, maskDisplay: 'block' },
			realigned: aligned,
		});
	});

	test('closing the terminal Connected chat while scrolled to the end clamps and reveals the new terminal shoulder', async () => {
		const results = [];
		const expected = [];
		for (const { theme, direction } of ['vs-dark', 'hc-black', 'hc-light'].flatMap(theme => ['ltr', 'rtl'].map(direction => ({ theme, direction })))) {
			for (const tabHeight of ['default', 'compact'] as const) {
				const harness = createHarness(disposables, { terminalControls: true });
				const root = attachConnectedBar(harness);
				root.dir = direction;
				root.classList.add(theme);
				harness.editorGroupsService.setTabHeight(tabHeight);
				const chats = [harness.session.mainChat.get(), ...Array.from({ length: 7 }, (_, index) => createChat(`terminal-${index}`, `Overflow chat ${index}`))];
				transaction(tx => {
					harness.chats.set(chats, tx);
					harness.activeChatResource.set(chats.at(-1)!.resource.toString(), tx);
				});
				const tabs = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
				const overflow = harness.bar.element.querySelector<HTMLElement>('.tab-connected-overflow-edge')!;
				const controls = harness.bar.element.querySelector<HTMLElement>('.session-chat-tabs-actions')!;
				const lastTab = tabs.lastElementChild as HTMLElement;
				const action = lastTab.querySelector<HTMLElement>('.action-label')!;
				tabs.scrollLeft = direction === 'rtl' ? -tabs.scrollWidth : tabs.scrollWidth;
				tabs.dispatchEvent(new mainWindow.Event(EventType.SCROLL));
				const oldMaxScroll = tabs.scrollWidth - tabs.clientWidth;
				const bounds = action.getBoundingClientRect();
				const viewport = tabs.getBoundingClientRect();
				const hitTarget = mainWindow.document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
				const before = {
					overflowing: oldMaxScroll > 0,
					scrolledFullyRight: Math.abs(Math.abs(tabs.scrollLeft) - oldMaxScroll) <= 1,
					actionVisible: Number(mainWindow.getComputedStyle(action).opacity) > 0 && bounds.width > 0 && bounds.left >= viewport.left && bounds.right <= viewport.right,
					actionClickable: !!hitTarget && (hitTarget === action || action.contains(hitTarget)),
					beforeControls: direction === 'rtl' ? bounds.left >= controls.getBoundingClientRect().right : bounds.right <= controls.getBoundingClientRect().left,
					controls: controls.querySelectorAll('.action-label').length,
					controlsPaddingRight: mainWindow.getComputedStyle(controls).paddingRight,
					nowrap: mainWindow.getComputedStyle(tabs).flexWrap,
				};
				const removed = chats.at(-1)!;
				const replacement = chats.at(-2)!;
				harness.commandService.onExecute = (commandId, args) => {
					assert.deepStrictEqual({ commandId, args }, { commandId: CLOSE_CHAT_COMMAND_ID, args: [harness.session, removed, testPaneContext] });
					transaction(tx => {
						harness.chats.set(chats.slice(0, -1), tx);
						harness.activeChatResource.set(replacement.resource.toString(), tx);
					});
				};
				action.click();
				await timeout(0);
				const terminal = tabs.lastElementChild as HTMLElement;
				const terminalFill = terminal.querySelector<HTMLElement>('.chat-composite-bar-tab-fill')!;
				const shoulder = Number.parseFloat(mainWindow.getComputedStyle(terminalFill, '::after').width);
				const newMaxScroll = tabs.scrollWidth - tabs.clientWidth;
				results.push({
					theme, direction, tabHeight, before,
					commandTargetsLastChat: harness.commandService.calls.length === 1 && harness.commandService.calls[0].args[1] === removed,
					removedLastTab: !lastTab.isConnected && !Array.from(tabs.children).some(tab => tab.getAttribute('data-chat-resource') === removed.resource.toString()),
					activeTerminal: terminal.classList.contains('active') && terminal.getAttribute('aria-selected') === 'true',
					scrollClamped: newMaxScroll < oldMaxScroll && Math.abs(Math.abs(tabs.scrollLeft) - newMaxScroll) <= 1,
					shoulderVisible: (direction === 'rtl' ? terminalFill.getBoundingClientRect().left - tabs.getBoundingClientRect().left : tabs.getBoundingClientRect().right - terminalFill.getBoundingClientRect().right) >= shoulder - 1 / 64,
					noRightClipping: !terminal.classList.contains('connected-tab-right-edge') && !terminal.classList.contains('connected-tab-right-clipped') && !overflow.classList.contains('connected-tab-right-clipped'),
					truncationCleared: !overflow.classList.contains('chat-tab-right-truncated'),
					noOverflowPaint: mainWindow.getComputedStyle(overflow).display === 'none',
					noWrongActivation: harness.sessionsService.openedChats.length === 0,
				});
				expected.push({ theme, direction, tabHeight, before: { overflowing: true, scrolledFullyRight: true, actionVisible: true, actionClickable: true, beforeControls: true, controls: 2, controlsPaddingRight: '6px', nowrap: 'nowrap' }, commandTargetsLastChat: true, removedLastTab: true, activeTerminal: true, scrollClamped: true, shoulderVisible: true, noRightClipping: true, truncationCleared: true, noOverflowPaint: true, noWrongActivation: true });
				harness.store.dispose();
				root.remove();
			}
		}
		assert.deepStrictEqual(results, expected);
	});

	test('the end of a chat tab\'s drag goes to the chat drag end handler with its session and chat', async () => {
		const { tabs, session, chats } = createHarness(disposables);
		const ended: { session: boolean; chat: string; name: string; offset: boolean }[] = [];
		const handler = registerSessionChatDragEndHandler(async (e, offsetElement, endedSession, chat, name) => {
			ended.push({ session: endedSession === session, chat: String(chat), name, offset: offsetElement === tabs[1] });
			return false;
		});

		try {
			const dataTransfer = new DataTransfer();
			tabs[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
			tabs[1].dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
		} finally {
			handler.dispose();
		}

		const secondary = chats.get()[1];
		assert.deepStrictEqual(ended, [{ session: true, chat: secondary.resource.toString(), name: secondary.title.get(), offset: true }]);
	});

	test('creates scoped chat tab presentation elements', () => {
		const { tabs } = createHarness(disposables);

		assert.deepStrictEqual({
			tabs: tabs.map(tab => ({
				hasSharedPresentation: tab.classList.contains('modern-ui-editor-tab'),
				hasFill: tab.querySelector(':scope > .chat-composite-bar-tab-fill.modern-ui-editor-tab-fill') !== null,
				hasLabel: tab.querySelector(':scope > .chat-composite-bar-tab-label.modern-ui-editor-tab-label') !== null,
				hasActions: tab.querySelector(':scope > .chat-composite-bar-tab-actions') !== null,
				hasActionSpacingMarker: tab.classList.contains('has-chat-tab-actions'),
				ariaLabel: tab.getAttribute('aria-label'),
				tabIndex: tab.tabIndex,
				actionTabIndex: tab.querySelector<HTMLElement>('.chat-composite-bar-tab-actions .action-label')?.tabIndex,
			})),
			hasMetadataRow: tabs[0].closest('.session-chat-tabs-bar')?.querySelector('.chat-composite-bar-meta-row') !== null,
		}, {
			tabs: [
				{ hasSharedPresentation: true, hasFill: true, hasLabel: true, hasActions: false, hasActionSpacingMarker: false, ariaLabel: 'Main Chat, State: Completed', tabIndex: 0, actionTabIndex: undefined },
				{ hasSharedPresentation: true, hasFill: true, hasLabel: true, hasActions: true, hasActionSpacingMarker: true, ariaLabel: 'Parent Session / Secondary Chat, State: Completed', tabIndex: -1, actionTabIndex: -1 },
			],
			hasMetadataRow: false,
		});
	});

	test('names a chat\'s harness that differs from the main chat\'s in its label, without an icon', () => {
		const { tabs } = createHarness(disposables, { isAgentHost: true, secondaryHarness: 'claude' });

		assert.deepStrictEqual(tabs.map(tab => ({
			harnessIcon: !!tab.querySelector('.codicon-claude, .codicon-agent'),
			ariaLabel: tab.getAttribute('aria-label'),
		})), [
			{ harnessIcon: false, ariaLabel: 'Main Chat, State: Completed' },
			{ harnessIcon: false, ariaLabel: 'Parent Session / Secondary Chat, State: Completed, uses harness Claude' },
		]);
	});

	test('presents a restored chat\'s harness generically until its provider learns it', () => {
		const knownHarnesses = observableValue<readonly string[]>('knownHarnesses', []);
		const { tabs } = createHarness(disposables, { isAgentHost: true, secondaryHarness: 'claude', knownHarnesses });
		const snapshot = () => tabs[1].getAttribute('aria-label');

		const cold = snapshot();
		knownHarnesses.set(['claude'], undefined);

		assert.deepStrictEqual({ cold, loaded: snapshot() }, {
			cold: 'Parent Session / Secondary Chat, State: Completed, uses harness Other Harness',
			loaded: 'Parent Session / Secondary Chat, State: Completed, uses harness Claude',
		});
	});

	test('renders unread state from each chat', () => {
		const { tabs, activeChatResource } = createHarness(disposables, { mainIsRead: false, secondaryIsRead: false });
		const snapshot = () => tabs.map(tab => ({
			unread: tab.classList.contains('unread'),
			ariaLabel: tab.getAttribute('aria-label'),
		}));

		const mainActive = snapshot();
		activeChatResource.set('test-chat://secondary', undefined);
		const secondaryActive = snapshot();

		assert.deepStrictEqual({ mainActive, secondaryActive }, {
			mainActive: [
				{ unread: false, ariaLabel: 'Main Chat, State: Completed, unread' },
				{ unread: true, ariaLabel: 'Parent Session / Secondary Chat, State: Completed, unread' },
			],
			secondaryActive: [
				{ unread: true, ariaLabel: 'Main Chat, State: Completed, unread' },
				{ unread: false, ariaLabel: 'Parent Session / Secondary Chat, State: Completed, unread' },
			],
		});
	});

	for (const connected of [true, false]) {
		for (const readOnly of [false, true]) {
			test(`shares the leading status slot without replacing close controls (connected: ${connected}, read-only: ${readOnly})`, () => {
				const harness = createHarness(disposables);
				const root = attachConnectedBar(harness);
				root.classList.toggle('modern-ui-connected-editor-tabs', connected);
				const status = observableValue('chat.status', SessionStatus.InProgress);
				const isRead = observableValue('chat.isRead', true);
				const interactivity = constObservable(readOnly ? ChatInteractivity.ReadOnly : ChatInteractivity.Full);
				const chat = { ...harness.session.chats.get()[1], status, isRead, interactivity };
				harness.chats.set([harness.session.mainChat.get(), chat], undefined);
				const tab = harness.bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')[1];
				const snapshot = () => {
					const indicator = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-indicator')!;
					const label = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-label')!;
					return {
						indicatorBeforeTitle: mainWindow.getComputedStyle(indicator).display !== 'none' && indicator.getBoundingClientRect().right <= label.getBoundingClientRect().left,
						pixelSpinner: tab.querySelectorAll('.monaco-pixel-spinner').length,
						rotatingSpinner: tab.querySelectorAll('.codicon-loading').length,
						indicatorDisplay: mainWindow.getComputedStyle(indicator).display,
						closeAction: tab.querySelector('.chat-composite-bar-tab-actions .action-label') !== null,
						ariaLabel: tab.getAttribute('aria-label'),
					};
				};
				const progress = snapshot();
				status.set(SessionStatus.NeedsInput, undefined);
				const needsInput = snapshot();
				transaction(tx => {
					status.set(SessionStatus.Completed, tx);
					isRead.set(false, tx);
				});
				const unread = snapshot();
				harness.activeChatResource.set(chat.resource.toString(), undefined);
				const active = snapshot();

				const lock = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-lock')!;
				const indicator = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-indicator')!;
				const label = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-label')!;
				assert.deepStrictEqual({ progress, needsInput, unread, active, lockDisplay: mainWindow.getComputedStyle(lock).display, leadingOrder: indicator.nextElementSibling === lock && lock.nextElementSibling === label, decorative: indicator.getAttribute('aria-hidden') }, {
					progress: { indicatorBeforeTitle: true, pixelSpinner: 1, rotatingSpinner: 0, indicatorDisplay: 'flex', closeAction: true, ariaLabel: 'Parent Session / Secondary Chat, State: In Progress' },
					needsInput: { indicatorBeforeTitle: true, pixelSpinner: 0, rotatingSpinner: 0, indicatorDisplay: 'flex', closeAction: true, ariaLabel: 'Parent Session / Secondary Chat, State: Needs input' },
					unread: { indicatorBeforeTitle: true, pixelSpinner: 0, rotatingSpinner: 0, indicatorDisplay: 'flex', closeAction: true, ariaLabel: 'Parent Session / Secondary Chat, State: Completed, unread' },
					active: { indicatorBeforeTitle: false, pixelSpinner: 0, rotatingSpinner: 0, indicatorDisplay: 'none', closeAction: true, ariaLabel: 'Parent Session / Secondary Chat, State: Completed, unread' },
					lockDisplay: readOnly ? 'flex' : 'none',
					leadingOrder: true,
					decorative: 'true',
				});
			});
		}
	}

	test('updates tab progress for reduced motion without restarting it on read changes', () => {
		let reducedMotion = false;
		const onDidChangeReducedMotion = disposables.add(new Emitter<void>());
		const accessibilityService = new class extends TestAccessibilityService {
			override readonly onDidChangeReducedMotion = onDidChangeReducedMotion.event;
			override isMotionReduced(): boolean { return reducedMotion; }
		}();
		const harness = createHarness(disposables, { accessibilityService });
		attachConnectedBar(harness);
		const isRead = observableValue('chat.isRead', true);
		const chat = { ...harness.session.mainChat.get(), status: constObservable(SessionStatus.InProgress), isRead };
		harness.chats.set([chat], undefined);
		const tab = harness.bar.element.querySelector<HTMLElement>('.chat-composite-bar-tab')!;
		const indicator = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-indicator')!;
		const label = tab.querySelector<HTMLElement>('.chat-composite-bar-tab-label')!;
		const initialSpinner = tab.querySelector('.monaco-pixel-spinner');
		isRead.set(false, undefined);
		const preservedSpinner = initialSpinner !== null && tab.querySelector('.monaco-pixel-spinner') === initialSpinner;
		reducedMotion = true;
		onDidChangeReducedMotion.fire();
		const reduced = {
			pixelSpinner: tab.querySelector('.monaco-pixel-spinner:not([data-icon-fading-out])') !== null,
			staticIcon: tab.querySelector('.chat-composite-bar-tab-indicator-icon .codicon-session-in-progress:not([data-icon-fading-out])') !== null,
			indicatorDisplay: mainWindow.getComputedStyle(indicator).display,
			indicatorBeforeTitle: indicator.getBoundingClientRect().width > 0 && indicator.getBoundingClientRect().right <= label.getBoundingClientRect().left,
		};
		reducedMotion = false;
		onDidChangeReducedMotion.fire();

		assert.deepStrictEqual({
			preservedSpinner,
			reduced,
			restoredSpinner: tab.querySelector('.monaco-pixel-spinner:not([data-icon-fading-out])') !== null,
		}, {
			preservedSpinner: true,
			reduced: { pixelSpinner: false, staticIcon: true, indicatorDisplay: 'flex', indicatorBeforeTitle: true },
			restoredSpinner: true,
		});
	});

	test('arrow, Home, and End keys move focus and activate chat tabs', () => {
		const { bar, container, sessionsService, tabs } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		const dispatchKey = (target: HTMLElement, key: string, keyCode: number) => {
			const keyDown = new KeyboardEvent(EventType.KEY_DOWN, { key, keyCode, bubbles: true, cancelable: true });
			const keyUp = new KeyboardEvent(EventType.KEY_UP, { key, keyCode, bubbles: true, cancelable: true });
			target.dispatchEvent(keyDown);
			target.dispatchEvent(keyUp);
			return { keyDown, keyUp };
		};

		tabs[0].focus();
		const rightArrow = dispatchKey(tabs[0], 'ArrowRight', 39);
		const leftArrow = dispatchKey(tabs[1], 'ArrowLeft', 37);
		const end = dispatchKey(tabs[0], 'End', 35);
		const home = dispatchKey(tabs[1], 'Home', 36);
		const startBoundaryArrow = dispatchKey(tabs[0], 'ArrowLeft', 37);

		assert.deepStrictEqual({
			openedChats: sessionsService.openedChats.map(resource => resource.toString()),
			focusedTab: bar.element.contains(mainWindow.document.activeElement) ? mainWindow.document.activeElement?.getAttribute('data-chat-resource') : undefined,
			defaultPrevented: [rightArrow, leftArrow, end, home, startBoundaryArrow].map(events => [events.keyDown.defaultPrevented, events.keyUp.defaultPrevented]),
		}, {
			openedChats: ['test-chat://secondary', 'test-chat://main', 'test-chat://secondary', 'test-chat://main'],
			focusedTab: 'test-chat://main',
			defaultPrevented: [[true, true], [true, true], [true, true], [true, true], [true, false]],
		});
	});

	test('does not render New Chat in the tab bar', () => {
		const { bar } = createHarness(disposables);

		assert.strictEqual(bar.element.querySelector('.chat-composite-bar-new-chat'), null);
	});

	test('uses the shared F2 rename command for chat tabs', async () => {
		const { commandService, container, contextMenuService, session, tabs } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		tabs[1].dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));
		const renameAction = contextMenuService.delegate?.getActions().find(action => action.id === RENAME_CHAT_COMMAND_ID);
		assert.ok(renameAction);
		const keybinding = contextMenuService.delegate?.getKeyBinding?.(renameAction);
		await renameAction.run();

		assert.deepStrictEqual({
			label: renameAction.label,
			keybinding: keybinding?.getLabel(),
			commandCalls: commandService.calls,
		}, {
			label: 'Rename...',
			keybinding: 'F2',
			commandCalls: [{
				commandId: RENAME_CHAT_COMMAND_ID,
				args: [{
					session,
					chat: session.visibleChatTabs.get()[1],
					inline: true,
				}, undefined, testPaneContext],
			}],
		});
	});

	test('renames the session from the main chat tab', async () => {
		const { commandService, container, contextMenuService, session, tabs } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		tabs[0].dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));
		const actions = contextMenuService.delegate?.getActions() ?? [];
		await actions.find(action => action.label === 'Rename...')?.run();

		assert.deepStrictEqual({
			labels: actions.map(action => action instanceof Separator ? 'separator' : action.label),
			commandCalls: commandService.calls,
		}, {
			labels: ['Close Others', 'separator', 'Mark as Unread', 'separator', 'Rename...'],
			commandCalls: [{ commandId: RENAME_SESSION_COMMAND_ID, args: [session] }],
		});
	});

	test('runs the shared Close and the sessions list\'s read state commands from chat tab menus, which every window with chat tabs registers, not the agent sessions\' Mark as Unread', async () => {
		const { commandService, container, contextMenuService, session, tabs } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		const run = async (tab: HTMLElement, id: string) => {
			tab.dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));
			await contextMenuService.delegate?.getActions().find(action => action.id === id)?.run();
		};
		await run(tabs[0], SESSIONS_LIST_MARK_UNREAD_COMMAND_ID);
		await run(tabs[1], CLOSE_CHAT_COMMAND_ID);

		assert.deepStrictEqual(commandService.calls, [
			{ commandId: SESSIONS_LIST_MARK_UNREAD_COMMAND_ID, args: [{ session, chat: session.visibleChatTabs.get()[0] }] },
			{ commandId: CLOSE_CHAT_COMMAND_ID, args: [session, session.visibleChatTabs.get()[1], testPaneContext] },
		]);
	});

	test('offers main chat tab Rename only when the session can be renamed', () => {
		const { container, contextMenuService, tabs } = createHarness(disposables, { sessionSupportsRename: false });
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		const menuLabels = (tab: HTMLElement) => {
			tab.dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));
			return contextMenuService.delegate?.getActions().map(action => action instanceof Separator ? 'separator' : action.label);
		};

		assert.deepStrictEqual({
			main: menuLabels(tabs[0]),
			secondary: menuLabels(tabs[1]),
		}, {
			main: ['Close Others', 'separator', 'Mark as Unread'],
			secondary: ['Close', 'Close Others', 'separator', 'Rename...', 'Delete...'],
		});
	});

	test('offers Close Others on a chat tab while another tab of the strip can be closed, the main chat included', async () => {
		const { chats, commandService, container, contextMenuService, session } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		const [mainChat, secondaryChat] = chats.get();
		const thirdChat = createChat('third', 'Third Chat');
		const tabsOf = () => Array.from(container.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));
		const closeOthersOf = (tab: HTMLElement) => {
			tab.dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));
			return contextMenuService.delegate?.getActions().find(action => action.id === CLOSE_OTHER_CHATS_COMMAND_ID);
		};

		const offeredWithTwoTabs = tabsOf().map(tab => closeOthersOf(tab)?.label);
		chats.set([mainChat, secondaryChat, thirdChat], undefined);
		const offeredWithThreeTabs = tabsOf().map(tab => closeOthersOf(tab)?.label);
		for (const tab of tabsOf()) {
			await closeOthersOf(tab)?.run();
		}
		// Nothing is left to close on a lone tab.
		chats.set([secondaryChat], undefined);
		const offeredOnLoneTab = tabsOf().map(tab => closeOthersOf(tab)?.label);

		assert.deepStrictEqual({ offeredWithTwoTabs, offeredWithThreeTabs, offeredOnLoneTab, commandCalls: commandService.calls }, {
			offeredWithTwoTabs: ['Close Others', 'Close Others'],
			offeredWithThreeTabs: ['Close Others', 'Close Others', 'Close Others'],
			offeredOnLoneTab: [undefined],
			commandCalls: [
				{ commandId: CLOSE_OTHER_CHATS_COMMAND_ID, args: [session, mainChat, testPaneContext, [secondaryChat, thirdChat]] },
				{ commandId: CLOSE_OTHER_CHATS_COMMAND_ID, args: [session, secondaryChat, testPaneContext, [mainChat, thirdChat]] },
				{ commandId: CLOSE_OTHER_CHATS_COMMAND_ID, args: [session, thirdChat, testPaneContext, [mainChat, secondaryChat]] },
			],
		});
	});

	test('shows Copy Link between the state and manage actions of the chat tab context menu', () => {
		const { container, contextMenuService, tabs } = createHarness(disposables, { isAgentHost: true });
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		tabs[1].dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));

		assert.deepStrictEqual(contextMenuService.delegate?.getActions().map(action => action instanceof Separator ? 'separator' : action.label), [
			'Close',
			'Close Others',
			'separator',
			'Copy Link',
			'separator',
			'Rename...',
			'Delete...',
		]);
	});

	test('separates archive or restore from Rename and Delete in chat tab menus', async () => {
		const snapshots: { archived: boolean; actionId: string | undefined; menuIds: readonly string[]; commandIds: readonly string[] }[] = [];
		for (const archived of [false, true]) {
			const { commandService, container, contextMenuService, tabs } = createHarness(disposables, { secondaryArchived: archived, secondaryCanArchive: true });
			mainWindow.document.body.appendChild(container);
			try {
				tabs[1].dispatchEvent(new MouseEvent(EventType.CONTEXT_MENU, { bubbles: true, cancelable: true, button: 2 }));
				const expectedActionId = archived ? UNARCHIVE_CHAT_COMMAND_ID : ARCHIVE_CHAT_COMMAND_ID;
				const actions = contextMenuService.delegate?.getActions() ?? [];
				const action = actions.find(candidate => candidate.id === expectedActionId);
				await action?.run();
				snapshots.push({
					archived,
					actionId: action?.id,
					menuIds: actions.map(action => action instanceof Separator ? 'separator' : action.id),
					commandIds: commandService.calls.map(call => call.commandId),
				});
			} finally {
				container.remove();
			}
		}

		assert.deepStrictEqual(snapshots, [
			{
				archived: false,
				actionId: ARCHIVE_CHAT_COMMAND_ID,
				menuIds: [CLOSE_CHAT_COMMAND_ID, CLOSE_OTHER_CHATS_COMMAND_ID, 'separator', ARCHIVE_CHAT_COMMAND_ID, 'separator', RENAME_CHAT_COMMAND_ID, 'sessionCompositeBar.deleteChat'],
				commandIds: [ARCHIVE_CHAT_COMMAND_ID],
			},
			{
				archived: true,
				actionId: UNARCHIVE_CHAT_COMMAND_ID,
				menuIds: [CLOSE_CHAT_COMMAND_ID, CLOSE_OTHER_CHATS_COMMAND_ID, 'separator', UNARCHIVE_CHAT_COMMAND_ID, 'separator', RENAME_CHAT_COMMAND_ID, 'sessionCompositeBar.deleteChat'],
				commandIds: [UNARCHIVE_CHAT_COMMAND_ID],
			},
		]);
	});

	test('matches the default and compact editor tab strip heights', () => {
		const { bar, container, editorGroupsService } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);

		disposables.add(toDisposable(() => container.remove()));
		const tabsRow = bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row');
		const tabs = bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs');
		const defaultHeight = {
			barHeight: mainWindow.getComputedStyle(bar.element).height,
			tabsRowHeight: tabsRow && mainWindow.getComputedStyle(tabsRow).height,
			tabsHeight: tabs && mainWindow.getComputedStyle(tabs).height,
		};

		editorGroupsService.setTabHeight('compact');
		const compactHeight = {
			barHeight: mainWindow.getComputedStyle(bar.element).height,
			tabsRowHeight: tabsRow && mainWindow.getComputedStyle(tabsRow).height,
			tabsHeight: tabs && mainWindow.getComputedStyle(tabs).height,
			hasCompactClass: bar.element.classList.contains('compact-height'),
		};

		assert.deepStrictEqual({ defaultHeight, compactHeight }, {
			defaultHeight: {
				barHeight: '32px',
				tabsRowHeight: '32px',
				tabsHeight: '32px',
			},
			compactHeight: {
				barHeight: '28px',
				tabsRowHeight: '28px',
				tabsHeight: '28px',
				hasCompactClass: true,
			},
		});
	});

	test('updates active, visibility, and session action state without rebuilding tabs', () => {
		const { activeChatResource, bar, showSessionActions, tabs, visible } = createHarness(disposables);
		const secondaryResource = tabs[1].dataset.chatResource!;

		activeChatResource.set(secondaryResource, undefined);
		const tabsAfterActiveChange = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));
		visible.set(false, undefined);
		const tabsAfterHidden = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));
		const displayWhileHidden = bar.element.style.display;
		visible.set(true, undefined);
		const tabsAfterVisible = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));
		showSessionActions.set(false, undefined);
		const tabsAfterActionsHidden = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));
		const actionsHidden = bar.element.querySelector<HTMLElement>('.session-chat-tabs-actions')?.classList.contains('hidden');
		showSessionActions.set(true, undefined);
		const tabsAfterActionsVisible = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));

		assert.deepStrictEqual({
			activeTab: bar.element.querySelector<HTMLElement>('.chat-composite-bar-tab.active')?.dataset.chatResource,
			ariaSelected: tabsAfterActiveChange.map(tab => tab.getAttribute('aria-selected')),
			tabIndices: tabsAfterActiveChange.map(tab => tab.tabIndex),
			actionTabIndices: tabsAfterActiveChange.map(tab => tab.querySelector<HTMLElement>('.chat-composite-bar-tab-actions .action-label')?.tabIndex),
			tabsPreserved: tabsAfterVisible.map((tab, index) => tab === tabs[index]),
			tabsPreservedWhileHidden: tabsAfterHidden.map((tab, index) => tab === tabs[index]),
			tabsPreservedWithActionsHidden: tabsAfterActionsHidden.map((tab, index) => tab === tabs[index]),
			tabsPreservedWithActionsVisible: tabsAfterActionsVisible.map((tab, index) => tab === tabs[index]),
			displayWhileHidden,
			actionsHidden,
		}, {
			activeTab: secondaryResource,
			ariaSelected: ['false', 'true'],
			tabIndices: [-1, 0],
			actionTabIndices: [undefined, 0],
			tabsPreserved: [true, true],
			tabsPreservedWhileHidden: [true, true],
			tabsPreservedWithActionsHidden: [true, true],
			tabsPreservedWithActionsVisible: [true, true],
			displayWhileHidden: 'none',
			actionsHidden: true,
		});
	});

	test('does not measure the tab strip while hidden and measures it once shown', () => {
		const { activeChatResource, bar, chats, tabs, visible } = createHarness(disposables);
		const tabStrip = bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
		let layoutReads = 0;
		for (const property of ['clientWidth', 'scrollWidth']) {
			Object.defineProperty(tabStrip, property, { configurable: true, get: () => { layoutReads++; return 0; } });
		}

		visible.set(false, undefined);
		layoutReads = 0;
		activeChatResource.set(tabs[1].dataset.chatResource!, undefined);
		chats.set([...chats.get()], undefined);
		const readsWhileHidden = layoutReads;
		visible.set(true, undefined);

		assert.deepStrictEqual({ readsWhileHidden, measuredWhenShown: layoutReads > 0 }, { readsWhileHidden: 0, measuredWhenShown: true });
	});
	test('tracks height changes from ResizeObserver', () => {
		const { bar } = createHarness(disposables, { resizeObserverCtor: TestResizeObserver });
		const resizeObserver = TestResizeObserver.instance;
		assert.ok(resizeObserver);
		const observedHeights: number[] = [];
		disposables.add(bar.onDidChangeHeight(() => observedHeights.push(bar.height)));

		resizeObserver.fire(32);
		resizeObserver.fire(32);
		resizeObserver.fire(0);

		assert.deepStrictEqual({
			height: bar.height,
			observedHeights,
			observedBox: resizeObserver.observedBox,
		}, {
			height: 0,
			observedHeights: [32, 0],
			observedBox: 'border-box',
		});
	});

	test('applies the active state when chat membership rebuilds tabs', () => {
		const { activeChatResource, bar, chats } = createHarness(disposables);
		const tertiaryChat = createChat('tertiary', 'Tertiary Chat');

		chats.set([...chats.get(), tertiaryChat], undefined);
		const tabs = Array.from(bar.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab'));

		assert.deepStrictEqual({
			chatResources: tabs.map(tab => tab.dataset.chatResource),
			activeTab: bar.element.querySelector<HTMLElement>('.chat-composite-bar-tab.active')?.dataset.chatResource,
			ariaSelected: tabs.map(tab => tab.getAttribute('aria-selected')),
			actionSpacingMarkers: tabs.map(tab => tab.classList.contains('has-chat-tab-actions')),
		}, {
			chatResources: [
				'test-chat://main',
				'test-chat://secondary',
				'test-chat://tertiary',
			],
			activeTab: activeChatResource.get(),
			ariaSelected: ['true', 'false', 'false'],
			actionSpacingMarkers: [false, true, true],
		});
	});

	test('middle-click closes the targeted inactive non-main chat', () => {
		const { store, commandService, sessionsService, bar, session, tabs } = createHarness(disposables);
		let bubbled = 0;
		store.add(addDisposableListener(bar.element, EventType.AUXCLICK, () => bubbled++));
		const event = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 1, cancelable: true });

		const dispatchResult = tabs[1].dispatchEvent(event);

		assert.deepStrictEqual({
			commandCalls: commandService.calls,
			openedChats: sessionsService.openedChats,
			defaultPrevented: event.defaultPrevented,
			dispatchResult,
			bubbled,
		}, {
			commandCalls: [{
				commandId: CLOSE_CHAT_COMMAND_ID,
				args: [session, session.visibleChatTabs.get()[1], testPaneContext],
			}],
			openedChats: [],
			defaultPrevented: true,
			dispatchResult: false,
			bubbled: 0,
		});

	});

	test('close action targets its rendered chat tab', () => {
		const { commandService, session, tabs } = createHarness(disposables);
		const closeAction = tabs[1].querySelector<HTMLElement>('.chat-composite-bar-tab-actions .action-label');
		assert.ok(closeAction);

		closeAction.click();

		assert.deepStrictEqual(commandService.calls, [{
			commandId: CLOSE_CHAT_COMMAND_ID,
			args: [session, session.visibleChatTabs.get()[1], testPaneContext],
		}]);
	});

	test('middle-click closes the main chat session and other auxiliary clicks are ignored', () => {
		const { store, commandService, sessionsService, bar, tabs } = createHarness(disposables);
		let bubbled = 0;
		store.add(addDisposableListener(bar.element, EventType.AUXCLICK, () => bubbled++));
		const mainMiddleClick = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 1, cancelable: true });
		const secondaryRightClick = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 2, cancelable: true });

		tabs[0].dispatchEvent(mainMiddleClick);
		tabs[1].dispatchEvent(secondaryRightClick);

		assert.deepStrictEqual({
			commandCalls: commandService.calls,
			closedSessions: sessionsService.closedSessions,
			mainDefaultPrevented: mainMiddleClick.defaultPrevented,
			secondaryDefaultPrevented: secondaryRightClick.defaultPrevented,
			bubbled,
		}, {
			commandCalls: [],
			closedSessions: ['session'],
			mainDefaultPrevented: true,
			secondaryDefaultPrevented: false,
			bubbled: 1,
		});
	});

	test('prevents native middle-button behavior on the scrollable tab container', () => {
		const { bar } = createHarness(disposables);
		const tabsContainer = bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs')!;
		const middleMouseDown = new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, button: 1, cancelable: true });
		const leftMouseDown = new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, button: 0, cancelable: true });
		const middleMouseUp = new MouseEvent(EventType.MOUSE_UP, { bubbles: true, button: 1, cancelable: true });

		tabsContainer.dispatchEvent(middleMouseDown);
		tabsContainer.dispatchEvent(leftMouseDown);
		tabsContainer.dispatchEvent(middleMouseUp);

		assert.deepStrictEqual({
			middleMouseDown: middleMouseDown.defaultPrevented,
			leftMouseDown: leftMouseDown.defaultPrevented,
			middleMouseUp: middleMouseUp.defaultPrevented,
		}, {
			middleMouseDown: true,
			leftMouseDown: false,
			middleMouseUp: isLinux,
		});
	});

	for (const standaloneChat of [false, true]) {
		test(`double-clicking the empty space of the tab row adds a chat to the session from its pane, but not on tabs or actions (detached: ${standaloneChat})`, () => {
			disposables.add(CommandsRegistry.registerCommand(ADD_CHAT_TO_SESSION_COMMAND_ID, () => { }));
			const { bar, commandService, session, tabs } = createHarness(disposables, { standaloneChat });
			const dblclick = (selector: string) => bar.element.querySelector<HTMLElement>(selector)!.dispatchEvent(new MouseEvent(EventType.DBLCLICK, { bubbles: true, button: 0, cancelable: true }));

			dblclick('.chat-composite-bar-tabs-row');
			dblclick('.chat-composite-bar-tabs');
			dblclick('.session-chat-tabs-actions');
			tabs[0].dispatchEvent(new MouseEvent(EventType.DBLCLICK, { bubbles: true, button: 0, cancelable: true }));
			tabs[1].dispatchEvent(new MouseEvent(EventType.DBLCLICK, { bubbles: true, button: 0, cancelable: true }));

			// The pane's host context lets the new chat open in the pane, such as beside a detached pane whose session's slot is closed.
			assert.deepStrictEqual({
				calls: commandService.calls,
				renaming: tabs.map(tab => tab.classList.contains('editing')),
			}, {
				calls: [
					{ commandId: ADD_CHAT_TO_SESSION_COMMAND_ID, args: [session, undefined, testPaneContext] },
					{ commandId: ADD_CHAT_TO_SESSION_COMMAND_ID, args: [session, undefined, testPaneContext] },
				],
				renaming: [false, true],
			});
		});
	}

	test('middle-click in the rename input does not close the chat', () => {
		const { commandService, tabs } = createHarness(disposables);
		tabs[1].dispatchEvent(new MouseEvent(EventType.DBLCLICK, { bubbles: true, button: 0, cancelable: true }));
		const input = tabs[1].querySelector<HTMLInputElement>('.chat-composite-bar-tab-input input')!;
		const mouseDownEvent = new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true, button: 1, cancelable: true });
		const mouseUpEvent = new MouseEvent(EventType.MOUSE_UP, { bubbles: true, button: 1, cancelable: true });
		const auxClickEvent = new MouseEvent(EventType.AUXCLICK, { bubbles: true, button: 1, cancelable: true });

		input.dispatchEvent(mouseDownEvent);
		input.dispatchEvent(mouseUpEvent);
		input.dispatchEvent(auxClickEvent);

		assert.deepStrictEqual({
			commandCalls: commandService.calls,
			mouseDownDefaultPrevented: mouseDownEvent.defaultPrevented,
			mouseUpDefaultPrevented: mouseUpEvent.defaultPrevented,
			auxClickDefaultPrevented: auxClickEvent.defaultPrevented,
		}, {
			commandCalls: [],
			mouseDownDefaultPrevented: false,
			mouseUpDefaultPrevented: false,
			auxClickDefaultPrevented: false,
		});
	});

	test('rename input commits on Enter and on blur, and Escape cancels', () => {
		const { renamedChats, tabs } = createHarness(disposables);
		const rename = (title: string, end: (input: HTMLInputElement) => void) => {
			tabs[1].dispatchEvent(new MouseEvent(EventType.DBLCLICK, { bubbles: true, button: 0, cancelable: true }));
			const input = tabs[1].querySelector<HTMLInputElement>('.chat-composite-bar-tab-input input')!;
			input.value = title;
			end(input);
		};
		const pressKey = (input: HTMLInputElement, key: string, keyCode: number) => input.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { key, code: key, keyCode, bubbles: true, cancelable: true }));

		rename('Committed on Enter', input => pressKey(input, 'Enter', 13));
		rename('Committed on blur', input => input.dispatchEvent(new FocusEvent(EventType.BLUR)));
		rename('Cancelled with Escape', input => {
			pressKey(input, 'Escape', 27);
			input.dispatchEvent(new FocusEvent(EventType.BLUR));
		});

		assert.deepStrictEqual(renamedChats, ['test-chat://secondary: Committed on Enter', 'test-chat://secondary: Committed on blur']);
	});

	test('rename input lets clipboard and editing shortcuts reach the workbench keybinding dispatcher without driving the tab', () => {
		const { container, sessionsService, tabs } = createHarness(disposables);
		const bubbled: string[] = [];
		container.addEventListener(EventType.KEY_DOWN, e => bubbled.push(e.code));
		tabs[1].dispatchEvent(new MouseEvent(EventType.DBLCLICK, { bubbles: true, button: 0, cancelable: true }));
		const input = tabs[1].querySelector<HTMLInputElement>('.chat-composite-bar-tab-input input')!;
		const openedBefore = sessionsService.openedChats.length;

		for (const code of ['KeyV', 'KeyC', 'KeyX', 'KeyA', 'KeyZ']) {
			input.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { code, key: code.slice(-1).toLowerCase(), ctrlKey: true, metaKey: true, bubbles: true, cancelable: true }));
		}
		const typingDefaultPrevented: boolean[] = [];
		for (const [code, key, keyCode] of [['Space', ' ', 32], ['ArrowLeft', 'ArrowLeft', 37], ['Home', 'Home', 36]] as const) {
			const keyDown = new KeyboardEvent(EventType.KEY_DOWN, { code, key, keyCode, bubbles: true, cancelable: true });
			const keyUp = new KeyboardEvent(EventType.KEY_UP, { code, key, keyCode, bubbles: true, cancelable: true });
			input.dispatchEvent(keyDown);
			input.dispatchEvent(keyUp);
			typingDefaultPrevented.push(keyDown.defaultPrevented || keyUp.defaultPrevented);
		}

		assert.deepStrictEqual({
			bubbled,
			typingDefaultPrevented,
			openedChatsDuringRename: sessionsService.openedChats.length - openedBefore,
			stillEditing: tabs[1].querySelector('.chat-composite-bar-tab-input input') === input,
		}, {
			bubbled: ['KeyV', 'KeyC', 'KeyX', 'KeyA', 'KeyZ', 'Space', 'ArrowLeft', 'Home'],
			typingDefaultPrevented: [false, false, false],
			openedChatsDuringRename: 0,
			stillEditing: true,
		});
	});

	// Regression: a chat-tab drag must carry its group-move payload on the
	// `dataTransfer` (readable by the chat-groups drop target), not on the shared
	// LocalSelectionTransfer singleton. The singleton is also used by the
	// chat-reference drag, and — being single-slot — the reference payload would
	// otherwise clobber the group-move payload, so dragging a tab to split chats
	// side by side silently did nothing. See the chat-groups DnD in
	// chatGroupDropTarget.ts / chatGroupsView.ts.
	test('dragging a chat tab carries the group-move payload on the dataTransfer', () => {
		const { tabs, session } = createHarness(disposables);
		const dataTransfer = new DataTransfer();
		const dragStart = new DragEvent(EventType.DRAG_START, { bubbles: true, cancelable: true, dataTransfer });

		tabs[1].dispatchEvent(dragStart);

		const secondaryChat = session.visibleChatTabs.get()[1];
		assert.deepStrictEqual({
			isChatDrag: isSessionChatDrag(dragStart),
			isSameSessionDrag: isSessionChatDrag(dragStart, session.sessionId),
			isOtherSessionDrag: isSessionChatDrag(dragStart, 'other-session'),
			payload: getSessionChatDragData(dragStart),
			// Like an editor tab's new-window drag, only `vnd.code` types: other apps such as Finder
			// reject the drop (no text clipping is created), so dropping it there opens a chat window.
			externalTypes: [...dataTransfer.types].filter(type => !type.startsWith('application/vnd.code.')),
		}, {
			isChatDrag: true,
			isSameSessionDrag: true,
			isOtherSessionDrag: false,
			payload: { sessionId: session.sessionId, resource: secondaryChat.resource.toString() },
			externalTypes: [],
		});
	});

	test('chat-reference drags resolve their backend through the session-scoped runtime', () => {
		const backendChat = URI.parse('opaque-chat://host/default');
		const runtime = upcastPartial<IAgentHostSessionsProvider>({
			id: LOCAL_AGENT_HOST_PROVIDER_ID,
			getHarnessPresentation: () => undefined,
			getBackendChatResource: () => backendChat,
		});
		const { tabs, session } = createHarness(disposables, {
			providerLookup: (_providerId, sessionId) => sessionId === 'session' ? runtime : undefined,
		});
		const event = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
		tabs[1].dispatchEvent(event);
		const payload = extractChatReferenceDropData(event);
		tabs[1].dispatchEvent(new DragEvent('dragend', { bubbles: true }));
		assert.deepStrictEqual(payload, {
			chatResource: backendChat.toString(),
			clientResource: session.visibleChatTabs.get()[1].resource.toString(),
			title: 'Secondary Chat',
		});
	});

	test('tabs reject drags near pane resize boundaries but not between neighboring tabs', () => {
		const { container, tabs, store } = createHarness(disposables);
		container.classList.add('chat-group-view');
		container.style.width = '400px';
		container.style.height = '200px';
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const bounds = container.getBoundingClientRect();
		const results = [[5, 16], [6, 16], [40, 5], [40, 6]].map(([x, y]) => {
			const tab = tabs[0];
			tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: bounds.left + x, clientY: bounds.top + y }));
			const event = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
			tab.dispatchEvent(event);
			tab.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
			return { blocked: event.defaultPrevented, hasPayload: isSessionChatDrag(event) };
		});
		const peer = tabs[1];
		const peerBounds = peer.getBoundingClientRect();
		peer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: peerBounds.left + 5, clientY: bounds.top + 16 }));
		const peerDrag = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
		peer.dispatchEvent(peerDrag);
		peer.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
		assert.deepStrictEqual({ results, peerBlocked: peerDrag.defaultPrevented }, {
			results: [true, false, true, false].map(blocked => ({ blocked, hasPayload: !blocked })),
			peerBlocked: false,
		});
	});

	for (const standaloneChat of [false, true]) {
		test(`shows parent context only for an independently positioned child tab (standalone: ${standaloneChat})`, () => {
			const { bar, activeChatResource, chats, tabs } = createHarness(disposables, { standaloneChat });
			activeChatResource.set(chats.get()[1].resource.toString(), undefined);
			assert.deepStrictEqual({
				hasRightLabel: bar.element.querySelector('.session-chat-tabs-parent') !== null,
				hasBreadcrumbs: bar.element.querySelector('.session-header-breadcrumbs') !== null,
				tabs: tabs.map(tab => ({
					title: tab.querySelector('.label-name')?.textContent,
					description: tab.querySelector('.label-description')?.textContent ?? '',
					hasSeparator: tab.classList.contains('has-description'),
					nameFirst: tab.querySelector('.monaco-icon-label-container')?.firstElementChild?.classList.contains('monaco-icon-name-container'),
				})),
			}, {
				hasRightLabel: false,
				hasBreadcrumbs: false,
				tabs: [
					{ title: 'Main Chat', description: '', hasSeparator: false, nameFirst: true },
					{ title: 'Secondary Chat', description: standaloneChat ? 'Parent Session' : '', hasSeparator: standaloneChat, nameFirst: true },
				],
			});
		});
	}

	test('separates the tab title and parent description with a dot without changing the accessible label', () => {
		const { container, tabs } = createHarness(disposables, { standaloneChat: true });
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const description = tabs[1].querySelector<HTMLElement>('.label-description')!;
		assert.deepStrictEqual({
			separator: mainWindow.getComputedStyle(description, '::before').content,
			parent: description.textContent,
			ariaLabel: tabs[1].getAttribute('aria-label'),
			mainHasDescription: tabs[0].classList.contains('has-description'),
		}, {
			separator: '"\u00b7"',
			parent: 'Parent Session',
			ariaLabel: 'Parent Session / Secondary Chat, State: Completed',
			mainHasDescription: false,
		});
	});

	test('tab descriptions track nested chat ancestors and parent renames', () => {
		const { bar, session: original, chats, activeChatResource, visible, showSessionActions } = createHarness(disposables);
		const parentTitle = observableValue('parentTitle', 'Parent Chat');
		const parent = { ...chats.get()[1], title: parentTitle };
		const child = { ...parent, resource: URI.parse('test-chat://nested'), title: constObservable('Nested Chat'), origin: { kind: ChatOriginKind.SideChat, parentChat: parent.resource } };
		const sessionTitle = observableValue('sessionTitle', 'Parent Session');
		const session = { ...original, title: sessionTitle, chats: constObservable([chats.get()[0], parent, child]) };
		bar.setGroup({
			session, isDetached: true, closePane: () => { }, chats: session.chats, activeChatResource, mainChatResource: constObservable(chats.get()[0].resource.toString()),
			visible, showSessionActions, openChat: () => { },
		});
		const nestedTab = bar.element.querySelector<HTMLElement>('[data-chat-resource="test-chat://nested"]')!;
		const description = () => nestedTab.querySelector('.label-description')?.textContent;
		const before = description();
		sessionTitle.set('Renamed Session', undefined);
		parentTitle.set('Renamed Parent', undefined);
		assert.deepStrictEqual({ before, after: description(), ariaLabel: nestedTab.getAttribute('aria-label') }, {
			before: 'Parent Session / Parent Chat',
			after: 'Renamed Session / Renamed Parent',
			ariaLabel: 'Renamed Session / Renamed Parent / Nested Chat, State: Completed',
		});
	});

	test('chat tabs use a drag cursor without a drag-handle icon', () => {
		const { bar, container } = createHarness(disposables);
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const tab = bar.element.querySelector<HTMLElement>('.chat-composite-bar-tab')!;
		const row = bar.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!;
		row.classList.add('hovered');
		assert.deepStrictEqual({
			hasDragHandle: bar.element.querySelector('.session-chat-tab-drag-handle') !== null,
			cursor: mainWindow.getComputedStyle(tab).cursor,
			draggable: tab.draggable,
		}, { hasDragHandle: false, cursor: 'grab', draggable: true });
	});
});
