/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../../nls.js';
import assert from 'assert';
import * as sinon from 'sinon';
import { IViewsRegistry, IViewDescriptor, IViewContainersRegistry, Extensions as ViewContainerExtensions, ViewContainerLocation, IViewContainerModel, IViewDescriptorService, ViewContainer } from '../../../../common/views.js';
import { IDisposable, dispose, toDisposable } from '../../../../../base/common/lifecycle.js';
import { move } from '../../../../../base/common/arrays.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ViewDescriptorService } from '../../browser/viewDescriptorService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { Event } from '../../../../../base/common/event.js';
import { getViewsStateStorageId, parseWindowViewStates, WINDOW_VIEW_STATES_STORAGE_KEY } from '../../common/viewContainerModel.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { equals } from '../../../../../base/common/objects.js';

const ViewContainerRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

class ViewDescriptorSequence {

	readonly elements: IViewDescriptor[];
	private disposables: IDisposable[] = [];

	constructor(model: IViewContainerModel) {
		this.elements = [...model.visibleViewDescriptors];
		model.onDidAddVisibleViewDescriptors(added => added.forEach(({ viewDescriptor, index }) => this.elements.splice(index, 0, viewDescriptor)), null, this.disposables);
		model.onDidRemoveVisibleViewDescriptors(removed => removed.sort((a, b) => b.index - a.index).forEach(({ index }) => this.elements.splice(index, 1)), null, this.disposables);
		model.onDidMoveVisibleViewDescriptors(({ from, to }) => move(this.elements, from.index, to.index), null, this.disposables);
		// The views get another order from their stored state, as a view pane container shows them
		model.onDidChangeVisibleViewDescriptorStates(() => this.elements.sort((a, b) => model.visibleViewDescriptors.indexOf(a) - model.visibleViewDescriptors.indexOf(b)), null, this.disposables);
	}

	dispose() {
		this.disposables = dispose(this.disposables);
	}
}

suite('ViewContainerModel', () => {

	let container: ViewContainer;
	const disposableStore = ensureNoDisposablesAreLeakedInTestSuite();
	let contextKeyService: IContextKeyService;
	let viewDescriptorService: IViewDescriptorService;
	let storageService: IStorageService;

	setup(() => {
		const instantiationService: TestInstantiationService = workbenchInstantiationService(undefined, disposableStore);
		contextKeyService = disposableStore.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, contextKeyService);
		storageService = instantiationService.get(IStorageService);
		viewDescriptorService = disposableStore.add(instantiationService.createInstance(ViewDescriptorService));
	});

	teardown(() => {
		ViewsRegistry.deregisterViews(ViewsRegistry.getViews(container), container);
		ViewContainerRegistry.deregisterViewContainer(container);
	});

	test('empty model', function () {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
	});

	test('register/unregister', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1')
		};

		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 1);
		assert.strictEqual(target.elements.length, 1);
		assert.deepStrictEqual(testObject.visibleViewDescriptors[0], viewDescriptor);
		assert.deepStrictEqual(target.elements[0], viewDescriptor);

		ViewsRegistry.deregisterViews([viewDescriptor], container);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);
	});

	test('when contexts', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true)
		};

		ViewsRegistry.registerViews([viewDescriptor], container);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should not appear since context isnt in');
		assert.strictEqual(target.elements.length, 0);

		const key = contextKeyService.createKey<boolean>('showview1', false);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should still not appear since showview1 isnt true');
		assert.strictEqual(target.elements.length, 0);

		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(testObject.visibleViewDescriptors.length, 1, 'view should appear');
		assert.strictEqual(target.elements.length, 1);
		assert.deepStrictEqual(testObject.visibleViewDescriptors[0], viewDescriptor);
		assert.strictEqual(target.elements[0], viewDescriptor);

		key.set(false);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should disappear');
		assert.strictEqual(target.elements.length, 0);

		ViewsRegistry.deregisterViews([viewDescriptor], container);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should not be there anymore');
		assert.strictEqual(target.elements.length, 0);

		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should not be there anymore');
		assert.strictEqual(target.elements.length, 0);
	}));

	test('when contexts - multiple', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const view1: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View 1', 'Test View 1') };
		const view2: IViewDescriptor = { id: 'view2', ctorDescriptor: null!, name: nls.localize2('Test View 2', 'Test View 2'), when: ContextKeyExpr.equals('showview2', true) };

		ViewsRegistry.registerViews([view1, view2], container);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1], 'only view1 should be visible');
		assert.deepStrictEqual(target.elements, [view1], 'only view1 should be visible');

		const key = contextKeyService.createKey<boolean>('showview2', false);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1], 'still only view1 should be visible');
		assert.deepStrictEqual(target.elements, [view1], 'still only view1 should be visible');

		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2], 'both views should be visible');
		assert.deepStrictEqual(target.elements, [view1, view2], 'both views should be visible');

		ViewsRegistry.deregisterViews([view1, view2], container);
	}));

	test('when contexts - multiple 2', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const view1: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View 1', 'Test View 1'), when: ContextKeyExpr.equals('showview1', true) };
		const view2: IViewDescriptor = { id: 'view2', ctorDescriptor: null!, name: nls.localize2('Test View 2', 'Test View 2') };

		ViewsRegistry.registerViews([view1, view2], container);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view2], 'only view2 should be visible');
		assert.deepStrictEqual(target.elements, [view2], 'only view2 should be visible');

		const key = contextKeyService.createKey<boolean>('showview1', false);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view2], 'still only view2 should be visible');
		assert.deepStrictEqual(target.elements, [view2], 'still only view2 should be visible');

		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2], 'both views should be visible');
		assert.deepStrictEqual(target.elements, [view1, view2], 'both views should be visible');

		ViewsRegistry.deregisterViews([view1, view2], container);
	}));

	test('setVisible', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const view1: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View 1', 'Test View 1'), canToggleVisibility: true };
		const view2: IViewDescriptor = { id: 'view2', ctorDescriptor: null!, name: nls.localize2('Test View 2', 'Test View 2'), canToggleVisibility: true };
		const view3: IViewDescriptor = { id: 'view3', ctorDescriptor: null!, name: nls.localize2('Test View 3', 'Test View 3'), canToggleVisibility: true };

		ViewsRegistry.registerViews([view1, view2, view3], container);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2, view3]);
		assert.deepStrictEqual(target.elements, [view1, view2, view3]);

		testObject.setVisible('view2', true);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2, view3], 'nothing should happen');
		assert.deepStrictEqual(target.elements, [view1, view2, view3]);

		testObject.setVisible('view2', false);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view3], 'view2 should hide');
		assert.deepStrictEqual(target.elements, [view1, view3]);

		testObject.setVisible('view1', false);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view3], 'view1 should hide');
		assert.deepStrictEqual(target.elements, [view3]);

		testObject.setVisible('view3', false);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [], 'view3 shoud hide');
		assert.deepStrictEqual(target.elements, []);

		testObject.setVisible('view1', true);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1], 'view1 should show');
		assert.deepStrictEqual(target.elements, [view1]);

		testObject.setVisible('view3', true);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view3], 'view3 should show');
		assert.deepStrictEqual(target.elements, [view1, view3]);

		testObject.setVisible('view2', true);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2, view3], 'view2 should show');
		assert.deepStrictEqual(target.elements, [view1, view2, view3]);

		ViewsRegistry.deregisterViews([view1, view2, view3], container);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, []);
		assert.deepStrictEqual(target.elements, []);
	});

	test('move', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const view1: IViewDescriptor = { id: 'view1', ctorDescriptor: null!, name: nls.localize2('Test View 1', 'Test View 1') };
		const view2: IViewDescriptor = { id: 'view2', ctorDescriptor: null!, name: nls.localize2('Test View 2', 'Test View 2') };
		const view3: IViewDescriptor = { id: 'view3', ctorDescriptor: null!, name: nls.localize2('Test View 3', 'Test View 3') };

		ViewsRegistry.registerViews([view1, view2, view3], container);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2, view3], 'model views should be OK');
		assert.deepStrictEqual(target.elements, [view1, view2, view3], 'sql views should be OK');

		testObject.move('view3', 'view1');
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view3, view1, view2], 'view3 should go to the front');
		assert.deepStrictEqual(target.elements, [view3, view1, view2]);

		testObject.move('view1', 'view2');
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view3, view2, view1], 'view1 should go to the end');
		assert.deepStrictEqual(target.elements, [view3, view2, view1]);

		testObject.move('view1', 'view3');
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view3, view2], 'view1 should go to the front');
		assert.deepStrictEqual(target.elements, [view1, view3, view2]);

		testObject.move('view2', 'view3');
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view1, view2, view3], 'view2 should go to the middle');
		assert.deepStrictEqual(target.elements, [view1, view2, view3]);
	});

	test('view states', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		storageService.store(`${container.id}.state.hidden`, JSON.stringify([{ id: 'view1', isHidden: true }]), StorageScope.PROFILE, StorageTarget.MACHINE);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1')
		};

		ViewsRegistry.registerViews([viewDescriptor], container);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should not appear since it was set not visible in view state');
		assert.strictEqual(target.elements.length, 0);
	}));

	test('view states and when contexts', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		storageService.store(`${container.id}.state.hidden`, JSON.stringify([{ id: 'view1', isHidden: true }]), StorageScope.PROFILE, StorageTarget.MACHINE);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true)
		};

		ViewsRegistry.registerViews([viewDescriptor], container);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should not appear since context isnt in');
		assert.strictEqual(target.elements.length, 0);

		const key = contextKeyService.createKey<boolean>('showview1', false);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should still not appear since showview1 isnt true');
		assert.strictEqual(target.elements.length, 0);

		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should still not appear since it was set not visible in view state');
		assert.strictEqual(target.elements.length, 0);
	}));

	test('view states and when contexts multiple views', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		storageService.store(`${container.id}.state.hidden`, JSON.stringify([{ id: 'view1', isHidden: true }]), StorageScope.PROFILE, StorageTarget.MACHINE);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const view1: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview', true)
		};
		const view2: IViewDescriptor = {
			id: 'view2',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 2', 'Test View 2'),
		};
		const view3: IViewDescriptor = {
			id: 'view3',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 3', 'Test View 3'),
			when: ContextKeyExpr.equals('showview', true)
		};

		ViewsRegistry.registerViews([view1, view2, view3], container);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view2], 'Only view2 should be visible');
		assert.deepStrictEqual(target.elements, [view2]);

		const key = contextKeyService.createKey<boolean>('showview', false);
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view2], 'Only view2 should be visible');
		assert.deepStrictEqual(target.elements, [view2]);

		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view2, view3], 'view3 should be visible');
		assert.deepStrictEqual(target.elements, [view2, view3]);

		key.set(false);
		await new Promise(c => setTimeout(c, 30));
		assert.deepStrictEqual(testObject.visibleViewDescriptors, [view2], 'Only view2 should be visible');
		assert.deepStrictEqual(target.elements, [view2]);
	}));

	test('remove event is not triggered if view was hidden and removed', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true),
			canToggleVisibility: true
		};

		ViewsRegistry.registerViews([viewDescriptor], container);

		const key = contextKeyService.createKey<boolean>('showview1', true);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(testObject.visibleViewDescriptors.length, 1, 'view should appear after context is set');
		assert.strictEqual(target.elements.length, 1);

		testObject.setVisible('view1', false);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0, 'view should disappear after setting visibility to false');
		assert.strictEqual(target.elements.length, 0);

		const targetEvent = sinon.spy();
		disposableStore.add(testObject.onDidRemoveVisibleViewDescriptors(targetEvent));
		key.set(false);
		await new Promise(c => setTimeout(c, 30));
		assert.ok(!targetEvent.called, 'remove event should not be called since it is already hidden');
	}));

	test('add event is not triggered if view was set visible (when visible) and not active', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true),
			canToggleVisibility: true
		};

		const key = contextKeyService.createKey<boolean>('showview1', true);
		key.set(false);
		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const targetEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(targetEvent));
		testObject.setVisible('view1', true);
		assert.ok(!targetEvent.called, 'add event should not be called since it is already visible');
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);
	}));

	test('remove event is not triggered if view was hidden and not active', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true),
			canToggleVisibility: true
		};

		const key = contextKeyService.createKey<boolean>('showview1', true);
		key.set(false);
		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const targetEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(targetEvent));
		testObject.setVisible('view1', false);
		assert.ok(!targetEvent.called, 'add event should not be called since it is disabled');
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);
	}));

	test('add event is not triggered if view was set visible (when not visible) and not active', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true),
			canToggleVisibility: true
		};

		const key = contextKeyService.createKey<boolean>('showview1', true);
		key.set(false);
		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		testObject.setVisible('view1', false);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const targetEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(targetEvent));
		testObject.setVisible('view1', true);
		assert.ok(!targetEvent.called, 'add event should not be called since it is disabled');
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);
	}));

	test('added view descriptors are in ascending order in the event', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));

		ViewsRegistry.registerViews([{
			id: 'view5',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 5', 'Test View 5'),
			canToggleVisibility: true,
			order: 5
		}, {
			id: 'view2',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 2', 'Test View 2'),
			canToggleVisibility: true,
			order: 2
		}], container);

		assert.strictEqual(target.elements.length, 2);
		assert.strictEqual(target.elements[0].id, 'view2');
		assert.strictEqual(target.elements[1].id, 'view5');

		ViewsRegistry.registerViews([{
			id: 'view4',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 4', 'Test View 4'),
			canToggleVisibility: true,
			order: 4
		}, {
			id: 'view3',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 3', 'Test View 3'),
			canToggleVisibility: true,
			order: 3
		}, {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			canToggleVisibility: true,
			order: 1
		}], container);

		assert.strictEqual(target.elements.length, 5);
		assert.strictEqual(target.elements[0].id, 'view1');
		assert.strictEqual(target.elements[1].id, 'view2');
		assert.strictEqual(target.elements[2].id, 'view3');
		assert.strictEqual(target.elements[3].id, 'view4');
		assert.strictEqual(target.elements[4].id, 'view5');
	}));

	test('add event is triggered only once when view is set visible while it is set active', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true),
			canToggleVisibility: true
		};

		const key = contextKeyService.createKey<boolean>('showview1', true);
		key.set(false);
		ViewsRegistry.registerViews([viewDescriptor], container);
		testObject.setVisible('view1', false);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const targetEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(targetEvent));
		disposableStore.add(Event.once(testObject.onDidChangeActiveViewDescriptors)(() => testObject.setVisible('view1', true)));
		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(targetEvent.callCount, 1);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 1);
		assert.strictEqual(target.elements.length, 1);
		assert.strictEqual(target.elements[0].id, 'view1');
	}));

	test('add event is not triggered only when view is set hidden while it is set active', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			when: ContextKeyExpr.equals('showview1', true),
			canToggleVisibility: true
		};

		const key = contextKeyService.createKey<boolean>('showview1', true);
		key.set(false);
		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);

		const targetEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(targetEvent));
		disposableStore.add(Event.once(testObject.onDidChangeActiveViewDescriptors)(() => testObject.setVisible('view1', false)));
		key.set(true);
		await new Promise(c => setTimeout(c, 30));
		assert.strictEqual(targetEvent.callCount, 0);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
		assert.strictEqual(target.elements.length, 0);
	}));

	test('#142087: view descriptor visibility is not reset', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			canToggleVisibility: true
		};

		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{
			id: viewDescriptor.id,
			isHidden: true,
			order: undefined
		}]), StorageScope.PROFILE, StorageTarget.USER);

		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.isVisible(viewDescriptor.id), false);
		assert.strictEqual(testObject.activeViewDescriptors[0].id, viewDescriptor.id);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
	}));

	test('remove event is triggered properly if multiple views are hidden at the same time', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor1: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			canToggleVisibility: true
		};
		const viewDescriptor2: IViewDescriptor = {
			id: 'view2',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 2', 'Test View 2'),
			canToggleVisibility: true
		};
		const viewDescriptor3: IViewDescriptor = {
			id: 'view3',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 3', 'Test View 3'),
			canToggleVisibility: true
		};

		ViewsRegistry.registerViews([viewDescriptor1, viewDescriptor2, viewDescriptor3], container);

		const remomveEvent = sinon.spy();
		disposableStore.add(testObject.onDidRemoveVisibleViewDescriptors(remomveEvent));

		const addEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(addEvent));

		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{
			id: viewDescriptor1.id,
			isHidden: false,
			order: undefined
		}, {
			id: viewDescriptor2.id,
			isHidden: true,
			order: undefined
		}, {
			id: viewDescriptor3.id,
			isHidden: true,
			order: undefined
		}]), StorageScope.PROFILE, StorageTarget.USER);

		assert.ok(!addEvent.called, 'add event should not be called');
		assert.ok(remomveEvent.calledOnce, 'remove event should be called');
		assert.deepStrictEqual(remomveEvent.args[0][0], [{
			viewDescriptor: viewDescriptor3,
			index: 2
		}, {
			viewDescriptor: viewDescriptor2,
			index: 1
		}]);
		assert.strictEqual(target.elements.length, 1);
		assert.strictEqual(target.elements[0].id, viewDescriptor1.id);
	}));

	test('add event is triggered properly if multiple views are hidden at the same time', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor1: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			canToggleVisibility: true
		};
		const viewDescriptor2: IViewDescriptor = {
			id: 'view2',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 2', 'Test View 2'),
			canToggleVisibility: true
		};
		const viewDescriptor3: IViewDescriptor = {
			id: 'view3',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 3', 'Test View 3'),
			canToggleVisibility: true
		};

		ViewsRegistry.registerViews([viewDescriptor1, viewDescriptor2, viewDescriptor3], container);
		testObject.setVisible(viewDescriptor1.id, false);
		testObject.setVisible(viewDescriptor3.id, false);

		const removeEvent = sinon.spy();
		disposableStore.add(testObject.onDidRemoveVisibleViewDescriptors(removeEvent));

		const addEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(addEvent));

		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{
			id: viewDescriptor1.id,
			isHidden: false,
			order: undefined
		}, {
			id: viewDescriptor2.id,
			isHidden: false,
			order: undefined
		}, {
			id: viewDescriptor3.id,
			isHidden: false,
			order: undefined
		}]), StorageScope.PROFILE, StorageTarget.USER);

		assert.ok(!removeEvent.called, 'remove event should not be called');

		assert.ok(addEvent.calledOnce, 'add event should be called once');
		assert.deepStrictEqual(addEvent.args[0][0], [{
			viewDescriptor: viewDescriptor1,
			index: 0,
			collapsed: false,
			size: undefined
		}, {
			viewDescriptor: viewDescriptor3,
			index: 2,
			collapsed: false,
			size: undefined
		}]);

		assert.strictEqual(target.elements.length, 3);
		assert.strictEqual(target.elements[0].id, viewDescriptor1.id);
		assert.strictEqual(target.elements[1].id, viewDescriptor2.id);
		assert.strictEqual(target.elements[2].id, viewDescriptor3.id);
	}));

	test('add and remove events are triggered properly if multiple views are hidden and added at the same time', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		const viewDescriptor1: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			canToggleVisibility: true
		};
		const viewDescriptor2: IViewDescriptor = {
			id: 'view2',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 2', 'Test View 2'),
			canToggleVisibility: true
		};
		const viewDescriptor3: IViewDescriptor = {
			id: 'view3',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 3', 'Test View 3'),
			canToggleVisibility: true
		};
		const viewDescriptor4: IViewDescriptor = {
			id: 'view4',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 4', 'Test View 4'),
			canToggleVisibility: true
		};

		ViewsRegistry.registerViews([viewDescriptor1, viewDescriptor2, viewDescriptor3, viewDescriptor4], container);
		testObject.setVisible(viewDescriptor1.id, false);

		const removeEvent = sinon.spy();
		disposableStore.add(testObject.onDidRemoveVisibleViewDescriptors(removeEvent));

		const addEvent = sinon.spy();
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(addEvent));

		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{
			id: viewDescriptor1.id,
			isHidden: false,
			order: undefined
		}, {
			id: viewDescriptor2.id,
			isHidden: true,
			order: undefined
		}, {
			id: viewDescriptor3.id,
			isHidden: false,
			order: undefined
		}, {
			id: viewDescriptor4.id,
			isHidden: true,
			order: undefined
		}]), StorageScope.PROFILE, StorageTarget.USER);

		assert.ok(removeEvent.calledOnce, 'remove event should be called once');
		assert.deepStrictEqual(removeEvent.args[0][0], [{
			viewDescriptor: viewDescriptor4,
			index: 2
		}, {
			viewDescriptor: viewDescriptor2,
			index: 0
		}]);

		assert.ok(addEvent.calledOnce, 'add event should be called once');
		assert.deepStrictEqual(addEvent.args[0][0], [{
			viewDescriptor: viewDescriptor1,
			index: 0,
			collapsed: false,
			size: undefined
		}]);
		assert.strictEqual(target.elements.length, 2);
		assert.strictEqual(target.elements[0].id, viewDescriptor1.id);
		assert.strictEqual(target.elements[1].id, viewDescriptor3.id);
	}));

	test('newly added view descriptor is hidden if it was toggled hidden in storage before adding', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const viewDescriptor: IViewDescriptor = {
			id: 'view1',
			ctorDescriptor: null!,
			name: nls.localize2('Test View 1', 'Test View 1'),
			canToggleVisibility: true
		};
		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{
			id: viewDescriptor.id,
			isHidden: false,
			order: undefined
		}]), StorageScope.PROFILE, StorageTarget.USER);

		const testObject = viewDescriptorService.getViewContainerModel(container);

		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{
			id: viewDescriptor.id,
			isHidden: true,
			order: undefined
		}]), StorageScope.PROFILE, StorageTarget.USER);

		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.strictEqual(testObject.isVisible(viewDescriptor.id), false);
		assert.strictEqual(testObject.activeViewDescriptors[0].id, viewDescriptor.id);
		assert.strictEqual(testObject.visibleViewDescriptors.length, 0);
	}));

	function registerViews(...ids: string[]): IViewDescriptor[] {
		const viewDescriptors: IViewDescriptor[] = ids.map((id, order) => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), order, canToggleVisibility: true, when: id === 'inactive' ? ContextKeyExpr.equals('showInactive', true) : undefined }));
		ViewsRegistry.registerViews(viewDescriptors, container);
		return viewDescriptors;
	}

	test('hiding a view that is not active, as its when clause is not satisfied, removes no other view, and stores that it is hidden', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		contextKeyService.createKey<boolean>('showInactive', false);
		registerViews('view1', 'inactive', 'view3');

		testObject.setVisible('inactive', false);

		assert.deepStrictEqual({ shown: target.elements.map(({ id }) => id), stored: JSON.parse(storageService.get(getViewsStateStorageId('test.state'), StorageScope.PROFILE)!) }, {
			shown: ['view1', 'view3'],
			stored: [{ id: 'view1', isHidden: false }, { id: 'inactive', isHidden: true }, { id: 'view3', isHidden: false }],
		});
	});

	test('a window that gets its own state of the views applies it, also the order of the views, their collapsed state and their sizes, and stores what changes there rather than for the profile and the workspace, and applies the state of the profile and the workspace again, also the order that another window stored meanwhile, as it gives up its own', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		let changes = 0;
		disposableStore.add(testObject.onDidChangeVisibleViewDescriptorStates(() => changes++));
		registerViews('view1', 'view2', 'view3');
		const state = () => ({ shown: target.elements.map(({ id }) => id), views: testObject.visibleViewDescriptors.map(({ id }) => ({ id, collapsed: testObject.isCollapsed(id), size: testObject.getSize(id) })), changes });
		const stored = () => ({ profile: storageService.get(getViewsStateStorageId('test.state'), StorageScope.PROFILE), workspace: storageService.get('test.state', StorageScope.WORKSPACE) });
		const shared = stored();

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({
			test: {
				global: [{ id: 'view1', isHidden: true, order: 2 }, { id: 'view2', isHidden: false, order: 1 }, { id: 'view3', isHidden: false, order: 0 }],
				workspace: { view1: { collapsed: false, isHidden: false }, view2: { collapsed: true, isHidden: false, size: 50 }, view3: { collapsed: false, isHidden: false, size: 100 } },
			}
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const own = state();
		testObject.setVisible('view1', true);
		const shown = { ...state(), own: JSON.parse(storageService.get(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE)!).test.global, sharedUnchanged: equals(stored(), shared) };
		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{ id: 'view1', isHidden: false, order: 0 }, { id: 'view2', isHidden: false, order: 1 }, { id: 'view3', isHidden: false, order: 2 }]), StorageScope.PROFILE, StorageTarget.USER);
		const otherWindow = state();
		storageService.remove(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE);

		assert.deepStrictEqual({ own, shown, otherWindow, sharedAgain: state() }, {
			own: { shown: ['view3', 'view2'], views: [{ id: 'view3', collapsed: false, size: 100 }, { id: 'view2', collapsed: true, size: 50 }], changes: 1 },
			shown: {
				shown: ['view3', 'view2', 'view1'], views: [{ id: 'view3', collapsed: false, size: 100 }, { id: 'view2', collapsed: true, size: 50 }, { id: 'view1', collapsed: false, size: undefined }], changes: 1,
				own: [{ id: 'view1', isHidden: false, order: 2 }, { id: 'view2', isHidden: false, order: 1 }, { id: 'view3', isHidden: false, order: 0 }],
				sharedUnchanged: true,
			},
			otherWindow: { shown: ['view3', 'view2', 'view1'], views: [{ id: 'view3', collapsed: false, size: 100 }, { id: 'view2', collapsed: true, size: 50 }, { id: 'view1', collapsed: false, size: undefined }], changes: 1 },
			sharedAgain: { shown: ['view1', 'view2', 'view3'], views: [{ id: 'view1', collapsed: false, size: undefined }, { id: 'view2', collapsed: false, size: undefined }, { id: 'view3', collapsed: false, size: undefined }], changes: 2 },
		});
	});

	test('a view container that the window\'s own state of the views does not have keeps the state that the window shared, and starts from it as it stores its state', () => {
		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{ id: 'view1', isHidden: false, order: 1 }, { id: 'view2', isHidden: false, order: 0 }]), StorageScope.PROFILE, StorageTarget.USER);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const target = disposableStore.add(new ViewDescriptorSequence(testObject));
		registerViews('view1', 'view2');
		const profile = storageService.get(getViewsStateStorageId('test.state'), StorageScope.PROFILE);
		const other = { global: [], workspace: {} };

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ other }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const withoutOwn = target.elements.map(({ id }) => id);
		// Collapsing a view stores only what the workspace stores, so the visibility and the order of the views are those that the window shared
		testObject.setCollapsed('view1', true);
		const collapsed = JSON.parse(storageService.get(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE)!);
		// Hiding a view then stores that it is hidden into the window's own state
		testObject.setVisible('view1', false);

		assert.deepStrictEqual({
			withoutOwn,
			collapsed,
			hidden: { shown: target.elements.map(({ id }) => id), global: JSON.parse(storageService.get(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE)!).test.global },
			profileUnchanged: storageService.get(getViewsStateStorageId('test.state'), StorageScope.PROFILE) === profile,
		}, {
			withoutOwn: ['view2', 'view1'],
			collapsed: {
				other,
				test: {
					global: [{ id: 'view1', isHidden: false, order: 1 }, { id: 'view2', isHidden: false, order: 0 }],
					workspace: { view1: { collapsed: true, isHidden: true }, view2: { collapsed: false, isHidden: true } },
				},
			},
			hidden: { shown: ['view2'], global: [{ id: 'view1', isHidden: true, order: 1 }, { id: 'view2', isHidden: false, order: 0 }] },
			profileUnchanged: true,
		});
	});

	test('views that show as the window\'s own state of the views applies show at their index in the new order, so that a view pane container that adds their panes shows them in it', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		// The panes as a view pane container adds and removes them, without sorting them
		const panes: string[] = [];
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(added => added.forEach(({ viewDescriptor, index }) => panes.splice(index, 0, viewDescriptor.id))));
		disposableStore.add(testObject.onDidRemoveVisibleViewDescriptors(removed => removed.sort((a, b) => b.index - a.index).forEach(({ index }) => panes.splice(index, 1))));
		registerViews('a', 'b', 'c', 'd', 'e');

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: ['a', 'b', 'c', 'd'].map(id => ({ id, isHidden: true })), workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const hidden = [...panes];
		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: ['c', 'd', 'a', 'b', 'e'].map((id, order) => ({ id, isHidden: false, order })), workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);

		assert.deepStrictEqual({ hidden, shown: panes }, { hidden: ['e'], shown: ['c', 'd', 'a', 'b', 'e'] });
	});

	test('a view that the state of the views does not have, as it was registered after the state was stored, gets the state that the window shares as it is registered and as the window\'s own state applies, and else its defaults', () => {
		// The profile has a view hidden, and the window has its own state of the views as they are registered, which does not have them
		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{ id: 'shared', isHidden: true }]), StorageScope.PROFILE, StorageTarget.USER);
		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		ViewsRegistry.registerViews(['shown', 'shared', 'hiddenByDefault'].map((id, order) => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), order, canToggleVisibility: true, hideByDefault: id === 'hiddenByDefault' })), container);
		const shown = () => testObject.visibleViewDescriptors.map(({ id }) => id);
		const registered = shown();
		testObject.setVisible('hiddenByDefault', true);
		const changed = shown();

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [{ id: 'shown', isHidden: false }], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const switched = shown();
		storageService.remove(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE);

		assert.deepStrictEqual({ registered, changed, switched, shared: shown() }, {
			registered: ['shown'],
			changed: ['shown', 'hiddenByDefault'],
			switched: ['shown'],
			shared: ['shown'],
		});
	});

	test('a view per workspace whose state the workspace never stored, as the window had its own state of the views, gets its default visibility as the window shares the state again, rather than the one of its own state', () => {
		// Another window of the profile stored the view, which is per workspace, only for the profile, and the window has its own state as it is registered
		storageService.store(getViewsStateStorageId('test.state'), JSON.stringify([{ id: 'workspaceView', isHidden: false }]), StorageScope.PROFILE, StorageTarget.USER);
		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		ViewsRegistry.registerViews([{ id: 'workspaceView', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canToggleVisibility: true, workspace: true }], container);
		const shown = () => testObject.visibleViewDescriptors.map(({ id }) => id);
		testObject.setVisible('workspaceView', false);
		const hidden = shown();

		storageService.remove(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE);

		assert.deepStrictEqual({ hidden, shared: shown() }, { hidden: [], shared: ['workspaceView'] });
	});

	test('the collapsed state that a view gets as the window\'s own state of the views applies stays, also when a view pane container restores another one for it as other views show, as for a view that it merged', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		registerViews('view1', 'view2', 'view3');
		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [{ id: 'view3', isHidden: true }], workspace: { view1: { collapsed: true, isHidden: false } } } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		disposableStore.add(testObject.onDidAddVisibleViewDescriptors(() => testObject.setCollapsed('view1', true)));

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [{ id: 'view3', isHidden: false }], workspace: { view1: { collapsed: false, isHidden: false } } } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);

		assert.deepStrictEqual({ shown: testObject.visibleViewDescriptors.map(({ id }) => id), collapsed: testObject.isCollapsed('view1') }, { shown: ['view1', 'view2', 'view3'], collapsed: false });
	});

	test('a view container that shows views of other view containers takes its title from the first of them, also as their order applies', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		// eslint-disable-next-line local/code-no-any-casts
		const source = ViewContainerRegistry.registerViewContainer({ id: 'source', title: nls.localize2('source', 'source'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		disposableStore.add(toDisposable(() => {
			ViewsRegistry.deregisterViews(ViewsRegistry.getViews(source), source);
			ViewContainerRegistry.deregisterViewContainer(source);
		}));
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map((id, order) => ({ id, ctorDescriptor: null!, name: { value: id, original: id }, order, canMoveView: true }));
		ViewsRegistry.registerViews(viewDescriptors, source);
		viewDescriptorService.moveViewsToContainer(viewDescriptors, container);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const before = testObject.title;

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [{ id: 'view1', isHidden: false, order: 1 }, { id: 'view2', isHidden: false, order: 0 }], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);

		assert.deepStrictEqual({ before, after: testObject.title }, { before: 'view1', after: 'view2' });
	});

	test('views that have no order get the order in which they were registered again as a state of the views applies that does not order them', () => {
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		ViewsRegistry.registerViews(['view1', 'view2'].map(id => ({ id, ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View') })), container);
		const shown = () => testObject.visibleViewDescriptors.map(({ id }) => id);

		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [{ id: 'view1', isHidden: false, order: 1 }, { id: 'view2', isHidden: false, order: 0 }], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const reversed = shown();
		storageService.remove(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE);

		assert.deepStrictEqual({ reversed, shared: shown() }, { reversed: ['view2', 'view1'], shared: ['view1', 'view2'] });
	});

	test('a view that is not registered as a state of the views applies gets the state that it has there once it is registered again, and its defaults when it does not have it, not the state of the layout that was active', () => {
		// The window has its own state of the views as the view is registered and hidden, which the profile and the workspace then do not have
		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		// eslint-disable-next-line local/code-no-any-casts
		container = ViewContainerRegistry.registerViewContainer({ id: 'test', title: nls.localize2('test', 'test'), ctorDescriptor: new SyncDescriptor(<any>{}) }, ViewContainerLocation.Sidebar);
		const testObject = viewDescriptorService.getViewContainerModel(container);
		const viewDescriptor: IViewDescriptor = { id: 'extension', ctorDescriptor: null!, name: nls.localize2('Test View', 'Test View'), canToggleVisibility: true };
		const shown = () => testObject.visibleViewDescriptors.map(({ id }) => id);
		ViewsRegistry.registerViews([viewDescriptor], container);
		testObject.setVisible('extension', false);
		ViewsRegistry.deregisterViews([viewDescriptor], container);

		storageService.remove(WINDOW_VIEW_STATES_STORAGE_KEY, StorageScope.WORKSPACE);
		ViewsRegistry.registerViews([viewDescriptor], container);
		const defaults = shown();
		ViewsRegistry.deregisterViews([viewDescriptor], container);
		storageService.store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({ test: { global: [{ id: 'extension', isHidden: true }], workspace: {} } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		ViewsRegistry.registerViews([viewDescriptor], container);

		assert.deepStrictEqual({ defaults, stored: shown() }, { defaults: ['extension'], stored: [] });
	});

	test('the window\'s own state of the views is parsed once while it does not change, as all view containers read it whenever one of them stores its state', () => {
		const value = JSON.stringify({ test: { global: [{ id: 'view1', isHidden: true }], workspace: {} } });
		const viewStates = parseWindowViewStates(value);
		const parsedOnce = parseWindowViewStates(value) === viewStates;
		const changed = parseWindowViewStates(JSON.stringify({}));

		assert.deepStrictEqual({ parsedOnce, viewStates, changed }, { parsedOnce: true, viewStates: { test: { global: [{ id: 'view1', isHidden: true }], workspace: {} } }, changed: {} });
	});

});
