/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { adoptSectionState, SessionsListStateStorage } from '../../../browser/views/sessionsListStateStorage.js';

const SECTION_COLLAPSE_STATE_KEY = 'sessionsListControl.sectionCollapseState';
const SESSION_COLLAPSE_STATE_KEY = 'sessionsListControl.sessionCollapseState';
const SESSION_GROUP_EXPANSION_STATE_KEY = 'sessionsListControl.sessionGroupExpansionState';

suite('SessionsListStateStorage', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('loads, saves, merges, migrates, and deletes section collapse state while removing empty storage', () => {
		const storageService = store.add(new InMemoryStorageService());
		storageService.store(SECTION_COLLAPSE_STATE_KEY, JSON.stringify({ legacy: true, aliasA: true, untouched: false, bad: 'value' }), StorageScope.PROFILE, StorageTarget.USER);
		const stateStorage = new SessionsListStateStorage(storageService, sectionId => sectionId === 'current' ? ['aliasA'] : []);

		const initial = Object.fromEntries(stateStorage.loadSectionCollapseState());
		const savedLegacy = stateStorage.getSavedCollapseState('legacy');
		const savedBad = stateStorage.getSavedCollapseState('bad');

		stateStorage.migrateSectionCollapseStateKeys([{ from: 'legacy', to: 'modern', collapsed: true }]);
		const afterMigration = Object.fromEntries(stateStorage.loadSectionCollapseState());

		stateStorage.saveSectionCollapseState('current', false);
		const afterAliasCleanup = Object.fromEntries(stateStorage.loadSectionCollapseState());

		stateStorage.saveBulkCollapseState(['modern', 'newSection'], true);
		const afterBulkSave = Object.fromEntries(stateStorage.loadSectionCollapseState());

		stateStorage.deleteSectionCollapseStates(id => id !== 'untouched');
		const afterPartialDelete = Object.fromEntries(stateStorage.loadSectionCollapseState());

		stateStorage.deleteSectionCollapseStates(() => true);
		const afterClear = storageService.get(SECTION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);

		assert.deepStrictEqual({ initial, savedLegacy, savedBad, afterMigration, afterAliasCleanup, afterBulkSave, afterPartialDelete, afterClear }, {
			initial: { legacy: true, aliasA: true, untouched: false },
			savedLegacy: true,
			savedBad: undefined,
			afterMigration: { aliasA: true, untouched: false, modern: true },
			afterAliasCleanup: { untouched: false, modern: true, current: false },
			afterBulkSave: { untouched: false, modern: true, current: false, newSection: true },
			afterPartialDelete: { untouched: false },
			afterClear: undefined,
		});
	});

	test('persists and clears collapsed session resources and group expansion state while ignoring corrupt data', () => {
		const storageService = store.add(new InMemoryStorageService());
		storageService.store(SECTION_COLLAPSE_STATE_KEY, '{bad json', StorageScope.PROFILE, StorageTarget.USER);
		storageService.store(SESSION_COLLAPSE_STATE_KEY, JSON.stringify(['session://a', 42]), StorageScope.PROFILE, StorageTarget.USER);
		storageService.store(SESSION_GROUP_EXPANSION_STATE_KEY, JSON.stringify({ 'group:a': true, bad: 'value' }), StorageScope.PROFILE, StorageTarget.USER);

		const stateStorage = new SessionsListStateStorage(storageService, () => []);
		const corruptSectionState = Object.fromEntries(stateStorage.loadSectionCollapseState());
		const initialSessions = [...stateStorage.collapsedSessionResources];
		const initialExpansion = Object.fromEntries(stateStorage.loadSessionGroupExpansion());

		const sessionA = { resource: URI.parse('session://a') };
		const sessionB = { resource: URI.parse('session://b') };
		stateStorage.saveSessionCollapseState(sessionB, true);
		const afterCollapseB = JSON.parse(storageService.get(SESSION_COLLAPSE_STATE_KEY, StorageScope.PROFILE)!);

		stateStorage.saveSessionCollapseState(sessionA, false);
		stateStorage.saveSessionCollapseState(sessionB, false);
		const afterExpandAll = storageService.get(SESSION_COLLAPSE_STATE_KEY, StorageScope.PROFILE);

		stateStorage.saveSessionGroupExpanded('group:b', false);
		const afterSaveExpansion = JSON.parse(storageService.get(SESSION_GROUP_EXPANSION_STATE_KEY, StorageScope.PROFILE)!);

		stateStorage.storeSessionGroupExpansion(new Map());
		const afterClearExpansion = storageService.get(SESSION_GROUP_EXPANSION_STATE_KEY, StorageScope.PROFILE);

		assert.deepStrictEqual({ corruptSectionState, initialSessions, initialExpansion, afterCollapseB, afterExpandAll, afterSaveExpansion, afterClearExpansion }, {
			corruptSectionState: {},
			initialSessions: ['session://a'],
			initialExpansion: { 'group:a': true },
			afterCollapseB: ['session://a', 'session://b'],
			afterExpandAll: undefined,
			afterSaveExpansion: { 'group:a': true, 'group:b': false },
			afterClearExpansion: undefined,
		});
	});

	test('adoptSectionState moves or copies section collapse and expansion state without overwriting existing target state', () => {
		const storageService = store.add(new InMemoryStorageService());
		storageService.store(SECTION_COLLAPSE_STATE_KEY, JSON.stringify({ old: true, keepOld: false, existing: true }), StorageScope.PROFILE, StorageTarget.USER);
		storageService.store(SESSION_GROUP_EXPANSION_STATE_KEY, JSON.stringify({ old: true, keepOld: true }), StorageScope.PROFILE, StorageTarget.USER);

		adoptSectionState(storageService, 'old', 'renamed', false);
		adoptSectionState(storageService, 'keepOld', 'existing', true);
		adoptSectionState(storageService, 'keepOld', 'copied', true);

		assert.deepStrictEqual({
			collapse: JSON.parse(storageService.get(SECTION_COLLAPSE_STATE_KEY, StorageScope.PROFILE)!),
			expansion: JSON.parse(storageService.get(SESSION_GROUP_EXPANSION_STATE_KEY, StorageScope.PROFILE)!),
		}, {
			collapse: { keepOld: false, existing: true, renamed: true, copied: false },
			expansion: { keepOld: true, renamed: true, existing: true, copied: true },
		});
	});
});
