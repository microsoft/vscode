/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { AgentSessionsFilterService } from '../../../browser/agentSessions/agentSessionsFilterService.js';
import { ChatSessionStatus } from '../../../common/chatSessionsService.js';

suite('AgentSessionsFilterService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('badge filters are local and restore the saved exclusions when cleared', () => {
		const storage = store.add(new InMemoryStorageService());
		const first = store.add(new AgentSessionsFilterService(storage));
		const second = store.add(new AgentSessionsFilterService(storage));
		first.updateExcludes({ providers: ['test'], states: [ChatSessionStatus.Failed], archived: false, automation: false, worktree: 'folder' });
		const saved = first.getExcludes();
		const storageKey = 'agentSessions.filterExcludes.agentsessionsviewerfiltersubmenu';
		const persisted = storage.get(storageKey, StorageScope.PROFILE);
		let secondChanges = 0;
		store.add(second.onDidChange(() => secondChanges++));

		first.setBadgeFilter('unread');
		const unread = first.getExcludes();
		const peerWhileUnread = second.getExcludes();
		first.setBadgeFilter('inProgress');
		const running = first.getExcludes();
		first.setBadgeFilter(undefined);

		assert.deepStrictEqual({ unread, running, peerWhileUnread, restored: first.getExcludes(), secondChanges, persisted: storage.get(storageKey, StorageScope.PROFILE) }, {
			unread: { ...saved, states: [], archived: true, read: true },
			running: { ...saved, states: [ChatSessionStatus.Completed, ChatSessionStatus.Failed, ChatSessionStatus.NeedsInput], archived: true, read: false },
			peerWhileUnread: saved,
			restored: saved,
			secondChanges: 0,
			persisted,
		});
	});

	test('restores saved preferences from a previously persisted badge filter', () => {
		const storage = store.add(new InMemoryStorageService());
		const storageKey = 'agentSessions.filterExcludes.agentsessionsviewerfiltersubmenu';
		const previousKey = 'agentSessions.filterExcludes.previousUserFilter';
		const previous = { providers: ['test'], states: [ChatSessionStatus.Failed], archived: false, read: false, automation: false, repositoryGroupCapped: true };
		storage.store(storageKey, JSON.stringify({ ...previous, states: [], archived: true, read: true }), StorageScope.PROFILE, StorageTarget.USER);
		storage.store(previousKey, JSON.stringify(previous), StorageScope.PROFILE, StorageTarget.USER);

		const service = store.add(new AgentSessionsFilterService(storage));

		assert.deepStrictEqual({
			filter: service.getExcludes(),
			badge: service.badgeFilter,
			saved: storage.getObject(storageKey, StorageScope.PROFILE),
			legacy: storage.get(previousKey, StorageScope.PROFILE),
		}, {
			filter: previous,
			badge: undefined,
			saved: previous,
			legacy: undefined,
		});
	});

	test('editing provider preferences during a badge filter only persists that preference', () => {
		const storage = store.add(new InMemoryStorageService());
		const first = store.add(new AgentSessionsFilterService(storage));
		const second = store.add(new AgentSessionsFilterService(storage));
		first.setBadgeFilter('unread');

		first.updateExcludes({ providers: ['test'] });
		const filtered = first.getExcludes();
		const peer = second.getExcludes();
		first.reset();

		assert.deepStrictEqual({ filteredRead: filtered.read, peerRead: peer.read, peerProviders: peer.providers, resetBadge: first.badgeFilter, resetProviders: first.getExcludes().providers }, {
			filteredRead: true,
			peerRead: false,
			peerProviders: ['test'],
			resetBadge: undefined,
			resetProviders: [],
		});
	});
});
