/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../base/common/event.js';
import { combinedDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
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
		instantiationService.stub(INotebookKernelService, { onDidNotebookVariablesUpdate: Event.None });
		instantiationService.stub(INotebookExecutionStateService, { onDidChangeExecution: Event.None });
		const viewContainer = upcastPartial<ViewContainer>({});
		instantiationService.stub(IViewDescriptorService, {
			onDidChangeLocation: Event.None,
			getDefaultContainerById: () => viewContainer,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => viewContainer,
			getViewContainerModel: () => upcastPartial<IViewContainerModel>({ onDidChangeContainerInfo: Event.None }),
			getViewLocationById: () => ViewContainerLocation.Sidebar
		});

		const view = store.add(instantiationService.createInstance(NotebookVariablesView, { id: NotebookVariablesView.ID, title: 'Notebook Variables' }));
		view.render();
		assert.strictEqual(listService.listCount, 1);

		view.dispose();
		assert.strictEqual(listService.listCount, 0);
	});
});
