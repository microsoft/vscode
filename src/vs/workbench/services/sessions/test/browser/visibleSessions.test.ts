/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { autorun, constObservable, derived, observableValue, transaction } from '../../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { Direction } from '../../../../../base/browser/ui/grid/grid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IVisibleChatCloseOptions, VisibleSessions } from '../../browser/visibleSessions.js';
import { ISessionGridPane, SessionGridPaneKind } from '../../browser/sessionGridPane.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, SessionRemoteConnectionFailureReason, SessionRemoteConnectionStatus, SessionStatus } from '../../common/session.js';

const stubChat: IChat = {
	resource: URI.parse('test:///chat'),
	createdAt: new Date(),
	workspace: constObservable(undefined),
	title: constObservable('Chat'),
	updatedAt: constObservable(new Date()),
	status: constObservable(0),
	changes: constObservable([]),
	changesets: constObservable([]),
	checkpoints: constObservable(undefined),
	modelId: constObservable(undefined),
	modelSource: constObservable(undefined),
	mode: constObservable(undefined),
	isArchived: constObservable(false),
	isRead: constObservable(true),
	interactivity: constObservable(ChatInteractivity.Full),
	description: constObservable(undefined),
	lastTurnEnd: constObservable(undefined),
};

function stubSession(sessionId: string): ISession {
	return {
		sessionId,
		providerId: 'test',
		resource: URI.parse(`test:///${sessionId}`),
		sessionType: 'test',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.vm,
		createdAt: new Date(),
		workspace: constObservable(undefined),
		title: constObservable(sessionId),
		updatedAt: constObservable(new Date()),
		status: constObservable(0),
		modelId: constObservable(undefined),
		mode: constObservable(undefined),
		loading: constObservable(false),
		isArchived: constObservable(false),
		isRead: constObservable(true),
		description: constObservable(undefined),
		lastTurnEnd: constObservable(undefined),
		chats: constObservable([stubChat]),
		mainChat: constObservable(stubChat),
		capabilities: constObservable({ supportsMultipleChats: false }),
	};
}

/**
 * The slot of `session` in a grid that shows it, as the views of the slot drive it: its tab operations go through the
 * grid, and its state is read from its pane. The grid seeds the slot's tab state as from the persisted state of the
 * session, from `seed`.
 */
function slotOf(disposables: Pick<DisposableStore, 'add'>, session: ISession, seed?: { readonly activeChat?: IChat; readonly closedChats?: Iterable<string>; readonly shownRelatedChats?: Iterable<string> }) {
	const model = disposables.add(new VisibleSessions(
		candidate => seed?.activeChat ?? candidate.chats.get()[0] ?? candidate.mainChat.get(),
		() => seed?.closedChats ?? [],
		() => seed?.shownRelatedChats ?? [],
		() => { },
		new class extends mock<IUriIdentityService>() { override readonly extUri = extUriBiasedIgnorePathCase; },
	));
	model.setActive(session);
	const pane = model.activePane.get()!;
	return {
		activeChat: derived(reader => pane.chat.read(reader)!),
		modelId: derived(reader => pane.chat.read(reader)?.modelId.read(reader)),
		mode: derived(reader => pane.chat.read(reader)?.mode.read(reader)),
		openChats: pane.tabs.openChats,
		closedChats: pane.tabs.closedChats,
		get lastClosedChat() { return pane.tabs.lastClosedChat; },
		visibleChatTabs: pane.tabs.visibleChatTabs,
		shouldShowChatTabs: pane.tabs.shouldShowChatTabs,
		openChat: (chat: IChat) => model.openChat(session, chat),
		closeChat: (chat: IChat, options?: IVisibleChatCloseOptions) => model.closeChat(session, chat, options),
		setActiveChat: (chat: IChat) => model.setActiveChat(session, chat),
	};
}

suite('VisibleSessions', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createModel(onSlotReplaced: (replaced: ISession, index: number, sticky: boolean, replacedBySessionId: string | undefined) => void = () => { }) {
		const uriIdentity = new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUriBiasedIgnorePathCase;
		};
		const model = disposables.add(new VisibleSessions(
			session => session.mainChat.get(),
			() => [],
			() => [],
			onSlotReplaced,
			uriIdentity,
		));
		return model;
	}

	function snapshot(model: VisibleSessions, visible = model.slotSessions.get()): { visible: (string | undefined)[]; active: string | undefined; sticky: string[] } {
		return {
			visible: visible.map(s => s?.sessionId),
			active: activeOf(model)?.sessionId,
			sticky: visible.filter((s): s is NonNullable<typeof s> => !!s && !!model.getSlot(s.sessionId)?.sticky).map(s => s.sessionId),
		};
	}

	/** The session of the grid's active pane: `undefined` while the new-session slot, or no pane, is active. */
	function activeOf(model: VisibleSessions): ISession | undefined {
		return model.activePane.get()?.session.get();
	}

	/** The chat `pane` shows apart from its session's slot: a detached pane's chat; `undefined` for a slot. */
	function detachedChatOf(pane: ISessionGridPane | undefined): URI | undefined {
		return pane?.kind === SessionGridPaneKind.Detached ? pane.chat.get()?.resource : undefined;
	}

	/**
	 * What the grid shows, as its slots' sessions in order (`undefined` for the new-session slot, none while the grid has no
	 * slot of its own) and then its detached panes: each with its pane, and the chat a detached pane shows.
	 */
	function gridOf(model: VisibleSessions): ({ readonly pane: ISessionGridPane; readonly session: ISession; readonly chat: URI | undefined } | undefined)[] {
		const panes = model.panes.get();
		const entry = (pane: ISessionGridPane) => ({ pane, session: pane.session.get()!, chat: detachedChatOf(pane) });
		return [
			...model.slotSessions.get().map(session => session && entry(panes.find(pane => pane.kind === SessionGridPaneKind.Slot && pane.session.get() === session)!)),
			...panes.filter(pane => pane.kind === SessionGridPaneKind.Detached).map(entry),
		];
	}

	test('places a child independently beside another session without changing ownership', () => {
		const model = createModel();
		const parent = stubSession('parent');
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child'), origin: { kind: ChatOriginKind.SideChat, parentChat: stubChat.resource } };
		const session = { ...parent, chats: constObservable([stubChat, child]) };
		const other = stubSession('other');
		model.restoreGrid([{ session, sticky: false }, { session: other, sticky: false }], 0);
		const reference = model.getGridSlots()[1].id;
		model.moveChatToGrid(session, child, reference, Direction.Down);
		const detached = model.activePane.get()!;
		const slots = model.getRenderedGridSlots();
		assert.deepStrictEqual({
			visible: model.slotSessions.get().map(session => session?.sessionId),
			panes: gridOf(model).map(entry => ({ session: entry?.session.sessionId, chat: entry?.chat?.toString() })),
			parentChats: gridOf(model)[0]?.pane.tabs.visibleChatTabs.get().map(chat => chat.resource.toString()),
			detachedChats: detached.tabs.visibleChatTabs.get().map(chat => chat.resource.toString()),
			origin: child.origin?.parentChat?.toString(),
			placement: slots[2].placement,
		}, {
			visible: ['parent', 'other'],
			panes: [{ session: 'parent', chat: undefined }, { session: 'other', chat: undefined }, { session: 'parent', chat: child.resource.toString() }],
			parentChats: [stubChat.resource.toString()],
			detachedChats: [child.resource.toString()],
			origin: stubChat.resource.toString(),
			placement: { reference, direction: Direction.Down },
		});
	});

	test('moving an independent chat retains its pane and selecting it routes to that pane', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		model.setActive(session);
		const reference = model.getGridSlots()[0].id;
		model.moveChatToGrid(session, child, reference, Direction.Right);
		const pane = model.activePane.get();
		const id = model.getRenderedGridSlots()[1].id;
		model.setActive(session);
		model.setActiveChat(session, child);
		const selected = model.activePane.get() === pane;
		model.moveChatToGrid(session, child, reference, Direction.Down);
		assert.deepStrictEqual({ selected, samePane: model.activePane.get() === pane, id: model.getRenderedGridSlots()[1].id }, {
			selected: true, samePane: true, id,
		});
	});

	test('reattaching or closing the parent removes independent panes without losing chats', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		model.setActive(session);
		const reference = model.getGridSlots()[0].id;
		model.moveChatToGrid(session, child, reference, Direction.Right);
		model.attachChat(session, child.resource);
		const reattached = gridOf(model).map(entry => entry?.pane.tabs.visibleChatTabs.get().map(chat => chat.resource.toString()));
		model.moveChatToGrid(session, child, reference, Direction.Right);
		model.removeMany([session.sessionId]);
		assert.deepStrictEqual({ reattached, remaining: gridOf(model), slots: model.getRenderedGridSlots().length }, {
			reattached: [[stubChat.resource.toString(), child.resource.toString()]], remaining: [], slots: 1,
		});
	});

	test('restores a standalone chat binding with its original pane identity and active chat', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		model.restoreGrid([
			{ session, sticky: false, gridId: 'parent-pane' },
			{ session, sticky: false, gridId: 'child-pane', chatResource: child.resource },
		], 1);
		assert.deepStrictEqual({
			ids: model.getRenderedGridSlots().map(slot => slot.id),
			activeChat: model.activePane.get()?.chat.get()?.resource.toString(),
			owner: activeOf(model)?.sessionId,
			scope: detachedChatOf(model.activePane.get())?.toString(),
		}, { ids: ['parent-pane', 'child-pane'], activeChat: child.resource.toString(), owner: session.sessionId, scope: child.resource.toString() });
	});

	for (const composerActive of [false, true]) {
		test(`restoring a deleted active child selects a survivor without overriding the composer (composer active: ${composerActive})`, () => {
			const model = createModel();
			const child: IChat = { ...stubChat, resource: URI.parse('test:///surviving-child') };
			const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
			const slots = [
				{ session, sticky: false, gridId: 'deleted-pane', chatResource: URI.parse('test:///deleted-child') },
				{ session, sticky: false, gridId: 'surviving-pane', chatResource: child.resource },
			];
			model.restoreGrid(composerActive ? [...slots, { session: undefined, sticky: false, gridId: 'composer' }] : slots, composerActive ? 2 : 0);
			assert.deepStrictEqual({
				panes: gridOf(model).map(entry => entry?.chat?.toString()),
				active: activeOf(model) && model.activePane.get()?.chat.get()?.resource.toString(),
			}, {
				panes: composerActive ? [undefined, child.resource.toString()] : [child.resource.toString()],
				active: composerActive ? undefined : child.resource.toString(),
			});
		});
	}

	for (const childActive of [false, true]) {
		test(`closing only the parent pane retains and activates its standalone child (child active: ${childActive})`, () => {
			const model = createModel();
			const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
			const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
			model.setActive(session);
			model.moveChatToGrid(session, child, model.getGridSlots()[0].id, Direction.Right);
			const pane = model.activePane.get()!;
			const childSlot = model.getRenderedGridSlots()[1];
			if (!childActive) {
				model.setActive(session);
			}
			model.removeMany([session.sessionId], true);
			assert.deepStrictEqual({
				roots: model.slotSessions.get(),
				panes: gridOf(model).map(entry => entry?.chat?.toString()),
				slots: model.getRenderedGridSlots(),
				activeRetained: model.activePane.get() === pane,
			}, { roots: [], panes: [child.resource.toString()], slots: [childSlot], activeRetained: true });
		});
	}

	test('a child can open alone and its parent can later be inserted beside that exact child slot', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const parent = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		const other = stubSession('other');
		model.setActive(other);
		model.moveChatToGrid(parent, child, model.getGridSlots()[0].id, Direction.Right);
		const standalone = model.activePane.get()!;
		const childSlot = model.getRenderedGridSlots()[1];
		const alone = { roots: model.slotSessions.get().map(session => session?.sessionId), pane: detachedChatOf(standalone)?.toString() };
		model.insertAtGridSlot(parent, childSlot.id, 'left', true);
		const parentSlot = model.getGridSlots()[model.getSlot(parent.sessionId)!.index];
		assert.deepStrictEqual({
			alone,
			roots: model.slotSessions.get().map(session => session?.sessionId),
			placement: parentSlot.placement,
			parentTabs: model.activePane.get()?.tabs.visibleChatTabs.get().map(chat => chat.resource.toString()),
			childRetained: model.getChatPane(parent.sessionId, child.resource) === standalone,
		}, {
			alone: { roots: ['other'], pane: child.resource.toString() },
			roots: ['other', 'parent'],
			placement: { reference: childSlot.id, direction: Direction.Left },
			parentTabs: [stubChat.resource.toString()],
			childRetained: true,
		});
	});

	test('closing the last child without a parent pane falls back to another root or the empty composer', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const parent = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		const other = stubSession('other');
		model.setActive(other);
		model.moveChatToGrid(parent, child, model.getGridSlots()[0].id, Direction.Right);
		model.attachChat(parent, child.resource);
		const withOther = activeOf(model)?.sessionId;
		model.moveChatToGrid(parent, child, model.getGridSlots()[0].id, Direction.Right);
		model.removeMany([other.sessionId], true);
		model.attachChat(parent, child.resource);
		assert.deepStrictEqual({
			withOther,
			panes: gridOf(model),
			active: activeOf(model),
			slots: model.getRenderedGridSlots().length,
		}, { withOther: other.sessionId, panes: [], active: undefined, slots: 1 });
	});

	test('hidden-owner replacement rebinds its child panes without opening the main pane', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const parent = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		model.restoreGrid([{ session: parent, sticky: false, gridId: 'child-pane', chatResource: child.resource }], 0);
		const replacement = { ...parent, title: constObservable('Updated Parent') };
		model.updateSession(parent, replacement);
		const rebound = { title: activeOf(model)?.title.get(), roots: model.slotSessions.get().length, slot: model.getRenderedGridSlots()[0].id };
		model.removeMany([replacement.sessionId]);
		assert.deepStrictEqual({ rebound, afterProviderRemoval: gridOf(model) }, {
			rebound: { title: 'Updated Parent', roots: 0, slot: 'child-pane' },
			afterProviderRemoval: [],
		});
	});

	test('restored standalone bindings publish once in the caller transaction without transient placement hints', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		const updates: (string | undefined)[][] = [];
		disposables.add(autorun(reader => updates.push(model.panes.read(reader).map(pane => (pane.kind === SessionGridPaneKind.Detached ? pane.chat.read(reader)?.resource.toString() : undefined) ?? pane.session.read(reader)?.sessionId))));
		transaction(tx => {
			model.restoreGrid([
				{ session, sticky: false, gridId: 'parent-pane' },
				{ session, sticky: false, gridId: 'child-pane', chatResource: child.resource },
			], 1, tx);
			assert.deepStrictEqual(updates, [[undefined]]);
		});
		assert.deepStrictEqual({ updates, slots: model.getRenderedGridSlots() }, {
			updates: [[undefined], ['parent', child.resource.toString()]],
			slots: [{ id: 'parent-pane' }, { id: 'child-pane' }],
		});
	});

	test('rebinds standalone panes when their owning session is replaced and removes deleted chats', () => {
		const model = createModel();
		const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
		const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
		model.setActive(session);
		model.moveChatToGrid(session, child, model.getGridSlots()[0].id, Direction.Right);
		const id = model.getRenderedGridSlots()[1].id;
		const replacement = { ...session, title: constObservable('Replaced'), chats: observableValue<readonly IChat[]>('chats', [stubChat, child]) };
		model.updateSession(session, replacement);
		const rebound = {
			id: model.getRenderedGridSlots()[1].id,
			title: activeOf(model)?.title.get(),
			chat: detachedChatOf(model.activePane.get())?.toString(),
		};
		replacement.chats.set([stubChat], undefined);
		assert.deepStrictEqual({ rebound, remaining: gridOf(model).length, activeScope: detachedChatOf(model.activePane.get()) },
			{ rebound: { id, title: 'Replaced', chat: child.resource.toString() }, remaining: 1, activeScope: undefined });
	});

	test('the active pane shows the provider\'s session itself, with its metadata', () => {
		const hasGitRepository = observableValue('hasGitRepository', false);
		const completedStateIcon = observableValue('completedStateIcon', Codicon.gitMerge);
		const isExternal = observableValue('isExternal', true);
		const remoteConnectionStatus = constObservable<SessionRemoteConnectionStatus>({ kind: 'disconnected', reason: SessionRemoteConnectionFailureReason.Unknown });
		const session = { ...stubSession('A'), completedStateIcon, hasGitRepository, isExternal, remoteConnectionStatus };
		const model = createModel();
		model.setActive(session);
		const visible = activeOf(model);

		assert.deepStrictEqual({
			hasGitRepository: visible?.hasGitRepository === hasGitRepository,
			completedStateIcon: visible?.completedStateIcon === completedStateIcon,
			isExternal: visible?.isExternal === isExternal,
			remoteConnectionStatus: visible?.remoteConnectionStatus === remoteConnectionStatus,
		}, {
			hasGitRepository: true,
			completedStateIcon: true,
			isExternal: true,
			remoteConnectionStatus: true,
		});
	});

	suite('panes', () => {

		function parentWithChild() {
			const child: IChat = { ...stubChat, resource: URI.parse('test:///child'), origin: { kind: ChatOriginKind.SideChat, parentChat: stubChat.resource } };
			const session = { ...stubSession('parent'), chats: constObservable([stubChat, child]) };
			return { session, child };
		}

		function describe(pane: ISessionGridPane | undefined) {
			return pane && {
				id: pane.id,
				kind: pane.kind,
				session: pane.session.get()?.sessionId,
				chat: pane.chat.get()?.resource.path,
				sticky: pane.sticky.get(),
				tabs: pane.tabs.visibleChatTabs.get().map(chat => chat.resource.path),
				showsTabs: pane.tabs.shouldShowChatTabs.get(),
			};
		}

		test('a slot and a detached pane of one session show the same session object; each keeps its id while the chat moves in and out', () => {
			const model = createModel();
			const { session, child } = parentWithChild();
			const empty = describe(model.activePane.get());
			model.restoreGrid([{ session, sticky: true }], 0);
			const [slotId] = model.getGridSlots().map(slot => slot.id);
			model.moveChatToGrid(session, child, slotId, Direction.Right);
			const [slot, detached] = model.panes.get();
			const whileDetached = {
				panes: model.panes.get().map(describe),
				active: model.activePane.get()?.id,
				sameSession: slot.session.get() === detached.session.get() && slot.session.get() === session,
			};
			model.attachChat(session, child.resource);

			assert.deepStrictEqual({ empty, whileDetached, afterAttach: model.panes.get().map(describe) }, {
				empty: { id: 'initial', kind: SessionGridPaneKind.Slot, session: undefined, chat: undefined, sticky: false, tabs: [], showsTabs: false },
				whileDetached: {
					panes: [
						{ id: slotId, kind: SessionGridPaneKind.Slot, session: 'parent', chat: '/chat', sticky: true, tabs: ['/chat'], showsTabs: true },
						{ id: detached.id, kind: SessionGridPaneKind.Detached, session: 'parent', chat: '/child', sticky: false, tabs: ['/child'], showsTabs: true },
					],
					active: detached.id,
					sameSession: true,
				},
				afterAttach: [{ id: slotId, kind: SessionGridPaneKind.Slot, session: 'parent', chat: '/chat', sticky: true, tabs: ['/chat', '/child'], showsTabs: true }],
			});
		});

		test('the main chat shows again in the slot when the only chat that stood in for it moves to a pane of its own', () => {
			const model = createModel();
			const { session, child } = parentWithChild();
			model.restoreGrid([{ session, sticky: false }], 0);
			const [slotId] = model.getGridSlots().map(slot => slot.id);
			model.setActiveChat(session, child);
			model.closeChat(session, stubChat, { allowMainChat: true });
			const whileHidden = describe(model.panes.get()[0]);

			model.moveChatToGrid(session, child, slotId, Direction.Right);
			const [slot] = model.panes.get();

			assert.deepStrictEqual({ whileHidden, afterMove: describe(slot) }, {
				whileHidden: { id: slotId, kind: SessionGridPaneKind.Slot, session: 'parent', chat: '/child', sticky: false, tabs: ['/child'], showsTabs: false },
				afterMove: { id: slotId, kind: SessionGridPaneKind.Slot, session: 'parent', chat: '/chat', sticky: false, tabs: ['/chat'], showsTabs: true },
			});
		});

		for (const sameId of [true, false]) {
			for (const activeReplaced of [true, false]) {
				test(`a replacement of the session (${sameId ? 'same' : 'different'} id, ${activeReplaced ? 'its pane active' : 'another pane active'}) keeps the panes and their ids, and publishes their session and chat together with the grid and the active session`, () => {
					const model = createModel();
					const { session, child } = parentWithChild();
					const other = stubSession('other');
					model.restoreGrid([{ session, sticky: false }, { session: other, sticky: false }], 1);
					model.moveChatToGrid(session, child, model.getGridSlots()[0].id, Direction.Right);
					model.setActive(activeReplaced ? session : other);
					const before = model.panes.get();
					const sessionsBefore = before.map(pane => pane.session.get());
					const replacement = { ...session, sessionId: sameId ? session.sessionId : 'replaced', resource: URI.parse('test:///replaced') };
					const seen: string[] = [];
					const store = new DisposableStore();
					store.add(autorun(reader => {
						// The grid, its panes and the active session change in one transaction: no reader sees one without the others.
						const panes = model.panes.read(reader);
						const detached = panes.filter(pane => pane.kind === SessionGridPaneKind.Detached).map(pane => pane.session.read(reader));
						const grid = [...model.slotSessions.read(reader), ...detached].map(session => session?.resource.path).join(',');
						const shown = panes.map(pane => `${pane.session.read(reader)?.resource.path}${pane.chat.read(reader)?.resource.path}`).join(',');
						const activePane = model.activePane.read(reader);
						seen.push(`${grid} | ${shown} | active ${activePane?.session.read(reader)?.resource.path} in pane ${activePane && panes.indexOf(activePane)} showing ${activePane?.session.read(reader)?.resource.path}`);
					}));
					model.updateSession(session, replacement);
					store.dispose();
					const after = model.panes.get();
					const active = activeReplaced ? '/parent' : '/other';
					const activeAfter = activeReplaced ? '/replaced' : '/other';
					const activeIndex = activeReplaced ? 0 : 1;

					assert.deepStrictEqual({
						samePanes: before.length === after.length && before.every((pane, index) => pane === after[index]),
						ids: after.map(pane => pane.id),
						newSessions: after.map((pane, index) => pane.session.get() !== sessionsBefore[index]),
						sessions: after.map(pane => pane.session.get() === replacement),
						seen,
					}, {
						samePanes: true,
						ids: before.map(pane => pane.id),
						newSessions: [true, false, true],
						sessions: [true, false, true],
						seen: [
							`/parent,/other,/parent | /parent/chat,/other/chat,/parent/child | active ${active} in pane ${activeIndex} showing ${active}`,
							`/replaced,/other,/replaced | /replaced/chat,/other/chat,/replaced/child | active ${activeAfter} in pane ${activeIndex} showing ${activeAfter}`,
						],
					});
				});
			}
		}

		test('a replacement whose chats have other resources keeps the detached pane of a chat it maps, and keeps it active', () => {
			const model = createModel();
			const { session, child } = parentWithChild();
			model.restoreGrid([{ session, sticky: false }], 0);
			model.moveChatToGrid(session, child, model.getGridSlots()[0].id, Direction.Right);
			const ids = model.panes.get().map(pane => pane.id);
			const main: IChat = { ...stubChat, resource: URI.parse('other:///chat') };
			const movedChild: IChat = { ...child, resource: URI.parse('other:///child') };
			const replacement = { ...session, sessionId: 'replaced', resource: URI.parse('other:///replaced'), mainChat: constObservable(main), chats: constObservable([main, movedChild]) };
			model.updateSession(session, replacement, false, new ResourceMap<URI>([[stubChat.resource, main.resource], [child.resource, movedChild.resource]]));

			assert.deepStrictEqual({ panes: model.panes.get().map(describe), active: model.activePane.get()?.id }, {
				panes: [
					{ id: ids[0], kind: SessionGridPaneKind.Slot, session: 'replaced', chat: '/chat', sticky: false, tabs: ['/chat'], showsTabs: true },
					{ id: ids[1], kind: SessionGridPaneKind.Detached, session: 'replaced', chat: '/child', sticky: false, tabs: ['/child'], showsTabs: true },
				],
				active: ids[1],
			});
		});

		test('a replacement whose chats have other resources shows, in the session\'s slot, the chat it maps the chat the slot showed to, rather than its initial chat', () => {
			const model = createModel();
			const peer: IChat = { ...stubChat, resource: URI.parse('test:///peer') };
			const session = { ...stubSession('parent'), chats: constObservable([stubChat, peer]) };
			model.restoreGrid([{ session, sticky: false }], 0);
			model.setActiveChat(session, peer);
			const ids = model.panes.get().map(pane => pane.id);
			const main: IChat = { ...stubChat, resource: URI.parse('other:///chat') };
			const movedPeer: IChat = { ...peer, resource: URI.parse('other:///peer') };
			const replacement = { ...session, sessionId: 'replaced', resource: URI.parse('other:///replaced'), mainChat: constObservable(main), chats: constObservable([main, movedPeer]) };
			model.updateSession(session, replacement, false, new ResourceMap<URI>([[stubChat.resource, main.resource], [peer.resource, movedPeer.resource]]));

			assert.deepStrictEqual(model.panes.get().map(describe), [
				{ id: ids[0], kind: SessionGridPaneKind.Slot, session: 'replaced', chat: '/peer', sticky: false, tabs: ['/chat', '/peer'], showsTabs: true },
			]);
		});

		test('a replacement of the session seeds the pane\'s tabs from the persisted session state again, rather than carrying over the closed tabs of the replaced session', () => {
			const peer: IChat = { ...stubChat, resource: URI.parse('test:///peer') };
			const child: IChat = { ...stubChat, resource: URI.parse('test:///child') };
			const session = { ...stubSession('parent'), chats: constObservable([stubChat, peer, child]) };
			// The persisted state of the session: its peer chat is closed.
			const persistedClosed = new Map([[session.resource.toString(), [peer.resource.toString()]]]);
			const model = disposables.add(new VisibleSessions(
				candidate => candidate.mainChat.get(),
				candidate => persistedClosed.get(candidate.resource.toString()) ?? [],
				() => [],
				() => { },
				new class extends mock<IUriIdentityService>() { override readonly extUri = extUriBiasedIgnorePathCase; },
			));
			model.restoreGrid([{ session, sticky: false }], 0);
			const [pane] = model.panes.get();
			// Closed in memory only: the service persists closed tabs, the model does not.
			model.closeChat(session, child);
			const closedBefore = pane.tabs.closedChats.get().map(chat => chat.resource.path);
			model.updateSession(session, { ...session });

			assert.deepStrictEqual({
				samePane: model.panes.get()[0] === pane,
				closedBefore,
				closedAfter: pane.tabs.closedChats.get().map(chat => chat.resource.path),
				openAfter: pane.tabs.openChats.get().map(chat => chat.resource.path),
			}, {
				samePane: true,
				closedBefore: ['/peer', '/child'],
				closedAfter: ['/peer'],
				openAfter: ['/chat', '/child'],
			});
		});

		test('the session leaving the grid removes its slot and detached panes', () => {
			const model = createModel();
			const { session, child } = parentWithChild();
			const other = stubSession('other');
			model.restoreGrid([{ session, sticky: false }, { session: other, sticky: false }], 0);
			model.moveChatToGrid(session, child, model.getGridSlots()[0].id, Direction.Right);
			model.removeMany([session.sessionId]);

			assert.deepStrictEqual(model.panes.get().map(describe), [
				{ id: model.getGridSlots()[0].id, kind: SessionGridPaneKind.Slot, session: 'other', chat: '/chat', sticky: false, tabs: ['/chat'], showsTabs: false },
			]);
		});
	});

	suite('setActive', () => {

		test('opening B after non-sticky A replaces A in place', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.setActive(B);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['B'],
				active: 'B',
				sticky: [],
			});
		});

		test('opening B when active A is sticky appends B (no other non-sticky)', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'B',
				sticky: ['A'],
			});
		});

		test('opening C when active is sticky and a non-sticky exists replaces the non-sticky', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);            // visible: [A, B], active: B (non-sticky)
			model.setActive(A);            // active flips to A (sticky); B remains non-sticky
			model.setActive(C);            // active A is sticky → replace most-recent non-sticky B

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C'],
				active: 'C',
				sticky: ['A'],
			});
		});

		test('opening D when all visible are sticky appends D at the end', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			const D = stubSession('D');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);
			model.setActive(C);
			model.toggleStickiness(C);
			model.setActive(D);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B', 'C', 'D'],
				active: 'D',
				sticky: ['A', 'B', 'C'],
			});
		});

		test('opens with multiple non-sticky sessions side by side', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(B);            // [A, B] active:B
			model.setActive(A);            // [A, B] active:A (sticky)
			model.setActive(C);            // active sticky → replace non-sticky B → [A, C]

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C'],
				active: 'C',
				sticky: ['A'],
			});
		});

		test('opening an already-visible session keeps its slot, only changes active', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(B);            // [A, B] active:B
			const visibleSessionsBeforeActivation = model.slotSessions.get();
			model.setActive(A);            // [A, B] active:A — A keeps its slot
			const visibleSessionsAfterActivation = model.slotSessions.get();

			assert.deepStrictEqual({
				...snapshot(model, visibleSessionsAfterActivation),
				visibleSessionsReferencePreserved: visibleSessionsAfterActivation === visibleSessionsBeforeActivation,
			}, {
				visible: ['A', 'B'],
				active: 'A',
				sticky: ['A'],
				visibleSessionsReferencePreserved: true,
			});
		});

		test('setActive(undefined) replaces the active non-sticky slot with the empty slot', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);            // [A, B] active:B, sticky:[A]
			model.setActive(undefined);    // active B is non-sticky → replaced by empty slot

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', undefined],
				active: undefined,
				sticky: ['A'],
			});
		});

		test('setActive(undefined) is idempotent when the empty slot is already active', () => {
			const model = createModel();
			const A = stubSession('A');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(undefined);    // [A, undefined] active:undefined
			model.setActive(undefined);    // no second empty slot is created

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', undefined],
				active: undefined,
				sticky: ['A'],
			});
		});

		test('setActive(undefined) when an empty slot already exists keeps it (no duplicate)', () => {
			const model = createModel();
			const A = stubSession('A');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(undefined);    // [A, undefined] active:undefined (empty slot)
			model.setActive(A);            // active flips to A (sticky); empty slot remains
			const visibleSessionsBeforeActivation = model.slotSessions.get();
			model.setActive(undefined);    // activates the existing empty slot
			const visibleSessionsAfterActivation = model.slotSessions.get();

			assert.deepStrictEqual({
				...snapshot(model, visibleSessionsAfterActivation),
				visibleSessionsReferencePreserved: visibleSessionsAfterActivation === visibleSessionsBeforeActivation,
			}, {
				visible: ['A', undefined],
				active: undefined,
				sticky: ['A'],
				visibleSessionsReferencePreserved: true,
			});
		});

		test('opening a real session while the empty slot is the only most-recent non-sticky replaces it', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(undefined);    // [A, undefined] active:undefined
			model.setActive(A);            // active flips to A (sticky); empty slot remains
			model.setActive(B);            // active A is sticky → replace most-recent non-sticky (empty)

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'B',
				sticky: ['A'],
			});
		});
	});

	suite('toggleStickiness', () => {

		test('toggling a visible non-sticky session sticky keeps its slot', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);            // [A, B] active:B
			model.toggleStickiness(B);     // B stays in its slot, becomes sticky

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'B',
				sticky: ['A', 'B'],
			});
		});

		test('toggling a visible sticky session non-sticky keeps its slot', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(B);            // [A, B] active:B
			model.toggleStickiness(A);     // A stays in its slot, becomes non-sticky

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'B',
				sticky: [],
			});
		});

		test('toggling a not-visible session sticky appends it at the end', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);            // [A]
			model.toggleStickiness(B);     // B not visible → append as sticky

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'A',
				sticky: ['B'],
			});
		});

		test('after toggling a sticky session non-sticky, opening a new session replaces that newly-non-sticky', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			const D = stubSession('D');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] sticky:[A, B] active:B
			model.toggleStickiness(B);     // B becomes the (only) non-sticky → most-recent
			model.setActive(C);            // active B is non-sticky → replaces B in place

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C'],
				active: 'C',
				sticky: ['A'],
			});

			// Open D while active C is non-sticky → replaces C
			model.setActive(D);
			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'D'],
				active: 'D',
				sticky: ['A'],
			});
		});
	});

	suite('insertAt', () => {

		test('inserts a not-yet-visible session to the left of a target as non-sticky and activates it', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // visible: [A, B] sticky:[A, B]
			model.insertAt(C, 'B', 'left');

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C', 'B'],
				active: 'C',
				sticky: ['A', 'B'],
			});
		});

		test('inserts a not-yet-visible session to the right of a target as non-sticky and activates it', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // visible: [A, B]
			model.insertAt(C, 'A', 'right');

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C', 'B'],
				active: 'C',
				sticky: ['A', 'B'],
			});
		});

		test('moves an already-visible non-sticky session and preserves non-sticky state', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);            // [A, B] non-sticky:[B]
			model.insertAt(C, 'A', 'left'); // [C, A, B] non-sticky:[C, B]
			model.insertAt(C, 'B', 'right'); // move C to end

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B', 'C'],
				active: 'C',
				sticky: ['A'],
			});
		});

		test('moves an already-visible sticky session and preserves sticky state', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);
			model.setActive(C);
			model.toggleStickiness(C);     // [A, B, C] sticky:[A, B, C]
			model.insertAt(A, 'C', 'right'); // move A to end, stays sticky

			assert.deepStrictEqual(snapshot(model), {
				visible: ['B', 'C', 'A'],
				active: 'A',
				sticky: ['B', 'C', 'A'],
			});
		});

		test('dropping a session to the right of its left neighbour is a no-op for layout but still activates it', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B]
			model.insertAt(B, 'A', 'right');

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'B',
				sticky: ['A', 'B'],
			});
		});

		test('dropping a session to the left of its right neighbour is a no-op for layout but still activates it', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B]
			model.insertAt(A, 'B', 'left');

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B'],
				active: 'A',
				sticky: ['A', 'B'],
			});
		});

		test('does not change the active session when activate is false', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] active:B
			model.insertAt(C, 'A', 'right', false);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C', 'B'],
				active: 'B',
				sticky: ['A', 'B'],
			});
		});

		test('is a no-op when the target session is not visible', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);     // [A]
			model.insertAt(C, B.sessionId, 'left');

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A'],
				active: 'A',
				sticky: ['A'],
			});
		});

		test('inserting a new session makes it the most-recent non-sticky for subsequent setActive', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			const D = stubSession('D');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] sticky:[A, B]
			model.insertAt(C, 'A', 'right'); // [A, C, B] non-sticky:[C]
			model.setActive(A);            // active sticky → no grid change
			model.setActive(D);            // active sticky → replace most-recent non-sticky C

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'D', 'B'],
				active: 'D',
				sticky: ['A', 'B'],
			});
		});

		test('insertAt(undefined, ...) adds an empty slot at the requested position and activates it', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] sticky:[A, B]
			model.insertAt(undefined, 'A', 'right');

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', undefined, 'B'],
				active: undefined,
				sticky: ['A', 'B'],
			});
		});

		for (const side of ['left', 'right'] as const) {
			for (const activate of [false, true]) {
				test(`moves the existing empty slot to the ${side} with activate=${activate}`, () => {
					const model = createModel();
					const A = stubSession('A');
					const B = stubSession('B');
					const C = stubSession('C');
					model.restoreGrid([
						{ session: A, sticky: true },
						{ session: undefined, sticky: false },
						{ session: B, sticky: true },
						{ session: C, sticky: false },
					], 2);

					model.insertAt(undefined, side === 'left' ? 'A' : 'C', side, activate);

					assert.deepStrictEqual(snapshot(model), {
						visible: side === 'left' ? [undefined, 'A', 'B', 'C'] : ['A', 'B', 'C', undefined],
						active: activate ? undefined : 'B',
						sticky: ['A', 'B'],
					});
				});
			}
		}

		test('moving the empty slot makes it the most-recent non-sticky slot', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			model.restoreGrid([
				{ session: A, sticky: true },
				{ session: undefined, sticky: false },
				{ session: B, sticky: false },
			], 0);

			model.insertAt(undefined, 'B', 'right', false);
			model.setActive(C);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B', 'C'],
				active: 'C',
				sticky: ['A'],
			});
		});
	});

	suite('openInSlot', () => {

		type Replaced = { readonly session: string; readonly index: number; readonly sticky: boolean; readonly by: string | undefined };

		test('opens a session in place of the session of a slot, which keeps its place, and reports the replaced session with its pin', () => {
			const replaced: Replaced[] = [];
			const model = createModel((session, index, sticky, by) => replaced.push({ session: session.sessionId, index, sticky, by }));
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			model.restoreGrid([{ session: A, sticky: true }, { session: B, sticky: false }], 1);
			const slotOfA = model.getGridSlots()[0].id;

			model.openInSlot(C, 'A');

			assert.deepStrictEqual({ ...snapshot(model), keepsSlot: model.getGridSlots()[0].id === slotOfA, replaced }, {
				visible: ['C', 'B'],
				active: 'C',
				sticky: [],
				keepsSlot: true,
				replaced: [{ session: 'A', index: 0, sticky: true, by: 'C' }],
			});
		});

		test('moves a session the grid shows elsewhere into the slot, keeping its own pin', () => {
			const replaced: Replaced[] = [];
			const model = createModel((session, index, sticky, by) => replaced.push({ session: session.sessionId, index, sticky, by }));
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			model.restoreGrid([{ session: A, sticky: false }, { session: B, sticky: false }, { session: C, sticky: true }], 0);
			const slotOfA = model.getGridSlots()[0].id;

			model.openInSlot(C, 'A');

			assert.deepStrictEqual({ ...snapshot(model), keepsSlot: model.getGridSlots()[0].id === slotOfA, replaced }, {
				visible: ['C', 'B'],
				active: 'C',
				sticky: ['C'],
				keepsSlot: true,
				replaced: [{ session: 'A', index: 0, sticky: false, by: 'C' }],
			});
		});
	});

	test('swapSlots swaps the places of two slots, each keeping its session, pane and pin, and activates the first; anything but two distinct slots changes nothing', () => {
		const replaced: string[] = [];
		const model = createModel(session => replaced.push(session.sessionId));
		const [A, B, C] = ['A', 'B', 'C'].map(id => stubSession(id));
		model.restoreGrid([{ session: A, sticky: true }, { session: B, sticky: false }, { session: C, sticky: false }], 1);
		const [paneOfA, paneOfB, paneOfC] = model.slotPanes.get();

		const swapped = model.swapSlots('C', 'A');
		const rejected = [model.swapSlots('A', 'A'), model.swapSlots('A', 'X'), model.swapSlots(undefined, 'A')];

		assert.deepStrictEqual({ swapped, rejected, ...snapshot(model), panes: model.slotPanes.get(), replaced }, {
			swapped: true,
			rejected: [false, false, false],
			visible: ['C', 'B', 'A'],
			active: 'C',
			sticky: ['A'],
			panes: [paneOfC, paneOfB, paneOfA],
			replaced: [],
		});
	});

	suite('restoreGrid', () => {

		test('builds the grid in order with the correct active and sticky slots', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.restoreGrid([
				{ session: A, sticky: true },
				{ session: B, sticky: false },
				{ session: C, sticky: false },
			], 1);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B', 'C'],
				active: 'B',
				sticky: ['A'],
			});
		});

		test('restores the empty (new-session) slot as active', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.restoreGrid([
				{ session: A, sticky: true },
				{ session: B, sticky: false },
				{ session: undefined, sticky: false },
			], 2);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'B', undefined],
				active: undefined,
				sticky: ['A'],
			});
		});

		test('a later session can be inserted to the left of the empty slot without stealing active', () => {
			const model = createModel();
			const A = stubSession('A');

			// Only the empty slot is available initially and it is active.
			model.restoreGrid([
				{ session: undefined, sticky: false },
			], 0);

			// A becomes available later and is anchored to the left of the empty slot.
			model.insertAt(A, undefined, 'left', false);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', undefined],
				active: undefined,
				sticky: [],
			});
		});

		test('replaces a previous transient state and disposes orphaned wrappers', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			// Transient state: a fresh session is shown.
			model.setActive(A);

			// Restore overrides it entirely with the persisted grid.
			model.restoreGrid([
				{ session: B, sticky: false },
			], 0);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['B'],
				active: 'B',
				sticky: [],
			});
		});
	});

	suite('updateSession', () => {

		test('is a no-op when the session is not visible', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const Bv2 = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.updateSession(B, Bv2);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A'],
				active: 'A',
				sticky: ['A'],
			});
		});

		test('replaces a visible session with one having a new id, preserving slot and sticky state', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');
			const Bnew = stubSession('Bnew');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);
			model.setActive(C);            // [A, B, C] sticky:[A, B] active:C
			model.updateSession(B, Bnew);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'Bnew', 'C'],
				active: 'C',
				sticky: ['A', 'Bnew'],
			});
		});

		test('updates the active observable when the replaced session was active', () => {
			const model = createModel();
			const A = stubSession('A');
			const Anew = stubSession('Anew');

			model.setActive(A);            // [A] active:A
			model.updateSession(A, Anew);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['Anew'],
				active: 'Anew',
				sticky: [],
			});
		});

		test('publishes replacement focus intent atomically with the active session', () => {
			const model = createModel();
			const draft = stubSession('draft');
			const replacement = stubSession('replacement');
			const other = stubSession('other');
			model.setActive(draft);
			const states: { active: string | undefined; preserveFocus: boolean }[] = [];
			disposables.add(autorun(reader => {
				states.push({
					active: model.activePane.read(reader)?.session.read(reader)?.sessionId,
					preserveFocus: model.activePreserveFocus.read(reader),
				});
			}));

			model.updateSession(draft, replacement, true);
			model.setActive(other);

			assert.deepStrictEqual(states, [
				{ active: 'draft', preserveFocus: false },
				{ active: 'replacement', preserveFocus: true },
				{ active: 'other', preserveFocus: false },
			]);
		});

		test('replaces the session of the pane even when the session id is unchanged', () => {
			const model = createModel();
			const A = stubSession('A');
			const Av2 = stubSession('A');

			model.setActive(A);
			const originalSession = activeOf(model);

			model.updateSession(A, Av2);

			const newSession = activeOf(model);
			assert.strictEqual(newSession?.sessionId, 'A');
			assert.notStrictEqual(newSession, originalSession);
			assert.deepStrictEqual(snapshot(model), {
				visible: ['A'],
				active: 'A',
				sticky: [],
			});
		});

		test('preserves most-recent-non-sticky tracking so subsequent setActive replaces the updated slot', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const Bnew = stubSession('Bnew');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);            // [A, B] sticky:[A] active:B (non-sticky, most-recent)
			model.setActive(A);            // active flips to A (sticky); B remains most-recent non-sticky
			model.updateSession(B, Bnew);  // [A, Bnew] sticky:[A]
			model.setActive(C);            // active A sticky → replace most-recent non-sticky Bnew

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C'],
				active: 'C',
				sticky: ['A'],
			});
		});
	});

	suite('removeMany', () => {

		test('removing the active middle session falls back to its leftward neighbour', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);
			model.setActive(C);
			model.toggleStickiness(C);     // [A, B, C] sticky:[A, B, C] active:C
			model.setActive(B);            // active flips to B (sticky), keeps slot
			model.removeMany(['B']);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C'],
				active: 'A',
				sticky: ['A', 'C'],
			});
		});

		test('removing the active first session falls back to the new first slot', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] sticky:[A, B] active:B
			model.setActive(A);            // active A (sticky), keeps slot
			model.removeMany(['A']);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['B'],
				active: 'B',
				sticky: ['B'],
			});
		});

		test('removing the active last session falls back to its leftward neighbour', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] sticky:[A, B] active:B

			model.removeMany(['B']);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A'],
				active: 'A',
				sticky: ['A'],
			});
		});

		test('removing the only visible active session clears the active observable', () => {
			const model = createModel();
			const A = stubSession('A');

			model.setActive(A);            // [A] active:A
			model.removeMany(['A']);

			assert.deepStrictEqual(snapshot(model), {
				visible: [],
				active: undefined,
				sticky: [],
			});
		});

		test('removing the active session falls back to the empty slot when it is the leftward neighbour', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(undefined);    // [A, undefined] active:undefined
			model.insertAt(B, A.sessionId, 'right'); // [A, B, undefined] active:B (non-sticky)
			model.removeMany(['B']);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', undefined],
				active: 'A',
				sticky: ['A'],
			});
		});

		test('removing the active empty slot falls back to its leftward neighbour', () => {
			const model = createModel();
			const A = stubSession('A');

			model.setActive(A);
			model.toggleStickiness(A);     // [A] sticky:[A]
			model.setActive(undefined);    // [A, undefined] active:undefined (empty slot)
			model.removeMany([undefined]);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A'],
				active: 'A',
				sticky: ['A'],
			});
		});

		test('removing a non-active session leaves the active session unchanged', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);
			model.setActive(C);
			model.toggleStickiness(C);     // [A, B, C] sticky:[A, B, C] active:C
			model.removeMany(['B']);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A', 'C'],
				active: 'C',
				sticky: ['A', 'C'],
			});
		});

		test('removing the active session along with its leftward neighbour falls back further left', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');
			const C = stubSession('C');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);
			model.setActive(C);
			model.toggleStickiness(C);     // [A, B, C] sticky:[A, B, C] active:C

			model.removeMany(['B', 'C']);

			assert.deepStrictEqual(snapshot(model), {
				visible: ['A'],
				active: 'A',
				sticky: ['A'],
			});
		});

		test('removing all visible sessions including the active clears the active observable', () => {
			const model = createModel();
			const A = stubSession('A');
			const B = stubSession('B');

			model.setActive(A);
			model.toggleStickiness(A);
			model.setActive(B);
			model.toggleStickiness(B);     // [A, B] sticky:[A, B] active:B

			model.removeMany(['A', 'B']);

			assert.deepStrictEqual(snapshot(model), {
				visible: [],
				active: undefined,
				sticky: [],
			});
		});
	});
});

suite('VisibleSessions - slot open/close chats', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function makeChat(id: string): IChat {
		return { ...stubChat, resource: URI.parse(`test:///chat/${id}`), title: constObservable(id) };
	}

	function makeChatWith(id: string, interactivity: ChatInteractivity): IChat {
		return { ...makeChat(id), interactivity: constObservable(interactivity) };
	}

	function createSession(chats: IChat[], initialClosedChatUris?: Iterable<string>, initialActiveChat?: IChat) {
		const chatsObs = observableValue<readonly IChat[]>('chats', chats);
		const base = stubSession('S');
		const session: ISession = { ...base, chats: chatsObs, mainChat: constObservable(chats[0]) };
		const visible = slotOf(disposables, session, { activeChat: initialActiveChat ?? chats[0], closedChats: initialClosedChatUris });
		const ids = (list: readonly IChat[]) => list.map(c => c.title.get());
		return { visible, chatsObs, ids };
	}

	function snapshot(visible: ReturnType<typeof slotOf>, ids: (list: readonly IChat[]) => string[]) {
		return {
			open: ids(visible.openChats.get()),
			closed: ids(visible.closedChats.get()),
			active: visible.activeChat.get().title.get(),
		};
	}

	test('closing a non-main chat hides it from the tab strip and lists it as closed', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);
		visible.setActiveChat(b);

		visible.closeChat(b);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main'],
			closed: ['b'],
			active: 'main', // active falls back to an open chat
		});
	});

	test('the main chat does not close unless asked to', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);

		visible.closeChat(main);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main', 'b'],
			closed: [],
			active: 'main',
		});
	});

	test('the main chat closes when asked to, and the chat shown falls back to a tab that stays', () => {
		const [main, b, c] = [makeChat('main'), makeChat('b'), makeChat('c')];
		const { visible, ids } = createSession([main, b, c]);

		visible.closeChat(main, { allowMainChat: true });

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['b', 'c'],
			closed: ['main'],
			active: 'c',
		});
	});

	test('closing the main chat while another chat is shown keeps that chat shown, and the lone tab left hides the strip', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);
		visible.setActiveChat(b);

		visible.closeChat(main, { allowMainChat: true });

		assert.deepStrictEqual({ ...snapshot(visible, ids), showsTabs: visible.shouldShowChatTabs.get() }, {
			open: ['b'],
			closed: ['main'],
			active: 'b',
			showsTabs: false,
		});
	});

	test('the main chat stays open when no other chat would show as a tab', () => {
		const main = makeChat('main');
		const closed = makeChat('closed');
		const subagent = { ...makeChat('subagent'), origin: { kind: ChatOriginKind.Tool } };
		const internal = makeChatWith('internal', ChatInteractivity.Hidden);
		const { visible, ids } = createSession([main, closed, subagent, internal]);
		visible.closeChat(closed);

		visible.closeChat(main, { allowMainChat: true });

		assert.deepStrictEqual({ tabs: ids(visible.visibleChatTabs.get()), closed: ids(visible.closedChats.get()) }, {
			tabs: ['main'],
			closed: ['closed'],
		});
	});

	test('a closed main chat shows again when it is opened, without becoming the chat shown', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);
		visible.setActiveChat(b);
		visible.closeChat(main, { allowMainChat: true });
		const closed = snapshot(visible, ids);

		visible.openChat(main);

		assert.deepStrictEqual({ closed, opened: { ...snapshot(visible, ids), lastClosed: visible.lastClosedChat } }, {
			closed: { open: ['b'], closed: ['main'], active: 'b' },
			opened: { open: ['main', 'b'], closed: [], active: 'b', lastClosed: undefined },
		});
	});

	test('a closed main chat shows again when it becomes the chat shown', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);
		visible.setActiveChat(b);
		visible.closeChat(main, { allowMainChat: true });
		const closed = snapshot(visible, ids);

		visible.setActiveChat(main);

		assert.deepStrictEqual({ closed, shown: snapshot(visible, ids) }, {
			closed: { open: ['b'], closed: ['main'], active: 'b' },
			shown: { open: ['main', 'b'], closed: [], active: 'main' },
		});
	});

	test('closing the last other chat falls back to the main chat, which shows again', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);
		visible.setActiveChat(b);
		visible.closeChat(main, { allowMainChat: true });
		const closed = snapshot(visible, ids);

		visible.closeChat(b);

		assert.deepStrictEqual({ closed, fallenBack: { ...snapshot(visible, ids), lastClosed: visible.lastClosedChat?.title.get() } }, {
			closed: { open: ['b'], closed: ['main'], active: 'b' },
			fallenBack: { open: ['main'], closed: ['b'], active: 'main', lastClosed: 'b' },
		});
	});

	test('the main chat shows again when the chats that stood in for it are deleted', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, chatsObs, ids } = createSession([main, b]);
		visible.setActiveChat(b);
		visible.closeChat(main, { allowMainChat: true });
		const closed = snapshot(visible, ids);

		chatsObs.set([main], undefined);

		assert.deepStrictEqual({ closed, deleted: snapshot(visible, ids) }, {
			closed: { open: ['b'], closed: ['main'], active: 'b' },
			deleted: { open: ['main'], closed: [], active: 'main' },
		});
	});

	test('opening a closed chat restores it to the tab strip', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b]);
		visible.closeChat(b);

		visible.openChat(b);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main', 'b'],
			closed: [],
			active: 'main',
		});
	});

	test('deleting a closed chat drops it from the closed list', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, chatsObs, ids } = createSession([main, b]);
		visible.closeChat(b);

		chatsObs.set([main], undefined); // chat is removed from the session

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main'],
			closed: [],
			active: 'main',
		});
	});

	test('seeded closed chats are restored as hidden (persistence)', () => {
		const [main, b, c] = [makeChat('main'), makeChat('b'), makeChat('c')];
		const { visible, ids } = createSession([main, b, c], [b.resource.toString()]);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main', 'c'],
			closed: ['b'],
			active: 'main',
		});
	});

	test('a seeded chat that is also the restored active chat stays open', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		// The persisted active chat must never be hidden, even if it also appears
		// in the persisted closed set (inconsistent state).
		const { visible, ids } = createSession([main, b], [b.resource.toString()], b);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main', 'b'],
			closed: [],
			active: 'b',
		});
	});

	test('a seeded main chat stays hidden while another chat is the restored active chat', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible, ids } = createSession([main, b], [main.resource.toString()], b);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['b'],
			closed: ['main'],
			active: 'b',
		});
	});

	test('a seeded main chat that is the restored active chat stays open', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		// The chat shown is never hidden, so the session cannot open without a chat
		// when the persisted closed set holds every chat.
		const { visible, ids } = createSession([main, b], [main.resource.toString(), b.resource.toString()]);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main'],
			closed: ['b'],
			active: 'main',
		});
	});

	test('lastClosedChat returns the most recently closed chat regardless of creation order', () => {
		// B was created before C, but if C is closed first and then B,
		// lastClosedChat should return B (not C, which closedChats.at(-1) would wrongly give).
		const [main, b, c] = [makeChat('main'), makeChat('b'), makeChat('c')];
		const { visible } = createSession([main, b, c]);

		visible.closeChat(c); // close C first
		visible.closeChat(b); // close B last

		assert.strictEqual(visible.lastClosedChat?.title.get(), 'b');
	});

	test('lastClosedChat updates after reopening the last-closed chat', () => {
		const [main, b, c] = [makeChat('main'), makeChat('b'), makeChat('c')];
		const { visible } = createSession([main, b, c]);

		visible.closeChat(b);
		visible.closeChat(c);
		assert.strictEqual(visible.lastClosedChat?.title.get(), 'c');

		visible.openChat(c); // reopen C — B is now the last closed
		assert.strictEqual(visible.lastClosedChat?.title.get(), 'b');
	});

	test('lastClosedChat returns undefined when no chats are closed', () => {
		const [main, b] = [makeChat('main'), makeChat('b')];
		const { visible } = createSession([main, b]);

		assert.strictEqual(visible.lastClosedChat, undefined);
	});

	test('lastClosedChat skips deleted chats and returns the next valid one', () => {
		const [main, b, c] = [makeChat('main'), makeChat('b'), makeChat('c')];
		const { visible, chatsObs } = createSession([main, b, c]);

		visible.closeChat(b);
		visible.closeChat(c);
		// Delete C from the session (simulates permanent deletion)
		chatsObs.set([main, b], undefined);

		// C is gone; lastClosedChat should fall back to B
		assert.strictEqual(visible.lastClosedChat?.title.get(), 'b');
	});

	test('hidden chats are excluded from the tab strip but read-only chats are not', () => {
		const main = makeChatWith('main', ChatInteractivity.Full);
		const readOnly = makeChatWith('ro', ChatInteractivity.ReadOnly);
		const hidden = makeChatWith('hidden', ChatInteractivity.Hidden);
		const { visible, ids } = createSession([main, readOnly, hidden]);

		assert.deepStrictEqual(snapshot(visible, ids), {
			open: ['main', 'ro'],
			closed: [],
			active: 'main',
		});
	});
});

suite('VisibleSessions - slot visibleChatTabs', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function makeChat(id: string, status = SessionStatus.Completed, origin?: ChatOriginKind): IChat {
		return {
			...stubChat,
			resource: URI.parse(`test:///chat/${id}`),
			title: constObservable(id),
			status: constObservable(status),
			origin: origin ? { kind: origin } : undefined,
		};
	}

	function createSession(chats: IChat[], initialShownRelatedChatUris?: Iterable<string>) {
		const base = stubSession('S');
		const session: ISession = { ...base, chats: constObservable(chats), mainChat: constObservable(chats[0]) };
		return slotOf(disposables, session, { activeChat: chats[0], shownRelatedChats: initialShownRelatedChatUris });
	}

	test('keeps provider order and hides tool-origin (subagent) chats by default', () => {
		const visible = createSession([
			makeChat('main'),
			makeChat('draft', SessionStatus.Untitled),
			makeChat('tool', SessionStatus.Completed, ChatOriginKind.Tool),
			makeChat('second'),
		]);

		// Subagent (tool-origin) chats are hidden from the tab strip by default.
		assert.deepStrictEqual(visible.visibleChatTabs.get().map(c => c.title.get()), ['main', 'draft', 'second']);
	});

	test('surfaces a subagent tab once it is explicitly opened, and hides it again on close', () => {
		const chats = [
			makeChat('main'),
			makeChat('tool', SessionStatus.Completed, ChatOriginKind.Tool),
		];
		const visible = createSession(chats);
		const tool = chats[1];

		visible.openChat(tool);
		const afterOpen = visible.visibleChatTabs.get().map(c => c.title.get());
		visible.closeChat(tool);
		const afterClose = visible.visibleChatTabs.get().map(c => c.title.get());

		assert.deepStrictEqual({ afterOpen, afterClose }, {
			afterOpen: ['main', 'tool'],
			afterClose: ['main'],
		});
	});

	test('restores an explicitly opened subagent tab', () => {
		const chats = [
			makeChat('main'),
			makeChat('tool', SessionStatus.Completed, ChatOriginKind.Tool),
		];

		const visible = createSession(chats, [chats[1].resource.toString()]);

		assert.deepStrictEqual(visible.visibleChatTabs.get().map(c => c.title.get()), ['main', 'tool']);
	});

	test('a closed subagent tab is not added to the reopenable closed chats', () => {
		const chats = [
			makeChat('main'),
			makeChat('tool', SessionStatus.Completed, ChatOriginKind.Tool),
		];
		const visible = createSession(chats);
		const tool = chats[1];

		visible.openChat(tool);
		visible.closeChat(tool);

		assert.deepStrictEqual(visible.closedChats.get().map(c => c.title.get()), []);
	});

	test('shows side-chat (`/btw`) origin chats in the ordinary tab strip', () => {
		const visible = createSession([
			makeChat('main'),
			makeChat('side', SessionStatus.Completed, ChatOriginKind.SideChat),
			makeChat('second'),
		]);

		assert.deepStrictEqual(visible.visibleChatTabs.get().map(c => c.title.get()), ['main', 'side', 'second']);
	});
});

suite('VisibleSessions - slot shouldShowChatTabs', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function makeChat(id: string, title: string, origin?: ChatOriginKind): IChat {
		return {
			...stubChat,
			resource: URI.parse(`test:///chat/${id}`),
			title: constObservable(title),
			status: constObservable(SessionStatus.Completed),
			origin: origin ? { kind: origin } : undefined,
		};
	}

	function createSession(sessionTitle: string, chats: IChat[]) {
		const base = stubSession('S');
		const session: ISession = { ...base, title: constObservable(sessionTitle), chats: constObservable(chats), mainChat: constObservable(chats[0]) };
		return slotOf(disposables, session, { activeChat: chats[0] });
	}

	test('hidden for a single chat matching the session title', () => {
		const visible = createSession('Title', [makeChat('main', 'Title')]);
		assert.strictEqual(visible.shouldShowChatTabs.get(), false);
	});

	test('hidden for a single chat even when its title diverged from the session title', () => {
		const visible = createSession('Session Title', [makeChat('main', 'Chat Title')]);
		assert.strictEqual(visible.shouldShowChatTabs.get(), false);
	});

	test('shown for more than one chat even if a chat title matches the session title', () => {
		const visible = createSession('main', [makeChat('main', 'main'), makeChat('second', 'second')]);
		assert.strictEqual(visible.shouldShowChatTabs.get(), true);
	});

	test('hidden for a single non-tool chat matching the session title even when it has a subagent', () => {
		const visible = createSession('Title', [
			makeChat('main', 'Title'),
			makeChat('tool', 'tool', ChatOriginKind.Tool),
		]);
		// Subagents on their own do not show the strip; the Conversations menu
		// (which lists subagents) surfaces in the session header instead.
		assert.strictEqual(visible.shouldShowChatTabs.get(), false);
	});

	test('shown once a subagent tab is explicitly opened (multiple visible tabs)', () => {
		const chats = [makeChat('main', 'Title'), makeChat('tool', 'tool', ChatOriginKind.Tool)];
		const visible = createSession('Title', chats);
		visible.openChat(chats[1]);
		// Opening a subagent surfaces it as a second visible tab, so the strip is
		// shown to display both tabs.
		assert.strictEqual(visible.shouldShowChatTabs.get(), true);
	});

	test('shown when a side chat exists alongside the main chat', () => {
		const visible = createSession('Title', [
			makeChat('main', 'Title'),
			makeChat('side', 'side', ChatOriginKind.SideChat),
		]);
		assert.strictEqual(visible.shouldShowChatTabs.get(), true);
	});

	test('hidden when there are no tab chats', () => {
		const main = makeChat('main', 'Title');
		const base = stubSession('S');
		const session: ISession = { ...base, title: constObservable('Title'), chats: constObservable<readonly IChat[]>([]), mainChat: constObservable(main) };
		const visible = slotOf(disposables, session, { activeChat: main });
		assert.strictEqual(visible.shouldShowChatTabs.get(), false);
	});

	test('hidden after a non-main chat is closed back down to a single visible tab', () => {
		const main = makeChat('main', 'Title');
		const second = makeChat('second', 'second');
		const visible = createSession('Title', [main, second]);

		assert.strictEqual(visible.shouldShowChatTabs.get(), true);
		assert.strictEqual(visible.visibleChatTabs.get().length, 2);

		visible.closeChat(second);

		assert.deepStrictEqual({
			shouldShowChatTabs: visible.shouldShowChatTabs.get(),
			visibleChatTabs: visible.visibleChatTabs.get().map(c => c.title.get()),
		}, {
			shouldShowChatTabs: false,
			visibleChatTabs: ['Title'],
		});
	});
});

suite('VisibleSessions - slot side chat tabs', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function makeChat(id: string, origin?: ChatOriginKind): IChat {
		return {
			...stubChat,
			resource: URI.parse(`test:///chat/${id}`),
			title: constObservable(id),
			status: constObservable(SessionStatus.Completed),
			origin: origin ? { kind: origin } : undefined,
		};
	}

	function createSession(chats: IChat[]) {
		const base = stubSession('S');
		const chatsObs = observableValue<readonly IChat[]>('chats', chats);
		const session: ISession = { ...base, chats: chatsObs, mainChat: constObservable(chats[0]) };
		const visible = slotOf(disposables, session, { activeChat: chats[0] });
		return { visible, chatsObs };
	}

	test('openChat keeps a side-chat origin chat available as a normal tab', () => {
		const chats = [makeChat('main'), makeChat('side', ChatOriginKind.SideChat)];
		const { visible } = createSession(chats);

		visible.openChat(chats[1]);

		assert.deepStrictEqual(visible.visibleChatTabs.get().map(c => c.title.get()), ['main', 'side']);
	});

	test('closeChat hides a side-chat origin chat into the reopenable closed set', () => {
		const chats = [makeChat('main'), makeChat('side', ChatOriginKind.SideChat)];
		const { visible } = createSession(chats);

		visible.closeChat(chats[1]);

		assert.deepStrictEqual({
			visible: visible.visibleChatTabs.get().map(c => c.title.get()),
			closed: visible.closedChats.get().map(c => c.title.get()),
		}, {
			visible: ['main'],
			closed: ['side'],
		});
	});

	test('the active-chat fallback can select a side chat like any other peer chat', () => {
		const main = makeChat('main');
		const second = makeChat('second');
		const side = makeChat('side', ChatOriginKind.SideChat);
		const { visible } = createSession([main, second, side]);

		visible.setActiveChat(second);
		visible.closeChat(second);

		assert.strictEqual(visible.activeChat.get(), side);
	});
});

suite('VisibleSessions - active chat removal fallback', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createModel() {
		const uriIdentity = new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUriBiasedIgnorePathCase;
		};
		return disposables.add(new VisibleSessions(
			session => session.mainChat.get(),
			() => [],
			() => [],
			() => { },
			uriIdentity,
		));
	}

	function makeChat(id: string, origin?: ChatOriginKind): IChat {
		return {
			...stubChat,
			resource: URI.parse(`test:///chat/${id}`),
			title: constObservable(id),
			status: constObservable(SessionStatus.Completed),
			origin: origin ? { kind: origin } : undefined,
		};
	}

	function createSession(chats: IChat[]) {
		const chatsObs = observableValue<readonly IChat[]>('chats', chats);
		const base = stubSession('S');
		const session: ISession = { ...base, chats: chatsObs, mainChat: constObservable(chats[0]) };
		return { session, chatsObs };
	}

	test('removing an active side chat falls back to the last visible tab, not an unopened tool chat', () => {
		const main = makeChat('main');
		const side = makeChat('side', ChatOriginKind.SideChat);
		const tool = makeChat('tool', ChatOriginKind.Tool);
		const { session, chatsObs } = createSession([main, side, tool]);
		const model = createModel();
		model.setActive(session);
		const visible = model.activePane.get()!;

		model.setActiveChat(session, side);
		chatsObs.set([main, tool], undefined);

		assert.deepStrictEqual({
			active: visible.chat.get()?.title.get(),
			open: visible.tabs.openChats.get().map(c => c.title.get()),
			visible: visible.tabs.visibleChatTabs.get().map(c => c.title.get()),
		}, {
			active: 'main',
			open: ['main', 'tool'],
			visible: ['main'],
		});
	});

	test('removing an active side chat can fall back to an explicitly opened tool tab', () => {
		const main = makeChat('main');
		const side = makeChat('side', ChatOriginKind.SideChat);
		const tool = makeChat('tool', ChatOriginKind.Tool);
		const { session, chatsObs } = createSession([main, side, tool]);
		const model = createModel();
		model.setActive(session);
		const visible = model.activePane.get()!;

		model.openChat(session, tool);
		model.setActiveChat(session, side);
		chatsObs.set([main, tool], undefined);

		assert.deepStrictEqual({
			active: visible.chat.get()?.title.get(),
			visible: visible.tabs.visibleChatTabs.get().map(c => c.title.get()),
		}, {
			active: 'tool',
			visible: ['main', 'tool'],
		});
	});

	test('a chat a chat window takes from the grid leaves the session\'s tabs, and is back once that window lets go of it, such as when it moves to the main window', () => {
		const main = makeChat('main');
		const second = makeChat('second', ChatOriginKind.SideChat);
		const { session } = createSession([main, second]);
		const model = createModel();
		model.setActive(session);
		const visible = model.activePane.get()!;
		model.openChat(session, second);

		const before = visible.tabs.openChats.get().map(c => c.title.get());
		const hold = model.hideChatFromGrid(session.sessionId, second.resource);
		const inWindow = visible.tabs.openChats.get().map(c => c.title.get());
		hold.dispose();

		assert.deepStrictEqual({ before, inWindow, back: visible.tabs.openChats.get().map(c => c.title.get()) }, {
			before: ['main', 'second'],
			inWindow: ['main'],
			back: ['main', 'second'],
		});
	});

	test('an active chat that another surface takes from the grid falls back to the last tab, or to the nearest chat it came from when asked', () => {
		const main = makeChat('main');
		const source = makeChat('source');
		const last = makeChat('last');
		const side: IChat = { ...makeChat('side'), origin: { kind: ChatOriginKind.SideChat, parentChat: source.resource } };
		const nested: IChat = { ...makeChat('nested'), origin: { kind: ChatOriginKind.SideChat, parentChat: side.resource } };
		const { session } = createSession([main, source, side, nested, last]);
		const model = createModel();
		model.setActive(session);
		const visible = model.activePane.get()!;
		const fallbackWhenHidden = (chat: IChat, options?: { readonly showAncestorInstead?: boolean }) => {
			model.setActiveChat(session, chat);
			const hold = model.hideChatFromGrid(session.sessionId, chat.resource, options);
			const fallback = visible.chat.get()?.title.get();
			hold.dispose();
			return fallback;
		};

		const fallbacks = {
			byDefault: fallbackWhenHidden(side),
			ancestor: fallbackWhenHidden(side, { showAncestorInstead: true }),
		};
		const sideHold = model.hideChatFromGrid(session.sessionId, side.resource, { showAncestorInstead: true });
		const nestedFallback = fallbackWhenHidden(nested, { showAncestorInstead: true });
		sideHold.dispose();

		assert.deepStrictEqual({ ...fallbacks, nested: nestedFallback }, { byDefault: 'last', ancestor: 'source', nested: 'source' });
	});

	test('a closed main chat reopens when a side chat moves out of the grid', () => {
		const main = makeChat('main');
		const side: IChat = { ...makeChat('side'), origin: { kind: ChatOriginKind.SideChat, parentChat: main.resource } };
		const { session } = createSession([main, side]);
		const model = createModel();
		model.setActive(session);
		const visible = model.activePane.get()!;
		model.setActiveChat(session, side);
		model.closeChat(session, main, { allowMainChat: true });

		const hold = model.hideChatFromGrid(session.sessionId, side.resource, { showAncestorInstead: true });
		assert.deepStrictEqual({
			active: visible.chat.get()?.title.get(),
			tabs: visible.tabs.visibleChatTabs.get().map(c => c.title.get()),
			closed: visible.tabs.closedChats.get().map(c => c.title.get()),
		}, { active: 'main', tabs: ['main'], closed: [] });
		hold.dispose();
	});
});

suite('VisibleSessions - slot per-chat model/mode', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function makeChat(id: string, modelId: string | undefined, modeId: string | undefined): IChat {
		return {
			...stubChat,
			resource: URI.parse(`test:///chat/${id}`),
			title: constObservable(id),
			modelId: constObservable(modelId),
			modelSource: constObservable(undefined),
			mode: constObservable(modeId ? { id: modeId, kind: 'agent' } : undefined),
		};
	}

	test('modelId and mode follow the active chat, not the session/default chat', () => {
		const first = makeChat('first', 'model-1', 'agent-1');
		const second = makeChat('second', 'model-2', 'agent-2');
		const base = stubSession('S');
		const session: ISession = { ...base, chats: constObservable([first, second]), mainChat: constObservable(first) };
		const visible = slotOf(disposables, session, { activeChat: first });

		assert.deepStrictEqual(
			{ modelId: visible.modelId.get(), mode: visible.mode.get() },
			{ modelId: 'model-1', mode: { id: 'agent-1', kind: 'agent' } },
		);

		visible.setActiveChat(second);

		assert.deepStrictEqual(
			{ modelId: visible.modelId.get(), mode: visible.mode.get() },
			{ modelId: 'model-2', mode: { id: 'agent-2', kind: 'agent' } },
		);
	});
});
