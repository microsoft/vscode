/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, addDisposableListener, append, EventType, registerWindow } from '../../../../base/browser/dom.js';
import { ObjectTree } from '../../../../base/browser/ui/tree/objectTree.js';
import { unthemedInboxStyles } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { unthemedButtonStyles } from '../../../../base/browser/ui/button/button.js';
import { unthemedListStyles } from '../../../../base/browser/ui/list/listWidget.js';
import { unthemedToggleStyles } from '../../../../base/browser/ui/toggle/toggle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { isMacintosh, isWeb } from '../../../../base/common/platform.js';
import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { IMarkdownString, MarkdownString } from '../../../../base/common/htmlContent.js';
import { unthemedCountStyles } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { unthemedKeybindingLabelOptions } from '../../../../base/browser/ui/keybindingLabel/keybindingLabel.js';
import { unthemedProgressBarOptions } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { QUICK_INPUT_ITEM_HEIGHT, QUICK_INPUT_ITEM_WITH_DETAIL_HEIGHT, QUICK_INPUT_LIST_SCROLL_INDICATOR_HEIGHT, QUICK_INPUT_RESIZE_WIDTH_INCREMENT } from '../../browser/quickInputConstants.js';
import { QuickInputController } from '../../browser/quickInputController.js';
import { QuickInputService } from '../../browser/quickInputService.js';
import { TestThemeService } from '../../../theme/test/common/testThemeService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureCodeWindow, mainWindow } from '../../../../base/browser/window.js';
import { backButton, IQuickInputStyles, QuickPick } from '../../browser/quickInput.js';
import { IQuickPick, IQuickPickItem, ItemActivation, isKeyModified, NO_KEY_MODS, QuickInputType, QuickPickFocus, QuickPickInput } from '../../common/quickInput.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { IThemeService } from '../../../theme/common/themeService.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { ILayoutService } from '../../../layout/browser/layoutService.js';
import { IContextMenuService, IContextViewService } from '../../../contextview/browser/contextView.js';
import { IListService, ListService, WorkbenchListWidget } from '../../../list/browser/listService.js';
import { IContextKeyService } from '../../../contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { NoMatchingKb } from '../../../keybinding/common/keybindingResolver.js';
import { IKeybindingService } from '../../../keybinding/common/keybinding.js';
import { ContextViewService } from '../../../contextview/browser/contextViewService.js';
import { IAccessibilityService } from '../../../accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../accessibility/test/common/testAccessibilityService.js';
import { IMarkdownRendererService } from '../../../markdown/browser/markdownRenderer.js';
import { HoverService } from '../../../hover/browser/hoverService.js';
import { IHoverService } from '../../../hover/browser/hover.js';
import { NullHoverService } from '../../../hover/test/browser/nullHoverService.js';
import { IOpenerService } from '../../../opener/common/opener.js';
import { getListStyles } from '../../../theme/browser/defaultStyles.js';
import { quickInputListFocusBackground, quickInputListFocusForeground, quickInputListFocusIconForeground } from '../../../theme/common/colorRegistry.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../storage/common/storage.js';

// Sets up an `onShow` listener to allow us to wait until the quick pick is shown (useful when triggering an `accept()` right after launching a quick pick)
// kick this off before you launch the picker and then await the promise returned after you launch the picker.
async function setupWaitTilShownListener(controller: QuickInputController): Promise<void> {
	const result = await raceTimeout(new Promise<boolean>(resolve => {
		const event = controller.onShow(_ => {
			event.dispose();
			resolve(true);
		});
	}), 2000);

	if (!result) {
		throw new Error('Cancelled');
	}
}

const testQuickInputStyles: IQuickInputStyles = {
	button: unthemedButtonStyles,
	countBadge: unthemedCountStyles,
	inputBox: unthemedInboxStyles,
	toggle: unthemedToggleStyles,
	keybindingLabel: unthemedKeybindingLabelOptions,
	list: unthemedListStyles,
	progressBar: unthemedProgressBarOptions,
	widget: {
		quickInputBackground: undefined,
		quickInputForeground: undefined,
		quickInputTitleBackground: undefined,
		widgetBorder: undefined,
		widgetShadow: undefined,
	},
	pickerGroup: {
		pickerGroupBorder: undefined,
		pickerGroupForeground: undefined,
	}
};

suite('QuickInput', () => { // https://github.com/microsoft/vscode/issues/147543
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let controller: QuickInputController;
	let fixture: HTMLElement;
	let instantiationService: TestInstantiationService;
	let getRegisteredLists: () => readonly WorkbenchListWidget[];

	setup(() => {
		fixture = document.createElement('div');
		mainWindow.document.body.appendChild(fixture);
		store.add(toDisposable(() => fixture.remove()));

		instantiationService = new TestInstantiationService();

		// Stub the services the quick input controller needs to function
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		const listService = store.add(new ListService());
		const registrations = sinon.spy(listService, 'register');
		getRegisteredLists = () => registrations.getCalls().map(call => call.args[0]);
		instantiationService.stub(IListService, listService);
		instantiationService.stub(ILayoutService, {
			_serviceBrand: undefined,
			activeContainer: fixture,
			onDidLayoutContainer: Event.None,
			getContainer: () => fixture,
		});
		instantiationService.stub(IContextViewService, store.add(instantiationService.createInstance(ContextViewService)));
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(IKeybindingService, {
			mightProducePrintableCharacter() { return false; },
			softDispatch() { return NoMatchingKb; },
		});

		controller = store.add(instantiationService.createInstance(
			QuickInputController,
			{
				container: fixture,
				idPrefix: 'testQuickInput',
				ignoreFocusOut() { return true; },
				returnFocus() { },
				backKeybindingLabel() { return undefined; },
				setContextKey() { return undefined; },
				linkOpenerDelegate(content) { },
				hoverDelegate: {
					showHover(options, focus) {
						return undefined;
					},
					delay: 200
				},
				styles: {
					button: unthemedButtonStyles,
					countBadge: unthemedCountStyles,
					inputBox: unthemedInboxStyles,
					toggle: unthemedToggleStyles,
					keybindingLabel: unthemedKeybindingLabelOptions,
					list: unthemedListStyles,
					progressBar: unthemedProgressBarOptions,
					widget: {
						quickInputBackground: undefined,
						quickInputForeground: undefined,
						quickInputTitleBackground: undefined,
						widgetBorder: undefined,
						widgetShadow: undefined,
					},
					pickerGroup: {
						pickerGroupBorder: undefined,
						pickerGroupForeground: undefined,
					}
				}
			}
		));

		// initial layout
		controller.layout({ height: 20, width: 40 }, 0);
	});

	teardown(() => {
		sinon.restore();
	});

	test('Quick Input service keeps selected tree rows in the picker palette while keyboard focus moves', () => {
		instantiationService.stub(ILayoutService, {
			activeContainer: fixture,
			activeContainerDimension: { width: 600, height: 500 },
			activeContainerOffset: { top: 0, quickPickTop: 0 },
			onDidLayoutContainer: Event.None,
			onDidLayoutActiveContainer: Event.None,
			onDidChangeActiveContainer: Event.None,
			getContainer: () => fixture,
			focus() { },
		});
		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(IOpenerService, { open: async () => true });
		for (const [id, value] of Object.entries({
			'quickInput-background': '#f8f8f8',
			'quickInput-foreground': '#3b3b3b',
			'quickInputList-focusBackground': '#005fb8',
			'quickInputList-focusForeground': '#ffffff',
			'quickInputList-focusIconForeground': '#ffffff',
			'quickInputList-focusHighlightForeground': '#ffffff',
			'list-activeSelectionBackground': '#e8e8e8',
			'list-activeSelectionForeground': '#000000',
			'list-activeSelectionIconForeground': '#000000',
			'charts-yellow': '#b69500',
		})) {
			fixture.style.setProperty(`--vscode-${id}`, value);
		}
		const service = store.add(instantiationService.createInstance(QuickInputService));
		const picker = store.add(service.createQuickTree());
		picker.setItemTree([
			{ label: '$(check) First match', iconClass: 'codicon codicon-check', iconColor: { id: 'charts.yellow' } },
			{ label: '$(check) Second match', iconClass: 'codicon codicon-check', iconColor: { id: 'charts.yellow' } },
		]);
		picker.show();
		picker.value = 'match';
		const list = fixture.querySelector<HTMLElement>('.quick-input-tree > .monaco-list')!;
		const colors = () => {
			const row = list.querySelector<HTMLElement>('.monaco-list-row.focused')!;
			return {
				keyboardFocus: mainWindow.document.activeElement === list,
				selected: row.classList.contains('selected'),
				background: mainWindow.getComputedStyle(row).backgroundColor,
				label: mainWindow.getComputedStyle(row.querySelector<HTMLElement>('.label-name')!).color,
				icons: Array.from(row.querySelectorAll<HTMLElement>('.codicon'), icon => mainWindow.getComputedStyle(icon).color),
				match: mainWindow.getComputedStyle(row.querySelector<HTMLElement>('.highlight')!).color,
			};
		};
		picker.focus(QuickPickFocus.First);
		const first = colors();
		picker.focus(QuickPickFocus.Last);
		const last = colors();
		list.querySelector('.monaco-list-row.focused')!.classList.add('hovered');
		const hovered = colors();
		picker.focusOnInput();
		const inactive = colors();
		const selectedColors = {
			keyboardFocus: true,
			selected: true,
			background: 'rgb(0, 95, 184)',
			label: 'rgb(255, 255, 255)',
			icons: ['rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
			match: 'rgb(255, 255, 255)',
		};

		assert.deepStrictEqual({ first, last, hovered, inactive }, {
			first: selectedColors,
			last: selectedColors,
			hovered: selectedColors,
			inactive: { ...selectedColors, keyboardFocus: false },
		});
	});

	for (const kind of ['list', 'tree'] as const) {
		test(`focused ${kind} item icons use the selection foreground instead of their item color`, () => {
			controller.layout({ height: 500, width: 600 }, 0);
			controller.applyStyles({
				...testQuickInputStyles,
				widget: { ...testQuickInputStyles.widget, quickInputForeground: 'var(--vscode-quickInput-foreground)' },
				list: getListStyles({
					listFocusForeground: quickInputListFocusForeground,
					listInactiveFocusForeground: quickInputListFocusForeground,
					listInactiveSelectionIconForeground: quickInputListFocusIconForeground,
					listFocusBackground: quickInputListFocusBackground,
					listInactiveFocusBackground: quickInputListFocusBackground,
					listInactiveSelectionForeground: quickInputListFocusForeground,
					listInactiveSelectionBackground: quickInputListFocusBackground,
				}),
			});
			const items = [
				{ id: 'first', label: 'First', iconClass: 'codicon codicon-check', iconColor: { id: 'charts.yellow' } },
				{ id: 'second', label: 'Second', iconClass: 'codicon codicon-check', iconColor: { id: 'charts.yellow' } },
			];
			const picker = store.add(kind === 'list' ? controller.createQuickPick() : controller.createQuickTree());
			if (picker.type === QuickInputType.QuickTree) {
				picker.setItemTree(items);
			} else {
				picker.items = items;
			}
			picker.show();
			fixture.style.setProperty('--vscode-charts-yellow', '#b69500');
			const colors = () => Array.from(fixture.querySelectorAll<HTMLElement>(`.quick-input-${kind} .monaco-list-row`), row => ({
				focused: row.classList.contains('focused'),
				label: mainWindow.getComputedStyle(row.querySelector<HTMLElement>('.label-name')!).color,
				icon: mainWindow.getComputedStyle(row.querySelector<HTMLElement>(`.quick-input-${kind}-icon`)!).color,
			}));
			const states = [];
			for (const [foreground, background, rest] of [
				['#ffffff', '#0069cc', '#202020'],
				['#ffffff', '#297aa0', '#bfbfbf'],
				['#ffffff', '#000000', '#ffffff'],
				['#000000', '#ffffff', '#000000'],
			]) {
				fixture.style.setProperty('--vscode-quickInput-foreground', rest);
				fixture.style.setProperty('--vscode-quickInputList-focusForeground', foreground);
				fixture.style.setProperty('--vscode-quickInputList-focusIconForeground', foreground);
				fixture.style.setProperty('--vscode-quickInputList-focusBackground', background);
				fixture.style.setProperty('--vscode-list-activeSelectionForeground', foreground);
				fixture.style.setProperty('--vscode-list-activeSelectionBackground', background);
				picker.focus(QuickPickFocus.First);
				const first = colors();
				picker.focus(QuickPickFocus.Last);
				const second = colors();
				states.push({ first, second });
			}
			assert.deepStrictEqual(states, [
				['rgb(255, 255, 255)', 'rgb(32, 32, 32)'],
				['rgb(255, 255, 255)', 'rgb(191, 191, 191)'],
				['rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
				['rgb(0, 0, 0)', 'rgb(0, 0, 0)'],
			].map(([focused, rest]) => ({
				first: [{ focused: true, label: focused, icon: focused }, { focused: false, label: rest, icon: 'rgb(182, 149, 0)' }],
				second: [{ focused: false, label: rest, icon: 'rgb(182, 149, 0)' }, { focused: true, label: focused, icon: focused }],
			})));

			fixture.style.setProperty('--vscode-quickInputList-focusIconForeground', '#00ff00');
			const overridden = colors()[1].icon;
			fixture.style.removeProperty('--vscode-quickInputList-focusIconForeground');
			assert.deepStrictEqual({ overridden, inherited: colors()[1].icon }, { overridden: 'rgb(0, 255, 0)', inherited: 'rgb(0, 0, 0)' });
		});

		test(`filtered ${kind} matches follow the focused highlight color as focus moves`, () => {
			controller.layout({ height: 500, width: 600 }, 0);
			fixture.style.setProperty('--vscode-list-highlightForeground', '#0066bf');
			fixture.style.setProperty('--vscode-list-focusHighlightForeground', '#0066bf');
			fixture.style.setProperty('--vscode-quickInputList-focusHighlightForeground', '#ffffff');
			controller.applyStyles({
				...testQuickInputStyles,
				list: {
					...unthemedListStyles,
					listFocusBackground: '#005fb8',
					listInactiveFocusBackground: '#005fb8',
				},
			});
			const items = [
				{ label: 'First match', description: 'Match description' },
				{ label: 'Second match', description: 'Match description' },
			];
			const picker = store.add(kind === 'list' ? controller.createQuickPick() : controller.createQuickTree());
			if (picker.type === QuickInputType.QuickTree) {
				picker.setItemTree(items);
			} else {
				picker.items = items;
			}
			picker.matchOnDescription = true;
			picker.show();
			picker.value = 'match';
			const colors = () => Array.from(fixture.querySelectorAll<HTMLElement>(`.quick-input-${kind} .monaco-list-row`), row =>
				Array.from(row.querySelectorAll<HTMLElement>('.highlight'), highlight => mainWindow.getComputedStyle(highlight).color));
			picker.focus(QuickPickFocus.First);
			const first = colors();
			picker.focus(QuickPickFocus.Last);
			const last = colors();
			fixture.style.setProperty('--vscode-quickInputList-focusHighlightForeground', '#00ff00');

			assert.deepStrictEqual({ first, last, customized: colors() }, {
				first: [['rgb(255, 255, 255)', 'rgb(255, 255, 255)'], ['rgb(0, 102, 191)', 'rgb(0, 102, 191)']],
				last: [['rgb(0, 102, 191)', 'rgb(0, 102, 191)'], ['rgb(255, 255, 255)', 'rgb(255, 255, 255)']],
				customized: [['rgb(0, 102, 191)', 'rgb(0, 102, 191)'], ['rgb(0, 255, 0)', 'rgb(0, 255, 0)']],
			});
		});
	}

	test('tracks the modifier keys of a window registered before it was created, such as an auxiliary window opened before the first quick input, as of the windows registered after', () => {
		const iframe = mainWindow.document.body.appendChild(mainWindow.document.createElement('iframe'));
		store.add(toDisposable(() => iframe.remove()));
		const auxiliaryWindow = iframe.contentWindow!;
		ensureCodeWindow(auxiliaryWindow, mainWindow.vscodeWindowId + 3000);
		store.add(registerWindow(auxiliaryWindow));
		const created = store.add(instantiationService.createInstance(QuickInputController, Reflect.get(controller, 'options')));
		const pick = store.add(created.createQuickPick());

		auxiliaryWindow.dispatchEvent(new auxiliaryWindow.KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
		const pressed = pick.keyMods.alt;
		auxiliaryWindow.dispatchEvent(new auxiliaryWindow.KeyboardEvent('keyup', { key: 'Alt', altKey: false }));

		assert.deepStrictEqual({ pressed, released: pick.keyMods.alt }, { pressed: true, released: false });
	});

	test('a quick pick with hidden input names the focused list from its title unless explicitly labelled', () => {
		const picker = store.add(controller.createQuickPick());
		picker.title = 'When to Send';
		picker.placeholder = 'Filter times';
		picker.hideInput = true;
		picker.items = [{ label: 'In 5 Minutes' }];
		picker.show();

		const list = mainWindow.document.activeElement;
		const titleLabel = list?.getAttribute('aria-label');
		picker.ariaLabel = 'Delivery options';
		assert.deepStrictEqual([list?.getAttribute('role'), titleLabel, list?.getAttribute('aria-label')], ['listbox', 'When to Send', 'Delivery options']);
	});

	test('opening a picker after quick navigation focuses the caret without selecting the prefix', () => {
		const navigation = store.add(controller.createQuickPick());
		navigation.hideInput = true;
		navigation.show();
		navigation.hide();

		const input = fixture.querySelector<HTMLInputElement>('.quick-input-box input')!;
		const selectAll = sinon.spy(input, 'select');
		const picker = store.add(controller.createQuickPick());
		picker.value = '>';
		picker.valueSelection = [1, 1];
		picker.show();

		// A temporary select-all replaces X11 PRIMARY even if the final selection is collapsed.
		assert.deepStrictEqual({
			selectedAll: selectAll.called,
			focused: mainWindow.document.activeElement === input,
			selection: picker.valueSelection,
		}, { selectedAll: false, focused: true, selection: [1, 1] });
	});

	test('removes its widget from the container when disposed', () => {
		const pick = store.add(controller.createQuickPick());
		pick.show();
		pick.hide();
		const attachedBefore = fixture.querySelectorAll('.quick-input-widget').length;
		controller.dispose();
		assert.deepStrictEqual({ attachedBefore, attachedAfter: fixture.querySelectorAll('.quick-input-widget').length }, { attachedBefore: 1, attachedAfter: 0 });
	});

	test('custom content is exclusive to QuickWidget and cleared when switching controls', () => {
		const widget = store.add(controller.createQuickWidget());
		const content = mainWindow.document.createElement('div');
		widget.widget = content;
		widget.show();
		const controls = [
			store.add(controller.createQuickPick()),
			store.add(controller.createInputBox()),
			store.add(controller.createQuickTree()),
		];
		const states = controls.map(control => {
			widget.show();
			control.show();
			return { supportsWidget: Reflect.has(control, 'widget'), contentAttached: content.isConnected };
		});
		assert.deepStrictEqual(states, controls.map(() => ({ supportsWidget: false, contentAttached: false })));
	});

	test('quick tree checkbox clicks retain focus and selection when listeners replace items', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickTree());
		picker.sortByLabel = false;
		picker.setItemTree([
			{ id: 'first', label: 'First', checked: false },
			{ id: 'second', label: 'Second', checked: false },
		]);
		store.add(picker.onDidChangeCheckboxState(() => {
			picker.setItemTree(picker.itemTree.map(item => ({ ...item })));
		}));
		picker.show();
		const list = fixture.querySelector<HTMLElement>('.quick-input-tree > .monaco-list')!;
		const tree = getRegisteredLists().find(widget => widget.getHTMLElement() === list);
		if (!(tree instanceof ObjectTree)) {
			throw new Error('Expected the Quick Input tree');
		}
		fixture.querySelectorAll<HTMLElement>('.quick-input-tree-entry .monaco-checkbox')[1].click();
		const replacement = picker.itemTree[1];
		assert.deepStrictEqual({
			checked: picker.checkedLeafItems.map(item => item.id),
			focused: tree.getFocus()[0] === replacement,
			selected: tree.getSelection()[0] === replacement,
		}, { checked: ['second'], focused: true, selected: true });
	});

	test('quick tree active items follow the tree focus when the focused item is removed', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickTree());
		picker.sortByLabel = false;
		picker.setItemTree([
			{ id: 'server', label: 'Server', children: [{ id: 'update', label: 'Update' }] },
		]);
		picker.show();
		picker.focus(QuickPickFocus.Last);
		const before = picker.activeItems.map(item => item.id);
		picker.setItemTree([
			{ id: 'server', label: 'Server', children: [{ id: 'first', label: 'First' }, { id: 'second', label: 'Second' }] },
		]);
		assert.deepStrictEqual({ before, after: picker.activeItems.map(item => item.id) }, { before: ['update'], after: [] });
	});

	test('quick widgets retain their content when shown again without disturbing focus on updates', () => {
		const picker = store.add(controller.createQuickWidget());
		const content = mainWindow.document.createElement('input');
		picker.widget = content;
		picker.show();
		content.focus();
		picker.title = 'Updated title';
		const focusedDuringUpdate = mainWindow.document.activeElement === content;
		picker.hide();
		picker.show();
		assert.deepStrictEqual({
			focusedDuringUpdate,
			reattached: fixture.querySelector('.quick-input-html-widget')?.firstElementChild === content,
		}, { focusedDuringUpdate: true, reattached: true });
	});

	for (const action of ['click', 'next', 'previous']) {
		test(`filtered action headers focus the first visible command (${action})`, async () => {
			controller.layout({ height: 500, width: 600 }, 0);
			const picker = store.add(controller.createQuickPick({ useSeparators: true }));
			picker.sortByLabel = false;
			const visible = { label: 'hit one' };
			const other = { label: 'hit two' };
			picker.items = [
				{ type: 'separator', label: 'Commands', buttons: [{ iconClass: 'codicon-add', tooltip: 'Add' }] },
				{ label: 'hidden command' }, visible,
				{ type: 'separator', label: 'Other commands', buttons: [{ iconClass: 'codicon-add', tooltip: 'Add' }] },
				other,
			];
			picker.value = 'hit';
			picker.show();
			if (action === 'click') {
				fixture.querySelector<HTMLElement>('.quick-input-list-separator-as-item')!.click();
			} else {
				picker.activeItems = [other];
				picker.focus(action === 'next' ? QuickPickFocus.NextSeparator : QuickPickFocus.PreviousSeparator);
			}
			let accepted: string[] = [];
			store.add(picker.onDidAccept(() => accepted = picker.activeItems.map(item => item.label)));
			await controller.accept();
			assert.deepStrictEqual({
				active: picker.activeItems.map(item => item.label),
				accepted,
			}, { active: ['hit one'], accepted: ['hit one'] });
		});
	}

	test('items without icon support show icon syntax as text', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick());
		const text = '$(document).ready()';
		const rows = () => Array.from(fixture.querySelectorAll<HTMLElement>('.quick-input-list .monaco-list-row'), row => ({
			texts: Array.from(row.querySelectorAll<HTMLElement>('.label-name, .label-description'), element => element.textContent),
			icons: row.querySelectorAll('.codicon-document').length,
			highlights: Array.from(row.querySelectorAll<HTMLElement>('.highlight'), element => element.textContent),
			ariaLabel: row.getAttribute('aria-label'),
		}));
		picker.items = [
			{ label: text, description: text, detail: text },
			{ label: text, description: text, detail: text, supportIcons: false },
		];
		picker.show();
		const all = rows();
		picker.matchOnDescription = picker.matchOnDetail = true;
		picker.value = 'document';
		const filtered = rows();

		// Pickers that filter on their own provide the highlights
		picker.matchOnLabel = picker.matchOnDescription = picker.matchOnDetail = picker.sortByLabel = false;
		picker.items = [{ label: text, description: text, detail: text, supportIcons: false, highlights: { label: [{ start: 2, end: 10 }] } }];

		assert.deepStrictEqual({ all, filtered, provided: rows() }, {
			all: [
				{ texts: ['.ready()', '.ready()', '.ready()'], icons: 3, highlights: [], ariaLabel: 'document .ready(), document .ready(), document .ready()' },
				{ texts: [text, text, text], icons: 0, highlights: [], ariaLabel: `${text}, ${text}, ${text}` },
			],
			filtered: [{ texts: [text, text, text], icons: 0, highlights: ['document', 'document', 'document'], ariaLabel: `${text}, ${text}, ${text}` }],
			provided: [{ texts: [text, text, text], icons: 0, highlights: ['document'], ariaLabel: `${text}, ${text}, ${text}` }],
		});
	});

	test('labelled separators keep their inline labels and button separators keep their header height', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		picker.items = [
			{ type: 'separator', label: 'Inline section' }, { label: 'First item' },
			{ type: 'separator', label: 'Section with actions', buttons: [{ iconClass: 'codicon-add', tooltip: 'Add' }] }, { label: 'Second item' },
		];
		picker.show();
		const header = fixture.querySelector<HTMLElement>('.quick-input-list-separator-as-item')!;
		picker.focus(QuickPickFocus.Next);
		assert.deepStrictEqual({
			inline: fixture.querySelector('.quick-input-list-entry .quick-input-list-separator')?.textContent,
			headerHeight: header.getBoundingClientRect().height,
			dividers: fixture.querySelectorAll('.quick-input-list-separator-empty').length,
			active: picker.activeItems.map(item => item.label),
		}, { inline: 'Inline section', headerHeight: 30, dividers: 0, active: ['Second item'] });
	});

	test('previous section targets visible matches instead of hidden first children', async () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		picker.items = [{ label: 'apple' }, { type: 'separator' }, { label: 'berry' }, { label: 'apricot' }];
		picker.sortByLabel = false;
		picker.value = 'a';
		picker.show();
		picker.focus(QuickPickFocus.PreviousSeparator);
		let accepted: string[] = [];
		store.add(picker.onDidAccept(() => accepted = picker.activeItems.map(item => item.label)));
		await controller.accept();
		assert.deepStrictEqual({
			active: picker.activeItems.map(item => item.label),
			accepted,
			focused: fixture.querySelector('.monaco-list-row.focused .label-name')?.textContent,
		}, { active: ['apricot'], accepted: ['apricot'], focused: 'apricot' });
	});

	test('previous section moves to the current section start before the preceding section', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		picker.items = [
			{ label: 'A1' }, { label: 'A2' }, { type: 'separator' }, { label: 'B1' }, { label: 'B2' },
		];
		picker.show();
		picker.focus(QuickPickFocus.Last);
		const active: string[][] = [];
		for (let index = 0; index < 3; index++) {
			picker.focus(QuickPickFocus.PreviousSeparator);
			active.push(picker.activeItems.map(item => item.label));
		}
		assert.deepStrictEqual(active, [['B1'], ['A1'], ['B1']]);
	});

	test('next section wraps to the first visible item when filtering hides the original first item', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		const first = { label: 'hit one' };
		const last = { label: 'hit two' };
		picker.items = [{ label: 'hidden' }, first, { type: 'separator' }, last];
		picker.sortByLabel = false;
		picker.value = 'hit';
		picker.show();
		picker.activeItems = [last];
		const active: string[][] = [];
		for (let index = 0; index < 3; index++) {
			picker.focus(QuickPickFocus.NextSeparator);
			active.push(picker.activeItems.map(item => item.label));
		}
		assert.deepStrictEqual(active, [['hit one'], ['hit two'], ['hit one']]);
	});

	test('moving up from the first item reveals the final item below an action header', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		const first = { label: 'First' };
		const last = { label: 'Last' };
		picker.items = [
			first,
			...Array.from({ length: 30 }, (_, index) => ({ label: `Item ${index}` })),
			{ type: 'separator', label: 'Actions', buttons: [{ iconClass: 'codicon-add', tooltip: 'Add' }] },
			last,
		];
		picker.show();
		const list = fixture.querySelector<HTMLElement>('.quick-input-list > .monaco-list')!;
		const tree = getRegisteredLists().find(widget => widget.getHTMLElement() === list);
		if (!(tree instanceof ObjectTree)) {
			throw new Error('Expected the Quick Input tree');
		}
		const initiallyActive = picker.activeItems;

		picker.focus(QuickPickFocus.Previous);

		assert.deepStrictEqual({
			initiallyActive,
			active: picker.activeItems,
			revealed: tree.getRelativeTop(tree.getFocus()[0]) !== null,
		}, { initiallyActive: [first], active: [last], revealed: true });
	});

	test('previous section distinguishes an action section interior, first item, and header', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		const first = { label: 'A1' };
		const second = { label: 'A2' };
		const third = { label: 'B1' };
		const fourth = { label: 'B2' };
		picker.items = [
			{ type: 'separator', label: 'A', buttons: [{ iconClass: 'codicon-add', tooltip: 'Add' }] }, first, second,
			{ type: 'separator', label: 'B', buttons: [{ iconClass: 'codicon-add', tooltip: 'Add' }] }, third, fourth,
		];
		picker.show();
		const list = fixture.querySelector<HTMLElement>('.quick-input-list > .monaco-list')!;
		const tree = getRegisteredLists().find(widget => widget.getHTMLElement() === list);
		if (!(tree instanceof ObjectTree)) {
			throw new Error('Expected the Quick Input tree');
		}
		picker.activeItems = [fourth];
		picker.focus(QuickPickFocus.PreviousSeparator);
		const fromInterior = picker.activeItems.map(item => item.label);
		picker.focus(QuickPickFocus.PreviousSeparator);
		const fromFirstItem = picker.activeItems.map(item => item.label);
		picker.activeItems = [third];
		const header = tree.getParentElement(tree.getFocus()[0]);
		if (!header) {
			throw new Error('Expected an action-bearing section header');
		}
		tree.setFocus([header]);
		picker.focus(QuickPickFocus.PreviousSeparator);
		assert.deepStrictEqual({
			fromInterior,
			fromFirstItem,
			fromHeader: picker.activeItems.map(item => item.label),
		}, { fromInterior: ['B1'], fromFirstItem: ['A1'], fromHeader: ['A1'] });
	});

	test('section navigation starts at the correct boundary with no active item', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const states: { kind: string; initial: string[]; backward: string[]; forward: string[] }[] = [];
		for (const kind of ['labelled', 'action', 'unlabelled']) {
			const picker = store.add(controller.createQuickPick({ useSeparators: true }));
			picker.itemActivation = ItemActivation.NONE;
			picker.items = ['A', 'B', 'C'].flatMap(label => [
				{ type: 'separator' as const, label: kind === 'unlabelled' ? undefined : label, buttons: kind === 'action' ? [{ iconClass: 'codicon-add', tooltip: 'Add' }] : undefined },
				{ label: `${label}1` },
			]);
			picker.show();
			const initial = picker.activeItems.map(item => item.label);
			picker.focus(QuickPickFocus.PreviousSeparator);
			const backward = picker.activeItems.map(item => item.label);
			picker.activeItems = [];
			picker.focus(QuickPickFocus.NextSeparator);
			states.push({ kind, initial, backward, forward: picker.activeItems.map(item => item.label) });
			picker.hide();
		}
		assert.deepStrictEqual(states, [
			{ kind: 'labelled', initial: [], backward: ['C1'], forward: ['A1'] },
			{ kind: 'action', initial: [], backward: ['C1'], forward: ['A1'] },
			{ kind: 'unlabelled', initial: [], backward: ['C1'], forward: ['A1'] },
		]);
	});

	test('filtering does not carry a section label across an unlabelled boundary', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		picker.items = [{ type: 'separator', label: 'A' }, { label: 'apple' }, { type: 'separator' }, { label: 'berry' }];
		picker.sortByLabel = false;
		picker.show();
		const states: { query: string; active: string[]; sections: (string | null)[] }[] = [];
		for (const query of ['berry', 'apple', '']) {
			picker.value = query;
			states.push({
				query,
				active: picker.activeItems.map(item => item.label),
				sections: Array.from(fixture.querySelectorAll<HTMLElement>('.quick-input-list-separator'))
					.filter(element => element.style.display !== 'none')
					.map(element => element.textContent),
			});
		}
		assert.deepStrictEqual(states, [
			{ query: 'berry', active: ['berry'], sections: [] },
			{ query: 'apple', active: ['apple'], sections: ['A'] },
			{ query: '', active: ['apple'], sections: ['A'] },
		]);
	});

	test('title-bar corners follow the picker frame across radius changes and keep the bottom square', () => {
		const picker = store.add(controller.createQuickWidget());
		picker.title = 'Change group icon';
		picker.widget = mainWindow.document.createElement('div');
		picker.show();
		const frame = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const title = fixture.querySelector<HTMLElement>('.quick-input-titlebar')!;
		const corners = () => {
			const frameStyle = mainWindow.getComputedStyle(frame);
			const titleStyle = mainWindow.getComputedStyle(title);
			return {
				left: titleStyle.borderTopLeftRadius === frameStyle.borderTopLeftRadius,
				right: titleStyle.borderTopRightRadius === frameStyle.borderTopRightRadius,
				bottomLeft: titleStyle.borderBottomLeftRadius,
				bottomRight: titleStyle.borderBottomRightRadius,
			};
		};
		const states = [];
		for (const radius of ['12px', '20px']) {
			fixture.style.setProperty('--vscode-cornerRadius-xLarge', radius);
			states.push(corners());
		}
		assert.deepStrictEqual(states, [
			{ left: true, right: true, bottomLeft: '0px', bottomRight: '0px' },
			{ left: true, right: true, bottomLeft: '0px', bottomRight: '0px' },
		]);
	});

	test('close motion requires modern UI with motion enabled', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const quickpick = store.add(controller.createQuickPick());
		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const states: { display: string; closing: boolean; inert: boolean; visible: boolean }[] = [];
		const recordState = () => states.push({
			display: widget.style.display,
			closing: widget.classList.contains('quick-input-widget-closing'),
			inert: widget.inert,
			visible: controller.isVisible(),
		});

		fixture.classList.add('modern-ui', 'monaco-reduce-motion');
		quickpick.show();
		quickpick.hide();
		recordState();

		fixture.classList.replace('monaco-reduce-motion', 'monaco-enable-motion');
		quickpick.show();
		quickpick.hide();
		recordState();

		quickpick.show();
		recordState();

		quickpick.hide();
		clock.tick(150);
		recordState();

		assert.deepStrictEqual(states, [
			{ display: 'none', closing: false, inert: false, visible: false },
			{ display: '', closing: true, inert: true, visible: false },
			{ display: '', closing: false, inert: false, visible: true },
			{ display: 'none', closing: false, inert: false, visible: false },
		]);
	});

	for (const action of ['accept', 'cancel'] as const) {
		test(`hides immediately on ${action} when CSS suppresses close motion`, async () => {
			fixture.classList.add('modern-ui', 'monaco-enable-motion');
			const quickpick = store.add(controller.createQuickPick());
			quickpick.items = [{ label: 'item' }];
			store.add(quickpick.onDidAccept(() => quickpick.hide()));
			const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
			widget.style.animation = 'none';

			quickpick.show();
			await controller[action]();

			assert.deepStrictEqual({
				display: widget.style.display,
				closing: widget.classList.contains('quick-input-widget-closing'),
				inert: widget.inert,
				visible: controller.isVisible(),
			}, {
				display: 'none',
				closing: false,
				inert: false,
				visible: false,
			});
		});
	}

	test('finishes closing when the close animation finishes', async () => {
		sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		fixture.classList.add('modern-ui', 'monaco-enable-motion');
		const quickpick = store.add(controller.createQuickPick());
		quickpick.show();
		quickpick.hide();
		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const [animation] = widget.getAnimations();
		assert.ok(animation);
		const finished = Event.toPromise(Event.fromDOMEventEmitter(animation, 'finish'), store.add(new DisposableStore()));
		animation.finish();
		await finished;

		assert.deepStrictEqual({
			display: widget.style.display,
			closing: widget.classList.contains('quick-input-widget-closing'),
			inert: widget.inert,
		}, {
			display: 'none',
			closing: false,
			inert: false,
		});
	});

	test('finishes closing when reduced motion cancels the animation', async () => {
		sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		fixture.classList.add('modern-ui', 'monaco-enable-motion');
		const quickpick = store.add(controller.createQuickPick());
		quickpick.show();
		quickpick.hide();
		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const [animation] = widget.getAnimations();
		assert.ok(animation);
		const cancelled = Event.toPromise(Event.fromDOMEventEmitter(animation, 'cancel'), store.add(new DisposableStore()));
		fixture.classList.replace('monaco-enable-motion', 'monaco-reduce-motion');
		const animationCount = widget.getAnimations().length;
		await cancelled;

		assert.deepStrictEqual({
			animationCount,
			display: widget.style.display,
			closing: widget.classList.contains('quick-input-widget-closing'),
			inert: widget.inert,
		}, {
			animationCount: 0,
			display: 'none',
			closing: false,
			inert: false,
		});
	});

	test('reopening discards the previous close animation callbacks and timeout', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		fixture.classList.add('modern-ui', 'monaco-enable-motion');
		const quickpick = store.add(controller.createQuickPick());
		quickpick.show();
		quickpick.hide();
		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const [animation] = widget.getAnimations();
		assert.ok(animation);

		quickpick.show();
		clock.tick(150);
		const reopened = {
			display: widget.style.display,
			closing: widget.classList.contains('quick-input-widget-closing'),
			inert: widget.inert,
			visible: controller.isVisible(),
		};
		quickpick.hide();
		animation.dispatchEvent(new mainWindow.Event('finish'));
		animation.dispatchEvent(new mainWindow.Event('cancel'));

		assert.deepStrictEqual({
			reopened,
			closingAgain: {
				display: widget.style.display,
				closing: widget.classList.contains('quick-input-widget-closing'),
				inert: widget.inert,
				visible: controller.isVisible(),
			},
		}, {
			reopened: { display: '', closing: false, inert: false, visible: true },
			closingAgain: { display: '', closing: true, inert: true, visible: false },
		});
		clock.tick(150);
	});

	test('title bar is hidden when empty', () => {
		const quickpick = store.add(controller.createQuickPick());
		const titleBar = fixture.querySelector<HTMLElement>('.quick-input-titlebar')!;
		const states: string[] = [];
		const recordState = () => states.push(titleBar.style.display);

		quickpick.show();
		recordState();

		quickpick.title = 'Title';
		recordState();

		quickpick.title = undefined;
		quickpick.buttons = [backButton];
		recordState();

		quickpick.buttons = [];
		recordState();

		assert.deepStrictEqual(states, ['none', '', '', 'none']);
	});

	test('overlay picker aligns its input with the anchor and bypasses motion', () => {
		fixture.style.width = '600px';
		fixture.style.height = '400px';
		fixture.classList.add('modern-ui', 'monaco-enable-motion');
		controller.layout({ width: 600, height: 400 }, 0);

		const anchor = document.createElement('div');
		anchor.style.position = 'absolute';
		anchor.style.left = '80px';
		anchor.style.top = '40px';
		anchor.style.width = '300px';
		anchor.style.height = '26px';
		fixture.appendChild(anchor);

		const quickpick = store.add(controller.createQuickPick());
		quickpick.anchor = anchor;
		quickpick.anchorPosition = 'overlay';
		quickpick.show();

		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const input = fixture.querySelector<HTMLElement>('.quick-input-filter .monaco-inputbox')!;
		const anchorRect = anchor.getBoundingClientRect();
		const inputRect = input.getBoundingClientRect();
		const openState = {
			alignmentDelta: {
				left: inputRect.left - anchorRect.left,
				top: inputRect.top - anchorRect.top,
				width: inputRect.width - anchorRect.width,
				height: inputRect.height - anchorRect.height,
			},
			animationName: mainWindow.getComputedStyle(widget).animationName,
			overlay: widget.classList.contains('quick-input-widget-overlay'),
		};

		quickpick.hide();

		assert.deepStrictEqual({
			openState,
			closeState: {
				display: widget.style.display,
				closing: widget.classList.contains('quick-input-widget-closing'),
				inert: widget.inert,
			},
		}, {
			openState: {
				alignmentDelta: { left: 0, top: 0, width: 0, height: 0 },
				animationName: 'none',
				overlay: true,
			},
			closeState: {
				display: 'none',
				closing: false,
				inert: false,
			},
		});
	});

	test('overlay picker follows its anchor when the anchor is resized while open', async () => {
		fixture.style.width = '600px';
		fixture.style.height = '400px';
		controller.layout({ width: 600, height: 400 }, 0);

		const anchor = document.createElement('div');
		anchor.style.position = 'absolute';
		anchor.style.left = '80px';
		anchor.style.top = '40px';
		anchor.style.width = '300px';
		anchor.style.height = '26px';
		fixture.appendChild(anchor);

		const quickpick = store.add(controller.createQuickPick());
		quickpick.anchor = anchor;
		quickpick.anchorPosition = 'overlay';
		quickpick.show();

		const input = fixture.querySelector<HTMLElement>('.quick-input-filter .monaco-inputbox')!;
		const initialWidth = input.getBoundingClientRect().width;

		anchor.style.width = '200px';
		let frame = 0;
		try {
			await raceTimeout(new Promise<void>(resolve => {
				const check = () => input.getBoundingClientRect().width === 200 ? resolve() : frame = mainWindow.requestAnimationFrame(check);
				check();
			}), 2000);
		} finally {
			mainWindow.cancelAnimationFrame(frame);
		}

		assert.deepStrictEqual({ initialWidth, resizedWidth: input.getBoundingClientRect().width }, { initialWidth: 300, resizedWidth: 200 });
		quickpick.hide();
	});

	test('positions an anchored picker below its anchor when requested', () => {
		fixture.style.width = '600px';
		fixture.style.height = '400px';
		controller.layout({ width: 600, height: 400 }, 0);

		const anchor = document.createElement('div');
		anchor.style.position = 'absolute';
		anchor.style.left = '80px';
		anchor.style.top = '40px';
		anchor.style.width = '300px';
		anchor.style.height = '26px';
		fixture.appendChild(anchor);

		const quickpick = store.add(controller.createQuickPick());
		quickpick.anchor = anchor;
		quickpick.anchorPosition = 'below';
		quickpick.show();

		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		assert.deepStrictEqual({
			top: widget.getBoundingClientRect().top,
			anchorBottomWithGap: anchor.getBoundingClientRect().bottom + 4,
		}, {
			top: anchor.getBoundingClientRect().bottom + 4,
			anchorBottomWithGap: anchor.getBoundingClientRect().bottom + 4,
		});
	});

	test('an anchored picker keeps its position when a rerender removes its anchor, including between pickers', () => {
		fixture.style.cssText = 'position: fixed; top: 0; left: 0; width: 600px; height: 600px';
		controller.layout({ width: 600, height: 600 }, 0);
		const anchor = document.createElement('button');
		anchor.style.cssText = 'position: absolute; left: 80px; top: 220px; width: 300px; height: 26px';
		fixture.appendChild(anchor);
		const preset = store.add(controller.createQuickPick());
		preset.anchor = anchor;
		preset.show();
		anchor.remove();
		preset.hide();

		const picker = store.add(controller.createQuickPick());
		picker.anchor = anchor;
		picker.show();
		const container = fixture.querySelector<HTMLElement>('.quick-input-widget')!;
		const detachedRect = container.getBoundingClientRect();
		fixture.appendChild(anchor);
		controller.layout({ width: 600, height: 600 }, 0);
		const attachedRect = container.getBoundingClientRect();
		anchor.remove();
		controller.layout({ width: 600, height: 600 }, 0);
		const rerenderedRect = container.getBoundingClientRect();
		assert.deepStrictEqual(
			[detachedRect, rerenderedRect].map(rect => ({ top: rect.top, left: rect.left })),
			[attachedRect, attachedRect].map(rect => ({ top: rect.top, left: rect.left })),
		);
	});

	test('scoped anchors apply only to the next unanchored quick pick', async () => {
		const anchor = document.createElement('div');
		const explicitAnchor = document.createElement('div');
		fixture.appendChild(anchor);
		fixture.appendChild(explicitAnchor);
		let explicitState = { anchor: false, position: undefined as string | undefined };
		let inheritedState = { anchor: false, position: undefined as string | undefined };
		await controller.withQuickInputAnchor(anchor, 'below', async () => {
			const input = store.add(controller.createInputBox());
			input.show();
			input.hide();
			const explicit = store.add(controller.createQuickPick());
			explicit.anchor = explicitAnchor;
			explicit.anchorPosition = 'above';
			explicit.show();
			explicitState = { anchor: explicit.anchor === explicitAnchor, position: explicit.anchorPosition };
			explicit.hide();
			const inherited = store.add(controller.createQuickPick());
			inherited.show();
			inheritedState = { anchor: inherited.anchor === anchor, position: inherited.anchorPosition };
			inherited.hide();
		});
		const subsequent = store.add(controller.createQuickPick());
		subsequent.show();

		assert.deepStrictEqual({
			explicitState,
			inheritedState,
			subsequentAnchor: subsequent.anchor,
			subsequentPosition: subsequent.anchorPosition,
		}, {
			explicitState: { anchor: true, position: 'above' },
			inheritedState: { anchor: true, position: 'below' },
			subsequentAnchor: undefined,
			subsequentPosition: undefined,
		});
	});

	test('serializes scoped anchor operations', async () => {
		const firstAnchor = document.createElement('div');
		const secondAnchor = document.createElement('div');
		fixture.appendChild(firstAnchor);
		fixture.appendChild(secondAnchor);
		const firstStarted = new DeferredPromise<void>();
		const releaseFirst = new DeferredPromise<void>();
		const order: string[] = [];
		let firstPickerAnchored = false;
		let secondPickerAnchored = false;

		const first = controller.withQuickInputAnchor(firstAnchor, 'below', async () => {
			order.push('first:start');
			firstStarted.complete();
			await releaseFirst.p;
			const picker = store.add(controller.createQuickPick());
			picker.show();
			firstPickerAnchored = picker.anchor === firstAnchor;
			picker.hide();
			order.push('first:end');
		});
		await firstStarted.p;
		const second = controller.withQuickInputAnchor(secondAnchor, 'above', async () => {
			order.push('second:start');
			const picker = store.add(controller.createQuickPick());
			picker.show();
			secondPickerAnchored = picker.anchor === secondAnchor;
			picker.hide();
			order.push('second:end');
		});
		await Promise.resolve();
		const orderWhileFirstIsPending = order.slice();
		releaseFirst.complete();
		await Promise.all([first, second]);

		assert.deepStrictEqual({
			orderWhileFirstIsPending,
			order,
			firstPickerAnchored,
			secondPickerAnchored,
		}, {
			orderWhileFirstIsPending: ['first:start'],
			order: ['first:start', 'first:end', 'second:start', 'second:end'],
			firstPickerAnchored: true,
			secondPickerAnchored: true,
		});
	});

	test('pick - basecase', async () => {
		const item = { label: 'foo' };

		const wait = setupWaitTilShownListener(controller);
		const pickPromise = controller.pick([item, { label: 'bar' }]);
		await wait;

		controller.accept();
		const pick = await raceTimeout(pickPromise, 2000);

		assert.strictEqual(pick, item);
	});

	test('pick - activeItem is honored', async () => {
		const item = { label: 'foo' };

		const wait = setupWaitTilShownListener(controller);
		const pickPromise = controller.pick([{ label: 'bar' }, item], { activeItem: item });
		await wait;

		controller.accept();
		const pick = await pickPromise;

		assert.strictEqual(pick, item);
	});

	test('input - basecase', async () => {
		const wait = setupWaitTilShownListener(controller);
		const inputPromise = controller.input({ value: 'foo' });
		await wait;

		controller.accept();
		const value = await raceTimeout(inputPromise, 2000);

		assert.strictEqual(value, 'foo');
	});

	test('onDidChangeValue - gets triggered when .value is set', async () => {
		const quickpick = store.add(controller.createQuickPick());

		let value: string | undefined = undefined;
		store.add(quickpick.onDidChangeValue((e) => value = e));

		// Trigger a change
		quickpick.value = 'changed';

		assert.strictEqual(value, quickpick.value);
	});

	test('keepScrollPosition - works with activeItems', async () => {
		const quickpick = store.add(controller.createQuickPick() as QuickPick<IQuickPickItem>);

		const items = [];
		for (let i = 0; i < 1000; i++) {
			items.push({ label: `item ${i}` });
		}
		quickpick.items = items;
		// setting the active item should cause the quick pick to scroll to the bottom
		quickpick.activeItems = [items[items.length - 1]];
		quickpick.show();

		const cursorTop = quickpick.scrollTop;

		assert.notStrictEqual(cursorTop, 0);

		quickpick.keepScrollPosition = true;
		quickpick.activeItems = [items[0]];
		assert.strictEqual(cursorTop, quickpick.scrollTop);

		quickpick.keepScrollPosition = false;
		quickpick.activeItems = [items[0]];
		assert.strictEqual(quickpick.scrollTop, 0);
	});

	test('keepScrollPosition - works with items', async () => {
		const quickpick = store.add(controller.createQuickPick() as QuickPick<IQuickPickItem>);

		const items = [];
		for (let i = 0; i < 1000; i++) {
			items.push({ label: `item ${i}` });
		}
		quickpick.items = items;
		// setting the active item should cause the quick pick to scroll to the bottom
		quickpick.activeItems = [items[items.length - 1]];
		quickpick.show();

		const cursorTop = quickpick.scrollTop;
		assert.notStrictEqual(cursorTop, 0);

		quickpick.keepScrollPosition = true;
		quickpick.items = items;
		assert.strictEqual(cursorTop, quickpick.scrollTop);

		quickpick.keepScrollPosition = false;
		quickpick.items = items;
		assert.strictEqual(quickpick.scrollTop, 0);
	});

	test('double-clicking an item toggle changes it twice without accepting the item', () => {
		const quickpick = store.add(controller.createQuickPick());
		const button = { iconClass: 'codicon codicon-check', tooltip: 'Toggle', toggle: { checked: false } };
		quickpick.items = [{ label: 'item', buttons: [button] }];
		const checkedStates: boolean[] = [];
		let accepted = false;
		store.add(quickpick.onDidTriggerItemButton(() => checkedStates.push(button.toggle.checked)));
		store.add(quickpick.onDidAccept(() => accepted = true));
		quickpick.show();

		const toggle = fixture.querySelector('.quick-input-list-entry-action-bar .monaco-custom-toggle');
		assert.ok(toggle);
		toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
		toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
		toggle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
		assert.deepStrictEqual(checkedStates, [true, false]);
		assert.strictEqual(accepted, false);
	});

	test('selectedItems - verify previous selectedItems does not hang over to next set of items', async () => {
		const quickpick = store.add(controller.createQuickPick());
		quickpick.items = [{ label: 'step 1' }];
		quickpick.show();

		void (await new Promise<void>(resolve => {
			store.add(quickpick.onDidAccept(() => {
				quickpick.canSelectMany = true;
				quickpick.items = [{ label: 'a' }, { label: 'b' }, { label: 'c' }];
				resolve();
			}));

			// accept 'step 1'
			controller.accept();
		}));

		// accept in multi-select
		controller.accept();

		// Since we don't select any items, the selected items should be empty
		assert.strictEqual(quickpick.selectedItems.length, 0);
	});

	for (const disposePrevious of [false, true]) {
		test(`clears recycled aria-checked between distinct quick picks (dispose previous: ${disposePrevious})`, () => {
			controller.layout({ height: 400, width: 600 }, 0);
			const multi = store.add(controller.createQuickPick());
			multi.canSelectMany = true;
			multi.items = [{ label: 'checked' }, { label: 'unchecked' }];
			multi.show();
			multi.selectedItems = [multi.items[0]];
			const previousRows = Array.from(fixture.querySelectorAll<HTMLElement>('.quick-input-list .monaco-list-row'));
			const previousStates = previousRows.map(row => ({
				role: row.getAttribute('role'),
				checked: row.getAttribute('aria-checked')
			}));
			if (disposePrevious) {
				multi.dispose();
			}

			const single = store.add(controller.createQuickPick());
			single.items = [{ label: 'first option' }, { label: 'second option' }];
			single.show();
			const states = Array.from(fixture.querySelectorAll<HTMLElement>('.quick-input-list .monaco-list-row'), row => ({
				reused: previousRows.includes(row),
				role: row.getAttribute('role'),
				checked: row.getAttribute('aria-checked'),
				checkboxes: row.querySelectorAll('input[type=checkbox]').length
			}));
			single.activeItems = [single.items[1]];
			controller.accept();

			assert.deepStrictEqual({ previousStates, states, selected: single.selectedItems }, {
				previousStates: [
					{ role: 'checkbox', checked: 'true' },
					{ role: 'checkbox', checked: 'false' }
				],
				states: [
					{ reused: true, role: 'option', checked: null, checkboxes: 0 },
					{ reused: true, role: 'option', checked: null, checkboxes: 0 }
				],
				selected: [single.items[1]]
			});
		});
	}

	test('canSelectMany - enables checkboxes for already visible items #209132', async () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const quickpick = store.add(controller.createQuickPick());
		const items = [{ label: 'first' }, { label: 'second' }];
		quickpick.items = items;
		quickpick.show();
		quickpick.canSelectMany = true;
		quickpick.selectedItems = [items[0]];

		let accepted: readonly IQuickPickItem[] = [];
		store.add(quickpick.onDidAccept(() => accepted = quickpick.selectedItems));
		const rows = Array.from(fixture.querySelectorAll<HTMLElement>('.quick-input-list .monaco-list-row'));
		rows[1].querySelector<HTMLElement>('.quick-input-list-label')!.click();
		await controller.accept();

		assert.deepStrictEqual({
			roles: rows.map(row => row.getAttribute('role')),
			checked: rows.map(row => row.getAttribute('aria-checked')),
			checkboxes: rows.map(row => !!row.querySelector('.monaco-checkbox')),
			accepted: accepted.map(item => item.label),
		}, {
			roles: ['checkbox', 'checkbox'],
			checked: ['true', 'true'],
			checkboxes: [true, true],
			accepted: ['first', 'second'],
		});
	});

	test('canSelectMany - removes checkboxes from already visible items', () => {
		controller.layout({ height: 500, width: 600 }, 0);
		const quickpick = store.add(controller.createQuickPick());
		const items = [{ label: 'first' }, { label: 'second' }];
		quickpick.canSelectMany = true;
		quickpick.items = items;
		quickpick.show();
		quickpick.selectedItems = [items[0]];
		quickpick.canSelectMany = false;

		let accepted: readonly IQuickPickItem[] = [];
		store.add(quickpick.onDidAccept(() => accepted = quickpick.selectedItems));
		const rows = Array.from(fixture.querySelectorAll<HTMLElement>('.quick-input-list .monaco-list-row'));
		rows[1].querySelector<HTMLElement>('.quick-input-list-label')!.click();

		assert.deepStrictEqual({
			roles: rows.map(row => row.getAttribute('role')),
			checkboxes: rows.map(row => !!row.querySelector('.monaco-checkbox')),
			accepted: accepted.map(item => item.label),
		}, {
			roles: ['option', 'option'],
			checkboxes: [false, false],
			accepted: ['second'],
		});
	});

	for (const modes of [[true, false], [false, true], [true, false, true]]) {
		for (const value of ['', 'needle']) {
			test(`canSelectMany - preserves state during ${modes.join(' -> ')} with filter "${value}"`, async () => {
				controller.layout({ height: 500, width: 600 }, 0);
				const quickpick = store.add(controller.createQuickPick());
				const items = [{ label: 'first needle' }, { label: 'second needle' }, { label: 'other' }];
				quickpick.canSelectMany = modes[0];
				quickpick.items = items;
				quickpick.value = value;
				quickpick.show();
				quickpick.activeItems = [items[1]];
				if (modes[0]) {
					quickpick.selectedItems = [items[1]];
				}

				let activeChanges = 0;
				let selectionChanges = 0;
				const accepted: string[][] = [];
				store.add(quickpick.onDidChangeActive(() => activeChanges++));
				store.add(quickpick.onDidChangeSelection(() => selectionChanges++));
				store.add(quickpick.onDidAccept(() => accepted.push(quickpick.selectedItems.map(item => item.label))));

				for (const mode of modes.slice(1)) {
					quickpick.canSelectMany = mode;
				}

				const stateBeforeAccept = {
					active: quickpick.activeItems.map(item => item.label),
					selected: quickpick.selectedItems.map(item => item.label),
					focused: fixture.querySelector('.quick-input-list .monaco-list-row.focused .quick-input-list-label')?.textContent,
					checked: fixture.querySelectorAll('.quick-input-list .monaco-checkbox[aria-checked="true"]').length,
					value: quickpick.value,
					activeChanges,
					selectionChanges,
					accepts: accepted.length,
				};
				await controller.accept();

				assert.deepStrictEqual({ stateBeforeAccept, accepted }, {
					stateBeforeAccept: {
						active: ['second needle'],
						selected: modes[0] ? ['second needle'] : [],
						focused: 'second needle',
						checked: modes[0] && modes[modes.length - 1] ? 1 : 0,
						value,
						activeChanges: 0,
						selectionChanges: 0,
						accepts: 0,
					},
					accepted: modes[modes.length - 1] && !modes[0] ? [[]] : [['second needle']],
				});
			});
		}
	}

	for (const itemActivation of [ItemActivation.NONE, ItemActivation.SECOND, ItemActivation.LAST]) {
		for (const modes of [[true, false], [false, true], [true, false, true]]) {
			test(`canSelectMany - preserves pending ${ItemActivation[itemActivation]} activation during ${modes.join(' -> ')}`, () => {
				controller.layout({ height: 500, width: 600 }, 0);
				const quickpick = store.add(controller.createQuickPick());
				const initial = { label: 'initial' };
				const items = [{ label: 'first' }, { label: 'second' }, { label: 'last' }];
				const expectedActive = itemActivation === ItemActivation.NONE ? [] : [items[itemActivation === ItemActivation.SECOND ? 1 : 2]];
				quickpick.canSelectMany = modes[0];
				quickpick.items = [initial];
				quickpick.show();
				quickpick.activeItems = [initial];
				quickpick.itemActivation = itemActivation;

				for (const mode of modes.slice(1)) {
					quickpick.canSelectMany = mode;
				}
				const beforeItems = { active: quickpick.activeItems, itemActivation: quickpick.itemActivation };
				quickpick.items = items;
				const afterItems = {
					active: quickpick.activeItems,
					focused: fixture.querySelector('.quick-input-list .monaco-list-row.focused .quick-input-list-label')?.textContent,
				};
				quickpick.items = items;

				assert.deepStrictEqual({ beforeItems, afterItems, nextActive: quickpick.activeItems }, {
					beforeItems: { active: [initial], itemActivation },
					afterItems: { active: expectedActive, focused: expectedActive[0]?.label },
					nextActive: modes[modes.length - 1] ? [] : [items[0]],
				});
			});
		}

		for (const initiallyHidden of [false, true]) {
			test(`canSelectMany - preserves pending ${ItemActivation[itemActivation]} activation before async items (hidden: ${initiallyHidden})`, async () => {
				controller.layout({ height: 500, width: 600 }, 0);
				const quickpick = store.add(controller.createQuickPick());
				const items = [{ label: 'first' }, { label: 'second' }, { label: 'last' }];
				const expectedActive = itemActivation === ItemActivation.NONE ? [] : [items[itemActivation === ItemActivation.SECOND ? 1 : 2]];
				const pendingItems = new DeferredPromise<IQuickPickItem[]>();
				const populated = pendingItems.p.then(items => { quickpick.items = items; });
				quickpick.itemActivation = itemActivation;
				if (!initiallyHidden) {
					quickpick.show();
				}
				quickpick.canSelectMany = true;
				quickpick.canSelectMany = false;
				quickpick.show();
				const activationBeforeItems = quickpick.itemActivation;

				await pendingItems.complete(items);
				await populated;
				const afterItems = {
					active: quickpick.activeItems,
					focused: fixture.querySelector('.quick-input-list .monaco-list-row.focused .quick-input-list-label')?.textContent,
				};
				quickpick.items = items;

				assert.deepStrictEqual({ activationBeforeItems, afterItems, nextActive: quickpick.activeItems }, {
					activationBeforeItems: itemActivation,
					afterItems: { active: expectedActive, focused: expectedActive[0]?.label },
					nextActive: [items[0]],
				});
			});
		}

		test(`canSelectMany - applies pending ${ItemActivation[itemActivation]} activation to items assigned before showing`, () => {
			controller.layout({ height: 500, width: 600 }, 0);
			const quickpick = store.add(controller.createQuickPick());
			const items = [{ label: 'first' }, { label: 'second' }, { label: 'last' }];
			const expectedActive = itemActivation === ItemActivation.NONE ? [] : [items[itemActivation === ItemActivation.SECOND ? 1 : 2]];
			quickpick.itemActivation = itemActivation;
			quickpick.items = items;
			quickpick.canSelectMany = true;
			quickpick.canSelectMany = false;
			quickpick.show();
			const afterItems = {
				active: quickpick.activeItems,
				focused: fixture.querySelector('.quick-input-list .monaco-list-row.focused .quick-input-list-label')?.textContent,
			};
			quickpick.items = items;

			assert.deepStrictEqual({ afterItems, nextActive: quickpick.activeItems }, {
				afterItems: { active: expectedActive, focused: expectedActive[0]?.label },
				nextActive: [items[0]],
			});
		});
	}

	for (const canSelectMany of [false, true]) {
		test(`canSelectMany - retains default focus when configured before showing (${canSelectMany})`, () => {
			const quickpick = store.add(controller.createQuickPick());
			const items = [{ label: 'first' }, { label: 'second' }];
			quickpick.items = items;
			quickpick.canSelectMany = !canSelectMany;
			quickpick.canSelectMany = canSelectMany;
			quickpick.show();

			assert.deepStrictEqual({
				active: quickpick.activeItems,
				selected: quickpick.selectedItems,
			}, {
				active: canSelectMany ? [] : [items[0]],
				selected: [],
			});
		});
	}

	test('canSelectMany - confirms explicit state configured before showing', () => {
		const quickpick = store.add(controller.createQuickPick());
		const items = [{ label: 'first' }, { label: 'second' }];
		const activeChanges: IQuickPickItem[][] = [];
		const selectionChanges: IQuickPickItem[][] = [];
		let accepts = 0;
		store.add(quickpick.onDidChangeActive(active => activeChanges.push(active)));
		store.add(quickpick.onDidChangeSelection(selected => selectionChanges.push(selected)));
		store.add(quickpick.onDidAccept(() => accepts++));
		quickpick.items = items;
		quickpick.activeItems = [items[1]];
		quickpick.selectedItems = [items[1]];
		quickpick.canSelectMany = true;
		quickpick.show();

		assert.deepStrictEqual({
			active: quickpick.activeItems,
			selected: quickpick.selectedItems,
			activeChanges,
			selectionChanges,
			accepts,
		}, {
			active: [items[1]],
			selected: [items[1]],
			activeChanges: [[items[1]]],
			selectionChanges: [[items[1]]],
			accepts: 0,
		});
	});

	for (const canSelectMany of [false, true]) {
		test(`canSelectMany - assigning the current mode does not rebuild (${canSelectMany})`, () => {
			const quickpick = store.add(controller.createQuickPick());
			const items = [{ label: 'first' }, { label: 'second' }];
			quickpick.canSelectMany = canSelectMany;
			quickpick.items = items;
			quickpick.show();
			quickpick.activeItems = [items[1]];
			if (canSelectMany) {
				quickpick.selectedItems = [items[1]];
			}
			const observer = new mainWindow.MutationObserver(() => { });
			store.add(toDisposable(() => observer.disconnect()));
			observer.observe(fixture.querySelector('.quick-input-list')!, { childList: true, subtree: true });
			quickpick.canSelectMany = canSelectMany;

			assert.deepStrictEqual({
				active: quickpick.activeItems,
				selected: quickpick.selectedItems,
				mutations: observer.takeRecords().length,
			}, {
				active: [items[1]],
				selected: canSelectMany ? [items[1]] : [],
				mutations: 0,
			});
		});
	}

	test('activeItems - verify onDidChangeActive is triggered after setting items', async () => {
		const quickpick = store.add(controller.createQuickPick());

		// Setup listener for verification
		const activeItemsFromEvent: IQuickPickItem[] = [];
		store.add(quickpick.onDidChangeActive(items => activeItemsFromEvent.push(...items)));

		quickpick.show();

		const item = { label: 'step 1' };
		quickpick.items = [item];

		assert.strictEqual(activeItemsFromEvent.length, 1);
		assert.strictEqual(activeItemsFromEvent[0], item);
		assert.strictEqual(quickpick.activeItems.length, 1);
		assert.strictEqual(quickpick.activeItems[0], item);
	});

	test('activeItems - verify setting itemActivation to None still triggers onDidChangeActive after selection #207832', async () => {
		const quickpick = store.add(controller.createQuickPick());
		const item = { label: 'step 1' };
		quickpick.items = [item];
		quickpick.show();
		assert.strictEqual(quickpick.activeItems[0], item);

		// Setup listener for verification
		const activeItemsFromEvent: IQuickPickItem[] = [];
		store.add(quickpick.onDidChangeActive(items => activeItemsFromEvent.push(...items)));

		// Trigger a change
		quickpick.itemActivation = ItemActivation.NONE;
		quickpick.items = [item];

		assert.strictEqual(activeItemsFromEvent.length, 0);
		assert.strictEqual(quickpick.activeItems.length, 0);
	});

	test('id is exposed as DOM metadata and cleared when absent', () => {
		const quickpick = store.add(controller.createQuickPick());
		quickpick.items = [{ id: 'item-id', label: 'item with id' }];
		quickpick.show();

		const entry = fixture.querySelector<HTMLElement>('.quick-input-list-entry')!;
		const id = entry.getAttribute('data-quick-input-id');

		quickpick.items = [{ label: 'item without id' }];
		const recycledEntry = fixture.querySelector<HTMLElement>('.quick-input-list-entry')!;
		const recycledId = recycledEntry.getAttribute('data-quick-input-id');

		assert.deepStrictEqual({ id, recycledId }, {
			id: 'item-id',
			recycledId: null
		});
	});

	test('isKeyModified - returns false when no modifiers are pressed', () => {
		assert.strictEqual(isKeyModified(NO_KEY_MODS), false);
		assert.strictEqual(isKeyModified({ ctrlCmd: false, alt: false, shift: false }), false);
	});

	test('isKeyModified - returns true when any modifier is pressed', () => {
		assert.strictEqual(isKeyModified({ ctrlCmd: true, alt: false, shift: false }), true);
		assert.strictEqual(isKeyModified({ ctrlCmd: false, alt: true, shift: false }), true);
		assert.strictEqual(isKeyModified({ ctrlCmd: false, alt: false, shift: true }), true);
		assert.strictEqual(isKeyModified({ ctrlCmd: true, alt: true, shift: true }), true);
	});
});

suite('QuickInput item hover layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let controller: QuickInputController;
	let hoverService: HoverService;
	let fixture: HTMLElement;
	let showHoverResult: 'hover' | 'undefined';
	// Whether the picker stays open when focus leaves it
	let ignoreFocusOut: boolean;
	// Where focus returns to when the picker hides without a previously focused element to restore
	let returnFocusTarget: HTMLElement | undefined;
	// Quick inputs are disposed (and hidden) before the controller that shows them
	let inputs: DisposableStore;

	setup(() => {
		// Modern UI with motion and without frosted glass, where the entrance animation of the
		// widget makes it a containing block for fixed-position descendants
		fixture = document.createElement('div');
		fixture.classList.add('modern-ui', 'monaco-enable-motion');
		Object.assign(fixture.style, { position: 'fixed', top: '0', left: '0', width: '800px', height: '600px' });
		mainWindow.document.body.appendChild(fixture);
		store.add(toDisposable(() => fixture.remove()));

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		instantiationService.stub(IListService, store.add(new ListService()));
		instantiationService.stub(ILayoutService, {
			_serviceBrand: undefined,
			activeContainer: fixture,
			onDidLayoutContainer: Event.None,
			getContainer: () => fixture,
		});
		instantiationService.stub(IContextViewService, store.add(instantiationService.createInstance(ContextViewService)));
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(IContextMenuService, { onDidShowContextMenu: Event.None });
		instantiationService.stub(IKeybindingService, {
			mightProducePrintableCharacter() { return false; },
			softDispatch() { return NoMatchingKb; },
			lookupKeybinding() { return undefined; },
			resolveKeyboardEvent() {
				return {
					getLabel() { return ''; },
					getAriaLabel() { return ''; },
					getElectronGlobalShortcutAccelerator() { return null; },
					getElectronMenuAccelerator() { return null; },
					getUserSettingsLabel() { return null; },
					isWYSIWYG() { return false; },
					hasMultipleChords() { return false; },
					getDispatchChords() { return [null]; },
					getSingleModifierDispatchChords() { return []; },
					getChords() { return []; }
				};
			},
		});
		// Link-producing stub of the markdown renderer, so that markdown tooltips contain a focusable link
		instantiationService.stub(IMarkdownRendererService, {
			render(markdown: IMarkdownString) {
				const element = document.createElement('div');
				const link = document.createElement('a');
				link.href = '#';
				link.textContent = markdown.value;
				element.appendChild(link);
				return { element, dispose() { } };
			},
			setDefaultCodeBlockRenderer() { }
		});
		hoverService = store.add(instantiationService.createInstance(HoverService));

		inputs = store.add(new DisposableStore());
		showHoverResult = 'hover';
		ignoreFocusOut = true;
		returnFocusTarget = undefined;
		controller = store.add(instantiationService.createInstance(QuickInputController, {
			container: fixture,
			idPrefix: 'testQuickInputHover',
			ignoreFocusOut() { return ignoreFocusOut; },
			returnFocus() { returnFocusTarget?.focus(); },
			backKeybindingLabel() { return undefined; },
			setContextKey() { return undefined; },
			linkOpenerDelegate() { },
			hoverDelegate: {
				showHover(options, focus) {
					return showHoverResult === 'hover' ? hoverService.showInstantHover(options, focus) : undefined;
				},
				delay: 0
			},
			styles: testQuickInputStyles
		}));
		controller.layout({ height: 600, width: 800 }, 0);
	});

	teardown(() => {
		hoverService.hideHover(true);
	});

	function widget(): HTMLElement {
		const element = fixture.querySelector<HTMLElement>('.quick-input-widget');
		assert.ok(element);
		return element;
	}

	async function showPicker(labels: string[], tooltip: (label: string) => string | IMarkdownString = label => `Tooltip of ${label}`): Promise<IQuickPick<IQuickPickItem>> {
		const picker = inputs.add(controller.createQuickPick<IQuickPickItem>());
		picker.items = labels.map(label => ({ label, tooltip: tooltip(label) }));
		picker.show();
		const container = widget();
		// Stands in for `.modern-ui .quick-input-widget { overflow: hidden }` (roundedCorners.css),
		// which lives in the workbench layer
		container.style.overflow = 'hidden';
		// Stylesheets of the test runner load asynchronously
		const loaded = await raceTimeout(new Promise<boolean>(resolve => {
			const check = () => mainWindow.getComputedStyle(container).position === 'absolute' ? resolve(true) : setTimeout(check, 10);
			check();
		}), 2000);
		assert.ok(loaded, 'quickInput.css should be loaded');
		return picker;
	}

	function runningOpenAnimations(): number {
		return widget().getAnimations().filter(a => a instanceof CSSAnimation && a.animationName === 'quick-input-widget-open' && a.playState === 'running').length;
	}

	async function settle(): Promise<void> {
		await raceTimeout(new Promise<void>(resolve => {
			const check = () => runningOpenAnimations() === 0 ? resolve() : setTimeout(check, 10);
			check();
		}), 1000);
	}

	/**
	 * Geometry of the shown item hover relative to the focused row, rounded to whole pixels.
	 */
	function hoverGeometry() {
		const row = fixture.querySelector<HTMLElement>('.quick-input-list .monaco-list-row.focused');
		const hover = fixture.querySelector<HTMLElement>('.workbench-hover');
		const pointer = fixture.querySelector<HTMLElement>('.workbench-hover-pointer');
		if (!row || !hover || !pointer) {
			return { shown: false };
		}
		const rowRect = row.getBoundingClientRect();
		const hoverRect = hover.getBoundingClientRect();
		const pointerRect = pointer.getBoundingClientRect();
		const hit = mainWindow.document.elementFromPoint(hoverRect.left + hoverRect.width / 2, hoverRect.top + hoverRect.height / 2);
		return {
			shown: true,
			besideRow: Math.abs(hoverRect.left - (rowRect.right + 3)) <= 1,
			// The pointer element anchors a 6px caret drawn by its `:after`, centred 3px below its top
			pointerOnRow: Math.abs((pointerRect.top + 3) - (rowRect.top + rowRect.height / 2)) <= 1,
			visible: !!hit && hover.contains(hit),
			notCollapsed: hover.scrollWidth <= hover.clientWidth + 1,
		};
	}

	const expectedGeometry = { shown: true, besideRow: true, pointerOnRow: true, visible: true, notCollapsed: true };

	test('shows the item hover beside its row during and after the entrance animation', async () => {
		await showPicker(['first']);
		controller.toggleHover();
		const duringAnimation = hoverGeometry();
		controller.toggleHover();

		await settle();
		controller.toggleHover();
		const afterAnimation = hoverGeometry();

		assert.deepStrictEqual({ duringAnimation, afterAnimation }, { duringAnimation: expectedGeometry, afterAnimation: expectedGeometry });
	});

	test('does not replay the entrance animation when item hovers are hidden, replaced, fail to show or lose their items', async () => {
		const picker = await showPicker(['first', 'second']);
		const states: { step: string; replaying: boolean; geometry?: ReturnType<typeof hoverGeometry>; hoverShown?: boolean }[] = [];
		const record = (step: string, geometry = true) => states.push({ step, replaying: runningOpenAnimations() > 0, ...(geometry ? { geometry: hoverGeometry() } : {}) });

		controller.toggleHover();
		controller.toggleHover();
		record('toggled off', false);
		controller.toggleHover();
		record('toggled on');

		picker.activeItems = [picker.items[1] as IQuickPickItem];
		record('replaced by next row');

		hoverService.hideHover(true);
		record('hidden externally', false);

		showHoverResult = 'undefined';
		controller.toggleHover();
		controller.toggleHover();
		record('failed to show', false);

		showHoverResult = 'hover';
		controller.toggleHover();
		record('shown before removal');
		picker.items = [];
		states.push({ step: 'items removed while shown', replaying: runningOpenAnimations() > 0, hoverShown: !!fixture.querySelector('.workbench-hover') });
		picker.items = [{ label: 'third', tooltip: 'Tooltip of third' }];
		controller.toggleHover();
		record('reopened for new items');

		assert.deepStrictEqual(states, [
			{ step: 'toggled off', replaying: false },
			{ step: 'toggled on', replaying: false, geometry: expectedGeometry },
			{ step: 'replaced by next row', replaying: false, geometry: expectedGeometry },
			{ step: 'hidden externally', replaying: false },
			{ step: 'failed to show', replaying: false },
			{ step: 'shown before removal', replaying: false, geometry: expectedGeometry },
			{ step: 'items removed while shown', replaying: false, hoverShown: false },
			{ step: 'reopened for new items', replaying: false, geometry: expectedGeometry },
		]);
	});

	test('renders the item hover in a viewport-sized host inside the list that only the hover receives pointer events in', async () => {
		await showPicker(['first']);
		await settle();
		controller.toggleHover();

		const hover = fixture.querySelector<HTMLElement>('.workbench-hover');
		const contextView = hover?.closest<HTMLElement>('.context-view');
		const host = contextView?.parentElement;
		assert.ok(hover && contextView && host);
		const hostRect = host.getBoundingClientRect();
		const contextViewStyle = mainWindow.getComputedStyle(contextView);
		const hostStyle = mainWindow.getComputedStyle(host);

		assert.deepStrictEqual({
			hostClass: host.classList.contains('quick-input-list-hover-host'),
			hostInList: !!host.parentElement?.classList.contains('quick-input-list'),
			hostCoversViewport: hostRect.left === 0 && hostRect.top === 0 && hostRect.width === mainWindow.innerWidth && hostRect.height === mainWindow.innerHeight,
			hostPointerEvents: hostStyle.pointerEvents,
			contextViewPosition: contextViewStyle.position,
			contextViewFixedClass: contextView.classList.contains('fixed'),
			contextViewPointerEvents: contextViewStyle.pointerEvents,
		}, {
			hostClass: true,
			hostInList: true,
			hostCoversViewport: true,
			hostPointerEvents: 'none',
			contextViewPosition: 'absolute',
			contextViewFixedClass: false,
			contextViewPointerEvents: 'auto',
		});
	});

	test('keeps the item hover above positioned list contents such as sticky headers and the scrollbar', async () => {
		await showPicker(['first']);
		await settle();
		controller.toggleHover();
		const hover = fixture.querySelector<HTMLElement>('.workbench-hover');
		const list = fixture.querySelector<HTMLElement>('.quick-input-list');
		assert.ok(hover && list);

		// Stands in for the list's sticky headers (z-index: 13) and scrollbar (z-index: 14) overlapping the hover
		const rect = hover.getBoundingClientRect();
		const overlay = append(list, $('div'));
		Object.assign(overlay.style, { position: 'fixed', zIndex: '14', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
		const hit = mainWindow.document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
		overlay.remove();

		assert.strictEqual(!!hit && hover.contains(hit), true);
	});

	test('dismisses the item hover when the picker moves and keeps it when relaid out in place', async () => {
		await showPicker(['first']);
		await settle();
		controller.toggleHover();
		const shown = hoverGeometry();

		controller.layout({ height: 600, width: 800 }, 0);
		const relaidOutInPlace = hoverGeometry();

		// A different size re-centres the picker, which a viewport-positioned hover would not follow
		controller.layout({ height: 600, width: 700 }, 0);
		const afterMove = hoverGeometry();

		controller.toggleHover();
		const reopened = hoverGeometry();

		assert.deepStrictEqual({ shown, relaidOutInPlace, afterMove, reopened }, {
			shown: expectedGeometry,
			relaidOutInPlace: expectedGeometry,
			afterMove: { shown: false },
			reopened: expectedGeometry,
		});
	});

	test('returns focus to where it was when the picker moves while the item hover has focus', async () => {
		await showPicker(['first']);
		await settle();
		const focusedBeforeHover = mainWindow.document.activeElement;
		controller.toggleHover();
		const hover = fixture.querySelector<HTMLElement>('.monaco-hover');
		assert.ok(hover);
		hover.focus();
		const hoverFocused = mainWindow.document.activeElement === hover;

		controller.layout({ height: 600, width: 700 }, 0);

		assert.deepStrictEqual({
			focusedBeforeHoverInPicker: !!focusedBeforeHover && widget().contains(focusedBeforeHover),
			hoverFocused,
			hoverShown: !!fixture.querySelector('.workbench-hover'),
			focusReturned: mainWindow.document.activeElement === focusedBeforeHover,
		}, { focusedBeforeHoverInPicker: true, hoverFocused: true, hoverShown: false, focusReturned: true });
	});

	function pressEscape(target: HTMLElement, shiftKey = false): void {
		target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, shiftKey, bubbles: true, cancelable: true }));
	}

	/**
	 * Focuses an element outside of the picker, as an editor would be, and shows the picker
	 * from there with the hover of its first item. Escape hides the picker the way the
	 * `quickInput.hide` keybinding does: in the same dispatch, after the hover handled it.
	 */
	async function showPickerFromOutside(): Promise<{ outside: HTMLElement; hidden: () => boolean }> {
		ignoreFocusOut = false;
		const outside = append(fixture, $('input'));
		outside.focus();
		// The test window may not have focus, in which case focus events carry no related target
		// for the picker to remember, so it returns focus the way the workbench would
		returnFocusTarget = outside;
		const picker = await showPicker(['first'], label => new MarkdownString(`[Link of ${label}](https://example.com)`));
		await settle();
		let hidden = false;
		inputs.add(picker.onDidHide(() => hidden = true));
		// Stands in for the keybinding dispatcher, which the stubbed keybinding service does not provide
		inputs.add(addDisposableListener(mainWindow, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				controller.currentQuickInput?.hide();
			}
		}));
		controller.toggleHover();
		return { outside, hidden: () => hidden };
	}

	async function pressEscapeOn(target: HTMLElement, outside: HTMLElement, hidden: () => boolean) {
		target.focus();
		const targetFocused = mainWindow.document.activeElement === target;
		pressEscape(target);
		// The focus tracker of the picker reports blur asynchronously
		await timeout(50);
		return {
			targetFocused,
			hoverShown: !!fixture.querySelector('.workbench-hover'),
			pickerHidden: hidden(),
			focusRestored: mainWindow.document.activeElement === outside,
		};
	}

	const escapeDismissedPicker = { targetFocused: true, hoverShown: false, pickerHidden: true, focusRestored: true };

	test('closes the picker and restores focus when Escape is pressed on a link in the item hover', async () => {
		const { outside, hidden } = await showPickerFromOutside();
		const link = fixture.querySelector<HTMLElement>('.workbench-hover a');
		assert.ok(link);
		assert.deepStrictEqual(await pressEscapeOn(link, outside, hidden), escapeDismissedPicker);
	});

	test('closes the picker and restores focus when Escape is pressed on the item hover itself', async () => {
		const { outside, hidden } = await showPickerFromOutside();
		const hover = fixture.querySelector<HTMLElement>('.monaco-hover');
		assert.ok(hover);
		assert.deepStrictEqual(await pressEscapeOn(hover, outside, hidden), escapeDismissedPicker);
	});

	test('closes the picker and restores focus when Escape is pressed in the picker input while the item hover is shown', async () => {
		const { outside, hidden } = await showPickerFromOutside();
		const input = widget().querySelector<HTMLElement>('.quick-input-box input');
		assert.ok(input);
		// The hover is not dismissed by Escape here, but hidden along with the picker that contains it
		const { targetFocused, pickerHidden, focusRestored } = await pressEscapeOn(input, outside, hidden);
		assert.deepStrictEqual({ targetFocused, pickerHidden, focusRestored }, { targetFocused: true, pickerHidden: true, focusRestored: true });
	});

	test('keeps focus on a link in the item hover when Shift+Escape is pressed', async () => {
		ignoreFocusOut = false;
		await showPicker(['first'], label => new MarkdownString(`[Link of ${label}](https://example.com)`));
		await settle();
		controller.toggleHover();
		const link = fixture.querySelector<HTMLElement>('.workbench-hover a');
		assert.ok(link);
		link.focus();

		pressEscape(link, true);
		await timeout(50);

		assert.deepStrictEqual({
			hoverShown: !!fixture.querySelector('.workbench-hover'),
			linkFocused: mainWindow.document.activeElement === link,
		}, { hoverShown: true, linkFocused: true });
	});

	test('focuses the list when Escape is pressed in the item hover after the previously focused element was removed', async () => {
		ignoreFocusOut = false;
		const picker = await showPicker(['first'], label => new MarkdownString(`[Link of ${label}](https://example.com)`));
		await settle();
		let hidden = false;
		inputs.add(picker.onDidHide(() => hidden = true));
		// Focused when the hover is shown, so focus would return to it
		const transient = append(widget(), $('button'));
		transient.focus();
		controller.toggleHover();
		const link = fixture.querySelector<HTMLElement>('.workbench-hover a');
		assert.ok(link);
		link.focus();
		transient.remove();
		const beforeEscape = { linkFocused: mainWindow.document.activeElement === link, transientConnected: transient.isConnected };

		pressEscape(link);
		await timeout(50);

		const list = fixture.querySelector<HTMLElement>('.quick-input-list');
		assert.ok(list);
		assert.deepStrictEqual({
			beforeEscape,
			hoverShown: !!fixture.querySelector('.workbench-hover'),
			focusInList: list.contains(mainWindow.document.activeElement),
			pickerHidden: hidden,
		}, {
			beforeEscape: { linkFocused: true, transientConnected: false },
			hoverShown: false,
			focusInList: true,
			pickerHidden: false,
		});
	});

	test('keeps the widget settled when a visible picker is replaced and animates a new show', async () => {
		await showPicker(['first']);
		await settle();

		const pickerB = inputs.add(controller.createQuickPick<IQuickPickItem>());
		pickerB.items = [{ label: 'second', tooltip: 'Tooltip of second' }];
		pickerB.show();
		const replacedByPicker = runningOpenAnimations() > 0;
		controller.toggleHover();
		const geometryAfterReplacement = hoverGeometry();
		controller.toggleHover();

		const inputBox = inputs.add(controller.createInputBox());
		inputBox.show();
		const replacedByInputBox = runningOpenAnimations() > 0;

		inputBox.hide();
		// The settled marker must not suppress the close animation
		const animatesClose = widget().getAnimations().some(a => a instanceof CSSAnimation && a.animationName === 'quick-input-widget-close');
		await raceTimeout(new Promise<void>(resolve => {
			const check = () => widget().style.display === 'none' ? resolve() : setTimeout(check, 10);
			check();
		}), 1000);
		const pickerC = inputs.add(controller.createQuickPick<IQuickPickItem>());
		pickerC.items = [{ label: 'third' }];
		pickerC.show();
		const animatesNewShow = runningOpenAnimations() > 0;

		assert.deepStrictEqual({ replacedByPicker, geometryAfterReplacement, replacedByInputBox, animatesClose, animatesNewShow }, {
			replacedByPicker: false,
			geometryAfterReplacement: expectedGeometry,
			replacedByInputBox: false,
			animatesClose: true,
			animatesNewShow: true,
		});
	});
});

suite('QuickInput resizing', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const viewStateKey = 'workbench.quickInput.viewState';
	let storageService: InMemoryStorageService;
	let fixture: HTMLElement;
	let controller: QuickInputController;
	let onDidLayoutContainer: Emitter<{ readonly container: HTMLElement; readonly dimension: { readonly width: number; readonly height: number } }>;

	setup(() => {
		storageService = store.add(new InMemoryStorageService());
		onDidLayoutContainer = store.add(new Emitter());
	});

	/**
	 * Shows a picker in a window of the given width. A second call stands for a restart, since it shares the storage.
	 * With `customWindowControls`, the picker is over a title bar that has the window controls of Windows and Linux.
	 */
	function showPicker(windowWidth: number, { anchored = false, customWindowControls = false, dockToBottom = false } = {}): HTMLElement {
		const container = document.createElement('div');
		Object.assign(container.style, { position: 'fixed', top: '0', left: '0', width: `${windowWidth}px`, height: '600px' });
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		fixture = container;

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService(customWindowControls ? { window: { titleBarStyle: 'custom', controlsStyle: 'custom' } } : undefined));
		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		instantiationService.stub(IListService, store.add(new ListService()));
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(ILayoutService, {
			_serviceBrand: undefined,
			activeContainer: fixture,
			mainContainer: fixture,
			activeContainerDimension: { width: windowWidth, height: 600 },
			activeContainerOffset: { top: customWindowControls ? 35 : 0, quickPickTop: 0 },
			onDidLayoutContainer: onDidLayoutContainer.event,
			getContainer: () => fixture,
		});
		instantiationService.stub(IContextViewService, store.add(instantiationService.createInstance(ContextViewService)));
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(IContextMenuService, { onDidShowContextMenu: Event.None });
		instantiationService.stub(IKeybindingService, {
			mightProducePrintableCharacter() { return false; },
			softDispatch() { return NoMatchingKb; },
		});
		controller = store.add(instantiationService.createInstance(QuickInputController, {
			container: fixture,
			idPrefix: 'testQuickInputResize',
			dockToBottom,
			ignoreFocusOut() { return true; },
			returnFocus() { },
			backKeybindingLabel() { return undefined; },
			setContextKey() { return undefined; },
			linkOpenerDelegate() { },
			hoverDelegate: { showHover() { return undefined; }, delay: 0 },
			styles: { ...testQuickInputStyles, widget: { ...testQuickInputStyles.widget, widgetBorder: 'black' } } // a border, as in the workbench
		}));
		controller.layout({ height: 600, width: windowWidth }, 0);
		const picker = store.add(controller.createQuickPick());
		if (anchored) {
			picker.anchor = fixture.appendChild(document.createElement('div'));
		}
		picker.show();
		const widget = fixture.querySelector<HTMLElement>('.quick-input-widget');
		assert.ok(widget);
		return widget;
	}

	/** Gives the window of the picker that was shown last another size. */
	function resizeWindow(windowWidth: number, windowHeight = 600): void {
		fixture.style.width = `${windowWidth}px`;
		fixture.style.height = `${windowHeight}px`;
		const dimension = { height: windowHeight, width: windowWidth };
		controller.layout(dimension, 0);
		onDidLayoutContainer.fire({ container: fixture, dimension });
	}

	/** Shows a picker with the given items in the widget of the picker that was shown last. */
	function showItems(items: QuickPickInput[] = createItems(50)): { picker: IQuickPick<IQuickPickItem, { useSeparators: true }>; list: HTMLElement } {
		const picker = store.add(controller.createQuickPick({ useSeparators: true }));
		picker.items = items;
		picker.show();
		const list = fixture.querySelector<HTMLElement>('.quick-input-list .monaco-list');
		assert.ok(list);
		return { picker, list };
	}

	function createItems(length: number, detail?: string): IQuickPickItem[] {
		return Array.from({ length }, (_, index) => ({ label: `item ${index}`, detail }));
	}

	function sash(edge: 'left' | 'right' | 'bottom'): HTMLElement {
		const element = fixture.querySelector<HTMLElement>(`.quick-input-resize-edge.${edge} .monaco-sash`);
		assert.ok(element);
		return element;
	}

	/** Drags an edge of the widget by `deltaX` pixels and releases it. */
	function drag(edge: 'left' | 'right', deltaX: number): void {
		sash(edge).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500, clientY: 10 }));
		mainWindow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 500 + deltaX, clientY: 10 }));
		mainWindow.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 500 + deltaX, clientY: 10 }));
	}

	/** Drags the bottom edge of the widget, or its bottom right corner, and releases it. */
	function dragBottom(deltaY: number, cornerDeltaX?: number): void {
		const target = cornerDeltaX === undefined ? sash('bottom') : sash('bottom').querySelector('.orthogonal-drag-handle.end');
		assert.ok(target);
		target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500, clientY: 100 }));
		const end = { bubbles: true, clientX: 500 + (cornerDeltaX ?? 0), clientY: 100 + deltaY };
		mainWindow.dispatchEvent(new MouseEvent('mousemove', end));
		mainWindow.dispatchEvent(new MouseEvent('mouseup', end));
	}

	function stored(): { top?: number; left?: number; width?: number; height?: number } {
		return JSON.parse(storageService.get(viewStateKey, StorageScope.APPLICATION, '{}'));
	}

	/** The widget's horizontal bounds in its window, with what is stored for the next start. */
	function state(widget: HTMLElement) {
		return { left: widget.style.left, width: widget.style.width, stored: storageService.get(viewStateKey, StorageScope.APPLICATION) ?? null };
	}

	test('dragging an edge moves both edges, and the width survives a restart', () => {
		const widget = showPicker(1000);
		const initially = state(widget);
		drag('right', 50);
		const rightEdgeDragged = state(widget);
		drag('left', -50);
		const leftEdgeDragged = state(widget);
		assert.deepStrictEqual({ initially, rightEdgeDragged, leftEdgeDragged, restarted: state(showPicker(1000)) }, {
			initially: { left: '200px', width: '600px', stored: null },
			rightEdgeDragged: { left: '150px', width: '700px', stored: '{"width":700}' },
			leftEdgeDragged: { left: '100px', width: '800px', stored: '{"width":800}' },
			restarted: { left: '100px', width: '800px', stored: '{"width":800}' },
		});
	});

	test('against the window edge the dragged edge still follows the pointer, and the width fits the window and has a minimum', () => {
		storageService.store(viewStateKey, JSON.stringify({ top: 0.2, left: 0.3 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const widget = showPicker(1000);
		const initially = state(widget);
		drag('right', 100);
		const widened = state(widget);
		drag('right', 100);
		const widenedAgain = state(widget);
		drag('right', 400);
		const widenedPastTheWindow = state(widget);
		drag('right', -900);
		assert.deepStrictEqual({ initially, widened, widenedAgain, widenedPastTheWindow, narrowedPastTheMinimum: state(widget) }, {
			initially: { left: '0px', width: '600px', stored: '{"top":0.2,"left":0.3}' },
			widened: { left: '0px', width: '700px', stored: '{"top":0.2,"left":0.3,"width":700}' },
			widenedAgain: { left: '0px', width: '800px', stored: '{"top":0.2,"left":0.3,"width":800}' },
			widenedPastTheWindow: { left: '0px', width: '998px', stored: '{"top":0.2,"left":0.3,"width":998}' },
			narrowedPastTheMinimum: { left: '150px', width: '300px', stored: '{"top":0.2,"left":0.3,"width":300}' },
		});
	});

	test('the width is limited to the window without being forgotten, and comes before the position', () => {
		storageService.store(viewStateKey, JSON.stringify({ width: 800 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const widget = showPicker(200);
		const inNarrowWindow = state(widget);
		resizeWindow(1000);
		const windowWidened = state(widget);
		storageService.store(viewStateKey, JSON.stringify({ top: 0.2, left: 0.1, width: 500 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.deepStrictEqual({ inNarrowWindow, windowWidened, movedToTheSide: state(showPicker(1000)) }, {
			inNarrowWindow: { left: '0px', width: '198px', stored: '{"width":800}' },
			windowWidened: { left: '100px', width: '800px', stored: '{"width":800}' },
			movedToTheSide: { left: '0px', width: '500px', stored: '{"top":0.2,"left":0.1,"width":500}' },
		});
	});

	test('double-clicking an edge restores the default width, and resetting the position keeps the width', () => {
		storageService.store(viewStateKey, JSON.stringify({ top: 0.2, left: 0.4, width: 700 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const widget = showPicker(1000);
		const initially = state(widget);
		const header = widget.querySelector('.quick-input-header');
		assert.ok(header);
		header.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, detail: 2 }));
		const positionReset = state(widget);
		sash('right').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual({ initially, positionReset, widthReset: state(widget) }, {
			initially: { left: '50px', width: '700px', stored: '{"top":0.2,"left":0.4,"width":700}' },
			positionReset: { left: '150px', width: '700px', stored: '{"width":700}' },
			widthReset: { left: '200px', width: '600px', stored: null },
		});
	});

	test('restoring the default width moves the quick input back inside the window', () => {
		storageService.store(viewStateKey, JSON.stringify({ top: 0.2, left: 0.15, width: 300 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const widget = showPicker(1000);
		const initially = state(widget);
		sash('left').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual({ initially, widthReset: state(widget) }, {
			initially: { left: '0px', width: '300px', stored: '{"top":0.2,"left":0.15,"width":300}' },
			widthReset: { left: '0px', width: '600px', stored: '{"top":0.2,"left":0.3}' },
		});
	});

	test('a quick input over the title bar stays clear of the window controls when it is moved or widened', () => {
		const controlsWidth = isWeb || isMacintosh ? 0 : 140; // only Windows and Linux desktop have custom window controls
		const bounds = (widget: HTMLElement) => ({ left: widget.style.left, width: widget.style.width });
		const widget = showPicker(1000, { customWindowControls: true });
		const header = widget.querySelector('.quick-input-header');
		assert.ok(header);
		header.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 400, clientY: 5 }));
		mainWindow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 2000, clientY: 5 }));
		mainWindow.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 2000, clientY: 5 }));
		const movedToTheRight = bounds(widget);
		drag('right', 400);
		assert.deepStrictEqual({ movedToTheRight, widened: bounds(widget) }, {
			movedToTheRight: { left: `${398 - controlsWidth}px`, width: '600px' },
			widened: { left: '0px', width: `${998 - controlsWidth}px` },
		});
	});

	test('an anchored quick input has its own width and no resizable edges, and leaves the width of the next quick input alone', () => {
		const look = (widget: HTMLElement) => ({
			...state(widget),
			edges: Array.from(widget.querySelectorAll('.quick-input-resize-edge'), edge => mainWindow.getComputedStyle(edge).display),
		});
		const showInSameWidget = (anchored: boolean) => {
			const picker = store.add(controller.createQuickPick());
			picker.anchor = anchored ? fixture.appendChild(document.createElement('div')) : undefined;
			picker.show();
		};
		const anchoredFirst = look(showPicker(1000, { anchored: true }));
		storageService.store(viewStateKey, JSON.stringify({ width: 800 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const widget = showPicker(1000);
		const resized = look(widget);
		showInSameWidget(true);
		const anchoredNext = look(widget);
		showInSameWidget(false);
		assert.deepStrictEqual({ anchoredFirst, resized, anchoredNext, resizedAgain: look(widget) }, {
			anchoredFirst: { left: '0px', width: '380px', stored: null, edges: ['none', 'none', 'none'] },
			resized: { left: '100px', width: '800px', stored: '{"width":800}', edges: ['block', 'block', 'block'] },
			anchoredNext: { left: '0px', width: '380px', stored: '{"width":800}', edges: ['none', 'none', 'none'] },
			resizedAgain: { left: '100px', width: '800px', stored: '{"width":800}', edges: ['block', 'block', 'block'] },
		});
	});

	for (const [name, items, itemHeight] of [
		['items', createItems(50), QUICK_INPUT_ITEM_HEIGHT],
		['items with detail', createItems(50, 'detail'), QUICK_INPUT_ITEM_WITH_DETAIL_HEIGHT],
		['separators', [{ label: 'first' }, { type: 'separator', label: 'section' }, ...createItems(50)], QUICK_INPUT_ITEM_HEIGHT],
	] as [string, QuickPickInput[], number][]) {
		test(`dragging the bottom edge shows one standard row at a time (${name})`, () => {
			showPicker(1000);
			const { list } = showItems(items);
			const row = list.querySelector<HTMLElement>('.monaco-list-row');
			const initially = parseFloat(list.style.maxHeight);
			dragBottom(QUICK_INPUT_ITEM_HEIGHT);
			assert.deepStrictEqual({ rowHeight: row?.clientHeight, grownBy: parseFloat(list.style.maxHeight) - initially }, { rowHeight: itemHeight, grownBy: QUICK_INPUT_ITEM_HEIGHT });
		});
	}

	test('a quick tree is resized by rows and stays limited in a window without room for it', () => {
		showPicker(1000);
		const quickTree = store.add(controller.createQuickTree());
		quickTree.setItemTree(createItems(50));
		quickTree.show();
		const tree = fixture.querySelector<HTMLElement>('.quick-input-tree .monaco-list');
		assert.ok(tree);
		const initially = parseFloat(tree.style.maxHeight);
		dragBottom(QUICK_INPUT_ITEM_HEIGHT);
		const grownBy = parseFloat(tree.style.maxHeight) - initially;
		resizeWindow(1000, 30);
		assert.deepStrictEqual({ grownBy, withoutRoom: tree.style.maxHeight }, { grownBy: QUICK_INPUT_ITEM_HEIGHT, withoutRoom: `${QUICK_INPUT_LIST_SCROLL_INDICATOR_HEIGHT}px` });
	});

	test('dragging the bottom edge adds up over several drags, and double-clicking it restores the default height only', () => {
		showPicker(1000);
		showItems();
		drag('right', 50);
		dragBottom(10);
		dragBottom(10);
		const dragged = stored();
		sash('bottom').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual({ dragged, reset: stored() }, { dragged: { width: 700, height: 260 }, reset: { width: 700 } });
	});

	test('dragging a bottom corner resizes both ways, and the size survives a restart and resetting the position', () => {
		const widget = showPicker(1000);
		showItems();
		dragBottom(60, 40);
		const dragged = { width: widget.style.width, stored: stored() };
		widget.querySelector('.quick-input-header')?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, detail: 2 }));
		const positionReset = stored();
		const restarted = showPicker(1000);
		const { list } = showItems();
		assert.deepStrictEqual({ dragged, positionReset, restarted: { width: restarted.style.width, listHeight: list.style.maxHeight } }, {
			dragged: { width: '680px', stored: { width: 680, height: 300 } },
			positionReset: { width: 680, height: 300 },
			restarted: { width: '680px', listHeight: `${13 * QUICK_INPUT_ITEM_HEIGHT + QUICK_INPUT_LIST_SCROLL_INDICATOR_HEIGHT}px` },
		});
	});

	test('filtering limits the height to the content without forgetting the height asked for', () => {
		showPicker(1000);
		const { picker, list } = showItems();
		dragBottom(80);
		const look = () => ({ maxHeight: parseFloat(list.style.maxHeight), disabled: sash('bottom').classList.contains('disabled'), height: stored().height });
		const initially = look();
		picker.value = 'item 49';
		const filtered = look();
		picker.value = '';
		assert.deepStrictEqual({ initially, filtered, unfiltered: look() }, {
			initially: { maxHeight: 314, disabled: false, height: 320 },
			filtered: { maxHeight: QUICK_INPUT_ITEM_HEIGHT + QUICK_INPUT_LIST_SCROLL_INDICATOR_HEIGHT, disabled: true, height: 320 },
			unfiltered: { maxHeight: 314, disabled: false, height: 320 },
		});
	});

	test('a list that fits is shown in full, also with rows of another height', () => {
		showPicker(1000);
		const { list } = showItems([{ label: 'first' }, { type: 'separator', label: 'section' }, ...createItems(3)]);
		const rows = list.querySelector<HTMLElement>('.monaco-list-rows');
		assert.ok(rows);
		assert.ok(list.clientHeight >= rows.offsetHeight, `${list.clientHeight} < ${rows.offsetHeight}`);
	});

	test('laying out a small list again keeps its scroll position', () => {
		storageService.store(viewStateKey, JSON.stringify({ height: 66 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		showPicker(1000);
		const { picker, list } = showItems();
		picker.focus(QuickPickFocus.Last);
		const lastRow = () => list.querySelector<HTMLElement>('.monaco-list-row.focused')!.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
		const initially = lastRow();
		resizeWindow(900);
		assert.deepStrictEqual({ visible: initially <= 0, moved: lastRow() - initially }, { visible: true, moved: 0 });
	});

	test('a resized quick input stays inside a smaller window and gets its size back', () => {
		storageService.store(viewStateKey, JSON.stringify({ top: 0.7, left: 0.5, width: 700, height: 400 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const widget = showPicker(1000);
		const { list } = showItems();
		const size = { width: widget.clientWidth, listHeight: list.clientHeight };
		const inside = (width: number, height: number) => widget.offsetLeft >= 0 && widget.offsetTop >= 0 && widget.offsetLeft + widget.clientWidth <= width && widget.offsetTop + widget.clientHeight <= height;
		const initially = inside(1000, 600);
		resizeWindow(500, 300);
		const smaller = inside(500, 300);
		resizeWindow(1000, 600);
		assert.deepStrictEqual({ initially, smaller, size: { width: widget.clientWidth, listHeight: list.clientHeight } }, { initially: true, smaller: true, size });
	});

	test('a moved quick input is shown again exactly where it was put', () => {
		const widget = showPicker(1000);
		const { picker } = showItems();
		const header = widget.querySelector('.quick-input-header');
		assert.ok(header);
		header.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 400, clientY: 5 }));
		mainWindow.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 477, clientY: 88 }));
		mainWindow.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 477, clientY: 88 }));
		const position = () => ({ left: widget.offsetLeft, top: widget.offsetTop });
		const moved = position();
		picker.hide();
		picker.show();
		const shownAgain = position();
		const restarted = showPicker(1000);
		assert.deepStrictEqual({ moved, shownAgain, restarted: { left: restarted.offsetLeft, top: restarted.offsetTop } }, {
			moved: { left: 277, top: 83 },
			shownAgain: { left: 277, top: 83 },
			restarted: { left: 277, top: 83 },
		});
	});

	for (const stored of [{ top: 0.8, left: 0.95 }, { top: 0.8, left: 0.05, width: 700, height: 300 }, { top: 4, left: -3 }]) {
		test(`a quick input is moved into a window without room for its position, and returns when there is room (${JSON.stringify(stored)})`, () => {
			storageService.store(viewStateKey, JSON.stringify(stored), StorageScope.APPLICATION, StorageTarget.MACHINE);
			const widget = showPicker(1000);
			const { picker } = showItems();
			const bounds = () => ({ left: widget.offsetLeft, top: widget.offsetTop, right: widget.offsetLeft + widget.offsetWidth, bottom: widget.offsetTop + widget.offsetHeight });
			const initially = bounds();
			const outside: object[] = [];
			for (const [width, height] of [[1000, 600], [400, 600], [1000, 200], [300, 150], [1600, 300]]) {
				resizeWindow(width, height);
				for (const reopen of [false, true]) {
					if (reopen) {
						picker.hide();
						picker.items = createItems(50);
						picker.show();
					}
					const { left, top, right, bottom } = bounds();
					if (left < 0 || top < 0 || right > width || bottom > height) {
						outside.push({ width, height, reopen, left, top, right, bottom });
					}
				}
			}
			resizeWindow(1000, 600);
			assert.deepStrictEqual({ outside, finally: bounds(), stored: storageService.get(viewStateKey, StorageScope.APPLICATION) }, { outside: [], finally: initially, stored: JSON.stringify(stored) });
		});
	}

	test('the commands resize within the limits and reset the size, and keep the position', () => {
		storageService.store(viewStateKey, JSON.stringify({ top: 0.1, left: 0.5 }), StorageScope.APPLICATION, StorageTarget.MACHINE);
		showPicker(1000);
		showItems();
		controller.resize(QUICK_INPUT_RESIZE_WIDTH_INCREMENT, QUICK_INPUT_ITEM_HEIGHT);
		const grown = stored();
		controller.resize(-10000, -10000);
		const smallest = stored();
		controller.resize(-QUICK_INPUT_RESIZE_WIDTH_INCREMENT, -QUICK_INPUT_ITEM_HEIGHT);
		const smallestAgain = stored();
		controller.resetSize();
		assert.deepStrictEqual({ grown, smallest, smallestAgain, reset: stored() }, {
			grown: { top: 0.1, left: 0.5, width: 660, height: 262 },
			smallest: { top: 0.1, left: 0.5, width: 300, height: 22 },
			smallestAgain: { top: 0.1, left: 0.5, width: 300, height: 22 },
			reset: { top: 0.1, left: 0.5 },
		});
	});

	for (const options of [{ anchored: true }, { dockToBottom: true }]) {
		test(`the commands leave a quick input with a size of its own alone (${Object.keys(options)[0]})`, () => {
			const widget = showPicker(1000, options);
			const initially = state(widget);
			controller.resize(QUICK_INPUT_RESIZE_WIDTH_INCREMENT, QUICK_INPUT_ITEM_HEIGHT);
			controller.resetSize();
			assert.deepStrictEqual(state(widget), initially);
		});
	}
});
