/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { AgentSessionsFilterService, DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES } from '../../../browser/agentSessions/agentSessionsFilterService.js';
import { ChatSessionStatus } from '../../../common/chatSessionsService.js';

suite('AgentSessionsFilterService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const storageKey = 'agentSessions.filterExcludes.agentsessionsviewerfiltersubmenu';
	const previousKey = 'agentSessions.filterExcludes.previousUserFilter';
	const legacyBadgeCases = [
		{ badge: 'unread', excludes: { states: [], read: true, archived: true } },
		{ badge: 'inProgress', excludes: { states: [ChatSessionStatus.Completed, ChatSessionStatus.Failed, ChatSessionStatus.NeedsInput], read: false, archived: true } },
		{ badge: 'needsInput', excludes: { states: [ChatSessionStatus.Completed, ChatSessionStatus.Failed, ChatSessionStatus.InProgress], read: false, archived: true } },
	] as const;

	test('badge filters are local and restore the saved exclusions when cleared', () => {
		const storage = store.add(new InMemoryStorageService());
		const first = store.add(new AgentSessionsFilterService(storage));
		const second = store.add(new AgentSessionsFilterService(storage));
		first.updateExcludes({ providers: ['test'], states: [ChatSessionStatus.Failed], archived: false, automation: false, worktree: 'folder' });
		const saved = first.getExcludes();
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

	for (const { badge, excludes } of legacyBadgeCases) {
		test(`restores saved preferences from a previously persisted ${badge} badge filter`, () => {
			const storage = store.add(new InMemoryStorageService());
			const previous = { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, providers: ['test'], states: [ChatSessionStatus.Failed], archived: false, automation: false };
			storage.store(storageKey, JSON.stringify({ ...previous, ...excludes }), StorageScope.PROFILE, StorageTarget.USER);
			storage.store(previousKey, JSON.stringify(previous), StorageScope.PROFILE, StorageTarget.USER);

			const service = store.add(new AgentSessionsFilterService(storage));
			const peer = store.add(new AgentSessionsFilterService(storage));

			assert.deepStrictEqual({
				filter: service.getExcludes(),
				badge: service.badgeFilter,
				peer: peer.getExcludes(),
				saved: storage.getObject(storageKey, StorageScope.PROFILE),
				legacy: storage.get(previousKey, StorageScope.PROFILE),
			}, {
				filter: previous,
				badge: undefined,
				peer: previous,
				saved: { ...previous, userFilter: true },
				legacy: undefined,
			});
		});

		test(`migrates a legacy ${badge} badge without a saved backup to a local selection`, () => {
			const storage = store.add(new InMemoryStorageService());
			const legacy = { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, ...excludes };
			storage.store(storageKey, JSON.stringify(legacy), StorageScope.PROFILE, StorageTarget.USER);

			const first = store.add(new AgentSessionsFilterService(storage));
			const peer = store.add(new AgentSessionsFilterService(storage));
			const selected = { filter: first.getExcludes(), badge: first.badgeFilter };
			const storedBeforeClick = storage.getObject(storageKey, StorageScope.PROFILE);
			// Automatic clearing cannot distinguish a legacy badge from a deliberately saved filter.
			peer.clearBadgeFilter();
			const storedAfterAutoClear = storage.getObject(storageKey, StorageScope.PROFILE);
			// A window that still has the inherited badge retains its local selection.
			const other = store.add(new AgentSessionsFilterService(storage));
			first.setBadgeFilter(undefined);
			const reopened = store.add(new AgentSessionsFilterService(storage));

			assert.deepStrictEqual({
				selected,
				storedBeforeClick,
				storedAfterAutoClear,
				cleared: first.getExcludes(),
				peer: other.getExcludes(),
				reopened: reopened.getExcludes(),
				stored: storage.get(storageKey, StorageScope.PROFILE),
			}, {
				selected: { filter: legacy, badge },
				storedBeforeClick: legacy,
				storedAfterAutoClear: legacy,
				cleared: DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES,
				peer: legacy,
				reopened: DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES,
				stored: undefined,
			});
		});

		test(`preserves an explicit user filter matching the ${badge} badge when another window opens`, () => {
			const storage = store.add(new InMemoryStorageService());
			const first = store.add(new AgentSessionsFilterService(storage));
			first.updateExcludes(excludes);

			const peer = store.add(new AgentSessionsFilterService(storage));
			peer.setBadgeFilter(badge);
			peer.setBadgeFilter(undefined);

			assert.deepStrictEqual({ first: first.getExcludes(), peer: peer.getExcludes(), badge: peer.badgeFilter }, {
				first: { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, ...excludes },
				peer: { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, ...excludes },
				badge: undefined,
			});
		});
	}

	test('restores the saved filter when a worktree was selected during a legacy badge filter', () => {
		const storage = store.add(new InMemoryStorageService());
		const previous = { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, providers: ['test'], worktree: 'original' };
		const badge = { ...previous, states: [ChatSessionStatus.Completed, ChatSessionStatus.Failed, ChatSessionStatus.NeedsInput], worktree: 'selected-with-badge' };
		storage.store(storageKey, JSON.stringify(badge), StorageScope.PROFILE, StorageTarget.USER);
		storage.store(previousKey, JSON.stringify(previous), StorageScope.PROFILE, StorageTarget.USER);

		const service = store.add(new AgentSessionsFilterService(storage));

		assert.deepStrictEqual({ filter: service.getExcludes(), saved: storage.getObject(storageKey, StorageScope.PROFILE), backup: storage.get(previousKey, StorageScope.PROFILE) }, {
			filter: previous,
			saved: { ...previous, userFilter: true },
			backup: undefined,
		});
	});

	test('preserves legacy user filters with non-default preferences and no backup', () => {
		const storage = store.add(new InMemoryStorageService());
		const previous = { ...DEFAULT_AGENT_SESSIONS_FILTER_EXCLUDES, providers: ['test'], worktree: 'folder', read: true };
		storage.store(storageKey, JSON.stringify(previous), StorageScope.PROFILE, StorageTarget.USER);

		const service = store.add(new AgentSessionsFilterService(storage));
		service.setBadgeFilter('inProgress');
		service.setBadgeFilter(undefined);

		assert.deepStrictEqual({ restored: service.getExcludes(), badge: service.badgeFilter, saved: storage.getObject(storageKey, StorageScope.PROFILE) }, {
			restored: previous,
			badge: undefined,
			saved: previous,
		});
	});

	test('manual status edits preserve the effective exclusions when replacing a badge', () => {
		const edits = [
			{ read: true },
			{ archived: false },
			{ states: [ChatSessionStatus.Failed] },
		];
		for (const edit of edits) {
			const storage = store.add(new InMemoryStorageService());
			const first = store.add(new AgentSessionsFilterService(storage));
			const peer = store.add(new AgentSessionsFilterService(storage));
			first.updateExcludes({ providers: ['test'], worktree: 'folder', automation: false });
			first.setBadgeFilter('inProgress');
			const expected = { ...first.getExcludes(), ...edit };

			first.updateExcludes(edit);

			assert.deepStrictEqual({ badge: first.badgeFilter, first: first.getExcludes(), peer: peer.getExcludes() }, {
				badge: undefined,
				first: expected,
				peer: expected,
			});
		}
	});

	test('editing provider and worktree preferences during a badge filter only persists those preferences', () => {
		const storage = store.add(new InMemoryStorageService());
		const first = store.add(new AgentSessionsFilterService(storage));
		const second = store.add(new AgentSessionsFilterService(storage));
		first.setBadgeFilter('unread');

		first.updateExcludes({ providers: ['test'], worktree: 'folder' });
		const filtered = first.getExcludes();
		const peer = second.getExcludes();
		first.reset();

		assert.deepStrictEqual({ filteredRead: filtered.read, peerRead: peer.read, peerProviders: peer.providers, peerWorktree: peer.worktree, resetBadge: first.badgeFilter, resetProviders: first.getExcludes().providers }, {
			filteredRead: true,
			peerRead: false,
			peerProviders: ['test'],
			peerWorktree: 'folder',
			resetBadge: undefined,
			resetProviders: [],
		});
	});
});
