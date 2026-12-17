/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, getWindow } from '../../../../base/browser/dom.js';
import { ToggleMenuAction } from '../../../../base/browser/ui/toolbar/toolbar.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Separator } from '../../../../base/common/actions.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { createTestAuxiliaryBarPart, testAuxiliaryBarGlobalActionsMenu } from './auxiliaryBarTestUtils.js';
import { timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/index.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isICommandActionToggleInfo } from '../../../../platform/action/common/action.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { AuxiliaryBarMaximizedContext, AuxiliaryBarMaximizeHiddenContext, ChatPartEnabledContext, ChatPartVisibleContext, IsSessionsWindowContext } from '../../../common/contextkeys.js';
import '../../../browser/actions/layoutActions.js';
import '../../../browser/parts/auxiliarybar/auxiliaryBarActions.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, ViewContainer, ViewContainerLocation, ViewContainerLocationToString } from '../../../common/views.js';
import { LayoutSettings } from '../../../services/layout/browser/layoutService.js';
import { AuxiliaryBarPart } from '../../../browser/parts/auxiliarybar/auxiliaryBarPart.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';

import '../../../browser/media/part.css';
import '../../../contrib/modernUI/browser/media/padding.css';
import '../../../contrib/modernUI/browser/media/fontRamp.css';
import '../../../contrib/modernUI/browser/media/tabs.css';

suite('Auxiliary Bar - Responsive title actions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: HTMLElement;

	setup(() => {
		root = append(document.body, $('.monaco-workbench'));
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
	});

	teardown(() => root.remove());

	for (const presentation of ['', 'modern-ui modern-ui-tabs', 'modern-ui modern-ui-tabs modern-ui-compact']) {
		test(`overflows New Chat before Settings and restores them in reverse order (${presentation || 'standard'})`, () => {
			root.className = `monaco-workbench ${presentation}`;
			const container = append(root, $('.part.auxiliarybar'));
			const part = createTestAuxiliaryBarPart(container, store);

			const states = [];
			for (const [containerWidth, toolbarWidth] of [[300, 120], [185, 80], [140, 50], [185, 80], [300, 120]]) {
				container.style.width = `${containerWidth}px`;
				part.setToolbarAvailableWidth(toolbarWidth);
				part.layout(containerWidth, 200, 0, 0);
				part.toolbar.relayout();
				const title = container.querySelector('h2')!;
				const firstAction = part.toolbar.getItemElement(0)!;
				const lastAction = part.toolbar.getItemElement(part.toolbar.getItemsLength() - 1)!;
				const globalActions = container.querySelector('.global-actions')!;
				states.push({
					actions: Array.from({ length: part.toolbar.getItemsLength() }, (_, index) => part.toolbar.getItemAction(index)?.id),
					separatorWidth: part.toolbar.getItemWidth(part.toolbar.getItemsLength() - 1),
					titleVisible: title.textContent === 'Chat' && title.clientWidth >= title.scrollWidth,
					overlap: title.getBoundingClientRect().right > firstAction.getBoundingClientRect().left + 0.5 || lastAction.getBoundingClientRect().right > globalActions.getBoundingClientRect().left + 0.5,
					globalActionsVisible: ['.codicon-screen-full', '.codicon-close'].every(selector => {
						const action = container.querySelector<HTMLElement>(`.global-actions ${selector}`);
						return action !== null && action.getBoundingClientRect().width > 0;
					}),
				});
			}
			const separatorWidth = states[0].separatorWidth;
			assert.deepStrictEqual(states, [
				{ actions: ['submenuitem.test.auxiliaryBar.newChat', 'settings', ToggleMenuAction.ID, Separator.ID], separatorWidth, titleVisible: true, overlap: false, globalActionsVisible: true },
				{ actions: ['settings', ToggleMenuAction.ID, Separator.ID], separatorWidth, titleVisible: true, overlap: false, globalActionsVisible: true },
				{ actions: [ToggleMenuAction.ID, Separator.ID], separatorWidth, titleVisible: true, overlap: false, globalActionsVisible: true },
				{ actions: ['settings', ToggleMenuAction.ID, Separator.ID], separatorWidth, titleVisible: true, overlap: false, globalActionsVisible: true },
				{ actions: ['submenuitem.test.auxiliaryBar.newChat', 'settings', ToggleMenuAction.ID, Separator.ID], separatorWidth, titleVisible: true, overlap: false, globalActionsVisible: true },
			]);
		});
	}

	test('shows the separator after its view\'s title actions only while actions of its own follow them, as they come and go, and lays the actions out without it while hidden', () => runWithFakedTimers({}, async () => {
		const container = append(root, $('.part.auxiliarybar'));
		const part = createTestAuxiliaryBarPart(container, store, { globalActions: false });
		const state = () => {
			const separator = part.toolbar.getItemElement(part.toolbar.getItemsLength() - 1)!;
			return {
				separatorShown: getWindow(separator).getComputedStyle(separator).display !== 'none',
				actions: Array.from({ length: part.toolbar.getItemsLength() }, (_, index) => part.toolbar.getItemAction(index)?.id),
				minWidth: part.toolbar.getElement().style.minWidth,
			};
		};
		const layout = (toolbarWidth: number) => {
			container.style.width = '300px';
			part.setToolbarAvailableWidth(toolbarWidth);
			part.layout(300, 200, 0, 0);
			part.toolbar.relayout();
		};
		layout(300);
		// The toolbar reserves the width of its separator only while it shows
		const withoutOwnActions = state();

		// Menus report their changes debounced
		const close = store.add(MenuRegistry.appendMenuItem(testAuxiliaryBarGlobalActionsMenu, { command: { id: 'test.close', title: 'Hide Secondary Side Bar', icon: Codicon.close }, group: 'navigation' }));
		await timeout(1000);
		const withOwnActions = state();
		close.dispose();
		await timeout(1000);
		const afterTheyGo = state();

		assert.deepStrictEqual({ withoutOwnActions, withOwnActions, afterTheyGo }, {
			withoutOwnActions: { separatorShown: false, actions: ['submenuitem.test.auxiliaryBar.newChat', 'settings', ToggleMenuAction.ID, Separator.ID], minWidth: '24px' },
			withOwnActions: { separatorShown: true, actions: ['submenuitem.test.auxiliaryBar.newChat', 'settings', ToggleMenuAction.ID, Separator.ID], minWidth: '37px' },
			afterTheyGo: { separatorShown: false, actions: ['submenuitem.test.auxiliaryBar.newChat', 'settings', ToggleMenuAction.ID, Separator.ID], minWidth: '24px' },
		});
	}));

	test('does not fit a title without a split button that sizes itself again when the theme changes', async () => {
		const container = append(root, $('.part.auxiliarybar'));
		const part = createTestAuxiliaryBarPart(container, store);
		container.style.width = '300px';
		part.layout(300, 200, 0, 0);
		const toolbar = part.toolbar;
		let relayouts = 0;
		toolbar.relayout = () => relayouts++;

		part.updateStyles();
		await timeout(0);

		assert.strictEqual(relayouts, 0);
	});

	test('does not fit a title again that no longer has a split button that sizes itself when the queued fit runs', async () => {
		const container = append(root, $('.part.auxiliarybar'));
		const part = createTestAuxiliaryBarPart(container, store);
		const [newChat, settings] = [part.toolbar.getItemAction(0)!, part.toolbar.getItemAction(1)!];
		part.viewActionViewItemProvider = (action, options) => action === newChat ? new class extends ActionViewItem { getMinimumWidth() { return 60; } }(undefined, action, options) : undefined;
		part.setTitleActions('Chat', [newChat, settings], []);
		container.style.width = '300px';
		part.layout(300, 200, 0, 0);
		const toolbar = part.toolbar;
		let relayouts = 0;
		toolbar.relayout = () => relayouts++;

		part.updateStyles();
		part.setTitleActions('Settings', [settings], []);
		await timeout(0);

		assert.strictEqual(relayouts, 0);
	});

	test('fits the title again at the same width when a keybinding change resizes its split button, also while it is in the overflow', async () => {
		const onDidUpdateKeybindings = store.add(new Emitter<void>());
		const container = append(root, $('.part.auxiliarybar'));
		const part = createTestAuxiliaryBarPart(container, store, { globalActions: false, onDidUpdateKeybindings: onDidUpdateKeybindings.event });
		const [newChat, settings] = [part.toolbar.getItemAction(0)!, part.toolbar.getItemAction(1)!];
		let newChatWidth = 60;
		part.viewActionViewItemProvider = (action, options) => action === newChat ? new class extends ActionViewItem { getMinimumWidth() { return newChatWidth; } }(undefined, action, options) : undefined;
		part.setTitleActions('Chat', [newChat, settings], []);
		container.style.width = '300px';
		part.setToolbarAvailableWidth(120);
		part.layout(300, 200, 0, 0);
		part.toolbar.relayout();
		const actions = () => Array.from({ length: part.toolbar.getItemsLength() }, (_, index) => part.toolbar.getItemAction(index)?.id);
		const before = actions();

		// A longer keybinding widens New
		newChatWidth = 110;
		onDidUpdateKeybindings.fire();
		await timeout(0);
		const rebound = actions();

		// Without a keybinding New is narrower again, also while it is in the overflow
		newChatWidth = 60;
		onDidUpdateKeybindings.fire();
		await timeout(0);
		const unbound = actions();

		newChatWidth = 110;
		onDidUpdateKeybindings.fire();
		await timeout(0);
		const restored = actions();

		// New moves into the overflow last, so Settings goes first and comes back after it
		assert.deepStrictEqual({ before, rebound, unbound, restored }, {
			before: [newChat.id, 'settings', Separator.ID],
			rebound: [ToggleMenuAction.ID, Separator.ID],
			unbound: [newChat.id, 'settings', Separator.ID],
			restored: [ToggleMenuAction.ID, Separator.ID],
		});
	});
});

suite('Auxiliary Bar - Maximize action', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface IState { readonly claim: boolean; readonly maximized: boolean; readonly chatPartEnabled: boolean; readonly chatPartVisible: boolean }

	const normal: IState = { claim: false, maximized: false, chatPartEnabled: false, chatPartVisible: false };

	/** Whether the title menu offers the toggle, and whether the maximize and toggle commands are enabled. */
	function availability(state: IState) {
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		AuxiliaryBarMaximizeHiddenContext.bindTo(contextKeyService).set(state.claim);
		AuxiliaryBarMaximizedContext.bindTo(contextKeyService).set(state.maximized);
		ChatPartEnabledContext.bindTo(contextKeyService).set(state.chatPartEnabled);
		ChatPartVisibleContext.bindTo(contextKeyService).set(state.chatPartVisible);
		const item = MenuRegistry.getMenuItems(MenuId.AuxiliaryBarTitle).filter(isIMenuItem).find(i => i.command.id === 'workbench.action.toggleMaximizedAuxiliaryBar');
		const enabled = (id: string) => contextKeyService.contextMatchesRules(MenuRegistry.getCommand(id)?.precondition);
		return {
			menu: !!item && contextKeyService.contextMatchesRules(item.when),
			maximize: enabled('workbench.action.maximizeAuxiliaryBar'),
			toggle: enabled('workbench.action.toggleMaximizedAuxiliaryBar'),
		};
	}

	test('is offered normally, and when the chat part is only registered but not shown', () => {
		assert.deepStrictEqual({
			normal: availability(normal),
			registeredButHidden: availability({ ...normal, chatPartEnabled: true }),
		}, {
			normal: { menu: true, maximize: true, toggle: true },
			registeredButHidden: { menu: true, maximize: true, toggle: true },
		});
	});

	test('is not offered while the chat part is shown or the view container does not offer to maximize, except to restore while maximized', () => {
		assert.deepStrictEqual({
			chatPartVisible: availability({ ...normal, chatPartEnabled: true, chatPartVisible: true }),
			claim: availability({ ...normal, claim: true }),
			restoreWhileMaximized: availability({ ...normal, claim: true, chatPartEnabled: true, chatPartVisible: true, maximized: true }),
		}, {
			chatPartVisible: { menu: false, maximize: false, toggle: false },
			claim: { menu: false, maximize: false, toggle: false },
			restoreWhileMaximized: { menu: true, maximize: false, toggle: true },
		});
	});
});

suite('Auxiliary Bar - Position menu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('shares the same position choices in the title and Appearance menus', () => {
		const context = store.add(new ContextKeyService(new TestConfigurationService()));
		context.createKey('viewContainerLocation', ViewContainerLocationToString(ViewContainerLocation.AuxiliaryBar));
		const sessionsWindow = IsSessionsWindowContext.bindTo(context);
		const menus = [MenuId.ViewContainerTitleContext, MenuId.MenubarAppearanceMenu];
		const visible = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(item => context.contextMatchesRules(item.when));

		assert.deepStrictEqual(menus.map(menu => visible(menu).some(item => isISubmenuItem(item) && item.submenu === MenuId.SecondarySideBarPositionMenu)), [true, true]);
		sessionsWindow.set(true);
		assert.deepStrictEqual(menus.map(menu => visible(menu).some(item => isISubmenuItem(item) && item.submenu === MenuId.SecondarySideBarPositionMenu)), [false, false]);
	});

	test('keeps all three choices available and checks the configured one', () => {
		for (const location of [undefined, 'opposite', 'left', 'right']) {
			const context = store.add(new ContextKeyService(new TestConfigurationService({ [LayoutSettings.SECONDARY_SIDE_BAR_LOCATION]: location })));
			const choices = MenuRegistry.getMenuItems(MenuId.SecondarySideBarPositionMenu)
				.filter(isIMenuItem)
				.filter(item => context.contextMatchesRules(item.when));
			assert.deepStrictEqual(choices.map(({ command }) => command.title), ['Opposite', 'Left', 'Right']);
			const checked = choices.filter(({ command: { toggled } }) => toggled && context.contextMatchesRules(isICommandActionToggleInfo(toggled) ? toggled.condition : toggled));
			assert.deepStrictEqual(checked.map(({ command }) => command.id), [`workbench.action.moveSecondarySideBar${location === 'left' ? 'Left' : location === 'right' ? 'Right' : 'Opposite'}`]);
		}
	});
});

suite('Auxiliary Bar - Auto-hide view container bar', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class AutoHideAuxiliaryBarPart extends AuxiliaryBarPart {
		get compositeBarShown(): boolean {
			return this.shouldShowCompositeBar();
		}
	}

	function createPartFactory(...containerIds: string[]) {
		const instantiationService = workbenchInstantiationService({}, store);
		// Other test modules can register active views in the global auxiliary bar at import time.
		const containers = containerIds.map(id => upcastPartial<ViewContainer>({ id }));
		instantiationService.stub(IViewDescriptorService, {
			onDidChangeViewContainers: Event.None,
			onDidChangeContainerLocation: Event.None,
			getDefaultViewContainer: () => undefined,
			getViewContainersByLocation: location => location === ViewContainerLocation.AuxiliaryBar ? containers : [],
			getViewContainerById: id => containers.find(container => container.id === id) ?? null,
			getViewContainerModel: container => upcastPartial<IViewContainerModel>({
				activeViewDescriptors: [upcastPartial<IViewDescriptor>({ id: `${container.id}.view` })],
				onDidChangeActiveViewDescriptors: Event.None,
			}),
		});
		return (location: string, autoHide: boolean) => {
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ workbench: { activityBar: { location, autoHide } } }));
			return store.add(instantiationService.createInstance(AutoHideAuxiliaryBarPart));
		};
	}

	test('hides the bar with a single view container irrespective of the activity bar location, shows it with more', () => {
		const locations = ['default', 'top', 'bottom', 'hidden'];
		const withSingleContainer = createPartFactory('one');
		const withSeveralContainers = createPartFactory('one', 'two');

		assert.deepStrictEqual({
			single: locations.map(location => withSingleContainer(location, true).compositeBarShown),
			withoutAutoHide: withSingleContainer('default', false).compositeBarShown,
			several: locations.map(location => withSeveralContainers(location, true).compositeBarShown),
		}, {
			single: [false, false, false, false],
			withoutAutoHide: true,
			several: [true, true, true, false],
		});
	});
});
