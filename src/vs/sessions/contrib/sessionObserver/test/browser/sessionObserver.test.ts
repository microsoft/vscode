/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChatSessionAttentionService } from '../../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { IChat, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionAttentionOpenerContribution } from '../../browser/sessionObserver.contribution.js';

suite('Agents session attention opener', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('opens attention notifications in the sessions grid and selects a peer chat', async () => {
		const parent = URI.parse('agent-host-copilot:/parent');
		const peer = URI.parse('agent-host-copilot:/parent#peer');
		const session = upcastPartial<ISession>({ resource: parent });
		const chat = upcastPartial<IChat>({ resource: peer });
		const calls: string[] = [];
		let open: ((resource: URI) => Promise<void>) | undefined;
		store.add(new SessionAttentionOpenerContribution(
			upcastPartial<ISessionsManagementService>({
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
