/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ISessionsListViewState, isSameSessionsListViewState, SessionsListViewsService } from '../../browser/sessionsListViewsService.js';
import { SessionsGrouping, SessionsSorting } from '../../browser/views/sessionsListCommon.js';

suite('SessionsListViewsService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function state(grouping: SessionsGrouping, labels: readonly string[] = []): ISessionsListViewState {
		return { grouping, sorting: SessionsSorting.Created, separateGroupsAndWorkspaces: false, compact: false, showArchived: false, filters: { excluded: [['["harness","claude"]', true]], labels } };
	}

	test('saves views by name, replacing the one of that name, and updates, renames, deletes, restores and keeps them on the device', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const service = disposables.add(new SessionsListViewsService(storage));
		let changes = 0;
		disposables.add(service.onDidChange(() => changes++));

		const work = service.saveView(' Work ', state(SessionsGrouping.Label, ['work']));
		const replaced = service.saveView('work', state(SessionsGrouping.Workspace, ['work']));
		const triage = service.saveView('Triage', state(SessionsGrouping.Date));
		service.updateView(triage.id, state(SessionsGrouping.Inbox));
		const renameToTaken = service.renameView(triage.id, 'WORK');
		service.renameView(triage.id, 'Inbox triage');
		const deleted = service.deleteView(work.id)!;
		const afterDelete = service.getViews().map(view => view.name);
		service.restoreView(deleted);

		const describe = (views: SessionsListViewsService) => views.getViews().map(view => `${view.name}: ${view.state.grouping}`);
		assert.deepStrictEqual({ replacedSameView: replaced.id === work.id, renameToTaken, afterDelete, views: describe(service), reloaded: describe(disposables.add(new SessionsListViewsService(storage))), changes }, {
			replacedSameView: true,
			renameToTaken: false,
			afterDelete: ['Inbox triage'],
			views: ['Inbox triage: inbox', 'Work: workspace'],
			reloaded: ['Inbox triage: inbox', 'Work: workspace'],
			changes: 7,
		});
	});

	test('reads only the views it understands, and compares states whatever the order of their filters', () => {
		const storage = disposables.add(new InMemoryStorageService());
		storage.store('sessionsListControl.views', JSON.stringify({
			views: [
				{ id: 'valid', name: 'Valid', state: state(SessionsGrouping.Date) },
				{ id: 'unknownGrouping', name: 'Unknown grouping', state: { ...state(SessionsGrouping.Date), grouping: 'nope' } },
				{ id: 'noFilters', name: 'No filters', state: { ...state(SessionsGrouping.Date), filters: undefined } },
				'junk',
			],
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const service = disposables.add(new SessionsListViewsService(storage));
		const a: ISessionsListViewState = { ...state(SessionsGrouping.Label, ['b', 'a']), filters: { excluded: [['y', true], ['x', false]], labels: ['b', 'a'] } };
		const b: ISessionsListViewState = { ...a, filters: { excluded: [['x', false], ['y', true]], labels: ['a', 'b'] } };

		assert.deepStrictEqual({
			views: service.getViews().map(view => view.id),
			sameInAnyOrder: isSameSessionsListViewState(a, b),
			otherGrouping: isSameSessionsListViewState(a, { ...b, grouping: SessionsGrouping.Date }),
		}, { views: ['valid'], sameInAnyOrder: true, otherGrouping: false });
	});
});
