/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, Dimension } from '../../../../../base/browser/dom.js';
import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ViewPane } from '../../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { ViewContainerModel } from '../../../../services/views/common/viewContainerModel.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { SCMViewPaneContainer } from '../../browser/scmViewPaneContainer.js';
import { HISTORY_VIEW_PANE_ID, REPOSITORIES_VIEW_PANE_ID, VIEW_PANE_ID, VIEWLET_ID } from '../../common/scm.js';

suite('SCMViewPaneContainer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createContainer() {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		const viewContainer: ViewContainer = {
			id: VIEWLET_ID,
			title: { value: 'Source Control', original: 'Source Control' },
			ctorDescriptor: new SyncDescriptor(SCMViewPaneContainer)
		};
		const model = store.add(instantiationService.createInstance(ViewContainerModel, viewContainer));
		class TestViewPane extends ViewPane { }
		model.add([REPOSITORIES_VIEW_PANE_ID, VIEW_PANE_ID, HISTORY_VIEW_PANE_ID].map((id, order) => ({
			viewDescriptor: { id, order, name: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true },
			visible: id !== REPOSITORIES_VIEW_PANE_ID
		})));
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override getViewContainerById() { return viewContainer; }
			override getViewContainerByViewId() { return viewContainer; }
			override getDefaultContainerById() { return viewContainer; }
			override getViewDescriptorById(id: string) { return model.allViewDescriptors.find(view => view.id === id) ?? null; }
			override getViewContainerModel() { return model; }
			override getViewContainerLocation() { return ViewContainerLocation.Sidebar; }
			override getViewLocationById() { return ViewContainerLocation.Sidebar; }
			override canMoveViews() { return false; }
			override readonly onDidChangeContainerLocation = Event.None;
			override readonly onDidChangeLocation = Event.None;
		}());
		const container = store.add(instantiationService.createInstance(SCMViewPaneContainer));
		container.create($('div'));
		container.layout(new Dimension(300, 800));
		const graph = container.getView(HISTORY_VIEW_PANE_ID)!;
		const measureRepositories = () => {
			const repositories = container.getView(REPOSITORIES_VIEW_PANE_ID)!;
			repositories.minimumBodySize = 22;
			repositories.maximumBodySize = 22;
		};
		const showRepositories = () => {
			model.setVisible(REPOSITORIES_VIEW_PANE_ID, true);
			measureRepositories();
		};
		const hideRepositories = () => model.setVisible(REPOSITORIES_VIEW_PANE_ID, false);
		return { container, graph, showRepositories, measureRepositories, hideRepositories };
	}

	test('toggling Repositories preserves the Graph split and subsequent resizes', () => {
		const { container, graph, showRepositories, measureRepositories, hideRepositories } = createContainer();
		container.resizePane(graph, 575);
		showRepositories();
		const shown = container.getPaneSize(graph);
		hideRepositories();
		const hidden = container.getPaneSize(graph);
		showRepositories();
		container.resizePane(graph, 455);
		measureRepositories();
		hideRepositories();
		assert.deepStrictEqual([shown, hidden, container.getPaneSize(graph)], [575, 575, 455]);
	});

	test('remeasuring and hiding Repositories keep the Graph size after a window resize', () => {
		const { container, graph, showRepositories, measureRepositories, hideRepositories } = createContainer();
		showRepositories();
		container.layout(new Dimension(300, 1000));
		const resized = container.getPaneSize(graph);
		measureRepositories();
		const remeasured = container.getPaneSize(graph);
		hideRepositories();
		assert.deepStrictEqual([remeasured, container.getPaneSize(graph)], [resized, resized]);
	});

	test('a temporarily constrained Graph gets its space back without expanding a collapsed Graph', () => {
		const { container, graph, showRepositories, hideRepositories } = createContainer();
		const changes = container.getView(VIEW_PANE_ID)!;
		const maximum = 800 - changes.minimumSize;
		container.resizePane(graph, maximum);
		showRepositories();
		const constrained = container.getPaneSize(graph);
		const repositoriesSize = container.getPaneSize(container.getView(REPOSITORIES_VIEW_PANE_ID)!);
		container.layout(new Dimension(300, 800));
		hideRepositories();
		const restored = container.getPaneSize(graph);
		graph.setExpanded(false);
		showRepositories();
		hideRepositories();
		assert.deepStrictEqual([constrained, restored, graph.isExpanded()], [maximum - repositoriesSize, maximum, false]);
	});
});
