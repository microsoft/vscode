/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../../nls.js';
import assert from 'assert';
import { IViewsRegistry, IViewDescriptor, IViewContainersRegistry, Extensions as ViewContainerExtensions, ViewContainerLocation, ViewContainer, ViewContainerLocationToString, IViewLocationCustomizations, ViewVisibilityState } from '../../../../common/views.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ViewDescriptorService } from '../../browser/viewDescriptorService.js';
import { getViewsStateStorageId } from '../../common/viewContainerModel.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { assertReturnsDefined } from '../../../../../base/common/types.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { compare } from '../../../../../base/common/strings.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ViewsSubMenu } from '../../../../browser/parts/views/viewPaneContainer.js';

const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const viewContainerIdPrefix = 'testViewContainer';
// eslint-disable-next-line local/code-no-any-casts
const sidebarContainer = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
// eslint-disable-next-line local/code-no-any-casts
const panelContainer = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Panel);

suite('ViewDescriptorService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	setup(() => {
		disposables.add(instantiationService = workbenchInstantiationService(undefined, disposables));
		instantiationService.stub(IContextKeyService, disposables.add(instantiationService.createInstance(ContextKeyService)));
	});

	teardown(() => {
		for (const viewContainer of ViewContainersRegistry.all) {
			if (viewContainer.id.startsWith(viewContainerIdPrefix)) {
				ViewsRegistry.deregisterViews(ViewsRegistry.getViews(viewContainer), viewContainer);
			}
		}
	});

	function aViewDescriptorService(): ViewDescriptorService {
		return disposables.add(instantiationService.createInstance(ViewDescriptorService));
	}

	test('Empty Containers', function () {
		const testObject = aViewDescriptorService();
		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		const panelViews = testObject.getViewContainerModel(panelContainer);
		assert.strictEqual(sidebarViews.allViewDescriptors.length, 0, 'The sidebar container should have no views yet.');
		assert.strictEqual(panelViews.allViewDescriptors.length, 0, 'The panel container should have no views yet.');
	});

	test('Register/Deregister', () => {
		const testObject = aViewDescriptorService();
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 2), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(2), panelContainer);

		let sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		let panelViews = testObject.getViewContainerModel(panelContainer);

		assert.strictEqual(sidebarViews.activeViewDescriptors.length, 2, 'Sidebar should have 2 views');
		assert.strictEqual(panelViews.activeViewDescriptors.length, 1, 'Panel should have 1 view');

		ViewsRegistry.deregisterViews(viewDescriptors.slice(0, 2), sidebarContainer);
		ViewsRegistry.deregisterViews(viewDescriptors.slice(2), panelContainer);

		sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		panelViews = testObject.getViewContainerModel(panelContainer);

		assert.strictEqual(sidebarViews.activeViewDescriptors.length, 0, 'Sidebar should have no views');
		assert.strictEqual(panelViews.activeViewDescriptors.length, 0, 'Panel should have no views');
	});

	test('move views to existing containers', async function () {
		const testObject = aViewDescriptorService();
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 2), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(2), panelContainer);

		testObject.moveViewsToContainer(viewDescriptors.slice(2), sidebarContainer);
		testObject.moveViewsToContainer(viewDescriptors.slice(0, 2), panelContainer);

		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		const panelViews = testObject.getViewContainerModel(panelContainer);

		assert.strictEqual(sidebarViews.activeViewDescriptors.length, 1, 'Sidebar should have 2 views');
		assert.strictEqual(panelViews.activeViewDescriptors.length, 2, 'Panel should have 1 view');

		assert.notStrictEqual(sidebarViews.activeViewDescriptors.indexOf(viewDescriptors[2]), -1, `Sidebar should have ${viewDescriptors[2].name.value}`);
		assert.notStrictEqual(panelViews.activeViewDescriptors.indexOf(viewDescriptors[0]), -1, `Panel should have ${viewDescriptors[0].name.value}`);
		assert.notStrictEqual(panelViews.activeViewDescriptors.indexOf(viewDescriptors[1]), -1, `Panel should have ${viewDescriptors[1].name.value}`);
	});

	test('move views preserving visibility keeps hidden views hidden', async function () {
		const testObject = aViewDescriptorService();
		const contextKeyService = instantiationService.get(IContextKeyService);
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2', 'view3', 'view4', 'view5'].map(id => ({
			id,
			ctorDescriptor: null!,
			name: { value: id, original: id },
			canMoveView: true,
			canToggleVisibility: true,
			when: id === 'view4' || id === 'view5' ? ContextKeyExpr.has('inactiveViewsActive') : undefined
		}));

		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);
		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		sidebarViews.setVisible('view2', false);
		sidebarViews.setVisible('view3', false);
		const activeKey = contextKeyService.createKey<boolean>('inactiveViewsActive', true);
		await new Promise(resolve => setTimeout(resolve, 0));
		sidebarViews.setVisible('view5', false);
		activeKey.set(false);
		await new Promise(resolve => setTimeout(resolve, 0));

		testObject.moveViewsToContainer(viewDescriptors, panelContainer, ViewVisibilityState.Preserve);

		const panelViews = testObject.getViewContainerModel(panelContainer);
		const visibleBeforeActivation = panelViews.visibleViewDescriptors.map(v => v.id);
		activeKey.set(true);
		await new Promise(resolve => setTimeout(resolve, 0));
		const visibleAfterActivation = panelViews.visibleViewDescriptors.map(v => v.id);
		const all = panelViews.allViewDescriptors.map(v => v.id);

		testObject.reset();

		assert.deepStrictEqual({
			all,
			visibleBeforeActivation,
			visibleAfterActivation,
			visibleAfterReset: sidebarViews.visibleViewDescriptors.map(v => v.id)
		}, {
			all: ['view1', 'view2', 'view3', 'view4', 'view5'],
			visibleBeforeActivation: ['view1'],
			visibleAfterActivation: ['view1', 'view4'],
			visibleAfterReset: ['view1', 'view4']
		});
	});

	test('reset stores that a view the user hid in another view container stays hidden', async function () {
		const testObject = aViewDescriptorService();
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map(id => ({
			id,
			ctorDescriptor: null!,
			name: { value: id, original: id },
			canMoveView: true,
			canToggleVisibility: true
		}));

		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);
		testObject.moveViewsToContainer([viewDescriptors[0]], panelContainer);
		testObject.getViewContainerModel(panelContainer).setVisible('view1', false);
		testObject.reset();
		const visibleAfterReset = testObject.getViewContainerModel(sidebarContainer).visibleViewDescriptors.map(v => v.id);
		testObject.dispose();

		const reloaded = aViewDescriptorService();
		assert.deepStrictEqual({
			visibleAfterReset,
			visibleAfterReload: reloaded.getViewContainerModel(sidebarContainer).visibleViewDescriptors.map(v => v.id)
		}, {
			visibleAfterReset: ['view2'],
			visibleAfterReload: ['view2']
		});
	});

	test('move views to generated containers', async function () {
		const testObject = aViewDescriptorService();
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 2), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(2), panelContainer);

		testObject.moveViewToLocation(viewDescriptors[0], ViewContainerLocation.Panel);
		testObject.moveViewToLocation(viewDescriptors[2], ViewContainerLocation.Sidebar);

		let sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		let panelViews = testObject.getViewContainerModel(panelContainer);

		assert.strictEqual(sidebarViews.activeViewDescriptors.length, 1, 'Sidebar container should have 1 view');
		assert.strictEqual(panelViews.activeViewDescriptors.length, 0, 'Panel container should have no views');

		const generatedPanel = assertReturnsDefined(testObject.getViewContainerByViewId(viewDescriptors[0].id));
		const generatedSidebar = assertReturnsDefined(testObject.getViewContainerByViewId(viewDescriptors[2].id));

		assert.strictEqual(testObject.getViewContainerLocation(generatedPanel), ViewContainerLocation.Panel, 'Generated Panel should be in located in the panel');
		assert.strictEqual(testObject.getViewContainerLocation(generatedSidebar), ViewContainerLocation.Sidebar, 'Generated Sidebar should be in located in the sidebar');

		assert.strictEqual(testObject.getViewContainerLocation(generatedPanel), testObject.getViewLocationById(viewDescriptors[0].id), 'Panel view location and container location should match');
		assert.strictEqual(testObject.getViewContainerLocation(generatedSidebar), testObject.getViewLocationById(viewDescriptors[2].id), 'Sidebar view location and container location should match');

		assert.strictEqual(testObject.getDefaultContainerById(viewDescriptors[2].id), panelContainer, `${viewDescriptors[2].name.value} has wrong default container`);
		assert.strictEqual(testObject.getDefaultContainerById(viewDescriptors[0].id), sidebarContainer, `${viewDescriptors[0].name.value} has wrong default container`);

		testObject.moveViewToLocation(viewDescriptors[0], ViewContainerLocation.Sidebar);
		testObject.moveViewToLocation(viewDescriptors[2], ViewContainerLocation.Panel);

		sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		panelViews = testObject.getViewContainerModel(panelContainer);

		assert.strictEqual(sidebarViews.activeViewDescriptors.length, 1, 'Sidebar should have 2 views');
		assert.strictEqual(panelViews.activeViewDescriptors.length, 0, 'Panel should have 1 view');

		assert.strictEqual(testObject.getViewLocationById(viewDescriptors[0].id), ViewContainerLocation.Sidebar, 'View should be located in the sidebar');
		assert.strictEqual(testObject.getViewLocationById(viewDescriptors[2].id), ViewContainerLocation.Panel, 'View should be located in the panel');
	});

	test('a moved view uses its single pane title only when it is the only visible view', () => {
		const service = aViewDescriptorService();
		const [graph, repositories]: IViewDescriptor[] = ['Graph', 'Repositories'].map(name => ({
			id: name,
			name: { value: name, original: name },
			ctorDescriptor: null!,
			canMoveView: true,
			canToggleVisibility: true,
			containerTitle: 'Source Control',
			singleViewPaneContainerTitle: `Source Control ${name}`
		}));
		ViewsRegistry.registerViews([graph, repositories], sidebarContainer);

		service.moveViewToLocation(graph, ViewContainerLocation.Panel);
		const sidebar = service.getViewContainerModel(sidebarContainer).title;
		const panel = assertReturnsDefined(service.getViewContainerByViewId(graph.id));
		const model = service.getViewContainerModel(panel);
		const graphOnly = model.title;
		service.moveViewsToContainer([repositories], panel);
		const together = model.title;
		model.setVisible(graph.id, false);
		const repositoriesOnly = model.title;
		service.moveViewsToContainer([graph, repositories], sidebarContainer);

		assert.deepStrictEqual({ sidebar, graphOnly, together, repositoriesOnly }, {
			sidebar: sidebarContainer.title.value,
			graphOnly: 'Source Control Graph',
			together: 'Source Control',
			repositoriesOnly: 'Source Control Repositories'
		});
	});

	test('move view events', async function () {
		const testObject = aViewDescriptorService();
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			}
		];

		let expectedSequence = '';
		let actualSequence = '';

		const containerMoveString = (view: IViewDescriptor, from: ViewContainer, to: ViewContainer) => {
			return `Moved ${view.id} from ${from.id} to ${to.id}\n`;
		};

		const locationMoveString = (view: IViewDescriptor, from: ViewContainerLocation, to: ViewContainerLocation) => {
			return `Moved ${view.id} from ${from === ViewContainerLocation.Sidebar ? 'Sidebar' : 'Panel'} to ${to === ViewContainerLocation.Sidebar ? 'Sidebar' : 'Panel'}\n`;
		};
		disposables.add(testObject.onDidChangeContainer(({ views, from, to }) => {
			views.forEach(view => {
				actualSequence += containerMoveString(view, from, to);
			});
		}));

		disposables.add(testObject.onDidChangeLocation(({ views, from, to }) => {
			views.forEach(view => {
				actualSequence += locationMoveString(view, from, to);
			});
		}));

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 2), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(2), panelContainer);

		expectedSequence += locationMoveString(viewDescriptors[0], ViewContainerLocation.Sidebar, ViewContainerLocation.Panel);
		testObject.moveViewToLocation(viewDescriptors[0], ViewContainerLocation.Panel);
		expectedSequence += containerMoveString(viewDescriptors[0], sidebarContainer, testObject.getViewContainerByViewId(viewDescriptors[0].id)!);

		expectedSequence += locationMoveString(viewDescriptors[2], ViewContainerLocation.Panel, ViewContainerLocation.Sidebar);
		testObject.moveViewToLocation(viewDescriptors[2], ViewContainerLocation.Sidebar);
		expectedSequence += containerMoveString(viewDescriptors[2], panelContainer, testObject.getViewContainerByViewId(viewDescriptors[2].id)!);

		expectedSequence += locationMoveString(viewDescriptors[0], ViewContainerLocation.Panel, ViewContainerLocation.Sidebar);
		expectedSequence += containerMoveString(viewDescriptors[0], testObject.getViewContainerByViewId(viewDescriptors[0].id)!, sidebarContainer);
		testObject.moveViewsToContainer([viewDescriptors[0]], sidebarContainer);

		expectedSequence += locationMoveString(viewDescriptors[2], ViewContainerLocation.Sidebar, ViewContainerLocation.Panel);
		expectedSequence += containerMoveString(viewDescriptors[2], testObject.getViewContainerByViewId(viewDescriptors[2].id)!, panelContainer);
		testObject.moveViewsToContainer([viewDescriptors[2]], panelContainer);

		expectedSequence += locationMoveString(viewDescriptors[0], ViewContainerLocation.Sidebar, ViewContainerLocation.Panel);
		expectedSequence += containerMoveString(viewDescriptors[0], sidebarContainer, panelContainer);
		testObject.moveViewsToContainer([viewDescriptors[0]], panelContainer);

		expectedSequence += locationMoveString(viewDescriptors[2], ViewContainerLocation.Panel, ViewContainerLocation.Sidebar);
		expectedSequence += containerMoveString(viewDescriptors[2], panelContainer, sidebarContainer);
		testObject.moveViewsToContainer([viewDescriptors[2]], sidebarContainer);

		expectedSequence += locationMoveString(viewDescriptors[1], ViewContainerLocation.Sidebar, ViewContainerLocation.Panel);
		expectedSequence += locationMoveString(viewDescriptors[2], ViewContainerLocation.Sidebar, ViewContainerLocation.Panel);
		expectedSequence += containerMoveString(viewDescriptors[1], sidebarContainer, panelContainer);
		expectedSequence += containerMoveString(viewDescriptors[2], sidebarContainer, panelContainer);
		testObject.moveViewsToContainer([viewDescriptors[1], viewDescriptors[2]], panelContainer);

		assert.strictEqual(actualSequence, expectedSequence, 'Event sequence not matching expected sequence');
	});

	test('reset', async function () {
		const testObject = aViewDescriptorService();
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true,
				order: 1
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true,
				order: 2
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true,
				order: 3
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 2), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(2), panelContainer);

		testObject.moveViewToLocation(viewDescriptors[0], ViewContainerLocation.Panel);
		testObject.moveViewsToContainer([viewDescriptors[1]], panelContainer);
		testObject.moveViewToLocation(viewDescriptors[2], ViewContainerLocation.Sidebar);

		const generatedPanel = assertReturnsDefined(testObject.getViewContainerByViewId(viewDescriptors[0].id));
		const generatedSidebar = assertReturnsDefined(testObject.getViewContainerByViewId(viewDescriptors[2].id));

		testObject.reset();

		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		assert.deepStrictEqual(sidebarViews.allViewDescriptors.map(v => v.id), ['view1', 'view2']);
		const panelViews = testObject.getViewContainerModel(panelContainer);
		assert.deepStrictEqual(panelViews.allViewDescriptors.map(v => v.id), ['view3']);

		const actual = JSON.parse(instantiationService.get(IStorageService).get('views.customizations', StorageScope.PROFILE)!);
		assert.deepStrictEqual(actual, { viewContainerLocations: {}, viewLocations: {}, viewContainerBadgeEnablementStates: {} });

		assert.deepStrictEqual(testObject.getViewContainerById(generatedPanel.id), null);
		assert.deepStrictEqual(testObject.getViewContainerById(generatedSidebar.id), null);
	});

	test('initialize with custom locations', async function () {
		const storageService = instantiationService.get(IStorageService);
		// eslint-disable-next-line local/code-no-any-casts
		const viewContainer1 = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const generateViewContainer1 = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Sidebar)}.${generateUuid()}`;
		const viewsCustomizations = {
			viewContainerLocations: {
				[generateViewContainer1]: ViewContainerLocation.Sidebar,
				[viewContainer1.id]: ViewContainerLocation.AuxiliaryBar
			},
			viewLocations: {
				'view1': generateViewContainer1
			}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			},
			{
				id: 'view4',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 4', 'Test View 4'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 3), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(3), viewContainer1);

		const testObject = aViewDescriptorService();

		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		assert.deepStrictEqual(sidebarViews.allViewDescriptors.map(v => v.id), ['view2', 'view3']);

		const generatedViewContainerViews = testObject.getViewContainerModel(testObject.getViewContainerById(generateViewContainer1)!);
		assert.deepStrictEqual(generatedViewContainerViews.allViewDescriptors.map(v => v.id), ['view1']);

		const viewContainer1Views = testObject.getViewContainerModel(viewContainer1);
		assert.deepStrictEqual(testObject.getViewContainerLocation(viewContainer1), ViewContainerLocation.AuxiliaryBar);
		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id), ['view4']);
	});

	test('storage change', async function () {
		const testObject = aViewDescriptorService();

		// eslint-disable-next-line local/code-no-any-casts
		const viewContainer1 = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const generateViewContainer1 = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Sidebar)}.${generateUuid()}`;

		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			},
			{
				id: 'view4',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 4', 'Test View 4'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 3), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(3), viewContainer1);

		const viewsCustomizations = {
			viewContainerLocations: {
				[generateViewContainer1]: ViewContainerLocation.Sidebar,
				[viewContainer1.id]: ViewContainerLocation.AuxiliaryBar
			},
			viewLocations: {
				'view1': generateViewContainer1
			}
		};
		instantiationService.get(IStorageService).store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		assert.deepStrictEqual(sidebarViews.allViewDescriptors.map(v => v.id), ['view2', 'view3']);

		const generatedViewContainerViews = testObject.getViewContainerModel(testObject.getViewContainerById(generateViewContainer1)!);
		assert.deepStrictEqual(generatedViewContainerViews.allViewDescriptors.map(v => v.id), ['view1']);

		const viewContainer1Views = testObject.getViewContainerModel(viewContainer1);
		assert.deepStrictEqual(testObject.getViewContainerLocation(viewContainer1), ViewContainerLocation.AuxiliaryBar);
		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id), ['view4']);
	});

	test('orphan views', async function () {
		const storageService = instantiationService.get(IStorageService);
		const viewsCustomizations = {
			viewContainerLocations: {},
			viewLocations: {
				'view1': `${viewContainerIdPrefix}-${generateUuid()}`
			}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true,
				order: 1
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true,
				order: 2
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true,
				order: 3
			}
		];

		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);

		const testObject = aViewDescriptorService();

		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		assert.deepStrictEqual(sidebarViews.allViewDescriptors.map(v => v.id), ['view2', 'view3']);

		testObject.whenExtensionsRegistered();
		assert.deepStrictEqual(sidebarViews.allViewDescriptors.map(v => v.id), ['view1', 'view2', 'view3']);
		// A window that shares the locations of the profile drops the location
		assert.deepStrictEqual(JSON.parse(storageService.get('views.customizations', StorageScope.PROFILE)!).viewLocations, {});
	});

	test('orphan view containers', async function () {
		const storageService = instantiationService.get(IStorageService);
		const generatedViewContainerId = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Sidebar)}.${generateUuid()}`;
		const viewsCustomizations = {
			viewContainerLocations: {
				[generatedViewContainerId]: ViewContainerLocation.Sidebar
			},
			viewLocations: {}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true,
				order: 1
			}
		];

		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);

		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();

		assert.deepStrictEqual(testObject.getViewContainerById(generatedViewContainerId), null);
		assert.deepStrictEqual(testObject.isViewContainerRemovedPermanently(generatedViewContainerId), true);

		const actual = JSON.parse(storageService.get('views.customizations', StorageScope.PROFILE)!);
		assert.deepStrictEqual(actual, { viewContainerLocations: {}, viewLocations: {}, viewContainerBadgeEnablementStates: {} });
	});

	test('custom locations take precedence when default view container of views change', async function () {
		const storageService = instantiationService.get(IStorageService);
		// eslint-disable-next-line local/code-no-any-casts
		const viewContainer1 = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const generateViewContainer1 = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Sidebar)}.${generateUuid()}`;
		const viewsCustomizations = {
			viewContainerLocations: {
				[generateViewContainer1]: ViewContainerLocation.Sidebar,
				[viewContainer1.id]: ViewContainerLocation.AuxiliaryBar
			},
			viewLocations: {
				'view1': generateViewContainer1
			}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			},
			{
				id: 'view3',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 3', 'Test View 3'),
				canMoveView: true
			},
			{
				id: 'view4',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 4', 'Test View 4'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors.slice(0, 3), sidebarContainer);
		ViewsRegistry.registerViews(viewDescriptors.slice(3), viewContainer1);

		const testObject = aViewDescriptorService();
		ViewsRegistry.moveViews([viewDescriptors[0], viewDescriptors[1]], panelContainer);

		const sidebarViews = testObject.getViewContainerModel(sidebarContainer);
		assert.deepStrictEqual(sidebarViews.allViewDescriptors.map(v => v.id), ['view3']);

		const panelViews = testObject.getViewContainerModel(panelContainer);
		assert.deepStrictEqual(panelViews.allViewDescriptors.map(v => v.id), ['view2']);

		const generatedViewContainerViews = testObject.getViewContainerModel(testObject.getViewContainerById(generateViewContainer1)!);
		assert.deepStrictEqual(generatedViewContainerViews.allViewDescriptors.map(v => v.id), ['view1']);

		const viewContainer1Views = testObject.getViewContainerModel(viewContainer1);
		assert.deepStrictEqual(testObject.getViewContainerLocation(viewContainer1), ViewContainerLocation.AuxiliaryBar);
		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id), ['view4']);
	});

	test('view containers with not existing views are not removed from customizations', async function () {
		const storageService = instantiationService.get(IStorageService);
		// eslint-disable-next-line local/code-no-any-casts
		const viewContainer1 = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const generateViewContainer1 = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Sidebar)}.${generateUuid()}`;
		const viewsCustomizations = {
			viewContainerLocations: {
				[generateViewContainer1]: ViewContainerLocation.Sidebar,
				[viewContainer1.id]: ViewContainerLocation.AuxiliaryBar
			},
			viewLocations: {
				'view5': generateViewContainer1
			}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			}
		];

		ViewsRegistry.registerViews(viewDescriptors, viewContainer1);

		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();

		const viewContainer1Views = testObject.getViewContainerModel(viewContainer1);
		assert.deepStrictEqual(testObject.getViewContainerLocation(viewContainer1), ViewContainerLocation.AuxiliaryBar);
		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id), ['view1']);

		const actual = JSON.parse(storageService.get('views.customizations', StorageScope.PROFILE)!);
		assert.deepStrictEqual(actual, viewsCustomizations);
	});

	test('storage change also updates locations even if views do not exists and views are registered later', async function () {
		const storageService = instantiationService.get(IStorageService);
		const testObject = aViewDescriptorService();

		const generateViewContainerId = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.AuxiliaryBar)}.${generateUuid()}`;
		const viewsCustomizations = {
			viewContainerLocations: {
				[generateViewContainerId]: ViewContainerLocation.AuxiliaryBar,
			},
			viewLocations: {
				'view1': generateViewContainerId
			}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		// eslint-disable-next-line local/code-no-any-casts
		const viewContainer = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			}
		];
		ViewsRegistry.registerViews(viewDescriptors, viewContainer);

		testObject.whenExtensionsRegistered();

		const viewContainer1Views = testObject.getViewContainerModel(viewContainer);
		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id), ['view2']);

		const generateViewContainer = testObject.getViewContainerById(generateViewContainerId)!;
		assert.deepStrictEqual(testObject.getViewContainerLocation(generateViewContainer), ViewContainerLocation.AuxiliaryBar);
		const generatedViewContainerModel = testObject.getViewContainerModel(generateViewContainer);
		assert.deepStrictEqual(generatedViewContainerModel.allViewDescriptors.map(v => v.id), ['view1']);
	});

	test('storage change move views and retain visibility state', async function () {
		const storageService = instantiationService.get(IStorageService);
		const testObject = aViewDescriptorService();

		// eslint-disable-next-line local/code-no-any-casts
		const viewContainer = ViewContainersRegistry.registerViewContainer({ id: `${viewContainerIdPrefix}-${generateUuid()}`, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const viewDescriptors: IViewDescriptor[] = [
			{
				id: 'view1',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 1', 'Test View 1'),
				canMoveView: true,
				canToggleVisibility: true
			},
			{
				id: 'view2',
				ctorDescriptor: null!,
				name: nls.localize2('Test View 2', 'Test View 2'),
				canMoveView: true
			}
		];
		ViewsRegistry.registerViews(viewDescriptors, viewContainer);

		testObject.whenExtensionsRegistered();

		const viewContainer1Views = testObject.getViewContainerModel(viewContainer);
		viewContainer1Views.setVisible('view1', false);

		const generateViewContainerId = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.AuxiliaryBar)}.${generateUuid()}`;
		const viewsCustomizations = {
			viewContainerLocations: {
				[generateViewContainerId]: ViewContainerLocation.AuxiliaryBar,
			},
			viewLocations: {
				'view1': generateViewContainerId
			}
		};
		storageService.store('views.customizations', JSON.stringify(viewsCustomizations), StorageScope.PROFILE, StorageTarget.USER);

		const generateViewContainer = testObject.getViewContainerById(generateViewContainerId)!;
		const generatedViewContainerModel = testObject.getViewContainerModel(generateViewContainer);

		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id), ['view2']);
		assert.deepStrictEqual(testObject.getViewContainerLocation(generateViewContainer), ViewContainerLocation.AuxiliaryBar);
		assert.deepStrictEqual(generatedViewContainerModel.allViewDescriptors.map(v => v.id), ['view1']);

		storageService.store('views.customizations', JSON.stringify({}), StorageScope.PROFILE, StorageTarget.USER);

		assert.deepStrictEqual(viewContainer1Views.allViewDescriptors.map(v => v.id).sort((a, b) => compare(a, b)), ['view1', 'view2']);
		assert.deepStrictEqual(viewContainer1Views.visibleViewDescriptors.map(v => v.id), ['view2']);
		assert.deepStrictEqual(generatedViewContainerModel.allViewDescriptors.map(v => v.id), []);
	});

	test('a window with its own view locations keeps them for its workspace, so that moving a view changes neither the profile nor follows another window of the profile, while badges stay shared with the profile, and giving them up moves views and view containers where the profile has them, deregistering a view container of its own that no view is in any more but keeping the state of its views', function () {
		const storageService = instantiationService.get(IStorageService);
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map(id => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true }));
		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);

		// The window starts with its own locations, while the profile disabled the badges of the panel container
		storageService.store('views.customizations', JSON.stringify({ viewContainerLocations: {}, viewLocations: {}, viewContainerBadgeEnablementStates: { [panelContainer.id]: false } }), StorageScope.PROFILE, StorageTarget.USER);
		storageService.store('views.customizations', JSON.stringify({ viewContainerLocations: { [panelContainer.id]: ViewContainerLocation.AuxiliaryBar }, viewLocations: {} }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const testObject = aViewDescriptorService();
		let changes = 0;
		disposables.add(testObject.onDidChangeViewLocationCustomizations(() => changes++));
		const stored = (scope: StorageScope) => JSON.parse(storageService.get('views.customizations', scope) ?? 'null');
		const views = () => ({ view1: testObject.getViewContainerByViewId('view1')?.id, view2: testObject.getViewContainerByViewId('view2')?.id, panelContainer: testObject.getViewContainerLocation(panelContainer) });
		const own = { ...views(), panelContainerBadges: testObject.getViewContainerBadgeEnablementState(panelContainer.id), changes };

		// The user moves view 1 into a view container of its own and disables the badges of the side bar container, and another window of the profile moves view 2
		testObject.moveViewToLocation(viewDescriptors[0], ViewContainerLocation.AuxiliaryBar);
		const generated = testObject.getViewContainerByViewId('view1')!;
		testObject.setViewContainerBadgeEnablementState(sidebarContainer.id, false);
		const profileBadges = stored(StorageScope.PROFILE).viewContainerBadgeEnablementStates;
		const otherWindow = { viewContainerLocations: {}, viewLocations: { view2: panelContainer.id }, viewContainerBadgeEnablementStates: { [panelContainer.id]: false, [sidebarContainer.id]: false } };
		storageService.store('views.customizations', JSON.stringify(otherWindow), StorageScope.PROFILE, StorageTarget.USER);
		const whileOwn = { ...views(), window: stored(StorageScope.WORKSPACE), profileBadges, profile: stored(StorageScope.PROFILE), changes };

		testObject.setWindowViewLocationCustomizations(undefined);

		assert.deepStrictEqual({
			own, whileOwn,
			shared: { ...views(), generated: testObject.getViewContainerById(generated.id), generatedViewsState: !!storageService.get(getViewsStateStorageId(generated.storageId!), StorageScope.PROFILE), window: stored(StorageScope.WORKSPACE), locations: testObject.getViewLocationCustomizations(), changes },
		}, {
			own: { view1: sidebarContainer.id, view2: sidebarContainer.id, panelContainer: ViewContainerLocation.AuxiliaryBar, panelContainerBadges: false, changes: 0 },
			whileOwn: {
				view1: generated.id, view2: sidebarContainer.id, panelContainer: ViewContainerLocation.AuxiliaryBar,
				window: { viewContainerLocations: { [panelContainer.id]: ViewContainerLocation.AuxiliaryBar, [generated.id]: ViewContainerLocation.AuxiliaryBar }, viewLocations: { view1: generated.id } },
				profileBadges: { [panelContainer.id]: false, [sidebarContainer.id]: false },
				profile: otherWindow,
				changes: 1,
			},
			shared: { view1: sidebarContainer.id, view2: panelContainer.id, panelContainer: ViewContainerLocation.Panel, generated: null, generatedViewsState: true, window: null, locations: { viewContainerLocations: {}, viewLocations: { view2: panelContainer.id } }, changes: 1 },
		});
	});

	test('a view whose view container the window does not have, as locations that apply put it into one of an extension that is not installed, is where it is when the window starts, in no view container before extensions are registered and in its default one after, and moves where the next locations put it, also from no view container', function () {
		ViewsRegistry.registerViews([{ id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true }], sidebarContainer);
		const testObject = aViewDescriptorService();
		const missing = `${viewContainerIdPrefix}-missing-${generateUuid()}`;
		const generated = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Panel)}.${generateUuid()}`;
		const inMissing: IViewLocationCustomizations = { viewContainerLocations: {}, viewLocations: { view1: missing } };
		const inGenerated: IViewLocationCustomizations = { viewContainerLocations: { [generated]: ViewContainerLocation.Panel }, viewLocations: { view1: generated } };
		const state = () => ({
			container: testObject.getViewContainerByViewId('view1')?.id ?? null,
			sideBarContainerViews: testObject.getViewContainerModel(sidebarContainer).allViewDescriptors.map(view => view.id),
			generatedViews: testObject.getViewContainerById(generated) ? testObject.getViewContainerModel(testObject.getViewContainerById(generated)!).allViewDescriptors.map(view => view.id) : null,
		});

		testObject.setWindowViewLocationCustomizations(inMissing);
		const beforeExtensions = state();
		testObject.setWindowViewLocationCustomizations(inGenerated);
		const intoGeneratedBeforeExtensions = state();
		testObject.setWindowViewLocationCustomizations(inMissing);
		testObject.setWindowViewLocationCustomizations(undefined);
		const sharedBeforeExtensions = state();
		testObject.setWindowViewLocationCustomizations(inMissing);
		testObject.whenExtensionsRegistered();
		const afterExtensions = state();
		testObject.setWindowViewLocationCustomizations(inGenerated);
		const intoGenerated = state();
		testObject.setWindowViewLocationCustomizations(inMissing);
		const outOfGenerated = { ...state(), locations: testObject.getViewLocationCustomizations() };
		testObject.setWindowViewLocationCustomizations(undefined);

		assert.deepStrictEqual({ beforeExtensions, intoGeneratedBeforeExtensions, sharedBeforeExtensions, afterExtensions, intoGenerated, outOfGenerated, shared: state() }, {
			beforeExtensions: { container: null, sideBarContainerViews: [], generatedViews: null },
			intoGeneratedBeforeExtensions: { container: generated, sideBarContainerViews: [], generatedViews: ['view1'] },
			sharedBeforeExtensions: { container: sidebarContainer.id, sideBarContainerViews: ['view1'], generatedViews: null },
			afterExtensions: { container: sidebarContainer.id, sideBarContainerViews: ['view1'], generatedViews: null },
			intoGenerated: { container: generated, sideBarContainerViews: [], generatedViews: ['view1'] },
			outOfGenerated: { container: sidebarContainer.id, sideBarContainerViews: ['view1'], generatedViews: null, locations: inMissing },
			shared: { container: sidebarContainer.id, sideBarContainerViews: ['view1'], generatedViews: null },
		});
	});

	test('a view that is in its default view container as the window does not have its own is removed from it as it is deregistered, and is in it again as it is registered again, such as when its extension is updated, keeping its location', function () {
		// Extensions are registered once, when the test says so
		instantiationService.stub(IExtensionService, 'whenInstalledExtensionsRegistered', () => new Promise<boolean>(() => { }));
		const viewDescriptor: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true };
		ViewsRegistry.registerViews([viewDescriptor], sidebarContainer);
		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();
		const inMissing: IViewLocationCustomizations = { viewContainerLocations: {}, viewLocations: { view1: `${viewContainerIdPrefix}-missing-${generateUuid()}` } };
		testObject.setWindowViewLocationCustomizations(inMissing);
		const views = () => testObject.getViewContainerModel(sidebarContainer).allViewDescriptors.map(view => view.id);
		const placed = views();

		ViewsRegistry.deregisterViews([viewDescriptor], sidebarContainer);
		const deregistered = views();
		ViewsRegistry.registerViews([viewDescriptor], sidebarContainer);
		const registeredAgain = { views: views(), container: testObject.getViewContainerByViewId('view1')?.id };

		// Saving the locations, as when the user disables the badges of a view container, keeps the location of the view
		testObject.setViewContainerBadgeEnablementState(sidebarContainer.id, false);

		assert.deepStrictEqual({ placed, deregistered, registeredAgain, locations: testObject.getViewLocationCustomizations() }, {
			placed: ['view1'],
			deregistered: [],
			registeredAgain: { views: ['view1'], container: sidebarContainer.id },
			locations: inMissing,
		});
	});

	test('a view keeps its custom location when its extension is updated', () => {
		const viewDescriptor: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true };
		ViewsRegistry.registerViews([viewDescriptor], sidebarContainer);
		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();
		testObject.moveViewToLocation(viewDescriptor, ViewContainerLocation.Panel);
		const customContainer = testObject.getViewContainerByViewId(viewDescriptor.id)!;
		const updatedViewDescriptor = { ...viewDescriptor, name: nls.localize2('Updated Test View', 'Updated Test View') };

		ViewsRegistry.deregisterViews([viewDescriptor], sidebarContainer, new Set([viewDescriptor.id]));
		ViewsRegistry.registerViews([updatedViewDescriptor], sidebarContainer);

		assert.deepStrictEqual({
			container: testObject.getViewContainerByViewId(viewDescriptor.id)?.id,
			views: testObject.getViewContainerModel(customContainer).allViewDescriptors.map(view => view.id),
		}, {
			container: customContainer.id,
			views: [viewDescriptor.id],
		});
	});

	test('a view that is in its default view container as the window does not have its own moves into it once the window has it, as its extension is installed or locations that apply create it, instead of being in both', function () {
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map(id => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true }));
		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);
		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();
		const extensionContainerId = `${viewContainerIdPrefix}-extension-${generateUuid()}`;
		const generated = `workbench.views.service.${ViewContainerLocationToString(ViewContainerLocation.Panel)}.${generateUuid()}`;
		const views = (viewContainer: ViewContainer | null) => viewContainer ? testObject.getViewContainerModel(viewContainer).allViewDescriptors.map(view => view.id) : null;

		// The window has neither the view container of the extension nor a location for the generated one
		testObject.setWindowViewLocationCustomizations({ viewContainerLocations: {}, viewLocations: { view1: extensionContainerId, view2: generated } });
		const placed = views(sidebarContainer);

		// eslint-disable-next-line local/code-no-any-casts
		const extensionContainer = ViewContainersRegistry.registerViewContainer({ id: extensionContainerId, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const installed = { sideBarContainer: views(sidebarContainer), extensionContainer: views(extensionContainer) };

		testObject.setWindowViewLocationCustomizations({ viewContainerLocations: { [generated]: ViewContainerLocation.Panel }, viewLocations: { view1: extensionContainerId, view2: generated } });
		const created = { sideBarContainer: views(sidebarContainer), extensionContainer: views(extensionContainer), generatedContainer: views(testObject.getViewContainerById(generated)) };

		testObject.setWindowViewLocationCustomizations(undefined);
		const shared = { sideBarContainer: views(sidebarContainer), extensionContainer: views(extensionContainer), generatedContainer: views(testObject.getViewContainerById(generated)) };
		ViewContainersRegistry.deregisterViewContainer(extensionContainer);

		assert.deepStrictEqual({ placed, installed, created, shared }, {
			placed: ['view1', 'view2'],
			installed: { sideBarContainer: ['view2'], extensionContainer: ['view1'] },
			created: { sideBarContainer: [], extensionContainer: ['view1'], generatedContainer: ['view2'] },
			shared: { sideBarContainer: ['view1', 'view2'], extensionContainer: [], generatedContainer: null },
		});
	});

	test('a view that waits for its view container as the window starts is added to it as it is registered, without moving from its default view container', function () {
		// Extensions are registered once, when the test says so
		instantiationService.stub(IExtensionService, 'whenInstalledExtensionsRegistered', () => new Promise<boolean>(() => { }));
		const extensionContainerId = `${viewContainerIdPrefix}-extension-${generateUuid()}`;
		instantiationService.get(IStorageService).store('views.customizations', JSON.stringify({ viewContainerLocations: {}, viewLocations: { view1: extensionContainerId } }), StorageScope.PROFILE, StorageTarget.USER);
		ViewsRegistry.registerViews([{ id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true }], sidebarContainer);
		const testObject = aViewDescriptorService();
		const moves: string[] = [];
		disposables.add(testObject.onDidChangeContainer(({ views, from, to }) => moves.push(...views.map(view => `${view.id}: ${from.id} -> ${to.id}`))));

		// eslint-disable-next-line local/code-no-any-casts
		const extensionContainer = ViewContainersRegistry.registerViewContainer({ id: extensionContainerId, title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const registered = {
			sideBarContainer: testObject.getViewContainerModel(sidebarContainer).allViewDescriptors.map(view => view.id),
			extensionContainer: testObject.getViewContainerModel(extensionContainer).allViewDescriptors.map(view => view.id),
			moves,
		};
		ViewContainersRegistry.deregisterViewContainer(extensionContainer);

		assert.deepStrictEqual(registered, { sideBarContainer: [], extensionContainer: ['view1'], moves: [] });
	});

	test('the window\'s own state of the views has that of the registered view containers and keeps that of view containers that are not registered, applies as the window gets it, and the window shares the state of the profile and of its workspace again as it gives it up', function () {
		ViewsRegistry.registerViews([{ id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canToggleVisibility: true }], sidebarContainer);
		const testObject = aViewDescriptorService();
		const missing = `${viewContainerIdPrefix}-missing-${generateUuid()}`;
		const missingViewStates = { global: [{ id: 'view2', isHidden: true }], workspace: {} };
		const ownViewStates = { global: [{ id: 'view1', isHidden: true }], workspace: { view1: { collapsed: true, isHidden: false } } };
		const state = () => {
			const viewStates = testObject.getViewStates();
			return { sideBar: viewStates[sidebarContainer.id], missing: viewStates[missing], shown: testObject.getViewContainerModel(sidebarContainer).visibleViewDescriptors.map(({ id }) => id) };
		};
		const shared = state();

		testObject.setWindowViewStates({ [missing]: missingViewStates, [sidebarContainer.id]: ownViewStates });
		const own = state();
		testObject.setWindowViewStates(undefined);

		const sharedViewStates = { global: [{ id: 'view1', isHidden: false }], workspace: { view1: { collapsed: false, isHidden: false } } };
		assert.deepStrictEqual({ shared, own, sharedAgain: state() }, {
			shared: { sideBar: sharedViewStates, missing: undefined, shown: ['view1'] },
			own: { sideBar: ownViewStates, missing: missingViewStates, shown: [] },
			sharedAgain: { sideBar: sharedViewStates, missing: undefined, shown: ['view1'] },
		});
	});

	test('the menus that toggle the views of a view container follow the order of the views as the window\'s own state of the views applies, also when it only orders them, and as the window gives it up', async function () {
		ViewsRegistry.registerViews(['firstView', 'secondView'].map(id => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canToggleVisibility: true })), sidebarContainer);
		const testObject = aViewDescriptorService();
		// The view descriptor service registers the menus once the extensions are registered
		await instantiationService.get(IExtensionService).whenInstalledExtensionsRegistered();
		const menuOrder = () => MenuRegistry.getMenuItems(ViewsSubMenu).filter(isIMenuItem)
			.filter(({ command }) => command.id === 'firstView.toggleVisibility' || command.id === 'secondView.toggleVisibility')
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
			.map(({ command }) => command.id.split('.')[0]);
		const shared = menuOrder();

		testObject.setWindowViewStates({ [sidebarContainer.id]: { global: [{ id: 'firstView', isHidden: false, order: 1 }, { id: 'secondView', isHidden: false, order: 0 }], workspace: {} } });
		const own = menuOrder();
		testObject.setWindowViewStates(undefined);

		assert.deepStrictEqual({ shared, own, sharedAgain: menuOrder() }, { shared: ['firstView', 'secondView'], own: ['secondView', 'firstView'], sharedAgain: ['firstView', 'secondView'] });
	});

	test('a window that starts with its own view locations keeps the locations of views whose view container it does not have, which are in their default view container, also of a view that is registered later, as the view container of a named layout can be of an extension that is disabled', function () {
		const storageService = instantiationService.get(IStorageService);
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map(id => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true }));
		const inMissing: IViewLocationCustomizations = { viewContainerLocations: {}, viewLocations: { view1: `${viewContainerIdPrefix}-missing-${generateUuid()}`, view2: `${viewContainerIdPrefix}-missing-${generateUuid()}` } };
		storageService.store('views.customizations', JSON.stringify(inMissing), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		ViewsRegistry.registerViews([viewDescriptors[0]], sidebarContainer);
		const testObject = aViewDescriptorService();

		testObject.whenExtensionsRegistered();
		ViewsRegistry.registerViews([viewDescriptors[1]], sidebarContainer);

		assert.deepStrictEqual({
			views: testObject.getViewContainerModel(sidebarContainer).allViewDescriptors.map(view => view.id),
			containers: viewDescriptors.map(view => testObject.getViewContainerByViewId(view.id)?.id),
			window: JSON.parse(storageService.get('views.customizations', StorageScope.WORKSPACE)!),
		}, { views: ['view1', 'view2'], containers: [sidebarContainer.id, sidebarContainer.id], window: inMissing });
	});

	test('a view that is in its default view container as the window does not have its own moves along when its default view container changes, keeping its location', function () {
		const viewDescriptor: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true };
		ViewsRegistry.registerViews([viewDescriptor], sidebarContainer);
		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();
		const inMissing: IViewLocationCustomizations = { viewContainerLocations: {}, viewLocations: { view1: `${viewContainerIdPrefix}-missing-${generateUuid()}` } };
		testObject.setWindowViewLocationCustomizations(inMissing);

		ViewsRegistry.moveViews([viewDescriptor], panelContainer);
		// Saving the locations, as when the user disables the badges of a view container, keeps the location of the view
		testObject.setViewContainerBadgeEnablementState(sidebarContainer.id, false);

		assert.deepStrictEqual({
			container: testObject.getViewContainerByViewId('view1')?.id,
			sideBarContainerViews: testObject.getViewContainerModel(sidebarContainer).allViewDescriptors.map(view => view.id),
			panelContainerViews: testObject.getViewContainerModel(panelContainer).allViewDescriptors.map(view => view.id),
			locations: testObject.getViewLocationCustomizations(),
		}, { container: panelContainer.id, sideBarContainerViews: [], panelContainerViews: ['view1'], locations: inMissing });
	});

	test('the user moving a view that is in its default view container as the window does not have its own drops its location, as does resetting the view locations', function () {
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map(id => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true }));
		ViewsRegistry.registerViews(viewDescriptors, sidebarContainer);
		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();
		const missing = `${viewContainerIdPrefix}-missing-${generateUuid()}`;
		testObject.setWindowViewLocationCustomizations({ viewContainerLocations: {}, viewLocations: { view1: missing, view2: missing } });

		testObject.moveViewsToContainer([viewDescriptors[0]], panelContainer);
		const moved = testObject.getViewLocationCustomizations();
		testObject.reset();

		assert.deepStrictEqual({ moved, reset: testObject.getViewLocationCustomizations() }, {
			moved: { viewContainerLocations: {}, viewLocations: { view1: panelContainer.id, view2: missing } },
			reset: { viewContainerLocations: {}, viewLocations: {} },
		});
	});

	test('a window with its own view locations keeps the badge enablement and the state of the views of a view container of its own that it removes as the user moves the last view out of it, as the profile or another named layout can still have it', function () {
		const storageService = instantiationService.get(IStorageService);
		const viewDescriptor: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canMoveView: true };
		ViewsRegistry.registerViews([viewDescriptor], sidebarContainer);
		const testObject = aViewDescriptorService();
		testObject.whenExtensionsRegistered();
		testObject.setWindowViewLocationCustomizations({ viewContainerLocations: {}, viewLocations: {} });
		testObject.moveViewToLocation(viewDescriptor, ViewContainerLocation.Panel);
		const generated = testObject.getViewContainerByViewId('view1')!;
		testObject.setViewContainerBadgeEnablementState(generated.id, false);

		testObject.moveViewsToContainer([viewDescriptor], sidebarContainer);

		assert.deepStrictEqual({
			generated: testObject.getViewContainerById(generated.id),
			viewsState: !!storageService.get(getViewsStateStorageId(generated.storageId!), StorageScope.PROFILE),
			profileBadges: JSON.parse(storageService.get('views.customizations', StorageScope.PROFILE)!).viewContainerBadgeEnablementStates,
			locations: testObject.getViewLocationCustomizations(),
		}, { generated: null, viewsState: true, profileBadges: { [generated.id]: false }, locations: { viewContainerLocations: {}, viewLocations: {} } });
	});

});
