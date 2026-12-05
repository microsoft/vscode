/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChatSessionAttentionService, IChatSessionObserverService } from '../../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionObserverList, SessionObserverListContribution } from '../../browser/sessionObserver.contribution.js';

suite('Agents session observer list', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('tracks each chat and reacts to catalog, metadata, and main-chat changes', () => {
		const makeChat = (id: string, harness: string, updated: number) => {
			const title = observableValue('title', id);
			const updatedAt = observableValue<Date | undefined>('updatedAt', new Date(updated));
			const chat = upcastPartial<IChat>({
				resource: URI.parse(`agent-host-copilot:/${id}`), harness, createdAt: new Date(1),
				title, updatedAt, workspace: constObservable(undefined), status: constObservable(SessionStatus.Completed),
				isRead: constObservable(true), isArchived: constObservable(false),
			});

			return { chat, title, updatedAt };
		};
		const main = makeChat('main', 'copilot', 100);
		const peer = makeChat('peer', 'claude', 200);
		const chats = observableValue<readonly IChat[]>('chats', [main.chat]);
		const mainChat = observableValue('mainChat', main.chat);
		const branch = observableValue('branch', 'old');
		const session = upcastPartial<ISession>({ providerId: 'agent-host-copilot', harness: 'copilot', mainChat, chats, branch });
		const catalogChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const sessions = [session];
		const list = store.add(new SessionObserverList(upcastPartial<ISessionsManagementService>({
			onDidChangeSessions: catalogChanged.event, getSessions: () => sessions,
		})));
		let notifications = 0;
		store.add(list.onDidChange(() => notifications++));

		chats.set([main.chat, peer.chat], undefined);
		assert.deepStrictEqual(list.getSessions().map(info => [info.title, info.harness, info.lastActivityAt]), [
			['main', 'copilot', 100], ['peer', 'claude', 200],
		]);
		peer.title.set('renamed peer', undefined);
		peer.updatedAt.set(new Date(300), undefined);
		branch.set('new', undefined);
		assert.deepStrictEqual(list.getSessions().map(info => [info.title, info.lastActivityAt, info.repository?.branch]), [
			['main', 100, 'new'], ['renamed peer', 300, 'new'],
		]);
		assert.ok(notifications >= 4);

		mainChat.set(peer.chat, undefined);
		chats.set([peer.chat], undefined);
		assert.deepStrictEqual(list.getSessions().map(info => info.title), ['renamed peer']);
		sessions.length = 0;
		catalogChanged.fire(upcastPartial<ISessionsChangeEvent>({}));
		assert.deepStrictEqual(list.getSessions(), []);
	});

	test('opens attention notifications in the sessions grid and selects a peer chat', async () => {
		const parent = URI.parse('agent-host-copilot:/parent');
		const peer = URI.parse('agent-host-copilot:/parent#peer');
		const session = upcastPartial<ISession>({ resource: parent });
		const chat = upcastPartial<IChat>({ resource: peer });
		const calls: string[] = [];
		let open: ((resource: URI) => Promise<void>) | undefined;
		store.add(new SessionObserverListContribution(
			upcastPartial<IChatSessionObserverService>({ registerSessionList: () => ({ dispose() { } }) }),
			upcastPartial<ISessionsManagementService>({
				onDidChangeSessions: Event.None, getSessions: () => [],
				getSessionForChatResource: resource => resource.toString() === peer.toString() ? { session, chat } : undefined,
			}),
			upcastPartial<ISessionsService>({
				openChat: async (target, resource) => { calls.push(`chat:${target.resource.toString()}:${resource.toString()}`); },
				openSession: async resource => { calls.push(`session:${resource.toString()}`); },
			}),
			upcastPartial<IChatSessionAttentionService>({ registerSessionOpener: opener => { open = opener; return { dispose() { open = undefined; } }; } }),
		));
		assert.ok(open);
		await open(parent);
		await open(peer);
		assert.deepStrictEqual(calls, [`session:${parent.toString()}`, `chat:${parent.toString()}:${peer.toString()}`]);
	});
});
