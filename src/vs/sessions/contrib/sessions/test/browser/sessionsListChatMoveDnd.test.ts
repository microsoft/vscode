/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ListViewTargetSector } from '../../../../../base/browser/ui/list/listView.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatMoveSettingId } from '../../../../../platform/agentHost/common/agentHostChatMove.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfirmation, IConfirmationResult, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionChatMoveTarget, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatMovedEvent, ISessionChangeEvent, SessionMoveRefusedError } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { canMoveIntoSession, getChatMoveAnchorBefore, isCrossAgentChatMoveEnabled, getChatMoveAppendAnchor, getChatMoveDestinations, getSessionMoveDestinations, getSessionsListChatDrop, getSessionsListSessionDrop, ISessionsListChatDropTarget, ISessionsListMoveDestination, runSessionsListMove, SessionsListChatDrop, SessionsListMove } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListChatMove.js';
import { createListHarness, createTestSession, ITestSession, ITestSessionOptions, TestSessionsManagementService } from './sessionsListTestUtils.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { SessionChatItem, SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import '../../browser/views/sessionsViewActions.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { TestSessionsList } from '../../../../../workbench/contrib/sessions/test/browser/views/testSessionsList.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionGroupsService, SessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { SessionsView, SessionsViewId, SessionsViewSortingContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { registerSessionChatDragEndHandler } from '../../../../../workbench/contrib/sessions/browser/dnd.js';
import { MOVE_CHAT_TO_SESSION_ACTION_ID, MOVE_SESSION_INTO_SESSION_ACTION_ID, PROMOTE_CHAT_TO_SESSION_ACTION_ID } from '../../browser/sessionsActions.js';
import { IPickOptions, IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { isIMenuItem, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IView } from '../../../../../workbench/common/views.js';
import { ChatProvidersSettingId } from '../../../../../platform/agentHost/common/agentHostChatProviders.js';
import { ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';


function multiChatSession(title: string, options?: { readonly providerId?: string; readonly status?: SessionStatus; readonly isArchived?: boolean; readonly chats?: readonly IChat[] }): ITestSession {
	const test = createTestSession(title, { status: options?.status, isArchived: options?.isArchived });
	test.capabilities.set({ supportsMultipleChats: true }, undefined);
	const session: ISession = { ...test.session, providerId: options?.providerId ?? test.session.providerId, chats: constObservable(options?.chats ?? []) };
	return { ...test, session };
}

function chat(id: string, originKind?: ChatOriginKind): IChat {
	return new class extends mock<IChat>() {
		override readonly resource = URI.parse(`test-chat://${id}`);
		override readonly origin = originKind ? { kind: originKind } : undefined;
		override readonly title = constObservable(id);
		override readonly interactivity = constObservable(ChatInteractivity.Full);
	}();
}

suite('Move Chats Drag and Drop', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('anchors a position before a chat in the session\'s chat order, skipping the moved, subagent and hidden chats', () => {
		const hidden = { ...chat('hidden', ChatOriginKind.User), interactivity: constObservable(ChatInteractivity.Hidden) };
		const [main, a, tool, b, c] = [chat('main'), chat('a', ChatOriginKind.User), chat('tool', ChatOriginKind.Tool), chat('b', ChatOriginKind.User), chat('c', ChatOriginKind.User)];
		const session = multiChatSession('Session', { chats: [main, a, tool, hidden, b, c] }).session;
		const anchor = (next: IChat, moved?: IChat) => getChatMoveAnchorBefore(session, next, moved)?.title.get() ?? '(first)';
		assert.deepStrictEqual({ beforeB: anchor(b), beforeCMovingB: anchor(c, b), beforeA: anchor(a), beforeMain: anchor(main) }, {
			beforeB: 'a',
			beforeCMovingB: 'a',
			beforeA: 'main',
			beforeMain: '(first)',
		});
	});

	suite('sessions list drops', () => {

		/** A session whose main chat is `<title>/main` (its own row) and whose chat rows are `<title>/<id>`. */
		function listSession(title: string, rowIds: readonly string[], options?: { readonly providerId?: string; readonly sessionType?: string }) {
			const main = chat(`${title}/main`);
			const rows = rowIds.map(id => chat(`${title}/${id}`));
			const test = multiChatSession(title, { providerId: options?.providerId, chats: [main, ...rows] });
			const session: ISession = { ...test.session, sessionType: options?.sessionType ?? test.session.sessionType, mainChat: constObservable(main) };
			return { session, main, rows };
		}

		/** Describes a drop as `<kind> <session> after <chat>` (or `new session`, or `none`), with its feedback position. */
		function describe(drop: SessionsListChatDrop | undefined): string {
			if (!drop) {
				return 'none';
			}
			if (drop.kind === 'newSession') {
				return drop.groupId === undefined ? 'new session' : `new session in ${drop.groupId}`;
			}
			return `${drop.position} -> ${drop.session.title.get()} after ${drop.after?.title.get() ?? '(first)'}`;
		}

		test('reorders within the chat rows of the dragged chat\'s own session, or to its end anywhere on its row', () => {
			const own = listSession('Own', ['a', 'b', 'c']);
			const [a, b, c] = own.rows;
			const drop = (moved: IChat, target: IChat | undefined, position: 'before' | 'after') =>
				describe(getSessionsListChatDrop(own.session, moved, { session: own.session, chat: target, position }, true));
			assert.deepStrictEqual({
				firstBeforeFirstRow: drop(c, a, 'before'),
				middle: drop(a, c, 'before'),
				last: drop(a, c, 'after'),
				onOwnRowTopHalf: drop(a, undefined, 'before'),
				onOwnRowBottomHalf: drop(a, undefined, 'after'),
				onOwnRowWhenLast: drop(c, undefined, 'before'),
				staysPutBefore: drop(b, c, 'before'),
				staysPutAfter: drop(b, a, 'after'),
				onItself: drop(b, b, 'before'),
			}, {
				firstBeforeFirstRow: 'before -> Own after Own/main',
				middle: 'before -> Own after Own/b',
				last: 'after -> Own after Own/c',
				// Anywhere on the session's row: to its end.
				onOwnRowTopHalf: 'over -> Own after Own/c',
				onOwnRowBottomHalf: 'over -> Own after Own/c',
				// Dropping where the chat already is would not move it.
				onOwnRowWhenLast: 'none',
				staysPutBefore: 'none',
				staysPutAfter: 'none',
				onItself: 'none',
			});
		});

		test('places a chat in the session\'s chat order, though the rows show another order (e.g. by update time)', () => {
			// The session's chats are main, a, b, c; the rows show c, b, a.
			const own = listSession('Own', ['a', 'b', 'c']);
			const [a, b, c] = own.rows;
			const drop = (moved: IChat, target: IChat, position: 'before' | 'after') =>
				describe(getSessionsListChatDrop(own.session, moved, { session: own.session, chat: target, position }, true));
			assert.deepStrictEqual({
				// Above c in the rows: right before c among the chats.
				aBeforeC: drop(a, c, 'before'),
				cAfterA: drop(c, a, 'after'),
				// Right before b among the chats is where a already is.
				aBeforeB: drop(a, b, 'before'),
			}, {
				aBeforeC: 'before -> Own after Own/b',
				cAfterA: 'after -> Own after Own/a',
				aBeforeB: 'none',
			});
		});

		test('moves into another session before or after a nested row, or to its end anywhere on its row', () => {
			const source = listSession('Source', ['moved']);
			const target = listSession('Target', ['x', 'y']);
			const collapsed = listSession('Collapsed', []);
			const otherProvider = listSession('Other', ['z'], { providerId: 'other' });
			const [moved] = source.rows;
			const [x, y] = target.rows;
			const otherAgent = listSession('Other Agent', ['w'], { sessionType: 'claude' });
			const drop = (session: ReturnType<typeof listSession>, row: IChat | undefined, position: 'before' | 'after') =>
				describe(getSessionsListChatDrop(source.session, moved, { session: session.session, chat: row, position }, true));
			assert.deepStrictEqual({
				beforeFirstRow: drop(target, x, 'before'),
				betweenRows: drop(target, y, 'before'),
				afterLastRow: drop(target, y, 'after'),
				onRowTopHalf: drop(target, undefined, 'before'),
				onRowBottomHalf: drop(target, undefined, 'after'),

				onRowWithoutNestedRows: drop(collapsed, undefined, 'after'),
				otherProviderRow: drop(otherProvider, otherProvider.rows[0], 'after'),
				otherProviderOnto: drop(otherProvider, undefined, 'before'),
				otherAgentRow: drop(otherAgent, otherAgent.rows[0], 'after'),
				otherAgentOnto: drop(otherAgent, undefined, 'before'),
			}, {
				beforeFirstRow: 'before -> Target after Target/main',
				betweenRows: 'before -> Target after Target/x',
				afterLastRow: 'after -> Target after Target/y',
				// The whole session row takes it in, at the end of the session's chats.
				onRowTopHalf: 'over -> Target after Target/y',
				onRowBottomHalf: 'over -> Target after Target/y',
				onRowWithoutNestedRows: 'over -> Collapsed after Collapsed/main',
				// Neither its rows nor its row: another provider's session never takes the chat.
				otherProviderRow: 'none',
				otherProviderOnto: 'none',
				// Nor does a session of another agent of the same provider (e.g. Claude for a Copilot chat).
				otherAgentRow: 'none',
				otherAgentOnto: 'none',
			});
		});

		test('promotes to a new session only on empty space or a header, not on a session\'s row edges', () => {
			const source = listSession('Source', ['moved']);
			const [moved] = source.rows;
			const target = listSession('Target', ['x']);
			const drop = (target: ISessionsListChatDropTarget | undefined) => describe(getSessionsListChatDrop(source.session, moved, target, true));
			assert.deepStrictEqual({
				emptySpace: drop(undefined),
				headerRow: drop({ session: undefined, chat: undefined, position: 'before' }),
				groupHeaderRow: drop({ session: undefined, chat: undefined, position: 'before', groupId: 'group' }),
				sessionRowTopEdge: drop({ session: target.session, chat: undefined, position: 'before' }),
				ownSessionRowTopEdge: drop({ session: source.session, chat: undefined, position: 'before' }),
			}, {
				emptySpace: 'new session',
				headerRow: 'new session',
				groupHeaderRow: 'new session in group',
				sessionRowTopEdge: 'over -> Target after Target/x',
				// Already at the end of its own session: no move.
				ownSessionRowTopEdge: 'none',
			});
		});

		test('when the rows don\'t show the chat order, never reorders within the own session and appends to another session wherever it is dropped on it', () => {
			const own = listSession('Own', ['a', 'b', 'c']);
			const target = listSession('Target', ['x', 'y']);
			const [a] = own.rows;
			const [x, y] = target.rows;
			const drop = (session: ReturnType<typeof listSession>, row: IChat | undefined, position: 'before' | 'after') =>
				describe(getSessionsListChatDrop(own.session, a, { session: session.session, chat: row, position }, false));
			assert.deepStrictEqual({
				ownRowAfterLastRow: drop(own, own.rows[2], 'after'),
				ownRowBeforeRow: drop(own, own.rows[1], 'before'),
				ownRow: drop(own, undefined, 'before'),
				otherBeforeFirstRow: drop(target, x, 'before'),
				otherBetweenRows: drop(target, y, 'before'),
				otherAfterLastRow: drop(target, y, 'after'),
				otherRow: drop(target, undefined, 'before'),
				emptySpace: describe(getSessionsListChatDrop(own.session, a, undefined, false)),
			}, {
				ownRowAfterLastRow: 'none',
				ownRowBeforeRow: 'none',
				ownRow: 'none',
				otherBeforeFirstRow: 'over -> Target after Target/y',
				otherBetweenRows: 'over -> Target after Target/y',
				otherAfterLastRow: 'over -> Target after Target/y',
				otherRow: 'over -> Target after Target/y',
				emptySpace: 'new session',
			});
		});
	});

	suite('whole sessions dropped on a session', () => {
		function sessionDrop(rowsShowChatOrder: boolean, quarter: ListViewTargetSector, nestedRow: boolean): string {
			const source = createTestSession('Source').session;
			const target = multiChatSession('Target', { chats: [chat('main'), chat('t1'), chat('t2')] }).session;
			const nested = nestedRow ? target.chats.get()[1] : undefined;
			const drop = getSessionsListSessionDrop(source, { session: target, chat: nested, quarter, isManuallyOrdered: () => false, isLastInSection: () => false, canPlace: () => false }, rowsShowChatOrder);
			return drop?.kind === 'nest' ? `${drop.position} after ${drop.after?.title.get() ?? '(first)'}` : drop?.kind ?? 'none';
		}

		test('nests before or after a nested row only when the rows show the chat order, otherwise at the end of the session', () => {
			assert.deepStrictEqual({
				shownTop: sessionDrop(true, ListViewTargetSector.TOP, true),
				shownBottom: sessionDrop(true, ListViewTargetSector.BOTTOM, true),
				hiddenTop: sessionDrop(false, ListViewTargetSector.TOP, true),
				hiddenBottom: sessionDrop(false, ListViewTargetSector.BOTTOM, true),
				hiddenOnRow: sessionDrop(false, ListViewTargetSector.CENTER_TOP, false),
			}, {
				shownTop: 'before after main',
				shownBottom: 'after after t1',
				hiddenTop: 'over after t2',
				hiddenBottom: 'over after t2',
				hiddenOnRow: 'over after t2',
			});
		});
	});

	test('accepts only another started, unarchived, multi-chat session of the same provider and agent', () => {
		const source = multiChatSession('Source').session;
		const singleChat = createTestSession('Single Chat').session;
		assert.deepStrictEqual({
			valid: canMoveIntoSession(source, multiChatSession('Valid').session),
			self: canMoveIntoSession(source, source),
			otherProvider: canMoveIntoSession(source, multiChatSession('Other Provider', { providerId: 'other' }).session),
			otherAgent: canMoveIntoSession(source, { ...multiChatSession('Other Agent').session, sessionType: 'claude' }),
			archived: canMoveIntoSession(source, multiChatSession('Archived', { isArchived: true }).session),
			untitled: canMoveIntoSession(source, multiChatSession('Untitled', { status: SessionStatus.Untitled }).session),
			singleChat: canMoveIntoSession(source, singleChat),
		}, {
			valid: true,
			self: false,
			otherProvider: false,
			otherAgent: false,
			archived: false,
			untitled: false,
			singleChat: false,
		});
	});

	test('with chats on their own agents and Move Chats both on, also lists sessions of another agent that offer the moved chat\'s harness', () => {
		const moving = { ...chat('moving', ChatOriginKind.User), harness: 'claude' };
		const source = multiChatSession('Source', { chats: [chat('source-main'), moving] }).session;
		// Another agent of the same provider, without and with the harnesses of the moved chat and the source's main chat.
		const otherAgent = (title: string, harnesses: readonly string[]) => {
			const test = multiChatSession(title, { chats: [chat(`${title}-main`)] });
			test.capabilities.set({ supportsMultipleChats: true, supportsChatHarnesses: harnesses }, undefined);
			return { ...test.session, sessionType: 'claude', harness: 'claude' };
		};
		const sessions = [
			source,
			otherAgent('Claude', ['claude', 'codex']),
			otherAgent('Claude Copilot', ['claude', 'copilot']),
			otherAgent('Codex', ['codex']),
			{ ...otherAgent('Other Provider', ['claude', 'copilot']), providerId: 'other' },
		];
		const describeAll = (destinations: readonly ISessionsListMoveDestination[]) => destinations.map(destination => destination.session.title.get());
		const destinations = (crossAgent: boolean | undefined) => ({
			chat: describeAll(getChatMoveDestinations(source, moving, sessions, { canMoveChat: () => true }, crossAgent)),
			chatDrop: sessions.flatMap(session => {
				const drop = getSessionsListChatDrop(source, moving, { session, chat: undefined, position: 'after' }, true, crossAgent);
				return drop?.kind === 'session' ? [drop.session.title.get()] : [];
			}),
			// A whole session moves with the harness of its main chat: the session's.
			session: describeAll(getSessionMoveDestinations(source, sessions, { canMoveSessionUnder: () => true }, crossAgent)),
			sessionDrop: sessions.flatMap(session => {
				const drop = getSessionsListSessionDrop(source, { session, chat: undefined, quarter: ListViewTargetSector.CENTER_BOTTOM, isManuallyOrdered: () => false, isLastInSection: () => false, canPlace: () => false }, true, crossAgent);
				return drop?.kind === 'nest' ? [drop.session.title.get()] : [];
			}),
		});
		const configured = (moveChats: boolean, chatProviders: boolean) => isCrossAgentChatMoveEnabled(new TestConfigurationService({ [ChatMoveSettingId.Enabled]: moveChats, [ChatProvidersSettingId.Enabled]: chatProviders }));

		assert.deepStrictEqual({
			gates: { both: configured(true, true), moveChatsOnly: configured(true, false), chatProvidersOnly: configured(false, true) },
			off: destinations(false),
			on: destinations(true),
		}, {
			gates: { both: true, moveChatsOnly: false, chatProvidersOnly: false },
			// Either setting off: only sessions of the same agent, as without chats on their own agents.
			off: { chat: [], chatDrop: [], session: [], sessionDrop: [] },
			on: {
				chat: ['Claude', 'Claude Copilot'],
				chatDrop: ['Claude', 'Claude Copilot'],
				session: ['Claude Copilot'],
				sessionDrop: ['Claude Copilot'],
			},
		});
	});

	test('lists the sessions a nested session or a session can move into, each at its end, by the rules a drop uses', () => {
		const moving = chat('moving', ChatOriginKind.User);
		const source = multiChatSession('Source', { chats: [chat('source-main'), moving] }).session;
		const valid = multiChatSession('Valid', { chats: [chat('valid-main'), chat('valid-a', ChatOriginKind.User), chat('valid-tool', ChatOriginKind.Tool)] }).session;
		const empty = multiChatSession('Empty').session;
		const sessions = [
			source,
			valid,
			multiChatSession('Archived', { isArchived: true }).session,
			multiChatSession('Untitled', { status: SessionStatus.Untitled }).session,
			multiChatSession('Other Provider', { providerId: 'other' }).session,
			{ ...multiChatSession('Other Agent').session, sessionType: 'claude' },
			createTestSession('Single Chat').session,
			empty,
		];
		const describeAll = (destinations: readonly ISessionsListMoveDestination[]) => destinations.map(destination => `${destination.session.title.get()} after ${destination.after?.title.get() ?? '(first)'}`);
		const dropChat = sessions.flatMap(session => {
			const drop = getSessionsListChatDrop(source, moving, { session, chat: undefined, position: 'after' }, true);
			return drop?.kind === 'session' && session !== source ? [drop] : [];
		});
		const dropSession = sessions.flatMap(session => {
			const drop = getSessionsListSessionDrop(source, { session, chat: undefined, quarter: ListViewTargetSector.CENTER_BOTTOM, isManuallyOrdered: () => false, isLastInSection: () => false, canPlace: () => false }, true);
			return drop?.kind === 'nest' ? [drop] : [];
		});
		assert.deepStrictEqual({
			chat: describeAll(getChatMoveDestinations(source, moving, sessions, { canMoveChat: () => true })),
			chatDrop: describeAll(dropChat),
			session: describeAll(getSessionMoveDestinations(source, sessions, { canMoveSessionUnder: () => true })),
			sessionDrop: describeAll(dropSession),
			chatTheProviderCantMove: getChatMoveDestinations(source, moving, sessions, { canMoveChat: () => false }),
			sessionTheProviderCantMove: getSessionMoveDestinations(source, sessions, { canMoveSessionUnder: () => false }),
		}, {
			chat: ['Valid after valid-a', 'Empty after (first)'],
			chatDrop: ['Valid after valid-a', 'Empty after (first)'],
			session: ['Valid after valid-a', 'Empty after (first)'],
			sessionDrop: ['Valid after valid-a', 'Empty after (first)'],
			chatTheProviderCantMove: [],
			sessionTheProviderCantMove: [],
		});
	});

	test('does not gate moves on quick chats in either direction; the host decides with movable', () => {
		const quickChat = createTestSession('Quick Chat', { isQuickChat: true });
		quickChat.capabilities.set({ supportsMultipleChats: true }, undefined);
		const otherQuickChat = createTestSession('Other Quick Chat', { isQuickChat: true });
		otherQuickChat.capabilities.set({ supportsMultipleChats: true }, undefined);
		const workspaceSession = multiChatSession('Workspace').session;
		assert.deepStrictEqual({
			quickChatIntoWorkspace: canMoveIntoSession(quickChat.session, workspaceSession),
			workspaceIntoQuickChat: canMoveIntoSession(workspaceSession, quickChat.session),
			quickChatIntoQuickChat: canMoveIntoSession(quickChat.session, otherQuickChat.session),
		}, {
			quickChatIntoWorkspace: true,
			workspaceIntoQuickChat: true,
			quickChatIntoQuickChat: true,
		});
	});

	suite('running a dropped move', () => {

		const main = chat('main');
		const moved = chat('Chat', ChatOriginKind.User);
		const own = multiChatSession('Own', { chats: [main, chat('a', ChatOriginKind.User), moved] }).session;
		const target = multiChatSession('Target', { chats: [chat('target main')] }).session;
		const single = createTestSession('Single').session;
		const reorder: SessionsListMove = { kind: 'chat', session: own, chat: moved, destination: { kind: 'session', session: own, after: undefined } };
		const moveInto: SessionsListMove = { kind: 'chat', session: own, chat: moved, destination: { kind: 'session', session: target, after: undefined } };
		const promote: SessionsListMove = { kind: 'chat', session: own, chat: moved, destination: { kind: 'newSession' } };
		const moveSession: SessionsListMove = { kind: 'session', session: single, destination: target, after: target.chats.get()[0] };

		const describeMove = (move: SessionsListMove) => move.kind === 'session'
			? `moveSessionUnder ${move.session.title.get()} -> ${move.destination.title.get()} after ${move.after?.title.get() ?? '(first)'}`
			: `moveChat ${move.chat.title.get()} -> ${move.destination.kind === 'session' ? `${move.destination.session.title.get()} after ${move.destination.after?.title.get() ?? '(first)'}` : 'new session'}`;

		/** Runs moves as the sessions list does, recording the notifications shown, the moves made, what was logged and the moves watched to reveal them. */
		function harness() {
			const shown: string[] = [];
			const calls: string[] = [];
			const watched: string[] = [];
			const logged: unknown[][] = [];
			const failures: { refuse?: string; fail?: Error } = {};
			const notificationService = new class extends mock<INotificationService>() {
				override error(message: string) { shown.push(`error: ${message}`); }
				override info(message: string) { shown.push(`info: ${message}`); return undefined!; }
			}();
			const fail = () => {
				if (failures.refuse) {
					throw new SessionMoveRefusedError(failures.refuse);
				}
				if (failures.fail) {
					throw failures.fail;
				}
			};
			const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
				override async moveChat(session: ISession, chat: IChat, destination: ISessionChatMoveTarget): Promise<void> {
					fail();
					calls.push(describeMove({ kind: 'chat', session, chat, destination }));
				}
				override async moveSessionUnder(session: ISession, destination: ISession, after: IChat | undefined): Promise<void> {
					fail();
					calls.push(describeMove({ kind: 'session', session, destination, after }));
				}
			}();
			const logService = new class extends NullLogService {
				override error(message: string | Error, ...args: unknown[]): void { logged.push([message, ...args]); }
			}();
			const run = async (move: SessionsListMove) => runSessionsListMove(move, sessionsManagementService, notificationService, logService, {
				watch: watchedMove => {
					watched.push(describeMove(watchedMove));
					return result => watched.push(`moved: ${result}`);
				},
			});
			return { shown, calls, watched, logged, failures, run };
		}

		test('runs every move without asking, and a success shows no notification', async () => {
			const test = harness();
			const results = [];
			for (const move of [reorder, moveInto, promote, moveSession]) {
				results.push(await test.run(move));
			}
			assert.deepStrictEqual({ results, shown: test.shown, calls: test.calls, watched: test.watched, logged: test.logged }, {
				results: [true, true, true, true],
				shown: [],
				calls: [
					'moveChat Chat -> Own after (first)',
					'moveChat Chat -> Target after (first)',
					'moveChat Chat -> new session',
					// A session is appended after the destination's last chat.
					'moveSessionUnder Single -> Target after target main',
				],
				watched: [
					'moveChat Chat -> Own after (first)', 'moved: true',
					'moveChat Chat -> Target after (first)', 'moved: true',
					'moveChat Chat -> new session', 'moved: true',
					'moveSessionUnder Single -> Target after target main', 'moved: true',
				],
				logged: [],
			});
		});

		test('announces each successful move once to screen readers', async () => {
			const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			setARIAContainer(container);
			const announcements: string[] = [];
			const observer = new MutationObserver(records => records.forEach(record => record.addedNodes.length && announcements.push(record.target.textContent ?? '')));
			container.querySelectorAll('.monaco-status, .monaco-alert').forEach(region => observer.observe(region, { childList: true }));
			try {
				const test = harness();
				for (const move of [moveInto, promote, moveSession]) {
					await test.run(move);
				}
				await timeout(0);
			} finally {
				observer.disconnect();
				// Later announcements must not go to the removed container.
				setARIAContainer(mainWindow.document.body);
				container.remove();
			}
			assert.deepStrictEqual(announcements, [
				'Moved \'Chat\' into \'Target\'',
				'Moved \'Chat\' to a new session',
				'Moved session \'Single\' into \'Target\'',
			]);
		});

		test('a refused move shows why in an error notification and an unexpected failure says only that it failed, logging the details', async () => {
			// E.g. a host error whose message is a stack trace.
			const failure = new Error('SessionWorkingDirectoryMissingError: missing\n    at WorktreeIsolation._resolveWorkingDirectoryForResume (file:///host/worktreeIsolation.js:1:2)');
			const test = harness();
			test.failures.refuse = 'Chats can\'t be moved into or out of an archived session.';
			const refused = await test.run(promote);
			test.failures.refuse = undefined;
			test.failures.fail = failure;
			const failed = await test.run(moveSession);
			assert.deepStrictEqual({ results: [refused, failed], shown: test.shown, watched: test.watched, logged: test.logged }, {
				results: [false, false],
				shown: [
					'error: Could not move \'Chat\'. Chats can\'t be moved into or out of an archived session.',
					'error: Could not move session \'Single\'.',
				],
				watched: ['moveChat Chat -> new session', 'moved: false', 'moveSessionUnder Single -> Target after target main', 'moved: false'],
				logged: [['[sessionsList] Moving a session failed', failure]],
			});
		});
	});

	test('appends a moved chat after the destination\'s last chat that is neither a subagent nor a hidden chat', () => {
		const main = chat('main');
		const peer = chat('peer', ChatOriginKind.User);
		const subagent = chat('subagent', ChatOriginKind.Tool);
		const hidden = { ...chat('hidden', ChatOriginKind.User), interactivity: constObservable(ChatInteractivity.Hidden) };
		assert.deepStrictEqual({
			withSubagent: getChatMoveAppendAnchor(multiChatSession('With Subagent', { chats: [main, peer, subagent] }).session)?.resource.toString(),
			// The host refuses a hidden chat as an anchor (`invalidAnchor`).
			withTrailingHidden: getChatMoveAppendAnchor(multiChatSession('With Hidden', { chats: [main, peer, hidden] }).session)?.resource.toString(),
			mainOnly: getChatMoveAppendAnchor(multiChatSession('Main Only', { chats: [main] }).session)?.resource.toString(),
			empty: getChatMoveAppendAnchor(multiChatSession('Empty').session),
		}, {
			withSubagent: 'test-chat://peer',
			withTrailingHidden: 'test-chat://peer',
			mainOnly: 'test-chat://main',
			empty: undefined,
		});
	});
});

suite('Move Chats Drag and Drop - sessions list feedback', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function listChat(id: string, updatedAt = 0): IChat {
		return upcastPartial<IChat>({
			resource: URI.parse(`test-chat://${id}`),
			createdAt: new Date(0),
			workspace: constObservable(undefined),
			title: constObservable(id),
			updatedAt: constObservable(new Date(updatedAt)),
			status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined),
			isArchived: constObservable(false),
			isRead: constObservable(true),
			changes: constObservable([]),
			changesets: constObservable([]),
			interactivity: constObservable(ChatInteractivity.Full),
			origin: { kind: ChatOriginKind.User },
		});
	}

	let createdAt: number;
	setup(() => createdAt = Date.now());

	/**
	 * A session of `title` whose own row is its main chat `<title> main` and whose nested rows are `ids`, updated at their
	 * index in `ids` (so sorting by update time shows them in reverse). Each session is created before the previous
	 * one, so the list shows them in the order they are made.
	 */
	function listSession(title: string, ids: readonly string[], main = listChat(`${title} main`), options?: ITestSessionOptions): ISession {
		const test = createTestSession(title, options);
		test.capabilities.set({ supportsMultipleChats: true }, undefined);
		const chats = observableValue<readonly IChat[]>(`chats-${title}`, [main, ...ids.map((id, index) => listChat(id, index + 1))]);
		const created = new Date(createdAt--);
		// Updated when created, so both sortings show the sessions in the order they are made.
		return { ...test.session, createdAt: created, updatedAt: constObservable(created), chats, mainChat: constObservable(main) };
	}

	/** Sets the chats of `session`, made by {@link listSession}. */
	function setChats(session: ISession, chats: readonly IChat[]): void {
		(session.chats as ISettableObservable<readonly IChat[]>).set(chats, undefined);
	}

	async function nextFrame(): Promise<void> {
		await new Promise<void>(resolve => {
			disposables.add(scheduleAtNextAnimationFrame(mainWindow, () => resolve(), -1000));
		});
	}

	/**
	 * Renders the sessions list with moving chats on, recording the moves it makes and any dialog it shows. With
	 * `realListModel`, the list keeps its state in the real list model service, recording the storage keys it writes.
	 * With `cappedGroup`, the group shows its first sessions behind "Show more", as after the user chose "Show less".
	 * With `realGroups`, the `grouped` sessions are in a group of the real groups service.
	 */
	function render(sessions: ISession[], options?: { readonly pinned?: readonly string[]; readonly grouped?: readonly string[]; readonly cappedGroup?: boolean; readonly grouping?: SessionsGrouping; readonly sorting?: SessionsSorting; readonly height?: number; readonly simulateMoves?: boolean; readonly sessionMoveOutcome?: Promise<boolean>; readonly fixed?: readonly string[]; readonly realListModel?: boolean; readonly realGroups?: boolean; readonly activeSession?: IObservable<ITestSessionWithChat | undefined> }) {
		const moves: string[] = [];
		const group = { id: 'group', name: 'Move Demo', createdAt: 1 };
		const harness = createListHarness(disposables, sessions, {
			activeSession: options?.activeSession,
			pinnedSessionIds: new Set(options?.pinned),
			groups: options?.grouped ? [group] : [],
			memberships: new Map(options?.grouped?.map(sessionId => [sessionId, group.id])),
			cappedGroupIds: options?.cappedGroup ? [group.id] : undefined,
		});
		const configurationService = new TestConfigurationService({ [ChatMoveSettingId.Enabled]: true });
		harness.instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(confirmation: IConfirmation): Promise<IConfirmationResult> {
				moves.push(`dialog: ${confirmation.message}`);
				return { confirmed: true };
			}
		}());
		harness.instantiationService.stub(IConfigurationService, configurationService);
		harness.instantiationService.stub(IContextKeyService, new class extends MockContextKeyService {
			override contextMatchesRules(rules: ContextKeyExpression): boolean { return rules === ChatContextKeys.enabled || super.contextMatchesRules(rules); }
		}());
		const sessionsChanged = disposables.add(new Emitter<ISessionChangeEvent>());
		const chatMoved = disposables.add(new Emitter<IChatMovedEvent>());
		// With `simulateMoves`, a move changes the sessions as the provider would, then reports where the chat went.
		const insertAfter = (chats: readonly IChat[], chat: IChat, after: IChat | undefined) => {
			const index = after ? chats.indexOf(after) + 1 : 0;
			return [...chats.slice(0, index), chat, ...chats.slice(index)];
		};
		harness.instantiationService.stub(ISessionsManagementService, new class extends TestSessionsManagementService {
			override readonly onDidChangeSessions = sessionsChanged.event;
			override readonly onDidMoveChat = chatMoved.event;
			override readonly onDidDeleteSession = Event.None;
			override readonly onDidArchiveSession = Event.None;
			override readonly onWillSendRequest = Event.None;
			override readonly onDidReplaceNewDraftSession = Event.None;
			override readonly onDidReplaceSession = Event.None;
			override readonly onDidStartSession = Event.None;
			override readonly onDidDiscardNewSession = Event.None;
			override readonly onDidAcceptNewSessionRequest = Event.None;
			override readonly onDidEndNewSessionRequest = Event.None;
			override getInFlightNewSessionRequests(): readonly ISession[] { return []; }
			override canMoveChat(session: ISession, chat: IChat): boolean { return chat !== session.mainChat.get() && !options?.fixed?.includes(chat.title.get()); }
			override canMoveSessionUnder(session: ISession): boolean { return session.chats.get().length <= 1; }
			override async moveChat(session: ISession, chat: IChat, destination: ISessionChatMoveTarget): Promise<void> {
				moves.push(`${chat.title.get()} -> ${destination.kind === 'session' ? `${destination.session.title.get()} after ${destination.after?.title.get() ?? '(first)'}` : 'new session'}`);
				if (options?.simulateMoves && destination.kind === 'session' && destination.session === session) {
					// The provider reorders its chats, which is the only order the list shows.
					setChats(session, insertAfter(session.chats.get().filter(candidate => candidate !== chat), chat, destination.after));
					sessionsChanged.fire({ added: [], removed: [], changed: [session] });
					return;
				}
				if (options?.simulateMoves && destination.kind === 'session') {
					const arrived = listChat(chat.title.get(), chat.updatedAt.get()?.getTime());
					setChats(session, session.chats.get().filter(candidate => candidate !== chat));
					setChats(destination.session, insertAfter(destination.session.chats.get(), arrived, destination.after));
					sessionsChanged.fire({ added: [], removed: [], changed: [session, destination.session] });
					chatMoved.fire({ from: { session, chat: chat.resource }, to: { session: destination.session, chat: arrived.resource } });
					return;
				}
				if (!options?.simulateMoves || destination.kind !== 'newSession') {
					return;
				}
				const promoted = listChat(chat.title.get(), chat.updatedAt.get()?.getTime());
				const created = listSession(chat.title.get(), [], promoted);
				setChats(session, session.chats.get().filter(candidate => candidate !== chat));
				sessions.push(created);
				sessionsChanged.fire({ added: [created], removed: [], changed: [session] });
				chatMoved.fire({ from: { session, chat: chat.resource }, to: { session: created, chat: promoted.resource } });
			}
			override async moveSessionUnder(session: ISession, destination: ISession, after: IChat | undefined): Promise<void> {
				moves.push(`session ${session.title.get()} -> ${destination.title.get()} after ${after?.title.get() ?? '(first)'}`);
				// With `sessionMoveOutcome`, the provider moves the session or refuses once it settles.
				if (options?.sessionMoveOutcome && !await options.sessionMoveOutcome) {
					throw new SessionMoveRefusedError('The session can\'t be opened.');
				}
				if (!options?.simulateMoves) {
					return;
				}
				const main = session.mainChat.get();
				const arrived = listChat(main.title.get(), main.updatedAt.get()?.getTime());
				sessions.splice(sessions.indexOf(session), 1);
				setChats(destination, insertAfter(destination.chats.get(), arrived, after));
				sessionsChanged.fire({ added: [], removed: [session], changed: [destination] });
				chatMoved.fire({ from: { session, chat: main.resource }, to: { session: destination, chat: arrived.resource } });
			}
		}(sessions));
		if (options?.realGroups) {
			harness.instantiationService.stub(ISessionSectionOrderService, harness.store.add(harness.instantiationService.createInstance(SessionSectionOrderService)));
			const groupsService = harness.store.add(harness.instantiationService.createInstance(SessionGroupsService));
			harness.instantiationService.stub(ISessionGroupsService, groupsService);
			groupsService.createGroup(group.name, options.grouped ?? []);
		}
		const writtenStorageKeys: string[] = [];
		if (options?.realListModel) {
			const storageService = harness.instantiationService.get(IStorageService);
			harness.store.add(storageService.onDidChangeValue(StorageScope.PROFILE, undefined, harness.store)(e => writtenStorageKeys.push(e.key)));
			harness.instantiationService.stub(ISessionsListModelService, harness.store.add(harness.instantiationService.createInstance(SessionsListModelService)));
		}
		const container = harness.createContainer(300, 600);
		const findWidgetContainer = harness.createContainer(300, 40);
		const list = harness.store.add(harness.instantiationService.createInstance(TestSessionsList, container, {
			grouping: () => options?.grouping ?? SessionsGrouping.Date,
			sorting: () => options?.sorting ?? SessionsSorting.Created,
			findWidgetContainer,
			onSessionOpen: () => { },
		}));
		list.layout(options?.height ?? 600, 300);

		const labelOf = (row: HTMLElement) => row.querySelector('.session-title, .session-chat-title, .session-section-label')?.textContent;
		const rowOf = (label: string) => {
			const rows = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')];
			const row = rows.find(candidate => labelOf(candidate) === label);
			if (!row) {
				throw new Error(`No row '${label}' in ${JSON.stringify(rows.map(labelOf))}`);
			}
			return row;
		};
		const setExpanded = (title: string, expanded: boolean) => {
			const row = rowOf(title);
			if (row.getAttribute('aria-expanded') !== String(expanded)) {
				row.querySelector<HTMLElement>('.session-chat-twistie.collapsible')!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
			}
		};
		/** Drags `source` over `target` (a row label, or `undefined` for the list's empty space) at `fraction` of the row's height. */
		const dragOver = (source: string, target: string | undefined, fraction = 0.5) => {
			const dataTransfer = new DataTransfer();
			// The row is gone once its session moved away; `dragend` goes to it as to a detached drag source.
			const sourceRow = rowOf(source);
			sourceRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
			const targetElement = target ? rowOf(target) : container.querySelector<HTMLElement>('.monaco-list-rows')!;
			const bounds = targetElement.getBoundingClientRect();
			const clientY = target ? bounds.top + bounds.height * fraction : bounds.bottom - 2;
			const init = { bubbles: true, cancelable: true, dataTransfer, clientX: bounds.left + 10, clientY };
			// Synthetic events don't compute `offsetY`, which the list reads for the row's sector.
			const event = (type: string) => {
				const dragEvent = new DragEvent(type, init);
				Object.defineProperty(dragEvent, 'offsetY', { value: clientY - bounds.top });
				return dragEvent;
			};
			targetElement.dispatchEvent(event('dragover'));
			const feedback = {
				moveDrag: container.querySelector('.sessions-list-control')?.classList.contains('move-drag') ?? false,
				list: container.querySelector('.monaco-list')?.classList.contains('drop-target') ?? false,
				rows: [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
					.filter(row => /drop-target/.test(row.className))
					.map(row => `${labelOf(row)}: ${[...row.classList].filter(name => name.startsWith('drop-target')).join(' ')}`),
			};
			return {
				feedback,
				drop: async () => {
					targetElement.dispatchEvent(event('drop'));
					sourceRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
					await nextFrame();
				},
				end: () => sourceRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer })),
			};
		};
		const expandSection = (label: string) => {
			if (rowOf(label).getAttribute('aria-expanded') === 'false') {
				rowOf(label).querySelector<HTMLElement>('.session-section')!.click();
			}
		};
		const nestedFeedback = () => container.querySelector('.sessions-list-control')?.classList.contains('move-drag-nested') ?? false;
		/** Filters the list by `pattern`, as typing in its find widget does. */
		const find = (pattern: string) => {
			list.openFind();
			const input = findWidgetContainer.querySelector<HTMLInputElement>('input')!;
			input.value = pattern;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		};
		const labels = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].map(labelOf);
		/** Closes the find widget, which disposes itself after its closing animation. */
		const closeFind = async () => {
			list.closeFind();
			await timeout(350);
		};
		/** The rows the list renders now (it renders only those in view), the focused ones and the selected ones. */
		const rendered = () => ({
			rows: labels(),
			focused: [...container.querySelectorAll<HTMLElement>('.monaco-list-row.focused')].map(labelOf),
			selected: [...container.querySelectorAll<HTMLElement>('.monaco-list-row.selected')].map(labelOf),
		});
		/** The nested chat rows of the list, top to bottom. */
		const chatRows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
			.filter(row => row.querySelector('.session-chat-title'))
			.sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
			.map(labelOf)
			.join(' ');
		/** The labels of the rows the list renders, top to bottom, nested chat rows indented. */
		const rows = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
			.sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
			.map(row => `${row.querySelector('.session-chat-title') ? '  ' : ''}${labelOf(row)}`);
		return { list, rows, instantiationService: harness.instantiationService, moves, writtenStorageKeys, chatRows, setExpanded, expandSection, dragOver, nestedFeedback, find, closeFind, labels, rendered, sortChanges: harness.sortChanges, rowOf, dispose: () => harness.store.dispose() };
	}

	test('the end of a chat row\'s drag goes to the chat drag end handler with its session and chat, a session row\'s with its session only', async () => {
		const source = listSession('Source', ['s1']);
		const list = render([source]);
		list.setExpanded('Source', true);
		const ended: string[] = [];
		const handler = registerSessionChatDragEndHandler(async (e, offsetElement, session, chat, name) => {
			ended.push(`${session.title.get()} ${chat?.toString() ?? '(its chat)'} ${name} ${offsetElement.classList.contains('monaco-list-row')}`);
			return false;
		});

		try {
			list.dragOver('s1', undefined).end();
			list.dragOver('Source', undefined).end();
		} finally {
			handler.dispose();
			list.dispose();
		}

		assert.deepStrictEqual(ended, [`Source ${source.chats.get().find(chat => chat.title.get() === 's1')!.resource.toString()} s1 true`, 'Source (its chat) Source true']);
	});

	test('a nested session dropped anywhere on a session row goes to its end, highlighting the session like a folder', async () => {
		const target = listSession('Target', ['t1', 't2']);
		const source = listSession('Source', ['s1']);
		const list = render([target, source]);
		list.setExpanded('Target', true);
		list.setExpanded('Source', true);

		const nearTopEdge = list.dragOver('s1', 'Target', 0.1);
		const feedback = nearTopEdge.feedback;
		await nearTopEdge.drop();
		const nearBottomEdge = list.dragOver('s1', 'Target', 0.9);
		const bottomFeedback = nearBottomEdge.feedback;
		await nearBottomEdge.drop();

		assert.deepStrictEqual({ feedback, bottomFeedback, moves: list.moves }, {
			// The session's row and its nested rows, not an insertion line.
			feedback: { moveDrag: true, list: false, rows: ['Target: drop-target', 't1: drop-target', 't2: drop-target'] },
			bottomFeedback: { moveDrag: true, list: false, rows: ['Target: drop-target', 't1: drop-target', 't2: drop-target'] },
			moves: ['s1 -> Target after t2', 's1 -> Target after t2'],
		});
	});

	test('a nested session dropped on a nested row goes before or after it, with an insertion line', async () => {
		const own = listSession('Own', ['a', 'b', 'c']);
		const other = listSession('Other', ['x']);
		const list = render([own, other]);
		list.setExpanded('Own', true);
		list.setExpanded('Other', true);

		const results: unknown[] = [];
		for (const [source, target, fraction] of [['c', 'a', 0.4], ['a', 'c', 0.6], ['a', 'x', 0.3], ['a', 'x', 0.8]] as const) {
			const drag = list.dragOver(source, target, fraction);
			results.push(drag.feedback.rows);
			await drag.drop();
		}

		assert.deepStrictEqual({ results, moves: list.moves }, {
			// The list draws a line after a row as the line before the next row, where there is one.
			results: [['a: drop-target-before'], ['Other: drop-target-before'], ['x: drop-target-before'], ['x: drop-target-after']],
			moves: ['c -> Own after Own main', 'a -> Own after c', 'a -> Other after Other main', 'a -> Other after x'],
		});
	});

	test('hovering a collapsed session expands it after a moment, so the drop can go between its nested rows', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const target = listSession('Target', ['t1', 't2']);
		const source = listSession('Source', ['s1']);
		const list = render([target, source]);
		list.setExpanded('Target', false);
		list.setExpanded('Source', true);

		const drag = list.dragOver('s1', 'Target', 0.5);
		const before = list.rowOf('Target').getAttribute('aria-expanded');
		await timeout(600);
		const after = list.rowOf('Target').getAttribute('aria-expanded');
		drag.end();
		// The list's own timers (e.g. relative times) would keep the virtual clock running.
		list.dispose();

		assert.deepStrictEqual({ before, after }, { before: 'false', after: 'true' });
	}));

	test('a nested session dropped on empty space or a header moves into a new session', async () => {
		const own = listSession('Own', ['a', 'b']);
		const list = render([own]);
		list.setExpanded('Own', true);

		const emptySpace = list.dragOver('a', undefined);
		const emptyFeedback = emptySpace.feedback;
		await emptySpace.drop();
		const header = list.dragOver('b', 'Recent');
		const headerFeedback = header.feedback;
		await header.drop();

		assert.deepStrictEqual({ emptyFeedback, headerFeedback, moves: list.moves }, {
			// The whole list receives it.
			emptyFeedback: { moveDrag: true, list: true, rows: [] },
			headerFeedback: { moveDrag: true, list: true, rows: [] },
			moves: ['a -> new session', 'b -> new session'],
		});
	});

	test('each provider reorder of a nested chat shows where it was dropped, and the list stores no order of its own', async () => {
		const own = listSession('Own', ['a', 'b', 'c', 'd', 'e']);
		const list = render([own], { simulateMoves: true, realListModel: true });
		list.setExpanded('Own', true);

		const rows: string[] = [list.chatRows()];
		// Any earlier interaction (here, moves the provider already applied) must not make a later reorder snap back.
		for (const [source, target] of [['e', 'c'], ['e', 'b'], ['a', 'd'], ['d', 'e']] as const) {
			await list.dragOver(source, target, 0.3).drop();
			rows.push(list.chatRows());
		}

		assert.deepStrictEqual({ moves: list.moves, rows, chatOrderWrites: list.writtenStorageKeys.filter(key => key.includes('chatOrder')) }, {
			moves: ['e -> Own after b', 'e -> Own after a', 'a -> Own after c', 'd -> Own after Own main'],
			rows: ['a b c d e', 'a b e c d', 'a e b c d', 'e b c a d', 'd e b c a'],
			chatOrderWrites: [],
		});
	});

	test('a nested chat its provider can\'t move is not dropped, so a reorder of its movable siblings keeps the arrangement', async () => {
		const own = listSession('Own', ['a', 'fixed', 'c', 'd', 'e']);
		const list = render([own], { simulateMoves: true, fixed: ['fixed'], realListModel: true });
		list.setExpanded('Own', true);

		const fixedDrag = list.dragOver('fixed', 'd', 0.7);
		const fixedFeedback = fixedDrag.feedback;
		await fixedDrag.drop();
		const afterFixedDrop = list.chatRows();
		await list.dragOver('e', 'c', 0.3).drop();

		assert.deepStrictEqual({ fixedFeedback, afterFixedDrop, moves: list.moves, rows: list.chatRows(), chatOrderWrites: list.writtenStorageKeys.filter(key => key.includes('chatOrder')) }, {
			// No drop line and no move: only the provider orders nested chats.
			fixedFeedback: { moveDrag: false, list: false, rows: [] },
			afterFixedDrop: 'a fixed c d e',
			// The row above the drop line is the chat the provider places it after, so nothing snaps back.
			moves: ['e -> Own after fixed'],
			rows: 'a fixed e c d',
			chatOrderWrites: [],
		});
	});

	test('Move Up and Move Down move a nested chat through its provider, and are unavailable for a chat it can\'t move', async () => {
		const own = listSession('Own', ['a', 'fixed', 'c']);
		const list = render([own], { simulateMoves: true, fixed: ['fixed'] });
		list.setExpanded('Own', true);
		const [, a, fixed, c] = own.chats.get();
		const contextKeyService = list.instantiationService.get(IContextKeyService);
		const focus = (chat: IChat) => {
			list.list.focus();
			list.list.setFocusedItem({ session: own.resource, chat: chat.resource });
			return { up: contextKeyService.getContextKeyValue('sessionChatItem.canMoveUp'), down: contextKeyService.getContextKeyValue('sessionChatItem.canMoveDown') };
		};
		const keybindingWhen = (command: string, values: Record<string, unknown>) => KeybindingsRegistry.getDefaultKeybindings()
			.find(rule => rule.command === command)?.when?.evaluate({ getValue: <T>(key: string) => values[key] as T });
		const focusedChatValues = { [ChatContextKeys.enabled.key]: true, isSessionsWindow: true, focusedView: SessionsViewId, listFocus: true, 'sessionsList.focusedChatItem': true, [SessionsViewSortingContext.key]: SessionsSorting.Created };

		const keys = { a: focus(a), fixed: focus(fixed), c: focus(c) };
		const movedFixed = list.list.moveChat(new SessionChatItem(own, fixed), 'up');
		const movedC = list.list.moveChat(new SessionChatItem(own, c), 'up');
		await nextFrame();
		const movedFirst = list.list.moveChat(new SessionChatItem(own, a), 'up');

		assert.deepStrictEqual({
			keys,
			keybinding: {
				canMoveUp: keybindingWhen('sessionsViewPane.moveChatUp', { ...focusedChatValues, 'sessionChatItem.canMoveUp': true }),
				cannotMoveUp: keybindingWhen('sessionsViewPane.moveChatUp', { ...focusedChatValues, 'sessionChatItem.canMoveUp': false }),
				cannotMoveDown: keybindingWhen('sessionsViewPane.moveChatDown', { ...focusedChatValues, 'sessionChatItem.canMoveDown': false }),
			},
			moved: { fixed: movedFixed, c: movedC, first: movedFirst },
			moves: list.moves,
			rows: list.chatRows(),
			focused: list.rendered().focused,
		}, {
			// Only the provider orders nested chats: the first chat has nowhere to go up, `fixed` can't move at all.
			keys: { a: { up: false, down: true }, fixed: { up: false, down: false }, c: { up: true, down: false } },
			keybinding: { canMoveUp: true, cannotMoveUp: false, cannotMoveDown: false },
			moved: { fixed: false, c: true, first: false },
			// Up past `fixed` places `c` after the chat above `fixed`.
			moves: ['c -> Own after a'],
			rows: 'a c fixed',
			// The moved chat keeps focus and selection.
			focused: ['c'],
		});
	});

	test('under Ordering: Updated, Move Up and Move Down are unavailable in the keys, the keybindings and the context menu, and do nothing', async () => {
		const own = listSession('Own', ['a', 'b', 'c']);
		const list = render([own], { simulateMoves: true, sorting: SessionsSorting.Updated });
		list.setExpanded('Own', true);
		const [, a, b] = own.chats.get();
		const contextKeyService = list.instantiationService.get(IContextKeyService);
		list.list.focus();
		list.list.setFocusedItem({ session: own.resource, chat: b.resource });
		const keys = { up: contextKeyService.getContextKeyValue('sessionChatItem.canMoveUp'), down: contextKeyService.getContextKeyValue('sessionChatItem.canMoveDown') };
		const evaluate = (when: ContextKeyExpression | null | undefined, sorting: SessionsSorting) => when?.evaluate({
			getValue: <T>(key: string) => ({ [ChatContextKeys.enabled.key]: true, isSessionsWindow: true, focusedView: SessionsViewId, listFocus: true, 'sessionsList.focusedChatItem': true, 'sessionChatItem.canMoveUp': true, 'sessionChatItem.canMoveDown': true, [SessionsViewSortingContext.key]: sorting } as Record<string, unknown>)[key] as T,
		});
		const availability = (sorting: SessionsSorting) => ({
			keybindings: ['sessionsViewPane.moveChatUp', 'sessionsViewPane.moveChatDown'].map(command => evaluate(KeybindingsRegistry.getDefaultKeybindings().find(rule => rule.command === command)?.when, sorting)),
			menu: ['sessionsViewPane.moveChatUp', 'sessionsViewPane.moveChatDown'].map(command => evaluate(MenuRegistry.getMenuItems(Menus.SessionChatItemContext).filter(isIMenuItem).find(item => item.command.id === command)?.when, sorting)),
		});
		const moved = { a: list.list.moveChat(new SessionChatItem(own, a), 'down'), b: list.list.moveChat(new SessionChatItem(own, b), 'up') };
		await timeout(0);

		assert.deepStrictEqual({ keys, created: availability(SessionsSorting.Created), updated: availability(SessionsSorting.Updated), moved, moves: list.moves }, {
			keys: { up: false, down: false },
			created: { keybindings: [true, true], menu: [true, true] },
			updated: { keybindings: [false, false], menu: [false, false] },
			moved: { a: false, b: false },
			moves: [],
		});
	});

	test('under Ordering: Updated, a nested chat can\'t be reordered in its session, and dropped on another session\'s nested row it goes to that session\'s end', async () => {
		const own = listSession('Own', ['a', 'b']);
		const other = listSession('Other', ['x', 'y']);
		const list = render([own, other], { sorting: SessionsSorting.Updated, simulateMoves: true });
		list.setExpanded('Own', true);
		list.setExpanded('Other', true);

		const withinOwn = list.dragOver('a', 'b', 0.8);
		const withinOwnFeedback = withinOwn.feedback;
		await withinOwn.drop();
		const onOtherRow = list.dragOver('a', 'x', 0.2);
		const onOtherRowFeedback = onOtherRow.feedback;
		await onOtherRow.drop();

		assert.deepStrictEqual({ withinOwnFeedback, onOtherRowFeedback, nestedFeedback: list.nestedFeedback(), moves: list.moves }, {
			withinOwnFeedback: { moveDrag: false, list: false, rows: [] },
			onOtherRowFeedback: { moveDrag: true, list: false, rows: ['Other: drop-target', 'y: drop-target', 'x: drop-target'] },
			nestedFeedback: false,
			moves: ['a -> Other after y'],
		});
	});

	test('Move Up moves the chat and reveals and focuses it', async () => {
		const own = listSession('Own', ['a', 'b', 'c']);
		const list = render([own], { simulateMoves: true });
		list.setExpanded('Own', true);
		const c = own.chats.get()[3];

		list.list.moveChat(new SessionChatItem(own, c), 'up');
		await nextFrame();

		assert.deepStrictEqual({ moves: list.moves, moved: list.chatRows(), focused: list.rendered().focused, selected: list.rendered().selected }, {
			moves: ['c -> Own after a'],
			moved: 'a c b',
			focused: ['c'],
			selected: [],
		});
	});

	/** The grouping section each grouping mode renders the sessions of {@link renderSection} in, with the session options that place them there. */
	const groupingSections = {
		workspace: { grouping: SessionsGrouping.Workspace, label: 'Workspace', options: undefined },
		repository: { grouping: SessionsGrouping.Repository, label: 'project', options: { repository: 'owner/project' } },
		environment: { grouping: SessionsGrouping.Environment, label: 'This Computer', options: { environment: 'local' } },
	} as const;

	/** Renders `Single` (a session that can nest) above `Tree` (with nested rows) and `Last`, all in `section`; `none` is a date section. */
	function renderSection(section: 'pinned' | 'grouped' | keyof typeof groupingSections | 'none', options?: { readonly lastRows?: readonly string[] }) {
		const groupingSection = section === 'workspace' || section === 'repository' || section === 'environment' ? groupingSections[section] : undefined;
		const single = listSession('Single', [], undefined, groupingSection?.options);
		const tree = listSession('Tree', ['t1', 't2'], undefined, groupingSection?.options);
		const last = listSession('Last', options?.lastRows ?? [], undefined, groupingSection?.options);
		const ids = [single, tree, last].map(session => session.sessionId);
		const list = render([single, tree, last], {
			pinned: section === 'pinned' ? ids : undefined,
			grouped: section === 'grouped' ? ids : undefined,
			grouping: groupingSection?.grouping,
		});
		if (section !== 'none') {
			list.expandSection(section === 'pinned' ? 'Pinned' : section === 'grouped' ? 'Move Demo' : groupingSection!.label);
		}
		list.setExpanded('Tree', true);
		if (options?.lastRows?.length) {
			list.setExpanded('Last', true);
		}
		return list;
	}

	/** Drags `Single` over `target` at each of `fractions` of its height, recording the feedback and dropping it. */
	async function dragSingle(list: ReturnType<typeof render>, target: string, fractions: readonly number[]) {
		const feedback: string[] = [];
		for (const fraction of fractions) {
			const drag = list.dragOver('Single', target, fraction);
			// `nested`: a line among a session's nested rows, at their indent; `move`: a block, or a line between sessions.
			feedback.push(`${!drag.feedback.moveDrag ? 'main' : list.nestedFeedback() ? 'nested' : 'move'} ${drag.feedback.rows.join(', ')}`);
			await drag.drop();
		}
		return { feedback, moves: list.moves, reordered: list.sortChanges.length };
	}

	test('in Pinned, custom groups and workspace, repository and environment sections, the top quarter of a session row places a session before it; the rest of the row nests', async () => {
		const results: Record<string, unknown> = {};
		for (const section of ['pinned', 'grouped', 'workspace', 'repository', 'environment'] as const) {
			results[section] = await dragSingle(renderSection(section), 'Tree', [0.1, 0.4, 0.6, 0.9]);
		}
		const expected = {
			feedback: ['move Tree: drop-target-before', 'move Tree: drop-target, t1: drop-target, t2: drop-target', 'move Tree: drop-target, t1: drop-target, t2: drop-target', 'move Tree: drop-target, t1: drop-target, t2: drop-target'],
			// The top quarter reorders without asking; the rest moves the session into Tree, at its end.
			moves: ['session Single -> Tree after t2', 'session Single -> Tree after t2', 'session Single -> Tree after t2'],
			reordered: 1,
		};
		assert.deepStrictEqual(results, { pinned: expected, grouped: expected, workspace: expected, repository: expected, environment: expected });
	});

	test('in Pinned, custom groups and workspace, repository and environment sections, the bottom quarter of the section\'s last row places a session after its last session', async () => {
		const collapsed = await dragSingle(renderSection('grouped'), 'Last', [0.9, 0.6]);
		const expanded = await dragSingle(renderSection('pinned', { lastRows: ['l1'] }), 'l1', [0.9, 0.6]);
		const groupingSectionResults: Record<string, unknown> = {};
		for (const section of ['workspace', 'repository', 'environment'] as const) {
			groupingSectionResults[section] = await dragSingle(renderSection(section), 'Last', [0.9, 0.6]);
		}
		const notLast = await dragSingle(renderSection('grouped'), 't2', [0.9]);
		const groupingSectionExpected = { feedback: ['move Last: drop-target-after', 'move Last: drop-target'], moves: ['session Single -> Last after Last main'], reordered: 1 };
		assert.deepStrictEqual({ collapsed, expanded, groupingSections: groupingSectionResults, notLast }, {
			collapsed: { feedback: ['move Last: drop-target-after', 'move Last: drop-target'], moves: ['session Single -> Last after Last main'], reordered: 1 },
			// Below the last tree: a line at the sessions' indent; above that, the nested row's bottom half nests.
			expanded: { feedback: ['move l1: drop-target-after', 'nested l1: drop-target-after'], moves: ['session Single -> Last after l1'], reordered: 1 },
			groupingSections: { workspace: groupingSectionExpected, repository: groupingSectionExpected, environment: groupingSectionExpected },
			// The bottom of another tree's last nested row nests after it.
			notLast: { feedback: ['nested Last: drop-target-before'], moves: ['session Single -> Tree after t2'], reordered: 0 },
		});
	});

	test('a session dropped on another session\'s nested row moves into it before or after that row, without a dialog', async () => {
		const list = renderSection('grouped');
		const result = await dragSingle(list, 't1', [0.3, 0.7]);
		assert.deepStrictEqual(result, {
			feedback: ['nested t1: drop-target-before', 'nested t2: drop-target-before'],
			moves: [
				'session Single -> Tree after Tree main',
				'session Single -> Tree after t1',
			],
			reordered: 0,
		});
	});

	test('in date sections, a session row only nests, at every edge', async () => {
		const list = renderSection('none');
		const row = await dragSingle(list, 'Tree', [0.1, 0.9]);
		const lastRow = await dragSingle(list, 'Last', [0.9]);
		assert.deepStrictEqual({ row: row.feedback, lastRow: lastRow.feedback, moves: list.moves, reordered: list.sortChanges.length }, {
			row: ['move Tree: drop-target, t1: drop-target, t2: drop-target', 'move Tree: drop-target, t1: drop-target, t2: drop-target'],
			lastRow: ['move Last: drop-target'],
			moves: ['session Single -> Tree after t2', 'session Single -> Tree after t2', 'session Single -> Last after Last main'],
			reordered: 0,
		});
	});

	test('places by the pointer\'s position in the row, not in the element under it (e.g. the row\'s title)', async () => {
		const list = renderSection('grouped');
		const row = list.rowOf('t1');
		const title = row.querySelector<HTMLElement>('.session-chat-title')!;
		const bounds = row.getBoundingClientRect();
		const dataTransfer = new DataTransfer();
		list.rowOf('Single').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
		const init = { bubbles: true, cancelable: true, dataTransfer, clientX: bounds.left + 10, clientY: bounds.top + bounds.height * 0.7 };
		// Low in the row but at the top of the title, the element under the pointer.
		const event = (type: string) => {
			const dragEvent = new DragEvent(type, init);
			Object.defineProperty(dragEvent, 'offsetY', { value: 1 });
			return dragEvent;
		};
		title.dispatchEvent(event('dragover'));
		title.dispatchEvent(event('drop'));
		list.rowOf('Single').dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
		await timeout(0);

		assert.deepStrictEqual(list.moves, ['session Single -> Tree after t1']);
	});

	test('neither placing a session between sessions nor moving it into a session shows a dialog', async () => {
		const result = await dragSingle(renderSection('grouped'), 'Tree', [0.1, 0.5]);
		assert.deepStrictEqual(result, {
			feedback: ['move Tree: drop-target-before', 'move Tree: drop-target, t1: drop-target, t2: drop-target'],
			moves: ['session Single -> Tree after t2'],
			reordered: 1,
		});
	});

	test('under a find filter, the last row the section shows places a session after it', async () => {
		const single = listSession('Alpha One', []);
		const tree = listSession('Alpha Tree', []);
		const hidden = listSession('Zulu', []);
		const ids = [single, tree, hidden].map(session => session.sessionId);
		const list = render([single, tree, hidden], { grouped: ids });
		list.expandSection('Move Demo');
		list.find('Alpha');
		let shown: unknown;
		let feedback: unknown;
		try {
			shown = list.labels();
			const drag = list.dragOver('Alpha One', 'Alpha Tree', 0.9);
			feedback = drag.feedback.rows;
			await drag.drop();
		} finally {
			await list.closeFind();
		}

		assert.deepStrictEqual({ shown, feedback, moves: list.moves, reordered: list.sortChanges.length }, {
			shown: ['Move Demo', 'Alpha One', 'Alpha Tree'],
			// Zulu, after it, is filtered out: Alpha Tree is the section's last row.
			feedback: ['Alpha Tree: drop-target-after'],
			moves: [],
			reordered: 1,
		});
	});

	test('with "Show more", the section\'s last shown session places a session after it', async () => {
		const sessions = ['Single', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map(title => listSession(title, []));
		const list = render(sessions, { grouped: sessions.map(session => session.sessionId), cappedGroup: true });
		list.expandSection('Move Demo');
		const shown = list.labels();
		const drag = list.dragOver('Single', 'S4', 0.9);
		const feedback = drag.feedback.rows;
		await drag.drop();

		assert.deepStrictEqual({ shown, feedback, moves: list.moves, reordered: list.sortChanges.length }, {
			shown: ['Move Demo', 'Single', 'S1', 'S2', 'S3', 'S4', undefined],
			// After S4, drawn as the line before the next row, "Show more".
			feedback: ['undefined: drop-target-before'],
			moves: [],
			reordered: 1,
		});
	});

	test('under Ordering: Updated, a session dropped on a nested row goes to the end of that session, as the rows aren\'t in its chat order', async () => {
		const single = listSession('Single', []);
		// Its chats are t1, t2; sorted by update time the rows show t2, t1.
		const tree = listSession('Tree', ['t1', 't2']);
		const list = render([single, tree], { sorting: SessionsSorting.Updated });
		list.setExpanded('Tree', true);
		const shown = list.labels();
		const result = await dragSingle(list, 't1', [0.3]);

		assert.deepStrictEqual({ shown, moves: result.moves }, {
			shown: ['Recent', 'Single', 'Tree', 't2', 't1'],
			// The rows aren't in the session's chat order, so it goes to the end, as on the session's row.
			moves: ['session Single -> Tree after t2'],
		});
	});

	/** Lets the list catch up with changed sessions, which it renders on the next animation frames. */
	async function settle(): Promise<void> {
		for (let i = 0; i < 3; i++) {
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		}
	}

	test('after a session is dropped into another, the list reveals and focuses it, though "Updated" sorts it below the view', async () => {
		// Updated at 0, the oldest: "Updated" sorts it after Tree's other nested rows.
		const single = listSession('Single', [], listChat('Moved'));
		const tree = listSession('Tree', ['t1', 't2', 't3', 't4']);
		const list = render([single, tree], { sorting: SessionsSorting.Updated, height: 260, simulateMoves: true });
		list.setExpanded('Tree', true);

		const lastRowShownBefore = list.rendered().rows.includes('t1');

		await list.dragOver('Single', 'Tree', 0.5).drop();
		await settle();
		const after = list.rendered();

		assert.deepStrictEqual({ lastRowShownBefore, moves: list.moves, movedShown: after.rows.includes('Moved'), focused: after.focused, selected: after.selected }, {
			// Tree's last nested row was below the view.
			lastRowShownBefore: false,
			moves: ['session Single -> Tree after t4'],
			// Scrolled down to the moved chat, the last of Tree's nested rows, and focused it; no chat is open, so none is selected.
			movedShown: true,
			focused: ['Moved'],
			selected: [],
		});
	});

	test('a session dropped into another shows as its nested chat while its provider moves it, and where it was again when the provider refuses', async () => {
		const outcomes: unknown[] = [];
		for (const moved of [true, false]) {
			const outcome = new DeferredPromise<boolean>();
			const single = listSession('Single', [], listChat('Moved'));
			const tree = listSession('Tree', ['t1']);
			const list = render([single, tree], { simulateMoves: true, sessionMoveOutcome: outcome.p });
			list.setExpanded('Tree', true);
			const before = list.rows();

			await list.dragOver('Single', 'Tree', 0.5).drop();
			const pending = list.rows();
			outcome.complete(moved);
			await settle();

			outcomes.push({ moved, before, pending, after: list.rows(), moves: list.moves });
			list.dispose();
		}
		assert.deepStrictEqual(outcomes, [
			{
				moved: true,
				before: ['Recent', 'Single', 'Tree', '  t1'],
				pending: ['Recent', 'Tree', '  t1', '  Moved'],
				after: ['Recent', 'Tree', '  t1', '  Moved'],
				moves: ['session Single -> Tree after t1'],
			},
			{
				moved: false,
				before: ['Recent', 'Single', 'Tree', '  t1'],
				pending: ['Recent', 'Tree', '  t1', '  Moved'],
				after: ['Recent', 'Single', 'Tree', '  t1'],
				moves: ['session Single -> Tree after t1'],
			},
		]);
	});

	test('after a same-session reorder, the list reveals the moved chat at its new position below the view', async () => {
		const own = listSession('Own', ['a', 'b', 'c', 'd', 'e']);
		const list = render([own], { height: 180, simulateMoves: true });
		list.setExpanded('Own', true);
		await settle();
		const lastShownBefore = list.rendered().rows.includes('e');

		await list.dragOver('a', 'Own', 0.5).drop();
		await settle();
		const after = list.rendered();

		assert.deepStrictEqual({ lastShownBefore, moves: list.moves, movedShown: after.rows.includes('a'), focused: after.focused, selected: after.selected }, {
			lastShownBefore: false,
			moves: ['a -> Own after e'],
			movedShown: true,
			focused: ['a'],
			selected: [],
		});
	});

	test('after a move, the selection stays on the open chat, which is not the one the list reveals and focuses', async () => {
		const open = listSession('Open', []);
		const single = listSession('Single', [], listChat('Moved'));
		const tree = listSession('Tree', ['t1']);
		const activeSession = observableValue<ITestSessionWithChat | undefined>('active-session', upcastPartial<ITestSessionWithChat>({ ...open, activeChat: constObservable(open.mainChat.get()) }));
		const list = render([open, single, tree], { simulateMoves: true, activeSession });
		list.setExpanded('Tree', true);
		await settle();

		await list.dragOver('Single', 'Tree', 0.5).drop();
		await settle();
		const after = list.rendered();

		assert.deepStrictEqual({ moves: list.moves, focused: after.focused, selected: after.selected }, {
			moves: ['session Single -> Tree after t1'],
			focused: ['Moved'],
			selected: ['Open'],
		});
	});

	test('after the open chat is moved, the list selects it where it went', async () => {
		const single = listSession('Single', [], listChat('Moved'));
		const tree = listSession('Tree', ['t1']);
		const activeSession = observableValue<ITestSessionWithChat | undefined>('active-session', upcastPartial<ITestSessionWithChat>({ ...single, activeChat: constObservable(single.mainChat.get()) }));
		const list = render([single, tree], { simulateMoves: true, activeSession });
		list.setExpanded('Tree', true);
		await settle();
		// The sessions service follows the open chat into the session it moved to.
		activeSession.set(upcastPartial<ITestSessionWithChat>({ ...tree, activeChat: constObservable(listChat('Moved')) }), undefined);

		await list.dragOver('Single', 'Tree', 0.5).drop();
		await settle();
		const after = list.rendered();

		assert.deepStrictEqual({ moves: list.moves, focused: after.focused, selected: after.selected }, {
			moves: ['session Single -> Tree after t1'],
			focused: ['Moved'],
			selected: ['Moved'],
		});
	});

	test('after a move, a find filter that hides the moved row is cleared, so the list reveals and focuses it', async () => {
		// Its main chat, `Moved`, doesn't match the filter, so once nested its row would be filtered out.
		const single = listSession('Alpha One', [], listChat('Moved'));
		const tree = listSession('Alpha Tree', ['a1']);
		const list = render([single, tree], { simulateMoves: true });
		list.setExpanded('Alpha Tree', true);
		list.find('Alpha');
		let after: ReturnType<typeof list.rendered>;
		try {
			await list.dragOver('Alpha One', 'Alpha Tree', 0.5).drop();
			await settle();
			after = list.rendered();
		} finally {
			await list.closeFind();
		}

		assert.deepStrictEqual({ moves: list.moves, movedShown: after.rows.includes('Moved'), focused: after.focused, selected: after.selected }, {
			moves: ['session Alpha One -> Alpha Tree after a1'],
			movedShown: true,
			focused: ['Moved'],
			selected: [],
		});
	});

	test('after a nested session is dropped on empty space, the list reveals and focuses its new session', async () => {
		const own = listSession('Own', ['promoted']);
		const others = ['A', 'B', 'C', 'D'].map(title => listSession(title, []));
		const list = render([own, ...others], { height: 220, simulateMoves: true });
		list.setExpanded('Own', true);
		const lastShownBefore = list.rendered().rows.includes('D');

		await list.dragOver('promoted', undefined).drop();
		await settle();
		const after = list.rendered();

		assert.deepStrictEqual({ lastShownBefore, moves: list.moves, focused: after.focused, selected: after.selected }, {
			lastShownBefore: false,
			moves: ['promoted -> new session'],
			// The new session, created last, is the list's last row: scrolled to it and focused it.
			focused: ['promoted'],
			selected: [],
		});
	});

	test('a nested session dropped on empty space moves into a new session in its session\'s custom group', async () => {
		const own = listSession('Own', ['promoted', 'kept']);
		const other = listSession('Other', []);
		const list = render([own, other], { grouped: [own.sessionId], simulateMoves: true, realGroups: true });
		list.setExpanded('Own', true);
		const before = list.rows();

		await list.dragOver('promoted', undefined).drop();
		await settle();

		assert.deepStrictEqual({ before, after: list.rows(), moves: list.moves }, {
			before: ['Move Demo', 'Own', '  promoted', '  kept', 'Recent', 'Other'],
			after: ['Move Demo', 'Own', '  kept', 'promoted', 'Recent', 'Other'],
			moves: ['promoted -> new session'],
		});
	});

	test('a nested session dropped on a custom group\'s header moves into a new session in that group, highlighting the group', async () => {
		const own = listSession('Own', ['promoted', 'kept']);
		const other = listSession('Other', []);
		const list = render([own, other], { grouped: [own.sessionId], simulateMoves: true, realGroups: true });
		list.instantiationService.get(ISessionGroupsService).createGroup('Target', [other.sessionId]);
		await settle();
		list.setExpanded('Own', true);
		const before = list.rows();

		const drag = list.dragOver('promoted', 'Target');
		const feedback = drag.feedback;
		await drag.drop();
		await settle();

		assert.deepStrictEqual({ feedback, before, after: list.rows(), moves: list.moves }, {
			// The group receives it, not the whole list.
			feedback: { moveDrag: true, list: false, rows: ['Target: drop-target'] },
			before: ['Target', 'Other', 'Move Demo', 'Own', '  promoted', '  kept'],
			// In the group it was dropped on, not in the group of the session it came from.
			after: ['Target', 'Other', 'promoted', 'Move Demo', 'Own', '  kept'],
			moves: ['promoted -> new session'],
		});
	});

	test('after Move to New Session, the list reveals and focuses the new session', async () => {
		const own = listSession('Own', ['promoted']);
		const others = ['A', 'B', 'C', 'D'].map(title => listSession(title, []));
		const list = render([own, ...others], { height: 220, simulateMoves: true });
		list.setExpanded('Own', true);
		list.instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
			override isViewVisible(id: string): boolean { return id === SessionsViewId; }
			override getViewWithId<T extends IView>(id: string): T | null {
				return id === SessionsViewId ? upcastPartial<SessionsView>({ sessionsControl: list.list }) as unknown as T : null;
			}
		}());

		const moved = await list.instantiationService.invokeFunction(CommandsRegistry.getCommand(PROMOTE_CHAT_TO_SESSION_ACTION_ID)!.handler, { session: own, chat: own.chats.get()[1] });
		await settle();

		assert.deepStrictEqual({ moved, moves: list.moves, focused: list.rendered().focused, selected: list.rendered().selected }, {
			moved: true,
			moves: ['promoted -> new session'],
			focused: ['promoted'],
			selected: [],
		});
	});

	test('Move to New Session reports a refusal as an error notification', async () => {
		const own = listSession('Own', ['promoted']);
		const list = render([own]);
		const shown: string[] = [];
		list.instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override error(message: string) { shown.push(`error: ${message}`); }
		}());
		list.instantiationService.stub(ISessionsManagementService, new class extends TestSessionsManagementService {
			override canMoveChat(): boolean { return true; }
			override async moveChat(): Promise<void> { throw new SessionMoveRefusedError('Chats can\'t be moved out of an archived session.'); }
		}([own]));
		list.instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
			override isViewVisible(): boolean { return false; }
			override getViewWithId<T extends IView>(id: string): T | null {
				return id === SessionsViewId ? upcastPartial<SessionsView>({ sessionsControl: list.list }) as unknown as T : null;
			}
		}());

		const moved = await list.instantiationService.invokeFunction(CommandsRegistry.getCommand(PROMOTE_CHAT_TO_SESSION_ACTION_ID)!.handler, { session: own, chat: own.chats.get()[1] });

		assert.deepStrictEqual({ moved, shown }, {
			moved: false,
			shown: ['error: Could not move \'promoted\'. Chats can\'t be moved out of an archived session.'],
		});
	});

	test('a session that can\'t nest keeps main\'s reordering on a pinned row', async () => {
		const target = listSession('Target', []);
		// Several chats: it can't move under another session.
		const multi = listSession('Multi', ['m1']);
		const list = render([target, multi], { pinned: [target.sessionId, multi.sessionId] });
		list.expandSection('Pinned');

		const drag = list.dragOver('Multi', 'Target', 0.1);
		const feedback = drag.feedback;
		await drag.drop();

		assert.deepStrictEqual({ feedback, moves: list.moves, reordered: list.sortChanges.length }, {
			feedback: { moveDrag: false, list: false, rows: ['Target: drop-target-before'] },
			moves: [],
			reordered: 1,
		});
	});
	suite('Move to Session... commands', () => {

		/** Runs `commandId` with `argument`; the quick pick it shows picks the session titled `choice` and records what it showed. */
		async function run(list: ReturnType<typeof render>, commandId: string, argument: unknown, choice: string | undefined, visibleView = true) {
			const picks: { title: string | undefined; placeHolder: string | undefined; items: string[] }[] = [];
			list.instantiationService.stub(IQuickInputService, upcastPartial<IQuickInputService>({
				pick: async <T extends IQuickPickItem>(items: QuickPickInput<T>[] | Promise<QuickPickInput<T>[]>, options?: IPickOptions<T>) => {
					const resolved = (await items).filter((item): item is T => item.type !== 'separator');
					picks.push({ title: options?.title, placeHolder: options?.placeHolder, items: resolved.map(item => `${item.label} | ${item.description} | ${item.detail}`) });
					return resolved.find(item => item.label === choice);
				},
			}));
			list.instantiationService.stub(IViewsService, new class extends mock<IViewsService>() {
				override isViewVisible(id: string): boolean { return visibleView && id === SessionsViewId; }
				override getViewWithId<T extends IView>(id: string): T | null {
					return id === SessionsViewId ? upcastPartial<SessionsView>({ sessionsControl: list.list }) as unknown as T : null;
				}
			}());
			const moved = await list.instantiationService.invokeFunction(CommandsRegistry.getCommand(commandId)!.handler, argument);
			await settle();
			return { moved, picks };
		}

		test('Move to Session... moves a nested session to the end of the picked session, most recently updated first', async () => {
			const own = listSession('Own', ['moved']);
			const target = listSession('Target', ['t1']);
			const other = listSession('Other', []);
			const list = render([own, target, other], { simulateMoves: true });

			const result = await run(list, MOVE_CHAT_TO_SESSION_ACTION_ID, { session: own, chat: own.chats.get()[1] }, 'Other');

			assert.deepStrictEqual({ ...result, moves: list.moves }, {
				moved: true,
				picks: [{
					title: 'Move \'moved\' to Session',
					placeHolder: 'Select the session to move \'moved\' into; it becomes the session\'s last chat',
					items: ['Target | Workspace | 2 chats', 'Other | Workspace | 1 chat'],
				}],
				moves: ['moved -> Other after Other main'],
			});
		});

		test('Move to Session... on a session nests it under the picked session, as its last chat', async () => {
			const solo = listSession('Solo', []);
			const target = listSession('Target', ['t1']);
			const list = render([solo, target], { simulateMoves: true });

			const result = await run(list, MOVE_SESSION_INTO_SESSION_ACTION_ID, solo, 'Target');

			assert.deepStrictEqual({ ...result, moves: list.moves }, {
				moved: true,
				picks: [{
					title: 'Move \'Solo\' into Session',
					placeHolder: 'Select the session to nest \'Solo\' under; it becomes the session\'s last chat',
					items: ['Target | Workspace | 2 chats'],
				}],
				moves: ['session Solo -> Target after t1'],
			});
		});

		test('Move to Session... does nothing when the pick is cancelled or there is no session to move into, or the setting is off', async () => {
			const solo = listSession('Solo', []);
			const target = listSession('Target', []);
			const list = render([solo, target]);
			const cancelled = await run(list, MOVE_SESSION_INTO_SESSION_ACTION_ID, solo, undefined);
			const noDestination = await run(render([solo]), MOVE_SESSION_INTO_SESSION_ACTION_ID, solo, 'Solo');
			await (list.instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(ChatMoveSettingId.Enabled, false);
			const settingOff = await run(list, MOVE_SESSION_INTO_SESSION_ACTION_ID, solo, 'Target');

			assert.deepStrictEqual({ cancelled: cancelled.moved, noDestination, settingOff, moves: list.moves }, {
				cancelled: false,
				noDestination: { moved: false, picks: [] },
				settingOff: { moved: false, picks: [] },
				moves: [],
			});
		});

		test('Move to Session... says in an error notification why the host refused the move', async () => {
			const own = listSession('Own', ['moved']);
			const target = listSession('Target', []);
			const list = render([own, target]);
			const shown: string[] = [];
			list.instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
				override error(message: string) { shown.push(`error: ${message}`); }
			}());
			list.instantiationService.stub(ISessionsManagementService, new class extends TestSessionsManagementService {
				override readonly onDidMoveChat = Event.None;
				override canMoveChat(): boolean { return true; }
				override async moveChat(): Promise<void> { throw new SessionMoveRefusedError('Chats can\'t be moved out of an archived session.'); }
			}([own, target]));

			const result = await run(list, MOVE_CHAT_TO_SESSION_ACTION_ID, { session: own, chat: own.chats.get()[1] }, 'Target');

			assert.deepStrictEqual({ moved: result.moved, shown }, {
				moved: false,
				shown: ['error: Could not move \'moved\'. Chats can\'t be moved out of an archived session.'],
			});
		});
	});
});
