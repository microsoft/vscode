/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { ISession } from '../../../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionReplacedEvent } from '../../../common/sessionsProvider.js';
import { SessionsWindowChats, SessionsWindowChatsContribution } from '../../../browser/views/sessionsWindowChats.js';

suite('SessionsWindowChats', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const session = (id: string) => upcastPartial<ISession>({ sessionId: id, resource: URI.parse(`session://test/${id}`) });

	function create(storage: TestStorageService, active = true) {
		const onDidStartSession = disposables.add(new Emitter<ISession>());
		const onDidReplaceSession = disposables.add(new Emitter<ISessionReplacedEvent>());
		const onDidDeleteSession = disposables.add(new Emitter<ISession>());
		const onDidChange = disposables.add(new Emitter<boolean>());
		const agentsMode = new class extends mock<IAgentsModeService>() {
			override isActive = active;
			override readonly onDidChange = onDidChange.event;
		}();
		const management = new class extends mock<ISessionsManagementService>() {
			override readonly onDidStartSession = onDidStartSession.event;
			override readonly onDidReplaceSession = onDidReplaceSession.event;
			override readonly onDidDeleteSession = onDidDeleteSession.event;
			override readonly onDidChangeSessions = Event.None;
		}();
		disposables.add(new SessionsWindowChatsContribution(storage, agentsMode, management));
		const chats = disposables.add(new SessionsWindowChats(storage, agentsMode));
		const own = (...ids: string[]) => ids.filter(id => chats.state.get()?.isOwn(session(id)));
		const setActive = (value: boolean) => { agentsMode.isActive = value; onDidChange.fire(value); };
		return { chats, own, setActive, start: (id: string) => onDidStartSession.fire(session(id)), replace: (from: string, to: string) => onDidReplaceSession.fire({ from: session(from), to: session(to) }), remove: (id: string) => onDidDeleteSession.fire(session(id)) };
	}

	test('remembers the sessions the window starts in Agents mode, across a reload, and whether it shows all windows\' chats', () => {
		const storage = disposables.add(new TestStorageService());
		const window = create(storage);

		window.start('a');
		window.start('draft');
		window.replace('draft', 'b');
		window.start('c');
		window.remove('c');
		window.chats.setShowingAll(true);
		const own = window.own('a', 'b', 'c', 'draft', 'other');
		const reloaded = create(storage);

		window.setActive(false);
		window.start('outside');

		assert.deepStrictEqual({
			own,
			reloaded: reloaded.own('a', 'b', 'c', 'draft', 'outside'),
			reloadedShowingAll: reloaded.chats.state.get()?.showingAll,
			outsideMode: window.chats.state.get(),
		}, {
			own: ['a', 'b'],
			reloaded: ['a', 'b'],
			reloadedShowingAll: true,
			outsideMode: undefined,
		});
	});
});
