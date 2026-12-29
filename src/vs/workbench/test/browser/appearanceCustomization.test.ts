/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../base/browser/dom.js';
import { IKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { ContextView, ContextViewDOMPosition } from '../../../base/browser/ui/contextview/contextview.js';
import { IMenuStyles, Menu, unthemedMenuStyles } from '../../../base/browser/ui/menu/menu.js';
import { ensureCodeWindow, mainWindow } from '../../../base/browser/window.js';
import { Action, IAction } from '../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { KeyCodeUtils } from '../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWeb, isWindows } from '../../../base/common/platform.js';
import { mock } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { AccessibleContentProvider, AccessibleViewType, AccesibleViewContentProvider, IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IContextViewDelegate, IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ResolutionResult, ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { MockContextKeyService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { InMemoryStorageService, IStorageService } from '../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../platform/telemetry/common/telemetryUtils.js';
import { TestColorTheme, TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { AppearanceCustomization } from '../../browser/appearanceCustomization/appearanceCustomization.js';
import { AppearanceEditor, AppearanceEditorInput } from '../../browser/appearanceCustomization/appearanceEditor.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, IAppearanceCustomizationPatch, IAppearanceCustomizationSummary, IAppearanceMenuOptions, mixedAppearanceValue } from '../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { AppearanceCombinedPanel, IAppearanceEmojiPicker } from '../../browser/appearanceCustomization/appearanceCustomizationWidget.js';
import { getPickableIcons } from '../../services/userDataProfile/browser/iconPicker.js';
import { IEditorGroup } from '../../services/editor/common/editorGroupsService.js';
import { Codicon } from '../../../base/common/codicons.js';
import '../../browser/media/style.css';

/** A menu that disposes its items when it is disposed. */
class OwningMenu extends Menu {
	constructor(container: HTMLElement, actions: IAction[], styles: IMenuStyles, private readonly owned: DisposableStore) {
		super(container, actions, {}, styles);
	}

	override dispose(): void {
		super.dispose();
		this.owned.dispose();
	}
}

class TestAppearanceCustomization extends AppearanceCustomization {
	get activeSession() {
		return this.active.value;
	}
}

suite('AppearanceCustomization', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const palette = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'].map(name => ({ id: `terminal.ansi${name}`, label: name }));
	const otherColors = palette.map(color => ({ id: color.id.replace('terminal.ansi', 'terminal.ansiBright'), label: `Bright ${color.label}` }));

	test('shared editor retains a failed draft and reports only saved changes', async () => {
		const { host, options, services, summaries, providers, theme } = setup();
		const errors: string[] = [];
		const storage = store.add(new InMemoryStorageService());
		const child = store.add(services.createChild(new ServiceCollection(
			[IStorageService, storage],
			[ITelemetryService, NullTelemetryService],
			[INotificationService, new class extends mock<INotificationService>() {
				override error(error: string | Error) { errors.push(String(error)); }
			}()],
		)));
		const group = new class extends mock<IEditorGroup>() {
			override async closeEditor() { editor.clearInput(); return true; }
		}();
		const editor = store.add(child.createInstance(AppearanceEditor, group));
		editor.create(host);
		const saved: string[] = [];
		let fail = true;
		const input = store.add(new AppearanceEditorInput({
			title: 'Edit Terminal Tab',
			namePlaceholder: 'Terminal name',
			nameAriaLabel: 'Terminal Name',
			defaultIcon: Codicon.terminal,
			appearance: options,
			save: async state => {
				if (fail) {
					fail = false;
					throw new Error('Save failed');
				}
				saved.push(`${state.name}:${String(state.color)}`);
			},
		}));
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		editor.layout(new dom.Dimension(396, 600));
		const name = host.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!;
		name.focus();
		press(name, 'F1', 112, { altKey: true });
		const help = providers[0];
		assert.ok(help.provideContent().includes('Use Tab to move through the form'));
		help.onClose();
		await Promise.resolve();
		help.dispose();
		name.value = 'Updated';
		name.dispatchEvent(new Event('input'));
		host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Red"]')!.click();
		theme.setTheme(new TestColorTheme({ 'input.background': '#ffffff', 'terminal.ansiRed': '#ff0000' }, ColorScheme.LIGHT));
		const lightNameColor = name.style.color;
		theme.setTheme(new TestColorTheme({ 'input.background': '#000000', 'terminal.ansiRed': '#ff0000' }, ColorScheme.DARK));
		const darkNameColor = name.style.color;
		const save = () => Array.from(host.querySelectorAll<HTMLElement>('.appearance-editor-footer .monaco-button')).find(button => button.textContent === 'Save')!;
		save().click();
		await timeout(0);
		const afterFailure = { name: name.value, open: !!editor.input, errors: [...errors] };
		save().click();
		await timeout(0);
		assert.deepStrictEqual({ lightNameColor, darkNameColor, afterFailure, saved, closed: !editor.input, changedParts: summaries[0]?.changedParts }, {
			lightNameColor: '',
			darkNameColor: 'var(--vscode-terminal-ansiRed)',
			afterFailure: { name: 'Updated', open: true, errors: ['Error: Save failed'] },
			saved: ['Updated:terminal.ansiRed'],
			closed: true,
			changedParts: ['name', 'color'],
		});
	});

	test('shared editor discards canceled drafts and waits for an in-flight save', async () => {
		const { host, options, services, summaries } = setup();
		const storage = store.add(new InMemoryStorageService());
		const child = store.add(services.createChild(new ServiceCollection(
			[IStorageService, storage],
			[ITelemetryService, NullTelemetryService],
			[INotificationService, new class extends mock<INotificationService>() {
				override error(error: string | Error) { throw error; }
			}()],
		)));
		const group = new class extends mock<IEditorGroup>() {
			override async closeEditor() { editor.clearInput(); return true; }
		}();
		const editor = store.add(child.createInstance(AppearanceEditor, group));
		editor.create(host);
		const pending = new DeferredPromise<void>();
		const input = store.add(new AppearanceEditorInput({
			title: 'Edit Terminal Tab',
			namePlaceholder: 'Terminal name',
			nameAriaLabel: 'Terminal Name',
			defaultIcon: Codicon.terminal,
			appearance: options,
			save: () => pending.p,
		}));
		const button = (label: string) => Array.from(host.querySelectorAll<HTMLElement>('.appearance-editor-footer .monaco-button')).find(element => element.textContent === label)!;
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Red"]')!.click();
		button('Cancel').click();
		const canceled = summaries.map(summary => summary.hadChanges);
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Red"]')!.click();
		button('Save').click();
		editor.clearInput();
		const beforeCompletion = summaries.length;
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ canceled, beforeCompletion, completed: summaries.map(summary => summary.hadChanges) }, {
			canceled: [false],
			beforeCompletion: 1,
			completed: [false, true],
		});
	});

	function setup(overrides: Partial<IAppearanceMenuOptions> = {}, container: HTMLElement = document.body) {
		const host = dom.append(container, dom.$('div'));
		host.style.cssText = 'position: fixed; top: 40px; left: 40px; width: 900px; height: 700px;';
		const target = dom.append(host, dom.$('button', undefined, 'Builds'));
		store.add(toDisposable(() => host.remove()));
		const patches: IAppearanceCustomizationPatch[] = [];
		const resets: (AppearanceCustomizationProperty | 'all')[] = [];
		const summaries: IAppearanceCustomizationSummary[] = [];
		const options: IAppearanceMenuOptions = {
			anchor: target, focusTarget: target, targetLabel: 'Builds',
			name: { value: 'Builds', state: 'editable', emptyValue: 'New Group' },
			appearance: { icon: undefined, color: undefined },
			capabilities: { name: true, customColor: true, emoji: true },
			palette,
			otherColors,
			apply: patch => patches.push(patch),
			reset: () => resets.push('all'),
			resetProperty: property => resets.push(property),
			onClose: summary => summaries.push(summary),
			...overrides,
		};
		const theme = new TestThemeService();
		store.add(theme._onThemeChange);
		store.add(theme._onFileIconThemeChange);
		store.add(theme._onProductIconThemeChange);
		const view = store.add(new ContextView(host, ContextViewDOMPosition.FIXED));
		const context = new class extends mock<IContextViewService>() {
			override showContextView(delegate: IContextViewDelegate) {
				view.show(delegate);
				return { close: () => view.hide() };
			}
			override hideContextView(data?: unknown) { view.hide(data); }
			override layout() { view.layout(); }
		}();
		const providers: AccessibleContentProvider[] = [];
		const accessibility = new class extends mock<IAccessibleViewService>() {
			override getOpenAriaHint() { return null; }
			override show(provider: AccesibleViewContentProvider) {
				assert.ok(provider instanceof AccessibleContentProvider);
				providers.push(provider);
			}
		}();
		/** The user's keybindings, as `ctrl+shift+alt+meta+Key` to a command. */
		const keybindings = new Map([['alt+F1', 'editor.action.accessibilityHelp'], ['alt+F2', 'editor.action.accessibleView']]);
		const services = store.add(new InstantiationService(new ServiceCollection(
			[IContextViewService, context],
			[IAccessibleViewService, accessibility],
			[IKeybindingService, new class extends mock<IKeybindingService>() {
				override softDispatch(e: IKeyboardEvent): ResolutionResult {
					const commandId = keybindings.get(`${e.ctrlKey ? 'ctrl+' : ''}${e.shiftKey ? 'shift+' : ''}${e.altKey ? 'alt+' : ''}${e.metaKey ? 'meta+' : ''}${KeyCodeUtils.toString(e.keyCode)}`);
					return commandId ? { kind: ResultKind.KbFound, commandId, commandArgs: undefined, isBubble: false } : { kind: ResultKind.NoMatchingKb };
				}
			}()],
			[IHoverService, new class extends mock<IHoverService>() {
				override setupDelayedHover() { return Disposable.None; }
				override setupManagedHover() { return { dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } }; }
			}()],
			[IThemeService, theme],
			[IConfigurationService, new TestConfigurationService()],
			[IContextKeyService, store.add(new MockContextKeyService())],
		), true));
		const controller = store.add(services.createInstance(TestAppearanceCustomization));

		/** Renders the Appearance item (0) in a menu with Rename, and disposes the items with the menu, as a consumer's context menu does. */
		const openMenu = (styles = unthemedMenuStyles) => {
			const owned = store.add(new DisposableStore());
			const actions = controller.createMenuActions(() => options).map(action => owned.add(action));
			return store.add(new OwningMenu(dom.append(host, dom.$('div')), [...actions, owned.add(new Action('rename', 'Rename...'))], styles, owned));
		};
		const query = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector);
		const queryAll = <T extends HTMLElement = HTMLElement>(selector: string) => Array.from(host.querySelectorAll<T>(selector));
		const panel = () => query('.appearance-panel');
		const swatches = () => queryAll('.appearance-swatches .appearance-swatch');
		/** The first menu item with this label. */
		const item = (label: string) => queryAll('.action-menu-item').find(row => !row.closest('.appearance-panel') && row.textContent === label)!;
		/** Expands More Colors or, focusing its search as a click does, More Icons. */
		const expand = (property: AppearanceCustomizationProperty) => click(query(`${property === 'color' ? '.appearance-swatches' : '.appearance-icon-presets'} .appearance-more`)!, true);
		return { expand, host, target, options, patches, resets, summaries, providers, keybindings, view, theme, services, controller, openMenu, query, queryAll, panel, swatches, item };
	}

	function press(element: HTMLElement, key: string, keyCode: number, init?: KeyboardEventInit): KeyboardEvent {
		const event = new KeyboardEvent(dom.EventType.KEY_DOWN, { key, keyCode, bubbles: true, cancelable: true, ...init });
		element.dispatchEvent(event);
		return event;
	}

	/** Runs an action that moves focus, firing the focus event an unfocused test window omits. */
	function movingFocus<T>(action: () => T): T {
		const before = dom.getActiveElement();
		const result = action();
		const after = dom.getActiveElement();
		if (after !== before && dom.isHTMLElement(after) && !after.ownerDocument.hasFocus()) {
			after.dispatchEvent(new FocusEvent(dom.EventType.FOCUS));
		}
		return result;
	}

	function click(element: HTMLElement, pointer?: boolean): void {
		element.dispatchEvent(new MouseEvent(dom.EventType.CLICK, { bubbles: true, cancelable: true, detail: pointer ? 1 : 0 }));
	}

	function type(input: HTMLInputElement, value: string): void {
		input.value = value;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}

	function checked(elements: HTMLElement[]): number[] {
		return elements.flatMap((element, index) => element.getAttribute('aria-checked') === 'true' ? [index] : []);
	}

	test('embedded pickers expand under their own labels, replace icon presets without hidden keyboard stops, and leave dismissal to the form', () => {
		const { controller, host, options, query, queryAll } = setup();
		const embedded = store.add(controller.embed(host, options, () => { }));
		const colorMore = query('.appearance-swatches .appearance-more')!;
		const iconMore = query('.appearance-icon-presets .appearance-more')!;
		const swatchGroup = query('.appearance-swatches .appearance-preset-group')!;
		const alignedPresets = swatchGroup.lastElementChild!.getBoundingClientRect().right === swatchGroup.getBoundingClientRect().right;
		click(colorMore);
		const colorSection = query('.appearance-color-section')!;
		const colorOrder = colorSection.previousElementSibling === query('.appearance-swatches') && colorSection.nextElementSibling === query('.appearance-icon-presets');
		const colorPreset = query<HTMLElement>('.appearance-swatch')!;
		colorPreset.focus();
		press(colorPreset, 'ArrowDown', 40);
		const downToHex = dom.getActiveElement() === query('.appearance-hex-header');
		click(iconMore);
		embedded.layout();
		press(iconMore, 'Home', 36);
		const visibleStop = dom.getActiveElement() === iconMore;
		press(iconMore, 'ArrowDown', 40);
		const downToSearch = dom.getActiveElement() === query('.appearance-icon-search input');
		press(query('.appearance-icon-search input')!, 'ArrowUp', 38);
		const upToDisclosure = dom.getActiveElement() === iconMore;
		const escape = press(iconMore, 'Escape', 27);
		assert.deepStrictEqual({
			alignedPresets, colorOrder, downToHex, visibleStop, downToSearch, upToDisclosure,
			presetsHidden: query<HTMLElement>('.appearance-icon-presets .appearance-preset-group')!.style.display === 'none',
			gridHeight: query<HTMLElement>('.appearance-icons .icon-select-box-container > .monaco-scrollable-element')?.style.height,
			resets: queryAll('.appearance-reset').length,
			disclosureChecked: iconMore.hasAttribute('aria-checked'),
			escapePrevented: escape.defaultPrevented,
			connected: embedded.domNode.isConnected,
		}, {
			alignedPresets: true, colorOrder: true, downToHex: true, visibleStop: true, downToSearch: true, upToDisclosure: true,
			presetsHidden: true, gridHeight: '204px', resets: 0, disclosureChecked: false, escapePrevented: false, connected: true,
		});
	});

	test('a clicked swatch takes focus, so Enter afterwards repeats it rather than the previously focused swatch', () => {
		const { openMenu, panel, swatches, patches } = setup();
		const menu = openMenu();
		menu.trigger(0);
		swatches()[0].focus();
		click(swatches()[3], true);
		const focused = dom.getActiveElement() === swatches()[3];
		press(dom.getActiveElement() as HTMLElement, 'Enter', 13);
		const open = !!panel();
		menu.dispose();
		assert.deepStrictEqual({ focused, open, patches }, { focused: true, open: true, patches: [{ color: 'terminal.ansiYellow' }] });
	});

	test('embedded preset focus selects the draft and keeps disclosures as separate tab stops', () => {
		const { controller, host, options, query, patches } = setup();
		store.add(controller.embed(host, options, () => { }));
		const first = query<HTMLElement>('.appearance-swatch')!;
		const more = query<HTMLElement>('.appearance-swatches .appearance-more')!;
		movingFocus(() => first.focus());
		movingFocus(() => press(first, 'ArrowRight', 39));
		const focused = dom.getActiveElement() as HTMLElement;
		press(more, 'Enter', 13);
		assert.deepStrictEqual({
			patches,
			checked: focused.getAttribute('aria-checked'),
			moreTabIndex: more.tabIndex,
			radioTabIndex: focused.tabIndex,
			expanded: more.getAttribute('aria-expanded'),
			panelTabIndex: query('.appearance-panel')!.hasAttribute('tabindex'),
		}, {
			patches: [{ color: 'terminal.ansiBlack' }, { color: 'terminal.ansiRed' }],
			checked: 'true', moreTabIndex: 0, radioTabIndex: 0, expanded: 'true', panelTabIndex: false,
		});
	});

	test('embedded icon grid selects the focused icon, while search results are only focused', () => {
		const { controller, host, options, query, patches } = setup({ appearance: { icon: undefined, color: undefined } });
		store.add(controller.embed(host, options, () => { }));
		query<HTMLElement>('.appearance-icon-presets .appearance-more')!.click();
		const grid = query<HTMLElement>('.icon-select-icons-container')!;
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		press(input, 'ArrowDown', 40);
		const fromSearch = patches.length;
		grid.focus();
		press(grid, 'ArrowRight', 39);
		assert.deepStrictEqual({ fromSearch, fromGrid: patches.length - fromSearch > 0 }, { fromSearch: 0, fromGrid: true });
	});

	test('the color field and hue strip are keyboard-operable sliders that update the draft', () => {
		const { controller, host, options, query, patches } = setup({ appearance: { icon: undefined, color: '#808080' } });
		store.add(controller.embed(host, options, () => { }));
		query<HTMLElement>('.appearance-swatches .appearance-more')!.click();
		const field = query<HTMLElement>('[role="slider"][aria-label="Saturation and brightness"]')!;
		const hue = query<HTMLElement>('[role="slider"][aria-label="Hue"]')!;
		field.focus();
		press(field, 'ArrowRight', 39);
		press(field, 'ArrowDown', 40);
		hue.focus();
		const dial = hue.querySelector<HTMLElement>('.slider')!;
		const top = () => parseFloat(dial.style.top);
		const initialTop = top();
		press(hue, 'ArrowDown', 40);
		const lowerTop = top();
		const lowerHue = hue.getAttribute('aria-valuenow');
		press(hue, 'ArrowUp', 38);
		assert.deepStrictEqual({
			tabStops: [field.tabIndex, hue.tabIndex],
			hidden: field.closest('[aria-hidden="true"]') !== null,
			changed: patches.length,
			saturation: field.getAttribute('aria-valuenow'),
			brightness: field.getAttribute('aria-valuetext'),
			hue: [lowerHue, hue.getAttribute('aria-valuenow')],
			dial: [lowerTop > initialTop, top() < lowerTop],
		}, {
			tabStops: [0, 0], hidden: false, changed: 2,
			saturation: '1', brightness: '1% saturation, 49% brightness', hue: ['1', '0'],
			dial: [true, true],
		});
	});

	test('embedded color controls use a standard focus stroke separated from their fill', function () {
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}
		const { controller, host, options, query } = setup({ appearance: { icon: undefined, color: '#123456' } });
		host.classList.add('monaco-workbench');
		host.style.setProperty('--vscode-strokeThickness', '1px');
		host.style.setProperty('--vscode-focusBorder', 'rgb(0, 0, 255)');
		store.add(controller.embed(host, options, () => { }));
		query<HTMLElement>('.appearance-swatches .appearance-more')!.click();
		const themes = ['vs-dark', 'vs', 'hc-black', 'hc-light'];
		const actual = themes.map(theme => {
			host.classList.remove(...themes);
			host.classList.add(theme);
			const paint = (selector: string) => {
				const element = query<HTMLElement>(selector)!;
				element.focus();
				const style = dom.getWindow(element).getComputedStyle(element);
				return [element.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.outlineOffset];
			};
			const header = paint('.appearance-hex-header');
			const field = paint('[aria-label="Saturation and brightness"]');
			const hue = paint('[aria-label="Hue"]');
			press(query('.appearance-hex-header')!, 'Enter', 13);
			const input = paint('.appearance-hex-input');
			press(query('.appearance-hex-input')!, 'Escape', 27);
			return { header, field, hue, input };
		});
		const ring = [true, 'solid', '1px', '1px'];
		assert.deepStrictEqual(actual, themes.map(() => ({ header: ring, field: ring, hue: ring, input: ring })));
	});

	test('the keyboard opens Appearance on the current swatch, moves between swatches, and Left on the first swatch returns to the item with the menu open', () => {
		const { openMenu, panel, swatches, item, patches } = setup({ appearance: { icon: undefined, color: 'terminal.ansiBlack' } });
		const menu = openMenu();
		let cancelled = 0;
		store.add(menu.onDidCancel(() => cancelled++));
		const row = item('Appearance');
		row.focus();
		press(row, 'ArrowRight', 39);
		row.dispatchEvent(new KeyboardEvent(dom.EventType.KEY_UP, { key: 'ArrowRight', keyCode: 39, bubbles: true }));
		const focusedSwatch = () => swatches().indexOf(dom.getActiveElement() as HTMLElement);
		const opened = focusedSwatch();
		press(swatches()[0], 'ArrowRight', 39);
		const right = focusedSwatch();
		press(swatches()[1], 'Home', 36);
		const home = focusedSwatch();
		press(swatches()[0], 'ArrowLeft', 37);
		const left = { open: !!panel(), focused: dom.getActiveElement() === row, cancelled };
		menu.dispose();
		assert.deepStrictEqual({ opened, right, home, left, patches }, {
			opened: 0, right: 1, home: 0, left: { open: false, focused: true, cancelled: 0 }, patches: [],
		});
	});

	test('the hex color shows the current color, and Enter or F2 edits it: Enter applies a valid color, with or without #, and Escape cancels, with the menu open', () => {
		const { expand, openMenu, query, panel, swatches, patches } = setup({ appearance: { icon: undefined, color: '#123456' } });
		const menu = openMenu();
		menu.trigger(0);
		const openedFocus = swatches().indexOf(dom.getActiveElement() as HTMLElement);
		expand('color');
		const header = query('.appearance-hex-header')!;
		const input = query<HTMLInputElement>('.appearance-hex-input')!;
		const state = () => ({
			editing: query('.appearance-color-editor')!.classList.contains('editing'),
			focus: dom.getActiveElement() === header ? 'header' : dom.getActiveElement() === input ? 'input' : swatches().indexOf(dom.getActiveElement() as HTMLElement),
			value: query('.appearance-hex-value')!.textContent, label: header.getAttribute('aria-label'), open: !!panel(),
		});
		const opened = { ...state(), focus: openedFocus, role: header.getAttribute('role'), tabIndex: header.tabIndex, description: header.getAttribute('aria-description'), checked: checked(swatches()) };
		header.focus();
		press(header, 'Enter', 13);
		const editing = { ...state(), text: input.value, selected: [input.selectionStart, input.selectionEnd] };
		type(input, 'ab12cd');
		press(input, 'Enter', 13);
		const applied = state();
		press(header, 'F2', 113);
		type(input, '#ff0000');
		press(input, 'Escape', 27);
		const cancelled = state();
		press(header, ' ', 32);
		type(input, '#12');
		press(input, 'Enter', 13);
		const invalid = state();
		menu.dispose();
		assert.deepStrictEqual({ opened, editing, applied, cancelled, invalid, patches }, {
			opened: { editing: false, focus: 0, value: '#123456', label: 'Hex color #123456', open: true, role: 'button', tabIndex: 0, description: 'Press Enter or F2 to edit.', checked: [] },
			editing: { editing: true, focus: 'input', value: '#123456', label: 'Hex color #123456', open: true, text: '#123456', selected: [0, 7] },
			applied: { editing: false, focus: 'header', value: '#ab12cd', label: 'Hex color #ab12cd', open: true },
			cancelled: { editing: false, focus: 'header', value: '#ab12cd', label: 'Hex color #ab12cd', open: true },
			invalid: { editing: false, focus: 'header', value: '#ab12cd', label: 'Hex color #ab12cd', open: true },
			patches: [{ color: '#ab12cd' }],
		});
	});

	test('choices, the hex color and the icon search retain keyboard focus rings inside a context-view menu', function () {
		// Hidden Electron windows do not match focus pseudo-classes; run these tests in a browser.
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}

		const { expand, host, openMenu, query, panel, swatches } = setup({ appearance: { icon: 'rocket', color: 'terminal.ansiRed' } });
		host.classList.add('monaco-workbench', 'context-view', 'monaco-menu-container');
		host.style.setProperty('--vscode-focusBorder', 'rgb(0, 0, 255)');
		const menu = openMenu();
		const paint = (element: HTMLElement, boundary = element.closest<HTMLElement>('.monaco-inputbox') ?? element) => {
			element.focus();
			const style = dom.getWindow(boundary).getComputedStyle(boundary);
			return [element.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
		};
		const themes = ['vs-dark', 'vs', 'hc-black', 'hc-light'];
		const actual = themes.map(theme => {
			host.classList.remove(...themes);
			host.classList.add(theme);
			host.style.setProperty('--vscode-strokeThickness', '1px');
			menu.trigger(0);
			const swatch = swatches().map(element => paint(element));
			expand('color');
			const hex = paint(query('.appearance-hex-header')!);
			press(query('.appearance-hex-header')!, 'Enter', 13);
			const hexInput = paint(query('.appearance-hex-input')!);
			press(query('.appearance-hex-input')!, 'Escape', 27);
			expand('icon');
			const search = paint(query('.icon-select-input-container input')!);
			const grid = query('.icon-select-icons-container')!;
			const icon = paint(grid, query('.icon-container.focused')!);
			press(panel()!, 'Escape', 27);
			return { theme, swatch, hex, hexInput, search, icon };
		});
		const ring = [true, 'solid', '1px', 'rgb(0, 0, 255)', '-1px'];
		// Choices keep their focus ring just outside the target; the hex header has an extra offset.
		const outerRing = [true, 'solid', '1px', 'rgb(0, 0, 255)', '0px'];
		assert.deepStrictEqual(actual, themes.map(theme => ({
			theme, swatch: Array.from({ length: 8 }, () => outerRing), hex: [true, 'solid', '1px', 'rgb(0, 0, 255)', '1px'], hexInput: [true, 'solid', '1px', 'rgb(0, 0, 255)', '1px'], search: ring, icon: outerRing,
		})));
	});

	test('selection uses a marker flush with the bottom edge independently of the focused choice', () => {
		const { expand, host, openMenu, query, queryAll, swatches, panel } = setup({ appearance: { icon: 'rocket', color: 'terminal.ansiRed' } });
		host.classList.add('monaco-workbench');
		host.style.setProperty('--vscode-inputOption-activeBorder', 'rgb(0, 128, 0)');
		host.style.setProperty('--vscode-foreground', 'rgb(255, 255, 255)');
		const menu = openMenu();
		const marker = (element: HTMLElement) => {
			const style = dom.getWindow(element).getComputedStyle(element, '::after');
			return style.content === 'none' ? undefined : [style.width, style.height, style.bottom, style.backgroundColor, style.borderStyle];
		};
		const themes = ['vs-dark', 'vs', 'hc-black', 'hc-light'];
		const actual = themes.map(theme => {
			host.classList.remove(...themes);
			host.classList.add(theme);
			menu.trigger(0);
			press(swatches()[1], 'ArrowRight', 39);
			const color = { selected: marker(swatches()[1]), other: marker(swatches()[2]), checked: checked(swatches()) };
			expand('icon');
			const search = query<HTMLInputElement>('.icon-select-input-container input')!;
			type(search, 'arrow');
			const filtered = queryAll('.icon-container.current').length;
			type(search, '');
			const grid = query('.icon-select-icons-container')!;
			press(search, 'ArrowDown', 40);
			const icon = { selected: marker(query('.icon-container.current')!), other: marker(query('.icon-container:not(.current)')!), current: grid.querySelector('[aria-current="true"]')?.getAttribute('aria-label') };
			press(panel()!, 'Escape', 27);
			return { color, filtered, icon };
		});
		const selected = ['12px', '3px', '0px', 'rgb(255, 255, 255)', 'none'];
		assert.deepStrictEqual(actual, themes.map(() => ({
			color: { selected, other: undefined, checked: [1] },
			filtered: 0,
			icon: { selected, other: undefined, current: 'rocket' },
		})));
	});

	test('choice glyphs stay centered in their square targets with room for the selection marker', () => {
		const { openMenu, query, queryAll } = setup({ appearance: { icon: 'beaker', color: 'terminal.ansiRed' } });
		const geometry = (elements: HTMLElement[]) => ({
			centered: elements.every(element => {
				const target = element.getBoundingClientRect();
				const glyph = element.firstElementChild!.getBoundingClientRect();
				return glyph.left + glyph.right === target.left + target.right && glyph.top + glyph.bottom === target.top + target.bottom;
			}),
			markerClearance: elements.filter(element => element.matches('[aria-checked="true"], .current')).every(element => {
				const target = element.getBoundingClientRect();
				const glyph = element.firstElementChild!.getBoundingClientRect();
				const marker = dom.getWindow(element).getComputedStyle(element, '::after');
				return target.bottom - parseFloat(marker.bottom) - parseFloat(marker.height) - glyph.bottom >= 2;
			}),
		});
		const menu = openMenu();
		menu.trigger(0);
		const presets = geometry(queryAll('.appearance-choice'));
		click(query('.appearance-icon-presets .appearance-more')!);
		const icons = geometry(queryAll('.icon-container'));
		type(query<HTMLInputElement>('.icon-select-input-container input')!, '\u{1f680}');
		const emoji = geometry(queryAll('.icon-container'));
		menu.dispose();
		assert.deepStrictEqual({ presets, icons, emoji }, {
			presets: { centered: true, markerClearance: true },
			icons: { centered: true, markerClearance: true },
			emoji: { centered: true, markerClearance: true },
		});
	});

	test('the combined flyout keeps compact preset spacing and room for the icon grid focus outline', () => {
		const { host, openMenu, query, queryAll, panel } = setup({});
		host.style.cssText += '--vscode-strokeThickness: 1px; --vscode-menu-border: black; --vscode-spacing-size20: 2px; --vscode-spacing-size40: 4px;';
		const menu = openMenu();
		menu.trigger(0);
		const spacing = ['black', 'initial'].map(borderColor => {
			host.style.setProperty('--vscode-menu-border', borderColor);
			const surface = panel()!.getBoundingClientRect();
			const border = parseFloat(dom.getWindow(host).getComputedStyle(panel()!).borderWidth);
			const rows = ['.appearance-swatches', '.appearance-icon-presets'].map(selector => query(selector)!.getBoundingClientRect());
			const presets = queryAll('.appearance-icon-presets .appearance-choice').map(element => element.getBoundingClientRect());
			return {
				insets: [rows[0].top - surface.top - border, presets[0].left - surface.left - border, surface.right - presets.at(-1)!.right - border, surface.bottom - rows[1].bottom - border],
				rowGap: rows[1].top - rows[0].bottom,
				itemGaps: presets.slice(1).map((rect, index) => rect.left - presets[index].right),
				targets: presets.map(rect => [rect.width, rect.height]),
			};
		});
		click(query('.appearance-icon-presets .appearance-more')!);
		const grid = query('.icon-select-icons-container')!;
		const icons = queryAll('.icon-container').map(element => element.getBoundingClientRect());
		const firstRow = icons.filter(rect => rect.top === icons[0].top);
		const gridBox = grid.getBoundingClientRect();
		const gridSpacing = {
			rowGap: icons[firstRow.length].top - icons[0].bottom,
			edgeGutters: [icons[0].left - gridBox.left, icons[0].top - gridBox.top, gridBox.right - firstRow.at(-1)!.right].every(gap => gap >= 1),
		};
		menu.dispose();
		assert.deepStrictEqual({ spacing, gridSpacing }, {
			spacing: Array.from({ length: 2 }, () => ({ insets: [4, 4, 4, 4], rowGap: 2, itemGaps: Array(9).fill(2), targets: Array.from({ length: 10 }, () => [32, 32]) })),
			gridSpacing: { rowGap: 2, edgeGutters: true },
		});
	});

	test('panel focus rings use the standard stroke when the host has no size tokens', function () {
		// Hidden Electron windows do not match focus pseudo-classes; run these tests in a browser.
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}

		const { expand, host, openMenu, query } = setup();
		host.classList.add('context-view', 'monaco-menu-container');
		host.style.setProperty('--vscode-strokeThickness', 'var(--vscode-strokeThickness)');
		host.style.setProperty('--vscode-focusBorder', 'rgb(0, 0, 255)');
		const menu = openMenu();
		const paint = (element: HTMLElement) => {
			element.focus();
			const style = dom.getWindow(element).getComputedStyle(element);
			return [element.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
		};
		menu.trigger(0);
		expand('color');
		const hex = paint(query('.appearance-hex-header')!);
		expand('icon');
		const search = paint(query('.icon-select-input-container input')!);
		const ring = [true, 'solid', '1px', 'rgb(0, 0, 255)', '-1px'];
		menu.dispose();
		assert.deepStrictEqual({ hex, search }, { hex: [true, 'solid', '1px', 'rgb(0, 0, 255)', '1px'], search: ring });
	});

	test('the hex color and its icon are black or white, whichever contrasts more with the color, not the workbench icon color', () => {
		const { expand, host, openMenu, query } = setup({ appearance: { icon: 'rocket', color: '#1e1e1e' } });
		host.classList.add('monaco-workbench');
		host.style.setProperty('--vscode-icon-foreground', 'rgb(1, 2, 3)');
		// As the workbench colors every codicon
		dom.append(host, dom.$('style')).textContent = '.monaco-workbench .codicon { color: var(--vscode-icon-foreground); }';
		const menu = openMenu();
		menu.trigger(0);
		expand('color');
		const header = query('.appearance-hex-header')!;
		const paint = () => [header, header.querySelector<HTMLElement>('.codicon')!].map(element => dom.getWindow(element).getComputedStyle(element).color);
		// Dark gray, then a blue that is dark by brightness but contrasts more with black, then yellow
		const actual = ['#1e1e1e', '#3b8eea', '#e5e510'].map(color => {
			press(header, 'Enter', 13);
			const hex = query<HTMLInputElement>('.appearance-hex-input')!;
			type(hex, color);
			press(hex, 'Enter', 13);
			return paint();
		});
		menu.dispose();
		const white = 'rgb(255, 255, 255)', black = 'rgb(0, 0, 0)';
		assert.deepStrictEqual(actual, [[white, white], [black, black], [black, black]]);
	});

	test('a stored bright color stays current and keeps its name without being offered or rewritten', () => {
		const open = (overrides: Partial<IAppearanceMenuOptions>) => {
			const { theme, expand, openMenu, query, panel, swatches, patches, providers } = setup({ appearance: { icon: undefined, color: 'terminal.ansiBrightBlue' }, ...overrides });
			theme.setTheme(new TestColorTheme({ 'terminal.ansiBrightBlue': '#3b8eea' }));
			const menu = openMenu();
			menu.trigger(0);
			const focus = dom.getActiveElement() === swatches()[0];
			if (query('.appearance-swatches .appearance-more')) {
				expand('color');
			}
			const result = {
				checked: checked(swatches()), swatches: swatches().length,
				hex: query('.appearance-hex-value')?.textContent,
				reset: query('.appearance-swatches .appearance-reset')!.getAttribute('aria-checked'), focus,
			};
			press(panel()!, 'F2', 113, { altKey: true });
			const content = providers[0].provideContent();
			menu.dispose();
			providers[0].dispose();
			return { ...result, content, patches };
		};
		assert.deepStrictEqual({ session: open({}), terminal: open({ name: undefined, capabilities: { name: false, customColor: false, emoji: false } }) }, {
			session: { checked: [], swatches: 8, hex: '#3b8eea', reset: 'false', focus: true, content: 'Color: Bright Blue\nIcon: Default', patches: [] },
			terminal: { checked: [], swatches: 8, hex: undefined, reset: 'false', focus: true, content: 'Color: Bright Blue\nIcon: Default', patches: [] },
		});
	});

	test('only the icon grid scrolls vertically while the presets and search stay in place', () => {
		const { expand, openMenu, query, panel } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const element = panel()!;
		const grid = query('.icon-select-icons-container')!;
		const fixed = () => ['.appearance-icon-presets', '.icon-select-input-container'].map(selector => Math.round(query(selector)!.getBoundingClientRect().top));
		const before = fixed();
		grid.scrollTop = 200;
		grid.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true }));
		const options = Array.from(grid.querySelectorAll<HTMLElement>('[role="option"]'));
		const result = {
			panelScrollTop: element.scrollTop,
			panelScrolls: element.scrollHeight > element.clientHeight + 1,
			gridScrolls: grid.scrollHeight > grid.clientHeight,
			gridBounded: grid.clientHeight > 0 && grid.clientHeight <= 204,
			cell: [options[0].offsetWidth, options[0].offsetHeight],
			fixedUnchanged: fixed().every((top, index) => top === before[index]),
		};
		menu.dispose();
		assert.deepStrictEqual(result, { panelScrollTop: 0, panelScrolls: false, gridScrolls: true, gridBounded: true, cell: [32, 32], fixedUnchanged: true });
	});

	test('the icon flyout keeps its layout while the search changes and after an emoji is applied', () => {
		const { expand, openMenu, query, panel } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const element = panel()!;
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const layout = () => ({ height: element.offsetHeight, search: Math.round(query('.icon-select-input-container')!.getBoundingClientRect().top - element.getBoundingClientRect().top) });
		const opened = layout();
		input.focus();
		type(input, 'a');
		const searched = layout();
		type(input, '');
		const cleared = layout();
		type(input, '🚀');
		const applied = layout();
		menu.dispose();
		assert.deepStrictEqual({ searched, cleared, applied }, { searched: { ...opened }, cleared: { ...opened }, applied: { ...opened } });
	});

	test('one emoji entered in the search applies at once without rewriting its text or selection', () => {
		const { expand, openMenu, query, queryAll, panel, patches } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const first = () => queryAll('.icon-select-icons-container [role="option"]')[0];
		input.focus();
		// Searches, including bare digits, which are emoji characters too, are not applied
		type(input, 'rock');
		type(input, '1');
		const searched = { patches: patches.length, value: input.value };
		type(input, ' 🚀 ');
		const applied = { open: panel()?.dataset.appearanceProperty, value: input.value, selection: [input.selectionStart, input.selectionEnd], searchFocused: dom.getActiveElement() === input, first: first().ariaLabel, current: first().getAttribute('aria-current'), active: input.getAttribute('aria-activedescendant') === first().id };
		// Without its presentation selector, an emoji is still recognized and applied fully qualified
		type(input, '❤');
		const unqualified = { value: input.value, searchFocused: dom.getActiveElement() === input };
		menu.dispose();
		assert.deepStrictEqual({ searched, applied, unqualified, patches }, {
			searched: { patches: 0, value: '1' },
			applied: { open: 'combined', value: ' 🚀 ', selection: [4, 4], searchFocused: true, first: 'Emoji: 🚀', current: 'true', active: true },
			unqualified: { value: '❤', searchFocused: true },
			patches: [{ icon: '🚀' }, { icon: '❤\uFE0F' }],
		});
	});

	test('repeated emoji commits preserve native text and selection, while a paste replaces previous commits', () => {
		const { expand, openMenu, query, panel, patches } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.focus();
		const searchState = () => ({ value: input.value, selection: [input.selectionStart, input.selectionEnd], searchFocused: dom.getActiveElement() === input });
		const replaceSelection = (text: string) => input.setRangeText(text, input.selectionStart!, input.selectionEnd!, 'end');
		const compose = (emoji: string) => {
			input.dispatchEvent(new CompositionEvent('compositionstart'));
			input.dispatchEvent(new CompositionEvent('compositionupdate', { data: emoji }));
			replaceSelection(emoji);
			input.dispatchEvent(new InputEvent('input', { data: emoji, inputType: 'insertCompositionText', isComposing: true, bubbles: true }));
			input.dispatchEvent(new CompositionEvent('compositionend', { data: emoji }));
			input.dispatchEvent(new InputEvent('input', { data: emoji, inputType: 'insertText', bubbles: true }));
			return searchState();
		};
		const insert = (emoji: string) => {
			input.dispatchEvent(new Event('paste', { bubbles: true }));
			replaceSelection(emoji);
			input.dispatchEvent(new InputEvent('input', { data: emoji, inputType: 'insertText', bubbles: true }));
			return searchState();
		};
		// Picking the current emoji again changes nothing
		const picks = [compose('🚀'), compose('🎉'), insert('🍕'), compose('🍕')];
		const open = !!panel();
		menu.dispose();
		assert.deepStrictEqual({ picks, open, patches }, {
			picks: ['🚀', '🚀🎉', '🍕', '🍕🍕'].map(value => ({ value, selection: [value.length, value.length], searchFocused: true })),
			open: true,
			patches: [{ icon: '🚀' }, { icon: '🎉' }, { icon: '🍕' }],
		});
	});

	test('an input method converting its own script, perhaps to an emoji, is applied only when the composition ends, and Escape belongs to it', () => {
		const { expand, openMenu, query, panel, patches } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.focus();
		input.dispatchEvent(new CompositionEvent('compositionstart'));
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'すし' }));
		type(input, 'すし');
		// One of the conversion candidates is an emoji
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '🍣' }));
		type(input, '🍣');
		press(input, 'Escape', 27, { isComposing: true });
		const composing = { open: !!panel(), patches: patches.length, value: input.value };
		input.dispatchEvent(new CompositionEvent('compositionend', { data: '🍣' }));
		const ended = { open: !!panel(), value: input.value };
		menu.dispose();
		assert.deepStrictEqual({ composing, ended, patches }, {
			composing: { open: true, patches: 0, value: '🍣' },
			ended: { open: true, value: '🍣' },
			patches: [{ icon: '🍣' }],
		});
	});

	test('an emoji picker composing its emoji, after any keyword it searched for, applies it without rewriting the composition text', () => {
		const { expand, openMenu, query, panel, patches } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.focus();
		input.dispatchEvent(new CompositionEvent('compositionstart'));
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'rock' }));
		type(input, 'rock');
		const searching = { patches: patches.length, value: input.value };
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '🚀' }));
		type(input, '🚀');
		// The composition's text is left alone, including after it ends
		const picked = { open: !!panel(), value: input.value, searchFocused: dom.getActiveElement() === input };
		input.dispatchEvent(new CompositionEvent('compositionend', { data: '🚀' }));
		const ended = { open: !!panel(), value: input.value, searchFocused: dom.getActiveElement() === input };
		menu.dispose();
		assert.deepStrictEqual({ searching, picked, ended, patches }, {
			searching: { patches: 0, value: 'rock' },
			picked: { open: true, value: '🚀', searchFocused: true },
			ended: { open: true, value: '🚀', searchFocused: true },
			patches: [{ icon: '🚀' }],
		});
	});

	test('an emoji inserted after typed search text applies and subsequent typing replaces the committed text', () => {
		const { expand, openMenu, query, patches } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.focus();
		type(input, 'roc');
		input.value = 'roc🚀';
		input.dispatchEvent(new InputEvent('input', { data: '🚀', inputType: 'insertText', bubbles: true }));
		const inserted = { value: input.value, selection: [input.selectionStart, input.selectionEnd] };
		type(input, 'par');
		input.dispatchEvent(new CompositionEvent('compositionstart'));
		input.value = 'par🎉';
		input.dispatchEvent(new CompositionEvent('compositionend', { data: '🎉' }));
		const composed = { value: input.value, selection: [input.selectionStart, input.selectionEnd] };
		press(input, 'r', 82);
		input.setRangeText('rocket', input.selectionStart!, input.selectionEnd!, 'end');
		input.dispatchEvent(new InputEvent('input', { data: 'rocket', inputType: 'insertText', bubbles: true }));
		const searched = { value: input.value, result: query('.icon-select-icons-container [role="option"]')?.ariaLabel };
		menu.dispose();
		assert.deepStrictEqual({ inserted, composed, searched, patches }, {
			inserted: { value: 'roc🚀', selection: [5, 5] },
			composed: { value: 'par🎉', selection: [5, 5] },
			searched: { value: 'rocket', result: 'rocket' },
			patches: [{ icon: '🚀' }, { icon: '🎉' }],
		});
	});

	test('a standalone icon panel stays open while an emoji picker takes window focus from the search, and applies the emoji it inserts', () => {
		const { expand, controller, options, query, panel, patches, summaries } = setup();
		const opened = store.add(controller.show({ ...options, initialControl: 'icon' }));
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const searchFocused = dom.getActiveElement() === input;
		// An operating system emoji picker takes window focus
		const targetWindow = dom.getWindow(input);
		targetWindow.dispatchEvent(new FocusEvent('blur'));
		const afterBlur = !!panel();
		type(input, '🎉');
		const afterEmoji = { open: !!panel(), value: input.value, searchFocused: dom.getActiveElement() === input };
		// The picker can still insert into the search after taking window focus again
		targetWindow.dispatchEvent(new FocusEvent('blur'));
		const afterSecondBlur = !!panel();
		// Outside the search, losing window focus closes the panel as it closes a menu
		query('.icon-select-icons-container')!.focus();
		targetWindow.dispatchEvent(new FocusEvent('blur'));
		const closed = { open: !!panel(), summaries: summaries.length };
		opened.dispose();
		assert.deepStrictEqual({ searchFocused, afterBlur, afterEmoji, afterSecondBlur, closed, patches }, {
			searchFocused: true, afterBlur: true,
			afterEmoji: { open: true, value: '🎉', searchFocused: true },
			afterSecondBlur: true,
			closed: { open: false, summaries: 1 }, patches: [{ icon: '🎉' }],
		});
	});

	test('a standalone icon panel retains emoji insertion in its own document when the main document is active', async () => {
		const iframe = dom.append(document.body, dom.$<HTMLIFrameElement>('iframe'));
		store.add(toDisposable(() => iframe.remove()));
		const targetWindow = iframe.contentWindow!;
		ensureCodeWindow(targetWindow, 999);
		const { expand, controller, options, query, panel, patches } = setup({}, targetWindow.document.body);
		const opened = store.add(controller.show({ ...options, initialControl: 'icon' }));
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const states: { open: boolean; searchFocused: boolean }[] = [];
		for (const target of [targetWindow, input]) {
			target.dispatchEvent(new FocusEvent('blur'));
			await new Promise<void>(resolve => targetWindow.setTimeout(resolve, 0));
			states.push({ open: !!panel(), searchFocused: targetWindow.document.activeElement === input });
		}
		input.dispatchEvent(new FocusEvent('focus'));
		type(input, '🎉');
		const inserted = { open: !!panel(), value: input.value };
		const outside = dom.append(targetWindow.document.body, dom.$('button'));
		outside.focus();
		input.dispatchEvent(new FocusEvent('blur'));
		await new Promise<void>(resolve => targetWindow.setTimeout(resolve, 0));
		const dismissed = { open: !!panel(), externalFocused: targetWindow.document.activeElement === outside };
		opened.dispose();
		assert.deepStrictEqual({ states, inserted, dismissed, patches }, {
			states: [{ open: true, searchFocused: true }, { open: true, searchFocused: true }],
			inserted: { open: true, value: '🎉' },
			dismissed: { open: false, externalFocused: true },
			patches: [{ icon: '🎉' }],
		});
	});

	test('an icon flyout retains emoji insertion in its own document when the main document is active', async () => {
		const iframe = dom.append(document.body, dom.$<HTMLIFrameElement>('iframe'));
		store.add(toDisposable(() => iframe.remove()));
		const targetWindow = iframe.contentWindow!;
		ensureCodeWindow(targetWindow, 999);
		const { expand, openMenu, query, item, panel, patches } = setup({}, targetWindow.document.body);
		const menu = openMenu();
		store.add(menu.onDidBlur(() => menu.dispose()));
		store.add(dom.addDisposableListener(targetWindow, dom.EventType.BLUR, () => {
			if (!menu.retainOnWindowBlur()) {
				menu.dispose();
			}
		}));
		menu.trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		targetWindow.dispatchEvent(new FocusEvent('blur'));
		input.dispatchEvent(new FocusEvent('blur'));
		input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		item('Rename...').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
		await new Promise<void>(resolve => targetWindow.setTimeout(resolve, 800));
		const afterBlur = { open: !!panel(), searchFocused: targetWindow.document.activeElement === input };
		input.dispatchEvent(new FocusEvent('focus'));
		type(input, '🎉');
		const inserted = { open: !!panel(), value: input.value };
		const outside = dom.append(targetWindow.document.body, dom.$('button'));
		outside.focus();
		input.dispatchEvent(new FocusEvent('blur'));
		await new Promise<void>(resolve => targetWindow.setTimeout(resolve, 0));
		const dismissed = { open: !!panel(), externalFocused: targetWindow.document.activeElement === outside };
		menu.dispose();
		assert.deepStrictEqual({ afterBlur, inserted, dismissed, patches }, {
			afterBlur: { open: true, searchFocused: true },
			inserted: { open: true, value: '🎉' },
			dismissed: { open: false, externalFocused: true },
			patches: [{ icon: '🎉' }],
		});
	});

	function renderIconPanel(services: InstantiationService, host: HTMLElement, options: IAppearanceMenuOptions, emojiPicker: IAppearanceEmojiPicker | undefined) {
		const model = new AppearanceCustomizationModel(options);
		const panel = store.add(services.invokeFunction(accessor => new AppearanceCombinedPanel(dom.append(host, dom.$('div')), model, { showAccessibleView: () => { }, getAccessibleViewType: () => undefined, emojiPicker }, { close: () => { }, closeAll: () => { } }, { hoverService: accessor.get(IHoverService), themeService: accessor.get(IThemeService), contextKeyService: accessor.get(IContextKeyService) })));
		click(panel.domNode.querySelector<HTMLElement>('.appearance-icon-presets .appearance-more')!, true);
		const input = panel.domNode.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		const hint = panel.domNode.querySelector<HTMLElement>('.appearance-emoji-hint');
		const describedBy = input.getAttribute('aria-describedby');
		return {
			input,
			search: { placeholder: input.placeholder, ariaLabel: input.ariaLabel, hint: hint?.textContent, describedByHint: !!hint && describedBy === hint.id, hintFocusable: !!hint && hint.tabIndex >= 0 },
		};
	}

	test('the icon search says how to enter an emoji where supported, and terminals search Codicons only', () => {
		const { services, host, options } = setup();
		const picker = { shortcut: 'Shortcut' };
		const terminal = { ...options, capabilities: { name: false, customColor: false, emoji: false } };
		assert.deepStrictEqual({
			emojiPicker: renderIconPanel(services, host, options, picker).search,
			noEmojiPicker: renderIconPanel(services, host, options, undefined).search,
			terminal: renderIconPanel(services, host, terminal, picker).search,
		}, {
			emojiPicker: { placeholder: 'Search icons or enter an emoji', ariaLabel: 'Search icons', hint: 'Emoji picker: Shortcut', describedByHint: true, hintFocusable: false },
			noEmojiPicker: { placeholder: 'Search icons or enter an emoji', ariaLabel: 'Search icons', hint: undefined, describedByHint: false, hintFocusable: false },
			terminal: { placeholder: 'Search icons', ariaLabel: 'Search icons', hint: undefined, describedByHint: false, hintFocusable: false },
		});
	});

	test('a : in the icon search is ordinary search text', () => {
		const { services, host, options, patches } = setup();
		const session = renderIconPanel(services, host, options, { shortcut: 'Shortcut' });
		session.input.focus();
		type(session.input, ':');
		const typed = { value: session.input.value, focused: dom.getActiveElement() === session.input };
		type(session.input, ':rocket');
		assert.deepStrictEqual({ typed, value: session.input.value, patches }, { typed: { value: ':', focused: true }, value: ':rocket', patches: [] });
	});

	test('the session icon search names the operating system emoji picker shortcut where the desktop app has one', () => {
		const { expand, openMenu, query } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const hint = query('.appearance-emoji-hint')?.textContent;
		menu.dispose();
		const desktop = !isWeb && (isWindows || isMacintosh);
		assert.strictEqual(hint, !desktop ? undefined : isMacintosh ? 'Emoji picker: \u2303\u2318Space' : 'Emoji picker: Windows+.');
	});

	test('standalone panels restore focus in their own document on Escape and disposal, without stealing external focus', () => {
		const iframe = dom.append(document.body, dom.$<HTMLIFrameElement>('iframe'));
		store.add(toDisposable(() => iframe.remove()));
		const targetWindow = iframe.contentWindow!;
		ensureCodeWindow(targetWindow, 999);
		const targetDocument = targetWindow.document;
		const { expand, controller, options, target, query, panel, view } = setup({}, targetDocument.body);
		const closed = ['escape', 'dispose'].map(reason => {
			target.focus();
			const opened = store.add(controller.show({ ...options, initialControl: 'icon' }));
			expand('icon');
			const input = query<HTMLInputElement>('.icon-select-input-container input')!;
			const searchFocused = targetDocument.activeElement === input;
			if (reason === 'escape') {
				press(input, 'Escape', 27);
			} else {
				opened.dispose();
			}
			return { reason, searchFocused, open: !!panel(), targetFocused: targetDocument.activeElement === target };
		});
		store.add(controller.show(options));
		const outside = dom.append(targetDocument.body, dom.$('button'));
		outside.focus();
		view.hide();
		assert.deepStrictEqual({ closed, external: { open: !!panel(), focused: targetDocument.activeElement === outside } }, {
			closed: [
				{ reason: 'escape', searchFocused: true, open: false, targetFocused: true },
				{ reason: 'dispose', searchFocused: true, open: false, targetFocused: true },
			],
			external: { open: false, focused: true },
		});
	});

	test('a panel shown on its own applies choices live; Enter in the hex color applies it with the panel open, and Escape then closes it', () => {
		const { expand, controller, options, target, query, panel, swatches, patches } = setup();
		const icon = store.add(controller.show({ ...options, initialControl: 'icon' }));
		expand('icon');
		type(query<HTMLInputElement>('.icon-select-input-container input')!, 'rocket');
		click(query('[role="option"][aria-label="rocket"]')!, true);
		const afterIcon = { property: panel()?.dataset.appearanceProperty, patches: [...patches] };
		icon.dispose();
		store.add(controller.show({ ...options, initialControl: 'color' }));
		click(swatches()[2], true);
		expand('color');
		const afterSwatch = !!panel();
		const header = query('.appearance-hex-header')!;
		press(header, 'Enter', 13);
		const hex = query<HTMLInputElement>('.appearance-hex-input')!;
		type(hex, '#12AB34');
		press(hex, 'Enter', 13);
		const afterHex = { open: !!panel(), headerFocused: dom.getActiveElement() === header };
		press(header, 'Escape', 27);
		assert.deepStrictEqual({ afterIcon, afterSwatch, afterHex, patches, open: !!panel(), focus: dom.getActiveElement() === target }, {
			afterIcon: { property: 'combined', patches: [{ icon: 'rocket' }] }, afterSwatch: true, afterHex: { open: true, headerFocused: true },
			patches: [{ icon: 'rocket' }, { color: 'terminal.ansiGreen' }, { color: '#12ab34' }], open: false, focus: true,
		});
	});

	test('a closed standalone panel releases its controller reference without clearing a replacement', () => {
		const { controller, options, view, summaries } = setup();
		const first = store.add(controller.show(options));
		const opened = controller.activeSession === first;
		view.hide();
		const released = !controller.activeSession;
		const second = store.add(controller.show(options));
		first.dispose();
		const replacement = controller.activeSession === second;
		view.hide();
		assert.deepStrictEqual({ opened, released, replacement, finalReleased: !controller.activeSession, closes: summaries.length }, {
			opened: true, released: true, replacement: true, finalReleased: true, closes: 2,
		});
	});

	test('a menu session keeps its controller reference after Escape returns to the menu and releases it on final close', () => {
		const { controller, openMenu, panel, summaries } = setup();
		const menu = openMenu();
		menu.trigger(0);
		const session = controller.activeSession;
		assert.ok(session);
		press(panel()!, 'Escape', 27);
		const held = controller.activeSession === session && !session.isClosed;
		menu.trigger(0);
		const reused = controller.activeSession === session;
		menu.dispose();
		assert.deepStrictEqual({ held, reused, released: !controller.activeSession, closes: summaries.length }, {
			held: true, reused: true, released: true, closes: 1,
		});
	});

	test('with an emoji icon, color choices stay enabled and apply, and the emoji leads the icon grid', () => {
		const { expand, openMenu, query, queryAll, panel, swatches, item, patches, resets } = setup({ appearance: { icon: '🎉', color: 'terminal.ansiBlue' } });
		const menu = openMenu();
		const colorItem = { disabled: item('Appearance').getAttribute('aria-disabled'), parentDisabled: item('Appearance').parentElement!.classList.contains('disabled') };
		menu.trigger(0);
		const focused = dom.getActiveElement() === swatches()[4];
		expand('color');
		const colorPanel = {
			checked: checked(swatches()), disabled: swatches().filter(swatch => swatch.getAttribute('aria-disabled') === 'true').length,
			hex: query('.appearance-hex-header')!.tabIndex, description: !!query('.appearance-color-section .appearance-description'),
			reset: query('.appearance-swatches .appearance-reset')!.getAttribute('aria-checked'), focused,
		};
		click(swatches()[1], true);
		const afterSwatch = { checked: checked(swatches()), open: !!panel() };
		expand('icon');
		// The empty search leads with the current emoji, marked current
		const firstOption = () => queryAll('.icon-select-icons-container [role="option"]')[0];
		const current = { label: firstOption().ariaLabel, current: firstOption().getAttribute('aria-current'), active: query('.icon-select-icons-container')!.getAttribute('aria-activedescendant') === firstOption().id };
		click(query('.appearance-icon-presets .appearance-reset')!);
		menu.dispose();
		assert.deepStrictEqual({ colorItem, colorPanel, afterSwatch, current, resets, patches }, {
			colorItem: { disabled: null, parentDisabled: false },
			colorPanel: { checked: [4], disabled: 0, hex: 0, description: false, reset: 'false', focused: true },
			afterSwatch: { checked: [1], open: true },
			current: { label: 'Emoji: 🎉', current: 'true', active: true }, resets: ['icon'], patches: [{ color: 'terminal.ansiRed' }],
		});
	});

	test('browses the workbench catalog while retaining and searching exact alias IDs, which also match the codicon they alias, without a write on open', () => {
		const { expand, openMenu, query, queryAll, patches } = setup({ appearance: { icon: 'plus', color: undefined } });
		openMenu().trigger(0);
		expand('icon');
		const ids = () => queryAll('[role="option"]').map(option => option.ariaLabel);
		const original = ids();
		const current = query('[aria-current="true"]')?.ariaLabel;
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const before = [...patches];
		type(input, 'repo-create');
		const searched = ids();
		click(query('[role="option"][aria-label="repo-create"]')!);
		type(input, '');
		assert.deepStrictEqual({ catalog: original, current, searched, before, patches, changed: query('[aria-current="true"]')?.ariaLabel }, {
			catalog: [...getPickableIcons().map(icon => icon.id), 'plus'], current: 'plus', searched: ['add', 'repo-create'], before: [], patches: [{ icon: 'repo-create' }], changed: 'repo-create',
		});
	});

	test('refreshes exact search and the current alias when the product icon theme changes', () => {
		const current = 'terminal-decoration-mark';
		const searched = 'debug-stackframe-dot';
		const { expand, openMenu, query, theme, patches } = setup({ appearance: { icon: current, color: undefined } });
		const switchTheme = (productIconTheme: ReturnType<IThemeService['getProductIconTheme']>) => {
			theme._productIconTheme = productIconTheme;
			theme._onProductIconThemeChange.fire(productIconTheme);
		};
		const defaultTheme = theme.getProductIconTheme();
		const customTheme = {
			getIcon: (icon: { id: string }) => [current, searched].includes(icon.id) ? { fontCharacter: '\\ea60' } : undefined,
		};
		switchTheme(customTheme);
		openMenu().trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const currentId = () => query('[role="option"][aria-current="true"]')?.ariaLabel;
		const hasSearched = () => !!query(`[role="option"][aria-label="${searched}"]`);
		const initialCurrent = currentId();
		type(input, searched);
		const initialMatch = hasSearched();
		switchTheme(defaultTheme);
		const afterSwitch = { match: hasSearched(), value: input.value };
		type(input, '');
		const afterClear = currentId();
		switchTheme(customTheme);
		assert.deepStrictEqual({ initialCurrent, initialMatch, afterSwitch, afterClear, restoredCurrent: currentId(), patches }, {
			initialCurrent: current, initialMatch: true, afterSwitch: { match: false, value: searched }, afterClear: undefined, restoredCurrent: current, patches: [],
		});
	});

	test('does not offer excluded codicon glyphs through exact icon search', () => {
		const { expand, openMenu, query, queryAll } = setup({ appearance: { icon: 'add-compact', color: undefined } });
		openMenu().trigger(0);
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const excluded = ['add-compact', 'add-small', 'terminal-decoration-mark'];
		const results = ['', ...excluded].map(value => {
			type(input, value);
			return queryAll('[role="option"]').map(option => option.ariaLabel).filter(id => id !== null && excluded.includes(id));
		});
		assert.deepStrictEqual(results, [[], [], [], []]);
	});

	test('the accessible view keeps the session open and returns to the same swatch with a single close', async () => {
		const { controller, openMenu, panel, swatches, providers, summaries, view } = setup({ appearance: { icon: 'rocket', color: 'terminal.ansiRed' } });
		const menu = openMenu();
		menu.trigger(0);
		const session = controller.activeSession;
		assert.ok(session);
		swatches()[3].focus();
		press(swatches()[3], 'F2', 113, { altKey: true });
		const content = providers[0].provideContent();
		// Showing the accessible view closes the menu
		menu.dispose();
		const whileShown = { closes: summaries.length, retained: controller.activeSession === session && !session.isClosed };
		providers[0].onClose();
		await Promise.resolve();
		const returned = { property: panel()?.dataset.appearanceProperty, focused: dom.getActiveElement() === swatches()[3], retained: controller.activeSession === session };
		view.hide();
		providers[0].dispose();
		assert.deepStrictEqual({ types: providers.map(provider => provider.options.type), content, whileShown, returned, summaries: summaries.length, released: !controller.activeSession }, {
			types: [AccessibleViewType.View], content: 'Color: Red\nIcon: rocket', whileShown: { closes: 0, retained: true },
			returned: { property: 'combined', focused: true, retained: true }, summaries: 1, released: true,
		});
	});

	test('the help and the accessible view follow the user\'s keybindings, such as Shift+Alt+F1 on Linux', () => {
		const { openMenu, panel, providers, keybindings } = setup();
		keybindings.delete('alt+F1');
		keybindings.set('shift+alt+F1', 'editor.action.accessibilityHelp');
		const menu = openMenu();
		menu.trigger(0);
		const unbound = press(panel()!, 'F1', 112, { altKey: true });
		const help = press(panel()!, 'F1', 112, { altKey: true, shiftKey: true });
		press(panel()!, 'F2', 113, { altKey: true });
		menu.dispose();
		providers.forEach(provider => provider.dispose());
		assert.deepStrictEqual({ unboundPrevented: unbound.defaultPrevented, helpPrevented: help.defaultPrevented, types: providers.map(provider => provider.options.type) }, {
			unboundPrevented: false, helpPrevented: true, types: [AccessibleViewType.Help, AccessibleViewType.View],
		});
	});

	test('the icon grid marks the current icon apart from the active option, through search and reopening', () => {
		const { expand, openMenu, query, queryAll, panel } = setup({ appearance: { icon: 'rocket', color: undefined } });
		const grid = () => query('.icon-select-icons-container')!;
		const current = () => queryAll('.icon-select-icons-container .current').map(option => option.getAttribute('aria-label'));
		const active = () => grid().querySelector(`#${grid().getAttribute('aria-activedescendant')}`)?.getAttribute('aria-label');
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		const opened = { current: current(), active: active(), ariaCurrent: query('[aria-current="true"]')?.getAttribute('aria-label') };
		grid().focus();
		press(grid(), 'ArrowRight', 39);
		const moved = { current: current(), activeIsCurrent: active() === 'rocket' };
		type(query<HTMLInputElement>('.icon-select-input-container input')!, 'rock');
		const searched = current();
		press(panel()!, 'Escape', 27);
		menu.dispose();
		const mixed = setup({ appearance: { icon: mixedAppearanceValue, color: undefined } });
		const mixedMenu = mixed.openMenu();
		mixedMenu.trigger(0);
		mixed.expand('icon');
		const none = mixed.queryAll('.icon-select-icons-container .current').length;
		mixedMenu.dispose();
		assert.deepStrictEqual({ opened, moved, searched, none }, {
			opened: { current: ['rocket'], active: 'rocket', ariaCurrent: 'rocket' },
			moved: { current: ['rocket'], activeIsCurrent: false },
			searched: ['rocket'],
			none: 0,
		});
	});

	test('returning from the accessible view reopens the panel with its control and search', async () => {
		const { expand, openMenu, query, providers, patches, summaries, view } = setup();
		const menu = openMenu();
		menu.trigger(0);
		expand('icon');
		type(query<HTMLInputElement>('.icon-select-input-container input')!, 'rock');
		const grid = query('.icon-select-icons-container')!;
		grid.focus();
		press(grid, 'F2', 113, { altKey: true });
		// Showing the accessible view closes the menu
		menu.dispose();
		providers[0].onClose();
		await Promise.resolve();
		const activeLabel = () => {
			const element = query('.icon-select-icons-container')!;
			return element.querySelector(`#${element.getAttribute('aria-activedescendant')}`)?.getAttribute('aria-label');
		};
		const afterGrid = {
			search: query<HTMLInputElement>('.icon-select-input-container input')?.value,
			gridFocused: dom.getActiveElement() === query('.icon-select-icons-container'),
			active: activeLabel(),
		};
		providers[0].dispose();

		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.focus();
		type(input, 'tools');
		press(input, 'F1', 112, { altKey: true });
		view.hide();
		providers[1].onClose();
		await Promise.resolve();
		const restoredInput = query<HTMLInputElement>('.icon-select-input-container input');
		const afterSearch = { search: restoredInput?.value, inputFocused: !!restoredInput && dom.getActiveElement() === restoredInput };
		view.hide();
		providers[1].dispose();
		assert.deepStrictEqual({ afterGrid, afterSearch, patches, summaries: summaries.length }, {
			afterGrid: { search: 'rock', gridFocused: true, active: 'rocket' },
			afterSearch: { search: 'tools', inputFocused: true },
			patches: [], summaries: 1,
		});
	});

	test('returning from help after Reset to Default never applies a stale or unapplied hex color', async () => {
		const { expand, openMenu, query, providers, patches, resets, summaries, view } = setup({ appearance: { icon: undefined, color: '#123456' } });
		const menu = openMenu();
		menu.trigger(0);
		expand('color');
		const header = () => query('.appearance-hex-header')!;
		const input = () => query<HTMLInputElement>('.appearance-hex-input')!;
		const value = () => query('.appearance-hex-value')!.textContent;
		click(query('.appearance-swatches .appearance-reset')!);
		header().focus();
		const cleared = value();
		press(header(), 'F1', 112, { altKey: true });
		// Showing the help closes the menu
		menu.dispose();
		providers[0].onClose();
		await Promise.resolve();
		const afterReset = { value: value(), focused: dom.getActiveElement() === header() };
		providers[0].dispose();

		press(header(), 'Enter', 13);
		type(input(), '#12');
		press(input(), 'F1', 112, { altKey: true });
		view.hide();
		providers[1].onClose();
		await Promise.resolve();
		const afterDraft = { value: input().value, editing: query('.appearance-color-editor')!.classList.contains('editing'), focused: dom.getActiveElement() === input() };
		view.hide();
		providers[1].dispose();
		assert.deepStrictEqual({ cleared, afterReset, afterDraft, patches, resets, summaries: summaries.length }, {
			cleared: 'Hex Color',
			afterReset: { value: 'Hex Color', focused: true },
			afterDraft: { value: '#12', editing: true, focused: true },
			patches: [], resets: ['color'], summaries: 1,
		});
	});
	suite('combined layout', () => {
		const presetIcons = ['github-alt', 'lightbulb', 'bell', 'beaker', 'book', 'symbol-method', 'heart', 'globe'];
		const shown = (element: HTMLElement | null | undefined) => !!element && element.style.display !== 'none';

		function combined(overrides: Partial<IAppearanceMenuOptions> = {}) {
			const env = setup(overrides);
			const colorRow = () => env.queryAll<HTMLButtonElement>('.appearance-swatches .appearance-choice');
			const iconRow = () => env.queryAll<HTMLButtonElement>('.appearance-icon-presets .appearance-choice');
			const more = (property: 'color' | 'icon') => (property === 'color' ? colorRow() : iconRow()).find(cell => cell.classList.contains('appearance-more'));
			const sections = () => ({
				divider: shown(env.query('.appearance-divider')),
				color: shown(env.query('.appearance-color-section')),
				icon: shown(env.query('.appearance-icon-section')),
				colorExpanded: more('color')?.getAttribute('aria-expanded') ?? null,
				iconExpanded: more('icon')?.getAttribute('aria-expanded') ?? null,
			});
			const focused = () => {
				const active = dom.getActiveElement() as HTMLButtonElement;
				const color = colorRow().indexOf(active);
				const icon = iconRow().indexOf(active);
				return color >= 0 ? `color ${color}` : icon >= 0 ? `icon ${icon}` : active === env.query('.appearance-hex-header') ? 'hex' : active === env.query('.icon-select-input-container input') ? 'search' : active?.className;
			};
			return { ...env, colorRow, iconRow, more, sections, focused };
		}

		for (const entry of ['flyout', 'standalone'] as const) {
			test(`a short ${entry} can scroll to the color picker and return to the presets`, () => {
				const { controller, options, openMenu, panel, query, colorRow, more } = combined();
				const menu = entry === 'flyout' ? openMenu() : undefined;
				if (menu) {
					menu.trigger(0);
				} else {
					controller.show(options);
				}
				click(more('color')!);
				const element = panel()!;
				element.style.maxHeight = '180px';
				const constrained = {
					bounded: element.getBoundingClientRect().height <= 180,
					overflows: element.scrollHeight > element.clientHeight,
					scrollable: ['auto', 'scroll'].includes(dom.getWindow(element).getComputedStyle(element).overflowY),
				};
				element.scrollTop = element.scrollHeight;
				const bottomVisible = query('.colorpicker-body')!.getBoundingClientRect().bottom <= element.getBoundingClientRect().top + element.clientTop + element.clientHeight + 1;
				colorRow()[0].focus();
				press(colorRow()[0], 'Home', 36);
				const presetVisible = colorRow()[0].getBoundingClientRect().top >= element.getBoundingClientRect().top;
				element.style.maxHeight = '';
				const unconstrainedScrolls = element.scrollHeight > element.clientHeight + 1;
				menu?.dispose();
				assert.deepStrictEqual({ constrained, bottomVisible, presetVisible, unconstrainedScrolls }, {
					constrained: { bounded: true, overflows: true, scrollable: true },
					bottomVisible: true, presetVisible: true, unconstrainedScrolls: false,
				});
			});

			test(`a narrow ${entry} keeps presets separate and reveals both ends with the keyboard`, () => {
				const { controller, options, openMenu, panel, colorRow, iconRow } = combined();
				const menu = entry === 'flyout' ? openMenu() : undefined;
				if (menu) {
					menu.trigger(0);
				} else {
					controller.show(options);
				}
				const element = panel()!;
				const states = [348, 320, 260].map(width => {
					element.style.maxWidth = `${width}px`;
					element.scrollLeft = 0;
					const rows = [colorRow(), iconRow()].map(cells => {
						const bounds = cells.map(cell => cell.getBoundingClientRect());
						const separate = bounds.every((rect, index) => index === 0 || rect.left >= bounds[index - 1].right);
						const visible = (cell: HTMLElement) => {
							const rect = cell.getBoundingClientRect();
							const panelBounds = element.getBoundingClientRect();
							return rect.left >= panelBounds.left && rect.right <= panelBounds.right;
						};
						cells[0].focus();
						press(cells[0], 'End', 35);
						const endVisible = visible(cells[cells.length - 1]);
						element.scrollLeft = 0;
						press(cells[cells.length - 1], 'End', 35);
						const repeatedEndVisible = visible(cells[cells.length - 1]);
						press(cells[cells.length - 1], 'Home', 36);
						return { separate, endVisible, repeatedEndVisible, homeVisible: visible(cells[0]) };
					});
					return { width, scrolls: element.scrollWidth > element.clientWidth, rows };
				});
				menu?.dispose();
				assert.deepStrictEqual(states, [348, 320, 260].map(width => ({
					width, scrolls: width < 348,
					rows: [
						{ separate: true, endVisible: true, repeatedEndVisible: true, homeVisible: true },
						{ separate: true, endVisible: true, repeatedEndVisible: true, homeVisible: true },
					],
				})));
			});
		}

		test('the menu has one Appearance item, whose flyout offers a color row and an icon row that apply choices, stay open and report one close', () => {
			const { openMenu, queryAll, panel, colorRow, iconRow, sections, item, patches, summaries } = combined();
			const menu = openMenu();
			const firstLevel = queryAll('.action-menu-item').map(row => [row.textContent, row.getAttribute('role'), row.getAttribute('aria-haspopup')]);

			menu.trigger(0);
			const flyout = {
				property: panel()?.dataset.appearanceProperty, label: panel()?.getAttribute('aria-label'),
				groups: queryAll('.appearance-panel [role="radiogroup"]').map(group => group.getAttribute('aria-label')),
				colors: colorRow().map(cell => [cell.getAttribute('role'), cell.getAttribute('aria-label')]),
				icons: iconRow().map(cell => [cell.getAttribute('role'), cell.getAttribute('aria-label')]),
				sections: sections(),
			};
			click(colorRow()[1], true);
			click(iconRow()[2], true);
			const afterChoices = { open: !!panel(), color: checked(colorRow()), icon: checked(iconRow()) };
			press(panel()!, 'Escape', 27);
			const escaped = { open: !!panel(), focused: dom.getActiveElement() === item('Appearance') };
			const beforeClose = summaries.length;
			menu.dispose();

			assert.deepStrictEqual({
				firstLevel, flyout, afterChoices, escaped, patches, beforeClose,
				summaries: summaries.map(({ changedParts, pointerInteractionCount }) => ({ changedParts, pointerInteractionCount })),
			}, {
				firstLevel: [['Appearance', 'menuitem', 'dialog'], ['Rename...', 'menuitem', null]],
				flyout: {
					property: 'combined', label: 'Appearance', groups: ['Color', 'Icon'],
					colors: [...palette.map(color => ['radio', color.label]), ['radio', 'Reset Color to Default'], [null, 'More Colors']],
					icons: [...presetIcons.map(icon => ['radio', icon]), ['radio', 'Reset Icon to Default'], [null, 'More Icons']],
					sections: { divider: false, color: false, icon: false, colorExpanded: 'false', iconExpanded: 'false' },
				},
				afterChoices: { open: true, color: [1], icon: [2] },
				escaped: { open: false, focused: true },
				patches: [{ color: 'terminal.ansiRed' }, { icon: 'bell' }], beforeClose: 0,
				summaries: [{ changedParts: ['icon', 'color'], pointerInteractionCount: 2 }],
			});
		});

		test('Reset to Default in each row clears only its property and is checked while that property is the default', () => {
			const { openMenu, colorRow, iconRow, resets } = combined({ appearance: { icon: 'rocket', color: 'terminal.ansiRed' } });
			const menu = openMenu();
			menu.trigger(0);
			const before = { color: checked(colorRow()), icon: checked(iconRow()) };
			click(colorRow()[palette.length], true);
			const afterColor = { resets: [...resets], color: checked(colorRow()), icon: checked(iconRow()) };
			click(iconRow()[presetIcons.length], true);
			const afterIcon = { resets: [...resets], icon: checked(iconRow()) };
			menu.dispose();
			assert.deepStrictEqual({ before, afterColor, afterIcon }, {
				before: { color: [1], icon: [] },
				afterColor: { resets: ['color'], color: [palette.length], icon: [] },
				afterIcon: { resets: ['color', 'icon'], icon: [presetIcons.length] },
			});
		});

		test('More expands one section at a time below the rows, a click on More Icons focuses its search, and Up and Down move between the rows and into the section', () => {
			const { openMenu, query, colorRow, iconRow, more, sections, focused } = combined({ appearance: { icon: undefined, color: '#123456' } });
			const menu = openMenu();
			menu.trigger(0);
			const opened = focused();
			press(colorRow()[2], 'ArrowDown', 40);
			const down = focused();
			press(iconRow()[2], 'ArrowUp', 38);
			const up = focused();
			// The column is kept where the other row is shorter
			press(colorRow()[9], 'ArrowDown', 40);
			const downFromMore = focused();

			click(more('color')!, true);
			const color = { ...sections(), hex: query('.appearance-hex-value')?.textContent };
			press(iconRow()[0], 'ArrowDown', 40);
			const intoColor = focused();
			press(query('.appearance-hex-header')!, 'ArrowUp', 38);
			const outOfColor = focused();

			click(more('icon')!, true);
			const icon = { ...sections(), search: !!query('.icon-select-input-container input'), focused: focused() };
			press(iconRow()[0], 'ArrowDown', 40);
			const intoIcon = focused();
			press(query('.icon-select-input-container input')!, 'ArrowUp', 38);
			const outOfIcon = focused();

			click(more('icon')!, true);
			const collapsed = { ...sections(), focused: focused() };
			// From the keyboard, focus stays on the disclosure button
			click(more('icon')!);
			const keyboard = { iconExpanded: sections().iconExpanded, focused: focused() };
			menu.dispose();
			assert.deepStrictEqual({ opened, down, up, downFromMore, color, intoColor, outOfColor, icon, intoIcon, outOfIcon, collapsed, keyboard }, {
				opened: 'color 0', down: 'icon 2', up: 'color 2', downFromMore: 'icon 9',
				color: { divider: true, color: true, icon: false, colorExpanded: 'true', iconExpanded: 'false', hex: '#123456' },
				intoColor: 'hex', outOfColor: 'icon 0',
				icon: { divider: true, color: false, icon: true, colorExpanded: 'false', iconExpanded: 'true', search: true, focused: 'search' },
				intoIcon: 'search', outOfIcon: 'icon 0',
				collapsed: { divider: false, color: false, icon: false, colorExpanded: 'false', iconExpanded: 'false', focused: 'icon 9' },
				keyboard: { iconExpanded: 'true', focused: 'icon 9' },
			});
		});

		test('the hex color edits as in the Color flyout, and Escape cancels only the edit with the flyout open', () => {
			const { openMenu, query, panel, more, item, patches } = combined({ appearance: { icon: undefined, color: '#123456' } });
			const menu = openMenu();
			menu.trigger(0);
			click(more('color')!, true);
			const header = query('.appearance-hex-header')!;
			const input = query<HTMLInputElement>('.appearance-hex-input')!;
			press(header, 'Enter', 13);
			type(input, 'ab12cd');
			press(input, 'Enter', 13);
			const applied = { value: query('.appearance-hex-value')!.textContent, headerFocused: dom.getActiveElement() === header, open: !!panel() };
			press(header, 'F2', 113);
			type(input, '#ff0000');
			press(input, 'Escape', 27);
			const cancelled = { value: query('.appearance-hex-value')!.textContent, headerFocused: dom.getActiveElement() === header, open: !!panel() };
			press(header, 'Escape', 27);
			const closed = { open: !!panel(), focused: dom.getActiveElement() === item('Appearance') };
			menu.dispose();
			assert.deepStrictEqual({ applied, cancelled, closed, patches }, {
				applied: { value: '#ab12cd', headerFocused: true, open: true },
				cancelled: { value: '#ab12cd', headerFocused: true, open: true },
				closed: { open: false, focused: true },
				patches: [{ color: '#ab12cd' }],
			});
		});

		test('terminals offer the color presets and Reset without More Colors, and More Icons searches Codicons only', () => {
			const { openMenu, query, colorRow, iconRow, more, sections } = combined({ name: undefined, capabilities: { name: false, customColor: false, emoji: false } });
			const menu = openMenu();
			menu.trigger(0);
			const rows = { colors: colorRow().length, icons: iconRow().length, colorMore: !!more('color'), colorSection: !!query('.appearance-color-section') };
			click(more('icon')!, true);
			const expanded = { ...sections(), placeholder: query<HTMLInputElement>('.icon-select-input-container input')?.placeholder };
			menu.dispose();
			assert.deepStrictEqual({ rows, expanded }, {
				rows: { colors: palette.length + 1, icons: presetIcons.length + 2, colorMore: false, colorSection: false },
				expanded: { divider: true, color: false, icon: true, colorExpanded: null, iconExpanded: 'true', placeholder: 'Search icons' },
			});
		});

		test('a native Appearance item opens the combined panel on its own; the icon entry point focuses the icon row, and Escape returns to the target', async () => {
			const { controller, options, target, panel, more, sections, focused, summaries } = combined();
			const [action] = controller.createMenuActions(() => options).map(action => store.add(action));
			await action.run();
			const fromMenu = { property: panel()?.dataset.appearanceProperty, focus: focused() };
			press(panel()!, 'Escape', 27);
			const afterMenu = { open: !!panel(), focus: dom.getActiveElement() === target };

			store.add(controller.show({ ...options, initialControl: 'icon' }));
			const fromIcon = focused();
			click(more('icon')!, true);
			const expanded = { ...sections(), open: !!panel(), focus: focused() };
			press(panel()!, 'Escape', 27);
			assert.deepStrictEqual({ fromMenu, afterMenu, fromIcon, expanded, open: !!panel(), focus: dom.getActiveElement() === target, summaries: summaries.length }, {
				// With the default appearance, focus starts on the checked Reset to Default of the row
				fromMenu: { property: 'combined', focus: `color ${palette.length}` },
				afterMenu: { open: false, focus: true },
				fromIcon: `icon ${presetIcons.length}`,
				expanded: { divider: true, color: false, icon: true, colorExpanded: 'false', iconExpanded: 'true', open: true, focus: 'search' },
				open: false, focus: true, summaries: 2,
			});
		});

		test('an embedded panel is a group in its host\'s form: choices apply without closing it, Escape leaves it to the host, More Icons expands in place and searches icon metadata', () => {
			const { controller, options, host, query, colorRow, iconRow, more, summaries, patches } = combined();
			const container = dom.append(host, dom.$('div'));
			let heightChanges = 0;
			const embedded = controller.embed(container, options, () => heightChanges++);
			const shape = { inForm: container.contains(embedded.domNode), role: embedded.domNode.getAttribute('role'), embedded: embedded.domNode.classList.contains('embedded'), popups: !!query('.context-view .appearance-panel') };
			movingFocus(() => embedded.focus('icon'));
			const focusedRow = dom.getActiveElement()?.getAttribute('aria-label');
			click(colorRow().find(cell => cell.getAttribute('aria-label') === 'Red')!, true);
			press(dom.getActiveElement() as HTMLElement, 'Escape', 27);
			const afterEscape = { inForm: container.contains(embedded.domNode), focus: dom.getActiveElement()?.getAttribute('aria-label') };
			click(more('icon')!, true);
			const input = query<HTMLInputElement>('.icon-select-input-container input')!;
			type(input, 'suggestion');
			const found = Array.from(embedded.domNode.querySelectorAll<HTMLElement>('[role="option"]')).map(option => option.ariaLabel);
			embedded.update({ icon: 'bell', color: undefined });
			const synced = iconRow().filter(cell => cell.getAttribute('aria-checked') === 'true').map(cell => cell.getAttribute('aria-label'));
			embedded.dispose();
			assert.deepStrictEqual({ shape, focusedRow, afterEscape, expanded: heightChanges > 0, foundLightbulb: found.includes('lightbulb'), synced, patches, summaries: summaries.length }, {
				shape: { inForm: true, role: 'group', embedded: true, popups: false },
				focusedRow: presetIcons[0],
				afterEscape: { inForm: true, focus: 'Red' },
				expanded: true, foundLightbulb: true, synced: ['bell'],
				patches: [{ icon: 'github-alt' }, { color: 'terminal.ansiRed' }], summaries: 0,
			});
		});

		test('the help describes the two rows, Reset and More, and the hex color', () => {
			const { openMenu, panel, providers } = combined();
			const menu = openMenu();
			menu.trigger(0);
			press(panel()!, 'F1', 112, { altKey: true });
			const content = providers[0].provideContent();
			menu.dispose();
			providers[0].dispose();
			assert.deepStrictEqual(content.split('\n'), [
				'Change the color and icon of this item.',
				'In a menu, Appearance opens its choices beside the menu. Press Right, Enter or Space on the item, or hover it. Escape, or Left on the first choice of a row, returns to the menu. Commands and native menus open the choices on their own, and Escape closes them.',
				'The first row offers preset colors and the second preset icons. Use the Left and Right arrow keys to move within a row and the Up and Down arrow keys to move between rows. Choices apply immediately and stay open. Each row ends with Reset to Default, which clears only that property, and More where there are more choices.',
				'More Colors shows the hex color and the color picker below the rows; press Down or Tab to reach them. Press Enter or F2 on the hex color to type a hex color, then Enter to apply it or Escape to cancel.',
				'More Icons shows an icon search below the rows: search icons and choose one from the grid, or type or paste one emoji to use it right away. With an emoji icon, the color applies to the label.',
			]);
		});
	});
});
