/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Event } from '../../../../../../base/common/event.js';
import { combinedDisposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IListService, ListService } from '../../../../../../platform/list/browser/listService.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../../common/views.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { NotebookVariablesView } from '../../../browser/contrib/notebookVariables/notebookVariablesView.js';
import { INotebookExecutionStateService } from '../../../common/notebookExecutionStateService.js';
import { INotebookKernelService } from '../../../common/notebookKernelService.js';

suite('NotebookVariablesView', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestListService extends ListService {
		listCount = 0;

		override register(...args: Parameters<ListService['register']>) {
			this.listCount++;
			return combinedDisposable(super.register(...args), toDisposable(() => this.listCount--));
		}
	}

	test('disposes the tree with the view', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const listService = store.add(new TestListService());
		instantiationService.stub(IListService, listService);
		instantiationService.stub(INotebookKernelService, new class extends mock<INotebookKernelService>() {
			override onDidNotebookVariablesUpdate = Event.None;
		});
		instantiationService.stub(INotebookExecutionStateService, new class extends mock<INotebookExecutionStateService>() {
			override onDidChangeExecution = Event.None;
		});
		const viewContainer = upcastPartial<ViewContainer>({ id: 'debug' });
		instantiationService.stub(IViewDescriptorService, upcastPartial<IViewDescriptorService>({
			onDidChangeLocation: Event.None,
			getDefaultContainerById: () => viewContainer,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => viewContainer,
			getViewContainerModel: () => upcastPartial<IViewContainerModel>({ title: 'Run and Debug', onDidChangeContainerInfo: Event.None }),
			getViewLocationById: () => ViewContainerLocation.Sidebar
		}));
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));

		const viewStore = store.add(new DisposableStore());
		const view = viewStore.add(instantiationService.createInstance(NotebookVariablesView, { id: NotebookVariablesView.ID, title: 'Notebook Variables' }));
		container.appendChild(view.element);
		view.render();
		assert.strictEqual(listService.listCount, 1);

		viewStore.dispose();
		assert.strictEqual(listService.listCount, 0);
	});
});
