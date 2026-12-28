/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../base/common/async.js';
import { IAction, toAction } from '../../../base/common/actions.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, ISettableObservable, observableValue, transaction } from '../../../base/common/observable.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { URI } from '../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../base/test/common/timeTravelScheduler.js';
import { ConfigurationTarget, IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IMenu, IMenuService, MenuId, MenuItemAction } from '../../../platform/actions/common/actions.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { ADD_CHAT_TO_SESSION_COMMAND_ID, CLOSE_CHAT_COMMAND_ID, CLOSE_OTHER_CHATS_COMMAND_ID, UNARCHIVE_CHAT_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { LocalSelectionTransfer } from '../../../platform/dnd/browser/dnd.js';
import { TestInstantiationService } from '../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { DEFAULT_EDITOR_PART_OPTIONS } from '../../../workbench/browser/parts/editor/editor.js';
import { IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { TestLayoutService, TestMenuService, workbenchInstantiationService } from '../../../workbench/test/browser/workbenchTestServices.js';
import { IWorkbenchLayoutService } from '../../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IChatSessionHistoryStatus } from '../../../platform/chat/common/chatSessionHistory.js';
import { AbstractChatView, ChatViewKind, IChatViewOptions } from '../../../workbench/contrib/sessions/browser/parts/chatView.js';
import { SESSION_ACTIVITY_BAR_COLUMN_WIDTH } from '../../../workbench/browser/parts/sessions/sessionActivityBarHost.js';
import { ChatGroupsView } from '../../../workbench/contrib/sessions/browser/parts/chatGroupsView.js';
import { ChatGroupView } from '../../../workbench/contrib/sessions/browser/parts/chatGroupView.js';
import { GRID_GAP_SASH_CLASS } from '../../../workbench/browser/parts/partGrid/partGridGap.js';
import { SessionDropTarget } from '../../../workbench/contrib/sessions/browser/parts/sessionDropTarget.js';
import { DraggedSessionIdentifier, fillSessionChatDragData, SessionsDataTransfers } from '../../../workbench/contrib/sessions/browser/dnd.js';
import { ChatHostOpenerService, IChatHostOpenerService } from '../../../workbench/services/sessions/browser/chatHostOpener.js';
import { SessionActiveChatCanArchiveContext, SessionActiveChatHasSideChatsContext, SessionActiveChatIsClosableContext, SessionActiveChatIsDeletableContext, SessionActiveChatIsUntitledContext, SessionActiveChatResourceContext, SessionFocusedChatIsRenameTargetContext, SessionHeaderActiveChatIsPinnedContext, SessionHeaderShowsChatContext, SessionHeaderTargetsChatContext, SessionToolbarShowsSessionContext } from '../../../workbench/contrib/sessions/common/contextkeys.js';
import { ISessionActivityBarActivityService, SessionActivityBarActivityService } from '../../../workbench/contrib/sessions/common/sessionActivityBarActivityService.js';
import { SESSION_ACTIVITY_BAR_SETTING, SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { agentsPanelBorder } from '../../../workbench/contrib/sessions/common/theme.js';
import { type IAgentHostAutoConnect, type IAgentHostConnectProgress, type IAgentHostConnectionLabels, IAgentHostSessionsProvider } from '../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IChatViewFactory } from '../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { ISessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsPartService } from '../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionCapabilities, SessionRemoteConnectionFailureReason, SessionRemoteConnectionStatus, SessionStatus } from '../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ITestSessionWithChat, LegacyFakePaneState, testPaneContentOf } from '../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsProvider } from '../../../workbench/contrib/sessions/common/sessionsProvider.js';
import '../../browser/media/workbench.css';
// eslint-disable-next-line local/code-import-patterns -- Registers the Close Others command the test runs against the real chat groups.
import '../../contrib/sessions/browser/sessionsActions.js';
import { ISessionHost, ISessionHostService, SessionHostKind } from '../../../workbench/services/sessions/browser/sessionHost.js';
import { stubSessionsHostLayout } from './sessionsHostLayoutTestUtils.js';
import { ISessionPaneContent } from '../../../workbench/services/sessions/common/sessionPane.js';

class TestChatView extends AbstractChatView {
	private readonly _focusTarget = mainWindow.document.createElement('button');
	override readonly hasVisibleTranscriptContent = observableValue(this, false);
	override readonly isLoadingTranscript = observableValue(this, false);
	override readonly isInputBlocked = observableValue(this, false);
	override readonly historyStatus = observableValue<IChatSessionHistoryStatus | undefined>(this, undefined);
	layoutCount = 0;
	readonly layouts: { readonly width: number; readonly height: number }[] = [];
	primary = false;
	split = false;
	active = true;
	onInput: (() => void) | undefined;
	onLayout: (() => void) | undefined;
	readonly boundChats: { readonly chat: string; readonly sessionId: string | undefined }[] = [];
	readonly connectedOnBind: boolean[] = [];
	isDisposed = false;

	constructor(
		readonly kind: ChatViewKind,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ISessionHost readonly host: ISessionHost,
	) {
		super();
		this._register(contextKeyService.createScoped(this.element));
		this._register(toDisposable(() => this.isDisposed = true));
		this.element.dataset.kind = kind;
		this.element.appendChild(this._focusTarget);
	}

	toJSON(): object {
		return {};
	}

	protected doLayout(width: number, height: number): void {
		this.layoutCount++;
		this.layouts.push({ width, height });
		this.onLayout?.();
	}

	focusCount = 0;

	focus(): void {
		this.focusCount++;
		this._focusTarget.focus();
	}

	override setPrimary(primary: boolean, split = false): void {
		this.primary = primary;
		this.split = split;
	}

	override setActive(active: boolean): void {
		this.active = active;
	}

	override setChat(chat: IChat, _historyKey?: string, session?: ISession, onInput?: () => void): void {
		this.boundChats.push({ chat: chat.resource.toString(), sessionId: session?.sessionId });
		this.connectedOnBind.push(this.element.isConnected);
		this.onInput = onInput;
	}
}

class TestChatViewFactory extends mock<IChatViewFactory>() {
	readonly views: TestChatView[] = [];

	override createNewChatView(isNewChatInSession: boolean, _options: IChatViewOptions, instantiationService?: IInstantiationService): AbstractChatView {
		return this._createView(isNewChatInSession ? 'newChatInSession' : 'newSession', instantiationService);
	}

	override createChatView(instantiationService?: IInstantiationService): AbstractChatView {
		return this._createView('chat', instantiationService);
	}

	private _createView(kind: ChatViewKind, instantiationService?: IInstantiationService): TestChatView {
		assert.ok(instantiationService);
		const view = instantiationService.createInstance(TestChatView, kind);
		this.views.push(view);
		return view;
	}
}

class TestChat extends mock<IChat>() {
	override readonly resource: URI;
	override readonly origin: IChat['origin'];
	override readonly title: IObservable<string>;
	override readonly status: ISettableObservable<SessionStatus>;
	override readonly isArchived = observableValue(this, false);
	override readonly isRead: IObservable<boolean> = constObservable(true);
	override readonly interactivity: ISettableObservable<ChatInteractivity>;
	override readonly capabilities = observableValue(this, { canRename: true, canArchive: false, canDelete: true });

	constructor(id: string, status = SessionStatus.Completed, parentChat?: URI, originKind = ChatOriginKind.Tool) {
		super();
		this.resource = URI.parse(`test-chat://${id}`);
		this.origin = parentChat ? { kind: originKind, parentChat } : undefined;
		this.title = constObservable(id);
		this.status = observableValue(this, status);
		this.interactivity = observableValue(this, ChatInteractivity.Full);
	}
}

function createChat(id: string, status: SessionStatus = SessionStatus.Completed, parentChat?: URI, originKind?: ChatOriginKind): TestChat {
	return new TestChat(id, status, parentChat, originKind);
}

/** A session fake that carries the pane state the grid gave a session in a pane: its tab strip and the chat it shows. */
class TestActiveSession extends mock<ISession>() {
	override readonly sessionId: string = 'session';
	override readonly resource = URI.parse('test-session://session');
	override readonly providerId: string;
	override readonly remoteConnectionStatus: ISettableObservable<SessionRemoteConnectionStatus> | undefined;
	readonly allChats: ISettableObservable<readonly IChat[]>;
	readonly visibleChatTabs: ISettableObservable<readonly IChat[]>;
	readonly activeChat: ISettableObservable<IChat>;
	override readonly chats: IObservable<readonly IChat[]>;
	readonly openChats: IObservable<readonly IChat[]>;
	readonly closedChats: IObservable<readonly IChat[]>;
	readonly shouldShowChatTabs: IObservable<boolean>;
	override readonly mainChat: IObservable<IChat>;
	override readonly title = derived(reader => this.mainChat.read(reader).title.read(reader));
	override readonly capabilities: IObservable<ISessionCapabilities> = constObservable({ supportsMultipleChats: true });
	readonly isCreated: IObservable<boolean>;
	override readonly status = derived(reader => this.isCreated.read(reader) ? SessionStatus.Completed : SessionStatus.Untitled);
	override readonly isRead = constObservable(true);
	override readonly isNewSessionRequestInProgress = observableValue(this, false);
	override readonly isArchived = observableValue(this, false);
	override readonly loading: ISettableObservable<boolean>;

	constructor(chats: readonly IChat[], visibleChats: readonly IChat[] = chats, isCreated = true, providerId = 'test', remoteConnectionStatus?: SessionRemoteConnectionStatus, loading = false) {
		super();
		this.providerId = providerId;
		this.remoteConnectionStatus = remoteConnectionStatus && observableValue(this, remoteConnectionStatus);
		const mainChat = chats[0];
		if (!mainChat) {
			throw new Error('A test session requires a main chat');
		}
		this.allChats = observableValue(this, chats);
		this.visibleChatTabs = observableValue(this, visibleChats);
		this.activeChat = observableValue(this, visibleChats[0] ?? mainChat);
		this.chats = this.allChats;
		this.openChats = this.visibleChatTabs;
		this.closedChats = derived(reader => {
			const visible = new Set(this.visibleChatTabs.read(reader).map(chat => chat.resource.toString()));
			return this.allChats.read(reader).filter(chat => !visible.has(chat.resource.toString()));
		});
		this.shouldShowChatTabs = derived(reader => this.visibleChatTabs.read(reader).length > 1);
		this.mainChat = constObservable(mainChat);
		this.isCreated = constObservable(isCreated);
		this.loading = observableValue(this, loading);
	}
}

/** `session`, a session fake, as the content of the pane `view` shows: closed through the view's sessions service. */
function paneContent(view: ChatGroupsView, session: LegacyFakePaneState): ISessionPaneContent {
	return testPaneContentOf(session, () => (view['_sessionsService'] as ISessionsService).closeSession(session));
}

class TestSessionsService extends mock<ISessionsService>() {
	override attachChat(): void { }
	readonly activeSession = observableValue<ITestSessionWithChat | undefined>(this, undefined);
	openChatGate: Promise<void> | undefined;
	openChatError: Error | undefined;
	readonly closedSessions: string[] = [];
	readonly closedChats: string[] = [];
	onDidCloseSession: ((session: ISession) => void) | undefined;

	override async openChat(session: ISession, chatUri: URI): Promise<void> {
		await this.openChatGate;
		if (this.openChatError) {
			throw this.openChatError;
		}
		if (!(session instanceof TestActiveSession)) {
			return;
		}
		const chat = session.allChats.get().find(candidate => candidate.resource.toString() === chatUri.toString());
		if (!chat) {
			return;
		}
		if (!session.visibleChatTabs.get().includes(chat)) {
			session.visibleChatTabs.set([...session.visibleChatTabs.get(), chat], undefined);
		}
		session.activeChat.set(chat, undefined);
		this.activeSession.set(session, undefined);
	}

	override async closeChat(session: ISession, chat: IChat): Promise<void> {
		this.closedChats.push(chat.resource.toString());
		if (session instanceof TestActiveSession) {
			session.visibleChatTabs.set(session.visibleChatTabs.get().filter(candidate => candidate !== chat), undefined);
		}
	}

	override closeSession(session: ISession | undefined): void {
		if (session) {
			this.closedSessions.push(session.sessionId);
			this.onDidCloseSession?.(session);
		}
	}
}

class TestCommandService extends mock<ICommandService>() {
	readonly calls: { readonly id: string; readonly args: readonly unknown[] }[] = [];
	handler: ((id: string, args: readonly unknown[]) => Promise<void>) | undefined;

	override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
		this.calls.push({ id, args });
		await this.handler?.(id, args);
		return undefined;
	}
}

class TestSessionsProvidersService extends mock<ISessionsProvidersService>() {
	override readonly onDidChangeProviders = Event.None;
	provider: ISessionsProvider | undefined;

	override getProvider<T extends ISessionsProvider>(_providerId: string): T | undefined {
		return this.provider as T | undefined;
	}
}

class TestAgentHostProvider extends mock<IAgentHostSessionsProvider>() {
	override readonly id = 'agenthost-test';
	override readonly label = 'WSL: Ubuntu';
	override readonly remoteAddress = 'wsl:Ubuntu';
	private readonly _autoConnectEnabled = observableValue(this, false);
	override readonly autoConnect: IAgentHostAutoConnect = {
		label: 'Automatically Start WSL: Ubuntu',
		enabled: this._autoConnectEnabled,
		setEnabled: enabled => this._autoConnectEnabled.set(enabled, undefined),
	};
	private readonly _onDidReportConnectProgress = new Emitter<IAgentHostConnectProgress>();
	override readonly onDidReportConnectProgress = this._onDidReportConnectProgress.event;
	connectCalls = 0;
	reconnectNowCalls = 0;
	connectGate: Promise<void> | undefined;
	override connectionLabels: IAgentHostConnectionLabels | undefined;
	override showConnectionLog: (() => Promise<void>) | undefined;

	override async connect(): Promise<void> {
		this.connectCalls++;
		await this.connectGate;
	}

	override reconnectNow(): void {
		this.reconnectNowCalls++;
	}

	reportConnectProgress(connectionKey: string, message: string): void {
		this._onDidReportConnectProgress.fire({ connectionKey, message });
	}

	get hasProgressListener(): boolean {
		return this._onDidReportConnectProgress.hasListeners();
	}
}

interface IChatGroupsHarness {
	readonly instantiationService: TestInstantiationService;
	readonly sessionsService: TestSessionsService;
	readonly sessionsProvidersService: TestSessionsProvidersService;
	readonly commandService: TestCommandService;
	readonly chatViewFactory: TestChatViewFactory;
	readonly configurationService: TestConfigurationService;
	readonly chatHostOpenerService: ChatHostOpenerService;
	readonly view: ChatGroupsView;
	/** Whether the document of the view's window has focus, as opposed to another window's, such as a new chat window whose activation is not reported yet, or none, while the app is in the background. */
	readonly focus: { viewWindow: boolean };
}

function createHarness(disposables: Pick<DisposableStore, 'add'>, tabsReplaceHeader = true, desktop = false): IChatGroupsHarness {
	const store = disposables.add(new DisposableStore());
	const instantiationService = workbenchInstantiationService(undefined, store);
	if (desktop) {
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
	}
	const sessionsService = new TestSessionsService();
	const commandService = new TestCommandService();
	const chatViewFactory = new TestChatViewFactory();
	const configurationService = new TestConfigurationService({ [SESSIONS_CHAT_TABS_SETTING]: SessionsChatTabsMode.Multiple });
	instantiationService.stub(IConfigurationService, configurationService);
	instantiationService.stub(IContextKeyService, store.add(new ContextKeyService(configurationService)));
	instantiationService.stub(IThemeService, new TestThemeService(new TestColorTheme({ [agentsPanelBorder]: '#ff0000' }, ColorScheme.DARK)));
	const sessionsProvidersService = new TestSessionsProvidersService();
	instantiationService.stub(IChatViewFactory, chatViewFactory);
	instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
		override readonly onDidChangeEditorPartOptions = Event.None;
		override readonly partOptions = DEFAULT_EDITOR_PART_OPTIONS;
	}());
	instantiationService.stub(ISessionsService, sessionsService);
	instantiationService.stub(ICommandService, commandService);
	// The window host shows the active session, as the main window's does.
	const windowHost = upcastPartial<ISessionHost>({ id: 'main-window', kind: SessionHostKind.MainWindow, parent: undefined, session: sessionsService.activeSession, chat: derived(reader => sessionsService.activeSession.read(reader)?.activeChat.read(reader)), commandContext: { sessionHostId: 'main-window' } });
	instantiationService.stub(ISessionHost, windowHost);
	const focus = { viewWindow: true };
	instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
		override readonly onDidChangeSessions = Event.None;
	}());
	instantiationService.stub(ISessionsListModelService, new class extends mock<ISessionsListModelService>() {
		override getStatusIcon(): ThemeIcon { return ThemeIcon.fromId('circle'); }
	}());
	instantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() { });
	instantiationService.stub(ISessionsProvidersService, sessionsProvidersService);
	const chatHostOpenerService = new ChatHostOpenerService();
	instantiationService.stub(IChatHostOpenerService, chatHostOpenerService);

	stubSessionsHostLayout(instantiationService);
	const view = store.add(instantiationService.createInstance(ChatGroupsView, undefined, targetWindow => targetWindow === mainWindow && focus.viewWindow));
	view.setSingleGroupTabsReplaceHeader(tabsReplaceHeader);
	mainWindow.document.body.appendChild(view.element);
	store.add(toDisposable(() => view.element.remove()));
	return { instantiationService, sessionsService, sessionsProvidersService, commandService, chatViewFactory, configurationService, chatHostOpenerService, view, focus };
}

function readBanner(view: ChatGroupsView): { readonly visible: boolean; readonly message: string | undefined; readonly action: string | undefined } {
	const banner = view.element.querySelector<HTMLElement>('.chat-readonly-banner');
	return {
		visible: !banner?.classList.contains('hidden'),
		message: banner?.querySelector('.chat-readonly-banner-text')?.textContent ?? undefined,
		action: banner?.querySelector('.chat-readonly-banner-action:not([hidden]) .monaco-link')?.textContent ?? undefined,
	};
}

function readRemoteHostUnavailableState(view: ChatGroupsView): { readonly visible: boolean; readonly title: string | undefined; readonly description: string | undefined; readonly progress: string | undefined; readonly action: string | undefined; readonly actionHidden: boolean; readonly autoConnect: string | undefined; readonly autoConnectChecked: boolean; readonly autoConnectHidden: boolean } {
	const state = view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state');
	// The action container is always present and hidden when there is no action,
	// so report the label only while it is actually offered.
	const action = state?.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action');
	const autoConnect = state?.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-auto-connect');
	return {
		visible: !state?.classList.contains('hidden'),
		title: state?.querySelector('.remote-host-unavailable-empty-state-title')?.textContent ?? undefined,
		description: state?.querySelector('.remote-host-unavailable-empty-state-description:not(.hidden)')?.textContent ?? undefined,
		progress: state?.querySelector('.remote-host-unavailable-empty-state-progress:not(.hidden)')?.textContent ?? undefined,
		action: action && !action.classList.contains('hidden') ? action.textContent ?? undefined : undefined,
		actionHidden: action?.classList.contains('hidden') ?? true,
		autoConnect: autoConnect && !autoConnect.classList.contains('hidden') ? autoConnect.querySelector('.remote-host-unavailable-empty-state-auto-connect-label')?.textContent ?? undefined : undefined,
		autoConnectChecked: autoConnect?.querySelector('.monaco-checkbox')?.getAttribute('aria-checked') === 'true',
		autoConnectHidden: autoConnect?.classList.contains('hidden') ?? true,
	};
}

suite('Sessions - ChatGroupsView', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const options = {};

	test('only activates the focused chat in the active session, including newly mounted views', async () => {
		const { view, chatViewFactory } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		view.setSession(paneContent(view, new TestActiveSession([main, peer])), options);
		view.layout(800, 600, 0, 0);
		const liveChats = () => chatViewFactory.views.filter(chat => chat.element.isConnected);
		const states = [liveChats().map(chat => chat.active)];
		await view.openChatInNewGroup(peer.resource, main.resource);
		states.push(liveChats().map(chat => chat.active));
		view.setSessionActive(false);
		states.push(liveChats().map(chat => chat.active));
		view.focusAdjacentGroup('previous');
		states.push(liveChats().map(chat => chat.active));
		view.setSessionActive(true);
		states.push(liveChats().map(chat => chat.active));
		view.focusAdjacentGroup('next');
		states.push(liveChats().map(chat => chat.active));

		assert.deepStrictEqual(states, [[true], [false, true], [false, false], [false, false], [true, false], [false, true]]);
	});

	test('a chat opened beside a reference chat is focused once open only while the document of the view\'s window still has focus, not once another window, such as a new one not reported active yet, or another application has it', async () => {
		const focusedChatViews = async (viewWindowFocused: boolean) => {
			const { view, sessionsService, focus } = createHarness(disposables);
			const main = createChat('main');
			const peer = createChat('peer');
			const session = new TestActiveSession([main, peer]);
			sessionsService.activeSession.set(session, undefined);
			view.setSession(paneContent(view, session), options);
			view.layout(800, 600, 0, 0);
			const opening = new DeferredPromise<void>();
			sessionsService.openChatGate = opening.p;
			const opened = view.openChatInNewGroup(peer.resource, main.resource);
			focus.viewWindow = viewWindowFocused;
			opening.complete();
			await opened;
			return view['_groups'].map(group => (group.view.chatView.get() as TestChatView | undefined)?.focusCount ?? 0).reduce((sum, count) => sum + count, 0);
		};

		assert.deepStrictEqual({ stays: await focusedChatViews(true), leaves: await focusedChatViews(false) }, { stays: 1, leaves: 0 });
	});

	test('a replaced session of a chat window keeps the groups it shows, with their active chats and the active group', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const subagent = createChat('subagent', SessionStatus.Completed, main.resource, ChatOriginKind.Tool);
		const windowSession = (active: IChat) => {
			const session = Object.assign(new TestActiveSession([main, subagent]), { detachedChat: main.resource });
			session.activeChat.set(active, undefined);
			return session;
		};
		view.setSession(paneContent(view, windowSession(main)), options);
		view.layout(800, 600, 0, 0);
		await view.openChatInNewGroup(subagent.resource, main.resource);
		const read = () => ({
			groups: view['_groups'].map(group => ({ chats: group.resourceIds.get().map(id => URI.parse(id).authority), active: URI.parse(group.activeResourceId.get()).authority })),
			activeGroup: view['_groups'].indexOf(view['_activeGroup']!),
			groupCount: view.groupCount.get(),
		});
		const before = read();

		view.setSession(paneContent(view, windowSession(subagent)), options);
		view.layout(800, 600, 0, 0);

		const split = { groups: [{ chats: ['main'], active: 'main' }, { chats: ['subagent'], active: 'subagent' }], activeGroup: 1, groupCount: 2 };
		assert.deepStrictEqual({ before, after: read() }, { before: split, after: split });
	});

	test('releases the main chat resource observable when clearing the session', () => {
		const { view } = createHarness(disposables);
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')])), options);
		const before = view['_mainChatResource'] !== undefined;
		view.setSession(undefined, options);
		assert.deepStrictEqual([before, view['_mainChatResource']], [true, undefined]);
	});

	test('clearing a chat group releases its activity action observation', async () => {
		const { instantiationService, configurationService } = createHarness(disposables, true, true);
		await configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_SETTING, true);
		const group = disposables.add(instantiationService.createInstance(ChatGroupView, undefined));
		let observations = 0;
		const actions = derived<readonly IAction[]>(reader => {
			observations++;
			reader.store.add(toDisposable(() => observations--));
			return [toAction({ id: 'test.chatAction', label: 'Chat Action', run: () => { } })];
		});
		group['_sessionActivityBar']!.setChatActions(actions);
		const before = observations;
		group.setContext(undefined);
		assert.deepStrictEqual({ before, after: observations }, { before: 1, after: 0 });
	});

	test('releases the main chat resource observable on disposal', () => {
		const { view } = createHarness(disposables);
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')])), options);
		view.dispose();
		assert.strictEqual(view['_mainChatResource'], undefined);
	});

	test('aligns transcript context with full-width split chats', () => {
		const workbench = mainWindow.document.createElement('div');
		workbench.classList.add('agent-sessions-workbench');
		workbench.style.setProperty('--session-view-content-horizontal-padding', '24px');
		const sessionsPart = mainWindow.document.createElement('div');
		sessionsPart.classList.add('part', 'sessionspart');
		const groups = mainWindow.document.createElement('div');
		groups.classList.add('chat-groups-view');
		const session = mainWindow.document.createElement('div');
		session.classList.add('interactive-session');
		const list = mainWindow.document.createElement('div');
		list.classList.add('interactive-list');
		const transcriptContext = mainWindow.document.createElement('div');
		transcriptContext.classList.add('chat-transcript-context');
		list.appendChild(transcriptContext);
		session.appendChild(list);
		groups.appendChild(session);
		sessionsPart.appendChild(groups);
		workbench.appendChild(sessionsPart);
		mainWindow.document.body.appendChild(workbench);
		disposables.add(toDisposable(() => workbench.remove()));

		assert.deepStrictEqual({
			transcriptContextMaxWidth: mainWindow.getComputedStyle(transcriptContext).maxWidth,
		}, {
			transcriptContextMaxWidth: 'none',
		});
	});

	test('renders vertically split chats as independent panels', async () => {
		const { view } = createHarness(disposables);
		const workbench = $('.monaco-workbench.agent-sessions-workbench.mac.macos-tahoe.modern-ui-tabs.modern-ui-connected-editor-tabs.nopanel.noeditorpane.nosidebar');
		workbench.style.cssText = '--vscode-agents-layout-floatingPanelGap: 4px; --agents-floating-panel-gap: 4px; --agents-part-corner-radius: 8px; --vscode-strokeThickness: 1px; --window-corner-radius: 16px; --modern-ui-connected-tab-border: #445566; --session-view-background: #112233; --vscode-inactiveSessionView-background: #112233;';
		const card = $('.part.sessionspart.sessions-chat-surface.agents-part-card.agents-card-surface');
		const sessionView = $('.session-view.independent-chat-groups');
		sessionView.appendChild(view.element);
		card.appendChild(sessionView);
		workbench.appendChild(card);
		mainWindow.document.body.appendChild(workbench);
		disposables.add(toDisposable(() => workbench.remove()));
		const main = createChat('main');
		const secondary = createChat('secondary');
		view.setSession(paneContent(view, new TestActiveSession([main, secondary])), options);
		view.layout(800, 600, 0, 0, 4);

		view.splitActiveChat('bottom');
		await timeout(0);

		const groups = Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'));
		const cornerRadii = () => groups.map(group => {
			const surface = group.querySelector<HTMLElement>('.chat-group-view-surface');
			assert(surface !== null);
			const frame = mainWindow.getComputedStyle(surface, '::after');
			return {
				bottomLeft: frame.borderBottomLeftRadius,
				bottomRight: frame.borderBottomRightRadius,
			};
		});
		const internalCorners = cornerRadii();
		sessionView.classList.add('session-grid-bottom-left');
		const bottomLeftWindowCorners = cornerRadii();
		sessionView.classList.remove('session-grid-bottom-left');
		sessionView.classList.add('session-grid-bottom-right');
		const bottomRightWindowCorners = cornerRadii();
		sessionView.classList.remove('session-grid-bottom-right');

		assert.deepStrictEqual({
			hasGaps: view.element.classList.contains('chat-groups-view-has-gaps'),
			gapSashes: view.element.querySelectorAll(`.${GRID_GAP_SASH_CLASS}`).length,
			boundaryOverlays: view.element.querySelectorAll('.chat-groups-view-boundary-segment').length,
			splitViews: view.element.querySelectorAll('.monaco-split-view2').length,
			cornerOwners: groups.map(group => ({
				bottomLeft: group.classList.contains('chat-grid-bottom-left'),
				bottomRight: group.classList.contains('chat-grid-bottom-right'),
			})),
			internalCorners,
			bottomLeftWindowCorners,
			bottomRightWindowCorners,
			insets: Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'), group => ({
				top: group.style.borderTopWidth,
				right: group.style.borderRightWidth,
				bottom: group.style.borderBottomWidth,
				left: group.style.borderLeftWidth,
			})),
			surfaces: Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view-surface'), surface => {
				const style = mainWindow.getComputedStyle(surface);
				const frame = mainWindow.getComputedStyle(surface, '::after');
				return {
					backgroundColor: style.backgroundColor,
					overflow: style.overflow,
					frame: {
						content: frame.content,
						borderColor: frame.borderTopColor,
						borderWidth: frame.borderTopWidth,
						borderRadius: frame.borderRadius,
					},
				};
			}),
			contentFrameBorderWidths: Array.from(view.element.querySelectorAll<HTMLElement>('.modern-ui-editor-tab-content'), content => mainWindow.getComputedStyle(content, '::after').borderTopWidth),
		}, {
			hasGaps: true,
			gapSashes: 1,
			boundaryOverlays: 0,
			splitViews: 1,
			cornerOwners: [
				{ bottomLeft: false, bottomRight: false },
				{ bottomLeft: true, bottomRight: true },
			],
			internalCorners: [
				{ bottomLeft: '7px', bottomRight: '7px' },
				{ bottomLeft: '7px', bottomRight: '7px' },
			],
			bottomLeftWindowCorners: [
				{ bottomLeft: '7px', bottomRight: '7px' },
				{ bottomLeft: '11px', bottomRight: '7px' },
			],
			bottomRightWindowCorners: [
				{ bottomLeft: '7px', bottomRight: '7px' },
				{ bottomLeft: '7px', bottomRight: '11px' },
			],
			insets: [
				{ top: '0px', right: '0px', bottom: '2px', left: '0px' },
				{ top: '2px', right: '0px', bottom: '0px', left: '0px' },
			],
			surfaces: [
				{
					backgroundColor: 'rgb(17, 34, 51)',
					overflow: 'hidden',
					frame: {
						content: '""',
						borderColor: 'rgb(68, 85, 102)',
						borderWidth: '1px',
						borderRadius: '7px',
					},
				},
				{
					backgroundColor: 'rgb(17, 34, 51)',
					overflow: 'hidden',
					frame: {
						content: '""',
						borderColor: 'rgb(68, 85, 102)',
						borderWidth: '1px',
						borderRadius: '7px',
					},
				},
			],
			contentFrameBorderWidths: ['0px', '0px'],
		});
	});

	test('uses independent gaps between every split chat in the session', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const firstChild = createChat('firstChild', SessionStatus.Completed, main.resource);
		const secondChild = createChat('secondChild', SessionStatus.Completed, main.resource);
		const unrelated = createChat('unrelated');
		const session = new TestActiveSession([main, firstChild, secondChild, unrelated]);
		view.setSession(paneContent(view, session), options);
		view.layout(1200, 600, 0, 0, 4);

		view.splitChatToSide(firstChild.resource);
		await timeout(0);
		await view.openChatInNewGroup(secondChild.resource, firstChild.resource);
		await view.openChatInNewGroup(unrelated.resource, secondChild.resource);

		assert.deepStrictEqual({
			hasGaps: view.element.classList.contains('chat-groups-view-has-gaps'),
			gapSashes: view.element.querySelectorAll(`.${GRID_GAP_SASH_CLASS}`).length,
			boundaryOverlays: view.element.querySelectorAll('.chat-groups-view-boundary-segment').length,
			sashes: view.element.querySelectorAll('.monaco-sash').length,
		}, {
			hasGaps: true,
			gapSashes: 3,
			boundaryOverlays: 0,
			sashes: 3,
		});
	});

	test('a layout while a group is added or removed waits for the grid and lays out once', async () => {
		const { view, chatViewFactory } = createHarness(disposables);
		const main = createChat('main');
		const right = createChat('right', SessionStatus.Completed, main.resource);
		const below = createChat('below', SessionStatus.Completed, main.resource);
		view.setSession(paneContent(view, new TestActiveSession([main, right, below])), options);
		view.layout(1200, 600, 0, 0, 4);
		await view.openChatInNewGroup(right.resource, main.resource);

		// What lays out the window as a chat lays out, such as a terminal that opens as the grid changes
		const errors: string[] = [];
		let relayouts = 0;
		let relayingOut = false;
		const relayoutAsChatsLayOut = (on: boolean) => {
			for (const chat of chatViewFactory.views) {
				chat.onLayout = on ? () => {
					if (relayingOut) {
						return;
					}
					relayingOut = true;
					relayouts++;
					try {
						view.layout(1200, 600, 0, 0, 4);
					} catch (error) {
						errors.push(String(error));
					} finally {
						relayingOut = false;
					}
				} : undefined;
			}
		};
		const corners = () => ({
			bottomLeft: view.element.querySelectorAll('.chat-grid-bottom-left').length,
			bottomRight: view.element.querySelectorAll('.chat-grid-bottom-right').length,
		});

		relayoutAsChatsLayOut(true);
		// Below a chat beside another: the grid nests the two in a branch of their own
		await view['_openChatInNewGroup'](below.resource, right.resource, 'bottom');
		relayoutAsChatsLayOut(true); // also as the new chat lays out
		const added = { groups: view.groupCount.get(), corners: corners() };
		view['_removeGroups'](group => group.resourceIds.get().includes(below.resource.toString()));
		relayoutAsChatsLayOut(false);

		assert.deepStrictEqual({ errors, relayedOut: relayouts > 0, added, removed: { groups: view.groupCount.get(), corners: corners() } }, {
			errors: [],
			relayedOut: true,
			added: { groups: 3, corners: { bottomLeft: 1, bottomRight: 1 } },
			removed: { groups: 2, corners: { bottomLeft: 1, bottomRight: 1 } },
		});
	});

	test('uses independent gaps in a nested chat grid', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource);
		const unrelated = createChat('unrelated');
		const session = new TestActiveSession([main, child, unrelated]);
		view.setSession(paneContent(view, session), options);
		view.layout(1000, 600, 0, 0, 4);

		view.splitActiveChat('right');
		await timeout(0);
		await sessionsService.openChat(session, unrelated.resource);
		view.splitActiveChat('bottom');
		await timeout(0);

		assert.deepStrictEqual({
			hasGaps: view.element.classList.contains('chat-groups-view-has-gaps'),
			gapSashes: view.element.querySelectorAll(`.${GRID_GAP_SASH_CLASS}`).length,
			boundaryOverlays: view.element.querySelectorAll('.chat-groups-view-boundary-segment').length,
			splitViews: view.element.querySelectorAll('.monaco-split-view2').length,
		}, {
			hasGaps: true,
			gapSashes: 2,
			boundaryOverlays: 0,
			splitViews: 2,
		});
	});

	test('shows the session activity bar only in the active chat group of the active session, reserving room in every group', async () => {
		const { view, configurationService } = createHarness(disposables, true, true);
		configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_SETTING, true);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, child]);
		// Each group's position on screen, whether its Session Activity Bar is active, and the width left for its chat:
		// every group keeps the strip's column at its right edge, active or not, so focusing another does not shift it.
		const activityBars = () => {
			const origin = view.element.getBoundingClientRect();
			return [...view.element.querySelectorAll<HTMLElement>('.chat-group-view')]
				.map(group => ({
					left: Math.round(group.getBoundingClientRect().left - origin.left),
					active: !!group.querySelector(':scope > .session-activity-bar:not(.inactive)'),
					chatWidth: group.querySelector<HTMLElement>('.chat-view')?.style.width,
					headerWidth: group.querySelector<HTMLElement>('.chat-group-view-bar')?.style.width,
				}))
				.sort((first, second) => first.left - second.left);
		};
		view.setSession(paneContent(view, session), options);
		view.layout(1000, 600, 0, 0);

		const single = activityBars();
		view.splitActiveChat('right');
		await timeout(0);
		const split = activityBars();
		view.focusAdjacentGroup('previous');
		const previousFocused = activityBars();
		view.setSessionActive(false);
		const sessionInactive = activityBars();

		assert.deepStrictEqual({ single, split, previousFocused, sessionInactive }, {
			single: [{ left: 0, active: true, chatWidth: '966px', headerWidth: '1000px' }],
			split: [{ left: 0, active: false, chatWidth: '466px', headerWidth: '500px' }, { left: 500, active: true, chatWidth: '466px', headerWidth: '500px' }],
			previousFocused: [{ left: 0, active: true, chatWidth: '466px', headerWidth: '500px' }, { left: 500, active: false, chatWidth: '466px', headerWidth: '500px' }],
			sessionInactive: [{ left: 0, active: false, chatWidth: '466px', headerWidth: '500px' }, { left: 500, active: false, chatWidth: '466px', headerWidth: '500px' }],
		});
	});

	test('shows the session activity bar and reserves room for it in the new-chat view', () => {
		const { view, configurationService } = createHarness(disposables, true, true);
		configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_SETTING, true);
		const main = createChat('main', SessionStatus.Untitled);
		const session = new TestActiveSession([main]);
		const state = () => {
			const group = view.element.querySelector<HTMLElement>('.chat-group-view')!;
			return {
				kind: group.querySelector<HTMLElement>('.chat-view')?.dataset.kind,
				activityBarShown: !!group.querySelector(':scope > .session-activity-bar:not(.inactive)'),
				chatWidth: group.querySelector<HTMLElement>('.chat-view')?.style.width,
			};
		};
		view.setSession(paneContent(view, session), options);
		view.layout(1000, 600, 0, 0);

		const newChat = state();
		main.status.set(SessionStatus.Completed, undefined);
		const existingChat = state();

		assert.deepStrictEqual({ newChat, existingChat }, {
			newChat: { kind: 'newChatInSession', activityBarShown: true, chatWidth: '966px' },
			existingChat: { kind: 'chat', activityBarShown: true, chatWidth: '966px' },
		});
	});

	test('docks the Session Activity Bar in a column of its own at the right edge, 2px from the chat and the edge, the chat and its scrollbar to its left, at either density', () => {
		const results: Record<string, unknown> = {};
		for (const density of ['default', 'compact'] as const) {
			const store = disposables.add(new DisposableStore());
			const { view, configurationService } = createHarness(store, true, true);
			configurationService.setUserConfiguration(SESSION_ACTIVITY_BAR_SETTING, true);
			const workbench = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
			store.add(toDisposable(() => workbench.remove()));
			workbench.classList.toggle('modern-ui-compact', density === 'compact');
			for (const [token, value] of [['spacing-size20', '2px'], ['spacing-size60', '6px'], ['spacing-size120', '12px'], ['spacing-size240', '24px'], ['strokeThickness', '1px']]) {
				workbench.style.setProperty(`--vscode-${token}`, value);
			}
			workbench.appendChild(view.element);
			view.setSession(paneContent(view, new TestActiveSession([createChat('main')])), options);
			view.layout(1000, 600, 0, 0);

			const group = view.element.querySelector<HTMLElement>('.chat-group-view')!.getBoundingClientRect();
			const strip = view.element.querySelector<HTMLElement>('.chat-group-view > .session-activity-bar:not(.inactive)')!.getBoundingClientRect();
			// The chat view's scroll viewport, and so its scrollbar, spans the view's full width.
			const chat = view.element.querySelector<HTMLElement>('.chat-view')!.getBoundingClientRect();
			results[density] = { strip: strip.width, column: group.right - chat.right, gaps: { chat: strip.left - chat.right, edge: group.right - strip.right } };
			store.dispose();
		}

		const geometry = { strip: 30, column: SESSION_ACTIVITY_BAR_COLUMN_WIDTH, gaps: { chat: 2, edge: 2 } };
		assert.deepStrictEqual(results, {
			default: geometry,
			compact: geometry,
		});
	});

	test('keeps independent panels when the active chat changes', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource);
		const unrelated = createChat('unrelated');
		const session = new TestActiveSession([main, child, unrelated]);
		view.setSession(paneContent(view, session), options);
		view.layout(800, 600, 0, 0, 4);

		view.splitChatToSide(child.resource);
		await timeout(0);

		const snapshot = () => ({
			hasGaps: view.element.classList.contains('chat-groups-view-has-gaps'),
			gapSashes: view.element.querySelectorAll(`.${GRID_GAP_SASH_CLASS}`).length,
			sashes: view.element.querySelectorAll('.monaco-sash').length,
		});
		const related = snapshot();
		await sessionsService.openChat(session, unrelated.resource);
		const unrelatedActive = snapshot();
		await sessionsService.openChat(session, main.resource);

		assert.deepStrictEqual({ related, unrelatedActive, restored: snapshot() }, {
			related: {
				hasGaps: true,
				gapSashes: 1,
				sashes: 1,
			},
			unrelatedActive: {
				hasGaps: true,
				gapSashes: 1,
				sashes: 1,
			},
			restored: {
				hasGaps: true,
				gapSashes: 1,
				sashes: 1,
			},
		});
	});

	test('each group of a split session gives its chat view its own chat', async () => {
		const { sessionsService, view, chatViewFactory } = createHarness(disposables);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, child]);
		sessionsService.activeSession.set(session, undefined);
		view.setSession(paneContent(view, session), options);
		view.layout(800, 600, 0, 0);
		view.splitChatToSide(child.resource);
		await timeout(0);

		assert.deepStrictEqual(
			chatViewFactory.views.filter(v => !v.isDisposed).map(v => v.host.chat.get()?.resource.toString()),
			[main.resource.toString(), child.resource.toString()]);
	});

	test('expands a collapsed group when its chat becomes active without taking focus', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		sessionsService.activeSession.set(session, undefined);
		view.setSession(paneContent(view, session), options);
		view.layout(800, 600, 0, 0, 4);
		view.splitChatToSide(secondary.resource);
		await timeout(0);

		const grid = view['_grid']!;
		const [mainGroup, secondaryGroup] = view['_groups'].map(group => group.view);
		const collapseTolerance = 8;
		const isMainCollapsed = () => grid.getViewSize(mainGroup).width <= mainGroup.minimumWidth + collapseTolerance;
		grid.resizeView(secondaryGroup, { width: 800, height: 600 });
		const collapsed = isMainCollapsed();
		await sessionsService.openChat(session, main.resource);

		assert.deepStrictEqual({ collapsed, mainCollapsed: isMainCollapsed() }, { collapsed: true, mainCollapsed: false });
	});

	test('uses split-chat gaps in both presentations and removes them at zero-gap density', async () => {
		const { configurationService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		view.setSession(paneContent(view, new TestActiveSession([main, secondary])), options);
		view.layout(800, 600, 0, 0, 4);
		view.splitChatToSide(secondary.resource);
		await timeout(0);

		const snapshot = () => ({
			hasGaps: view.element.classList.contains('chat-groups-view-has-gaps'),
			gapSashes: view.element.querySelectorAll(`.${GRID_GAP_SASH_CLASS}`).length,
			separatorBorders: view.element.querySelectorAll('.monaco-split-view2.separator-border').length,
			sashes: view.element.querySelectorAll('.monaco-sash').length,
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

		const multiple = snapshot();
		await setChatTabsMode(SessionsChatTabsMode.Single);
		const single = snapshot();
		view.layout(800, 600, 0, 0, 0);
		const zeroGapDensity = snapshot();
		view.layout(800, 600, 0, 0, 4);
		await setChatTabsMode(SessionsChatTabsMode.Multiple);

		assert.deepStrictEqual({ multiple, single, zeroGapDensity, restored: snapshot() }, {
			multiple: {
				hasGaps: true,
				gapSashes: 1,
				separatorBorders: 0,
				sashes: 1,
			},
			single: {
				hasGaps: true,
				gapSashes: 1,
				separatorBorders: 0,
				sashes: 1,
			},
			zeroGapDensity: {
				hasGaps: false,
				gapSashes: 0,
				separatorBorders: 1,
				sashes: 1,
			},
			restored: {
				hasGaps: true,
				gapSashes: 1,
				separatorBorders: 0,
				sashes: 1,
			},
		});
	});

	test('allocates horizontal gap insets outside each chat minimum width', async () => {
		const { chatViewFactory, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		view.setSession(paneContent(view, new TestActiveSession([main, secondary])), options);
		view.layout(404, 600, 0, 0, 4);

		view.splitChatToSide(secondary.resource);
		await timeout(0);

		assert.deepStrictEqual({
			groupWidths: Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'), group => group.style.width),
			contentWidths: chatViewFactory.views.filter(createdView => createdView.kind === 'chat').map(createdView => createdView.layouts.at(-1)?.width),
		}, {
			groupWidths: ['202px', '202px'],
			contentWidths: [200, 200],
		});
	});

	test('opens a session with an active child chat after initial layout', () => {
		const { view, chatViewFactory } = createHarness(disposables);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, child]);
		session.activeChat.set(child, undefined);
		view.layout(800, 600, 0, 0);

		view.setSession(paneContent(view, session), options);
		view.focus();

		const renderedView = view.element.querySelector<HTMLElement>('.chat-view');
		const renderedChatView = chatViewFactory.views.find(createdView => createdView.kind === 'chat');
		const transientComposerView = chatViewFactory.views.find(createdView => createdView.kind === 'newChatInSession');
		assert.deepStrictEqual({
			renderedKind: renderedView?.dataset.kind,
			renderedWidth: renderedView?.style.width,
			renderedLayoutCount: renderedChatView?.layoutCount,
			transientLayoutCount: transientComposerView?.layoutCount ?? 0,
			focusedKind: view.element.ownerDocument.activeElement?.closest<HTMLElement>('.chat-view')?.dataset.kind,
			activeTab: view.element.querySelector<HTMLElement>('.chat-composite-bar-tab.active')?.dataset.chatResource,
			tabs: Array.from(view.element.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource),
		}, {
			renderedKind: 'chat',
			renderedWidth: '800px',
			renderedLayoutCount: 1,
			transientLayoutCount: 0,
			focusedKind: 'chat',
			activeTab: child.resource.toString(),
			tabs: [main.resource.toString(), child.resource.toString()],
		});
	});

	test('updates chat tab presentation from configuration without changing visible tabs', async () => {
		const { view, configurationService } = createHarness(disposables);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, child]);
		session.activeChat.set(child, undefined);
		view.setSession(paneContent(view, session), options);

		const tabBar = view.element.querySelector<HTMLElement>('.session-chat-tabs-bar')!;
		const initialTabs = session.visibleChatTabs.get();
		const getState = () => ({
			tabBarDisplay: tabBar.style.display,
			activeTab: view.element.querySelector<HTMLElement>('.chat-composite-bar-tab.active')?.dataset.chatResource,
			renderedKind: view.element.querySelector<HTMLElement>('.chat-view')?.dataset.kind,
			visibleTabs: session.visibleChatTabs.get().map(chat => chat.resource.toString()),
			visibleTabsIdentityPreserved: session.visibleChatTabs.get() === initialTabs,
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

		const tabPresentation = getState();
		await setChatTabsMode(SessionsChatTabsMode.Single);
		const sessionViewPresentation = getState();
		await setChatTabsMode(SessionsChatTabsMode.Multiple);

		assert.deepStrictEqual({
			tabPresentation,
			sessionViewPresentation,
			restoredTabPresentation: getState(),
		}, {
			tabPresentation: {
				tabBarDisplay: '',
				activeTab: child.resource.toString(),
				renderedKind: 'chat',
				visibleTabs: [main.resource.toString(), child.resource.toString()],
				visibleTabsIdentityPreserved: true,
			},
			sessionViewPresentation: {
				tabBarDisplay: 'none',
				activeTab: child.resource.toString(),
				renderedKind: 'chat',
				visibleTabs: [main.resource.toString(), child.resource.toString()],
				visibleTabsIdentityPreserved: true,
			},
			restoredTabPresentation: {
				tabBarDisplay: '',
				activeTab: child.resource.toString(),
				renderedKind: 'chat',
				visibleTabs: [main.resource.toString(), child.resource.toString()],
				visibleTabsIdentityPreserved: true,
			},
		});
	});

	test('shows each side-by-side chat as a session view in single mode', async () => {
		const { instantiationService, view, configurationService } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		secondary.capabilities.set({ canRename: true, canArchive: true, canDelete: true }, undefined);
		const sideChat = createChat('side', SessionStatus.Completed, main.resource, ChatOriginKind.SideChat);
		const session = new TestActiveSession([main, secondary, sideChat], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);

		const readGroups = () => Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view')).map(group => ({
			headerDisplay: group.querySelector<HTMLElement>('.session-header-bar')?.style.display,
			headerTitle: group.querySelector<HTMLElement>('.chat-composite-bar-session-title-text .label-name')?.textContent,
			tabBarDisplay: group.querySelector<HTMLElement>('.session-chat-tabs-bar')?.style.display,
		}));
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});
		const groups = Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'));
		const contextKeyService = instantiationService.get(IContextKeyService);
		const closeActionContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionActiveChatIsClosableContext.key));
		const deleteActionContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionActiveChatIsDeletableContext.key));
		const archiveActionContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionActiveChatCanArchiveContext.key));
		secondary.isArchived.set(true, undefined);
		const archivedActionContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionActiveChatCanArchiveContext.key));
		const untitledChatContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionActiveChatIsUntitledContext.key));
		const headerShowsChatContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionHeaderShowsChatContext.key));
		const headerTargetsChatContexts = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionHeaderTargetsChatContext.key));
		const activeChatResources = groups.map(group =>
			contextKeyService.getContext(group).getValue<string>(SessionActiveChatResourceContext.key));
		const activeChatHasSideChats = groups.map(group =>
			contextKeyService.getContext(group).getValue<boolean>(SessionActiveChatHasSideChatsContext.key));

		assert.deepStrictEqual({
			groups: readGroups(),
			closeActionContexts,
			deleteActionContexts,
			archiveActionContexts,
			archivedActionContexts,
			untitledChatContexts,
			headerShowsChatContexts,
			headerTargetsChatContexts,
			activeChatResources,
			activeChatHasSideChats,
		}, {
			groups: [
				{
					headerDisplay: '',
					headerTitle: 'main',
					tabBarDisplay: 'none',
				},
				{
					headerDisplay: '',
					headerTitle: 'secondary',
					tabBarDisplay: 'none',
				},
			],
			closeActionContexts: [true, true],
			deleteActionContexts: [false, true],
			archiveActionContexts: [false, true],
			archivedActionContexts: [false, false],
			untitledChatContexts: [false, false],
			headerShowsChatContexts: [true, true],
			headerTargetsChatContexts: [false, true],
			activeChatResources: [main.resource.toString(), secondary.resource.toString()],
			activeChatHasSideChats: [true, false],
		});
	});

	test('closes the main chat group while keeping the main chat reopenable', async () => {
		const { configurationService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});

		const closed = await view.closeChatGroup(main.resource);

		assert.deepStrictEqual({
			closed,
			groupCount: view.groupCount.get(),
			groupChats: view['_groups'][0].resourceIds.get(),
			groupActiveChat: view['_groups'][0].activeResourceId.get(),
			sessionActiveChat: session.activeChat.get().resource.toString(),
			visibleChats: session.visibleChatTabs.get().map(chat => chat.resource.toString()),
		}, {
			closed: true,
			groupCount: 1,
			groupChats: [secondary.resource.toString()],
			groupActiveChat: secondary.resource.toString(),
			sessionActiveChat: secondary.resource.toString(),
			visibleChats: [main.resource.toString(), secondary.resource.toString()],
		});
	});

	test('middle-clicking a chat header closes only that chat group', async () => {
		const { commandService, configurationService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});
		commandService.handler = async (id, args) => {
			assert.strictEqual(id, CLOSE_CHAT_COMMAND_ID);
			const chat = args[1] as IChat;
			await view.closeChatGroup(chat.resource);
			await sessionsService.closeChat(session, chat);
		};
		const headers = view.element.querySelectorAll<HTMLElement>('.chat-composite-bar-session-title');
		const event = new MouseEvent('auxclick', { bubbles: true, button: 1, cancelable: true });

		headers[1].dispatchEvent(event);
		await timeout(0);

		assert.deepStrictEqual({
			defaultPrevented: event.defaultPrevented,
			command: commandService.calls.map(call => ({
				id: call.id,
				sessionMatches: call.args[0] === session,
				chatMatches: call.args[1] === secondary,
				hostContext: call.args[2],
			})),
			groupCount: view.groupCount.get(),
			closedChats: sessionsService.closedChats,
			groupChats: view['_groups'][0].resourceIds.get(),
			visibleChats: session.visibleChatTabs.get().map(chat => chat.resource.toString()),
		}, {
			defaultPrevented: true,
			command: [{
				id: CLOSE_CHAT_COMMAND_ID,
				sessionMatches: true,
				chatMatches: true,
				hostContext: { sessionHostId: 'main-window' },
			}],
			groupCount: 1,
			closedChats: [secondary.resource.toString()],
			groupChats: [main.resource.toString()],
			visibleChats: [main.resource.toString()],
		});
	});

	test('single mode replaces the current peer instead of stacking it behind the opened peer', async () => {
		const { configurationService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		const session = new TestActiveSession([main, peer], [main]);
		view.setSession(paneContent(view, session), options);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});

		await sessionsService.openChat(session, peer.resource);

		assert.deepStrictEqual(view['_groups'].map(group => ({
			chats: group.resourceIds.get(),
			active: group.activeResourceId.get(),
		})), [{
			chats: [peer.resource.toString()],
			active: peer.resource.toString(),
		}]);
	});

	test('closing the sole peer pane does not reveal the main chat', async () => {
		const { configurationService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		const session = new TestActiveSession([main, peer], [main]);
		view.setSession(paneContent(view, session), options);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});
		await sessionsService.openChat(session, peer.resource);
		sessionsService.onDidCloseSession = () => view.setSession(undefined, options);

		const closed = await view.closeChatGroup(peer.resource);
		await sessionsService.closeChat(session, peer);

		assert.deepStrictEqual({
			closed,
			closedSessions: sessionsService.closedSessions,
			closedChats: sessionsService.closedChats,
			renderedChat: view.getActiveChat()?.resource.toString(),
		}, {
			closed: true,
			closedSessions: [session.sessionId],
			closedChats: [peer.resource.toString()],
			renderedChat: undefined,
		});
	});

	test('single mode opens a peer to the side without replacing the reference chat', async () => {
		const { configurationService, view } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		const session = new TestActiveSession([main, peer], [main]);
		view.setSession(paneContent(view, session), options);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});

		await view.openChatInNewGroup(peer.resource, main.resource);

		assert.deepStrictEqual(view['_groups'].map(group => ({
			chats: group.resourceIds.get(),
			active: group.activeResourceId.get(),
		})), [{
			chats: [main.resource.toString()],
			active: main.resource.toString(),
		}, {
			chats: [peer.resource.toString()],
			active: peer.resource.toString(),
		}]);
	});

	for (const zone of ['left', 'right'] as const) {
		test(`single mode opens a hidden peer dropped on the ${zone} edge beside the visible peer`, async () => {
			const { configurationService, sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const visiblePeer = createChat('visible-peer');
			const draggedPeer = createChat('dragged-peer');
			const session = new TestActiveSession([main, visiblePeer, draggedPeer], [main, visiblePeer]);
			view.setSession(paneContent(view, session), options);
			await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
				change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
				affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
			});
			await sessionsService.openChat(session, visiblePeer.resource);

			await view['_onChatDrop'](view['_groups'][0].id, zone, { sessionId: session.sessionId, resource: draggedPeer.resource.toString() });

			assert.deepStrictEqual({
				groups: view['_groups'].map(group => group.activeResourceId.get()),
				activeChat: session.activeChat.get().resource.toString(),
			}, {
				groups: zone === 'left'
					? [draggedPeer.resource.toString(), visiblePeer.resource.toString()]
					: [visiblePeer.resource.toString(), draggedPeer.resource.toString()],
				activeChat: draggedPeer.resource.toString(),
			});
		});
	}

	for (const mode of [SessionsChatTabsMode.Single, SessionsChatTabsMode.Multiple]) {
		for (const vetoed of [false, true]) {
			test(`a chat of the session that a chat window shows, dropped beside its main chat in ${mode} mode, leaves its window and opens beside it, not revealed in its window; while its close is vetoed, it stays there (vetoed: ${vetoed})`, async () => {
				const { configurationService, instantiationService, chatHostOpenerService, view } = createHarness(disposables);
				const main = createChat('main');
				const peer = createChat('peer');
				const session = new TestActiveSession([main, peer], [main]);
				view.setSession(paneContent(view, session), options);
				await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, mode);
				configurationService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
					change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
					affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
				});
				// A chat window shows the peer
				let inWindow = true;
				const calls: string[] = [];
				disposables.add(chatHostOpenerService.register({
					showsChat: shown => inWindow && shown.toString() === peer.resource.toString(),
					reveal: async shown => { calls.push(`reveal ${shown.path}`); },
					openBeside: async () => { },
					close: async closed => {
						calls.push(`close ${closed.path}`);
						inWindow = vetoed;
						return vetoed ? undefined : { restore: async () => { } };
					},
				}));

				const container = mainWindow.document.createElement('div');
				disposables.add(toDisposable(() => container.remove()));
				mainWindow.document.body.appendChild(container);
				container.appendChild(view.element);
				view.layout(1200, 600, 0, 0);
				disposables.add(instantiationService.createInstance(SessionDropTarget, container, {
					findTargetView: child => container.contains(child) ? { sessionId: session.sessionId, element: container } : undefined,
				}));
				// As the header of the peer's chat editor in its window's title row drags it
				const dataTransfer = new DataTransfer();
				fillSessionChatDragData(new DragEvent('dragstart', { dataTransfer }), session.sessionId, peer.resource);
				const group = view.element.querySelector<HTMLElement>('.chat-group-view');
				assert.ok(group);
				const bounds = group.getBoundingClientRect();
				const clientX = bounds.right - 1;
				const clientY = bounds.top + bounds.height / 2;
				group.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer, clientX, clientY }));
				const chatOverlay = view.element.querySelector<HTMLElement>('#monaco-workbench-chat-group-drop-overlay');
				chatOverlay?.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer, clientX, clientY }));
				chatOverlay?.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer, clientX, clientY }));
				await timeout(0);

				assert.deepStrictEqual({
					calls,
					groups: view['_groups'].map(group => group.activeResourceId.get()),
				}, {
					calls: [`close ${peer.resource.path}`],
					groups: vetoed ? [main.resource.toString()] : [main.resource.toString(), peer.resource.toString()],
				});
			});
		}
	}

	for (const mode of [SessionsChatTabsMode.Single, SessionsChatTabsMode.Multiple]) {
		test(`dropping the main session row in ${mode} mode opens its main chat beside the peer`, async () => {
			const { configurationService, instantiationService, sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const peer = createChat('peer');
			const session = new TestActiveSession([main, peer], [main]);
			view.setSession(paneContent(view, session), options);
			await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
				change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
				affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
			});
			await sessionsService.openChat(session, peer.resource);

			const container = mainWindow.document.createElement('div');
			disposables.add(toDisposable(() => container.remove()));
			mainWindow.document.body.appendChild(container);
			container.appendChild(view.element);
			view.layout(1200, 600, 0, 0);
			disposables.add(instantiationService.createInstance(SessionDropTarget, container, {
				findTargetView: child => container.contains(child) ? { sessionId: session.sessionId, element: container } : undefined,
			}));
			const transfer = LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>();
			transfer.setData([new DraggedSessionIdentifier(session.sessionId, session.resource)], DraggedSessionIdentifier.prototype);
			disposables.add(toDisposable(() => transfer.clearData(DraggedSessionIdentifier.prototype)));
			const dataTransfer = new DataTransfer();
			dataTransfer.setData(SessionsDataTransfers.SESSION, JSON.stringify({ sessionId: session.sessionId, resource: session.resource.toString() }));
			const group = view.element.querySelector<HTMLElement>('.chat-group-view');
			assert.ok(group);
			const bounds = group.getBoundingClientRect();
			const clientX = bounds.left + 1;
			const clientY = bounds.top + bounds.height / 2;
			group.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer, clientX, clientY }));
			const chatOverlay = view.element.querySelector<HTMLElement>('#monaco-workbench-chat-group-drop-overlay');
			const sessionOverlay = container.querySelector('#monaco-workbench-session-drop-overlay');
			chatOverlay?.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer, clientX, clientY }));
			chatOverlay?.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer, clientX, clientY }));
			await timeout(0);

			assert.deepStrictEqual({
				chatOverlayShown: !!chatOverlay,
				sessionOverlayShown: !!sessionOverlay,
				groups: view['_groups'].map(group => group.activeResourceId.get()),
				activeChat: session.activeChat.get().resource.toString(),
			}, {
				chatOverlayShown: true,
				sessionOverlayShown: false,
				groups: [main.resource.toString(), peer.resource.toString()],
				activeChat: main.resource.toString(),
			});
		});
	}

	for (const mode of [SessionsChatTabsMode.Single, SessionsChatTabsMode.Multiple]) {
		test(`dropping a single-chat session onto itself in ${mode} mode does not create a group`, async () => {
			const { configurationService, view } = createHarness(disposables);
			const main = createChat('main');
			const session = new TestActiveSession([main]);
			view.setSession(paneContent(view, session), options);
			await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
				change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
				affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
			});

			await view['_onChatDrop'](view['_groups'][0].id, 'right', { sessionId: session.sessionId, resource: main.resource.toString() });

			assert.deepStrictEqual({
				groupCount: view.groupCount.get(),
				groups: view['_groups'].map(group => group.activeResourceId.get()),
			}, {
				groupCount: 1,
				groups: [main.resource.toString()],
			});
		});
	}

	test('dragging the only chat of a group over that group offers no drop, unlike over another group', async () => {
		const { configurationService, instantiationService, view } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		const session = new TestActiveSession([main, peer], [main]);
		view.setSession(paneContent(view, session), options);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Multiple);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});
		await view.openChatInNewGroup(peer.resource, main.resource);

		const container = mainWindow.document.createElement('div');
		disposables.add(toDisposable(() => container.remove()));
		mainWindow.document.body.appendChild(container);
		container.appendChild(view.element);
		view.layout(1200, 600, 0, 0);
		disposables.add(instantiationService.createInstance(SessionDropTarget, container, {
			findTargetView: child => container.contains(child) ? { sessionId: session.sessionId, element: container } : undefined,
		}));

		const dragOverBottomEdge = (resource: string, dataTransfer: DataTransfer) => {
			const group = view['_groups'].find(group => group.activeResourceId.get() === resource)!.view.element;
			const bounds = group.getBoundingClientRect();
			const clientX = bounds.left + bounds.width / 2;
			const clientY = bounds.bottom - 1;
			group.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer, clientX, clientY }));
			const overlay = view.element.querySelector<HTMLElement>('#monaco-workbench-chat-group-drop-overlay');
			overlay?.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer, clientX, clientY }));
			const indicator = overlay?.querySelector<HTMLElement>('.chat-group-drop-overlay-indicator');
			const shown = indicator ? { opacity: indicator.style.opacity, top: indicator.style.top } : undefined;
			view.element.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
			return shown;
		};
		const peerDrag = new DataTransfer();
		fillSessionChatDragData(new DragEvent('dragstart', { dataTransfer: peerDrag }), session.sessionId, peer.resource);
		const mainDrag = new DataTransfer();
		fillSessionChatDragData(new DragEvent('dragstart', { dataTransfer: mainDrag }), session.sessionId, main.resource);

		assert.deepStrictEqual({
			peerOverOwnGroup: dragOverBottomEdge(peer.resource.toString(), peerDrag),
			peerOverMainGroup: dragOverBottomEdge(main.resource.toString(), peerDrag),
			mainOverOwnGroup: dragOverBottomEdge(main.resource.toString(), mainDrag),
		}, {
			peerOverOwnGroup: { opacity: '0', top: '0px' },
			peerOverMainGroup: { opacity: '1', top: '50%' },
			mainOverOwnGroup: { opacity: '0', top: '0px' },
		});
	});

	for (const mode of [SessionsChatTabsMode.Single, SessionsChatTabsMode.Multiple]) {
		test(`split child panes show parent context and only multiple mode can merge them (${mode})`, async () => {
			const { configurationService, view } = createHarness(disposables);
			const main = createChat('main');
			const child = createChat('child', SessionStatus.Completed, main.resource, ChatOriginKind.SideChat);
			const session = new TestActiveSession([main, child]);
			view.setSession(paneContent(view, session), options);
			await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, mode);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
				change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
				affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
			});
			await view.openChatInNewGroup(child.resource, main.resource);
			const childGroup = view['_groups'].find(group => group.activeResourceId.get() === child.resource.toString())!;
			const childLabel = mode === SessionsChatTabsMode.Single
				? childGroup.view.element.querySelector<HTMLElement>('.session-header-bar .chat-composite-bar-session-title')!
				: childGroup.view.element.querySelector<HTMLElement>('.chat-composite-bar-tab')!;
			const split = {
				title: childLabel.querySelector('.label-name')?.textContent,
				parent: childLabel.querySelector('.label-description')?.textContent,
				hasDot: childLabel.classList.contains('has-description'),
			};
			const parentGroup = view['_groups'].find(group => group.activeResourceId.get() === main.resource.toString())!;
			await view['_onChatDrop'](parentGroup.id, 'center', { sessionId: session.sessionId, resource: child.resource.toString() });
			assert.deepStrictEqual({
				split,
				groupsAfterMerge: view.groupCount.get(),
				sharedTabDescriptions: [...view.element.querySelectorAll('.chat-composite-bar-tab')].map(tab => tab.querySelector('.label-description')?.textContent ?? ''),
				sharedTabHasDot: !!view.element.querySelector('.chat-composite-bar-tab.has-description'),
			}, {
				split: { title: 'child', parent: 'main', hasDot: true },
				groupsAfterMerge: mode === SessionsChatTabsMode.Single ? 2 : 1,
				sharedTabDescriptions: mode === SessionsChatTabsMode.Single ? ['', 'main'] : ['', ''],
				sharedTabHasDot: mode === SessionsChatTabsMode.Single,
			});
		});
	}

	test('dragging a sub-session header repositions only that chat through the group drop target', async () => {
		const { configurationService, instantiationService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const child = createChat('child', SessionStatus.Completed, main.resource, ChatOriginKind.SideChat);
		const session = new TestActiveSession([main, child]);
		view.setSession(paneContent(view, session), options);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});
		await view.openChatInNewGroup(child.resource, main.resource);

		const container = mainWindow.document.createElement('div');
		disposables.add(toDisposable(() => container.remove()));
		mainWindow.document.body.appendChild(container);
		container.appendChild(view.element);
		view.layout(1200, 600, 0, 0);
		disposables.add(instantiationService.createInstance(SessionDropTarget, container, {
			findTargetView: element => container.contains(element) ? { sessionId: session.sessionId, element: container } : undefined,
		}));
		const groups = view['_groups'];
		const childHeader = groups[1].view.element.querySelector<HTMLElement>('.session-header-bar')!;
		const dataTransfer = new DataTransfer();
		const headerBounds = childHeader.getBoundingClientRect();
		childHeader.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: headerBounds.left + 20, clientY: headerBounds.top + 16 }));
		childHeader.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
		groups[0].view.element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer }));
		const overlay = view.element.querySelector<HTMLElement>('#monaco-workbench-chat-group-drop-overlay');
		assert.ok(overlay);
		const sessionOverlayShown = !!container.querySelector('#monaco-workbench-session-drop-overlay');
		overlay.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer }));
		overlay.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
		childHeader.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
		await timeout(0);

		assert.deepStrictEqual({
			sessionOverlayShown,
			groups: view['_groups'].map(group => group.activeResourceId.get()),
			parent: child.origin?.parentChat?.toString(),
			activeChat: session.activeChat.get().resource.toString(),
			closedSessions: sessionsService.closedSessions,
		}, {
			sessionOverlayShown: false,
			groups: [child.resource.toString(), main.resource.toString()],
			parent: main.resource.toString(),
			activeChat: child.resource.toString(),
			closedSessions: [],
		});
	});

	test('double-clicking the empty tab row of an inactive split group adds the chat to that group', async () => {
		disposables.add(CommandsRegistry.registerCommand(ADD_CHAT_TO_SESSION_COMMAND_ID, () => { }));
		const { commandService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const next = createChat('next');
		const session = new TestActiveSession([main, secondary, next], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		await timeout(0);
		// The command opens the new chat, as New Nested Session does.
		commandService.handler = async id => {
			if (id === ADD_CHAT_TO_SESSION_COMMAND_ID) {
				await sessionsService.openChat(session, next.resource);
			}
		};
		const activeBefore = view['_activeGroup']?.activeResourceId.get();

		view['_groups'][0].view.element.querySelector<HTMLElement>('.chat-composite-bar-tabs-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
		await timeout(0);

		assert.deepStrictEqual({
			activeBefore,
			groups: view['_groups'].map(group => group.resourceIds.get()),
		}, {
			activeBefore: secondary.resource.toString(),
			groups: [
				[main.resource.toString(), next.resource.toString()],
				[secondary.resource.toString()],
			],
		});
	});

	test('keeps a pinned chat visible while reusing an unpinned group', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const next = createChat('next');
		const session = new TestActiveSession([main, secondary, next], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view['_toggleActiveChatPin'](view['_groups'][0]);

		await sessionsService.openChat(session, next.resource);

		assert.deepStrictEqual(view['_groups'].map(group => ({
			chats: group.resourceIds.get(),
			active: group.activeResourceId.get(),
			pinned: group.pinnedResourceId.get(),
		})), [{
			chats: [main.resource.toString()],
			active: main.resource.toString(),
			pinned: main.resource.toString(),
		}, {
			chats: [secondary.resource.toString(), next.resource.toString()],
			active: next.resource.toString(),
			pinned: undefined,
		}]);
	});

	test('opens a new group when every visible chat group is pinned', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const next = createChat('next');
		const session = new TestActiveSession([main, secondary, next], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		for (const group of view['_groups']) {
			view['_toggleActiveChatPin'](group);
		}

		await sessionsService.openChat(session, next.resource);

		assert.deepStrictEqual(view['_groups'].map(group => ({
			active: group.activeResourceId.get(),
			pinned: group.pinnedResourceId.get(),
		})), [{
			active: main.resource.toString(),
			pinned: main.resource.toString(),
		}, {
			active: secondary.resource.toString(),
			pinned: secondary.resource.toString(),
		}, {
			active: next.resource.toString(),
			pinned: undefined,
		}]);
	});

	test('restores chat-group pins with the persisted layout', async () => {
		const { instantiationService, sessionsService, view, configurationService } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const next = createChat('next');
		const session = new TestActiveSession([main, secondary, next], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view['_toggleActiveChatPin'](view['_groups'][0]);
		view.setSession(undefined, options);

		const restored = new TestActiveSession([main, secondary, next], [main, secondary]);
		view.setSession(paneContent(view, restored), options);
		await configurationService.setUserConfiguration(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([SESSIONS_CHAT_TABS_SETTING]),
			change: { keys: [SESSIONS_CHAT_TABS_SETTING], overrides: [] },
			affectsConfiguration: key => key === SESSIONS_CHAT_TABS_SETTING,
		});
		const contextKeyService = instantiationService.get(IContextKeyService);
		const restoredPinContexts = Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'))
			.map(group => contextKeyService.getContext(group).getValue<boolean>(SessionHeaderActiveChatIsPinnedContext.key));
		await sessionsService.openChat(restored, next.resource);

		assert.deepStrictEqual({
			restoredPinContexts,
			groupsAfterOpen: view['_groups'].map(group => ({
				active: group.activeResourceId.get(),
				pinned: group.pinnedResourceId.get(),
			})),
		}, {
			restoredPinContexts: [true, false],
			groupsAfterOpen: [{
				active: main.resource.toString(),
				pinned: main.resource.toString(),
			}, {
				active: next.resource.toString(),
				pinned: undefined,
			}],
		});
	});

	test('does not lay out chat views while the session is hidden', () => {
		const { view, chatViewFactory } = createHarness(disposables);
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')])), options);
		const chatView = chatViewFactory.views.find(candidate => candidate.kind === 'chat')!;

		view.layout(800, 600, 0, 0);
		const initialLayoutCount = chatView.layoutCount;
		view.setSessionVisible(false);
		view.layout(640, 480, 0, 0);
		const hiddenLayoutCount = chatView.layoutCount;
		view.setSessionVisible(true);
		view.layout(640, 480, 0, 0);

		assert.deepStrictEqual({
			initialLayoutCount,
			hiddenLayoutCount,
			shownLayoutCount: chatView.layoutCount,
		}, {
			initialLayoutCount: 1,
			hiddenLayoutCount: 1,
			shownLayoutCount: 2,
		});
	});

	test('focusing another group updates the session active chat', () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		sessionsService.activeSession.set(session, undefined);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);

		view.focusAdjacentGroup('previous');

		assert.deepStrictEqual({
			activeChat: session.activeChat.get().resource.toString(),
			focusedGroup: mainWindow.document.activeElement?.closest('.chat-group-view')?.querySelector('.chat-composite-bar-tab')?.getAttribute('data-chat-resource'),
		}, {
			activeChat: main.resource.toString(),
			focusedGroup: main.resource.toString(),
		});
	});

	test('focused group publishes its rename target before the session active chat updates', async () => {
		const { instantiationService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		sessionsService.activeSession.set(session, undefined);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view.focusAdjacentGroup('previous');

		const gate = new DeferredPromise<void>();
		sessionsService.openChatGate = gate.p;
		view.focusAdjacentGroup('next');

		const contextKeyService = instantiationService.get(IContextKeyService);
		const focusedContext = contextKeyService.getContext(mainWindow.document.activeElement);
		const beforeOpenSettles = {
			sessionActiveChat: session.activeChat.get().resource.toString(),
			focusedChat: view.getFocusedChat()?.resource.toString(),
			focusedChatClaimsRename: focusedContext.getValue<boolean>(SessionFocusedChatIsRenameTargetContext.key),
		};
		gate.complete();
		await gate.p;
		await Promise.resolve();

		assert.deepStrictEqual({
			beforeOpenSettles,
			sessionActiveChatAfterOpen: session.activeChat.get().resource.toString(),
		}, {
			beforeOpenSettles: {
				sessionActiveChat: main.resource.toString(),
				focusedChat: secondary.resource.toString(),
				focusedChatClaimsRename: true,
			},
			sessionActiveChatAfterOpen: secondary.resource.toString(),
		});
	});

	test('focused DOM group remains the rename target when session reconciliation promotes another group', async () => {
		const { instantiationService, sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		sessionsService.activeSession.set(session, undefined);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view.focusAdjacentGroup('previous');

		await sessionsService.openChat(session, secondary.resource);

		const contextKeyService = instantiationService.get(IContextKeyService);
		const focusedContext = contextKeyService.getContext(mainWindow.document.activeElement);
		assert.deepStrictEqual({
			sessionActiveChat: session.activeChat.get().resource.toString(),
			focusedChat: view.getFocusedChat()?.resource.toString(),
			focusedChatClaimsRename: focusedContext.getValue<boolean>(SessionFocusedChatIsRenameTargetContext.key),
		}, {
			sessionActiveChat: secondary.resource.toString(),
			focusedChat: main.resource.toString(),
			focusedChatClaimsRename: false,
		});
	});

	test('restoration settles when an already-loaded catalog no longer contains a saved chat', () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view.setSession(undefined, options);

		const restoredSession = new TestActiveSession([main]);
		view.setSession(paneContent(view, restoredSession), options);

		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			groups: view.element.querySelectorAll('.chat-group-view').length,
		}, {
			groupCount: 1,
			groups: 1,
		});
	});

	test('forgets removed chat models after catalog and visible tabs converge', () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const visibleFirst = createChat('visible-first');
		const catalogFirst = createChat('catalog-first');
		const session = new TestActiveSession([main, visibleFirst, catalogFirst]);
		view.setSession(paneContent(view, session), options);
		const knownChats = Reflect.get(view, '_knownChatsByResource') as Map<string, IChat>;

		session.visibleChatTabs.set([main, catalogFirst], undefined);
		const afterVisibleRemoval = [...knownChats.keys()];
		session.allChats.set([main, catalogFirst], undefined);
		const afterVisibleAndCatalogRemoval = [...knownChats.keys()];
		session.allChats.set([main], undefined);
		const afterCatalogRemoval = [...knownChats.keys()];
		session.visibleChatTabs.set([main], undefined);

		assert.deepStrictEqual({
			afterVisibleRemoval,
			afterVisibleAndCatalogRemoval,
			afterCatalogRemoval,
			afterCatalogAndVisibleRemoval: [...knownChats.keys()],
		}, {
			afterVisibleRemoval: [main.resource.toString(), visibleFirst.resource.toString(), catalogFirst.resource.toString()],
			afterVisibleAndCatalogRemoval: [main.resource.toString(), catalogFirst.resource.toString()],
			afterCatalogRemoval: [main.resource.toString(), catalogFirst.resource.toString()],
			afterCatalogAndVisibleRemoval: [main.resource.toString()],
		});
	});

	test('restores subagent groups, tab order, and active chat', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		const firstSubagent = createChat('subagent-1', SessionStatus.Completed, main.resource);
		const secondSubagent = createChat('subagent-2', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, peer, firstSubagent, secondSubagent]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(peer.resource);
		await view.openChatInNewGroup(firstSubagent.resource);
		await view.openChatInNewGroup(secondSubagent.resource);
		view['_openChat'](view['_groups'][2], firstSubagent.resource);
		const beforeReload = Array.from(view.element.querySelectorAll('.chat-group-view')).map(group =>
			Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource));
		view.setSession(undefined, options);

		const restored = new TestActiveSession([main, peer, firstSubagent, secondSubagent]);
		restored.activeChat.set(firstSubagent, undefined);
		view.setSession(paneContent(view, restored), options);

		const groups = Array.from(view.element.querySelectorAll('.chat-group-view'));
		assert.deepStrictEqual({
			beforeReload,
			groupTabs: groups.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)),
			activeGroupTab: view.element.querySelector<HTMLElement>('.chat-group-view.active-group .chat-composite-bar-tab.active')?.dataset.chatResource,
		}, {
			beforeReload: [
				[main.resource.toString()],
				[secondSubagent.resource.toString()],
				[firstSubagent.resource.toString()],
				[peer.resource.toString()],
			],
			groupTabs: beforeReload,
			activeGroupTab: firstSubagent.resource.toString(),
		});
	});

	test('keeps saved subagent groups until delayed chat discovery completes', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const subagent = createChat('subagent', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, subagent]);
		view.setSession(paneContent(view, session), options);
		await view.openChatInNewGroup(subagent.resource);
		view.setSession(undefined, options);

		const restored = new TestActiveSession([main], [main], true, 'test', undefined, true);
		view.setSession(paneContent(view, restored), options);
		const beforeDiscovery = view.groupCount.get();

		transaction(tx => {
			restored.allChats.set([main, subagent], tx);
			restored.visibleChatTabs.set([main, subagent], tx);
			restored.activeChat.set(subagent, tx);
			restored.loading.set(false, tx);
		});

		assert.deepStrictEqual({
			beforeDiscovery,
			groupTabs: Array.from(view.element.querySelectorAll('.chat-group-view')).map(group =>
				Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)),
			activeChat: restored.activeChat.get().resource.toString(),
		}, {
			beforeDiscovery: 2,
			groupTabs: [[main.resource.toString()], [subagent.resource.toString()]],
			activeChat: subagent.resource.toString(),
		});
	});

	test('new session drafts do not restore a persisted chat grid', () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view.setSession(undefined, options);

		const draft = new TestActiveSession([createChat('draft', SessionStatus.Untitled)], undefined, false);
		view.setSession(paneContent(view, draft), options);

		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			viewKind: view.element.querySelector<HTMLElement>('.chat-view')?.dataset.kind,
		}, {
			groupCount: 1,
			viewKind: 'newSession',
		});
	});

	test('a read-only draft uses the transcript view and returns to the composer when available', () => {
		const { view } = createHarness(disposables);
		const chat = createChat('draft', SessionStatus.Untitled);
		const draft = new TestActiveSession([chat], undefined, false);
		view.setSession(paneContent(view, draft), options);
		const kinds = [view.element.querySelector<HTMLElement>('.chat-view')?.dataset.kind];
		chat.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		kinds.push(view.element.querySelector<HTMLElement>('.chat-view')?.dataset.kind);
		chat.interactivity.set(ChatInteractivity.Full, undefined);
		kinds.push(view.element.querySelector<HTMLElement>('.chat-view')?.dataset.kind);
		assert.deepStrictEqual(kinds, ['newSession', 'chat', 'newSession']);
	});

	test('new session request activity switches the draft to the chat view', () => {
		const { view } = createHarness(disposables);
		const draft = new TestActiveSession([createChat('draft', SessionStatus.Untitled)], undefined, false);
		view.setSession(paneContent(view, draft), options);
		const viewKinds = () => Array.from(view.element.querySelectorAll<HTMLElement>('.chat-view')).map(element => element.dataset.kind);

		const before = viewKinds();
		draft.isNewSessionRequestInProgress.set(true, undefined);
		const during = viewKinds();
		draft.isNewSessionRequestInProgress.set(false, undefined);
		const after = viewKinds();

		assert.deepStrictEqual({ before, during, after }, {
			before: ['newSession'],
			during: ['chat'],
			after: ['newSession'],
		});
	});

	test('opening a hidden chat to the side removes its temporary active-group assignment', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const hidden = createChat('hidden');
		const session = new TestActiveSession([main, hidden], [main]);
		view.setSession(paneContent(view, session), options);

		await view.openChatInNewGroup(hidden.resource);

		const groups = Array.from(view.element.querySelectorAll('.chat-group-view'));
		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			groupTabs: groups.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)),
			groupLabels: groups.map(group => group.getAttribute('aria-label')),
		}, {
			groupCount: 2,
			groupTabs: [[main.resource.toString()], [hidden.resource.toString()]],
			groupLabels: ['Chat Group 1 of 2', 'Chat Group 2 of 2'],
		});
	});

	test('opening an existing main-group tab to the side moves it into its own group', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);

		const gate = new DeferredPromise<void>();
		sessionsService.openChatGate = gate.p;
		let settled = false;
		const openPromise = view.openChatInNewGroup(secondary.resource).finally(() => settled = true);
		await Promise.resolve();
		const settledBeforeOpen = settled;
		gate.complete();
		await openPromise;
		const afterSplit = Array.from(view.element.querySelectorAll('.chat-group-view'))
			.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource));
		await view.openChatInNewGroup(secondary.resource);

		assert.deepStrictEqual({
			settledBeforeOpen,
			afterSplit,
			groupCountAfterRepeatedOpen: view.groupCount.get(),
			activeChat: session.activeChat.get().resource.toString(),
		}, {
			settledBeforeOpen: false,
			afterSplit: [[main.resource.toString()], [secondary.resource.toString()]],
			groupCountAfterRepeatedOpen: 2,
			activeChat: secondary.resource.toString(),
		});
	});

	test('opening an existing tab to the side propagates open failures', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		view.setSession(paneContent(view, new TestActiveSession([main, secondary])), options);
		sessionsService.openChatError = new Error('open failed');

		await assert.rejects(view.openChatInNewGroup(secondary.resource), /open failed/);
	});

	for (const alreadyVisible of [false, true]) {
		test(`opens a ${alreadyVisible ? 'visible' : 'hidden'} fork beside its source rather than the active group`, async () => {
			const { sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const source = createChat('source');
			const neighbor = createChat('neighbor');
			const fork = createChat('fork');
			const session = new TestActiveSession([main, source, neighbor, fork], [main, source, neighbor]);
			view.setSession(paneContent(view, session), options);
			view.layout(1200, 600, 0, 0);
			await sessionsService.openChat(session, source.resource);
			await view.openChatInNewGroup(neighbor.resource);
			if (alreadyVisible) {
				session.visibleChatTabs.set([...session.visibleChatTabs.get(), fork], undefined);
			}

			await view.openChatInNewGroup(fork.resource, source.resource);
			const readGroups = () => view['_groups'].map(group => ({
				chats: group.resourceIds.get(),
				active: group.activeResourceId.get(),
			}));
			const afterOpen = readGroups();
			const focusedAfterOpen = view.getFocusedChat()?.resource.toString();
			await view.openChatInNewGroup(fork.resource, source.resource);
			const afterRepeatedOpen = readGroups();
			view.setSession(undefined, options);
			view.setSession(paneContent(view, session), options);

			const expected = [
				{ chats: [main.resource.toString(), source.resource.toString()], active: source.resource.toString() },
				{ chats: [fork.resource.toString()], active: fork.resource.toString() },
				{ chats: [neighbor.resource.toString()], active: neighbor.resource.toString() },
			];
			assert.deepStrictEqual({
				afterOpen,
				focusedAfterOpen,
				afterRepeatedOpen,
				afterRestore: readGroups(),
				activeChat: session.activeChat.get().resource.toString(),
			}, {
				afterOpen: expected,
				focusedAfterOpen: fork.resource.toString(),
				afterRepeatedOpen: expected,
				afterRestore: expected,
				activeChat: fork.resource.toString(),
			});
		});
	}

	test('keeps the source peer visible when a fork was activated before being split', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const source = createChat('source');
		const fork = createChat('fork');
		const session = new TestActiveSession([main, source, fork]);
		view.setSession(paneContent(view, session), options);
		await sessionsService.openChat(session, fork.resource);

		await view.openChatInNewGroup(fork.resource, source.resource);

		assert.deepStrictEqual(view['_groups'].map(group => ({
			chats: group.resourceIds.get(),
			active: group.activeResourceId.get(),
		})), [
			{ chats: [main.resource.toString(), source.resource.toString()], active: source.resource.toString() },
			{ chats: [fork.resource.toString()], active: fork.resource.toString() },
		]);
	});

	for (const closeSource of [false, true]) {
		test(`handles ${closeSource ? 'closing' : 'leaving'} the source group while opening a fork`, async () => {
			const { sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const source = createChat('source');
			const fork = createChat('fork');
			const session = new TestActiveSession([main, source, fork], [main, source]);
			view.setSession(paneContent(view, session), options);
			await view.openChatInNewGroup(source.resource);
			const gate = new DeferredPromise<void>();
			sessionsService.openChatGate = gate.p;
			const opening = view.openChatInNewGroup(fork.resource, source.resource);
			transaction(tx => {
				session.activeChat.set(main, tx);
				if (closeSource) {
					session.visibleChatTabs.set([main], tx);
				}
			});
			gate.complete();
			await opening;

			assert.deepStrictEqual({
				groups: view['_groups'].map(group => group.activeResourceId.get()),
				active: session.activeChat.get().resource.toString(),
				focused: view.getFocusedChat()?.resource.toString(),
			}, {
				groups: closeSource ? [main.resource.toString(), fork.resource.toString()] : [main.resource.toString(), source.resource.toString(), fork.resource.toString()],
				active: fork.resource.toString(),
				focused: fork.resource.toString(),
			});
		});
	}

	test('does not create a group when opening a hidden fork fails', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const source = createChat('source');
		const fork = createChat('fork');
		const session = new TestActiveSession([source, fork], [source]);
		view.setSession(paneContent(view, session), options);
		sessionsService.openChatError = new Error('open failed');

		await assert.rejects(view.openChatInNewGroup(fork.resource, source.resource), /open failed/);
		assert.deepStrictEqual(view['_groups'].map(group => ({
			chats: group.resourceIds.get(),
			active: group.activeResourceId.get(),
		})), [{ chats: [source.resource.toString()], active: source.resource.toString() }]);
	});

	test('falls back to the active group when the source tab closes but its group remains', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const source = createChat('source');
		const neighbor = createChat('neighbor');
		const fork = createChat('fork');
		const session = new TestActiveSession([main, source, neighbor, fork], [main, source, neighbor]);
		view.setSession(paneContent(view, session), options);
		await view.openChatInNewGroup(neighbor.resource);
		const gate = new DeferredPromise<void>();
		sessionsService.openChatGate = gate.p;
		const opening = view.openChatInNewGroup(fork.resource, source.resource);
		session.visibleChatTabs.set([main, neighbor], undefined);
		gate.complete();
		await opening;

		assert.deepStrictEqual(view['_groups'].map(group => ({
			chats: group.resourceIds.get(),
			active: group.activeResourceId.get(),
		})), [
			{ chats: [main.resource.toString()], active: main.resource.toString() },
			{ chats: [neighbor.resource.toString()], active: neighbor.resource.toString() },
			{ chats: [fork.resource.toString()], active: fork.resource.toString() },
		]);
	});

	test('dropping a hidden subagent on an edge opens it in a new group', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const subagent = createChat('subagent', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, subagent], [main]);
		view.setSession(paneContent(view, session), options);

		await view['_onChatDrop'](view['_groups'][0].id, 'right', { sessionId: session.sessionId, resource: subagent.resource.toString() });

		const groups = Array.from(view.element.querySelectorAll('.chat-group-view'));
		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			groupTabs: groups.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)),
			activeChat: session.activeChat.get().resource.toString(),
		}, {
			groupCount: 2,
			groupTabs: [[main.resource.toString()], [subagent.resource.toString()]],
			activeChat: subagent.resource.toString(),
		});
	});

	test('opening a subagent through the sessions service uses the group adjacent to its parent', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const subagent = createChat('subagent', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, secondary, subagent], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);

		await sessionsService.openChat(session, subagent.resource);

		const groups = Array.from(view.element.querySelectorAll('.chat-group-view'));
		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			groupTabs: groups.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)),
			activeChat: session.activeChat.get().resource.toString(),
		}, {
			groupCount: 2,
			groupTabs: [[main.resource.toString()], [secondary.resource.toString(), subagent.resource.toString()]],
			activeChat: subagent.resource.toString(),
		});
	});

	for (const originKind of [ChatOriginKind.SideChat, ChatOriginKind.Tool]) {
		test(`restores the owning chat after closing a same-group ${originKind}`, async () => {
			const { sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const child = createChat('child', SessionStatus.Completed, main.resource, originKind);
			const separate = createChat('separate');
			const session = new TestActiveSession([main, child, separate]);
			view.setSession(paneContent(view, session), options);
			view.splitChatToSide(separate.resource);
			await sessionsService.openChat(session, child.resource);

			transaction(tx => {
				session.visibleChatTabs.set([main, separate], tx);
				session.activeChat.set(separate, tx);
			});
			await timeout(0);

			assert.deepStrictEqual({
				sessionActiveChat: session.activeChat.get().resource.toString(),
				groupActiveChat: view['_activeGroup']?.activeResourceId.get(),
			}, {
				sessionActiveChat: main.resource.toString(),
				groupActiveChat: main.resource.toString(),
			});
		});

		test(`does not restore the owning chat after closing a separately grouped ${originKind}`, async () => {
			const { sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const child = createChat('child', SessionStatus.Completed, main.resource, originKind);
			const separate = createChat('separate');
			const session = new TestActiveSession([main, child, separate]);
			view.setSession(paneContent(view, session), options);
			view.splitChatToSide(separate.resource);
			await sessionsService.openChat(session, child.resource);
			await view.openChatInNewGroup(child.resource);

			transaction(tx => {
				session.visibleChatTabs.set([main, separate], tx);
				session.activeChat.set(separate, tx);
			});
			await timeout(0);

			assert.deepStrictEqual({
				sessionActiveChat: session.activeChat.get().resource.toString(),
				groupActiveChat: view['_activeGroup']?.activeResourceId.get(),
			}, {
				sessionActiveChat: separate.resource.toString(),
				groupActiveChat: separate.resource.toString(),
			});
		});

		test(`opens the main chat when it is selected while a same-group ${originKind} is active`, async () => {
			const { sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const child = createChat('child', SessionStatus.Completed, main.resource, originKind);
			const session = new TestActiveSession([main, child]);
			view.setSession(paneContent(view, session), options);
			await sessionsService.openChat(session, child.resource);

			await sessionsService.openChat(session, main.resource);

			assert.deepStrictEqual({
				sessionActiveChat: session.activeChat.get().resource.toString(),
				groupActiveChat: view['_groups'][0].activeResourceId.get(),
			}, {
				sessionActiveChat: main.resource.toString(),
				groupActiveChat: main.resource.toString(),
			});
		});

		test(`Close Others keeps the chat of the tab selected instead of restoring the owning chat of the closed active ${originKind}`, async () => {
			const { instantiationService, sessionsService, view } = createHarness(disposables);
			const main = createChat('main');
			const child = createChat('child', SessionStatus.Completed, main.resource, originKind);
			const kept = createChat('kept');
			const session = new TestActiveSession([main, child, kept]);
			view.setSession(paneContent(view, session), options);
			await sessionsService.openChat(session, child.resource);
			const host = instantiationService.get(ISessionHost);
			instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({ getHost: id => id === host.id ? host : undefined }));

			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(CLOSE_OTHER_CHATS_COMMAND_ID)!.handler(accessor, session, kept, host.commandContext, [main, child, kept]));
			await timeout(0);

			assert.deepStrictEqual({
				closedChats: sessionsService.closedChats,
				sessionActiveChat: session.activeChat.get().resource.toString(),
				groupActiveChat: view['_activeGroup']?.activeResourceId.get(),
			}, {
				closedChats: [main.resource.toString(), child.resource.toString()],
				sessionActiveChat: kept.resource.toString(),
				groupActiveChat: kept.resource.toString(),
			});
		});
	}

	test('reopening a manually moved subagent preserves its group', async () => {
		const { sessionsService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const subagent = createChat('subagent', SessionStatus.Completed, main.resource);
		const session = new TestActiveSession([main, secondary, subagent], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		await sessionsService.openChat(session, subagent.resource);
		view.moveActiveChatToAdjacentGroup('previous');

		await sessionsService.openChat(session, secondary.resource);
		await sessionsService.openChat(session, subagent.resource);

		const groups = Array.from(view.element.querySelectorAll('.chat-group-view'));
		assert.deepStrictEqual(groups.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)), [
			[main.resource.toString(), subagent.resource.toString()],
			[secondary.resource.toString()],
		]);
	});

	test('left split updates logical and accessible group order', async () => {
		const { view, chatViewFactory } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);

		await view['_onChatDrop'](view['_groups'][0].id, 'left', { sessionId: session.sessionId, resource: secondary.resource.toString() });

		const groups = Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'));
		const labelByChat = Object.fromEntries(groups.map(group => [
			group.querySelector<HTMLElement>('.chat-composite-bar-tab')?.dataset.chatResource,
			{
				label: group.getAttribute('aria-label'),
				primary: chatViewFactory.views.find(candidate => candidate.element.parentElement === group.querySelector('.chat-group-view-content'))?.primary,
				split: chatViewFactory.views.find(candidate => candidate.element.parentElement === group.querySelector('.chat-group-view-content'))?.split,
			},
		]));
		assert.deepStrictEqual(labelByChat, {
			[secondary.resource.toString()]: { label: 'Chat Group 1 of 2', primary: true, split: true },
			[main.resource.toString()]: { label: 'Chat Group 2 of 2', primary: false, split: true },
		});
	});

	test('removing the focused group transfers focus to the remaining group', () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		view.focusAdjacentGroup('next');

		session.visibleChatTabs.set([main], undefined);

		const remainingGroup = view.element.querySelector<HTMLElement>('.chat-group-view');
		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			focusInRemainingGroup: remainingGroup?.contains(mainWindow.document.activeElement),
			activeChat: session.activeChat.get().resource.toString(),
		}, {
			groupCount: 1,
			focusInRemainingGroup: true,
			activeChat: main.resource.toString(),
		});
	});

	test('removing an empty split group does not create a transient new chat view', () => {
		const { chatViewFactory, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);
		const viewCountBeforeClose = chatViewFactory.views.length;

		session.visibleChatTabs.set([main], undefined);

		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			newViews: chatViewFactory.views.slice(viewCountBeforeClose).map(createdView => createdView.kind),
		}, {
			groupCount: 1,
			newViews: [],
		});
	});

	test('atomically replacing the active split chat preserves its group', () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const tertiary = createChat('tertiary');
		const session = new TestActiveSession([main, secondary, tertiary], [main, secondary]);
		view.setSession(paneContent(view, session), options);
		view.splitChatToSide(secondary.resource);

		transaction(tx => {
			session.visibleChatTabs.set([main, tertiary], tx);
			session.activeChat.set(tertiary, tx);
		});

		const groups = Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'));
		assert.deepStrictEqual({
			groupCount: view.groupCount.get(),
			groupTabs: groups.map(group => Array.from(group.querySelectorAll<HTMLElement>('.chat-composite-bar-tab')).map(tab => tab.dataset.chatResource)),
			activeChat: session.activeChat.get().resource.toString(),
		}, {
			groupCount: 2,
			groupTabs: [[main.resource.toString()], [tertiary.resource.toString()]],
			activeChat: tertiary.resource.toString(),
		});
	});

	test('keeps session actions available in every tab row replacing the shared header', () => {
		const { instantiationService, view } = createHarness(disposables);
		const main = createChat('main');
		const secondary = createChat('secondary');
		const session = new TestActiveSession([main, secondary]);
		view.setSession(paneContent(view, session), options);

		const singleGroupActions = view.element.querySelector<HTMLElement>('.session-chat-tabs-actions');
		const singleGroupHidden = singleGroupActions?.classList.contains('hidden');
		const contextKeyService = instantiationService.get(IContextKeyService);
		const singleGroup = view.element.querySelector<HTMLElement>('.chat-group-view')!;
		const singleGroupHeaderShowsChat = contextKeyService.getContext(singleGroup).getValue<boolean>(SessionHeaderShowsChatContext.key);
		const singleGroupToolbarShowsSession = contextKeyService.getContext(singleGroup).getValue<boolean>(SessionToolbarShowsSessionContext.key);
		view.splitChatToSide(secondary.resource);
		const splitGroups = Array.from(view.element.querySelectorAll<HTMLElement>('.chat-group-view'));
		const splitGroupActions = splitGroups.map(group => group.querySelector<HTMLElement>('.session-chat-tabs-actions'));
		const splitGroupHeaderShowsChat = splitGroups.map(group => contextKeyService.getContext(group).getValue<boolean>(SessionHeaderShowsChatContext.key));
		const splitGroupToolbarShowsSession = splitGroups.map(group => contextKeyService.getContext(group).getValue<boolean>(SessionToolbarShowsSessionContext.key));

		assert.deepStrictEqual({
			singleGroupHidden,
			singleGroupHeaderShowsChat,
			singleGroupToolbarShowsSession,
			splitGroupsHidden: splitGroupActions.map(actions => actions?.classList.contains('hidden')),
			splitGroupHeaderShowsChat,
			splitGroupToolbarShowsSession,
		}, {
			singleGroupHidden: false,
			singleGroupHeaderShowsChat: false,
			singleGroupToolbarShowsSession: true,
			splitGroupsHidden: [false, false],
			splitGroupHeaderShowsChat: [false, false],
			splitGroupToolbarShowsSession: [true, true],
		});
	});

	test('a child sharing its parent tab strip stays title-only when another child has a split pane', async () => {
		const { view } = createHarness(disposables);
		const main = createChat('main');
		const sharedChild = createChat('shared-child', SessionStatus.Completed, main.resource, ChatOriginKind.SideChat);
		const splitChild = createChat('split-child', SessionStatus.Completed, main.resource, ChatOriginKind.SideChat);
		const session = new TestActiveSession([main, sharedChild, splitChild]);
		view.setSession(paneContent(view, session), options);
		await view.openChatInNewGroup(splitChild.resource, main.resource);
		const descriptions = view['_groups'].map(group => [...group.view.element.querySelectorAll('.chat-composite-bar-tab')].map(tab => ({
			title: tab.querySelector('.label-name')?.textContent,
			parent: tab.querySelector('.label-description')?.textContent ?? '',
			dot: tab.classList.contains('has-description'),
		})));
		assert.deepStrictEqual(descriptions, [[
			{ title: 'main', parent: '', dot: false },
			{ title: 'shared-child', parent: '', dot: false },
		], [
			{ title: 'split-child', parent: 'main', dot: true },
		]]);
	});

	test('hides session actions when tabs do not replace the header', () => {
		const { view } = createHarness(disposables, false);
		const main = createChat('main');
		const secondary = createChat('secondary');
		view.setSession(paneContent(view, new TestActiveSession([main, secondary])), options);

		assert.strictEqual(view.element.querySelector<HTMLElement>('.session-chat-tabs-actions')?.classList.contains('hidden'), true);
	});

	test('uses the input restriction explanation without duplicating the generic read-only banner', () => {
		const { chatViewFactory, view } = createHarness(disposables);
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		const session = new TestActiveSession([chat]);
		view.setSession(paneContent(view, session), options);
		const current = chatViewFactory.views[chatViewFactory.views.length - 1];
		const readOnly = readBanner(view).visible;
		current.isInputBlocked.set(true, undefined);
		const blocked = readBanner(view).visible;
		session.isArchived.set(true, undefined);
		assert.deepStrictEqual({ readOnly, blocked, archived: readBanner(view).message }, {
			readOnly: true, blocked: false, archived: 'Archived sessions are read-only.',
		});
	});

	test('shows an actionless policy history explanation on first read-only open', () => {
		const { chatViewFactory, view } = createHarness(disposables);
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		view.setSession(paneContent(view, new TestActiveSession([chat])), options);
		const current = chatViewFactory.views.at(-1)!;
		current.historyStatus.set({ kind: 'history', message: 'Your organization has disabled this agent.' }, undefined);
		assert.deepStrictEqual(readBanner(view), { visible: true, message: 'Your organization has disabled this agent.', action: undefined });
	});

	test('shows Refresh only for failed history and prioritizes connection feedback after input', async () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		view.setSession(paneContent(view, session), options);
		const current = chatViewFactory.views.at(-1)!;
		current.hasVisibleTranscriptContent.set(true, undefined);
		const quiet = readBanner(view).visible;
		let refreshes = 0;
		const pending = new DeferredPromise<void>();
		const failure: IChatSessionHistoryStatus = {
			kind: 'history', message: 'Couldn\'t refresh this conversation. Recent messages may be missing.',
			action: { label: 'Refresh', run: () => { refreshes++; return pending.p; } },
		};
		current.historyStatus.set(failure, undefined);
		const failed = readBanner(view);
		const announcement = view.element.querySelector('.chat-readonly-banner-announcement')?.textContent;
		const link = view.element.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link')!;
		link.focus();
		link.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		link.click();
		current.historyStatus.set({ ...failure }, undefined);
		const refreshing = { refreshes, disabled: link.getAttribute('aria-disabled'), focused: mainWindow.document.activeElement === link, connectCalls: provider.connectCalls };
		await pending.complete();
		await timeout(0);
		current.onInput?.();
		assert.deepStrictEqual({
			quiet, failed, announcement, refreshing,
			connectionAction: readBanner(view).action !== 'Refresh',
			bannerCount: view.element.querySelectorAll('.chat-readonly-banner:not(.hidden)').length,
			connectCalls: provider.connectCalls,
		}, {
			quiet: false,
			failed: { visible: true, message: failure.message, action: 'Refresh' },
			announcement: failure.message,
			refreshing: { refreshes: 1, disabled: 'true', focused: true, connectCalls: 0 },
			connectionAction: true, bannerCount: 1, connectCalls: 1,
		});
	});

	test('cached history status preserves archive restrictions and disappears when a draft becomes live', () => {
		const { chatViewFactory, view } = createHarness(disposables);
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		const session = new TestActiveSession([chat]);
		session.isArchived.set(true, undefined);
		view.setSession(paneContent(view, session), options);
		const current = chatViewFactory.views.at(-1)!;
		const archived = readBanner(view);
		current.historyStatus.set({
			kind: 'history', message: 'Recent messages may be missing.',
			action: { label: 'Refresh', run: async () => { } },
		}, undefined);
		const whileArchived = readBanner(view);
		const actions = [...view.element.querySelectorAll('.chat-readonly-banner-action:not([hidden]) a')].map(link => link.textContent);
		transaction(tx => {
			session.isArchived.set(false, tx);
			chat.interactivity.set(ChatInteractivity.DraftOnly, tx);
		});
		const draft = readBanner(view);
		transaction(tx => {
			current.historyStatus.set(undefined, tx);
			chat.interactivity.set(ChatInteractivity.Full, tx);
		});
		assert.deepStrictEqual({ whileArchived, actions, draft, live: readBanner(view).visible }, {
			whileArchived: { ...archived, message: 'Recent messages may be missing. Archived sessions are read-only.', action: 'Refresh' },
			actions: ['Refresh', archived.action],
			draft: { visible: true, message: 'Recent messages may be missing.', action: 'Refresh' },
			live: false,
		});
	});

	for (const interactivity of [ChatInteractivity.DraftOnly, ChatInteractivity.Full]) {
		test(`a failed live snapshot reveals recovery on input and keeps progress visible through retries (${interactivity})`, async () => {
			const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const chat = createChat('main');
			chat.interactivity.set(interactivity, undefined);
			const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'connected' });
			view.setSession(paneContent(view, session), options);
			const current = chatViewFactory.views.at(-1)!;
			current.hasVisibleTranscriptContent.set(true, undefined);
			current.isInputBlocked.set(true, undefined);
			let retries = 0;
			let pending = new DeferredPromise<boolean>();
			const failure: IChatSessionHistoryStatus = {
				kind: 'live', message: 'Couldn\'t reopen this conversation.',
				action: {
					label: 'Retry', run: async () => {
						retries++;
						current.historyStatus.set({ kind: 'live', isLoading: true, message: 'Reopening conversation...' }, undefined);
						const success = await pending.p;
						transaction(tx => {
							current.historyStatus.set(success ? undefined : failure, tx);
							if (success) {
								current.isInputBlocked.set(false, tx);
								chat.interactivity.set(ChatInteractivity.Full, tx);
							}
						});
					},
				},
			};
			current.historyStatus.set(failure, undefined);
			const quiet = readBanner(view).visible;
			current.onInput?.();
			const afterInput = readBanner(view);
			const link = view.element.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link')!;
			link.focus();
			link.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			link.click();
			const reopening = {
				banner: readBanner(view),
				progressIcon: !!view.element.querySelector('.chat-readonly-banner-icon .codicon-sync'),
				announcement: view.element.querySelector('.chat-readonly-banner-announcement')?.textContent,
				blocked: current.isInputBlocked.get(),
			};
			await pending.complete(false);
			await timeout(0);
			current.onInput?.();
			const failedAgain = readBanner(view);
			pending = new DeferredPromise<boolean>();
			view.element.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link')!.click();
			await pending.complete(true);
			await timeout(0);
			assert.deepStrictEqual({
				quiet, afterInput, reopening, failedAgain, ready: readBanner(view).visible,
				blocked: current.isInputBlocked.get(), retries, connects: provider.connectCalls,
			}, {
				quiet: false, afterInput: { visible: true, message: failure.message, action: 'Retry' },
				reopening: {
					banner: { visible: true, message: 'Reopening conversation...', action: undefined },
					progressIcon: true, announcement: 'Reopening conversation...', blocked: true,
				},
				failedAgain: { visible: true, message: failure.message, action: 'Retry' },
				ready: false, blocked: false, retries: 2, connects: 0,
			});
		});
	}

	test('remembers composition on a connected blocked chat before its live load status arrives', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'connected' });
		view.setSession(paneContent(view, session), options);
		const current = chatViewFactory.views.at(-1)!;
		current.hasVisibleTranscriptContent.set(true, undefined);
		current.isInputBlocked.set(true, undefined);
		current.onInput?.();
		const beforeStatus = readBanner(view).visible;
		current.historyStatus.set({
			kind: 'live', message: 'Couldn\'t reopen this conversation.',
			action: { label: 'Retry', run: async () => { } },
		}, undefined);

		assert.deepStrictEqual({ beforeStatus, failed: readBanner(view), connects: provider.connectCalls }, {
			beforeStatus: false,
			failed: { visible: true, message: 'Couldn\'t reopen this conversation.', action: 'Retry' },
			connects: 0,
		});
	});

	test('connection feedback hands off to conversation recovery after connecting', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'connecting' });
		view.setSession(paneContent(view, session), options);
		const current = chatViewFactory.views.at(-1)!;
		current.hasVisibleTranscriptContent.set(true, undefined);
		current.isInputBlocked.set(true, undefined);
		current.onInput?.();
		const connecting = readBanner(view);
		transaction(tx => {
			session.remoteConnectionStatus?.set({ kind: 'connected' }, tx);
			chat.interactivity.set(ChatInteractivity.Full, tx);
			current.historyStatus.set({
				kind: 'live', message: 'Couldn\'t reopen this conversation.',
				action: { label: 'Retry', run: async () => { } },
			}, tx);
		});
		assert.deepStrictEqual({ connecting, failed: readBanner(view), connects: provider.connectCalls }, {
			connecting: { visible: true, message: 'Waiting for agent host connection...', action: undefined },
			failed: { visible: true, message: 'Couldn\'t reopen this conversation.', action: 'Retry' },
			connects: 0,
		});
	});

	test('does not show a transient read-only banner while a peer transcript loads', () => {
		const { chatViewFactory, view } = createHarness(disposables);
		const main = createChat('main');
		const peer = createChat('peer');
		const session = new TestActiveSession([main, peer]);
		view.setSession(paneContent(view, session), options);
		const current = chatViewFactory.views[chatViewFactory.views.length - 1];
		current.isLoadingTranscript.set(true, undefined);
		peer.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		session.activeChat.set(peer, undefined);
		const loading = readBanner(view).visible;

		transaction(tx => {
			peer.interactivity.set(ChatInteractivity.Full, tx);
			current.isLoadingTranscript.set(false, tx);
		});
		const ready = readBanner(view).visible;
		peer.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		const readOnly = readBanner(view).visible;
		current.isLoadingTranscript.set(true, undefined);
		session.isArchived.set(true, undefined);

		assert.deepStrictEqual({ loading, ready, readOnly, archived: readBanner(view).message }, {
			loading: false, ready: false, readOnly: true, archived: 'Archived sessions are read-only.',
		});
	});

	test('hides the remote host banner when connected or when no remote host backs the session', () => {
		const { view } = createHarness(disposables);
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')])), options);
		const withoutRemoteHost = readBanner(view);

		view.setSession(paneContent(view, new TestActiveSession([createChat('connected')], undefined, true, 'agenthost-test', { kind: 'connected' })), options);

		assert.deepStrictEqual({ withoutRemoteHost, connected: readBanner(view) }, {
			withoutRemoteHost: { visible: false, message: 'This chat is read-only', action: undefined },
			connected: { visible: false, message: 'This chat is read-only', action: undefined },
		});
	});

	test('presents host-not-running and unknown remote host disconnections distinctly', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		const remoteConnectionStatus = session.remoteConnectionStatus;
		assert.ok(remoteConnectionStatus);
		view.setSession(paneContent(view, session), options);
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);
		const hostNotRunning = readBanner(view);

		view.element.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link')?.click();
		remoteConnectionStatus.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);

		assert.deepStrictEqual({
			hostNotRunning,
			unknownDisconnected: readBanner(view),
			connectCalls: provider.connectCalls,
		}, {
			hostNotRunning: { visible: true, message: 'WSL: Ubuntu is not running.', action: 'Start WSL: Ubuntu' },
			unknownDisconnected: { visible: true, message: 'Cannot reach WSL: Ubuntu.', action: 'Retry' },
			connectCalls: 1,
		});
	});

	test('uses a centered recovery state for an unloaded remote session and a banner for a chat transcript', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		// Cached metadata produces an existing chat tab, but no chat model or
		// rendered transcript until the remote host can be reached.
		const unloaded = new TestActiveSession([createChat('cached')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		const status = unloaded.remoteConnectionStatus;
		assert.ok(status);
		view.setSession(paneContent(view, unloaded), options);
		const hostNotRunning = {
			state: readRemoteHostUnavailableState(view),
			banner: readBanner(view).visible,
		};

		view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action .monaco-button')?.click();
		status.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);
		const unknownDisconnected = {
			state: readRemoteHostUnavailableState(view),
			banner: readBanner(view).visible,
		};

		const existing = new TestActiveSession([createChat('existing')], undefined, true, provider.id, { kind: 'connected' });
		const existingStatus = existing.remoteConnectionStatus;
		assert.ok(existingStatus);
		view.setSession(paneContent(view, existing), options);
		// Model a transcript already rendered before the transport drops. The
		// second session creates its own view, so target the current one rather
		// than the view left over from the unloaded session above.
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);
		existingStatus.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning }, undefined);
		const chatWithContent = {
			state: readRemoteHostUnavailableState(view).visible,
			banner: readBanner(view),
		};

		assert.deepStrictEqual({
			hostNotRunning,
			unknownDisconnected,
			chatWithContent,
			connectCalls: provider.connectCalls,
		}, {
			hostNotRunning: {
				state: {
					visible: true,
					title: 'Unable to Connect to WSL: Ubuntu',
					description: 'WSL: Ubuntu is not running.',
					progress: undefined,
					action: 'Start WSL: Ubuntu',
					actionHidden: false,
					autoConnect: 'Automatically Start WSL: Ubuntu',
					autoConnectChecked: false,
					autoConnectHidden: false,
				},
				banner: false,
			},
			unknownDisconnected: {
				state: {
					visible: true,
					title: 'Cannot Connect to WSL: Ubuntu',
					description: 'Cannot reach WSL: Ubuntu.',
					progress: undefined,
					action: 'Retry',
					actionHidden: false,
					autoConnect: undefined,
					autoConnectChecked: false,
					autoConnectHidden: true,
				},
				banner: false,
			},
			chatWithContent: {
				state: false,
				banner: {
					visible: true,
					message: 'WSL: Ubuntu is not running.',
					action: 'Start WSL: Ubuntu',
				},
			},
			connectCalls: 1,
		});
	});

	test('offers a plain connect before the first attempt and a retry once one has failed', async () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const connect = new DeferredPromise<void>();
		provider.connectGate = connect.p;
		sessionsProvidersService.provider = provider;
		// A host that reports no specific reason has not been established as stoppable, which is
		// the shape a cloud sandbox arrives in: dormant, and resumable only by asking.
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		const status = session.remoteConnectionStatus;
		assert.ok(status);
		view.setSession(paneContent(view, session), options);
		const beforeAnyAttempt = readRemoteHostUnavailableState(view).action;

		view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action .monaco-button')?.click();
		const whileConnecting = readRemoteHostUnavailableState(view);

		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(() => { });
		try {
			connect.error(new Error('Expected sandbox resume failure'));
			await Promise.resolve();
			await Promise.resolve();
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}

		assert.deepStrictEqual({
			beforeAnyAttempt,
			whileConnecting: { visible: whileConnecting.visible, title: whileConnecting.title, progress: whileConnecting.progress },
			afterFailure: readRemoteHostUnavailableState(view).action,
			connectCalls: provider.connectCalls,
		}, {
			beforeAnyAttempt: 'Connect',
			whileConnecting: { visible: true, title: 'Connecting to WSL: Ubuntu', progress: 'Waiting for agent host connection...' },
			afterFailure: 'Retry',
			connectCalls: 1,
		});
	});

	test('shows the connecting state for a connection the view did not start itself', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		// Nothing in this view asked for the connect, so there is no attempt to hang progress on.
		// The wait is real either way and must not present as a blank chat.
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'connecting' });
		const status = session.remoteConnectionStatus;
		assert.ok(status);
		view.setSession(paneContent(view, session), options);
		const emptyTranscript = readRemoteHostUnavailableState(view);
		const detailHidden = view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-detail')?.hidden;

		const withTranscript = new TestActiveSession([createChat('existing')], undefined, true, provider.id, { kind: 'connecting' });
		view.setSession(paneContent(view, withTranscript), options);
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);

		assert.deepStrictEqual({
			emptyTranscript: { visible: emptyTranscript.visible, title: emptyTranscript.title, progress: emptyTranscript.progress, action: emptyTranscript.action },
			withTranscript: readBanner(view),
			connectCalls: provider.connectCalls,
			detailHidden,
		}, {
			emptyTranscript: { visible: true, title: 'Connecting to WSL: Ubuntu', progress: 'Waiting for agent host connection...', action: undefined },
			withTranscript: { visible: true, message: 'Waiting for agent host connection...', action: undefined },
			connectCalls: 0,
			detailHidden: true,
		});
	});

	test('offers the provider connection log while connecting and preserves its keyboard focus', () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		let showLogCalls = 0;
		provider.showConnectionLog = async () => { showLogCalls++; };
		sessionsProvidersService.provider = provider;
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'connecting' });
		const status = session.remoteConnectionStatus;
		assert.ok(status);
		view.setSession(paneContent(view, session), options);
		const detail = view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-detail');
		const link = detail?.querySelector<HTMLAnchorElement>('a');
		assert.ok(detail && link);
		link.focus();
		link.click();
		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const connecting = { hidden: detail.hidden, label: link.textContent, role: link.getAttribute('role'), tabIndex: link.tabIndex };

		status.set({ kind: 'connecting' }, undefined);
		const retainedFocus = mainWindow.document.activeElement === link;
		status.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);
		link.click();

		assert.deepStrictEqual({
			connecting,
			retainedFocus,
			hiddenAfterDisconnect: detail.hidden,
			showLogCalls,
		}, {
			connecting: { hidden: false, label: 'Show Log', role: 'button', tabIndex: 0 },
			retainedFocus: true,
			hiddenAfterDisconnect: true,
			showLogCalls: 2,
		});
	});

	test('explains a read-only chat by its connection state rather than the generic notice', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		// A host that cannot queue work offline reports its sessions read-only *because* it is
		// disconnected, so the connection banner is what explains the missing composer.
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		view.setSession(paneContent(view, session), options);
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);
		const disconnected = readBanner(view);

		// Archiving is a deliberate act on the session, so it keeps explaining itself.
		session.isArchived.set(true, undefined);

		assert.deepStrictEqual({ disconnected, archived: readBanner(view).message }, {
			disconnected: { visible: true, message: 'Cannot reach WSL: Ubuntu.', action: 'Connect' },
			archived: 'Archived sessions are read-only.',
		});
	});

	test('prefers the banner over the centered state while the transcript is still loading', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		// A session whose history is still in flight reports no transcript yet, which is not the
		// same as having none. Committing to the full-pane state here would flash it and then
		// collapse to the banner the moment the history lands.
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		view.setSession(paneContent(view, session), options);
		const currentView = () => chatViewFactory.views[chatViewFactory.views.length - 1];
		currentView().isLoadingTranscript.set(true, undefined);
		const whileLoading = { state: readRemoteHostUnavailableState(view).visible, banner: readBanner(view) };

		// History arrived: the transcript owns the pane and the banner keeps explaining the host.
		transaction(tx => {
			currentView().isLoadingTranscript.set(false, tx);
			currentView().hasVisibleTranscriptContent.set(true, tx);
		});
		const withTranscript = { state: readRemoteHostUnavailableState(view).visible, banner: readBanner(view).visible };

		// A genuinely empty session settles the other way, so the centered state is not lost.
		currentView().hasVisibleTranscriptContent.set(false, undefined);

		assert.deepStrictEqual({ whileLoading, withTranscript, settledEmpty: readRemoteHostUnavailableState(view).visible }, {
			whileLoading: { state: false, banner: { visible: true, message: 'Cannot reach WSL: Ubuntu.', action: 'Connect' } },
			withTranscript: { state: false, banner: true },
			settledEmpty: true,
		});
	});

	test('draft-only chats connect once on input if no background connection was started', async () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const gate = new DeferredPromise<void>();
		provider.connectGate = gate.p;
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		view.setSession(paneContent(view, session), options);
		const currentView = chatViewFactory.views[chatViewFactory.views.length - 1];
		const opened = {
			connects: provider.connectCalls,
			banner: readBanner(view).visible,
			recovery: readRemoteHostUnavailableState(view).visible,
		};
		currentView.onInput?.();
		currentView.onInput?.();
		const duringConnect = { connects: provider.connectCalls, banner: readBanner(view).visible, recovery: readRemoteHostUnavailableState(view).visible };
		session.remoteConnectionStatus?.set({ kind: 'connected' }, undefined);
		chat.interactivity.set(ChatInteractivity.Full, undefined);
		await gate.complete();
		await timeout(0);
		const connectedBanner = readBanner(view).visible;
		session.remoteConnectionStatus?.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const idleAgainBanner = readBanner(view).visible;

		assert.deepStrictEqual({ opened, duringConnect, connectedBanner, idleAgainBanner, connects: provider.connectCalls }, {
			opened: { connects: 0, banner: false, recovery: false },
			duringConnect: { connects: 1, banner: true, recovery: false },
			connectedBanner: false,
			idleAgainBanner: false,
			connects: 1,
		});
	});

	test('failed draft resume keeps the banner and requires Retry rather than another keystroke', async () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const gate = new DeferredPromise<void>();
		provider.connectGate = gate.p;
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		view.setSession(paneContent(view, session), options);
		const currentView = chatViewFactory.views[chatViewFactory.views.length - 1];
		currentView.onInput?.();
		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(() => { });
		try {
			await gate.error(new Error('resume failed'));
			await timeout(0);
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}
		currentView.onInput?.();
		const failed = {
			connects: provider.connectCalls,
			banner: readBanner(view).visible,
			action: readBanner(view).action,
			recovery: readRemoteHostUnavailableState(view).visible,
		};
		provider.connectGate = undefined;
		view.element.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link')?.click();
		await timeout(0);

		assert.deepStrictEqual({ failed, connects: provider.connectCalls }, {
			failed: { connects: 1, banner: true, action: 'Retry', recovery: false },
			connects: 2,
		});
	});

	test('draft-only chats reveal background connection progress only on input without starting another connection', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'connecting' });
		view.setSession(paneContent(view, session), options);
		const currentView = chatViewFactory.views[chatViewFactory.views.length - 1];
		const beforeInput = { banner: readBanner(view).visible, recovery: readRemoteHostUnavailableState(view).visible };
		currentView.onInput?.();
		currentView.onInput?.();
		const afterInput = { banner: readBanner(view), recovery: readRemoteHostUnavailableState(view).visible };
		session.remoteConnectionStatus?.set({ kind: 'connected' }, undefined);
		chat.interactivity.set(ChatInteractivity.Full, undefined);

		assert.deepStrictEqual({ beforeInput, afterInput, ready: readBanner(view).visible, connects: provider.connectCalls }, {
			beforeInput: { banner: false, recovery: false },
			afterInput: { banner: { visible: true, message: 'Waiting for agent host connection...', action: undefined }, recovery: false },
			ready: false,
			connects: 0,
		});
	});

	test('draft-only chats stay quiet when background waking and preparation finish before input', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'connecting' });
		view.setSession(paneContent(view, session), options);
		const connecting = readBanner(view).visible;
		session.remoteConnectionStatus?.set({ kind: 'connected' }, undefined);
		const preparing = readBanner(view).visible;
		chat.interactivity.set(ChatInteractivity.Full, undefined);
		chatViewFactory.views[chatViewFactory.views.length - 1].onInput?.();

		assert.deepStrictEqual({ connecting, preparing, ready: readBanner(view).visible, recovery: readRemoteHostUnavailableState(view).visible, connects: provider.connectCalls }, {
			connecting: false, preparing: false, ready: false, recovery: false, connects: 0,
		});
	});

	test('draft-only chats reveal a background wake failure on input without retrying on every keystroke', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'connecting' });
		view.setSession(paneContent(view, session), options);
		const connecting = readBanner(view).visible;
		session.remoteConnectionStatus?.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);
		const failed = readBanner(view).visible;
		const currentView = chatViewFactory.views[chatViewFactory.views.length - 1];
		currentView.onInput?.();
		currentView.onInput?.();
		const afterInput = { banner: readBanner(view).visible, action: readBanner(view).action };
		session.remoteConnectionStatus?.set({ kind: 'connected' }, undefined);
		chat.interactivity.set(ChatInteractivity.Full, undefined);
		const recovered = readBanner(view).visible;
		session.remoteConnectionStatus?.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);

		assert.deepStrictEqual({ connecting, failed, afterInput, recovered, idleAgain: readBanner(view).visible, connects: provider.connectCalls }, {
			connecting: false, failed: false, afterInput: { banner: true, action: 'Retry' }, recovered: false, idleAgain: false, connects: 0,
		});
	});

	test('draft-only chats retain their composer and banner while the connected host finishes preparing', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main', SessionStatus.Untitled);
		chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		view.setSession(paneContent(view, session), options);
		const originalView = chatViewFactory.views[chatViewFactory.views.length - 1];
		session.remoteConnectionStatus?.set({ kind: 'connected' }, undefined);
		originalView.onInput?.();
		const preparing = { banner: readBanner(view).message, recovery: readRemoteHostUnavailableState(view).visible };
		chat.interactivity.set(ChatInteractivity.Full, undefined);

		assert.deepStrictEqual({
			preparing,
			keptComposer: chatViewFactory.views[chatViewFactory.views.length - 1] === originalView,
			kind: originalView.kind,
			bannerAfterReady: readBanner(view).visible,
			connects: provider.connectCalls,
		}, {
			preparing: { banner: 'Preparing the session...', recovery: false },
			keptComposer: true,
			kind: 'chat',
			bannerAfterReady: false,
			connects: 0,
		});
	});

	test('uses provider connection labels for recovery states and banners', () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		provider.connectionLabels = {
			unavailableTitle: 'Environment Offline',
			unavailable: 'Environment offline.',
			connectingTitle: 'Connecting to the Environment',
			connecting: 'Connecting...',
			reconnecting: 'Reconnecting...',
			reconnectingIn: seconds => `Reconnecting in ${seconds}s`,
			incompatibleTitle: 'Cannot Connect to the Environment',
			incompatible: 'This environment is incompatible with this version of Visual Studio Code.',
		};
		sessionsProvidersService.provider = provider;
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		const status = session.remoteConnectionStatus;
		assert.ok(status);
		view.setSession(paneContent(view, session), options);
		const offlineState = readRemoteHostUnavailableState(view);

		status.set({ kind: 'connecting' }, undefined);
		const connectingState = readRemoteHostUnavailableState(view);

		// With a transcript on screen the banner carries the same wording.
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);
		const connectingBanner = readBanner(view).message;
		status.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, undefined);
		const offlineBanner = readBanner(view);

		status.set({ kind: 'incompatible' }, undefined);
		const incompatibleBanner = readBanner(view);
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(false, undefined);
		const incompatibleState = readRemoteHostUnavailableState(view);
		status.set({ kind: 'connected' }, undefined);

		assert.deepStrictEqual({
			offline: { title: offlineState.title, description: offlineState.description, action: offlineState.action },
			connecting: { title: connectingState.title, description: connectingState.description, progress: connectingState.progress },
			connectingBanner,
			offlineBanner,
			incompatible: { title: incompatibleState.title, description: incompatibleState.description, action: incompatibleState.action },
			incompatibleBanner,
			connected: { recoveryVisible: readRemoteHostUnavailableState(view).visible, bannerVisible: readBanner(view).visible },
		}, {
			offline: { title: 'Environment Offline', description: undefined, action: 'Connect' },
			connecting: { title: 'Connecting to the Environment', description: undefined, progress: 'Connecting...' },
			connectingBanner: 'Connecting...',
			offlineBanner: { visible: true, message: 'Environment offline.', action: 'Connect' },
			incompatible: {
				title: 'Cannot Connect to the Environment',
				description: 'This environment is incompatible with this version of Visual Studio Code.',
				action: undefined,
			},
			incompatibleBanner: {
				visible: true,
				message: 'This environment is incompatible with this version of Visual Studio Code.',
				action: undefined,
			},
			connected: { recoveryVisible: false, bannerVisible: false },
		});
	});

	test('automatically starts the host again when it drops after an earlier automatic start', async () => {
		const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		provider.autoConnect.setEnabled(true);
		sessionsProvidersService.provider = provider;
		const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		const status = session.remoteConnectionStatus;
		assert.ok(status);
		view.setSession(paneContent(view, session), options);
		await Promise.resolve();
		await Promise.resolve();

		// The host comes up and the transcript renders, so a later outage is shown
		// as a banner rather than the centered state. Each outage gets its own
		// automatic attempt: latching for the whole session would leave a dropped
		// host sitting behind a manual button.
		status.set({ kind: 'connected' }, undefined);
		chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);
		const connectsWhileConnected = provider.connectCalls;

		provider.connectGate = new DeferredPromise<void>().p;
		status.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning }, undefined);

		assert.deepStrictEqual({
			connectsWhileConnected,
			connectCalls: provider.connectCalls,
			banner: readBanner(view),
		}, {
			connectsWhileConnected: 1,
			connectCalls: 2,
			banner: { visible: true, message: 'Waiting for agent host connection...', action: undefined },
		});
	});

	test('automatically starts a stopped host without exposing the recovery action', () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const connect = new DeferredPromise<void>();
		provider.connectGate = connect.p;
		provider.autoConnect.setEnabled(true);
		sessionsProvidersService.provider = provider;
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning })), options);

		assert.deepStrictEqual({
			connectCalls: provider.connectCalls,
			state: readRemoteHostUnavailableState(view),
		}, {
			connectCalls: 1,
			state: {
				visible: true,
				title: 'Connecting to WSL: Ubuntu',
				description: 'Starting WSL: Ubuntu.',
				progress: 'Waiting for agent host connection...',
				action: undefined,
				actionHidden: true,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: true,
				autoConnectHidden: false,
			},
		});
	});

	test('shows the recovery action without starting a stopped host when auto-connect is disabled', () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning })), options);

		assert.deepStrictEqual({
			connectCalls: provider.connectCalls,
			state: readRemoteHostUnavailableState(view),
		}, {
			connectCalls: 0,
			state: {
				visible: true,
				title: 'Unable to Connect to WSL: Ubuntu',
				description: 'WSL: Ubuntu is not running.',
				progress: undefined,
				action: 'Start WSL: Ubuntu',
				actionHidden: false,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: false,
				autoConnectHidden: false,
			},
		});
	});

	test('toggles auto-connect exactly once when its checkbox is clicked', () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const connect = new DeferredPromise<void>();
		provider.connectGate = connect.p;
		sessionsProvidersService.provider = provider;
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning })), options);

		const checkbox = view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-auto-connect .monaco-checkbox');
		assert.ok(checkbox);
		checkbox.click();

		assert.deepStrictEqual({
			autoConnectEnabled: provider.autoConnect.enabled.get(),
			connectCalls: provider.connectCalls,
			state: readRemoteHostUnavailableState(view),
		}, {
			autoConnectEnabled: true,
			connectCalls: 1,
			state: {
				visible: true,
				title: 'Connecting to WSL: Ubuntu',
				description: 'Starting WSL: Ubuntu.',
				progress: 'Waiting for agent host connection...',
				action: undefined,
				actionHidden: true,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: true,
				autoConnectHidden: false,
			},
		});
	});

	test('does not retrigger an automatic start when the connect resolves without reaching the host', async () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		provider.autoConnect.setEnabled(true);
		sessionsProvidersService.provider = provider;
		// The provider resolves without the host coming up, so the status stays
		// stopped. The automatic start is latched per session rather than on the
		// attempt, which a resolved attempt clears — otherwise this would spin.
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning })), options);
		await Promise.resolve();
		await Promise.resolve();

		assert.deepStrictEqual({
			connectCalls: provider.connectCalls,
			state: readRemoteHostUnavailableState(view),
		}, {
			connectCalls: 1,
			state: {
				visible: true,
				title: 'Unable to Connect to WSL: Ubuntu',
				description: 'WSL: Ubuntu is not running.',
				progress: undefined,
				action: 'Start WSL: Ubuntu',
				actionHidden: false,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: true,
				autoConnectHidden: false,
			},
		});
	});

	test('offers the recovery action after an automatic connection attempt fails', async () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const connect = new DeferredPromise<void>();
		provider.connectGate = connect.p;
		provider.autoConnect.setEnabled(true);
		sessionsProvidersService.provider = provider;
		view.setSession(paneContent(view, new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning })), options);

		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(() => { });
		try {
			connect.error(new Error('Expected automatic connect failure'));
			await Promise.resolve();
			await Promise.resolve();
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}

		assert.deepStrictEqual({
			connectCalls: provider.connectCalls,
			state: readRemoteHostUnavailableState(view),
		}, {
			connectCalls: 1,
			state: {
				visible: true,
				title: 'Unable to Connect to WSL: Ubuntu',
				description: 'WSL: Ubuntu is not running.',
				progress: undefined,
				action: 'Start WSL: Ubuntu',
				actionHidden: false,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: true,
				autoConnectHidden: false,
			},
		});
	});

	test('shows only its host connection progress and disposes listeners with its session and view', async () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		const firstConnect = new DeferredPromise<void>();
		provider.connectGate = firstConnect.p;
		sessionsProvidersService.provider = provider;
		const firstSession = new TestActiveSession([createChat('first')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		view.setSession(paneContent(view, firstSession), options);

		view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action .monaco-button')?.click();
		provider.reportConnectProgress('wsl:Debian', 'Downloading server (24%)');
		const otherHostProgress = readRemoteHostUnavailableState(view);
		provider.reportConnectProgress('wsl:Ubuntu', 'Downloading server (80%)');
		const ownHostProgress = readRemoteHostUnavailableState(view);
		firstConnect.complete();
		await Promise.resolve();
		await Promise.resolve();
		const completedAttempt = readRemoteHostUnavailableState(view);
		const listenerAfterAttempt = provider.hasProgressListener;

		const secondConnect = new DeferredPromise<void>();
		provider.connectGate = secondConnect.p;
		view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action .monaco-button')?.click();
		const secondSession = new TestActiveSession([createChat('second')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		view.setSession(paneContent(view, secondSession), options);
		const listenerAfterSessionChange = provider.hasProgressListener;
		view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action .monaco-button')?.click();
		const listenerBeforeDispose = provider.hasProgressListener;
		view.dispose();
		const listenerAfterDispose = provider.hasProgressListener;
		secondConnect.complete();
		await Promise.resolve();

		assert.deepStrictEqual({
			otherHostProgress,
			ownHostProgress,
			completedAttempt,
			listenerAfterAttempt,
			listenerAfterSessionChange,
			listenerBeforeDispose,
			listenerAfterDispose,
		}, {
			// Another host's progress is ignored, so the attempt still shows only
			// its own placeholder. It stays on the connecting presentation rather
			// than falling back to the action: an in-flight attempt must not flash
			// the recovery button while the host has yet to report `connecting`.
			otherHostProgress: {
				visible: true,
				title: 'Connecting to WSL: Ubuntu',
				description: 'Starting WSL: Ubuntu.',
				progress: 'Waiting for agent host connection...',
				action: undefined,
				actionHidden: true,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: false,
				autoConnectHidden: false,
			},
			ownHostProgress: {
				visible: true,
				title: 'Connecting to WSL: Ubuntu',
				description: 'Starting WSL: Ubuntu.',
				progress: 'Downloading server (80%)',
				action: undefined,
				actionHidden: true,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: false,
				autoConnectHidden: false,
			},
			completedAttempt: {
				visible: true,
				title: 'Unable to Connect to WSL: Ubuntu',
				description: 'WSL: Ubuntu is not running.',
				progress: undefined,
				action: 'Start WSL: Ubuntu',
				actionHidden: false,
				autoConnect: 'Automatically Start WSL: Ubuntu',
				autoConnectChecked: false,
				autoConnectHidden: false,
			},
			listenerAfterAttempt: false,
			listenerAfterSessionChange: false,
			listenerBeforeDispose: true,
			listenerAfterDispose: false,
		});
	});

	test('shows the archived banner for an archived nested chat and restores only that chat', () => {
		const { instantiationService, sessionsProvidersService, view } = createHarness(disposables);
		const commands: { readonly id: string; readonly args: unknown[] }[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
				commands.push({ id, args });
				return undefined;
			}
		}());
		sessionsProvidersService.provider = new TestAgentHostProvider();
		const main = createChat('main');
		const peer = createChat('peer');
		peer.isArchived.set(true, undefined);
		peer.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		const session = new TestActiveSession([main, peer], [peer]);

		view.setSession(paneContent(view, session), options);
		const banner = readBanner(view);
		view.element.querySelector<HTMLElement>('.chat-readonly-banner-action .monaco-link')?.click();

		assert.deepStrictEqual({ banner, commands }, {
			banner: { visible: true, message: 'Archived sessions are read-only.', action: 'Unarchive' },
			commands: [{ id: UNARCHIVE_CHAT_COMMAND_ID, args: [{ session, chat: peer }] }],
		});
	});

	test('preserves the archived-session banner when its remote host is unavailable', () => {
		const { sessionsProvidersService, view } = createHarness(disposables);
		const provider = new TestAgentHostProvider();
		sessionsProvidersService.provider = provider;
		const chat = createChat('main');
		chat.interactivity.set(ChatInteractivity.ReadOnly, undefined);
		const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
		session.isArchived.set(true, undefined);

		view.setSession(paneContent(view, session), options);

		assert.deepStrictEqual(readBanner(view), {
			visible: true,
			message: 'Archived sessions are read-only.',
			action: 'Unarchive',
		});
	});

	test('does not show a reconnecting banner when the connection settles before its delay', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'connected' });
			const remoteConnectionStatus = session.remoteConnectionStatus;
			assert.ok(remoteConnectionStatus);
			view.setSession(paneContent(view, session), options);

			remoteConnectionStatus.set({ kind: 'reconnecting' }, undefined);
			remoteConnectionStatus.set({ kind: 'connected' }, undefined);
			// Past the delay, so this proves the settled connection suppresses the
			// banner rather than the threshold simply not having elapsed.
			await timeout(6_000);

			assert.deepStrictEqual(readBanner(view), { visible: false, message: 'This chat is read-only', action: undefined });
		});
	});

	test('draft-only chats preserve the reconnecting banner delay after input', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const chat = createChat('main');
			chat.interactivity.set(ChatInteractivity.DraftOnly, undefined);
			const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'reconnecting' });
			view.setSession(paneContent(view, session), options);
			chatViewFactory.views[chatViewFactory.views.length - 1].onInput?.();
			const initiallyVisible = readBanner(view).visible;
			await timeout(4_999);
			const visibleBeforeDelay = readBanner(view).visible;
			await timeout(1);

			assert.deepStrictEqual({ initiallyVisible, visibleBeforeDelay, afterDelay: readBanner(view) }, {
				initiallyVisible: false,
				visibleBeforeDelay: false,
				afterDelay: { visible: true, message: 'Reconnecting to WSL: Ubuntu...', action: undefined },
			});
		});
	});

	test('shows the reconnecting banner after its delay despite unrelated observable updates', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const chat = createChat('main');
			const session = new TestActiveSession([chat], undefined, true, provider.id, { kind: 'reconnecting' });
			view.setSession(paneContent(view, session), options);

			await timeout(3_000);
			chat.status.set(SessionStatus.Error, undefined);
			await timeout(3_000);

			assert.deepStrictEqual(readBanner(view), {
				visible: true,
				message: 'Reconnecting to WSL: Ubuntu...',
				action: undefined,
			});
		});
	});

	test('shows a reconnect countdown and retries immediately on demand', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'reconnecting', nextAttemptAt: Date.now() + 12_000 });
			view.setSession(paneContent(view, session), options);
			chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);

			await timeout(5_500);
			const banner = readBanner(view);
			view.element.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link')?.click();

			assert.deepStrictEqual({ banner, reconnectNowCalls: provider.reconnectNowCalls }, {
				banner: { visible: true, message: 'Reconnecting to WSL: Ubuntu in 7s', action: 'Try Now' },
				reconnectNowCalls: 1,
			});
		});
	});

	test('updates the reconnect countdown every second', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'reconnecting', nextAttemptAt: Date.now() + 13_000 });
			view.setSession(paneContent(view, session), options);
			chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);

			await timeout(5_500);
			const beforeTick = readBanner(view);
			await timeout(1_000);

			assert.deepStrictEqual({ beforeTick, afterTick: readBanner(view) }, {
				beforeTick: { visible: true, message: 'Reconnecting to WSL: Ubuntu in 8s', action: 'Try Now' },
				afterTick: { visible: true, message: 'Reconnecting to WSL: Ubuntu in 7s', action: 'Try Now' },
			});
		});
	});

	test('stays quiet while a flapping transport keeps healing itself', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'connected' });
			const remoteConnectionStatus = session.remoteConnectionStatus;
			assert.ok(remoteConnectionStatus);
			view.setSession(paneContent(view, session), options);
			chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);

			// Every outage heals well inside the delay, so none is worth a banner.
			const banners: boolean[] = [];
			for (let i = 0; i < 5; i++) {
				remoteConnectionStatus.set({ kind: 'reconnecting' }, undefined);
				await timeout(2_100);
				banners.push(readBanner(view).visible);
				remoteConnectionStatus.set({ kind: 'connected' }, undefined);
				await timeout(3_700);
				banners.push(readBanner(view).visible);
			}

			assert.deepStrictEqual(banners, [false, false, false, false, false, false, false, false, false, false]);
		});
	});

	test('shows a plain reconnecting banner while a reconnect attempt is in flight', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { chatViewFactory, sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			sessionsProvidersService.provider = provider;
			const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'reconnecting' });
			view.setSession(paneContent(view, session), options);
			chatViewFactory.views[chatViewFactory.views.length - 1].hasVisibleTranscriptContent.set(true, undefined);

			await timeout(6_000);

			assert.deepStrictEqual(readBanner(view), {
				visible: true,
				message: 'Reconnecting to WSL: Ubuntu...',
				action: undefined,
			});
		});
	});

	test('shows the reconnecting banner after a failed connect attempt', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { sessionsProvidersService, view } = createHarness(disposables);
			const provider = new TestAgentHostProvider();
			const failedConnect = new DeferredPromise<void>();
			provider.connectGate = failedConnect.p;
			sessionsProvidersService.provider = provider;
			const session = new TestActiveSession([createChat('main')], undefined, true, provider.id, { kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.HostNotRunning });
			const remoteConnectionStatus = session.remoteConnectionStatus!;
			view.setSession(paneContent(view, session), options);

			const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(() => { });
			try {
				view.element.querySelector<HTMLElement>('.remote-host-unavailable-empty-state-action .monaco-button')?.click();
				failedConnect.error(new Error('Expected connect failure'));
				await Promise.resolve();
				await Promise.resolve();
			} finally {
				setUnexpectedErrorHandler(originalErrorHandler);
			}

			remoteConnectionStatus.set({ kind: 'reconnecting' }, undefined);
			await timeout(6_000);

			assert.deepStrictEqual({ connectCalls: provider.connectCalls, banner: readBanner(view) }, {
				connectCalls: 1,
				banner: { visible: true, message: 'Reconnecting to WSL: Ubuntu...', action: undefined },
			});
		});
	});

	suite('session switching', () => {

		class OtherTestActiveSession extends TestActiveSession {
			override readonly sessionId = 'other-session';
			override readonly resource = URI.parse('test-session://other-session');
		}

		test('reuses the chat view when switching between single-group sessions', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const first = new TestActiveSession([createChat('a')]);
			const second = new OtherTestActiveSession([createChat('b')]);

			view.setSession(paneContent(view, first), options);
			view.setSession(paneContent(view, second), options);

			assert.deepStrictEqual({
				created: chatViewFactory.views.map(v => v.kind),
				disposed: chatViewFactory.views.map(v => v.isDisposed),
				bound: chatViewFactory.views[1].boundChats,
				attached: chatViewFactory.views[1].element.isConnected,
			}, {
				// The first entry is the transient composer shown until the first reconcile assigns the chat.
				created: ['newChatInSession', 'chat'],
				disposed: [true, false],
				bound: [
					{ chat: 'test-chat://a', sessionId: 'session' },
					{ chat: 'test-chat://b', sessionId: 'other-session' },
				],
				attached: true,
			});
		});

		test('keeps a reused chat view attached to the document while it binds the next chat', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);
			const chatView = chatViewFactory.views[1];
			view.setSession(paneContent(view, new OtherTestActiveSession([createChat('b')])), options);

			assert.deepStrictEqual({
				reused: chatViewFactory.views.length === 2 && !chatView.isDisposed,
				bound: chatView.boundChats.map(b => b.chat),
				connectedOnBind: chatView.connectedOnBind,
			}, {
				reused: true,
				bound: ['test-chat://a', 'test-chat://b'],
				connectedOnBind: [true, true],
			});
		});

		test('does not leak per-session group state across a reused view', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const first = new TestActiveSession([createChat('a'), createChat('a2')]);
			const second = new OtherTestActiveSession([createChat('b')]);
			view.setSession(paneContent(view, first), options);
			const chatView = chatViewFactory.views[1];
			chatView.onInput = () => { };

			view.setSession(paneContent(view, second), options);

			assert.deepStrictEqual({
				onInput: chatView.onInput,
				groupCount: view.groupCount.get(),
			}, {
				onInput: undefined,
				groupCount: 1,
			});
		});

		test('stops tracking the previous session after a switch', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const first = new TestActiveSession([createChat('a')]);
			const second = new OtherTestActiveSession([createChat('b')]);
			view.setSession(paneContent(view, first), options);
			view.setSession(paneContent(view, second), options);
			const chatView = chatViewFactory.views[1];
			const bindCount = chatView.boundChats.length;

			first.activeChat.set(createChat('a-late'), undefined);
			first.visibleChatTabs.set([createChat('a-late')], undefined);

			assert.strictEqual(chatView.boundChats.length, bindCount);
		});

		test('keeps the composer, and so its typed draft and attachments, when its unsent chat is replaced by one of another harness', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const main = createChat('main');
			const draft = createChat('draft', SessionStatus.Untitled);
			const replacement = createChat('replacement', SessionStatus.Untitled);
			const session = new TestActiveSession([main, draft], [main, draft]);
			session.activeChat.set(draft, undefined);
			view.setSession(paneContent(view, session), options);
			const composer = chatViewFactory.views.at(-1);

			// The harness picker opens the replacement draft, then deletes the one it replaces.
			transaction(tx => {
				session.allChats.set([main, draft, replacement], tx);
				session.visibleChatTabs.set([main, draft, replacement], tx);
				session.activeChat.set(replacement, tx);
			});
			transaction(tx => {
				session.allChats.set([main, replacement], tx);
				session.visibleChatTabs.set([main, replacement], tx);
			});

			assert.deepStrictEqual({
				kind: composer?.kind,
				reused: chatViewFactory.views.at(-1) === composer && !composer?.isDisposed,
				bound: composer?.boundChats.map(binding => binding.chat).at(-1),
			}, {
				kind: 'newChatInSession',
				reused: true,
				bound: 'test-chat://replacement',
			});
		});

		test('recreates the chat view when the next session shows a composer', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);
			view.setSession(paneContent(view, new OtherTestActiveSession([createChat('b', SessionStatus.Untitled)])), options);

			assert.deepStrictEqual({
				created: chatViewFactory.views.map(v => v.kind),
				disposed: chatViewFactory.views.map(v => v.isDisposed),
			}, {
				created: ['newChatInSession', 'chat', 'newChatInSession'],
				disposed: [true, true, false],
			});
		});

		test('recreates the chat view when the next layout has several groups', () => {
			const { view } = createHarness(disposables);
			const main = createChat('main');
			const secondary = createChat('secondary');
			const split = new OtherTestActiveSession([main, secondary]);
			view.setSession(paneContent(view, split), options);
			view.layout(800, 600, 0, 0);
			view.splitActiveChat('bottom');
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);
			view.setSession(paneContent(view, split), options);

			assert.deepStrictEqual({
				groupCount: view.groupCount.get(),
				attachedViews: view.element.querySelectorAll('.chat-view').length,
			}, {
				groupCount: 2,
				attachedViews: 2,
			});
		});

		test('disposes the reused view when the session is cleared', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);
			view.setSession(paneContent(view, new OtherTestActiveSession([createChat('b')])), options);
			view.setSession(undefined, options);

			assert.deepStrictEqual(chatViewFactory.views.map(v => v.isDisposed), [true, true]);
		});

		test('disposes the unused reusable view when the next session restores a multi-group layout', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const split = new OtherTestActiveSession([createChat('main'), createChat('secondary')]);
			view.setSession(paneContent(view, split), options);
			view.layout(800, 600, 0, 0);
			view.splitActiveChat('bottom');
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);
			const lone = chatViewFactory.views.filter(v => !v.isDisposed && v.kind === 'chat');
			assert.strictEqual(lone.length, 1);

			view.setSession(paneContent(view, split), options);

			assert.deepStrictEqual({
				loneViewDisposed: lone[0].isDisposed,
				loneViewAttached: lone[0].element.isConnected,
			}, {
				loneViewDisposed: true,
				loneViewAttached: false,
			});
		});

		test('does not orphan the reusable view when creating the group entry throws', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			class ThrowingSession extends OtherTestActiveSession {
				fail = false;
				constructor() {
					super([createChat('b')]);
					const activeChat = this.activeChat;
					Object.defineProperty(this, 'activeChat', {
						value: Object.assign(Object.create(activeChat), {
							get: () => {
								if (this.fail) {
									throw new Error('boom');
								}
								return activeChat.get();
							}
						})
					});
				}
			}
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);
			const reused = chatViewFactory.views[1];
			const next = new ThrowingSession();
			next.fail = true;

			assert.throws(() => view.setSession(paneContent(view, next), options), /boom/);
			const disposedAfterThrow = reused.isDisposed;
			view.setSession(undefined, options);

			assert.deepStrictEqual({ disposedAfterThrow, disposedAfterClear: reused.isDisposed }, {
				disposedAfterThrow: false,
				disposedAfterClear: true,
			});
		});

		test('leaves the seeded group assignment untouched by the first reconcile after reuse', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const second = createChat('b2');
			const secondSession = new OtherTestActiveSession([createChat('b'), second], [createChat('b'), second]);
			secondSession.activeChat.set(second, undefined);
			view.setSession(paneContent(view, new TestActiveSession([createChat('a')])), options);

			view.setSession(paneContent(view, secondSession), options);

			assert.deepStrictEqual({
				created: chatViewFactory.views.length,
				bound: chatViewFactory.views[1].boundChats.slice(1).map(b => b.chat),
				groupCount: view.groupCount.get(),
			}, {
				created: 2,
				bound: ['test-chat://b2'],
				groupCount: 1,
			});
		});

		test('reuses the view across session providers and resets per-chat state', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const sessions = ['local', 'remote-agent-host', 'cloud'].map((providerId, i) => {
				const session = new TestActiveSession([createChat(`chat${i}`)], undefined, true, providerId);
				Object.assign(session, { sessionId: `${providerId}-session` });
				return session;
			});
			const reused = () => chatViewFactory.views[1];
			const inputsAfterEachSwitch: (boolean)[] = [];

			for (const session of sessions) {
				view.setSession(paneContent(view, session), options);
				inputsAfterEachSwitch.push(reused().onInput !== undefined);
				reused().onInput = () => { };
			}

			assert.deepStrictEqual({
				created: chatViewFactory.views.map(v => v.kind),
				disposed: chatViewFactory.views.map(v => v.isDisposed),
				bound: reused().boundChats,
				staleInputCallbackOnBind: inputsAfterEachSwitch,
			}, {
				created: ['newChatInSession', 'chat'],
				disposed: [true, false],
				bound: [
					{ chat: 'test-chat://chat0', sessionId: 'local-session' },
					{ chat: 'test-chat://chat1', sessionId: 'remote-agent-host-session' },
					{ chat: 'test-chat://chat2', sessionId: 'cloud-session' },
				],
				staleInputCallbackOnBind: [false, false, false],
			});
		});

		test('keeps a single view across rapid A to B to A switches', () => {
			const { view, chatViewFactory } = createHarness(disposables);
			const first = new TestActiveSession([createChat('a')]);
			const second = new OtherTestActiveSession([createChat('b')]);
			view.setSession(paneContent(view, first), options);
			view.setSession(paneContent(view, second), options);
			view.setSession(paneContent(view, first), options);

			assert.deepStrictEqual({
				created: chatViewFactory.views.length,
				disposed: chatViewFactory.views.map(v => v.isDisposed),
				bound: chatViewFactory.views[1].boundChats.map(b => b.chat),
			}, {
				created: 2,
				disposed: [true, false],
				bound: ['test-chat://a', 'test-chat://b', 'test-chat://a'],
			});
		});
	});

});
