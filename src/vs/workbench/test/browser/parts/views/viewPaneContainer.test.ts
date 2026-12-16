/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { $, addDisposableListener, append, Dimension, getActiveElement, isHTMLElement, isShadowRoot } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Pane, PaneView } from '../../../../../base/browser/ui/splitview/paneview.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Action, toAction } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { KeyCodeChord } from '../../../../../base/common/keybindings.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { OS } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { MenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { IViewPaneOptions, ViewPane, ViewPaneShowActions } from '../../../../browser/parts/views/viewPane.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IConstructorSignature } from '../../../../../platform/instantiation/common/instantiation.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { ActivityService } from '../../../../services/activity/browser/activityService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Position } from '../../../../services/layout/browser/layoutService.js';
import { TestLayoutService, TestMenuService, workbenchInstantiationService } from '../../workbenchTestServices.js';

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
});
