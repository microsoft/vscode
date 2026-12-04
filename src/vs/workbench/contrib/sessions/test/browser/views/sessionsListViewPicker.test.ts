/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IAction, Separator, toAction } from '../../../../../../base/common/actions.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ISessionsListUndoService } from '../../../browser/sessionsListUndoService.js';
import { ISessionsListView, ISessionsListViewState, isSameSessionsListViewState, ISessionsListViewsService, SessionsListViewsService } from '../../../browser/sessionsListViewsService.js';
import { SessionsGrouping, SessionsSorting } from '../../../browser/views/sessionsListCommon.js';
import { ISessionsListViewHost, SessionsListViewPickerActionViewItem } from '../../../browser/views/sessionsListViewPicker.js';

suite('SessionsListViewPickerActionViewItem', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const defaultState: ISessionsListViewState = { grouping: SessionsGrouping.Workspace, sorting: SessionsSorting.Created, separateGroupsAndWorkspaces: false, compact: false, showArchived: false, filters: { excluded: [], labels: [] } };
	const byLabel: ISessionsListViewState = { ...defaultState, grouping: SessionsGrouping.Label, filters: { excluded: [], labels: ['work'] } };

	/** The Sessions view, as the picker sees it: the state it shows, which the test changes as the user would. */
	class TestHost implements ISessionsListViewHost {
		private readonly onDidChange = store.add(new Emitter<void>());
		readonly onDidChangeListView = this.onDidChange.event;
		selectedListViewId: string | undefined;
		readonly shown: string[] = [];
		private state = defaultState;

		getListViewState() { return this.state; }
		showsListViewState(state: ISessionsListViewState | undefined) { return isSameSessionsListViewState(this.state, state ?? defaultState); }
		showListView(view: ISessionsListView | undefined) {
			this.shown.push(view?.name ?? 'All Sessions');
			this.state = view?.state ?? defaultState;
			this.selectListView(view?.id);
		}
		selectListView(viewId: string | undefined) {
			this.selectedListViewId = viewId;
			this.onDidChange.fire();
		}
		change(state: ISessionsListViewState) {
			this.state = state;
			this.onDidChange.fire();
		}
	}

	test('names the view it shows, marked while changed, and saves the list as a view, updates it, switches views, and deletes one with Undo', async () => {
		const host = new TestHost();
		const viewsService = store.add(new SessionsListViewsService(store.add(new InMemoryStorageService())));
		let menu: IContextMenuDelegate | undefined;
		// The answers of the quick input, in order: a function picks from the items it shows
		const answers: ((items: readonly IQuickPickItem[]) => unknown)[] = [];
		const undos: (() => Promise<void>)[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ISessionsListViewsService, viewsService);
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate) { menu = delegate; }
		});
		instantiationService.stub(IQuickInputService, new class extends mock<IQuickInputService>() {
			override async input() { return answers.shift()?.([]) as string | undefined; }
			override async pick(items: unknown) { return answers.shift()?.(await items as IQuickPickItem[]) as never; }
		});
		instantiationService.stub(ISessionsListUndoService, new class extends mock<ISessionsListUndoService>() {
			override offerUndo(notice: Parameters<ISessionsListUndoService['offerUndo']>[0]) {
				undos.push(notice.undo);
				return true;
			}
		});
		const item = store.add(instantiationService.createInstance(SessionsListViewPickerActionViewItem, toAction({ id: 'switchView', label: 'Switch View...', run: () => { } }), undefined, host));
		const container = mainWindow.document.createElement('div');
		item.render(container);

		const steps: { readonly shows: string; readonly menu: string[] }[] = [];
		const open = () => {
			container.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			menu!.onHide?.(false);
			return menu!.getActions();
		};
		const record = () => steps.push({
			shows: `${container.querySelector('.sessions-view-picker-name')?.textContent}${container.querySelector('.sessions-view-picker-modified') ? ' (modified)' : ''}`,
			menu: open().map(action => action instanceof Separator ? '---' : `${action.label}${action.checked ? ' (checked)' : ''}`),
		});
		const run = async (label: string) => (open().find(action => action.label === label) as IAction).run();

		record();
		host.change(byLabel);
		record();
		answers.push(() => 'Work');
		await run('Save View As...');
		record();
		host.change({ ...byLabel, compact: true });
		record();
		await run('Update "Work"');
		record();
		await run('All Sessions');
		record();
		await run('Work');
		answers.push(items => items.find(candidate => candidate.label === 'Work'), items => items.find(candidate => candidate.label === 'Delete'));
		await run('Manage Views...');
		record();
		await undos[0]();
		record();

		assert.deepStrictEqual({ steps, shown: host.shown, saved: viewsService.getViews().map(view => view.state.compact) }, {
			steps: [
				{ shows: 'All Sessions', menu: ['All Sessions (checked)', '---', 'Save View As...'] },
				{ shows: 'All Sessions (modified)', menu: ['All Sessions (checked)', '---', 'Save View As...'] },
				{ shows: 'Work', menu: ['All Sessions', '---', 'Work (checked)', '---', 'Save View As...', 'Manage Views...'] },
				{ shows: 'Work (modified)', menu: ['All Sessions', '---', 'Work (checked)', '---', 'Update "Work"', 'Save View As...', 'Manage Views...'] },
				{ shows: 'Work', menu: ['All Sessions', '---', 'Work (checked)', '---', 'Save View As...', 'Manage Views...'] },
				{ shows: 'All Sessions', menu: ['All Sessions (checked)', '---', 'Work', '---', 'Save View As...', 'Manage Views...'] },
				// The view the list shows is deleted: it shows All Sessions, as the views it has
				{ shows: 'All Sessions (modified)', menu: ['All Sessions (checked)', '---', 'Save View As...'] },
				{ shows: 'Work', menu: ['All Sessions', '---', 'Work (checked)', '---', 'Save View As...', 'Manage Views...'] },
			],
			shown: ['All Sessions', 'Work'],
			saved: [true],
		});
	});
});
