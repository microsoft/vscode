/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAnyWorkspaceIdentifier } from '../../../../../../platform/workspace/common/workspace.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { ISession } from '../../../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionReplacedEvent } from '../../../common/sessionsProvider.js';
import { SessionsWindowChats, SessionsWindowChatsContribution } from '../../../browser/views/sessionsWindowChats.js';

suite('SessionsWindowChats', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const session = (id: string) => upcastPartial<ISession>({ sessionId: id, resource: URI.parse(`session://test/${id}`) });

	const folderWindow: IAnyWorkspaceIdentifier = { id: 'folder', uri: URI.file('/work/app') };
	const emptyWindow: IAnyWorkspaceIdentifier = { id: 'empty-window' };

	function create(storage: TestStorageService, windowWorkspace: IAnyWorkspaceIdentifier = folderWindow, active = true) {
		const onDidStartSession = disposables.add(new Emitter<ISession>());
		const onDidReplaceSession = disposables.add(new Emitter<ISessionReplacedEvent>());
		const onDidDeleteSession = disposables.add(new Emitter<ISession>());
		const onDidChange = disposables.add(new Emitter<boolean>());
		const agentsMode = new class extends mock<IAgentsModeService>() {
			override isActive = active;
			override readonly onDidChange = onDidChange.event;
			override getWindowWorkspace() { return this.isActive ? windowWorkspace : undefined; }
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

	test('remembers the sessions a folder window starts in Agents mode, across a reload; an empty window lists all chats', () => {
		const storage = disposables.add(new TestStorageService());
		const window = create(storage);

		window.start('a');
		window.start('draft');
		window.replace('draft', 'b');
		window.start('c');
		window.remove('c');
		const own = window.own('a', 'b', 'c', 'draft', 'other');
		const reloaded = create(storage);

		window.setActive(false);
		window.start('outside');

		const emptyStorage = disposables.add(new TestStorageService());
		const empty = create(emptyStorage, emptyWindow);
		empty.start('e');

		assert.deepStrictEqual({
			own,
			reloaded: reloaded.own('a', 'b', 'c', 'draft', 'outside'),
			outsideMode: window.chats.state.get(),
			emptyWindow: empty.chats.state.get(),
			emptyWindowRecorded: SessionsWindowChats.readStarted(emptyStorage),
		}, {
			own: ['a', 'b'],
			reloaded: ['a', 'b'],
			outsideMode: undefined,
			emptyWindow: undefined,
			emptyWindowRecorded: [],
		});
	});

	test('keeps the chats a window started however many sessions it starts after them, until they are deleted', () => {
		const window = create(disposables.add(new TestStorageService()));

		window.start('first');
		for (let i = 0; i < 501; i++) {
			window.start(`later${i}`);
		}
		const kept = window.own('first');
		window.remove('first');

		assert.deepStrictEqual({ kept, deleted: window.own('first') }, { kept: ['first'], deleted: [] });
	});
});
