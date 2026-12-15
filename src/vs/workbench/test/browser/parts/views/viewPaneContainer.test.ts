/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { $, append, Dimension } from '../../../../../base/browser/dom.js';
import { PaneView } from '../../../../../base/browser/ui/splitview/paneview.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { IViewPaneOptions, ViewPane } from '../../../../browser/parts/views/viewPane.js';
import { IAddedViewDescriptorRef, IViewContainerModel, IViewDescriptor, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IConstructorSignature } from '../../../../../platform/instantiation/common/instantiation.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { ActivityService } from '../../../../services/activity/browser/activityService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Position } from '../../../../services/layout/browser/layoutService.js';
import { TestLayoutService, workbenchInstantiationService } from '../../workbenchTestServices.js';

suite('ViewPaneContainer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('side bars use the full content height while panel bottom spacing remains unchanged', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const layoutService = new class extends TestLayoutService {
			compact = false;
			spacing = 4;
			floating = true;
			position = Position.BOTTOM;
			override isModernUICompact() { return this.compact; }
			override getPanelSpacing() { return this.spacing; }
			override isFloatingPanelsEnabled() { return this.floating; }
			override getPanelPosition() { return this.position; }
		}();
		instantiationService.stub(IWorkbenchLayoutService, layoutService);
		const viewContainer: ViewContainer = {
			id: 'test.viewPaneContainer',
			title: { value: 'Test', original: 'Test' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		};
		const model = new class extends mock<IViewContainerModel>() {
			override readonly visibleViewDescriptors = [];
			override readonly onDidAddVisibleViewDescriptors = Event.None;
			override readonly onDidRemoveVisibleViewDescriptors = Event.None;
			override readonly onDidChangeVisibleViewDescriptorStates = Event.None;
			override readonly onDidChangeActiveViewDescriptors = Event.None;
			override setSizes() { }
		}();
		let location = ViewContainerLocation.Sidebar;
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override getViewContainerById() { return viewContainer; }
			override getViewContainerModel() { return model; }
			override getViewContainerLocation() { return location; }
			override canMoveViews() { return false; }
			override readonly onDidChangeContainerLocation = Event.None;
		}());
		const element = append(mainWindow.document.body, $('.view-pane-container-test'));
		store.add(toDisposable(() => element.remove()));
		const container = store.add(instantiationService.createInstance(ViewPaneContainer, viewContainer.id, { mergeViewWithContainerWhenSingleView: false }));
		container.create(element);
		await instantiationService.get(IExtensionService).whenInstalledExtensionsRegistered();
		const childLayout = spy(PaneView.prototype, 'layout');
		store.add(toDisposable(() => childLayout.restore()));

		for (const sideBarLocation of [ViewContainerLocation.Sidebar, ViewContainerLocation.AuxiliaryBar]) {
			location = sideBarLocation;
			for (const compact of [false, true]) {
				layoutService.compact = compact;
				for (const spacing of [0, 4, 16]) {
					layoutService.spacing = spacing;
					container.layout(new Dimension(300, 600));
				}
			}
		}
		layoutService.compact = false;
		location = ViewContainerLocation.Panel;
		container.layout(new Dimension(300, 600));
		layoutService.compact = true;
		container.layout(new Dimension(300, 600));
		layoutService.compact = false;
		layoutService.position = Position.TOP;
		container.layout(new Dimension(300, 600));
		layoutService.floating = false;
		container.layout(new Dimension(300, 600));
		location = ViewContainerLocation.Sidebar;
		container.layout(new Dimension(300, 600));
		layoutService.floating = true;
		container.layout(new Dimension(300, 0));

		assert.deepStrictEqual(childLayout.args, [
			[600, 300], [600, 300], [600, 300],
			[600, 300], [600, 300], [600, 300],
			[600, 300], [600, 300], [600, 300],
			[600, 300], [600, 300], [600, 300],
			[595, 300], [599, 300], [599, 300], [600, 300], [600, 300], [0, 300],
		]);
	});

	test('a view shows the title badge the activity service shows for it after its title and description, and reads it with its header', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const viewContainer: ViewContainer = {
			id: 'test.viewPaneContainer',
			title: { value: 'Test', original: 'Test' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		};
		const model = new class extends mock<IViewContainerModel>() {
			override readonly title = 'Test';
			override readonly onDidChangeContainerInfo = Event.None;
		}();
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override getViewContainerByViewId() { return viewContainer; }
			override getDefaultContainerById() { return viewContainer; }
			override getViewDescriptorById() { return null; }
			override getViewContainerModel() { return model; }
			override getViewLocationById() { return ViewContainerLocation.Sidebar; }
			override readonly onDidChangeLocation = Event.None;
		}());
		const activityService = store.add(instantiationService.createInstance(ActivityService));
		instantiationService.stub(IActivityService, activityService);
		class TestViewPane extends ViewPane {
			setDescription(description: string) { this.updateTitleDescription(description); }
			setTitle(title: string) { this.updateTitle(title); }
		}
		const pane = store.add(instantiationService.createInstance(TestViewPane as IConstructorSignature<TestViewPane, [IViewPaneOptions]>, { id: 'test.view', title: 'vscode' }));
		pane.render();
		const header = pane.element.querySelector('.pane-header')!;
		const state = () => ({
			badge: header.querySelector('.view-title-badge-container:not(.hidden)')?.textContent ?? null,
			icon: !!header.querySelector('.view-title-badge-icon.codicon-worktree'),
			ariaHeaderLabel: pane.ariaHeaderLabel,
			headerAria: header.getAttribute('aria-label'),
		});
		const badge = { icon: Codicon.worktree, label: 'fix', tooltip: 'tooltip', ariaLabel: 'Folder Location, fix' };

		const before = state();
		const shown = activityService.showViewTitleBadge('test.view', badge);
		const withBadge = state();
		const otherView = activityService.showViewTitleBadge('other.view', { ...badge, label: 'other' });
		const afterOtherView = state();
		pane.setDescription('description');
		const order = [...header.querySelectorAll('.title, .description, .view-title-badge-container')].map(e => e.className.split(' ')[0]);
		const withDescription = state();
		const title = header.querySelector('.title')!;
		title.setAttribute('aria-label', pane.ariaHeaderLabel);
		pane.setTitle('renamed');
		const renamed = { header: pane.ariaHeaderLabel, title: title.getAttribute('aria-label') };
		shown.dispose();
		otherView.dispose();

		assert.deepStrictEqual({ order, renamed, states: [before, withBadge, afterOtherView, withDescription, state()] }, {
			order: ['title', 'description', 'view-title-badge-container'],
			renamed: { header: 'renamed - description Section, Folder Location, fix', title: 'renamed - description Section, Folder Location, fix' },
			states: [
				{ badge: null, icon: false, ariaHeaderLabel: 'vscode Section', headerAria: 'vscode Section' },
				{ badge: 'fix', icon: true, ariaHeaderLabel: 'vscode Section, Folder Location, fix', headerAria: 'vscode Section, Folder Location, fix' },
				{ badge: 'fix', icon: true, ariaHeaderLabel: 'vscode Section, Folder Location, fix', headerAria: 'vscode Section, Folder Location, fix' },
				{ badge: 'fix', icon: true, ariaHeaderLabel: 'vscode - description Section, Folder Location, fix', headerAria: 'vscode - description Section, Folder Location, fix' },
				{ badge: null, icon: false, ariaHeaderLabel: 'renamed - description Section', headerAria: 'renamed - description Section' },
			]
		});
	});

	test('the panes follow the order, the collapsed state and the sizes that the views get from their stored state, such as when the window switches named layouts', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const viewContainer: ViewContainer = {
			id: 'test.viewPaneContainer',
			title: { value: 'Test', original: 'Test' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		};
		class TestViewPane extends ViewPane { }
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2', 'view3'].map(id => ({ id, name: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true }));
		let visibleViewDescriptors = viewDescriptors;
		const collapsed = new Set<string>();
		const sizes = new Map<string, number>();
		const onDidChangeVisibleViewDescriptorStates = store.add(new Emitter<void>());
		const model = new class extends mock<IViewContainerModel>() {
			override readonly title = 'Test';
			override get visibleViewDescriptors() { return visibleViewDescriptors; }
			override readonly onDidAddVisibleViewDescriptors = Event.None;
			override readonly onDidRemoveVisibleViewDescriptors = Event.None;
			override readonly onDidChangeVisibleViewDescriptorStates = onDidChangeVisibleViewDescriptorStates.event;
			override readonly onDidChangeActiveViewDescriptors = Event.None;
			override readonly onDidChangeContainerInfo = Event.None;
			override isCollapsed(id: string) { return collapsed.has(id); }
			override getSize(id: string) { return sizes.get(id); }
			override setCollapsed() { }
			override setSizes() { }
		}();
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override getViewContainerById() { return viewContainer; }
			override getViewContainerByViewId() { return viewContainer; }
			override getDefaultContainerById() { return viewContainer; }
			override getViewDescriptorById(id: string) { return viewDescriptors.find(viewDescriptor => viewDescriptor.id === id) ?? null; }
			override getViewContainerModel() { return model; }
			override getViewContainerLocation() { return ViewContainerLocation.Sidebar; }
			override getViewLocationById() { return ViewContainerLocation.Sidebar; }
			override canMoveViews() { return false; }
			override readonly onDidChangeContainerLocation = Event.None;
			override readonly onDidChangeLocation = Event.None;
		}());
		const element = append(mainWindow.document.body, $('.view-pane-container-test'));
		store.add(toDisposable(() => element.remove()));
		const container = store.add(instantiationService.createInstance(ViewPaneContainer, viewContainer.id, { mergeViewWithContainerWhenSingleView: false }));
		container.create(element);
		container.layout(new Dimension(300, 600));
		const state = () => container.panes.map(pane => ({ id: pane.id, expanded: pane.isExpanded(), size: container.getPaneSize(pane) }));
		const before = state();

		visibleViewDescriptors = [viewDescriptors[2], viewDescriptors[0], viewDescriptors[1]];
		collapsed.add('view1');
		// With the header of the collapsed view, the sizes fill the container
		sizes.set('view3', 300).set('view2', 278);
		onDidChangeVisibleViewDescriptorStates.fire();

		assert.deepStrictEqual({ before: before.map(({ id, expanded }) => ({ id, expanded })), after: state() }, {
			before: [{ id: 'view1', expanded: true }, { id: 'view2', expanded: true }, { id: 'view3', expanded: true }],
			after: [{ id: 'view3', expanded: true, size: 300 }, { id: 'view1', expanded: false, size: 22 }, { id: 'view2', expanded: true, size: 278 }],
		});
	});

	test('a single pane that merges with the view pane container stays expanded as its view gets collapsed from its stored state, and gets the collapsed state of its view as other views show', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const viewContainer: ViewContainer = {
			id: 'test.viewPaneContainer',
			title: { value: 'Test', original: 'Test' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		};
		class TestViewPane extends ViewPane { }
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2'].map(id => ({ id, name: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true }));
		let visibleViewDescriptors = [viewDescriptors[0]];
		const collapsed = new Set<string>(['view1']);
		const onDidAddVisibleViewDescriptors = store.add(new Emitter<IAddedViewDescriptorRef[]>());
		const onDidChangeVisibleViewDescriptorStates = store.add(new Emitter<void>());
		const model = new class extends mock<IViewContainerModel>() {
			override readonly title = 'Test';
			override get visibleViewDescriptors() { return visibleViewDescriptors; }
			override readonly onDidAddVisibleViewDescriptors = onDidAddVisibleViewDescriptors.event;
			override readonly onDidRemoveVisibleViewDescriptors = Event.None;
			override readonly onDidChangeVisibleViewDescriptorStates = onDidChangeVisibleViewDescriptorStates.event;
			override readonly onDidChangeActiveViewDescriptors = Event.None;
			override readonly onDidChangeContainerInfo = Event.None;
			override isCollapsed(id: string) { return collapsed.has(id); }
			override getSize() { return undefined; }
			override setCollapsed() { }
			override setSizes() { }
		}();
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override getViewContainerById() { return viewContainer; }
			override getViewContainerByViewId() { return viewContainer; }
			override getDefaultContainerById() { return viewContainer; }
			override getViewDescriptorById(id: string) { return viewDescriptors.find(viewDescriptor => viewDescriptor.id === id) ?? null; }
			override getViewContainerModel() { return model; }
			override getViewContainerLocation() { return ViewContainerLocation.Sidebar; }
			override getViewLocationById() { return ViewContainerLocation.Sidebar; }
			override canMoveViews() { return false; }
			override readonly onDidChangeContainerLocation = Event.None;
			override readonly onDidChangeLocation = Event.None;
		}());
		const element = append(mainWindow.document.body, $('.view-pane-container-test'));
		store.add(toDisposable(() => element.remove()));
		const container = store.add(instantiationService.createInstance(ViewPaneContainer, viewContainer.id, { mergeViewWithContainerWhenSingleView: true }));
		container.create(element);
		await instantiationService.get(IExtensionService).whenInstalledExtensionsRegistered();
		container.layout(new Dimension(300, 600));
		const state = () => container.panes.map(pane => ({ id: pane.id, expanded: pane.isExpanded(), header: pane.headerVisible }));

		// The window switches to a layout in which the single view is collapsed, and then to one in which another view shows and it is not
		onDidChangeVisibleViewDescriptorStates.fire();
		const merged = state();
		visibleViewDescriptors = viewDescriptors;
		collapsed.clear();
		onDidAddVisibleViewDescriptors.fire([{ viewDescriptor: viewDescriptors[1], index: 1, collapsed: false }]);
		onDidChangeVisibleViewDescriptorStates.fire();

		assert.deepStrictEqual({ merged, shown: state() }, {
			merged: [{ id: 'view1', expanded: true, header: false }],
			shown: [{ id: 'view1', expanded: true, header: true }, { id: 'view2', expanded: true, header: true }],
		});
	});
});
