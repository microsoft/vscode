/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { $, addDisposableListener, append, Dimension, getActiveElement, isHTMLElement, isShadowRoot } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Pane, PaneView } from '../../../../../base/browser/ui/splitview/paneview.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Action, toAction } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { KeyCodeChord } from '../../../../../base/common/keybindings.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { OS } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenu, IMenuChangeEvent, IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { FilterWidget } from '../../../../browser/parts/views/viewFilter.js';
import { ViewContainerMenuActions } from '../../../../browser/parts/views/viewMenuActions.js';
import { ViewPaneContainer, ViewsSubMenu } from '../../../../browser/parts/views/viewPaneContainer.js';
import { FilterViewPaneContainer } from '../../../../browser/parts/views/viewsViewlet.js';
import { IViewPaneOptions, ViewPane, ViewPaneShowActions } from '../../../../browser/parts/views/viewPane.js';
import { IAddedViewDescriptorRef, IViewContainerModel, IViewContainersRegistry, IViewDescriptor, IViewDescriptorService, IViewsRegistry, Extensions as ViewExtensions, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IConstructorSignature } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { ActivityService } from '../../../../services/activity/browser/activityService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Position } from '../../../../services/layout/browser/layoutService.js';
import { ViewDescriptorService } from '../../../../services/views/browser/viewDescriptorService.js';
import { WINDOW_VIEW_STATES_STORAGE_KEY } from '../../../../services/views/common/viewContainerModel.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { TestLayoutService, TestMenuService, TestViewsService, workbenchInstantiationService } from '../../workbenchTestServices.js';

suite('ViewPaneContainer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('view header menus escape pane clipping without changing keyboard handling', async () => {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ 'workbench.view.alwaysShowHeaderActions': false }),
		}, store);
		const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, contextKeyService);
		const viewContainer: ViewContainer = {
			id: 'test.clippedViewPaneContainer',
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
		const submenu = new SubmenuItemAction({ title: 'Filter', submenu: MenuId.for('test.clippedViewPaneSubmenu') }, undefined, [
			store.add(new Action('test.filterEntry', 'Show all entries in the current view')),
		]);
		const secondary = instantiationService.createInstance(MenuItemAction, { id: 'test.secondary', title: 'Show more information about the current view' }, undefined, undefined, undefined, undefined);
		instantiationService.stub(IMenuService, new class extends TestMenuService {
			override createMenu(id: MenuId, contextKeyService: IContextKeyService) {
				const menu = super.createMenu(id, contextKeyService);
				if (id === MenuId.ViewTitle) {
					menu.getActions = () => [['navigation', [submenu]], ['secondary', [secondary]]];
				}
				return menu;
			}
		}());

		const clippedPane = append(mainWindow.document.body, $('.clipped-view-pane-test'));
		store.add(toDisposable(() => clippedPane.remove()));
		Object.assign(clippedPane.style, { position: 'fixed', left: '10px', top: '10px', width: '180px', height: '240px', clipPath: 'inset(0 round 8px)' });
		class TestViewPane extends ViewPane { }
		const pane = store.add(instantiationService.createInstance(TestViewPane as IConstructorSignature<TestViewPane, [IViewPaneOptions]>, { id: 'test.clippedView', title: 'Test', showActions: ViewPaneShowActions.Always }));
		const otherPane = store.add(instantiationService.createInstance(TestViewPane as IConstructorSignature<TestViewPane, [IViewPaneOptions]>, { id: 'test.otherView', title: 'Other' }));
		pane.render();
		otherPane.render();
		pane.setVisible(true);
		otherPane.setVisible(true);
		const paneView = store.add(new PaneView(clippedPane));
		paneView.addPane(pane, 120);
		paneView.addPane(otherPane, 120);
		paneView.layout(240, 180);
		const contextView = instantiationService.get(IContextViewService);
		store.add(toDisposable(() => contextView.hideContextView()));
		const binding = new USLayoutResolvedKeybinding([new KeyCodeChord(false, false, false, false, KeyCode.F1)], OS);
		const commandId = 'test.viewShortcut';
		const when = ContextKeyExpr.equals('view', pane.id);
		const resolver = new KeybindingResolver([new ResolvedKeybindingItem(binding, commandId, undefined, when, true, null, false)], [], () => { });
		const runShortcut = spy();
		store.add(addDisposableListener(mainWindow, 'keydown', event => {
			if (event.key === 'F1' && isHTMLElement(event.target)) {
				const result = resolver.resolve(contextKeyService.getContext(event.target), [], 'F1');
				if (result.kind === ResultKind.KbFound && result.commandId === commandId) {
					runShortcut();
				}
			}
		}));
		const paneBlur = spy();
		store.add(pane.onDidBlur(paneBlur));

		const results = [];
		const header = pane.element.querySelector<HTMLElement>('.pane-header')!;
		const otherHeader = otherPane.element.querySelector<HTMLElement>('.pane-header')!;
		const otherHeaderRect = otherHeader.getBoundingClientRect();
		const outsideX = otherHeaderRect.left + 20;
		const outsideY = otherHeaderRect.top + otherHeaderRect.height / 2;
		assert.ok(otherHeader.contains(mainWindow.document.elementFromPoint(outsideX, outsideY)));
		const underlyingMouseUp = spy();
		const underlyingContextMenu = spy();
		store.add(addDisposableListener(otherHeader, 'mouseup', underlyingMouseUp));
		store.add(addDisposableListener(otherHeader, 'contextmenu', underlyingContextMenu));
		const triggers = [...header.querySelectorAll<HTMLElement>('.action-label')];
		for (const trigger of triggers) {
			trigger.focus();
			const openMenu = () => trigger.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true, composed: true }));
			openMenu();
			await timeout(0);
			const view = contextView.getContextViewElement();
			const shadowRoot = view.getRootNode();
			assert.ok(isShadowRoot(shadowRoot));
			const rect = view.getBoundingClientRect();
			const hit = mainWindow.document.elementFromPoint(clippedPane.getBoundingClientRect().right + 10, rect.top + rect.height / 2);
			const triggerVisible = trigger.getClientRects().length > 0;
			runShortcut.resetHistory();
			const menuFocus = getActiveElement();
			assert.ok(menuFocus && view.contains(menuFocus));
			menuFocus.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'F1', keyCode: 112, bubbles: true, composed: true }));
			menuFocus.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, composed: true }));
			const focusRestored = getActiveElement() === trigger;
			const escapeClosed = view.getClientRects().length === 0;

			const dispatchOutside = (type: string, button: number, buttons: number) => {
				const outsideTarget = mainWindow.document.elementFromPoint(outsideX, outsideY);
				const target = outsideTarget === shadowRoot.host ? shadowRoot.elementFromPoint(outsideX, outsideY) : outsideTarget;
				target?.dispatchEvent(new mainWindow.MouseEvent(type, { button, buttons, bubbles: true, cancelable: true, composed: true }));
			};
			const outsideClosed = [];
			for (const gesture of ['left', 'contextmenu-before-release', 'contextmenu-after-release']) {
				openMenu();
				const button = gesture === 'left' ? 0 : 2;
				const buttons = gesture === 'left' ? 1 : 2;
				dispatchOutside('pointerdown', button, buttons);
				dispatchOutside('mousedown', button, buttons);
				if (gesture === 'contextmenu-before-release') {
					dispatchOutside('contextmenu', button, buttons);
				}
				dispatchOutside('mouseup', button, 0);
				if (gesture !== 'contextmenu-before-release') {
					dispatchOutside(gesture === 'left' ? 'click' : 'contextmenu', button, 0);
				}
				outsideClosed.push(view.getClientRects().length === 0);
			}
			results.push({ menuBeyondPane: hit === shadowRoot.host, triggerVisible, scopedShortcutRan: runShortcut.calledOnce, focusRestored, escapeClosed, paneBlurred: paneBlur.called, outsideClosed, otherPaneExpanded: otherPane.isExpanded() });
		}
		assert.deepStrictEqual(results, [
			{ menuBeyondPane: true, triggerVisible: true, scopedShortcutRan: true, focusRestored: true, escapeClosed: true, paneBlurred: false, outsideClosed: [true, true, true], otherPaneExpanded: true },
			{ menuBeyondPane: true, triggerVisible: true, scopedShortcutRan: true, focusRestored: true, escapeClosed: true, paneBlurred: false, outsideClosed: [true, true, true], otherPaneExpanded: true },
		]);
		assert.deepStrictEqual([underlyingMouseUp.callCount, underlyingContextMenu.callCount], [0, 0]);
	});

	test('stacked headers keep titles and split actions aligned and clickable below the sash', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const container = append(mainWindow.document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => container.remove()));
		container.style.cssText = 'position: fixed; top: 0; left: 0; width: 200px; height: 120px; z-index: 1000';
		const paneView = store.add(new PaneView(container));
		const runIcon = URI.file('/run.svg');
		const run = instantiationService.createInstance(MenuItemAction, { id: 'run', title: 'Run', icon: { dark: runIcon, light: runIcon, tint: true } }, undefined, undefined, undefined, undefined);
		const stopIcon = URI.file('/stop.png');
		const stop = instantiationService.createInstance(MenuItemAction, { id: 'stop', title: 'Stop', icon: { dark: stopIcon, light: stopIcon } }, undefined, undefined, undefined, undefined);
		const more = toAction({ id: 'more', label: 'More', run: () => { } });
		class TestPane extends Pane {
			protected renderHeader(header: HTMLElement): void {
				append(header, $('h3.title')).textContent = 'Title';
				const bar = this._register(new ActionBar(append(header, $('.actions.show-always')), {
					actionViewItemProvider: action => action === run
						? instantiationService.createInstance(DropdownWithPrimaryActionViewItem, run, more, [], '', undefined)
						: instantiationService.createInstance(MenuEntryActionViewItem, stop, undefined)
				}));
				bar.push([run, stop]);
			}
			protected renderBody(): void { }
			protected layoutBody(): void { }
		}
		const panes = Array.from({ length: 2 }, () => {
			const pane = store.add(new TestPane({ title: 'Title', minimumBodySize: 10 }));
			pane.render();
			pane.style({ headerBorder: 'red', headerBackground: undefined, headerForeground: undefined, leftBorder: undefined, dropBackground: undefined });
			paneView.addPane(pane, 60);
			return pane;
		});
		paneView.layout(120, 200);

		const bounds = (pane: TestPane) => {
			const header = pane.draggableElement!;
			const { top, height } = header.getBoundingClientRect();
			const offsets = Array.from(header.querySelectorAll('.title, .action-label'), child => child.getBoundingClientRect().top - top);
			return { height, offsets };
		};
		const header = panes[1].draggableElement!;
		const firstSeparator = mainWindow.getComputedStyle(panes[0].draggableElement!, '::before');
		const separator = mainWindow.getComputedStyle(header, '::before');
		const bottomRow = header.getBoundingClientRect().bottom - 0.5;
		const hits = Array.from(header.querySelectorAll('.action-label'), label => {
			const { left, width } = label.getBoundingClientRect();
			return mainWindow.document.elementFromPoint(left + width / 2, bottomRow) === label;
		});
		assert.deepStrictEqual({ first: firstSeparator.display, separator: [separator.borderTopWidth, separator.borderTopColor, separator.pointerEvents], hits }, {
			first: 'none', separator: ['1px', 'rgb(255, 0, 0)', 'none'], hits: [true, true, true]
		});
		const expanded = panes.map(bounds);
		panes.forEach(pane => pane.setExpanded(false));
		assert.deepStrictEqual([expanded[1], bounds(panes[1])], [expanded[0], bounds(panes[0])]);
	});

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

	function createViewPane(menuService?: IMenuService) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		if (menuService) {
			instantiationService.stub(IMenuService, menuService);
		}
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
			override getViewContainerLocation() { return ViewContainerLocation.Sidebar; }
			override readonly onDidChangeContainerLocation = Event.None;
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
		instantiationService.stub(IViewsService, new TestViewsService(), 'getActiveViewWithId', (id: string) => id === pane.id ? pane : null);
		return { instantiationService, pane, activityService, viewContainer };
	}

	function createTitleMenu(id: MenuId) {
		const changed = store.add(new Emitter<IMenuChangeEvent>());
		let actions: (MenuItemAction | SubmenuItemAction)[] = [];
		const menu: IMenu = {
			onDidChange: changed.event,
			getActions: () => [[id === MenuId.ViewTitle ? 'navigation' : '', actions]],
			dispose: () => { }
		};
		const service = new class extends TestMenuService {
			override createMenu(menuId: MenuId, context: IContextKeyService) {
				return menuId === id ? menu : super.createMenu(menuId, context);
			}
		}();
		return {
			service,
			set(...items: (MenuItemAction | SubmenuItemAction)[]) {
				actions = items;
				changed.fire({ menu, isStructuralChange: true, isEnablementChange: false, isToggleChange: false });
			}
		};
	}

	test('only renders the latest view actions when its own header shows, while still notifying the merged title', () => {
		const menu = createTitleMenu(MenuId.ViewTitle);
		const { instantiationService, pane } = createViewPane(menu.service);
		const rendered: string[] = [];
		const disposed: string[] = [];
		const titles: string[] = [];
		const action = (title: string) => instantiationService.createInstance(MenuItemAction, { id: 'test.action', title }, undefined, undefined, undefined, undefined);
		pane.createActionViewItem = action => {
			rendered.push(action.label);
			return new class extends ActionViewItem {
				constructor() {
					super(undefined, action, { label: true });
					this._register(toDisposable(() => disposed.push(action.label)));
				}
			}();
		};
		store.add(pane.onDidChangeTitleArea(() => {
			if (!pane.headerVisible) {
				titles.push(pane.menuActions.getPrimaryActions()[0].label);
			}
		}));

		menu.set(action('Before showing'));
		pane.headerVisible = false;
		pane.setVisible(true);
		menu.set(action('Merged'));
		menu.set(action('Unmerged'));
		pane.headerVisible = true;
		pane.headerVisible = true;
		menu.set(action('Live'));
		pane.setVisible(false);
		menu.set(action('Hidden'));
		const disposedWhileHidden = disposed.slice();
		menu.set(action('Shown'));
		pane.setVisible(true);
		pane.setVisible(true);

		assert.deepStrictEqual({ titles, rendered, disposedWhileHidden }, {
			titles: ['Merged', 'Unmerged'],
			rendered: ['Unmerged', 'Live', 'Shown'],
			disposedWhileHidden: ['Unmerged', 'Live']
		});
	});

	test('unmerging reclaims the filter from the container even without a menu change', () => {
		const { instantiationService, pane } = createViewPane();
		const filter = store.add(instantiationService.createInstance(FilterWidget, {}));
		pane.shouldShowFilterInHeader = () => true;
		pane.getFilterWidget = () => filter;
		pane.setVisible(true);
		const header = pane.element.querySelector('.pane-header')!;
		assert.ok(header.contains(filter.element));

		pane.headerVisible = false;
		append($('.title-actions'), filter.element);
		pane.headerVisible = true;

		assert.ok(header.contains(filter.element));
	});

	test('a container menu that still contributes no actions does not invalidate the merged toolbar', () => {
		const menu = createTitleMenu(MenuId.ViewContainerTitle);
		const { instantiationService, pane, viewContainer } = createViewPane(menu.service);
		const actions = store.add(instantiationService.createInstance(ViewContainerMenuActions, pane.element, viewContainer, undefined));
		const views = (enabled: boolean) => new SubmenuItemAction({ title: 'Views', submenu: ViewsSubMenu }, undefined, [store.add(new Action('toggle', 'Toggle', '', enabled))]);
		const updates: string[][] = [];
		const read = () => [...actions.getPrimaryActions(), ...actions.getSecondaryActions()].map(action => action.label);
		store.add(actions.onDidChange(() => updates.push(read())));
		const initial = read();
		menu.set(views(false));
		menu.set(views(true));
		menu.set(views(true));
		menu.set(views(false));
		menu.set();
		assert.deepStrictEqual({ initial, updates }, { initial: [], updates: [['Views'], ['Views'], []] });
	});

	test('view expansion commands keep the header and only change body visibility on transitions', () => {
		const { instantiationService, pane } = createViewPane();
		pane.setVisible(true);
		const changes: boolean[] = [];
		store.add(pane.onDidChangeBodyVisibility(visible => changes.push(visible)));
		const run = (command: string, id = pane.id) => {
			instantiationService.invokeFunction(CommandsRegistry.getCommand(command)!.handler, id);
			return pane.element.querySelector('.pane-header')?.getAttribute('aria-expanded');
		};

		const states = [
			run('vscode.collapseView', 'other.view'),
			run('vscode.collapseView'),
			run('vscode.collapseView'),
			run('vscode.expandView'),
			run('vscode.expandView'),
			run('vscode.toggleViewExpansion'),
			run('vscode.toggleViewExpansion')
		];
		assert.deepStrictEqual({ states, changes, visible: pane.isVisible() }, {
			states: ['true', 'false', 'false', 'true', 'true', 'false', 'true'],
			changes: [false, true, false, true],
			visible: true
		});
	});

	for (const command of ['vscode.collapseView', 'vscode.toggleViewExpansion']) {
		test(`${command} moves focus to the header only when collapsing a focused body`, () => {
			const { instantiationService, pane } = createViewPane();
			const container = append(mainWindow.document.body, $('.view-pane-container-test'));
			store.add(toDisposable(() => container.remove()));
			append(container, pane.element);
			pane.setVisible(true);
			const input = append(pane.element.querySelector<HTMLElement>('.pane-body')!, $('input'));
			const outside = append(container, $('input'));
			const collapse = () => instantiationService.invokeFunction(CommandsRegistry.getCommand(command)!.handler, pane.id);

			pane.collapsible = false;
			input.focus();
			collapse();
			const blocked = getActiveElement() === input;
			pane.collapsible = true;
			collapse();
			const collapsed = getActiveElement() === pane.draggableElement;

			pane.setExpanded(true);
			outside.focus();
			collapse();
			assert.deepStrictEqual({ blocked, collapsed, outside: getActiveElement() === outside }, { blocked: true, collapsed: true, outside: true });
		});
	}

	test('a collapsed view can reopen after its last sibling is hidden', () => {
		const { instantiationService, pane } = createViewPane();
		pane.setVisible(true);
		const changes: boolean[] = [];
		store.add(pane.onDidChangeBodyVisibility(visible => changes.push(visible)));
		for (const command of ['vscode.expandView', 'vscode.toggleViewExpansion']) {
			pane.collapsible = true;
			pane.setExpanded(false);
			pane.collapsible = false;
			instantiationService.invokeFunction(CommandsRegistry.getCommand(command)!.handler, pane.id);
			instantiationService.invokeFunction(CommandsRegistry.getCommand('vscode.collapseView')!.handler, pane.id);
		}
		assert.deepStrictEqual(changes, [false, true, false, true]);
	});

	test('collapse does not strand a view with a merged header or change an inactive view', () => {
		const { instantiationService, pane } = createViewPane();
		const collapse = () => instantiationService.invokeFunction(CommandsRegistry.getCommand('vscode.collapseView')!.handler, pane.id);
		pane.setVisible(false);
		collapse();
		pane.setVisible(true);
		pane.headerVisible = false;
		collapse();
		assert.ok(pane.isExpanded());
	});

	test('a view shows the title badge the activity service shows for it after its title and description, and reads it with its header', () => {
		const { pane, activityService } = createViewPane();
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
		container.setVisible(true);
		container.layout(new Dimension(300, 600));
		const state = () => container.panes.map(pane => ({ id: pane.id, expanded: pane.isExpanded(), size: container.getPaneSize(pane) }));
		const before = state();
		// The focus is in a view whose pane moves, and stays expanded
		const input = append(container.panes[2].element.querySelector<HTMLElement>('.pane-body')!, $('input'));
		input.focus();

		visibleViewDescriptors = [viewDescriptors[2], viewDescriptors[0], viewDescriptors[1]];
		collapsed.add('view1');
		// With the header of the collapsed view, the sizes fill the container
		sizes.set('view3', 300).set('view2', 278);
		onDidChangeVisibleViewDescriptorStates.fire();
		const after = state();
		const focused = getActiveElement() === input;

		// The focus is in a view that collapses, whose header then gets it
		const pane2 = container.panes.find(pane => pane.id === 'view2')!;
		append(pane2.element.querySelector<HTMLElement>('.pane-body')!, $('input')).focus();
		collapsed.add('view2');
		onDidChangeVisibleViewDescriptorStates.fire();

		assert.deepStrictEqual({ before: before.map(({ id, expanded }) => ({ id, expanded })), after, focused, headerFocused: getActiveElement() === pane2.draggableElement }, {
			before: [{ id: 'view1', expanded: true }, { id: 'view2', expanded: true }, { id: 'view3', expanded: true }],
			after: [{ id: 'view3', expanded: true, size: 300 }, { id: 'view1', expanded: false, size: 22 }, { id: 'view2', expanded: true, size: 278 }],
			focused: true,
			headerFocused: true,
		});
	});

	test('a view pane container that filters its views by a target shows the views of its target again as a stored state of the views applies, such as when the window switches named layouts', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const viewContainer: ViewContainer = {
			id: 'test.filterViewPaneContainer',
			title: { value: 'Test', original: 'Test' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		};
		class TestViewPane extends ViewPane { }
		const viewDescriptors: IViewDescriptor[] = ['local.view', 'remote.view'].map(id => ({ id, name: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true }));
		const visibilityChanges: string[] = [];
		const onDidChangeVisibleViewDescriptorStates = store.add(new Emitter<void>());
		const model = new class extends mock<IViewContainerModel>() {
			override readonly title = 'Test';
			override readonly activeViewDescriptors = viewDescriptors;
			override readonly visibleViewDescriptors = [];
			override readonly onDidChangeActiveViewDescriptors = Event.None;
			override readonly onDidChangeVisibleViewDescriptorStates = onDidChangeVisibleViewDescriptorStates.event;
			override readonly onDidChangeContainerInfo = Event.None;
			override setVisible(id: string, visible: boolean) { visibilityChanges.push(`${id}: ${visible}`); }
		}();
		instantiationService.stub(IViewDescriptorService, new class extends mock<IViewDescriptorService>() {
			override getViewContainerById() { return viewContainer; }
			override getViewContainerByViewId() { return viewContainer; }
			override getDefaultContainerById() { return viewContainer; }
			override getViewContainerModel() { return model; }
			override getViewContainerLocation() { return ViewContainerLocation.Sidebar; }
			override readonly onDidChangeContainerLocation = Event.None;
			override readonly onDidChangeLocation = Event.None;
		}());
		/** Filters the views by the part of their identifier before the first dot. */
		class TestFilterViewPaneContainer extends FilterViewPaneContainer {
			protected getFilterOn(viewDescriptor: IViewDescriptor): string | undefined { return viewDescriptor.id.split('.')[0]; }
			protected setFilter(): void { }
			override getTitle(): string { return 'Test'; }
		}
		const onDidChangeFilterValue = store.add(new Emitter<string[]>());
		store.add(instantiationService.createInstance(TestFilterViewPaneContainer, viewContainer.id, onDidChangeFilterValue.event));
		onDidChangeFilterValue.fire(['local']);
		const filtered = visibilityChanges.splice(0);

		onDidChangeVisibleViewDescriptorStates.fire();

		assert.deepStrictEqual({ filtered, applied: visibilityChanges }, { filtered: ['remote.view: false', 'local.view: true'], applied: ['remote.view: false', 'local.view: true'] });
	});

	test('the panes of a view pane container that does not show get the sizes that their views get from their stored state as it shows again, for the size that it then has', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const viewContainer: ViewContainer = {
			id: 'test.viewPaneContainer',
			title: { value: 'Test', original: 'Test' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		};
		class TestViewPane extends ViewPane { }
		const viewDescriptors: IViewDescriptor[] = ['view1', 'view2', 'view3'].map(id => ({ id, name: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true }));
		const sizes = new Map<string, number>([['view1', 200], ['view2', 200], ['view3', 200]]);
		const onDidChangeVisibleViewDescriptorStates = store.add(new Emitter<void>());
		const model = new class extends mock<IViewContainerModel>() {
			override readonly title = 'Test';
			override readonly visibleViewDescriptors = viewDescriptors;
			override readonly onDidAddVisibleViewDescriptors = Event.None;
			override readonly onDidRemoveVisibleViewDescriptors = Event.None;
			override readonly onDidChangeVisibleViewDescriptorStates = onDidChangeVisibleViewDescriptorStates.event;
			override readonly onDidChangeActiveViewDescriptors = Event.None;
			override readonly onDidChangeContainerInfo = Event.None;
			override isCollapsed() { return false; }
			override getSize(id: string) { return sizes.get(id); }
			override setCollapsed() { }
			override setSizes(newSizes: readonly { id: string; size: number }[]) {
				for (const { id, size } of newSizes) {
					sizes.set(id, size);
				}
			}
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
		container.setVisible(true);
		container.layout(new Dimension(300, 600));
		container.setVisible(false);

		// The window switches to a layout in which the views have sizes for a part of another size, which the view pane container gets as it shows again
		sizes.set('view1', 200).set('view2', 250).set('view3', 350);
		onDidChangeVisibleViewDescriptorStates.fire();
		container.setVisible(true);
		container.layout(new Dimension(300, 800));
		const shown = container.panes.map(pane => container.getPaneSize(pane));

		// Laying out again at another size resizes the panes with it, and stores their sizes, as before
		container.layout(new Dimension(300, 1000));
		const resized = container.panes.map(pane => container.getPaneSize(pane));

		assert.deepStrictEqual({ shown, grew: resized.every((size, index) => size > shown[index]), stored: resized.every((size, index) => size === sizes.get(viewDescriptors[index].id)) }, { shown: [200, 250, 350], grew: true, stored: true });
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
		const layout = spy(container.panes[0], 'layout');
		store.add(toDisposable(() => layout.restore()));
		container.layout(new Dimension(300, 600));
		const initialSizes = layout.args.map(([size]) => size);
		const state = () => container.panes.map(pane => ({ id: pane.id, expanded: pane.isExpanded(), header: pane.headerVisible }));

		// The window switches to a layout in which the single view is collapsed, and then to one in which another view shows and it is not
		onDidChangeVisibleViewDescriptorStates.fire();
		const merged = state();
		visibleViewDescriptors = viewDescriptors;
		collapsed.clear();
		onDidAddVisibleViewDescriptors.fire([{ viewDescriptor: viewDescriptors[1], index: 1, collapsed: false }]);
		onDidChangeVisibleViewDescriptorStates.fire();

		assert.deepStrictEqual({ initialSizes, merged, shown: state() }, {
			initialSizes: [600],
			merged: [{ id: 'view1', expanded: true, header: false }],
			shown: [{ id: 'view1', expanded: true, header: true }, { id: 'view2', expanded: true, header: true }],
		});
	});

	test('a single pane that merges with the view pane container gets the collapsed state of its view as the window switches to a layout that has it expanded, also when its view already is, as the pane collapsing feeds back into the view, so that it stays expanded as another view shows', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, contextKeyService);
		const viewDescriptorService = store.add(instantiationService.createInstance(ViewDescriptorService));
		instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		const viewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry);
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
		const viewContainer = viewContainersRegistry.registerViewContainer({ id: 'test.mergedViewPaneContainer', title: { value: 'Test', original: 'Test' }, ctorDescriptor: new SyncDescriptor(ViewPaneContainer) }, ViewContainerLocation.Sidebar);
		class TestViewPane extends ViewPane { }
		// The second view shows only once its `when` clause is satisfied, so that the first one merges with the view pane container until then
		const viewDescriptors: IViewDescriptor[] = [
			{ id: 'view1', name: { value: 'view1', original: 'view1' }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true },
			{ id: 'view2', name: { value: 'view2', original: 'view2' }, ctorDescriptor: new SyncDescriptor(TestViewPane), canToggleVisibility: true, when: ContextKeyExpr.has('test.view2Active') },
		];
		viewsRegistry.registerViews(viewDescriptors, viewContainer);
		store.add(toDisposable(() => {
			viewsRegistry.deregisterViews(viewDescriptors, viewContainer);
			viewContainersRegistry.deregisterViewContainer(viewContainer);
		}));
		const view2Active = contextKeyService.createKey<boolean>('test.view2Active', false);
		const element = append(mainWindow.document.body, $('.view-pane-container-test'));
		store.add(toDisposable(() => element.remove()));
		const container = store.add(instantiationService.createInstance(ViewPaneContainer, viewContainer.id, { mergeViewWithContainerWhenSingleView: true }));
		container.create(element);
		await instantiationService.get(IExtensionService).whenInstalledExtensionsRegistered();
		container.layout(new Dimension(300, 600));
		const applyLayout = (collapsed: boolean) => instantiationService.get(IStorageService).store(WINDOW_VIEW_STATES_STORAGE_KEY, JSON.stringify({
			[viewContainer.id]: { global: viewDescriptors.map(({ id }) => ({ id, isHidden: false })), workspace: { view1: { collapsed, isHidden: false } } },
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);

		// A layout collapses the view of the merged pane, which stays expanded, and then the window switches to a layout that has it expanded
		applyLayout(true);
		applyLayout(false);
		view2Active.set(true);
		await new Promise(c => setTimeout(c, 30));

		assert.deepStrictEqual(container.panes.map(pane => ({ id: pane.id, expanded: pane.isExpanded() })), [{ id: 'view1', expanded: true }, { id: 'view2', expanded: true }]);
	}));
});
