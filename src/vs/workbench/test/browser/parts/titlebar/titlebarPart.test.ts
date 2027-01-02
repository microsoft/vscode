/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, append } from '../../../../../base/browser/dom.js';
import { setFullscreen } from '../../../../../base/browser/browser.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { MenuBar, MenuBarMenu } from '../../../../../base/browser/ui/menu/menubar.js';
import { CodeWindow, mainWindow } from '../../../../../base/browser/window.js';
import { IAction, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { asArray } from '../../../../../base/common/arrays.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, isDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IMenu, IMenuChangeEvent, IMenuCreateOptions, IMenuService, MenuId, MenuItemAction, MenuRegistry, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { timeout } from '../../../../../base/common/async.js';
import { IActionViewItemFactory, IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IUpdateService, State, StateType } from '../../../../../platform/update/common/update.js';
import { IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { isMacintosh, isWeb } from '../../../../../base/common/platform.js';
import { getMenuBarVisibility, hasNativeMenu } from '../../../../../platform/window/common/window.js';
import { DEFAULT_EDITOR_PART_OPTIONS } from '../../../../browser/parts/editor/editor.js';
import { CommandCenterControl } from '../../../../browser/parts/titlebar/commandCenterControl.js';
import { CustomMenubarControl } from '../../../../browser/parts/titlebar/menubarControl.js';
import { BrowserTitlebarPart } from '../../../../browser/parts/titlebar/titlebarPart.js';
import { WindowTitle } from '../../../../browser/parts/titlebar/windowTitle.js';
import { IEditorPartOptions } from '../../../../common/editor.js';
import { MODERN_UI_INACTIVE_SHELL_BACKGROUND, MODERN_UI_SHELL_BACKGROUND, TITLE_BAR_ACTIVE_BACKGROUND, TITLE_BAR_INACTIVE_BACKGROUND } from '../../../../common/theme.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { ACCOUNTS_ACTIVITY_ID, GLOBAL_ACTIVITY_ID } from '../../../../common/activity.js';
import { IEditorGroupsContainer, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ActivityBarPosition, EditorActionsLocation, EditorTabsMode, isCompactMenuInTitlebar, IWorkbenchLayoutService, Parts, shouldShowCustomTitleBar } from '../../../../services/layout/browser/layoutService.js';
import { TestContextMenuService, TestHostService, TestLayoutService, TestMenuService, TestWorkspacesService, workbenchInstantiationService } from '../../workbenchTestServices.js';
import { TestActivityService } from '../../../common/workbenchTestServices.js';

function stubMenubarServices(instantiationService: TestInstantiationService): void {
	// The custom menu bar expects the main menu to have at least one (possibly empty) group.
	instantiationService.stub(IMenuService, new class extends TestMenuService {
		override createMenu(): IMenu {
			return { onDidChange: Event.None, dispose: () => undefined, getActions: () => [['', []]] };
		}
	}());
	instantiationService.stub(IUpdateService, new class extends mock<IUpdateService>() {
		override readonly onStateChange = Event.None;
		override get state() { return { type: StateType.Uninitialized as const }; }
	}());
}

suite('CustomMenubarControl actions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('refreshes lightweight nested command snapshots when the menu context changes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		stubMenubarServices(instantiationService);
		const context = store.add(new ContextKeyService(instantiationService.get(IConfigurationService)));
		instantiationService.stub(IContextKeyService, context);
		const commands: string[][] = [];
		instantiationService.stub(ICommandService, {
			executeCommand: async (id: string, ...args: string[]) => { commands.push([id, ...args]); }
		});
		const main = MenuId.for('TestMenubarMain');
		const file = MenuId.for('TestMenubarFile');
		const nested = MenuId.for('TestMenubarNested');
		const enabled = context.createKey<boolean>('testMenuEnabled', false);
		store.add(MenuRegistry.appendMenuItem(main, { submenu: file, title: { original: 'File', value: 'File' } }));
		store.add(MenuRegistry.appendMenuItem(file, { submenu: nested, title: 'Nested' }));
		store.add(MenuRegistry.appendMenuItem(nested, {
			command: {
				id: 'test.command',
				title: 'Test Command',
				precondition: ContextKeyExpr.has('testMenuEnabled'),
				toggled: ContextKeyExpr.not('testMenuEnabled')
			}
		}));
		const menuService = store.add(instantiationService.createInstance(MenuService));
		instantiationService.stub(IMenuService, new class extends TestMenuService {
			override createMenu(id: MenuId, contextKeyService: IContextKeyService, options?: IMenuCreateOptions): IMenu {
				return menuService.createMenu(id === MenuId.MenubarMainMenu ? main : id, contextKeyService, options);
			}
		}());
		const command = (menu: MenuBarMenu) => {
			const submenu = menu.actions[0];
			assert.ok(submenu instanceof SubmenuAction);
			return submenu.actions[0];
		};
		const push = sinon.spy(MenuBar.prototype, 'push');
		const update = sinon.spy(MenuBar.prototype, 'updateMenu');
		const control = store.add(instantiationService.createInstance(CustomMenubarControl));
		control.create($('.menubar'));
		const before = command(asArray(push.firstCall.args[0])[0]);
		await timeout(250);
		update.resetHistory();
		enabled.set(true);
		await timeout(100);
		const after = command(update.lastCall.args[0]);
		await after.run('menu event');
		control.dispose();

		const snapshot = (action: IAction) => ({ label: action.label, enabled: action.enabled, checked: action.checked, disposable: isDisposable(action) });
		assert.deepStrictEqual({ before: snapshot(before), after: snapshot(after), commands }, {
			before: { label: 'Test Command', enabled: false, checked: true, disposable: false },
			after: { label: 'Test Command', enabled: true, checked: false, disposable: false },
			commands: [['test.command']]
		});
	}));
});

// On web, the first CustomMenubarControl lazily registers a global focus action that is never
// unregistered. Create one before the suite snapshots the registries so it is not reported as a leak.
{
	const disposables = new DisposableStore();
	const instantiationService = workbenchInstantiationService(undefined, disposables);
	stubMenubarServices(instantiationService);
	disposables.add(instantiationService.createInstance(CustomMenubarControl));
	disposables.dispose();
}

suite('CustomMenubarControl', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const allMenus = [MenuId.MenubarFileMenu, MenuId.MenubarEditMenu, MenuId.MenubarHelpMenu];

	function createMenubar(menuBarVisibility = 'classic', getRecentFile = () => 'recent.txt') {
		const configuration = new TestConfigurationService({ window: { menuStyle: 'custom', menuBarVisibility } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configuration }, store);
		const recents = store.add(new Emitter<void>());
		const updates = store.add(new Emitter<State>());
		const keybindings = store.add(new Emitter<void>());
		instantiationService.stub(IWorkspacesService, new class extends TestWorkspacesService {
			override onDidChangeRecentlyOpened = recents.event;
			override async getRecentlyOpened() {
				const label = getRecentFile();
				return { files: [{ fileUri: URI.file(label), label }], workspaces: [] };
			}
		}());
		let state: State = State.Uninitialized;
		store.add(updates.event(value => state = value));
		instantiationService.stub(IUpdateService, new class extends mock<IUpdateService>() {
			override readonly onStateChange = updates.event;
			override get state() { return state; }
		});
		instantiationService.stub(IKeybindingService, new class extends MockKeybindingService {
			override get onDidUpdateKeybindings() { return keybindings.event; }
		}());
		const reads: MenuId[] = [];
		const editChanged = store.add(new Emitter<IMenuChangeEvent>());
		let copyAsCommands: string[] = [];
		const setCopyAsCommands = (...commands: string[]) => {
			copyAsCommands = commands;
			editChanged.fire(upcastPartial<IMenuChangeEvent>({ isStructuralChange: true }));
		};
		const action = (id: string) => instantiationService.createInstance(MenuItemAction, { id, title: id }, undefined, undefined, undefined, undefined);
		instantiationService.stub(IMenuService, new class extends TestMenuService {
			override createMenu(id: MenuId): IMenu {
				return {
					onDidChange: id === MenuId.MenubarEditMenu ? editChanged.event : Event.None,
					dispose: () => { },
					getActions: () => {
						if (id === MenuId.MenubarMainMenu) {
							return [['', ['File', 'Edit', 'Help'].map((title, i) => new SubmenuItemAction({
								submenu: allMenus[i],
								title: { original: title, value: title }
							}, undefined, []))]];
						}
						if (id !== MenuId.MenubarHomeMenu) {
							reads.push(id);
						}
						if (id === MenuId.MenubarFileMenu) {
							return [['', [action('workbench.action.openRecent')]]];
						}
						if (id === MenuId.MenubarEditMenu && copyAsCommands.length) {
							return [['', [new SubmenuItemAction({ submenu: MenuId.MenubarCopy, title: 'Copy As' }, undefined, copyAsCommands.map(action))]]];
						}
						if (id === MenuId.MenubarHelpMenu) {
							return [['', [action('workbench.action.showAboutDialog')]]];
						}
						return [];
					}
				};
			}
		}());
		const control = store.add(instantiationService.createInstance(CustomMenubarControl));
		const container = append(document.body, $('.menubar'));
		store.add(toDisposable(() => container.remove()));
		control.create(container);
		return { control, container, reads, recents, updates, keybindings, configuration, setCopyAsCommands };
	}

	test('refreshes nested recent and update actions only while contributed to Edit', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { control, reads, recents, updates, setCopyAsCommands } = createMenubar();
		await timeout(250);
		setCopyAsCommands('workbench.action.openRecent', 'workbench.action.showAboutDialog');
		reads.length = 0;
		recents.fire();
		await timeout(250);
		const recent = reads.splice(0);
		updates.fire(State.CheckingForUpdates(true));
		await timeout(250);
		const update = reads.splice(0);

		setCopyAsCommands();
		reads.length = 0;
		recents.fire();
		updates.fire(State.Uninitialized);
		await timeout(250);
		control.dispose();
		assert.deepStrictEqual({ recent, update, removed: reads }, {
			recent: [MenuId.MenubarFileMenu, MenuId.MenubarEditMenu],
			update: [MenuId.MenubarEditMenu, MenuId.MenubarHelpMenu],
			removed: [MenuId.MenubarFileMenu, MenuId.MenubarHelpMenu]
		});
	}));

	test('coalesces menu updates and keeps full refreshes in either order', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { control, reads, recents, updates, keybindings, configuration } = createMenubar();
		const refreshAll = () => configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === 'window.enableMenuBarMnemonics' }));
		await timeout(250);
		reads.length = 0;

		keybindings.fire();
		await timeout(250);
		const shortcuts = reads.splice(0);
		recents.fire();
		await timeout(250);
		const recent = reads.splice(0);
		updates.fire(State.Uninitialized);
		recents.fire();
		await timeout(250);
		const both = reads.splice(0);
		refreshAll();
		recents.fire();
		await timeout(250);
		const fullFirst = reads.splice(0);
		updates.fire(State.Uninitialized);
		refreshAll();
		await timeout(250);
		const fullLast = reads.splice(0);
		control.dispose();

		assert.deepStrictEqual({ shortcuts, recent, both, fullFirst, fullLast }, {
			shortcuts: [],
			recent: [MenuId.MenubarFileMenu],
			both: [MenuId.MenubarFileMenu, MenuId.MenubarHelpMenu],
			fullFirst: allMenus,
			fullLast: allMenus
		});
	}));

	function pressEnter(element: HTMLElement) {
		element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
	}

	function openMenu(container: HTMLElement, title: string) {
		const button = container.querySelector<HTMLElement>(`[aria-label="${title}"]`)!;
		pressEnter(button);
		return [...button.querySelectorAll('.action-label')].map(item => item.textContent?.trim()).filter(Boolean);
	}

	for (const [title, label] of [['File', 'recent.txt'], ['Help', 'Checking for Updates...']]) {
		(isMacintosh || isWeb ? test.skip : test)(`shows current ${title} actions on first opening a toggle menu`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const { control, container, updates } = createMenubar('toggle');
			await timeout(250);
			updates.fire(State.CheckingForUpdates(true));
			control.toggleFocus();
			const labels = openMenu(container, title);
			control.dispose();
			assert.ok(labels.includes(label), JSON.stringify(labels));
		}));
	}

	(isMacintosh || isWeb ? test.skip : test)('keeps recent files current without rebuilding a collapsed toggle menu', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let file = 'first.txt';
		const { control, container, recents, reads } = createMenubar('toggle', () => file);
		await timeout(250);
		reads.length = 0;
		file = 'second.txt';
		recents.fire();
		await timeout(250);
		const collapsed = reads.splice(0);

		control.toggleFocus();
		const labels = openMenu(container, 'File');
		control.dispose();
		assert.deepStrictEqual({ collapsed, labels }, { collapsed: [], labels: ['second.txt', 'workbench.action.openRecent'] });
	}));

	(isMacintosh && !isWeb ? test.skip : test)('flushes a still scheduled refresh only once when tabbing past the compact button', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { control, container, reads, updates } = createMenubar('compact');
		await timeout(250);
		reads.length = 0;
		const button = container.querySelector<HTMLElement>('.menubar-menu-button[tabindex="0"]')!;
		button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		updates.fire(State.CheckingForUpdates(true));
		button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		const immediate = reads.splice(0);
		await timeout(250);
		control.dispose();
		assert.deepStrictEqual({ immediate, later: reads }, { immediate: [MenuId.MenubarHelpMenu], later: [] });
	}));

	(isMacintosh && !isWeb ? test.skip : test)('shows pending changes when immediately returning to the compact menu button', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let file = 'before.txt';
		const { control, container, reads, recents } = createMenubar('compact', () => file);
		await timeout(250);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		reads.length = 0;
		const button = container.querySelector<HTMLElement>('.menubar-menu-button[tabindex="0"]')!;
		button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		file = 'after.txt';
		recents.fire();
		await timeout(250);
		const focused = reads.splice(0);
		button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		const afterBlur = reads.splice(0);
		pressEnter(button);
		const fileItem = button.querySelector<HTMLElement>('.action-item')!;
		pressEnter(fileItem);
		const recent = fileItem.querySelector('.monaco-submenu .action-label')?.textContent?.trim();
		control.dispose();
		assert.deepStrictEqual({ focused, afterBlur, recent }, { focused: [], afterBlur: allMenus, recent: 'after.txt' });
	}));

	test('recomputes overflow when an update changes the available width', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { control, container, reads, updates } = createMenubar();
		const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		container.style.width = '500px';
		await timeout(250);
		await nextFrame();
		const help = container.querySelector<HTMLElement>('[aria-label="Help"]')!;
		const before = help.style.visibility;
		reads.length = 0;
		container.style.width = '1px';
		updates.fire(State.CheckingForUpdates(true));
		await timeout(250);
		await nextFrame();
		const after = help.style.visibility;
		control.dispose();
		assert.deepStrictEqual({ before, after, reads }, { before: 'visible', after: 'hidden', reads: [MenuId.MenubarHelpMenu] });
	}));
});

suite('TitlebarPart layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('uses the centered search layout when AI features are disabled despite compact agent status', () => {
		const configurationService = new TestConfigurationService({ chat: { disableAIFeatures: true, agentsControl: { enabled: 'compact' } } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		instantiationService.stub(IEditorGroupsService, upcastPartial<IEditorGroupsService>({ partOptions: DEFAULT_EDITOR_PART_OPTIONS, onDidChangeEditorPartOptions: Event.None }));
		const quickOpen = toAction({ id: 'workbench.action.quickOpenWithModes', label: 'Quick Open', run: () => { } });
		const submenu = new SubmenuItemAction({ submenu: MenuId.CommandCenterCenter, title: 'Command Center' }, undefined, [quickOpen]);
		instantiationService.stub(IMenuService, new class extends TestMenuService {
			override createMenu(): IMenu {
				return { onDidChange: Event.None, dispose: () => { }, getActions: () => [['', [submenu]]] };
			}
		}());
		const title = upcastPartial<WindowTitle>({ onDidChange: Event.None, getCommandCenterLabel: () => 'Project' });
		const control = store.add(instantiationService.createInstance(CommandCenterControl, title, getDefaultHoverDelegate('mouse')));
		const search = control.element.querySelector('.command-center-quick-pick');
		assert.deepStrictEqual({
			compact: search?.classList.contains('compact-mode'),
			icon: !!search?.querySelector('.search-icon'),
			label: search?.querySelector('.search-label')?.textContent
		}, { compact: false, icon: true, label: 'Project' });
	});

	test('keeps web title actions as far from the window edge as on macOS desktop', () => {
		const workbench = append(document.body, $('.monaco-workbench'));
		store.add(toDisposable(() => workbench.remove()));
		workbench.style.setProperty('--vscode-spacing-size80', '8px');
		const titlebar = append(workbench, $('.part.titlebar'));
		const container = append(titlebar, $('.titlebar-container.has-center'));
		append(container, $('.titlebar-left'));
		append(container, $('.titlebar-center'));
		const right = append(container, $('.titlebar-right'));
		const toolbar = append(right, $('.action-toolbar-container'));
		const action = append(toolbar, $('.action-item'));
		action.style.width = '22px';

		const insets = () => [1200, 480].map(width => {
			workbench.style.width = `${width}px`;
			return titlebar.getBoundingClientRect().right - action.getBoundingClientRect().right;
		});

		workbench.classList.add('mac');
		const desktop = insets();
		workbench.classList.add('web');
		append(right, $('.window-controls-container'));
		const web = insets();
		workbench.classList.replace('mac', 'windows');
		container.classList.remove('has-center');
		assert.deepStrictEqual({ web, webWithoutCenter: insets() }, { web: desktop, webWithoutCenter: desktop });
	});

	test('spaces center-adjacent actions like navigation actions beside the command center', () => {
		const measure = (inputClass: string) => {
			const workbench = append(document.body, $('.monaco-workbench'));
			workbench.style.setProperty('--vscode-spacing-size40', '4px');
			workbench.style.setProperty('--vscode-spacing-size60', '6px');
			store.add(toDisposable(() => workbench.remove()));
			const titlebar = append(workbench, $('.part.titlebar'));
			titlebar.style.height = '35px';
			const container = append(titlebar, $('.titlebar-container.has-center'));
			append(container, $('.titlebar-left'));
			const center = append(container, $('.titlebar-center'));
			const title = append(center, $('.window-title'));
			const commandCenter = append(title, $('.command-center'));
			const toolbar = append(commandCenter, $('.monaco-toolbar'));
			const actionBar = append(toolbar, $('.monaco-action-bar'));
			const actions = append(actionBar, $('ul.actions-container'));
			const navigation = append(actions, $('li.action-item'));
			navigation.style.width = '22px';
			const input = append(actions, $(`li.action-item.${inputClass}`));
			input.style.width = '300px';
			const right = append(container, $('.titlebar-right'));
			const adjacent = append(right, $('.center-adjacent-toolbar-container'));
			adjacent.style.width = '24px';

			return [1200, 800].map(width => {
				workbench.style.width = `${width}px`;
				return {
					before: input.getBoundingClientRect().left - navigation.getBoundingClientRect().right,
					after: adjacent.getBoundingClientRect().left - input.getBoundingClientRect().right,
				};
			});
		};

		assert.deepStrictEqual({
			commandCenter: measure('command-center-center'),
			agentStatus: measure('agent-status-container'),
		}, {
			commandCenter: [{ before: 10, after: 10 }, { before: 10, after: 10 }],
			agentStatus: [{ before: 4, after: 4 }, { before: 4, after: 4 }],
		});
	});
});

suite('TitlebarPart colors', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestTitlebarPart extends BrowserTitlebarPart {
		protected override createContentArea(parent: HTMLElement): HTMLElement {
			this.element = parent;
			return parent;
		}

		installTestMenubar(leftContent: HTMLElement): void {
			Reflect.set(this, 'leftContent', leftContent);
			this.installMenubar();
		}
	}

	test('resolves shell and title colors from the target window focus', () => {
		let focused = false;
		const targetWindow = new class extends mock<CodeWindow>() {
			override vscodeWindowId = mainWindow.vscodeWindowId;
			override document = new class extends mock<Document>() {
				override hasFocus(): boolean { return focused; }
			}();
		}();
		const activeWindowEmitter = store.add(new Emitter<number>());
		const hostService = new class extends TestHostService {
			override readonly onDidChangeActiveWindow = activeWindowEmitter.event;
		}();
		const themeService = new TestThemeService(new TestColorTheme({
			[TITLE_BAR_ACTIVE_BACKGROUND]: '#112233',
			[TITLE_BAR_INACTIVE_BACKGROUND]: '#223344',
			[MODERN_UI_SHELL_BACKGROUND]: '#334455',
			[MODERN_UI_INACTIVE_SHELL_BACKGROUND]: '#445566',
		}));
		const root = document.createElement('div');
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IHostService, hostService);
		instantiationService.stub(IThemeService, themeService);
		instantiationService.stub(IContextMenuService, new TestContextMenuService());
		instantiationService.stub(IWorkbenchLayoutService, new class extends TestLayoutService {
			override getContainer(): HTMLElement { return root; }
		}());
		instantiationService.stub(IUpdateService, new class extends mock<IUpdateService>() {
			override readonly onStateChange = Event.None;
			override get state() { return { type: StateType.Uninitialized as const }; }
		}());
		instantiationService.stub(IActivityService, new TestActivityService());
		instantiationService.stubInstance(WindowTitle, { dispose() { } });
		const groups = new class extends mock<IEditorGroupsContainer>() {
			override onDidChangeEditorPartOptions = Event.None;
		}();
		const part = store.add(instantiationService.createInstance(TestTitlebarPart, Parts.TITLEBAR_PART, targetWindow, groups));
		const container = document.createElement('div');
		part.create(container);
		const colors = () => ({
			title: container.style.backgroundColor,
			shell: root.style.getPropertyValue('--modern-ui-shell-background'),
		});
		const initiallyInactive = colors();
		focused = true;
		activeWindowEmitter.fire(targetWindow.vscodeWindowId);
		const active = colors();
		focused = false;
		activeWindowEmitter.fire(targetWindow.vscodeWindowId + 1);
		hostService.setFocus(false);
		hostService.setFocus(true);
		const anotherWindowActive = colors();

		themeService.setTheme(new TestColorTheme({
			[TITLE_BAR_ACTIVE_BACKGROUND]: '#112233',
			[MODERN_UI_SHELL_BACKGROUND]: '#334455',
		}));
		const missingInactiveColors = colors();

		assert.deepStrictEqual({ initiallyInactive, active, anotherWindowActive, missingInactiveColors }, {
			initiallyInactive: { title: 'rgb(34, 51, 68)', shell: '#445566' },
			active: { title: 'rgb(17, 34, 51)', shell: '#334455' },
			anotherWindowActive: { title: 'rgb(34, 51, 68)', shell: '#445566' },
			missingInactiveColors: { title: 'rgb(17, 34, 51)', shell: '#334455' },
		});
	});

	test('uses title bar foreground colors for action toolbar icons', () => {
		const workbench = document.createElement('div');
		workbench.className = 'monaco-workbench';
		workbench.style.color = '#abcdef';
		workbench.style.setProperty('--vscode-titleBar-activeForeground', '#112233');
		workbench.style.setProperty('--vscode-titleBar-inactiveForeground', '#445566');

		const titlebar = document.createElement('div');
		titlebar.className = 'part titlebar';
		const titlebarContainer = document.createElement('div');
		titlebarContainer.className = 'titlebar-container';
		const titlebarRight = document.createElement('div');
		titlebarRight.className = 'titlebar-right';
		const actionToolbar = document.createElement('div');
		actionToolbar.className = 'action-toolbar-container';
		const icon = document.createElement('span');
		icon.className = 'codicon';
		actionToolbar.appendChild(icon);
		titlebarRight.appendChild(actionToolbar);
		titlebarContainer.appendChild(titlebarRight);
		titlebar.appendChild(titlebarContainer);
		workbench.appendChild(titlebar);
		document.body.appendChild(workbench);

		store.add(toDisposable(() => workbench.remove()));
		const active = mainWindow.getComputedStyle(icon).color;
		titlebar.classList.add('inactive');
		const inactive = mainWindow.getComputedStyle(icon).color;

		assert.deepStrictEqual({ active, inactive }, {
			active: 'rgb(17, 34, 51)',
			inactive: 'rgb(68, 85, 102)',
		});
	});

	test('uses the command center inactive foreground for its labels and search icon', () => {
		const workbench = append(document.body, $('.monaco-workbench'));
		workbench.style.setProperty('--vscode-titleBar-inactiveForeground', '#112233');
		workbench.style.setProperty('--vscode-commandCenter-inactiveForeground', '#445566');
		store.add(toDisposable(() => workbench.remove()));

		const titlebar = append(workbench, $('.part.titlebar.inactive'));
		const container = append(titlebar, $('.titlebar-container.has-center'));
		const titlebarCenter = append(container, $('.titlebar-center'));
		const windowTitle = append(titlebarCenter, $('.window-title'));
		const commandCenter = append(windowTitle, $('.command-center'));
		const toolbar = append(commandCenter, $('.monaco-toolbar'));
		const actionBar = append(toolbar, $('.monaco-action-bar'));
		const actions = append(actionBar, $('ul.actions-container'));
		const action = append(actions, $('li.action-item'));
		const actionLabel = append(action, $('.action-label'));
		const center = append(actions, $('li.action-item.command-center-center'));
		const quickPick = append(center, $('.action-item.command-center-quick-pick'));
		const searchLabel = append(quickPick, $('.search-label'));
		const searchIcon = append(quickPick, $('.search-icon.codicon.codicon-search'));

		assert.deepStrictEqual({
			searchLabel: mainWindow.getComputedStyle(searchLabel).color,
			actionLabel: mainWindow.getComputedStyle(actionLabel).color,
			searchIcon: mainWindow.getComputedStyle(searchIcon).color,
		}, {
			searchLabel: 'rgb(68, 85, 102)',
			actionLabel: 'rgb(68, 85, 102)',
			searchIcon: 'rgb(68, 85, 102)',
		});
	});

	test('updates inactive title bar opacity from menubar focus state', () => {
		const workbench = mainWindow.document.createElement('div');
		workbench.className = 'monaco-workbench';
		const titlebar = mainWindow.document.createElement('div');
		titlebar.className = 'part titlebar';
		const titlebarContainer = mainWindow.document.createElement('div');
		titlebarContainer.className = 'titlebar-container';
		titlebar.appendChild(titlebarContainer);
		workbench.appendChild(titlebar);
		mainWindow.document.body.appendChild(workbench);

		const focusStateEmitter = store.add(new Emitter<boolean>());
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IContextMenuService, new TestContextMenuService());
		instantiationService.stub(IWorkbenchLayoutService, new class extends TestLayoutService {
			override getContainer(): HTMLElement { return workbench; }
		}());
		instantiationService.stubInstance(WindowTitle, { dispose() { } });
		instantiationService.stubInstance(CustomMenubarControl, {
			onVisibilityChange: Event.None,
			onFocusStateChange: focusStateEmitter.event,
			create(parent) { return parent; },
			dispose() { },
		});

		const groups = new class extends mock<IEditorGroupsContainer>() {
			override onDidChangeEditorPartOptions = Event.None;
		}();
		const part = store.add(instantiationService.createInstance(TestTitlebarPart, Parts.TITLEBAR_PART, mainWindow, groups));

		store.add(toDisposable(() => workbench.remove()));
		part.create(titlebar);
		titlebar.classList.add('inactive');
		part.installTestMenubar(titlebarContainer);

		const state = () => ({
			focused: titlebar.classList.contains('menubar-focused'),
			opacity: mainWindow.getComputedStyle(titlebarContainer).opacity,
		});
		const initial = state();
		focusStateEmitter.fire(true);
		const focused = state();
		focusStateEmitter.fire(false);
		const blurred = state();
		focusStateEmitter.fire(true);
		const refocused = state();

		const uninstallMenubar = Reflect.get(BrowserTitlebarPart.prototype, 'uninstallMenubar') as (this: BrowserTitlebarPart) => void;
		uninstallMenubar.call(part);
		const uninstalled = state();
		focusStateEmitter.fire(true);
		const afterUninstallEvent = state();

		assert.deepStrictEqual({ initial, focused, blurred, refocused, uninstalled, afterUninstallEvent }, {
			initial: { focused: false, opacity: '0.6' },
			focused: { focused: true, opacity: '1' },
			blurred: { focused: false, opacity: '0.6' },
			refocused: { focused: true, opacity: '1' },
			uninstalled: { focused: false, opacity: '0.6' },
			afterUninstallEvent: { focused: false, opacity: '0.6' },
		});
	});
});

suite('Workbench - Titlebar Part', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const updateTitleBarToolBarOverflow = Reflect.get(BrowserTitlebarPart.prototype, 'updateTitleBarToolBarOverflow') as (this: BrowserTitlebarPart) => void;

	test('hides optional toolbar groups in priority order', () => {
		let rootClientWidth = 130;
		const centerAdjacentToolBar = mainWindow.document.createElement('div');
		const updateToolBar = mainWindow.document.createElement('div');
		const root = createMeasuredElement(
			() => rootClientWidth,
			() => 100 + visibleWidth(centerAdjacentToolBar, 30) + visibleWidth(updateToolBar, 30)
		);
		const titlebarPart = Object.create(BrowserTitlebarPart.prototype) as BrowserTitlebarPart;
		Reflect.set(titlebarPart, 'rootContainer', root);
		Reflect.set(titlebarPart, 'centerAdjacentToolBarElement', centerAdjacentToolBar);
		Reflect.set(titlebarPart, 'updateToolBarElement', updateToolBar);

		updateTitleBarToolBarOverflow.call(titlebarPart);
		const centerHiddenFirst = [centerAdjacentToolBar, updateToolBar].map(element => element.classList.contains('overflowing'));

		rootClientWidth = 100;
		updateTitleBarToolBarOverflow.call(titlebarPart);
		const bothHidden = [centerAdjacentToolBar, updateToolBar].map(element => element.classList.contains('overflowing'));

		rootClientWidth = 160;
		updateTitleBarToolBarOverflow.call(titlebarPart);
		const bothVisible = [centerAdjacentToolBar, updateToolBar].map(element => element.classList.contains('overflowing'));

		assert.deepStrictEqual({ centerHiddenFirst, bothHidden, bothVisible }, {
			centerHiddenFirst: [true, false],
			bothHidden: [true, true],
			bothVisible: [false, false],
		});
	});

	test('compact menu is owned by the titlebar only when the activity bar is at the top, bottom or hidden', () => {
		const config = (menuBarVisibility: string, location: string) => new TestConfigurationService({
			window: { menuBarVisibility },
			workbench: { activityBar: { location } }
		});
		const owner = (menuBarVisibility: string, location: string) => isCompactMenuInTitlebar(config(menuBarVisibility, location));
		// Native macOS (and native menus) force the classic menu bar, in which case nothing is compact.
		const compactSupported = getMenuBarVisibility(config('compact', ActivityBarPosition.TOP)) === 'compact';

		assert.deepStrictEqual({
			compactTop: owner('compact', ActivityBarPosition.TOP),
			compactDefault: owner('compact', ActivityBarPosition.DEFAULT),
			compactBottom: owner('compact', ActivityBarPosition.BOTTOM),
			compactHidden: owner('compact', ActivityBarPosition.HIDDEN),
			classicTop: owner('classic', ActivityBarPosition.TOP),
			classicBottom: owner('classic', ActivityBarPosition.BOTTOM),
			classicHidden: owner('classic', ActivityBarPosition.HIDDEN),
		}, {
			compactTop: compactSupported,
			compactDefault: false,
			compactBottom: compactSupported,
			compactHidden: compactSupported,
			classicTop: false,
			classicBottom: false,
			classicHidden: false,
		});
	});

	test('custom title bar stays visible in fullscreen to host the compact menu of a hidden activity bar', () => {
		const config = (menuBarVisibility: string, location: string) => new TestConfigurationService({
			window: { menuBarVisibility },
			workbench: { activityBar: { location } }
		});
		const hidden = config('compact', ActivityBarPosition.HIDDEN);
		const compactSupported = getMenuBarVisibility(hidden) === 'compact';
		const auxiliaryWindow = new class extends mock<CodeWindow>() {
			override vscodeWindowId = mainWindow.vscodeWindowId + 1000;
		}();
		const observe = () => ({
			hidden: shouldShowCustomTitleBar(hidden, mainWindow),
			default: shouldShowCustomTitleBar(config('compact', ActivityBarPosition.DEFAULT), mainWindow),
			hiddenAuxiliary: shouldShowCustomTitleBar(hidden, auxiliaryWindow),
			classicHidden: shouldShowCustomTitleBar(config('classic', ActivityBarPosition.HIDDEN), mainWindow),
			toggleHidden: shouldShowCustomTitleBar(config('toggle', ActivityBarPosition.HIDDEN), mainWindow),
		});

		setFullscreen(true, mainWindow);
		setFullscreen(true, auxiliaryWindow);
		let result: ReturnType<typeof observe>;
		try {
			result = observe();
		} finally {
			setFullscreen(false, mainWindow);
			setFullscreen(false, auxiliaryWindow);
		}

		// Only the compact menu needs the title bar: auxiliary windows never host the menu bar, and
		// other menu bar visibilities keep their existing fullscreen behavior.
		assert.deepStrictEqual(result, {
			hidden: compactSupported,
			default: false,
			hiddenAuxiliary: false,
			classicHidden: false,
			toggleHidden: false,
		});
	});

	function createHandoffConfiguration(location: ActivityBarPosition): TestConfigurationService {
		// A native title bar with a custom menu keeps the compact menu bar while allowing the custom title bar to be hidden.
		return new TestConfigurationService({
			window: { titleBarStyle: 'native', menuStyle: 'custom', menuBarVisibility: 'compact', customTitleBarVisibility: 'auto' },
			workbench: { activityBar: { location } }
		});
	}

	function isHandoffSupported(configurationService: TestConfigurationService): boolean {
		// The custom title bar visibility setting does not apply on web, and native macOS always uses the native menu.
		return !isWeb && !isMacintosh && !hasNativeMenu(configurationService) && getMenuBarVisibility(configurationService) === 'compact';
	}

	function setSetting(configurationService: TestConfigurationService, key: string, value: string): void {
		configurationService.setUserConfiguration(key, value);
		configurationService.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: (k: string) => k === key } as IConfigurationChangeEvent);
	}

	for (const location of [ActivityBarPosition.TOP, ActivityBarPosition.HIDDEN]) {
		test(`compact menu leaves the titlebar when the custom title bar is hidden and returns when it is shown, with the activity bar ${location}`, function () {
			const configurationService = createHandoffConfiguration(location);
			if (!isHandoffSupported(configurationService)) {
				this.skip();
			}
			const { part, container } = createTitlebar(configurationService);

			const states: Record<string, { owner: boolean; count: number; compact: boolean }> = {};
			const record = (name: string) => states[name] = { owner: isCompactMenuInTitlebar(configurationService), ...menubarState(container) };
			try {
				record('initial');
				setSetting(configurationService, 'window.customTitleBarVisibility', 'never');
				record('hidden');
				setSetting(configurationService, 'window.customTitleBarVisibility', 'auto');
				record('shown');
				setSetting(configurationService, 'window.customTitleBarVisibility', 'never');
				record('hiddenAgain');
				setSetting(configurationService, 'window.customTitleBarVisibility', 'auto');
				record('shownAgain');

				// 'windowed' hides the custom title bar only while the window is fullscreen.
				setSetting(configurationService, 'window.customTitleBarVisibility', 'windowed');
				record('windowed');
				setFullscreen(true, mainWindow);
				record('fullscreen');
				setFullscreen(false, mainWindow);
				record('exitFullscreen');
				setFullscreen(true, mainWindow);
				record('fullscreenAgain');
				setFullscreen(false, mainWindow);
				record('exitFullscreenAgain');
			} finally {
				setFullscreen(false, mainWindow);
				part.dispose();
			}

			const owned = { owner: true, count: 1, compact: true };
			const released = { owner: false, count: 0, compact: false };
			assert.deepStrictEqual(states, {
				initial: owned,
				hidden: released,
				shown: owned,
				hiddenAgain: released,
				shownAgain: owned,
				windowed: owned,
				fullscreen: released,
				exitFullscreen: owned,
				fullscreenAgain: released,
				exitFullscreenAgain: owned,
			});
		});
	}

	function createTitlebar(configurationService: TestConfigurationService, partCtor: typeof BrowserTitlebarPart = BrowserTitlebarPart, configure?: (instantiationService: TestInstantiationService) => void) {
		const root = document.createElement('div');
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IHostService, new TestHostService());
		instantiationService.stub(IContextMenuService, new TestContextMenuService());
		instantiationService.stub(IWorkbenchLayoutService, new class extends TestLayoutService {
			override getContainer(): HTMLElement { return root; }
		}());
		stubMenubarServices(instantiationService);
		instantiationService.stub(IActivityService, new TestActivityService());
		// Render the activity actions as plain items: their real view items need account services.
		instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override readonly onDidChange = Event.None;
			override lookUp(_menu: unknown, id: unknown): IActionViewItemFactory | undefined {
				return id === ACCOUNTS_ACTIVITY_ID || id === GLOBAL_ACTIVITY_ID ? (action, options) => new ActionViewItem(undefined, action, options) : undefined;
			}
		}());
		instantiationService.stubInstance(WindowTitle, { dispose() { } });
		configure?.(instantiationService);
		const groups = new class extends mock<IEditorGroupsContainer>() {
			override onDidChangeEditorPartOptions = Event.None;
			override partOptions = { editorActionsLocation: EditorActionsLocation.DEFAULT, showTabs: EditorTabsMode.MULTIPLE } as IEditorPartOptions;
		}();
		const part = instantiationService.createInstance(partCtor, Parts.TITLEBAR_PART, mainWindow, groups);
		const container = document.createElement('div');
		part.create(container);
		return { part, container };
	}

	function setConfiguration(configurationService: TestConfigurationService, menuBarVisibility: string, location: string): void {
		configurationService.setUserConfiguration('window.menuBarVisibility', menuBarVisibility);
		configurationService.setUserConfiguration('workbench.activityBar.location', location);
		const keys = ['window.menuBarVisibility', 'workbench.activityBar.location'];
		configurationService.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: (key: string) => keys.includes(key) } as IConfigurationChangeEvent);
	}

	function menubarState(container: HTMLElement) {
		const menubars = container.querySelectorAll('.menubar');
		return { count: menubars.length, compact: menubars.length === 1 && menubars[0].classList.contains('compact') };
	}

	test('keeps the menu layer opaque when the title bar changes color or recreates the menu', function () {
		const config = new TestConfigurationService({ window: { menuBarVisibility: 'classic' } });
		if (hasNativeMenu(config)) {
			this.skip();
		}
		const theme = new TestThemeService(new TestColorTheme({ [TITLE_BAR_ACTIVE_BACKGROUND]: '#112233' }));
		const { part, container } = createTitlebar(config, BrowserTitlebarPart, service => service.stub(IThemeService, theme));
		store.add(part);
		const background = () => container.querySelector<HTMLElement>('.menubar')?.style.backgroundColor;
		const initial = background();
		theme.setTheme(new TestColorTheme({ [TITLE_BAR_ACTIVE_BACKGROUND]: '#22334480' }));
		const updated = background();
		setConfiguration(config, 'compact', ActivityBarPosition.DEFAULT);
		setConfiguration(config, 'classic', ActivityBarPosition.DEFAULT);
		assert.deepStrictEqual({ initial, updated, recreated: background() }, {
			initial: 'rgb(17, 34, 51)',
			updated: container.style.backgroundColor,
			recreated: container.style.backgroundColor,
		});
	});

	test('installs, recreates and removes the menu bar as compact ownership changes', () => {
		const configurationService = new TestConfigurationService({
			window: { menuBarVisibility: 'classic' },
			workbench: { activityBar: { location: ActivityBarPosition.DEFAULT } }
		});
		const compactSupported = getMenuBarVisibility(new TestConfigurationService({ window: { menuBarVisibility: 'compact' } })) === 'compact';
		// Mirrors the production install guard: native menus (e.g. native macOS) never get a custom menu bar.
		const customSupported = !hasNativeMenu(new TestConfigurationService({ window: { menuBarVisibility: 'classic' } })) && (!isMacintosh || isWeb);
		const { part, container } = createTitlebar(configurationService);

		const states: Record<string, { count: number; compact: boolean }> = { classic: menubarState(container) };
		setConfiguration(configurationService, 'compact', ActivityBarPosition.TOP);
		states.compactTop = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.DEFAULT);
		states.compactDefault = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.TOP);
		states.compactTopAgain = menubarState(container);
		setConfiguration(configurationService, 'classic', ActivityBarPosition.TOP);
		states.classicAgain = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.TOP);
		states.compactTopThird = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.BOTTOM);
		states.compactBottom = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.HIDDEN);
		states.compactHidden = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.DEFAULT);
		states.compactDefaultAgain = menubarState(container);
		part.dispose();

		const none = { count: 0, compact: false };
		const classic = customSupported ? { count: 1, compact: false } : none;
		const titlebarCompact = customSupported ? { count: 1, compact: compactSupported } : none;
		assert.deepStrictEqual(states, {
			classic,
			compactTop: titlebarCompact,
			compactDefault: compactSupported ? none : classic,
			compactTopAgain: titlebarCompact,
			classicAgain: classic,
			compactTopThird: titlebarCompact,
			compactBottom: titlebarCompact,
			compactHidden: titlebarCompact,
			compactDefaultAgain: compactSupported ? none : classic,
		});
	});

	test('updates the layout control as its submenus change, so that their dropdowns do not show entries that are gone', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const layoutsMenu = new MenuId('TestLayoutControlSubmenu');
		store.add(MenuRegistry.appendMenuItem(MenuId.LayoutControlMenu, { submenu: layoutsMenu, title: 'Layouts', group: 'navigation' }));
		store.add(MenuRegistry.appendMenuItem(layoutsMenu, { command: { id: 'test.layout.default', title: 'Default' }, order: 1 }));
		const debugEntry = store.add(MenuRegistry.appendMenuItem(layoutsMenu, { command: { id: 'test.layout.debug', title: 'Debug' }, order: 2 }));
		const { part } = createTitlebar(new TestConfigurationService({ window: { menuBarVisibility: 'hidden' } }), BrowserTitlebarPart, instantiationService => {
			// The layout control comes from the menu registry, the other menus of the title bar stay as stubbed
			instantiationService.stub(IContextKeyService, store.add(new ContextKeyService(instantiationService.get(IConfigurationService))));
			const menuService = store.add(instantiationService.createInstance(MenuService));
			const otherMenus = instantiationService.get(IMenuService);
			instantiationService.stub(IMenuService, new class extends TestMenuService {
				override createMenu(id: MenuId, contextKeyService: IContextKeyService, options?: IMenuCreateOptions): IMenu {
					return id === MenuId.LayoutControlMenu ? menuService.createMenu(id, contextKeyService, options) : otherMenus.createMenu(id, contextKeyService, options);
				}
			}());
		});
		const layouts = () => {
			const toolBar = Reflect.get(part, 'actionToolBar') as WorkbenchToolBar;
			const actions = Array.from({ length: toolBar.getItemsLength() }, (_, index) => toolBar.getItemAction(index));
			const layoutControl = actions.find((action): action is SubmenuItemAction => action instanceof SubmenuItemAction && action.item.submenu === layoutsMenu);
			return layoutControl?.actions.map(action => action.label);
		};
		const initial = layouts();

		// Another window deletes the layout Debug and creates the layout Review, while the title bar keeps its menu, which rebuilds and
		// reports the change, each after a delay
		debugEntry.dispose();
		store.add(MenuRegistry.appendMenuItem(layoutsMenu, { command: { id: 'test.layout.review', title: 'Review' }, order: 3 }));
		await timeout(200);
		const changed = layouts();
		part.dispose();

		assert.deepStrictEqual({ initial, changed }, { initial: ['Default', 'Debug'], changed: ['Default', 'Review'] });
	}));

	test('does not install a custom menu bar when the platform does not support one', () => {
		class UnsupportedTitlebarPart extends BrowserTitlebarPart {
			protected override get supportsCustomMenubar(): boolean { return false; }
		}
		const configurationService = new TestConfigurationService({
			window: { menuBarVisibility: 'classic' },
			workbench: { activityBar: { location: ActivityBarPosition.DEFAULT } }
		});
		const { part, container } = createTitlebar(configurationService, UnsupportedTitlebarPart);

		const initial = menubarState(container);
		setConfiguration(configurationService, 'compact', ActivityBarPosition.TOP);
		const compactTop = menubarState(container);
		part.dispose();

		assert.deepStrictEqual({ initial, compactTop }, {
			initial: { count: 0, compact: false },
			compactTop: { count: 0, compact: false },
		});
	});

	for (const location of [ActivityBarPosition.TOP, ActivityBarPosition.BOTTOM, ActivityBarPosition.HIDDEN]) {
		test(`titlebar-owned compact menu opens rightward and downward with the activity bar location ${location} and the sidebar on the right`, function () {
			const compactSupported = getMenuBarVisibility(new TestConfigurationService({ window: { menuBarVisibility: 'compact' } })) === 'compact';
			const customSupported = !hasNativeMenu(new TestConfigurationService({ window: { menuBarVisibility: 'classic' } })) && (!isMacintosh || isWeb);
			if (!compactSupported || !customSupported) {
				this.skip();
			}
			const configurationService = new TestConfigurationService({
				window: { menuBarVisibility: 'compact' },
				workbench: { activityBar: { location }, sideBar: { location: 'right' } }
			});
			const { part, container } = createTitlebar(configurationService);
			mainWindow.document.body.appendChild(container);

			try {
				const button = container.querySelector<HTMLElement>('.menubar.compact .menubar-menu-button');
				const title = button?.querySelector<HTMLElement>('.menubar-menu-title');
				button?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
				const holder = container.querySelector<HTMLElement>('.menubar-menu-items-holder');
				const result = {
					opened: !!holder,
					opensLeftward: holder?.style.left === 'auto',
					opensDownward: holder?.style.top === `${title?.getBoundingClientRect().top}px`,
				};

				assert.deepStrictEqual(result, { opened: true, opensLeftward: false, opensDownward: true });
			} finally {
				container.remove();
				part.dispose();
			}
		});
	}

	test('counter-zooms titlebar menus once without shrinking dropdown buttons or nested submenus', () => {
		const workbench = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => workbench.remove()));
		workbench.className = 'monaco-workbench';
		const titlebar = workbench.appendChild(mainWindow.document.createElement('div'));
		titlebar.className = 'part titlebar';
		titlebar.style.setProperty('--zoom-factor', '0.8');
		const titlebarContainer = titlebar.appendChild(mainWindow.document.createElement('div'));
		titlebarContainer.className = 'titlebar-container counter-zoom';
		const toolbar = titlebarContainer.appendChild(mainWindow.document.createElement('div'));
		toolbar.className = 'monaco-toolbar';
		const splitItem = toolbar.appendChild(mainWindow.document.createElement('div'));
		splitItem.className = 'monaco-dropdown-with-primary';
		const primary = splitItem.appendChild(mainWindow.document.createElement('div'));
		primary.className = 'action-container';
		primary.style.cssText = 'width: 20px; height: 24px;';
		const dropdown = splitItem.appendChild(mainWindow.document.createElement('div'));
		dropdown.className = 'dropdown-action-container';
		dropdown.style.cssText = 'width: 16px; height: 24px;';
		const shadowHost = dropdown.appendChild(mainWindow.document.createElement('div'));
		shadowHost.className = 'shadow-root-host';
		const contextView = titlebarContainer.appendChild(mainWindow.document.createElement('div'));
		contextView.className = 'context-view';
		const appendSubmenu = (parent: HTMLElement) => {
			const submenu = parent.appendChild(mainWindow.document.createElement('div'));
			submenu.className = 'monaco-submenu menubar-menu-items-holder context-view';
			return submenu;
		};
		const contextViewSubmenu = appendSubmenu(appendSubmenu(contextView));
		const menubarButton = titlebarContainer.appendChild(mainWindow.document.createElement('div'));
		menubarButton.className = 'menubar';
		const menubarButtonInner = menubarButton.appendChild(mainWindow.document.createElement('div'));
		menubarButtonInner.className = 'menubar-menu-button';
		const menubarHolder = menubarButtonInner.appendChild(mainWindow.document.createElement('div'));
		menubarHolder.className = 'menubar-menu-items-holder monaco-menu-container';
		const menubarSubmenu = appendSubmenu(appendSubmenu(menubarHolder));
		const zoomOf = (element: HTMLElement) => mainWindow.getComputedStyle(element).getPropertyValue('zoom');

		assert.deepStrictEqual({
			primaryWidth: Math.round(primary.getBoundingClientRect().width),
			dropdownWidth: Math.round(dropdown.getBoundingClientRect().width),
			shadowHostZoom: zoomOf(shadowHost),
			contextViewZoom: zoomOf(contextView),
			nestedContextViewSubmenuZooms: [zoomOf(contextViewSubmenu.parentElement!), zoomOf(contextViewSubmenu)],
			menubarHolderZoom: zoomOf(menubarHolder),
			nestedMenubarSubmenuZooms: [zoomOf(menubarSubmenu.parentElement!), zoomOf(menubarSubmenu)],
		}, {
			primaryWidth: 25,
			dropdownWidth: 20,
			shadowHostZoom: '0.8',
			contextViewZoom: '0.8',
			nestedContextViewSubmenuZooms: ['1', '1'],
			menubarHolderZoom: '0.8',
			nestedMenubarSubmenuZooms: ['1', '1'],
		});
	});
});

function createMeasuredElement(clientWidth: () => number, scrollWidth: () => number): HTMLElement {
	const element = mainWindow.document.createElement('div');
	Object.defineProperties(element, {
		clientWidth: { get: clientWidth },
		scrollWidth: { get: scrollWidth },
	});
	return element;
}

function visibleWidth(element: HTMLElement, width: number): number {
	return element.classList.contains('overflowing') || element.classList.contains('has-no-actions') ? 0 : width;
}
