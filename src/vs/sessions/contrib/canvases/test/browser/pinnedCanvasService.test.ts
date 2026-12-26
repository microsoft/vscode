/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IAction } from '../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CanvasesEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotification, INotificationHandle, INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { InMemoryStorageService, IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { getCanvasInputResource } from '../../../../../workbench/contrib/canvases/common/canvas.js';
import { CanvasExtensionConsentDeniedError } from '../../../../../workbench/contrib/canvases/common/agentHostCanvasConsent.js';
import { IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { AbstractCustomView, ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { CustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsNavigationService } from '../../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { IChatDeletedEvent, ISessionCanvasClosedEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CanvasesPinnedToSidebarContext, IPinnedCanvas, MAX_PINNED_CANVASES, PINNED_CANVAS_PAGE_ID, PinnedCanvasState } from '../../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';
import { PinnedCanvasService } from '../../browser/pinnedCanvasService.js';
import { ITestSessionsService, ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ICanvas, ICanvasReference } from '../../../../../workbench/common/canvasReference.js';

const STORAGE_KEY = 'sessions.pinnedCanvases';

class TestCanvasPage extends AbstractCustomView {
	readonly title = constObservable('Canvas');
	render(): void { }
	layout(): void { }
}

suite('PinnedCanvasService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createCanvas(id: string, overrides?: Partial<ICanvas>): ICanvas {
		return {
			resource: URI.parse(`ahp-canvas:/chat/${id}`),
			instanceId: id,
			title: `Canvas ${id}`,
			source: URI.parse(`http://127.0.0.1:4000/${id}?token=secret`),
			extensionId: 'user:canvases',
			canvasId: id,
			...overrides,
		};
	}

	function createChat(resource: string, canvases: readonly ICanvas[] | undefined) {
		const membership = observableValue<readonly ICanvas[] | undefined>('canvases', canvases);
		const chat = upcastPartial<IChat>({ resource: URI.parse(resource), title: observableValue('title', `Chat ${resource}`), canvases: membership, isArchived: observableValue('isArchived', false), status: observableValue('status', SessionStatus.Completed), capabilities: constObservable({ canRename: true, canArchive: true, canDelete: true }) });
		return { chat, membership };
	}

	function createSession(resource: string, chats: readonly IChat[]) {
		return upcastPartial<ISession>({
			sessionId: resource,
			providerId: 'local-agent-host',
			resource: URI.parse(resource),
			chats: observableValue('chats', chats),
			mainChat: constObservable(chats[0]),
			status: observableValue('status', SessionStatus.Completed),
			isArchived: observableValue('isArchived', false),
		});
	}

	function reference(session: ISession, chat: IChat, canvas: ICanvas): ICanvasReference {
		return { providerId: session.providerId, session: session.resource, chat: chat.resource, canvas: canvas.resource };
	}

	function createHarness(options: { readonly sessions: readonly ISession[]; readonly storage?: InMemoryStorageService; readonly activeSession?: ITestSessionWithChat; readonly observesChatCanvases?: boolean; readonly closeCompleted?: Promise<void>; readonly closeCanvas?: (canvas: ICanvas) => Promise<void>; readonly openCanvas?: () => Promise<void>; readonly hiddenSessionIds?: readonly string[] }) {
		const disposables = store.add(new DisposableStore());
		const sessionsChanged = disposables.add(new Emitter<ISessionsChangeEvent>());
		const chatDeleted = disposables.add(new Emitter<IChatDeletedEvent>());
		const sessionArchived = disposables.add(new Emitter<ISession>());
		const sessionUnarchived = disposables.add(new Emitter<ISession>());
		const canvasClosed = disposables.add(new Emitter<ISessionCanvasClosedEvent>());
		const observed: string[] = [];
		const released: string[] = [];
		const live = new Map<string, ISettableObservable<ICanvas | undefined>>();
		const openedChats: string[] = [];
		const notifications: string[] = [];
		const notificationActions: IAction[] = [];
		/** Membership the provider publishes for chats observed directly, by chat resource. */
		const chatCanvases = new Map<string, ISettableObservable<readonly ICanvas[] | undefined>>();
		const chatObservations: string[] = [];
		const openedCanvases: string[] = [];
		/** Canvas closes, archives and grid navigation, in order. */
		const lifecycle: string[] = [];
		/** The sessions listed in the Sessions list again because none of their canvases is pinned. */
		const listedSessions: string[] = [];
		const hiddenSessionIds = observableValue<ReadonlySet<string>>('hiddenSessionIds', new Set(options.hiddenSessionIds));

		const storage = options.storage ?? disposables.add(new InMemoryStorageService());
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ISessionsListModelService, upcastPartial<ISessionsListModelService>({
			isSessionListed: (session, reader) => !hiddenSessionIds.read(reader).has(session.sessionId),
			showCanvasSessions: sessions => {
				listedSessions.push(...sessions.map(session => session.resource.toString()));
				const next = new Set(hiddenSessionIds.get());
				for (const session of sessions) {
					next.delete(session.sessionId);
				}
				hiddenSessionIds.set(next, undefined);
			},
		}));
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			getSessions: () => [...options.sessions],
			getSession: resource => options.sessions.find(session => session.resource.toString() === resource.toString()),
			onDidChangeSessions: sessionsChanged.event,
			onDidArchiveSession: sessionArchived.event,
			onDidUnarchiveSession: sessionUnarchived.event,
			onDidReplaceSession: Event.None,
			onDidDeleteSession: Event.None,
			onDidDeleteChat: chatDeleted.event,
			onDidCloseCanvas: canvasClosed.event,
			observeCanvas: (_session, _chat, canvasResource) => {
				const key = canvasResource.toString();
				observed.push(key);
				// As the provider's, an observation is pending until it loads, and `undefined` once it fails.
				const value = live.get(key) ?? observableValue<ICanvas | undefined>('live', { resource: canvasResource, instanceId: undefined, title: 'Canvas', source: undefined });
				live.set(key, value);
				return { object: value, dispose: () => released.push(key) };
			},
			observeChatCanvases: (_session, chatResource) => {
				if (options.observesChatCanvases === false) {
					return undefined;
				}
				const key = chatResource.toString();
				chatObservations.push(`observe ${key}`);
				const value = chatCanvases.get(key) ?? observableValue<readonly ICanvas[] | undefined>('chatCanvases', undefined);
				chatCanvases.set(key, value);
				return { object: value, dispose: () => chatObservations.push(`release ${key}`) };
			},
			openCanvas: async (_session, chat, canvas, instanceId, openOptions) => {
				openedCanvases.push(`${chat.resource} ${canvas.extensionId}/${canvas.canvasId}#${instanceId}${openOptions?.retryDeniedConsent ? ' (retry declined consent)' : ''}`);
				await options.openCanvas?.();
			},
			closeCanvas: async (session, chat, canvas) => {
				await options.closeCompleted;
				await options.closeCanvas?.(canvas);
				lifecycle.push(`close ${canvas.resource}`);
				canvasClosed.fire({ session, chatResource: chat.resource, canvasResource: canvas.resource });
			},
			archiveSession: async session => {
				lifecycle.push(`archive session ${session.resource}`);
				(session.isArchived as ISettableObservable<boolean>).set(true, undefined);
			},
			archiveChat: async (_session, chat) => { lifecycle.push(`archive chat ${chat.resource}`); },
		}));
		instantiationService.stub(ISessionsNavigationService, upcastPartial<ISessionsNavigationService>({
			closeArchivedChat: async (_session, chat) => { lifecycle.push(`close archived chat ${chat.resource}`); },
		}));
		instantiationService.stub(ISessionsService, upcastPartial<ITestSessionsService>({
			activeSession: constObservable(options.activeSession),
			openChat: async (_session, chatResource) => { openedChats.push(chatResource.toString()); },
		}));
		instantiationService.stub(IStorageService, storage);
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override notify(notification: INotification): INotificationHandle {
				notifications.push(String(notification.message));
				notificationActions.push(...notification.actions?.primary ?? []);
				return super.notify(notification);
			}
		}());
		const configurationService = new TestConfigurationService({ [CanvasesEnabledSettingId]: true });
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IChatEntitlementService, upcastPartial<IChatEntitlementService>({ sentiment: { hidden: false }, onDidChangeSentiment: Event.None }));
		const contextKeyService = new MockContextKeyService();
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(ILogService, new NullLogService());
		const customViewService = disposables.add(new CustomViewService(new NullLogService(), storage));
		disposables.add(customViewService.registerCustomView({ id: PINNED_CANVAS_PAGE_ID, ctor: new SyncDescriptor(TestCanvasPage) }));
		instantiationService.stub(ICustomViewService, customViewService);

		const service = disposables.add(instantiationService.createInstance(PinnedCanvasService));
		const setLive = (canvas: ICanvas | undefined, resource: URI) => live.get(resource.toString())?.set(canvas, undefined);
		const setChatCanvases = (chat: URI, canvases: readonly ICanvas[] | undefined) => chatCanvases.get(chat.toString())?.set(canvases, undefined);
		const setCanvasesEnabled = async (enabled: boolean) => {
			await configurationService.setUserConfiguration(CanvasesEnabledSettingId, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === CanvasesEnabledSettingId }));
		};
		const snapshot = (entries: readonly IPinnedCanvas[] = service.entries.get()) => entries.map(entry => ({
			title: entry.title.get(),
			chatTitle: entry.chatTitle.get(),
			state: entry.state.get(),
			canvas: entry.reference.get()?.canvas.toString(),
		}));
		return {
			service, storage, customViewService, observed, released, openedChats, openedCanvases, notifications, notificationActions, contextKeyService, chatObservations, lifecycle, listedSessions,
			sessionsChanged, chatDeleted, sessionArchived, sessionUnarchived, canvasClosed, setLive, setChatCanvases, setCanvasesEnabled, snapshot,
			dispose: () => disposables.dispose(),
		};
	}

	test('pins a live canvas, keeps it live, and persists only its identity', () => {
		const canvas = createCanvas('plan');
		const { chat } = createChat('chat:/a', [canvas]);
		const session = createSession('session:/a', [chat]);
		const harness = createHarness({ sessions: [session] });

		const pinned = harness.service.pin(reference(session, chat, canvas));
		harness.setLive(canvas, canvas.resource);
		const raw = harness.storage.get(STORAGE_KEY, StorageScope.WORKSPACE)!;
		const afterPin = {
			pinned,
			entries: harness.snapshot(),
			isPinned: harness.service.isPinned(reference(session, chat, canvas)),
			tracked: harness.service.getTrackedCanvas(reference(session, chat, canvas))?.title,
			contextKey: harness.contextKeyService.getContextKeyValue(CanvasesPinnedToSidebarContext.key),
			observed: [...harness.observed],
			stored: JSON.parse(raw),
			persistsSource: raw.includes('token=secret'),
			persistsResource: raw.includes(canvas.resource.toString()),
		};
		harness.service.unpin(reference(session, chat, canvas));

		assert.deepStrictEqual({
			...afterPin,
			afterUnpin: harness.snapshot(),
			released: harness.released,
			storedAfterUnpin: harness.storage.get(STORAGE_KEY, StorageScope.WORKSPACE),
		}, {
			pinned: true,
			entries: [{ title: 'Canvas plan', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Live, canvas: 'ahp-canvas:/chat/plan' }],
			isPinned: true,
			tracked: 'Canvas plan',
			contextKey: [getCanvasInputResource(reference(session, chat, canvas)).toString()],
			observed: ['ahp-canvas:/chat/plan'],
			stored: {
				version: 1,
				pins: [{ providerId: 'local-agent-host', session: 'session:/a', chat: 'chat:/a', extensionId: 'user:canvases', canvasId: 'plan', instanceId: 'plan', title: 'Canvas plan' }],
			},
			persistsSource: false,
			persistsResource: false,
			afterUnpin: [],
			released: ['ahp-canvas:/chat/plan'],
			storedAfterUnpin: undefined,
		});
	});

	test('caps pins and tells the user when the sidebar is full', () => {
		const canvases = Array.from({ length: MAX_PINNED_CANVASES + 1 }, (_, index) => createCanvas(`c${index}`));
		const { chat } = createChat('chat:/a', canvases);
		const session = createSession('session:/a', [chat]);
		const harness = createHarness({ sessions: [session] });

		const results = canvases.map(canvas => harness.service.pin(reference(session, chat, canvas)));

		assert.deepStrictEqual({ results, count: harness.service.entries.get().length, notifications: harness.notifications }, {
			results: [true, true, true, true, true, false],
			count: MAX_PINNED_CANVASES,
			notifications: ['You can add up to 5 canvases to the sidebar. Remove one from the sidebar to add another.'],
		});
	});

	test('removes pins when their canvas is closed, their chat is deleted, or their session is archived', async () => {
		const [closed, deleted, archived, kept] = ['closed', 'deleted', 'archived', 'kept'].map(id => createCanvas(id));
		const first = createChat('chat:/first', [closed, kept]);
		const second = createChat('chat:/second', [deleted]);
		const firstSession = createSession('session:/first', [first.chat, second.chat]);
		const third = createChat('chat:/third', [archived]);
		const otherSession = createSession('session:/other', [third.chat]);
		const harness = createHarness({ sessions: [firstSession, otherSession] });
		harness.service.pin(reference(firstSession, first.chat, closed));
		harness.service.pin(reference(firstSession, first.chat, kept));
		harness.service.pin(reference(firstSession, second.chat, deleted));
		harness.service.pin(reference(otherSession, third.chat, archived));
		harness.setLive(closed, closed.resource);
		const titles = () => harness.service.entries.get().map(entry => entry.title.get());

		await harness.service.closeCanvas(reference(firstSession, first.chat, closed));
		const afterClose = titles();
		harness.chatDeleted.fire({ session: firstSession, sessionResource: firstSession.resource, chatResource: second.chat.resource });
		const afterDelete = titles();
		(otherSession.isArchived as ISettableObservable<boolean>).set(true, undefined);
		harness.sessionsChanged.fire({ added: [], removed: [], changed: [otherSession] });

		assert.deepStrictEqual({ afterClose, afterDelete, afterArchive: titles() }, {
			afterClose: ['Canvas kept', 'Canvas deleted', 'Canvas archived'],
			afterDelete: ['Canvas kept', 'Canvas archived'],
			afterArchive: ['Canvas kept'],
		});
	});

	test('marks the chat of a closed canvas done when asked, marking its session done for a main chat', async () => {
		const [main, side, plain] = ['main', 'side', 'plain'].map(id => createCanvas(id));
		const mainChat = createChat('chat:/main', [main, plain]);
		const sideChat = createChat('chat:/side', [side]);
		const session = createSession('session:/a', [mainChat.chat, sideChat.chat]);
		const harness = createHarness({ sessions: [session] });
		for (const [chat, canvas] of [[mainChat.chat, main], [sideChat.chat, side], [mainChat.chat, plain]] as const) {
			harness.service.pin(reference(session, chat, canvas));
			harness.setLive(canvas, canvas.resource);
		}

		await harness.service.closeCanvas(reference(session, mainChat.chat, plain));
		await harness.service.closeCanvas(reference(session, sideChat.chat, side), { markChatDone: true });
		await harness.service.closeCanvas(reference(session, mainChat.chat, main), { markChatDone: true });

		assert.deepStrictEqual(harness.lifecycle, [
			'close ahp-canvas:/chat/plain',
			'close ahp-canvas:/chat/side',
			'archive chat chat:/side',
			'close archived chat chat:/side',
			'close ahp-canvas:/chat/main',
			'archive session session:/a',
		]);
	});

	test('closes the canvas without marking anything done while work is running or when the close fails', async () => {
		const [main, side, failing] = ['main', 'side', 'failing'].map(id => createCanvas(id));
		const mainChat = createChat('chat:/main', [main]);
		const sideChat = createChat('chat:/side', [side]);
		const failingChat = createChat('chat:/failing', [failing]);
		const session = createSession('session:/a', [mainChat.chat, sideChat.chat]);
		const otherSession = createSession('session:/b', [failingChat.chat]);
		const harness = createHarness({ sessions: [session, otherSession], closeCanvas: canvas => canvas.resource.toString() === failing.resource.toString() ? Promise.reject(new Error('host gone')) : Promise.resolve() });
		for (const [owner, chat, canvas] of [[session, mainChat.chat, main], [session, sideChat.chat, side], [otherSession, failingChat.chat, failing]] as const) {
			harness.service.pin(reference(owner, chat, canvas));
			harness.setLive(canvas, canvas.resource);
		}

		// The side chat is running, so neither it nor the session it belongs to is marked done.
		(sideChat.chat.status as ISettableObservable<SessionStatus>).set(SessionStatus.InProgress, undefined);
		await harness.service.closeCanvas(reference(session, sideChat.chat, side), { markChatDone: true });
		await harness.service.closeCanvas(reference(session, mainChat.chat, main), { markChatDone: true });
		await harness.service.closeCanvas(reference(otherSession, failingChat.chat, failing), { markChatDone: true });

		assert.deepStrictEqual({ lifecycle: harness.lifecycle, notifications: harness.notifications }, {
			lifecycle: ['close ahp-canvas:/chat/side', 'close ahp-canvas:/chat/main'],
			notifications: ['Could not close canvas Canvas failing: host gone'],
		});
	});

	test('does not mark a session done while the session reports work that none of its loaded chats report', async () => {
		const canvas = createCanvas('plan');
		const { chat } = createChat('chat:/main', [canvas]);
		const session = createSession('session:/a', [chat]);
		const harness = createHarness({ sessions: [session] });
		harness.service.pin(reference(session, chat, canvas));
		harness.setLive(canvas, canvas.resource);

		(session.status as ISettableObservable<SessionStatus>).set(SessionStatus.NeedsInput, undefined);
		await harness.service.closeCanvas(reference(session, chat, canvas), { markChatDone: true });

		assert.deepStrictEqual(harness.lifecycle, ['close ahp-canvas:/chat/plan']);
	});

	test('lists the session of a pin removed from the sidebar once none of its canvases is pinned, unless the session is done', () => {
		const [first, second, nested, other, archived] = ['first', 'second', 'nested', 'other', 'archived'].map(id => createCanvas(id));
		const mainChat = createChat('chat:/a', [first, second]);
		const sideChat = createChat('chat:/a-side', [nested]);
		const session = createSession('session:/a', [mainChat.chat, sideChat.chat]);
		const otherChat = createChat('chat:/b', [other]);
		const otherSession = createSession('session:/b', [otherChat.chat]);
		const archivedChat = createChat('chat:/c', [archived]);
		const archivedSession = createSession('session:/c', [archivedChat.chat]);
		const harness = createHarness({ sessions: [session, otherSession, archivedSession] });
		for (const [owner, chat, canvas] of [[session, mainChat.chat, first], [session, mainChat.chat, second], [session, sideChat.chat, nested], [otherSession, otherChat.chat, other], [archivedSession, archivedChat.chat, archived]] as const) {
			harness.service.pin(reference(owner, chat, canvas));
		}

		harness.service.unpin(reference(session, mainChat.chat, first));
		harness.service.unpin(reference(session, mainChat.chat, second));
		const whilePinned = [...harness.listedSessions];
		harness.chatDeleted.fire({ session, sessionResource: session.resource, chatResource: sideChat.chat.resource });
		harness.service.unpin(reference(otherSession, otherChat.chat, other));
		(archivedSession.isArchived as ISettableObservable<boolean>).set(true, undefined);
		harness.sessionArchived.fire(archivedSession);

		assert.deepStrictEqual({ whilePinned, listed: harness.listedSessions, entries: harness.service.entries.get().length }, {
			whilePinned: [],
			listed: ['session:/a', 'session:/b'],
			entries: 0,
		});
	});

	test('lists the session of a canvas closed from the sidebar only when its chat could not be marked done, or when its session is not', async () => {
		const [done, running, page, side] = ['done', 'running', 'page', 'side'].map(id => createCanvas(id));
		const doneChat = createChat('chat:/a', [done]);
		const doneSession = createSession('session:/a', [doneChat.chat]);
		const runningChat = createChat('chat:/b', [running]);
		const runningSession = createSession('session:/b', [runningChat.chat]);
		const pageChat = createChat('chat:/c', [page]);
		const pageSession = createSession('session:/c', [pageChat.chat]);
		const mainChat = createChat('chat:/d', []);
		const sideChat = createChat('chat:/d-side', [side]);
		const nestedSession = createSession('session:/d', [mainChat.chat, sideChat.chat]);
		const harness = createHarness({ sessions: [doneSession, runningSession, pageSession, nestedSession] });
		for (const [owner, chat, canvas] of [[doneSession, doneChat.chat, done], [runningSession, runningChat.chat, running], [pageSession, pageChat.chat, page], [nestedSession, sideChat.chat, side]] as const) {
			harness.service.pin(reference(owner, chat, canvas));
			harness.setLive(canvas, canvas.resource);
		}
		(runningSession.status as ISettableObservable<SessionStatus>).set(SessionStatus.InProgress, undefined);

		await harness.service.closeCanvas(reference(doneSession, doneChat.chat, done), { markChatDone: true });
		await harness.service.closeCanvas(reference(runningSession, runningChat.chat, running), { markChatDone: true });
		await harness.service.closeCanvas(reference(pageSession, pageChat.chat, page));
		await harness.service.closeCanvas(reference(nestedSession, sideChat.chat, side), { markChatDone: true });

		assert.deepStrictEqual({ lifecycle: harness.lifecycle, listed: harness.listedSessions }, {
			lifecycle: [
				'close ahp-canvas:/chat/done',
				'archive session session:/a',
				'close ahp-canvas:/chat/running',
				'close ahp-canvas:/chat/page',
				'close ahp-canvas:/chat/side',
				'archive chat chat:/d-side',
				'close archived chat chat:/d-side',
			],
			listed: ['session:/b', 'session:/c', 'session:/d'],
		});
	});

	test('removes pins of a session reported removed, but not of a session replaced under the same resource', () => {
		const [removedCanvas, replacedCanvas] = [createCanvas('removed'), createCanvas('replaced')];
		const removedChat = createChat('chat:/removed', [removedCanvas]);
		const replacedChat = createChat('chat:/replaced', [replacedCanvas]);
		const removedSession = createSession('session:/removed', [removedChat.chat]);
		const replacedSession = createSession('session:/replaced', [replacedChat.chat]);
		const sessions = [removedSession, replacedSession];
		const harness = createHarness({ sessions });
		harness.service.pin(reference(removedSession, removedChat.chat, removedCanvas));
		harness.service.pin(reference(replacedSession, replacedChat.chat, replacedCanvas));

		// Another client deletes one session, and the provider replaces the object of the other.
		const replacement = createSession('session:/replaced', [replacedChat.chat]);
		sessions.splice(0, sessions.length, replacement);
		harness.sessionsChanged.fire({ added: [], removed: [removedSession, replacedSession], changed: [replacement] });

		assert.deepStrictEqual(harness.service.entries.get().map(entry => entry.title.get()), ['Canvas replaced']);
	});

	test('removes restored pins whose session or chat is archived, including a session listed later', () => {
		const [archivedCanvas, keptCanvas, laterCanvas] = ['archived', 'kept', 'later'].map(id => createCanvas(id));
		const archivedChat = createChat('chat:/archived', [archivedCanvas]);
		const keptChat = createChat('chat:/kept', [keptCanvas]);
		const laterChat = createChat('chat:/later', [laterCanvas]);
		const session = createSession('session:/a', [archivedChat.chat, keptChat.chat]);
		const laterSession = createSession('session:/later', [laterChat.chat]);
		const storage = store.add(new InMemoryStorageService());
		const before = createHarness({ sessions: [session, laterSession], storage });
		before.service.pin(reference(session, archivedChat.chat, archivedCanvas));
		before.service.pin(reference(session, keptChat.chat, keptCanvas));
		before.service.pin(reference(laterSession, laterChat.chat, laterCanvas));
		before.dispose();

		// While the window was closed, a chat and another session were archived; that session is listed later.
		(archivedChat.chat.isArchived as ISettableObservable<boolean>).set(true, undefined);
		(laterSession.isArchived as ISettableObservable<boolean>).set(true, undefined);
		const sessions = [session];
		const after = createHarness({ sessions, storage });
		const restored = after.service.entries.get().map(entry => entry.title.get());
		sessions.push(laterSession);
		after.sessionsChanged.fire({ added: [laterSession], removed: [], changed: [] });

		assert.deepStrictEqual({ restored, listed: after.service.entries.get().map(entry => entry.title.get()) }, {
			restored: ['Canvas kept', 'Canvas later'],
			listed: ['Canvas kept'],
		});
	});

	test('removes a pin once its chat or session is archived, without a catalog event and while canvases are disabled', async () => {
		const [peerCanvas, otherCanvas] = [createCanvas('peer'), createCanvas('other')];
		const peer = createChat('chat:/peer', [peerCanvas]);
		const other = createChat('chat:/other', [otherCanvas]);
		const session = createSession('session:/a', [peer.chat]);
		const otherSession = createSession('session:/other', [other.chat]);
		const harness = createHarness({ sessions: [session, otherSession] });
		harness.service.pin(reference(session, peer.chat, peerCanvas));
		harness.service.pin(reference(otherSession, other.chat, otherCanvas));
		const titles = () => harness.service.entries.get().map(entry => entry.title.get());

		// Archiving a chat, here or in another window, only flips its flag.
		(peer.chat.isArchived as ISettableObservable<boolean>).set(true, undefined);
		const afterChatArchived = titles();
		await harness.setCanvasesEnabled(false);
		(otherSession.isArchived as ISettableObservable<boolean>).set(true, undefined);
		await harness.setCanvasesEnabled(true);

		assert.deepStrictEqual({ afterChatArchived, afterSessionArchived: titles(), stored: harness.storage.get(STORAGE_KEY, StorageScope.WORKSPACE) }, {
			afterChatArchived: ['Canvas other'],
			afterSessionArchived: [],
			stored: undefined,
		});
	});

	test('keeps a pin while its session archive is pending, through a rejected archive, until an archive is confirmed', () => {
		const canvas = createCanvas('pending');
		const { chat } = createChat('chat:/pending', [canvas]);
		// An agent host main chat shares its session's archived state.
		const isArchived = chat.isArchived as ISettableObservable<boolean>;
		const archivePending = observableValue('archivePending', false);
		const session = upcastPartial<ISession>({ providerId: 'local-agent-host', resource: URI.parse('session:/pending'), chats: observableValue('chats', [chat]), isArchived, archivePending });
		const harness = createHarness({ sessions: [session] });
		harness.service.pin(reference(session, chat, canvas));
		const titles = () => harness.service.entries.get().map(entry => entry.title.get());
		const setArchiveState = (archived: boolean, pending: boolean) => transaction(tx => {
			isArchived.set(archived, tx);
			archivePending.set(pending, tx);
		});

		setArchiveState(true, true);
		// Mark as Done can complete while the archive is pending, e.g. one deferred while a Dev Container is stopped.
		harness.sessionArchived.fire(session);
		const whilePending = titles();
		setArchiveState(false, false);
		const afterRejection = titles();
		setArchiveState(true, true);
		setArchiveState(true, false);

		assert.deepStrictEqual({ whilePending, afterRejection, afterConfirmation: titles() }, {
			whilePending: ['Canvas pending'],
			afterRejection: ['Canvas pending'],
			afterConfirmation: [],
		});
	});

	test('removes a pin whose chat its session stops listing, but not one whose chat it has not listed yet', () => {
		const [planCanvas, laterCanvas] = [createCanvas('plan'), createCanvas('later')];
		const plan = createChat('chat:/plan', [planCanvas]);
		const later = createChat('chat:/later', [laterCanvas]);
		const session = createSession('session:/a', [plan.chat, later.chat]);
		const storage = store.add(new InMemoryStorageService());
		const before = createHarness({ sessions: [session], storage });
		before.service.pin(reference(session, plan.chat, planCanvas));
		before.service.pin(reference(session, later.chat, laterCanvas));
		before.dispose();

		// After a reload, the session lists only one chat until it discovers the other.
		const chats = observableValue<readonly IChat[]>('chats', [plan.chat]);
		const restored = upcastPartial<ISession>({ providerId: session.providerId, resource: session.resource, chats, isArchived: observableValue('isArchived', false) });
		const after = createHarness({ sessions: [restored], storage });
		const titles = () => after.service.entries.get().map(entry => entry.title.get());
		const whileUndiscovered = titles();
		chats.set([plan.chat, later.chat], undefined);
		const discovered = titles();
		// Another window deletes the plan chat, so the session no longer lists it.
		chats.set([later.chat], undefined);

		assert.deepStrictEqual({ whileUndiscovered, discovered, afterDeletion: titles() }, {
			whileUndiscovered: ['Canvas plan', 'Canvas later'],
			discovered: ['Canvas plan', 'Canvas later'],
			afterDeletion: ['Canvas later'],
		});
	});

	test('removes a pin whose canvas is closed from its chat after the chat already dropped the canvas', () => {
		const canvas = createCanvas('plan');
		const { chat, membership } = createChat('chat:/a', [canvas]);
		const session = createSession('session:/a', [chat]);
		const harness = createHarness({ sessions: [session] });
		harness.service.pin(reference(session, chat, canvas));
		harness.setLive(canvas, canvas.resource);

		// The host drops the canvas from its chat before it reports the close complete.
		membership.set([], undefined);
		const whileClosing = harness.snapshot();
		harness.canvasClosed.fire({ session, chatResource: chat.resource, canvasResource: canvas.resource });

		assert.deepStrictEqual({ whileClosing, afterClose: harness.snapshot() }, {
			whileClosing: [{ title: 'Canvas plan', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Unavailable, canvas: undefined }],
			afterClose: [],
		});
	});

	test('keeps a pin whose close completes after it moved on to its reopened canvas', async () => {
		const canvas = createCanvas('plan');
		const { chat, membership } = createChat('chat:/a', [canvas]);
		const session = createSession('session:/a', [chat]);
		const closeCompleted = new DeferredPromise<void>();
		const harness = createHarness({ sessions: [session], closeCompleted: closeCompleted.p });
		harness.service.pin(reference(session, chat, canvas));
		harness.setLive(canvas, canvas.resource);

		const closing = harness.service.closeCanvas(reference(session, chat, canvas), { markChatDone: true });
		// Before the close completes, the chat opens the same instance again as a new canvas.
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		membership.set([reopened], undefined);
		harness.setLive(reopened, reopened.resource);
		await closeCompleted.complete();
		await closing;

		// The pin follows the reopened canvas, so its chat is not marked done.
		assert.deepStrictEqual({ entries: harness.snapshot(), lifecycle: harness.lifecycle }, {
			entries: [{ title: 'Canvas plan', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Live, canvas: 'ahp-canvas:/chat/plan-reopened' }],
			lifecycle: ['close ahp-canvas:/chat/plan'],
		});
	});

	test('keeps a pin while its session leaves the catalog and observes it again through the returning session', () => {
		const canvas = createCanvas('plan');
		const { chat } = createChat('chat:/a', [canvas]);
		const session = createSession('session:/a', [chat]);
		const sessions = [session];
		const harness = createHarness({ sessions });
		harness.service.pin(reference(session, chat, canvas));
		harness.setLive(canvas, canvas.resource);

		// A reconnecting provider hides its sessions without reporting them removed.
		sessions.length = 0;
		harness.sessionsChanged.fire({ added: [], removed: [], changed: [] });
		const whileMissing = { entries: harness.snapshot(), released: [...harness.released] };
		const replaced = createSession('session:/a', [createChat('chat:/a', undefined).chat]);
		sessions.push(replaced);
		harness.sessionsChanged.fire({ added: [replaced], removed: [], changed: [] });

		assert.deepStrictEqual({ whileMissing, returned: harness.snapshot(), observed: harness.observed }, {
			whileMissing: {
				entries: [{ title: 'Canvas plan', chatTitle: undefined, state: PinnedCanvasState.Pending, canvas: undefined }],
				released: ['ahp-canvas:/chat/plan'],
			},
			returned: [{ title: 'Canvas plan', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Live, canvas: 'ahp-canvas:/chat/plan' }],
			observed: ['ahp-canvas:/chat/plan', 'ahp-canvas:/chat/plan'],
		});
	});

	test('rebinds a restored pin to the canvas with the same instance ID, or marks it unavailable', () => {
		const original = createCanvas('plan');
		const first = createChat('chat:/a', [original]);
		const firstSession = createSession('session:/a', [first.chat]);
		const storage = store.add(new InMemoryStorageService());
		const before = createHarness({ sessions: [firstSession], storage });
		before.service.pin(reference(firstSession, first.chat, original));
		before.dispose();

		// After a reload, the chat's membership is unknown until the chat is shown again.
		const restored = createChat('chat:/a', undefined);
		const restoredSession = createSession('session:/a', [restored.chat]);
		const after = createHarness({ sessions: [restoredSession], storage });
		const whileUnknown = after.snapshot();
		const republished = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-after-restart'), title: 'Plan after restart' });
		restored.membership.set([republished], undefined);
		after.setLive(republished, republished.resource);
		const rebound = after.snapshot();
		restored.membership.set([], undefined);

		assert.deepStrictEqual({ whileUnknown, rebound, closed: after.snapshot(), observed: after.observed }, {
			whileUnknown: [{ title: 'Canvas plan', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Pending, canvas: undefined }],
			rebound: [{ title: 'Plan after restart', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Live, canvas: 'ahp-canvas:/chat/plan-after-restart' }],
			closed: [{ title: 'Plan after restart', chatTitle: 'Chat chat:/a', state: PinnedCanvasState.Unavailable, canvas: undefined }],
			observed: ['ahp-canvas:/chat/plan-after-restart'],
		});
	});

	test('always shows a pin on the canvas page, even from its own chat, without showing the chat', async () => {
		const canvas = createCanvas('plan');
		const { chat } = createChat('chat:/a', [canvas]);
		const session = createSession('session:/a', [chat]);
		const activeSession = upcastPartial<ITestSessionWithChat>({ ...session, activeChat: constObservable(chat) });
		const harness = createHarness({ sessions: [session], activeSession });
		const pinned = reference(session, chat, canvas);
		harness.service.pin(pinned);
		harness.setLive(canvas, canvas.resource);

		await harness.service.show(pinned);
		const shown = {
			page: harness.customViewService.activeCustomView.get()?.id,
			shown: harness.service.isShown(pinned),
			selected: harness.service.selected.get()?.title.get(),
			reconnecting: harness.service.selected.get()?.reconnecting.get(),
		};
		harness.service.unpin(pinned);

		assert.deepStrictEqual({ shown, openedChats: harness.openedChats, chatObservations: harness.chatObservations, pageAfterUnpin: harness.customViewService.activeCustomView.get()?.id }, {
			shown: { page: PINNED_CANVAS_PAGE_ID, shown: true, selected: 'Canvas plan', reconnecting: false },
			openedChats: [],
			chatObservations: [],
			pageAfterUnpin: undefined,
		});
	});

	/** Pins `canvas`, then restores the pin in a new window whose chat has not published its canvases. */
	function createRestoredHarness(canvas: ICanvas, options?: { readonly observesChatCanvases?: boolean; readonly openCanvas?: () => Promise<void> }) {
		const original = createChat('chat:/a', [canvas]);
		const session = createSession('session:/a', [original.chat]);
		const storage = store.add(new InMemoryStorageService());
		const before = createHarness({ sessions: [session], storage });
		before.service.pin(reference(session, original.chat, canvas));
		before.dispose();
		const restored = createChat('chat:/a', undefined);
		const sessions = [createSession('session:/a', [restored.chat])];
		const harness = createHarness({ sessions, storage, observesChatCanvases: options?.observesChatCanvases, openCanvas: options?.openCanvas });
		const [entry] = harness.service.entries.get();
		return { harness, entry, sessions, chat: restored.chat, membership: restored.membership };
	}

	test('reconnects a restored pin on its page through its chat canvases, without showing its chat', async () => {
		const canvas = createCanvas('plan');
		const { harness, entry, chat } = createRestoredHarness(canvas);

		await harness.service.show(entry);
		const whileReconnecting = {
			page: harness.customViewService.activeCustomView.get()?.id,
			state: entry.state.get(),
			reconnecting: entry.reconnecting.get(),
			chatObservations: [...harness.chatObservations],
		};
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive(canvas, canvas.resource);

		assert.deepStrictEqual({
			whileReconnecting,
			reconnected: { state: entry.state.get(), reconnecting: entry.reconnecting.get(), canvas: entry.reference.get()?.canvas.toString(), shown: harness.service.isShown(entry.reference.get()!) },
			chatObservations: harness.chatObservations,
			openedChats: harness.openedChats,
		}, {
			whileReconnecting: { page: PINNED_CANVAS_PAGE_ID, state: PinnedCanvasState.Pending, reconnecting: true, chatObservations: ['observe chat:/a'] },
			reconnected: { state: PinnedCanvasState.Live, reconnecting: false, canvas: 'ahp-canvas:/chat/plan', shown: true },
			chatObservations: ['observe chat:/a', 'release chat:/a'],
			openedChats: [],
		});
	});

	test('opens a canvas its chat restores once while its pin is shown, so that the consent its extension waits for is asked', async () => {
		const canvas = createCanvas('plan');
		const { harness, entry, chat } = createRestoredHarness(canvas);

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, [canvas]);
		// The chat lists the canvas it restores, without a source until its extension starts.
		harness.setLive({ ...canvas, source: undefined }, canvas.resource);
		harness.setLive({ ...canvas, status: 'starting', source: undefined }, canvas.resource);
		const whileRestoring = { state: entry.state.get(), reconnecting: entry.reconnecting.get() };
		harness.setLive(canvas, canvas.resource);

		assert.deepStrictEqual({
			whileRestoring,
			restored: { state: entry.state.get(), reconnecting: entry.reconnecting.get(), canvas: entry.reference.get()?.canvas.toString() },
			openedCanvases: harness.openedCanvases,
			openedChats: harness.openedChats,
		}, {
			whileRestoring: { state: PinnedCanvasState.Pending, reconnecting: true },
			restored: { state: PinnedCanvasState.Live, reconnecting: false, canvas: 'ahp-canvas:/chat/plan' },
			openedCanvases: ['chat:/a user:canvases/plan#plan'],
			openedChats: [],
		});
	});

	test('opens a restoring canvas again when its shown pin is selected again or its session is replaced', async () => {
		const canvas = createCanvas('plan');
		const { harness, entry, sessions, chat } = createRestoredHarness(canvas, { openCanvas: async () => { throw new Error('Connection closed.'); } });

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive({ ...canvas, source: undefined }, canvas.resource);
		await timeout(0);
		const opensBefore = harness.openedCanvases.length;
		await harness.service.show(entry);
		await timeout(0);
		const opensAfterSelecting = harness.openedCanvases.length;
		const replacement = createSession('session:/a', [createChat('chat:/a', undefined).chat]);
		sessions.splice(0, 1, replacement);
		harness.sessionsChanged.fire({ added: [replacement], removed: [], changed: [] });
		harness.setChatCanvases(chat.resource, [canvas]);
		await timeout(0);

		assert.deepStrictEqual({
			opensBefore,
			opensAfterSelecting,
			opensAfterReplacement: harness.openedCanvases.length,
			state: entry.state.get(),
			reconnecting: entry.reconnecting.get(),
			notifications: harness.notifications,
		}, {
			opensBefore: 1,
			opensAfterSelecting: 2,
			opensAfterReplacement: 3,
			state: PinnedCanvasState.Pending,
			reconnecting: true,
			notifications: [],
		});
	});

	test('does not open a restoring canvas again while its open is pending, and ignores a denial that arrives after it is unpinned and pinned again', async () => {
		const canvas = createCanvas('plan');
		const consent = { id: 'consent', kind: 'environment', extensionName: 'user:canvases', displayName: 'Canvases', items: ['TOKEN'], persistable: true } as const;
		const answer = new DeferredPromise<void>();
		const { harness, entry, chat, membership } = createRestoredHarness(canvas, { openCanvas: () => answer.p });

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive({ ...canvas, source: undefined }, canvas.resource);
		await harness.service.show(entry);
		harness.setLive({ ...canvas, status: 'starting', source: undefined }, canvas.resource);
		await timeout(0);
		const opensWhilePending = harness.openedCanvases.length;
		const pinned = entry.reference.get()!;
		harness.service.unpin(entry);
		// The canvas restores, and the user pins it again.
		harness.setLive(canvas, canvas.resource);
		membership.set([canvas], undefined);
		const repinned = harness.service.pin(pinned);
		answer.error(new CanvasExtensionConsentDeniedError(consent, true));
		await timeout(0);

		assert.deepStrictEqual({ opensWhilePending, repinned, notifications: harness.notifications }, { opensWhilePending: 1, repinned: true, notifications: [] });
	});

	test('does not open a restoring canvas while a reopen of it is pending', async () => {
		const canvas = createCanvas('plan');
		const answer = new DeferredPromise<void>();
		const { harness, entry, chat } = createRestoredHarness(canvas, { openCanvas: () => answer.p });

		await harness.service.show(entry);
		// The chat lacks the canvas, so the pin reopens it; the chat then lists it while it restores it.
		harness.setChatCanvases(chat.resource, []);
		await timeout(0);
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive({ ...canvas, source: undefined }, canvas.resource);
		await timeout(0);
		const opens = harness.openedCanvases.length;
		answer.complete();

		assert.deepStrictEqual({ opens, state: entry.state.get() }, { opens: 1, state: PinnedCanvasState.Pending });
	});

	test('does not report a denied open of a canvas lifetime its pin no longer shows', async () => {
		const canvas = createCanvas('plan');
		const consent = { id: 'consent', kind: 'environment', extensionName: 'user:canvases', displayName: 'Canvases', items: ['TOKEN'], persistable: true } as const;
		const answer = new DeferredPromise<void>();
		const { harness, entry, chat } = createRestoredHarness(canvas, { openCanvas: () => answer.p });

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive({ ...canvas, source: undefined }, canvas.resource);
		await timeout(0);
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		harness.setChatCanvases(chat.resource, [reopened]);
		harness.setLive(reopened, reopened.resource);
		answer.error(new CanvasExtensionConsentDeniedError(consent, true));
		await timeout(0);

		assert.deepStrictEqual({ state: entry.state.get(), canvas: entry.reference.get()?.canvas.toString(), notifications: harness.notifications }, {
			state: PinnedCanvasState.Live,
			canvas: 'ahp-canvas:/chat/plan-reopened',
			notifications: [],
		});
	});

	test('reopens a shown pin through its chat when its chat no longer lists its canvas, and binds once the chat publishes it after unrelated changes', async () => {
		const opened = new DeferredPromise<void>();
		const { harness, entry, chat } = createRestoredHarness(createCanvas('plan'), { openCanvas: () => opened.p });

		await harness.service.show(entry);
		// After a restart the chat lists only the canvases opened since.
		harness.setChatCanvases(chat.resource, [createCanvas('other')]);
		const whileOpening = { state: entry.state.get(), reconnecting: entry.reconnecting.get() };
		// The chat may answer before it publishes the canvas.
		opened.complete();
		await timeout(0);
		harness.setChatCanvases(chat.resource, [createCanvas('other'), createCanvas('unrelated')]);
		const whileUnpublished = { state: entry.state.get(), reconnecting: entry.reconnecting.get() };
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		harness.setChatCanvases(chat.resource, [createCanvas('other'), createCanvas('unrelated'), reopened]);
		harness.setLive(reopened, reopened.resource);

		assert.deepStrictEqual({
			whileOpening,
			whileUnpublished,
			reopened: { state: entry.state.get(), reconnecting: entry.reconnecting.get(), canvas: entry.reference.get()?.canvas.toString() },
			openedCanvases: harness.openedCanvases,
			page: harness.customViewService.activeCustomView.get()?.id,
			openedChats: harness.openedChats,
			notifications: harness.notifications,
		}, {
			whileOpening: { state: PinnedCanvasState.Pending, reconnecting: true },
			whileUnpublished: { state: PinnedCanvasState.Pending, reconnecting: true },
			reopened: { state: PinnedCanvasState.Live, reconnecting: false, canvas: 'ahp-canvas:/chat/plan-reopened' },
			openedCanvases: ['chat:/a user:canvases/plan#plan'],
			page: PINNED_CANVAS_PAGE_ID,
			openedChats: [],
			notifications: [],
		});
	});

	test('never shows a pin that binds the canvas its chat reopened under the reference of the canvas it replaces', async () => {
		const { harness, entry, chat } = createRestoredHarness(createCanvas('plan'));
		await harness.service.show(entry);
		// The pin binds the canvas its chat restores, then the chat leaves the canvas for the pin to open.
		harness.setChatCanvases(chat.resource, [createCanvas('plan')]);
		harness.setChatCanvases(chat.resource, []);
		await timeout(0);
		const presented: string[] = [];
		// A canvas view loads the canvas it reads through the reference it reads with it.
		const observer = autorun(reader => {
			presented.push(`${entry.reference.read(reader)?.canvas.toString()} shows ${entry.canvas.read(reader)?.resource.toString()}`);
		});
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		harness.setChatCanvases(chat.resource, [reopened]);
		observer.dispose();

		assert.deepStrictEqual(presented, [
			'ahp-canvas:/chat/plan shows ahp-canvas:/chat/plan',
			'ahp-canvas:/chat/plan-reopened shows ahp-canvas:/chat/plan-reopened',
		]);
	});

	test('marks a pin unavailable when its chat does not publish the canvas it reopened in time, and reopens it when it is shown again', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { harness, entry, chat } = createRestoredHarness(createCanvas('plan'));

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, []);
		await timeout(0);
		const whileUnpublished = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: [...harness.chatObservations] };
		// Longer than the pin waits for the chat to publish the canvas.
		await timeout(60_000);
		const settled = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: [...harness.chatObservations] };
		await harness.service.show(entry);

		assert.deepStrictEqual({ whileUnpublished, settled, openedCanvases: harness.openedCanvases, notifications: harness.notifications }, {
			whileUnpublished: { state: PinnedCanvasState.Pending, reconnecting: true, chatObservations: ['observe chat:/a'] },
			settled: { state: PinnedCanvasState.Unavailable, reconnecting: false, chatObservations: ['observe chat:/a', 'release chat:/a'] },
			openedCanvases: ['chat:/a user:canvases/plan#plan', 'chat:/a user:canvases/plan#plan'],
			notifications: [],
		});
	}));

	test('abandons reopening when its session goes away, ignores the late answer, and reopens once the session returns', async () => {
		const answers = [new DeferredPromise<void>(), new DeferredPromise<void>()];
		let opens = 0;
		const { harness, entry, sessions, chat } = createRestoredHarness(createCanvas('plan'), { openCanvas: () => answers[opens++].p });

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, []);
		// A reconnecting provider hides its sessions; the request it was handling fails.
		const [session] = sessions.splice(0);
		harness.sessionsChanged.fire({ added: [], removed: [], changed: [] });
		answers[0].error(new Error('Connection closed.'));
		await timeout(0);
		const whileGone = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), notifications: [...harness.notifications] };
		sessions.push(session);
		harness.sessionsChanged.fire({ added: [session], removed: [], changed: [] });
		answers[1].complete();
		await timeout(0);
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		harness.setChatCanvases(chat.resource, [reopened]);
		harness.setLive(reopened, reopened.resource);

		assert.deepStrictEqual({ whileGone, state: entry.state.get(), canvas: entry.reference.get()?.canvas.toString(), openedCanvases: harness.openedCanvases, notifications: harness.notifications }, {
			whileGone: { state: PinnedCanvasState.Pending, reconnecting: true, notifications: [] },
			state: PinnedCanvasState.Live,
			canvas: 'ahp-canvas:/chat/plan-reopened',
			openedCanvases: ['chat:/a user:canvases/plan#plan', 'chat:/a user:canvases/plan#plan'],
			notifications: [],
		});
	});

	test('stops waiting for a reopened canvas in time even while another canvas of its chat never loads', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { harness, entry, chat } = createRestoredHarness(createCanvas('plan'));

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, []);
		await timeout(0);
		harness.setChatCanvases(chat.resource, [createCanvas('loading', { instanceId: undefined })]);
		await timeout(60_000);

		assert.deepStrictEqual({ state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: harness.chatObservations }, {
			state: PinnedCanvasState.Unavailable,
			reconnecting: false,
			chatObservations: ['observe chat:/a', 'release chat:/a'],
		});
	}));

	test('abandons reopening through a replaced session object, ignores the late answer, and reopens through its replacement', async () => {
		const answers = [new DeferredPromise<void>(), new DeferredPromise<void>()];
		let opens = 0;
		const { harness, entry, sessions, chat } = createRestoredHarness(createCanvas('plan'), { openCanvas: () => answers[opens++].p });

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, []);
		// The replacement has not loaded its chat's canvases yet when the replaced session's request fails.
		harness.setChatCanvases(chat.resource, undefined);
		const replacement = createSession('session:/a', [createChat('chat:/a', undefined).chat]);
		sessions.splice(0, 1, replacement);
		harness.sessionsChanged.fire({ added: [replacement], removed: [], changed: [] });
		answers[0].error(new Error('Connection closed.'));
		await timeout(0);
		const whileLoading = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), notifications: [...harness.notifications] };
		harness.setChatCanvases(chat.resource, []);
		answers[1].complete();
		await timeout(0);
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		harness.setChatCanvases(chat.resource, [reopened]);
		harness.setLive(reopened, reopened.resource);

		assert.deepStrictEqual({ whileLoading, state: entry.state.get(), canvas: entry.reference.get()?.canvas.toString(), openedCanvases: harness.openedCanvases, notifications: harness.notifications }, {
			whileLoading: { state: PinnedCanvasState.Pending, reconnecting: true, notifications: [] },
			state: PinnedCanvasState.Live,
			canvas: 'ahp-canvas:/chat/plan-reopened',
			openedCanvases: ['chat:/a user:canvases/plan#plan', 'chat:/a user:canvases/plan#plan'],
			notifications: [],
		});
	});

	test('marks a pin unavailable and tells the user when its chat cannot reopen its canvas, and retries when it is shown again', async () => {
		const { harness, entry, chat } = createRestoredHarness(createCanvas('plan'), { openCanvas: async () => { throw new Error('Canvases are disabled for this session.'); } });

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, []);
		await timeout(0);
		const failed = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), notifications: [...harness.notifications] };
		// Its chat still lists no canvases, so showing it again retries at once.
		await harness.service.show(entry);
		await timeout(0);

		assert.deepStrictEqual({ failed, openedCanvases: harness.openedCanvases, page: harness.customViewService.activeCustomView.get()?.id, openedChats: harness.openedChats }, {
			failed: {
				state: PinnedCanvasState.Unavailable,
				reconnecting: false,
				notifications: ['Could not reopen canvas Canvas plan: Canvases are disabled for this session.'],
			},
			openedCanvases: ['chat:/a user:canvases/plan#plan', 'chat:/a user:canvases/plan#plan'],
			page: PINNED_CANVAS_PAGE_ID,
			openedChats: [],
		});
	});

	test('marks a pin unavailable when its canvas extension is declined, and asks again and shows the pin from the warning', async () => {
		const reopened = createCanvas('plan', { resource: URI.parse('ahp-canvas:/chat/plan-reopened') });
		const consent = { id: 'consent', kind: 'environment', extensionName: 'user:canvases', displayName: 'Canvases', items: ['TOKEN'], persistable: true } as const;
		let opens = 0;
		let publish = () => { };
		const { harness, entry, chat } = createRestoredHarness(createCanvas('plan'), {
			openCanvas: async () => {
				if (opens++ === 0) {
					throw new CanvasExtensionConsentDeniedError(consent, true);
				}
				publish();
			},
		});
		publish = () => harness.setChatCanvases(chat.resource, [reopened]);

		await harness.service.show(entry);
		harness.setChatCanvases(chat.resource, []);
		await timeout(0);
		const declined = { state: entry.state.get(), actions: harness.notificationActions.map(action => action.label) };
		await harness.notificationActions[0].run();
		harness.setLive(reopened, reopened.resource);

		assert.deepStrictEqual({ declined, state: entry.state.get(), canvas: entry.reference.get()?.canvas.toString(), openedCanvases: harness.openedCanvases, notifications: harness.notifications.length }, {
			declined: { state: PinnedCanvasState.Unavailable, actions: ['Try Again'] },
			state: PinnedCanvasState.Live,
			canvas: 'ahp-canvas:/chat/plan-reopened',
			openedCanvases: ['chat:/a user:canvases/plan#plan', 'chat:/a user:canvases/plan#plan (retry declined consent)'],
			notifications: 1,
		});
	});

	test('hands a reconnecting pin over to its chat canvases once its chat publishes them', async () => {
		const canvas = createCanvas('plan');
		const { harness, entry, chat, membership } = createRestoredHarness(canvas);

		await harness.service.show(entry);
		membership.set([createCanvas('pending', { instanceId: undefined })], undefined);
		const whilePending = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: [...harness.chatObservations] };
		membership.set([canvas], undefined);
		harness.setLive(canvas, canvas.resource);

		assert.deepStrictEqual({ whilePending, state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: harness.chatObservations }, {
			whilePending: { state: PinnedCanvasState.Pending, reconnecting: true, chatObservations: [`observe ${chat.resource}`, `release ${chat.resource}`] },
			state: PinnedCanvasState.Live,
			reconnecting: false,
			chatObservations: [`observe ${chat.resource}`, `release ${chat.resource}`],
		});
	});

	test('keeps observing the chat of a shown pin until the canvas its chat restores has a source', async () => {
		const canvas = createCanvas('plan');
		const { harness, entry, chat } = createRestoredHarness(canvas);

		await harness.service.show(entry);
		// A chat whose runtime was released lists its canvas before restoring it.
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive({ ...canvas, source: undefined }, canvas.resource);
		const whileRestoring = { state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: [...harness.chatObservations] };
		harness.setLive(canvas, canvas.resource);

		assert.deepStrictEqual({ whileRestoring, state: entry.state.get(), reconnecting: entry.reconnecting.get(), chatObservations: harness.chatObservations }, {
			whileRestoring: { state: PinnedCanvasState.Pending, reconnecting: true, chatObservations: [`observe ${chat.resource}`] },
			state: PinnedCanvasState.Live,
			reconnecting: false,
			chatObservations: [`observe ${chat.resource}`, `release ${chat.resource}`],
		});
	});

	test('holds no chat observation while canvases are disabled and reconnects once they are enabled again', async () => {
		const canvas = createCanvas('plan');
		const { harness, entry, chat } = createRestoredHarness(canvas);

		await harness.service.show(entry);
		await harness.setCanvasesEnabled(false);
		const whileDisabled = [...harness.chatObservations];
		await harness.setCanvasesEnabled(true);
		harness.setChatCanvases(chat.resource, [canvas]);
		harness.setLive(canvas, canvas.resource);

		assert.deepStrictEqual({ whileDisabled, chatObservations: harness.chatObservations, state: entry.state.get() }, {
			whileDisabled: [`observe ${chat.resource}`, `release ${chat.resource}`],
			chatObservations: [`observe ${chat.resource}`, `release ${chat.resource}`, `observe ${chat.resource}`, `release ${chat.resource}`],
			state: PinnedCanvasState.Live,
		});
	});

	test('returns the canvas page to the pin each history entry showed', async () => {
		const [plan, preview] = [createCanvas('plan'), createCanvas('preview')];
		const { chat } = createChat('chat:/a', [plan, preview]);
		const session = createSession('session:/a', [chat]);
		const harness = createHarness({ sessions: [session] });
		harness.service.pin(reference(session, chat, plan));
		harness.service.pin(reference(session, chat, preview));
		const [planEntry, previewEntry] = harness.service.entries.get();

		await harness.service.show(planEntry);
		await harness.service.show(previewEntry);
		const openings = [harness.customViewService.activeCustomViewOpen.get()?.state];
		harness.customViewService.showCustomView(PINNED_CANVAS_PAGE_ID, { source: 'history', state: planEntry.id });
		openings.push(harness.customViewService.activeCustomViewOpen.get()?.state);

		assert.deepStrictEqual({ openings, selected: harness.service.selected.get()?.title.get() }, {
			openings: [previewEntry.id, planEntry.id],
			selected: 'Canvas plan',
		});
	});

	test('shows a restored pin without showing its chat when its provider cannot observe chat canvases', async () => {
		const { harness, entry } = createRestoredHarness(createCanvas('plan'), { observesChatCanvases: false });

		await harness.service.show(entry);

		assert.deepStrictEqual({
			page: harness.customViewService.activeCustomView.get()?.id,
			state: entry.state.get(),
			reconnecting: entry.reconnecting.get(),
			openedChats: harness.openedChats,
		}, {
			page: PINNED_CANVAS_PAGE_ID,
			state: PinnedCanvasState.Pending,
			reconnecting: false,
			openedChats: [],
		});
	});

	test('lists an unpinned hidden session when its pending archive is rejected or its confirmed archive is undone, while keeping confirmed archives hidden', () => {
		const [rejectedCanvas, confirmedCanvas] = [createCanvas('rejected'), createCanvas('confirmed')];
		const { chat: rejectedChat } = createChat('chat:/rejected', [rejectedCanvas]);
		const { chat: confirmedChat } = createChat('chat:/confirmed', [confirmedCanvas]);
		const rejectedPending = observableValue('rejectedPending', false);
		const rejectedSession = upcastPartial<ISession>({ ...createSession('session:/rejected', [rejectedChat]), archivePending: rejectedPending });
		const confirmedPending = observableValue('confirmedPending', false);
		const confirmedSession = upcastPartial<ISession>({ ...createSession('session:/confirmed', [confirmedChat]), archivePending: confirmedPending });
		const harness = createHarness({
			sessions: [rejectedSession, confirmedSession],
			hiddenSessionIds: [rejectedSession.sessionId, confirmedSession.sessionId],
		});
		harness.service.pin(reference(rejectedSession, rejectedChat, rejectedCanvas));
		harness.service.pin(reference(confirmedSession, confirmedChat, confirmedCanvas));

		// Both start a pending archive, and both lose their last pin while it is pending.
		transaction(tx => {
			(rejectedSession.isArchived as ISettableObservable<boolean>).set(true, tx);
			rejectedPending.set(true, tx);
			(confirmedSession.isArchived as ISettableObservable<boolean>).set(true, tx);
			confirmedPending.set(true, tx);
		});
		harness.service.unpin(reference(rejectedSession, rejectedChat, rejectedCanvas));
		harness.service.unpin(reference(confirmedSession, confirmedChat, confirmedCanvas));
		const whilePending = [...harness.listedSessions];

		// Reject the first archive and confirm the second.
		transaction(tx => {
			(rejectedSession.isArchived as ISettableObservable<boolean>).set(false, tx);
			rejectedPending.set(false, tx);
			confirmedPending.set(false, tx);
		});
		const afterSettle = [...harness.listedSessions];

		// Later undo / unarchive the confirmed session.
		(confirmedSession.isArchived as ISettableObservable<boolean>).set(false, undefined);
		harness.sessionUnarchived.fire(confirmedSession);

		assert.deepStrictEqual({ whilePending, afterSettle, afterUndo: harness.listedSessions }, {
			whilePending: [],
			afterSettle: ['session:/rejected'],
			afterUndo: ['session:/rejected', 'session:/confirmed'],
		});
	});
});
