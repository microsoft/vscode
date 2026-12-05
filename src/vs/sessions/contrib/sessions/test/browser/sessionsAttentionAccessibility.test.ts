/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chatSessionAttentionRegistry } from '../../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { SessionChatItem, SessionsGrouping } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { ISessionRowConfig, SessionsAccessibilityProvider } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListRenderers.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { createTestSession } from './sessionsListTestUtils.js';

suite('Sessions attention accessibility', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('announces peer attention on chat and collapsed parent, and follows a replaced main chat', () => {
		const makeChat = (id: string) => upcastPartial<IChat>({
			resource: URI.parse(`test-chat:/${id}`), title: constObservable(id),
			updatedAt: constObservable(new Date(10)), status: constObservable(SessionStatus.Completed),
			description: constObservable(undefined), workspace: constObservable(undefined),
			changes: constObservable([]), changesets: constObservable([]),
			isArchived: constObservable(false), isRead: constObservable(true),
		});
		const main = makeChat('main');
		const peer = makeChat('peer');
		const mainChat = observableValue<IChat>('mainChat', main);
		const session: ISession = { ...createTestSession('Session').session, mainChat, chats: constObservable([main, peer]) };
		const collapsed = observableValue<ReadonlySet<string>>('collapsed', new Set([session.sessionId]));
		const config: ISessionRowConfig = {
			grouping: () => SessionsGrouping.Date, isPinned: () => false, compact: () => false,
			useCompactQuickChatRows: false, deriveStatusFromMainChat: false, approvalModel: undefined,
			approvalRowMaxLines: 1, aggregateChatApprovals: false, collapsedSessionIds: collapsed,
		};
		const provider = new SessionsAccessibilityProvider(config);
		const parent = provider.getAriaLabel(session);
		const child = provider.getAriaLabel(new SessionChatItem(session, peer));
		assert.ok(parent && typeof parent !== 'string');
		assert.ok(child && typeof child !== 'string');
		let parentLabel = '';
		let childLabel = '';
		store.add(autorun(reader => { parentLabel = parent.read(reader); childLabel = child.read(reader); }));
		store.add(toDisposable(() => chatSessionAttentionRegistry.set('test', peer.resource, undefined)));
		chatSessionAttentionRegistry.set('test', peer.resource, { icon: Codicon.sparkle, tooltip: 'Review peer' });
		assert.ok(parentLabel.includes('suggested action: Review peer'));
		assert.ok(childLabel.includes('suggested action: Review peer'));
		collapsed.set(new Set(), undefined);
		assert.ok(!parentLabel.includes('suggested action'));
		mainChat.set(peer, undefined);
		assert.ok(parentLabel.includes('suggested action: Review peer'));
		chatSessionAttentionRegistry.set('test', peer.resource, undefined);
		assert.ok(!parentLabel.includes('suggested action'));
		assert.ok(!childLabel.includes('suggested action'));
	});
});
