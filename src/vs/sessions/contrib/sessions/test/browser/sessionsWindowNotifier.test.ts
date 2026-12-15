/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableFromEvent, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { FocusMode, IWindowFocusOptions } from '../../../../../platform/native/common/native.js';
import { ChatConfiguration, ChatNotificationMode } from '../../../../../workbench/contrib/chat/common/constants.js';
import { IChatModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatWindowNotifier } from '../../../../../workbench/contrib/chat/browser/chatWindowNotifier.js';
import { setChatNotificationResource } from '../../../../../workbench/contrib/chat/common/chatNotification.js';
import { IWorkbenchEnvironmentService } from '../../../../../workbench/services/environment/common/environmentService.js';
import { IHostService, IToastOptions, IToastResult } from '../../../../../workbench/services/host/browser/host.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionPendingInput, ISessionWorkspace, SessionRemoteConnectionFailureReason, SessionRemoteConnectionStatus, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionComparison, ISessionComparisonParticipant, ISessionComparisonService } from '../../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionsWindowNotifier } from '../../browser/sessionsWindowNotifier.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat, testGridPanes } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

class TestSessionsManagementService extends mock<ISessionsManagementService>() {

	private readonly _onDidChangeSessions = new Emitter<ISessionsChangeEvent>();
	override readonly onDidChangeSessions = this._onDidChangeSessions.event;

	constructor(private readonly _sessions: ISession[]) {
		super();
	}

	override getSessions(): ISession[] {
		return this._sessions;
	}

	override getSession(resource: URI): ISession | undefined {
		return this._sessions.find(session => session.resource.toString() === resource.toString());
	}

	dispose(): void {
		this._onDidChangeSessions.dispose();
	}
}

class TestSessionsService extends mock<ISessionsService>() {

	readonly opened: URI[] = [];
	readonly activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
	readonly gridShown = observableValue<readonly ITestSessionWithChat[]>('visibleSessions', []);
	override readonly slotPanes = testGridPanes(this.gridShown);
	override readonly panes = testGridPanes(this.gridShown);

	override async openSession(sessionResource: URI): Promise<void> {
		this.opened.push(sessionResource);
	}

	override async openChat(_session: ISession, chatResource: URI): Promise<void> {
		this.opened.push(chatResource);
	}
}

class TestHostService extends mock<IHostService>() {

	constructor(override readonly onDidChangeFocus: Event<boolean> = Event.None, override readonly onDidChangeActiveWindow: Event<number> = Event.None) {
		super();
	}
	override readonly onDidChangeFullScreen = Event.None;
	readonly toasts: IToastOptions[] = [];
	readonly focusModes: (FocusMode | undefined)[] = [];
	readonly attention = new Set<string>();
	lastNotification: IWindowFocusOptions | undefined;
	acknowledgedEvent: string | undefined;
	override hasFocus = false;
	toastResult: IToastResult = { supported: true, clicked: false };

	override async focus(_targetWindow: Window, options?: IWindowFocusOptions): Promise<void> {
		this.focusModes.push(options?.mode);
		if (options?.notifyKey) {
			this.attention.add(options.notifyKey);
			this.lastNotification = options;
		}
	}

	override async clearWindowAttention(keys: readonly string[], _through?: number, eventId?: string): Promise<void> {
		this.acknowledgedEvent = eventId;
		for (const key of keys) {
			this.attention.delete(key);
		}
	}

	override async hadLastFocus(): Promise<boolean> {
		return true;
	}

	override async showToast(options: IToastOptions, _token: CancellationToken): Promise<IToastResult> {
		this.toasts.push(options);
		return this.toastResult;
	}
}

class TestChatService extends mock<IChatService>() {
	model: IChatModel | undefined;
	override readonly chatModels = observableValue<readonly IChatModel[]>('chatModels', []);

	override getSession(_resource: URI): IChatModel | undefined {
		return this.model;
	}
}

class TestChatWidgetService extends mock<IChatWidgetService>() {
	override getWidgetBySessionResource(_resource: URI) {
		return undefined;
	}
}

function chatDefaults() {
	return { interactivity: constObservable(ChatInteractivity.Full), updatedAt: constObservable<Date | undefined>(undefined) };
}

function createSession(id: string, initialStatus: SessionStatus, workspaceLabel = 'vscode'): { session: ISession; status: ReturnType<typeof observableValue<SessionStatus>> } {
	const status = observableValue<SessionStatus>(`status-${id}`, initialStatus);
	const session = new class extends mock<ISession>() {
		override readonly sessionId = id;
		override readonly resource = URI.parse(`test:///${id}`);
		override readonly title = observableValue(`title-${id}`, `Fix ${id}`);
		override readonly status = status;
		override readonly updatedAt = constObservable(new Date(0));
		override readonly chats = constObservable<readonly IChat[]>([]);
		override readonly workspace = observableValue<ISessionWorkspace | undefined>(`workspace-${id}`, new class extends mock<ISessionWorkspace>() {
			override readonly label = workspaceLabel;
		});
	};
	return { session, status };
}

function comparisonService(...sessions: ISession[]): ISessionComparisonService {
	const comparison = upcastPartial<ISessionComparison>({ id: 'comparison', participants: sessions.map(session => upcastPartial<ISessionComparisonParticipant>({ sessionResource: session.resource })) });
	const resources = new Set(sessions.map(session => session.resource.toString()));
	return new class extends mock<ISessionComparisonService>() {
		override readonly comparisons = constObservable<readonly ISessionComparison[]>([comparison]);
		override getComparisonForSession(resource: URI): ISessionComparison | undefined {
			return resources.has(resource.toString()) ? comparison : undefined;
		}
	};
}

suite('SessionsWindowNotifier', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestSessionsWindowNotifier extends SessionsWindowNotifier {
		protected override _getCompletedNotificationDelay(): number {
			return 0;
		}

		protected override _getBackgroundNotificationDelay(): number {
			return 0;
		}
	}

	function createNotifier(
		session: ISession,
		configuration: Record<string, ChatNotificationMode>,
		comparisons = comparisonService(),
		focusedHost?: IFocusedSessionHostService,
	) {
		const management = new TestSessionsManagementService([session]);
		const sessions = new TestSessionsService();
		const focus = store.add(new Emitter<boolean>());
		const activeWindow = store.add(new Emitter<number>());
		const host = new TestHostService(focus.event, activeWindow.event);
		const chat = new TestChatService();
		const widgets = new TestChatWidgetService();
		const configurationService = new TestConfigurationService(configuration);
		const notifier = store.add(new TestSessionsWindowNotifier(
			management,
			sessions,
			focusedHost ?? focusedSessionHostServiceOf(sessions.activeSession),
			host,
			configurationService,
			chat,
			widgets,
			comparisons,
			new NullLogService(),
		));
		store.add(management);
		return { notifier, sessions, host, focus, activeWindow, configurationService };
	}

	/**
	 * Drains the chained zero-delay timers a notification passes through: the
	 * completed-status debounce and the background-window delay.
	 */
	async function flushNotifications(): Promise<void> {
		await timeout(0);
		await timeout(0);
		await timeout(0);
	}

	test('acknowledges only the selected chat on window focus and selection without widget focus', () => {
		const { session } = createSession('parent', SessionStatus.InProgress);
		const { sessions, host, focus } = createNotifier(session, {});
		const show = (fragment: string) => sessions.activeSession.set(upcastPartial<ITestSessionWithChat>({
			activeChat: constObservable(upcastPartial<IChat>({ resource: session.resource.with({ fragment }) })),
		}), undefined);
		for (const chat of ['first', 'second', 'inactive']) {
			host.attention.add(`chat-session:test:/parent#${chat}:idle`);
		}
		show('first');
		const background = [...host.attention];
		host.hasFocus = true;
		focus.fire(true);
		const focused = [...host.attention];
		show('second');
		assert.deepStrictEqual({ background, focused, selected: [...host.attention] }, {
			background: ['chat-session:test:/parent#first:idle', 'chat-session:test:/parent#second:idle', 'chat-session:test:/parent#inactive:idle'],
			focused: ['chat-session:test:/parent#second:idle', 'chat-session:test:/parent#inactive:idle'],
			selected: ['chat-session:test:/parent#inactive:idle'],
		});
	});

	test('returning from a floating editor acknowledges the unchanged focused host', () => {
		const { session } = createSession('parent', SessionStatus.InProgress);
		const { sessions, host, focus, activeWindow } = createNotifier(session, {});
		host.hasFocus = true;
		focus.fire(true);
		activeWindow.fire(mainWindow.vscodeWindowId + 1);
		host.attention.add('chat-session:test:/parent:idle');
		sessions.activeSession.set(upcastPartial<ITestSessionWithChat>({ activeChat: constObservable(upcastPartial<IChat>({ resource: session.resource })) }), undefined);
		const floating = [...host.attention];
		activeWindow.fire(mainWindow.vscodeWindowId);
		assert.deepStrictEqual([floating, [...host.attention]], [['chat-session:test:/parent:idle'], []]);
	});

	test('does not acknowledge the previous window while the newly focused host is loading', () => {
		const { session } = createSession('parent', SessionStatus.InProgress);
		const windowHost = (fragment: string) => focusedSessionHostServiceOf(constObservable({
			session, chat: upcastPartial<IChat>({ resource: session.resource.with({ fragment }) }),
		})).getFocusedHost();
		const previous = { ...windowHost('previous'), windowId: constObservable(mainWindow.vscodeWindowId + 1) };
		const current = windowHost('current');
		const focusedHost = observableValue<typeof current>('focusedHost', previous);
		const { host, focus } = createNotifier(session, {}, comparisonService(), upcastPartial<IFocusedSessionHostService>({
			focusedHost, getFocusedHost: () => focusedHost.get(),
		}));
		host.attention.add('chat-session:test:/parent#previous:idle');
		host.attention.add('chat-session:test:/parent#current:idle');
		host.hasFocus = true;
		focus.fire(true);
		focusedHost.set(current, undefined);
		assert.deepStrictEqual([...host.attention], ['chat-session:test:/parent#previous:idle']);
	});

	test('a peer outside a comparison keeps its own attention until that peer is viewed', async () => {
		const { session, status } = createSession('parent', SessionStatus.InProgress);
		const main = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource, status: constObservable(SessionStatus.InProgress) });
		const peerStatus = observableValue('peerStatus', SessionStatus.InProgress);
		const peer = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource.with({ fragment: 'peer' }), status: peerStatus, title: session.title, workspace: session.workspace });
		const { host, sessions, focus } = createNotifier(upcastPartial<ISession>({ ...session, chats: constObservable([main, peer]) }), {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
		});
		transaction(tx => {
			peerStatus.set(SessionStatus.NeedsInput, tx);
			status.set(SessionStatus.NeedsInput, tx);
		});
		await flushNotifications();
		const activeChat = observableValue('activeChat', main);
		sessions.activeSession.set(upcastPartial<ITestSessionWithChat>({ activeChat }), undefined);
		host.hasFocus = true;
		focus.fire(true);
		const viewingMain = [...host.attention];
		activeChat.set(peer, undefined);
		assert.deepStrictEqual({ viewingMain, viewingPeer: [...host.attention] }, {
			viewingMain: ['chat-session:test:/parent#peer:needsInput'], viewingPeer: [],
		});
	});

	test('ignores tool and hidden workers and starts tracking a peer when it becomes visible', async () => {
		const { session, status } = createSession('parent', SessionStatus.InProgress);
		const workerStatus = observableValue('worker', SessionStatus.InProgress);
		const interactivity = observableValue('interactivity', ChatInteractivity.Hidden);
		const main = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource, status });
		const worker = { ...chatDefaults(), status: workerStatus, title: session.title, workspace: session.workspace };
		const tool = upcastPartial<IChat>({ ...worker, resource: session.resource.with({ fragment: 'tool' }), origin: { kind: ChatOriginKind.Tool } });
		const peer = upcastPartial<IChat>({ ...worker, resource: session.resource.with({ fragment: 'peer' }), interactivity });
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, chats: constObservable([main, tool, peer]) }), {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
		});
		workerStatus.set(SessionStatus.Completed, undefined);
		await flushNotifications();
		interactivity.set(ChatInteractivity.Full, undefined);
		workerStatus.set(SessionStatus.InProgress, undefined);
		workerStatus.set(SessionStatus.Completed, undefined);
		await flushNotifications();
		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), ['chat-session:test:/parent#peer:idle']);
	});

	test('a newly hydrated peer inherits a simultaneous input transition but not restored history', async () => {
		const setup = (initial: SessionStatus, peerFirst: boolean) => {
			const { session, status } = createSession('parent', initial);
			const main = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource, status: constObservable(SessionStatus.InProgress) });
			const peer = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource.with({ fragment: 'peer' }), status: constObservable(SessionStatus.NeedsInput), title: session.title, workspace: session.workspace });
			const chats = observableValue<readonly IChat[]>('chats', [main]);
			const { host } = createNotifier(upcastPartial<ISession>({ ...session, chats, observePendingInput: resource => constObservable(resource.fragment === 'peer' ? { id: 'entry', eventId: 'approval' } : null) }), {
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
			});
			transaction(tx => {
				if (peerFirst) {
					chats.set([main, peer], tx);
				}
				status.set(SessionStatus.NeedsInput, tx);
				if (!peerFirst) {
					chats.set([main, peer], tx);
				}
			});
			return host;
		};
		const live = setup(SessionStatus.InProgress, false);
		const peerFirst = setup(SessionStatus.InProgress, true);
		const restored = setup(SessionStatus.NeedsInput, false);
		await flushNotifications();
		const events = (host: TestHostService) => host.toasts.map(toast => [toast.dedupeKey, host.lastNotification?.notifyEventId]);
		const expected = [['chat-session:test:/parent#peer:needsInput', 'approval']];
		assert.deepStrictEqual([events(live), events(peerFirst), events(restored)], [expected, expected, []]);
	});

	test('hydrating a completed main chat while a peer is running does not invent a completion', async () => {
		const { session } = createSession('parent', SessionStatus.InProgress);
		const main = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource, status: constObservable(SessionStatus.Completed), title: session.title, workspace: session.workspace });
		const peerStatus = observableValue('peer', SessionStatus.InProgress);
		const peer = upcastPartial<IChat>({ ...main, resource: session.resource.with({ fragment: 'peer' }), status: peerStatus });
		const chats = observableValue<readonly IChat[]>('chats', [main]);
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, chats }), {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
		});
		chats.set([main, peer], undefined);
		await flushNotifications();
		peerStatus.set(SessionStatus.Completed, undefined);
		await flushNotifications();
		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), ['chat-session:test:/parent#peer:idle']);
	});

	test('keeps the completion revision and local transition time when a peer is added', async () => {
		const { session, status } = createSession('parent', SessionStatus.InProgress);
		const updatedAt = observableValue('updatedAt', new Date(10));
		const main = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource, status, updatedAt, title: session.title, workspace: session.workspace });
		const peer = upcastPartial<IChat>({ ...chatDefaults(), resource: session.resource.with({ fragment: 'peer' }), status: constObservable(SessionStatus.InProgress) });
		const chats = observableValue<readonly IChat[]>('chats', [main]);
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, chats, updatedAt, getCompletionEventId: revision => `revision:${revision}` }), {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
		});
		const before = Date.now();
		transaction(tx => {
			updatedAt.set(new Date(20), tx);
			status.set(SessionStatus.Completed, tx);
		});
		const after = Date.now();
		chats.set([main, peer], undefined);
		await flushNotifications();
		const notification = host.lastNotification;
		const time = notification?.notifyTimestamp;
		assert.deepStrictEqual([notification?.notifyKey, notification?.notifyEventId, time !== undefined && time >= before && time <= after],
			['chat-session:test:/parent:idle', 'revision:20', true]);
	});

	test('a provider without shared revisions uses the local operation interval, not updatedAt', async () => {
		const { session, status } = createSession('cloud', SessionStatus.InProgress);
		const updatedAt = observableValue('updatedAt', new Date(10));
		const before = Date.now();
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, updatedAt }), {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
		});
		updatedAt.set(new Date(20), undefined);
		status.set(SessionStatus.Completed, undefined);
		const after = Date.now();
		await flushNotifications();
		const { notifySince, notifyTimestamp, notifyEventId } = host.lastNotification!;
		assert.deepStrictEqual([notifyEventId, notifySince !== undefined && notifyTimestamp !== undefined && before <= notifySince && notifySince <= notifyTimestamp && notifyTimestamp <= after], [undefined, true]);
	});

	test('a transport error does not resolve a pending approval', async () => {
		const { session, status } = createSession('remote', SessionStatus.InProgress);
		const remoteConnectionStatus = observableValue<SessionRemoteConnectionStatus>('connection', { kind: 'connected' });
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, remoteConnectionStatus }), {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
		});
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		transaction(tx => {
			remoteConnectionStatus.set({ kind: 'incompatible' }, tx);
			status.set(SessionStatus.Error, tx);
		});
		const offline = [...host.attention];
		transaction(tx => {
			remoteConnectionStatus.set({ kind: 'connected' }, tx);
			status.set(SessionStatus.InProgress, tx);
		});
		assert.deepStrictEqual({ offline, resolved: [...host.attention] }, { offline: ['chat-session:test:/remote:needsInput'], resolved: [] });
	});

	test('switches pending prompts without an intervening status or revision change', async () => {
		const { session, status } = createSession('remote', SessionStatus.InProgress);
		const input = observableValue('pending', { id: 'queue', eventId: 'question-1' });
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, observePendingInput: () => input }), {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
		});
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		const first = host.lastNotification?.notifyEventId;
		input.set({ id: 'queue', eventId: 'question-1' }, undefined);
		await flushNotifications();
		input.set({ id: 'queue', eventId: 'question-2' }, undefined);
		await flushNotifications();
		const resolved = host.acknowledgedEvent;
		status.set(SessionStatus.InProgress, undefined);
		assert.deepStrictEqual([host.toasts.length, first, resolved, host.lastNotification?.notifyEventId, host.acknowledgedEvent],
			[2, 'question-1', 'question-1', 'question-2', 'question-2']);
	});

	test('reconnect retries interrupted prompts but not dispatched or intentionally suppressed ones', async () => {
		const { session, status } = createSession('remote', SessionStatus.InProgress);
		const remoteConnectionStatus = observableValue<SessionRemoteConnectionStatus>('connection', { kind: 'connected' });
		const input = observableValue<ISessionPendingInput | undefined>('input', undefined);
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, remoteConnectionStatus, observePendingInput: () => input }), {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
		});
		const reconnect = async () => {
			transaction(tx => {
				remoteConnectionStatus.set({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown }, tx);
				status.set(SessionStatus.Error, tx);
			});
			await flushNotifications();
			transaction(tx => {
				remoteConnectionStatus.set({ kind: 'connected' }, tx);
				status.set(SessionStatus.NeedsInput, tx);
			});
			await flushNotifications();
		};
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		await reconnect();
		input.set({ id: 'queue', eventId: 'first' }, undefined);
		await flushNotifications();
		await reconnect();
		host.hasFocus = true;
		input.set({ id: 'queue', eventId: 'second' }, undefined);
		host.hasFocus = false;
		await reconnect();
		input.set({ id: 'queue', eventId: 'third' }, undefined);
		await reconnect();
		assert.deepStrictEqual([host.toasts.length, host.lastNotification?.notifyEventId, host.acknowledgedEvent], [2, 'third', 'first']);
	});

	test('a cold catalog prompt is acknowledged only while the visited chat is still shown', () => {
		const { session, status } = createSession('remote', SessionStatus.NeedsInput);
		const input = observableValue<ISessionPendingInput | undefined>('pending', undefined);
		const waiting = upcastPartial<ITestSessionWithChat>({
			...session, activeChat: constObservable(upcastPartial<IChat>({ resource: session.resource, status })),
			observePendingInput: () => input,
		});
		const { host, sessions, focus } = createNotifier(waiting, {});
		sessions.activeSession.set(waiting, undefined);
		host.hasFocus = true;
		focus.fire(true);
		sessions.activeSession.set(undefined, undefined);
		input.set({ id: 'queue', eventId: 'old' }, undefined);
		const hidden = host.acknowledgedEvent;
		input.set(undefined, undefined);
		sessions.activeSession.set(waiting, undefined);
		input.set({ id: 'queue', eventId: 'plan' }, undefined);
		assert.deepStrictEqual([host.toasts.length, hidden, host.acknowledgedEvent], [0, undefined, 'plan']);
	});

	test('disabled confirmations do not subscribe to blocked catalog sessions', async () => {
		const { session, status } = createSession('off', SessionStatus.NeedsInput);
		let lookups = 0;
		const { host } = createNotifier(upcastPartial<ISession>({
			...session,
			observePendingInput: () => {
				lookups++;
				return constObservable(null);
			},
		}), { [ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Off });
		status.set(SessionStatus.InProgress, undefined);
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		assert.deepStrictEqual([lookups, host.toasts.length], [0, 0]);
	});

	test('turning confirmations off releases the catalog when the dispatched prompt is replaced', async () => {
		const { session, status } = createSession('disable', SessionStatus.InProgress);
		const changes = store.add(new Emitter<void>());
		let current = { id: 'first', eventId: 'one' };
		const input = observableFromEvent(changes.event, () => current);
		const setting = ChatConfiguration.NotifyWindowOnConfirmation;
		const { host, configurationService } = createNotifier(upcastPartial<ISession>({ ...session, observePendingInput: () => input }), {
			[setting]: ChatNotificationMode.Always,
		});
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		await configurationService.setUserConfiguration(setting, ChatNotificationMode.Off);
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === setting }));
		const retained = changes.hasListeners();
		current = { id: 'second', eventId: 'two' };
		changes.fire();
		await flushNotifications();
		assert.deepStrictEqual([retained, changes.hasListeners(), host.acknowledgedEvent, host.toasts.length], [true, false, 'one', 1]);
	});

	test('a catalog visit acknowledges the displayed completion revision', () => {
		const { session, status } = createSession('visited', SessionStatus.Completed);
		const completed = upcastPartial<ITestSessionWithChat>({
			...session,
			activeChat: constObservable(upcastPartial<IChat>({ resource: session.resource, status, updatedAt: constObservable(new Date(123)) })),
			getCompletionEventId: revision => `revision:${revision}`,
		});
		const { host, sessions, focus } = createNotifier(completed, {});
		sessions.activeSession.set(completed, undefined);
		host.hasFocus = true;
		focus.fire(true);
		assert.deepStrictEqual([host.toasts.length, host.acknowledgedEvent], [0, 'revision:123']);
	});

	test('a queue entry reused after removal notifies again even if status stays blocked', async () => {
		const { session, status } = createSession('reuse', SessionStatus.InProgress);
		const input = observableValue<ISessionPendingInput | null>('pending', { id: 'queue' });
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, observePendingInput: () => input }), {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Always,
		});
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		input.set(null, undefined);
		input.set({ id: 'queue' }, undefined);
		await flushNotifications();
		assert.deepStrictEqual([host.toasts.length, host.lastNotification?.notifyEventId], [2, undefined]);
	});

	test('a failed input lookup still notifies and clears anonymous attention on resolution', async () => {
		const { session, status } = createSession('remote', SessionStatus.InProgress);
		const { host } = createNotifier(upcastPartial<ISession>({
			...session,
			observePendingInput: () => constObservable(new Error('Subscription unavailable')),
		}), { [ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused });
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		const pending = [...host.attention];
		status.set(SessionStatus.InProgress, undefined);
		assert.deepStrictEqual([host.toasts.length, pending, [...host.attention]], [1, ['chat-session:test:/remote:needsInput'], []]);
	});

	test('a canceled input lookup neither notifies nor acknowledges input in another window', async () => {
		const { session, status } = createSession('remote', SessionStatus.InProgress);
		const pending = observableValue<ISessionPendingInput | undefined>('pending', undefined);
		const { host } = createNotifier(upcastPartial<ISession>({
			...session, observePendingInput: () => pending,
		}), { [ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused });
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		host.attention.add('chat-session:test:/remote:needsInput');
		status.set(SessionStatus.InProgress, undefined);
		pending.set({ id: 'old', eventId: 'old' }, undefined);
		await flushNotifications();
		assert.deepStrictEqual({ toasts: host.toasts, attention: [...host.attention] }, {
			toasts: [], attention: ['chat-session:test:/remote:needsInput'],
		});
	});

	test('uses confirmation setting and local time for needs-input transitions on a slow host', async () => {
		const { session, status } = createSession('needs-input', SessionStatus.InProgress);
		const updatedAt = observableValue('updatedAt', new Date(10));
		const { host } = createNotifier(upcastPartial<ISession>({ ...session, updatedAt, observePendingInput: () => constObservable(null) }), {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
		});

		updatedAt.set(new Date(20), undefined);
		const before = Date.now();
		status.set(SessionStatus.NeedsInput, undefined);
		const after = Date.now();
		await flushNotifications();

		const timestamp = host.lastNotification?.notifyTimestamp;
		assert.ok(timestamp !== undefined && timestamp >= before && timestamp <= after);
		assert.deepStrictEqual({
			toasts: host.toasts,
			focusModes: host.focusModes,
			attention: [...host.attention],
		}, {
			toasts: [{
				title: 'Session: Fix needs-input',
				body: 'Needs input in vscode.',
				actions: ['Open Session'],
				dedupeKey: 'chat-session:test:/needs-input:needsInput',
			}],
			focusModes: [FocusMode.Notify],
			attention: ['chat-session:test:/needs-input:needsInput'],
		});

		status.set(SessionStatus.InProgress, undefined);
		assert.deepStrictEqual([...host.attention], []);
	});

	test('uses response setting for completed and failed transitions', async () => {
		const { session, status } = createSession('finished', SessionStatus.InProgress);
		const { host } = createNotifier(session, {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
		});
		host.hasFocus = true;

		status.set(SessionStatus.Completed, undefined);
		await flushNotifications();
		status.set(SessionStatus.InProgress, undefined);
		status.set(SessionStatus.Error, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts.map(toast => toast.body), [
			'Completed in vscode.',
			'Failed in vscode.',
		]);
	});

	test('does not notify for initial or duplicate state and respects focus', async () => {
		const { session, status } = createSession('quiet', SessionStatus.NeedsInput);
		const { host } = createNotifier(session, {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
		});
		host.hasFocus = true;

		status.set(SessionStatus.InProgress, undefined);
		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts, []);
	});

	test('opens the exact session when the toast is activated', async () => {
		const { session, status } = createSession('open-me', SessionStatus.InProgress);
		const { sessions, host } = createNotifier(session, {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
		});
		host.toastResult = { supported: true, clicked: true };

		status.set(SessionStatus.Completed, undefined);
		await flushNotifications();

		assert.deepStrictEqual({
			opened: sessions.opened.map(resource => resource.toString()),
			attention: [...host.attention],
			focusModes: host.focusModes,
		}, {
			opened: ['test:/open-me'],
			attention: [],
			focusModes: [FocusMode.Notify, FocusMode.Force],
		});
	});

	test('debounces completion notifications until the session stays completed', async () => {
		const { session, status } = createSession('debounced', SessionStatus.InProgress);
		const { host } = createNotifier(session, {
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
		});

		status.set(SessionStatus.Completed, undefined);
		status.set(SessionStatus.InProgress, undefined);
		await flushNotifications();
		status.set(SessionStatus.Completed, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts.map(toast => toast.body), [
			'Completed in vscode.',
		]);
	});

	test('notifies for a question waiting in an inactive visible pane while the window is focused', async () => {
		const active = createSession('active', SessionStatus.InProgress);
		const waiting = createSession('waiting', SessionStatus.InProgress);
		const management = new TestSessionsManagementService([waiting.session]);
		const sessions = new TestSessionsService();
		sessions.activeSession.set(active.session as ITestSessionWithChat, undefined);
		sessions.gridShown.set([active.session as ITestSessionWithChat, waiting.session as ITestSessionWithChat], undefined);
		const host = new TestHostService();
		host.hasFocus = true;
		const chat = new TestChatService();
		chat.model = new class extends mock<IChatModel>() {
			override readonly requestNeedsInput = observableValue('requestNeedsInput', { title: 'Fix waiting' });
		};
		store.add(new TestSessionsWindowNotifier(
			management,
			sessions,
			focusedSessionHostServiceOf(sessions.activeSession),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
			}),
			chat,
			new TestChatWidgetService(),
			comparisonService(active.session, waiting.session),
			new NullLogService(),
		));
		store.add(management);

		waiting.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();

		assert.deepStrictEqual({
			toasts: host.toasts.map(toast => toast.dedupeKey),
			focusModes: host.focusModes,
		}, {
			toasts: ['chat-session:test:/waiting:needsInput'],
			focusModes: [],
		});
	});

	test('notifies and opens each inactive nested attempt without relying on parent status changes', async () => {
		const base = createSession('parent', SessionStatus.InProgress);
		const chats = ['active', 'waiting-one', 'waiting-two'].map(id => ({
			...chatDefaults(),
			resource: URI.parse(`test:/parent#${id}`),
			status: observableValue(id, SessionStatus.InProgress),
			title: constObservable(id),
			workspace: base.session.workspace,
		}));
		const parent = upcastPartial<ISession>({ resource: base.session.resource, sessionId: 'parent', status: base.status, chats: constObservable(chats.map(chat => upcastPartial<IChat>(chat))) });
		const management = store.add(new TestSessionsManagementService([parent]));
		const sessions = new TestSessionsService();
		const panes = chats.map(chat => upcastPartial<ITestSessionWithChat>({ resource: parent.resource, sessionId: parent.sessionId, activeChat: constObservable(upcastPartial<IChat>(chat)) }));
		sessions.activeSession.set(panes[0], undefined);
		sessions.gridShown.set(panes, undefined);
		const comparison = upcastPartial<ISessionComparison>({
			id: 'comparison', sessionResource: parent.resource,
			participants: chats.map(chat => upcastPartial<ISessionComparison['participants'][number]>({ sessionResource: parent.resource, chatResource: chat.resource })),
		});
		const host = new TestHostService();
		host.hasFocus = true;
		host.toastResult = { supported: true, clicked: true };
		const chatService = new TestChatService();
		chatService.model = upcastPartial<IChatModel>({ requestNeedsInput: constObservable({ title: 'Question' }) });
		store.add(new TestSessionsWindowNotifier(
			management, sessions, focusedSessionHostServiceOf(sessions.activeSession), host,
			new TestConfigurationService({ [ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused }),
			chatService, new TestChatWidgetService(),
			new class extends mock<ISessionComparisonService>() {
				override readonly comparisons = constObservable([comparison]);
				override getComparisonForSession(): ISessionComparison { return comparison; }
			}(),
			new NullLogService(),
		));
		for (const chat of chats.slice(1)) {
			chat.status.set(SessionStatus.NeedsInput, undefined);
			await flushNotifications();
		}
		chats[0].status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		assert.deepStrictEqual({
			toasts: host.toasts.map(toast => toast.dedupeKey),
			opened: sessions.opened.map(resource => resource.toString()),
			parentStatus: base.status.get(),
		}, {
			toasts: ['chat-session:test:/parent#waiting-one:needsInput', 'chat-session:test:/parent#waiting-two:needsInput'],
			opened: ['test:/parent#waiting-one', 'test:/parent#waiting-two'],
			parentStatus: SessionStatus.InProgress,
		});
	});

	for (const existingPeer of [true, false]) {
		test(`notifies ordinary peers ${existingPeer ? 'already present when a comparison arrives' : 'added after comparison tracking starts'}`, async () => {
			const base = createSession('parent', SessionStatus.InProgress);
			const attempt = upcastPartial<IChat>({
				...chatDefaults(),
				resource: URI.parse('test:/parent#attempt'), status: constObservable(SessionStatus.InProgress),
			});
			const peerStatus = observableValue('peerStatus', SessionStatus.InProgress);
			const peer = upcastPartial<IChat>({
				...chatDefaults(),
				resource: URI.parse('test:/parent#peer'), status: peerStatus,
				title: constObservable('Ordinary peer'), workspace: base.session.workspace,
			});
			const chats = observableValue<readonly IChat[]>('chats', existingPeer ? [attempt, peer] : [attempt]);
			const parent = upcastPartial<ISession>({ ...base.session, chats });
			const comparison = upcastPartial<ISessionComparison>({
				id: 'comparison',
				participants: [upcastPartial<ISessionComparison['participants'][number]>({ id: 'attempt', sessionResource: parent.resource, chatResource: attempt.resource })],
			});
			const comparisons = observableValue<readonly ISessionComparison[]>('comparisons', existingPeer ? [] : [comparison]);
			const { host, sessions } = createNotifier(parent, {
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
				[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
			}, new class extends mock<ISessionComparisonService>() {
				override readonly comparisons = comparisons;
				override getComparisonForSession(): ISessionComparison | undefined { return comparisons.get()[0]; }
			}());
			host.toastResult = { supported: true, clicked: true };
			transaction(tx => {
				comparisons.set([comparison], tx);
				chats.set([attempt, peer], tx);
			});
			for (const status of [SessionStatus.NeedsInput, SessionStatus.Error, SessionStatus.Completed]) {
				transaction(tx => {
					peerStatus.set(status, tx);
					base.status.set(status, tx);
				});
				await flushNotifications();
			}
			const notified = host.toasts.map(toast => ({ body: toast.body, dedupeKey: toast.dedupeKey }));
			host.hasFocus = true;
			const panes = [attempt, peer].map(chat => upcastPartial<ITestSessionWithChat>({
				sessionId: parent.sessionId, resource: parent.resource, activeChat: constObservable(chat),
			}));
			sessions.gridShown.set(panes, undefined);
			sessions.activeSession.set(panes[0], undefined);
			peerStatus.set(SessionStatus.NeedsInput, undefined);
			await flushNotifications();
			const afterFocus = host.toasts.length;
			host.hasFocus = false;
			chats.set([attempt], undefined);
			peerStatus.set(SessionStatus.Error, undefined);
			await flushNotifications();
			assert.deepStrictEqual({
				notified,
				opened: sessions.opened.map(resource => resource.toString()),
				afterFocus,
				afterRemoval: host.toasts.length,
			}, {
				notified: [
					{ body: 'Needs input in vscode.', dedupeKey: 'chat-session:test:/parent#peer:needsInput' },
					{ body: 'Failed in vscode.', dedupeKey: 'chat-session:test:/parent#peer:idle' },
					{ body: 'Completed in vscode.', dedupeKey: 'chat-session:test:/parent#peer:idle' },
				],
				opened: Array(3).fill('test:/parent#peer'),
				afterFocus: 3,
				afterRemoval: 3,
			});
		});
	}

	test('preserves aggregate notifications until comparison chats are available and suppresses queued duplicates', async () => {
		const base = createSession('unhydrated', SessionStatus.InProgress);
		const chats = observableValue<readonly IChat[]>('chats', []);
		const session = upcastPartial<ISession>({ ...base.session, chats });
		const chatResource = session.resource.with({ fragment: 'attempt' });
		const comparison = upcastPartial<ISessionComparison>({
			id: 'comparison',
			participants: [upcastPartial<ISessionComparison['participants'][number]>({ id: 'attempt', sessionResource: session.resource, chatResource })],
		});
		const { host } = createNotifier(session, {
			[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
			[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.WindowNotFocused,
		}, new class extends mock<ISessionComparisonService>() {
			override readonly comparisons = constObservable([comparison]);
			override getComparisonForSession(): ISessionComparison { return comparison; }
		}());
		base.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		base.status.set(SessionStatus.Completed, undefined);
		chats.set([upcastPartial<IChat>({ ...chatDefaults(), resource: chatResource, status: constObservable(SessionStatus.Completed) })], undefined);
		await flushNotifications();
		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), ['chat-session:test:/unhydrated:needsInput']);
	});

	test('does not notify an inactive ordinary pane while the window is focused', async () => {
		const active = createSession('ordinary-active', SessionStatus.InProgress);
		const waiting = createSession('ordinary-waiting', SessionStatus.InProgress);
		const management = new TestSessionsManagementService([waiting.session]);
		const sessions = new TestSessionsService();
		sessions.activeSession.set(active.session as ITestSessionWithChat, undefined);
		sessions.gridShown.set([active.session as ITestSessionWithChat, waiting.session as ITestSessionWithChat], undefined);
		const host = new TestHostService();
		host.hasFocus = true;
		const chat = new TestChatService();
		chat.model = new class extends mock<IChatModel>() {
			override readonly requestNeedsInput = observableValue('requestNeedsInput', { title: 'Fix waiting' });
		};
		store.add(new TestSessionsWindowNotifier(
			management,
			sessions,
			focusedSessionHostServiceOf(sessions.activeSession),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
			}),
			chat,
			new TestChatWidgetService(),
			comparisonService(),
			new NullLogService(),
		));
		store.add(management);

		waiting.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts, []);
	});

	test('does not notify an inactive pane of an archived comparison while the window is focused', async () => {
		const active = createSession('archived-active', SessionStatus.InProgress);
		const waiting = createSession('archived-waiting', SessionStatus.InProgress);
		const management = new TestSessionsManagementService([waiting.session]);
		const sessions = new TestSessionsService();
		sessions.activeSession.set(active.session as ITestSessionWithChat, undefined);
		sessions.gridShown.set([active.session as ITestSessionWithChat, waiting.session as ITestSessionWithChat], undefined);
		const host = new TestHostService();
		host.hasFocus = true;
		const chat = new TestChatService();
		chat.model = new class extends mock<IChatModel>() {
			override readonly requestNeedsInput = observableValue('requestNeedsInput', { title: 'Fix waiting' });
		};
		store.add(new TestSessionsWindowNotifier(
			management,
			sessions,
			focusedSessionHostServiceOf(sessions.activeSession),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
			}),
			chat,
			new TestChatWidgetService(),
			new class extends mock<ISessionComparisonService>() {
				override readonly comparisons = constObservable<readonly ISessionComparison[]>([]);
				override getComparisonForSession(): ISessionComparison | undefined {
					return upcastPartial<ISessionComparison>({ id: 'comparison', archivedAt: 1, participants: [] });
				}
			},
			new NullLogService(),
		));
		store.add(management);

		waiting.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts, []);
	});

	test('falls back to session status when a live model misses its needs-input state', async () => {
		const { session, status } = createSession('missing-model-state', SessionStatus.InProgress);
		const management = new TestSessionsManagementService([session]);
		const sessions = new TestSessionsService();
		const host = new TestHostService();
		const chat = new TestChatService();
		chat.model = new class extends mock<IChatModel>() {
			override readonly requestNeedsInput = observableValue('requestNeedsInput', undefined);
		};
		store.add(new TestSessionsWindowNotifier(
			management,
			sessions,
			focusedSessionHostServiceOf(sessions.activeSession),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused,
			}),
			chat,
			new TestChatWidgetService(),
			comparisonService(),
			new NullLogService(),
		));
		store.add(management);

		status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), [
			'chat-session:test:/missing-model-state:needsInput',
		]);
	});

	test('tracks ordinary chats alongside participants and restores aggregate fallback for archived comparisons', async () => {
		const base = createSession('parent', SessionStatus.InProgress);
		const makeChat = (id: string) => ({
			...chatDefaults(),
			resource: base.session.resource.with({ fragment: id }), status: observableValue(id, SessionStatus.InProgress),
			title: constObservable(id), workspace: base.session.workspace,
		});
		const participant = makeChat('attempt');
		const ordinary = makeChat('ordinary');
		const added = makeChat('added');
		const chats = observableValue<readonly IChat[]>('chats', [upcastPartial<IChat>(participant), upcastPartial<IChat>(ordinary)]);
		const parent = upcastPartial<ISession>({ ...base.session, resource: base.session.resource, sessionId: 'parent', status: base.status, title: base.session.title, workspace: base.session.workspace, chats });
		const comparison = upcastPartial<ISessionComparison>({
			id: 'comparison', participants: [upcastPartial<ISessionComparisonParticipant>({ sessionResource: parent.resource, chatResource: participant.resource })],
		});
		const comparisons = observableValue<readonly ISessionComparison[]>('comparisons', [comparison]);
		const host = new TestHostService();
		const sessions = new TestSessionsService();
		host.toastResult = { supported: true, clicked: true };
		store.add(new TestSessionsWindowNotifier(
			store.add(new TestSessionsManagementService([parent])), sessions, focusedSessionHostServiceOf(sessions.activeSession), host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Always,
				[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
			}), new TestChatService(), new TestChatWidgetService(),
			new class extends mock<ISessionComparisonService>() { override readonly comparisons = comparisons; }(),
			new NullLogService(),
		));
		chats.set([...chats.get(), upcastPartial<IChat>(added)], undefined);
		for (const chat of [ordinary, added]) {
			for (const status of [SessionStatus.NeedsInput, SessionStatus.Error, SessionStatus.Completed]) {
				chat.status.set(status, undefined);
				await flushNotifications();
			}
		}
		comparisons.set([{ ...comparison, archivedAt: 1 }], undefined);
		base.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		assert.deepStrictEqual(sessions.opened.map(resource => resource.toString()), [
			...Array(3).fill(ordinary.resource.toString()), ...Array(3).fill(added.resource.toString()), parent.resource.toString(),
		]);
	});

	test('notifies exact participants sharing a comparison even when an owner prefers another comparison', async () => {
		const active = createSession('active', SessionStatus.InProgress);
		const waiting = createSession('destination', SessionStatus.InProgress);
		const activeChat = upcastPartial<IChat>({ resource: active.session.resource });
		const waitingChat = upcastPartial<IChat>({ ...chatDefaults(), resource: waiting.session.resource.with({ fragment: 'moved' }), status: waiting.status, title: waiting.session.title, workspace: waiting.session.workspace });
		const parent = upcastPartial<ISession>({ resource: waiting.session.resource, sessionId: 'destination', chats: constObservable([waitingChat]), status: constObservable(SessionStatus.InProgress) });
		const a = upcastPartial<ISessionComparison>({
			id: 'a', participants: [
				upcastPartial<ISessionComparisonParticipant>({ sessionResource: active.session.resource, chatResource: activeChat.resource }),
				upcastPartial<ISessionComparisonParticipant>({ sessionResource: parent.resource, chatResource: waitingChat.resource }),
			],
		});
		const b = upcastPartial<ISessionComparison>({ id: 'b', sessionResource: parent.resource, participants: [] });
		const sessions = new TestSessionsService();
		const activePane = upcastPartial<ITestSessionWithChat>({ resource: active.session.resource, sessionId: 'active', activeChat: constObservable(activeChat) });
		sessions.activeSession.set(activePane, undefined);
		sessions.gridShown.set([activePane, upcastPartial<ITestSessionWithChat>({ resource: parent.resource, sessionId: parent.sessionId, activeChat: constObservable(waitingChat) })], undefined);
		const host = new TestHostService();
		host.hasFocus = true;
		store.add(new TestSessionsWindowNotifier(
			store.add(new TestSessionsManagementService([parent])), sessions, focusedSessionHostServiceOf(sessions.activeSession), host,
			new TestConfigurationService({ [ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.WindowNotFocused }),
			new TestChatService(), new TestChatWidgetService(),
			new class extends mock<ISessionComparisonService>() {
				override readonly comparisons = constObservable([a, b]);
				override getComparisonForSession(resource: URI) { return resource.toString() === parent.resource.toString() ? b : a; }
			}(),
			new NullLogService(),
		));
		waiting.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		assert.deepStrictEqual(host.toasts.map(toast => toast.dedupeKey), ['chat-session:test:/destination#moved:needsInput']);
	});

	test('a moved live model and its catalog chat produce one toast opening the destination', async () => {
		const base = createSession('parent', SessionStatus.InProgress);
		const chat = upcastPartial<IChat>({ ...chatDefaults(), resource: base.session.resource.with({ fragment: 'attempt' }), status: base.status, title: base.session.title, workspace: base.session.workspace });
		const parent = upcastPartial<ISession>({ resource: base.session.resource, sessionId: 'parent', chats: constObservable([chat]), status: constObservable(SessionStatus.InProgress) });
		const needsInput = observableValue<{ title: string } | undefined>('needsInput', undefined);
		const model = new class extends mock<IChatModel>() {
			override readonly sessionResource = URI.parse('test:/original-attempt');
			override readonly requestNeedsInput = needsInput;
			override readonly requestInProgress = constObservable(true);
			override readonly lastRequestObs = constObservable(undefined);
			override readonly lastRequest = undefined;
			override readonly onDidChangePendingRequests = Event.None;
			override getPendingRequests() { return []; }
		}();
		setChatNotificationResource(model, chat.resource);
		const chatService = new class extends TestChatService {
			override getSession(resource: URI) { return resource.toString() === model.sessionResource.toString() ? model : undefined; }
		}();
		chatService.chatModels.set([model], undefined);
		const opened: string[] = [];
		const widgets = new class extends TestChatWidgetService {
			override async openSession(resource: URI) { opened.push(resource.toString()); return undefined; }
		}();
		const host = new TestHostService();
		host.toastResult = { supported: true, clicked: true };
		const configuration = new TestConfigurationService({ [ChatConfiguration.NotifyWindowOnConfirmation]: ChatNotificationMode.Always });
		const noSessions = new TestSessionsService();
		store.add(new TestSessionsWindowNotifier(
			store.add(new TestSessionsManagementService([parent])), noSessions, focusedSessionHostServiceOf(noSessions.activeSession), host, configuration, chatService, widgets,
			new class extends mock<ISessionComparisonService>() {
				override readonly comparisons = constObservable([upcastPartial<ISessionComparison>({
					id: 'comparison', participants: [upcastPartial<ISessionComparisonParticipant>({ sessionResource: parent.resource, chatResource: chat.resource })],
				})]);
			}(),
			new NullLogService(),
		));
		store.add(new class extends ChatWindowNotifier {
			protected override _getBackgroundNotificationDelay(): number { return 0; }
		}(chatService, widgets, host, configuration, upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true })));
		needsInput.set({ title: 'Question' }, undefined);
		base.status.set(SessionStatus.NeedsInput, undefined);
		await flushNotifications();
		assert.deepStrictEqual({ toasts: host.toasts.map(toast => toast.dedupeKey), opened }, {
			toasts: ['chat-session:test:/parent#attempt:needsInput'], opened: [chat.resource.toString()],
		});
	});

	test('stays silent when a live chat model exists for the session', async () => {
		const { session, status } = createSession('live-model', SessionStatus.InProgress);
		const management = new TestSessionsManagementService([session]);
		const sessions = new TestSessionsService();
		const host = new TestHostService();
		const chat = new TestChatService();
		chat.model = new class extends mock<IChatModel>() { };
		store.add(new TestSessionsWindowNotifier(
			management,
			sessions,
			focusedSessionHostServiceOf(sessions.activeSession),
			host,
			new TestConfigurationService({
				[ChatConfiguration.NotifyWindowOnResponseReceived]: ChatNotificationMode.Always,
			}),
			chat,
			new TestChatWidgetService(),
			comparisonService(),
			new NullLogService(),
		));
		store.add(management);

		status.set(SessionStatus.Completed, undefined);
		await flushNotifications();

		assert.deepStrictEqual(host.toasts, []);
	});
});
