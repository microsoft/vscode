/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { $, append, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { IAnchor } from '../../../../../base/browser/ui/contextview/contextview.js';
import { MenuContentAction } from '../../../../../base/browser/ui/menu/menu.js';
import { SplitView } from '../../../../../base/browser/ui/splitview/splitview.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Color } from '../../../../../base/common/color.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, isDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isLinux } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastDeepPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IShellLaunchConfig } from '../../../../../platform/terminal/common/terminal.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { ResourceLabels } from '../../../../browser/labels.js';
import { TestTerminalGroupService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ITerminalChatService, ITerminalConfigurationService, ITerminalEditingService, ITerminalGroup, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../browser/terminal.js';
import { ITerminalAppearanceCustomization } from '../../browser/terminalActions.js';
import { TerminalTabbedView } from '../../browser/terminalTabbedView.js';
import { getColorClass, getColorStyleContent, getCustomColorStyleContent, getStandardColors } from '../../browser/terminalIcon.js';
import { TerminalTabList, TerminalTabsAccessibilityProvider } from '../../browser/terminalTabsList.js';
import { ITerminalConfiguration } from '../../common/terminal.js';
import '../../browser/media/terminal.css';

function createInstance(instanceId: number, title: string, hostLabel?: string): ITerminalInstance {
	return new class extends mock<ITerminalInstance>() {
		override readonly instanceId = instanceId;
		override readonly title = title;
		override readonly shellLaunchConfig: IShellLaunchConfig = { hostLabel };
	};
}

suite('TerminalTabsAccessibilityProvider', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('labels name the remote host a terminal runs on', () => {
		const local = createInstance(1, 'zsh');
		const remote = createInstance(2, 'bash', 'devbox');
		const split = [createInstance(3, 'node', 'devbox'), createInstance(4, 'zsh')];
		const provider = new TerminalTabsAccessibilityProvider(new class extends mock<ITerminalGroupService>() {
			override getGroupForInstance(instance: ITerminalInstance): ITerminalGroup {
				const terminalInstances = split.includes(instance) ? split : [instance];
				return new class extends mock<ITerminalGroup>() {
					override readonly terminalInstances = terminalInstances;
				};
			}
		});

		assert.deepStrictEqual([local, remote, ...split].map(instance => provider.getAriaLabel(instance)), [
			'Terminal 1 zsh',
			'Terminal 2 bash on devbox',
			'Terminal 3 node on devbox, split 1 of 2',
			'Terminal 4 zsh, split 2 of 2',
		]);
	});
});

suite('TerminalTabbedView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('generates tab icon styles for every normal and bright ANSI color the theme defines', () => {
		const ids = ['', 'Bright'].flatMap(intensity => ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'].map(color => `terminal.ansi${intensity}${color}`));
		const expected = ids.filter(id => id !== 'terminal.ansiYellow');
		const theme = new TestColorTheme(Object.fromEntries(expected.map(id => [id, '#123456'])));
		const styled = (css: string) => ids.filter(id => css.includes(`.${getColorClass(id)}`));
		assert.deepStrictEqual({
			palette: getStandardColors(theme),
			quickPickPalette: getStandardColors(theme, false),
			tabStyles: styled(getColorStyleContent(theme)),
			editorStyles: styled(getColorStyleContent(theme, true)),
		}, { palette: expected, quickPickPalette: expected.filter(id => !id.includes('Bright')), tabStyles: expected, editorStyles: expected });
	});

	test('generates tab icon styles for the custom hex colors terminals use, once each, and for no other value', () => {
		const css = getCustomColorStyleContent(['#12AB34', '#12AB34', 'terminal.ansiRed', '#12345g', 'red;}body{color:red', undefined], new TestColorTheme({}, ColorScheme.HIGH_CONTRAST_DARK));
		assert.deepStrictEqual({
			classes: ['#12AB34', 'terminal.ansiRed'].map(color => getColorClass(color)),
			rules: css.match(/\{ color: [^}]+\}/g),
			tab: css.includes('.file-icon.terminal-tab.terminal-icon-hex-12ab34::before'),
		}, {
			classes: ['terminal-icon-hex-12ab34', 'terminal-icon-terminal_ansiRed'],
			rules: ['{ color: #12AB34 !important; }', '{ color: #12AB34 !important; }'],
			tab: true,
		});
	});

	function createTab(instanceId: number, color?: string): ITerminalInstance {
		return new class extends mock<ITerminalInstance>() {
			override readonly instanceId = instanceId;
			override readonly title = `Terminal ${instanceId}`;
			override readonly color = color;
			override readonly resource = URI.from({ scheme: Schemas.vscodeTerminal, path: `/${instanceId}` });
			override readonly icon = Codicon.terminal;
			override readonly shellLaunchConfig: IShellLaunchConfig = {};
			override readonly statusList = upcastDeepPartial<ITerminalInstance['statusList']>({ statuses: [] });
		};
	}

	function createTabbedView(stubServices?: (instantiationService: TestInstantiationService) => void) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const registeredTerminal = store.add(new Emitter<ITerminalInstance>());
		const hiddenTerminals: ITerminalInstance[] = [];
		instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
			override readonly onAnyInstanceTitleChange = Event.None;
			override readonly onAnyInstanceIconChange = Event.None;
			override readonly onAnyInstancePrimaryStatusChange = Event.None;
			override readonly onDidChangeConnectionState = Event.None;
			override readonly onDidChangeInstances = Event.None;
			override readonly onDidDisposeInstance = Event.None;
			override setContainers(): void { }
			override getPrimaryBackend() { return undefined; }
		});
		instantiationService.stub(ITerminalChatService, new class extends mock<ITerminalChatService>() {
			override readonly onDidRegisterTerminalInstanceWithToolSession = registeredTerminal.event;
			override getToolSessionTerminalInstances() { return hiddenTerminals; }
		});
		instantiationService.stub(ITerminalEditingService, new class extends mock<ITerminalEditingService>() {
			override isEditable() { return false; }
			override getEditableData() { return undefined; }
			override getEditingTerminal() { return undefined; }
		});
		const groupService = new class extends TestTerminalGroupService {
			override getGroupForInstance(instance: ITerminalInstance): ITerminalGroup {
				return new class extends mock<ITerminalGroup>() {
					override readonly terminalInstances = [instance];
				};
			}
			override instanceIsSplit(): boolean { return false; }
		};
		instantiationService.stub(ITerminalGroupService, groupService);
		instantiationService.stub(ITerminalConfigurationService, new class extends mock<ITerminalConfigurationService>() {
			override readonly config = upcastDeepPartial<ITerminalConfiguration>({ tabs: { enabled: true, hideCondition: 'never', location: 'right' } });
		});
		stubServices?.(instantiationService);

		const root = append(document.body, $('.monaco-workbench'));
		root.style.setProperty('--vscode-spacing-size40', '4px');
		store.add(toDisposable(() => root.remove()));
		const container = append(root, $('.pane-body.integrated-terminal'));
		container.style.width = '500px';
		container.style.height = '200px';
		const createInstanceSpy = spy(instantiationService, 'createInstance');
		store.add(toDisposable(() => createInstanceSpy.restore()));
		const view = store.add(instantiationService.createInstance(TerminalTabbedView, container));
		// Clean up existing unowned list and sash disposables without changing their production lifecycle.
		for (const result of createInstanceSpy.returnValues) {
			if (isDisposable(result) && (result instanceof ResourceLabels || result.constructor.name === 'TerminalTabsDragAndDrop')) {
				store.add(result);
			}
		}
		const sashDisposables = Reflect.get(view, '_sashDisposables');
		if (Array.isArray(sashDisposables)) {
			for (const disposable of sashDisposables) {
				if (isDisposable(disposable)) {
					store.add(disposable);
				}
			}
		}
		const splitView = Reflect.get(view, '_splitView');
		assert.ok(splitView instanceof SplitView);
		store.add(splitView);
		const list = Reflect.get(view, '_tabList');
		assert.ok(list instanceof TerminalTabList);
		view.layout(500, 200);
		return { view, container, groupService, list, hiddenTerminals, registeredTerminal };
	}

	test('colors terminal tab names with readable ANSI and custom colors, leaving high contrast to the list', () => {
		const { container, groupService, list } = createTabbedView();
		const instances = [createTab(1, 'terminal.ansiMagenta'), createTab(2, '#fff0f0'), createTab(3)];
		groupService.instances = instances;
		list.refresh();
		const style = append(container, $('style'));
		container.style.color = 'rgb(12, 34, 56)';
		const names = [...container.querySelectorAll<HTMLElement>('.terminal-tabs-entry .label-name')];
		const measure = (type: ColorScheme, background: string, selectedBackground: string) => {
			const theme = new TestColorTheme({
				'panel.background': background,
				'terminal.ansiMagenta': '#a020a0',
				'list.inactiveSelectionBackground': selectedBackground,
			}, type);
			style.textContent = getColorStyleContent(theme, true) + getCustomColorStyleContent(instances.map(instance => instance.color), theme);
			names[1].closest('.monaco-list-row')!.classList.add('selected');
			const [ansi, custom, uncolored] = names.map(name => getWindow(name).getComputedStyle(name).color);
			const customColor = Color.Format.CSS.parse(custom)!;
			return {
				tintedAnsi: ansi !== uncolored,
				readableAnsi: Color.Format.CSS.parse(ansi)!.getContrastRatio(Color.fromHex(background)) >= 4.5,
				tintedCustom: custom !== uncolored,
				readableCustom: customColor.getContrastRatio(Color.fromHex(selectedBackground)) >= 4.5,
			};
		};
		const light = measure(ColorScheme.LIGHT, '#ffffff', '#e4e6f1');
		const dark = measure(ColorScheme.DARK, '#181818', '#37373d');
		const highContrast = [ColorScheme.HIGH_CONTRAST_DARK, ColorScheme.HIGH_CONTRAST_LIGHT].map(type => {
			const { tintedAnsi, tintedCustom } = measure(type, '#ffffff', '#ffffff');
			return { tintedAnsi, tintedCustom };
		});
		const colored = { tintedAnsi: true, readableAnsi: true, tintedCustom: true, readableCustom: true };
		assert.deepStrictEqual({ light, dark, highContrast }, {
			light: colored,
			dark: colored,
			highContrast: [{ tintedAnsi: false, tintedCustom: false }, { tintedAnsi: false, tintedCustom: false }],
		});
	});

	(isLinux ? test : test.skip)('routes a middle press on an inactive split background to the clicked terminal', () => {
		const { container, groupService } = createTabbedView();
		const groups = container.querySelector<HTMLElement>('.terminal-groups-container')!;
		const received: number[] = [];
		const split = [1, 2].map(instanceId => {
			const pane = append(groups, $('.terminal-split-pane'));
			const domElement = append(pane, $('.terminal-wrapper'));
			return upcastDeepPartial<ITerminalInstance>({
				instanceId, domElement, handleMouseEvent: async () => { received.push(instanceId); }
			});
		});
		groupService.instances = split;
		groupService.activeGroup = upcastDeepPartial<ITerminalGroup>({ terminalInstances: split });
		groupService.activeInstance = split[1];
		const host = append(split[0].domElement, $('.terminal-xterm-host'));
		host.dispatchEvent(new MouseEvent('mousedown', { button: 1, bubbles: true }));
		assert.deepStrictEqual(received, [split[0].instanceId]);
	});

	test('keeps the tab list viewport sized when hidden chat terminals change and the pane expands', async () => {
		const { view, container, groupService, list, hiddenTerminals, registeredTerminal } = createTabbedView();
		const terminal = createInstance(1, 'zsh');

		const tabs = container.querySelector<HTMLElement>('.tabs-container');
		const listElement = container.querySelector<HTMLElement>('.tabs-list');
		assert.ok(tabs && listElement);
		groupService.instances = Array.from({ length: 20 }, (_, index) => createTab(index + 1));
		list.refresh();
		list.reveal(19);
		const measure = () => ({
			gap: listElement.getBoundingClientRect().top - tabs.getBoundingClientRect().top,
			viewport: list.renderHeight,
			height: listElement.clientHeight
		});
		const withoutChat = measure();
		hiddenTerminals.push(terminal);
		registeredTerminal.fire(terminal);
		const withChat = measure();
		hiddenTerminals.length = 0;
		registeredTerminal.fire(terminal);
		const restored = measure();
		assert.deepStrictEqual([withoutChat, withChat, restored], [
			{ gap: 4, viewport: 196, height: 196 },
			{ gap: 4, viewport: 174, height: 174 },
			{ gap: 4, viewport: 196, height: 196 }
		]);
		list.reveal(19);
		const lastRow = listElement.querySelector<HTMLElement>('.monaco-list-row[data-index="19"]');
		assert.ok(lastRow && list.scrollTop > 0 && lastRow.getBoundingClientRect().bottom <= listElement.getBoundingClientRect().bottom);

		container.style.height = '0px';
		view.layout(500, 200);
		assert.strictEqual(list.renderHeight, 0);
		const expanded = Event.toPromise(Event.filter(list.onDidScroll, e => e.heightChanged && e.height === 196), store.add(new DisposableStore()));
		container.style.transition = 'height 80ms linear';
		container.style.height = '200px';
		// The list measures its rounded offsetHeight, so it can report 196 while the box is still a fraction of a pixel short.
		await Promise.all([expanded, ...container.getAnimations().map(animation => animation.finished)]);
		assert.strictEqual(list.renderHeight, listElement.clientHeight);
		list.reveal(19);
		const lastRowAfterExpansion = listElement.querySelector<HTMLElement>('.monaco-list-row[data-index="19"]');
		assert.ok(lastRowAfterExpansion && lastRowAfterExpansion.getBoundingClientRect().bottom <= listElement.getBoundingClientRect().bottom);
	});

	test('Shift+F10, ContextMenu and right click target the focused tab or its selection', () => {
		const events: string[] = [];
		const describeAnchor = (anchor: HTMLElement | StandardMouseEvent | IAnchor | undefined) => isHTMLElement(anchor) ? `row ${anchor.dataset.index}` : anchor instanceof StandardMouseEvent ? 'pointer' : JSON.stringify(anchor);
		const customization = new class extends mock<ITerminalAppearanceCustomization>() {
			override enabled = true;
			override createMenuActions(instances: readonly ITerminalInstance[], _focusTarget: HTMLElement, entryPoint: 'pointerContext' | 'keyboardContext'): MenuContentAction[] {
				events.push(`${entryPoint} for ${instances.map(instance => instance.instanceId).join()}`);
				return [];
			}
		};
		const { groupService, list } = createTabbedView(instantiationService => {
			instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void {
					events.push(`menu at ${describeAnchor(delegate.getAnchor())}`);
					delegate.onHide?.(false);
				}
			});
			instantiationService.stub(ITerminalAppearanceCustomization, customization);
		});
		groupService.instances = [1, 2, 3].map(id => createTab(id));
		list.refresh();
		list.setSelection([0, 1]);
		list.setFocus([1]);
		const press = (key: string, keyCode: number, shiftKey: boolean) => {
			for (const type of ['keydown', 'keyup']) {
				list.getHTMLElement().dispatchEvent(new KeyboardEvent(type, { key, keyCode, shiftKey, bubbles: true, cancelable: true }));
			}
		};
		const rightClick = (index = 1) => list.getHTMLElement().querySelector(`.monaco-list-row[data-index="${index}"]`)?.dispatchEvent(new MouseEvent('contextmenu', { button: 2, detail: 1, clientX: 10, clientY: 20, bubbles: true, cancelable: true }));

		press('F10', 121, true);
		press('ContextMenu', 93, false);
		rightClick();
		rightClick(2);
		press('F10', 121, true);
		press('ContextMenu', 93, false);
		const selection = list.getSelection();
		// Without a focused tab, the keyboard keeps opening no menu
		list.setFocus([]);
		press('F10', 121, true);
		// Without the appearance items, the menu has no rows and the keyboard opens no menu
		customization.enabled = false;
		list.setFocus([1]);
		press('F10', 121, true);
		rightClick();

		assert.deepStrictEqual({ events, selection }, {
			events: [
				'keyboardContext for 2,1', 'menu at row 1',
				'keyboardContext for 2,1', 'menu at row 1',
				'pointerContext for 2,1', 'menu at pointer',
				'pointerContext for 3', 'menu at pointer',
				'keyboardContext for 3', 'menu at row 2',
				'keyboardContext for 3', 'menu at row 2',
				'menu at pointer',
			],
			selection: [0, 1],
		});
	});
});
