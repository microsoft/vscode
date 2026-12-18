/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../base/browser/dom.js';
import { IKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { mainWindow } from '../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Codicon } from '../../../base/common/codicons.js';
import { Color } from '../../../base/common/color.js';
import { KeyCodeUtils } from '../../../base/common/keyCodes.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWeb, isWindows } from '../../../base/common/platform.js';
import { mock } from '../../../base/test/common/mock.js';
import { IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { AccessibleContentProvider, AccessibleViewType, AccesibleViewContentProvider, IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { ResolutionResult, ResultKind } from '../../../platform/keybinding/common/keybindingResolver.js';
import { MockContextKeyService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { InMemoryStorageService, IStorageService } from '../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../platform/telemetry/common/telemetryUtils.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { AppearanceCustomization } from '../../browser/appearanceCustomization/appearanceCustomization.js';
import { AppearanceCustomizationModel, AppearanceCustomizationProperty, IAppearanceCustomizationOptions, IAppearanceCustomizationPatch, IAppearanceCustomizationSummary, mixedAppearanceValue } from '../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { AppearanceCombinedPanel, IAppearanceEmojiPicker } from '../../browser/appearanceCustomization/appearanceCustomizationWidget.js';
import { AppearanceEditor, AppearanceEditorInput } from '../../browser/appearanceCustomization/appearanceEditor.js';
import { IEditorGroup } from '../../services/editor/common/editorGroupsService.js';
import { getPickableIcons } from '../../services/userDataProfile/browser/iconPicker.js';
import '../../browser/media/style.css';

suite('AppearanceCustomization', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const palette = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'].map(name => ({ id: `terminal.ansi${name}`, label: name }));
	const otherColors = palette.map(color => ({ id: color.id.replace('terminal.ansi', 'terminal.ansiBright'), label: `Bright ${color.label}` }));

	test('shared editor retains a failed draft and reports only saved changes', async () => {
		const { host, options, services, summaries, providers, theme } = setup({
			appearance: { icon: 'beaker', color: 'terminal.ansiRed' },
		});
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
				saved.push(`${state.name}:${String(state.icon)}:${String(state.color)}`);
			},
		}));
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		editor.layout(new dom.Dimension(396, 600));
		const name = host.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!;
		// Without a request for the name, the editor opens on the selected color, which leaves the name as a title
		editor.focus();
		const opensOnColor = dom.getActiveElement()?.closest('.appearance-swatches') !== null && dom.getActiveElement()?.getAttribute('aria-checked') === 'true';
		name.focus();
		press(name, 'F1', 112, { altKey: true });
		const help = providers[0];
		const helpNamesDefaults = help.provideContent().includes('The first color and the first icon are the defaults.');
		help.onClose();
		await Promise.resolve();
		help.dispose();
		name.value = 'Updated';
		name.dispatchEvent(new Event('input'));
		host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Red"]')!.click();
		const resetColor = host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Default"]')!;
		resetColor.focus();
		movingFocus(() => press(resetColor, 'Enter', 13));
		const afterColorReset = {
			iconRetained: host.querySelector('[aria-current="true"]')?.ariaLabel === 'beaker',
			defaultColorSelected: resetColor.getAttribute('aria-checked') === 'true',
			redundantResetButtons: host.querySelectorAll('.appearance-reset-property').length,
			focusOnColorPreset: dom.getActiveElement()?.classList.contains('appearance-swatch') ?? false,
		};
		host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Red"]')!.click();
		// The icon catalog marks the default icon; choosing it resets only the icon
		type(host.querySelector<HTMLInputElement>('.icon-select-input-container input')!, 'terminal');
		click(host.querySelector<HTMLElement>('[role="option"][aria-label="terminal"]')!);
		const afterIconReset = {
			defaultIconSelected: host.querySelector('[aria-current="true"]')?.ariaLabel === 'terminal',
			helpMentionsIndividualResets: help.provideContent().includes('Reset Color and Reset Icon'),
			colorRetained: host.querySelector('.appearance-swatch[aria-label="Red"]')?.getAttribute('aria-checked') === 'true',
		};
		// The title has no field chrome, so its text must read on the editor background and its hover, not the input background
		const lightHover = Color.fromHex('#e5e5e5');
		theme.setTheme(new TestColorTheme({ 'input.background': '#000000', 'editor.background': '#ffffff', 'toolbar.hoverBackground': '#e5e5e5', 'terminal.ansiRed': '#ffffff' }, ColorScheme.LIGHT));
		const lightNameColor = Color.Format.CSS.parse(name.style.color);
		theme.setTheme(new TestColorTheme({ 'input.background': '#ffffff', 'editor.background': '#000000', 'terminal.ansiRed': '#ff0000' }, ColorScheme.DARK));
		const darkNameColor = name.style.color;
		name.focus();
		press(name, 'ArrowDown', 40);
		const enteredColors = dom.getActiveElement()?.getAttribute('role') === 'radio';
		const resetLabels = Array.from(host.querySelectorAll<HTMLElement>('.monaco-button'), button => button.textContent).filter(label => label?.startsWith('Reset'));
		// Choosing the default color, first among the colors, resets the color too
		host.querySelector<HTMLElement>('.appearance-swatch[aria-label="Default"]')!.click();
		const save = () => Array.from(host.querySelectorAll<HTMLElement>('.appearance-editor-footer .monaco-button')).find(button => button.textContent === 'Save')!;
		press(name, 'Enter', 13, { metaKey: isMacintosh, ctrlKey: !isMacintosh, isComposing: true });
		press(name, 'Enter', 13, { metaKey: isMacintosh, ctrlKey: !isMacintosh });
		await timeout(0);
		const afterFailure = { name: name.value, open: !!editor.input, errors: [...errors] };
		save().click();
		await timeout(0);
		assert.deepStrictEqual({
			opensOnColor, helpNamesDefaults, resetLabels, afterColorReset, afterIconReset,
			lightNameReadable: !!lightNameColor && lightNameColor.getContrastRatio(Color.white) >= 4.5 && lightNameColor.getContrastRatio(lightHover) >= 4.5,
			darkNameColor, enteredColors, afterFailure, saved, closed: !editor.input, changedParts: summaries[0]?.changedParts,
		}, {
			opensOnColor: true,
			helpNamesDefaults: true,
			resetLabels: [],
			afterColorReset: {
				iconRetained: true,
				defaultColorSelected: true,
				redundantResetButtons: 0,
				focusOnColorPreset: true,
			},
			afterIconReset: {
				defaultIconSelected: true,
				helpMentionsIndividualResets: false,
				colorRetained: true,
			},
			lightNameReadable: true,
			darkNameColor: 'var(--vscode-terminal-ansiRed)',
			enteredColors: true,
			afterFailure: { name: 'Updated', open: true, errors: ['Error: Save failed'] },
			saved: ['Updated:undefined:undefined'],
			closed: true,
			changedParts: ['name', 'icon', 'color'],
		});
	});

	test('shared editor keeps section names read-only, discards canceled drafts and waits for an in-flight save', async () => {
		const { host, options, services, summaries } = setup({
			name: { value: 'vscode', state: 'disabled', emptyValue: 'vscode' },
			capabilities: { name: false, customColor: true, emoji: true },
		});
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
		const name = host.querySelector<HTMLInputElement>('.appearance-editor-name-field input')!;
		editor.focus();
		// A read-only title is plain text: not a Tab stop, and focus starts on the colors
		const nameState = { value: name.value, readOnly: name.readOnly, disabled: name.disabled, tabStop: name.tabIndex >= 0, plain: !!name.closest('.appearance-editor-name.read-only'), focusedColor: !!dom.getActiveElement()?.closest('.appearance-swatches') };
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
		assert.deepStrictEqual({ nameState, canceled, beforeCompletion, completed: summaries.map(summary => summary.hadChanges) }, {
			nameState: { value: 'vscode', readOnly: true, disabled: false, tabStop: false, plain: true, focusedColor: true },
			canceled: [false],
			beforeCompletion: 1,
			completed: [false, true],
		});
	});

	function setup(overrides: Partial<IAppearanceCustomizationOptions> = {}) {
		const host = dom.append(document.body, dom.$('div'));
		host.style.cssText = 'position: fixed; top: 40px; left: 40px; width: 396px; height: 700px;';
		const target = dom.append(host, dom.$('button', undefined, 'Builds'));
		store.add(toDisposable(() => host.remove()));
		const patches: IAppearanceCustomizationPatch[] = [];
		const resets: (AppearanceCustomizationProperty | 'all')[] = [];
		const summaries: IAppearanceCustomizationSummary[] = [];
		const options: IAppearanceCustomizationOptions = {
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
		const providers: AccessibleContentProvider[] = [];
		const accessibility = new class extends mock<IAccessibleViewService>() {
			override getOpenAriaHint() { return null; }
			override show(provider: AccesibleViewContentProvider) {
				assert.ok(provider instanceof AccessibleContentProvider);
				providers.push(provider);
				target.focus();
			}
		}();
		const keybindings = new Map([['alt+F1', 'editor.action.accessibilityHelp'], ['alt+F2', 'editor.action.accessibleView']]);
		const services = store.add(new InstantiationService(new ServiceCollection(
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
			[IContextViewService, new class extends mock<IContextViewService>() { }()],
		), true));
		const controller = store.add(services.createInstance(AppearanceCustomization));
		const mount = () => store.add(controller.embed(host, options, options.onClose));
		const query = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector);
		const queryAll = <T extends HTMLElement = HTMLElement>(selector: string) => Array.from(host.querySelectorAll<T>(selector));
		const swatches = () => queryAll('.appearance-swatches .appearance-swatch');
		// The icon search shows by default; Custom Color swaps the color picker into its place
		const expand = (property: AppearanceCustomizationProperty) => property === 'color' ? click(query('.appearance-custom-color')!, true) : query('.icon-select-input-container input')!.focus();
		return { expand, host, target, options, patches, resets, summaries, providers, keybindings, theme, services, controller, mount, query, queryAll, swatches };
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

	test('Custom Color swaps in the color picker and offers Back to Icons only while it is open', () => {
		const { mount, query, queryAll, patches } = setup();
		const embedded = mount();
		const custom = query<HTMLButtonElement>('.appearance-custom-color')!;
		const back = query<HTMLButtonElement>('button[aria-label="Back to Icons"]')!;
		const detail = query('.appearance-detail-views')!;
		const height = () => detail.getBoundingClientRect().height;
		const state = () => ({
			search: !!query('.icon-select-input-container input')?.checkVisibility({ visibilityProperty: true }),
			color: !!query('.appearance-color-editor')?.checkVisibility({ visibilityProperty: true }),
			expanded: custom.ariaExpanded,
			back: back.checkVisibility({ visibilityProperty: true }),
		});
		const icons = { ...state(), backFollowsCustomColor: custom.nextElementSibling === back, presets: queryAll('.appearance-icon-presets, .appearance-more').length, headings: queryAll('.appearance-row-header, .appearance-row-label').length };
		const iconHeight = height();
		movingFocus(() => click(custom, true));
		const colors = state();
		const colorHeight = height();
		back.firstElementChild!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		const pressBack = state();
		movingFocus(() => click(back, true));
		const returned = { ...state(), focused: dom.getActiveElement() === custom };
		movingFocus(() => click(custom, true));
		movingFocus(() => press(query('.appearance-hex-header')!, 'Escape', 27));
		const escaped = { ...state(), focused: dom.getActiveElement() === custom };
		movingFocus(() => click(custom, true));
		query('.appearance-hex-header')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		const pressInside = state();
		query('.appearance-swatch')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		const pressOutside = state();
		movingFocus(() => custom.focus());
		movingFocus(() => press(custom, 'ArrowDown', 40));
		const down = { ...state(), focusedInEditor: !!query('.appearance-color-section')?.contains(dom.getActiveElement()) };
		embedded.showIcons();
		const iconView = { search: true, color: false, expanded: 'false', back: false };
		const colorView = { search: false, color: true, expanded: 'true', back: true };
		assert.deepStrictEqual({ icons, colors, pressBack, returned, escaped, pressInside, pressOutside, down, focusMovedOut: !!query('.appearance-icon-section')?.contains(dom.getActiveElement()) || dom.getActiveElement() === custom, sameHeight: colorHeight === iconHeight && height() === iconHeight, patches }, {
			icons: { ...iconView, backFollowsCustomColor: true, presets: 0, headings: 0 },
			colors: colorView,
			pressBack: colorView,
			returned: { ...iconView, focused: true },
			escaped: { ...iconView, focused: true },
			pressInside: colorView,
			pressOutside: iconView,
			down: { ...colorView, focusedInEditor: true },
			focusMovedOut: true, sameHeight: true, patches: [],
		});
	});

	test('Custom Color is marked for any single color outside the presets', () => {
		const marked = (color: string | undefined) => {
			const { mount, query } = setup({ appearance: { icon: undefined, color } });
			mount();
			return query('.appearance-custom-color')!.classList.contains('checked');
		};
		assert.deepStrictEqual([undefined, 'terminal.ansiRed', 'terminal.ansiBrightBlue', '#123456', mixedAppearanceValue].map(color => marked(color as string | undefined)), [false, false, true, true, false]);
	});

	test('a clicked swatch takes focus, so Enter repeats it rather than the previous swatch', () => {
		const { mount, swatches, patches } = setup();
		const embedded = mount();
		movingFocus(() => swatches()[0].focus());
		movingFocus(() => click(swatches()[3], true));
		press(dom.getActiveElement() as HTMLElement, 'Enter', 13);
		assert.deepStrictEqual({ focused: dom.getActiveElement() === swatches()[3], connected: embedded.domNode.isConnected, patches }, {
			focused: true, connected: true, patches: [{ color: 'terminal.ansiYellow' }],
		});
	});

	test('preset focus preserves mixed values; arrow navigation selects', () => {
		const { mount, query, patches } = setup({ appearance: { icon: mixedAppearanceValue, color: mixedAppearanceValue } });
		mount();
		const first = query<HTMLElement>('.appearance-swatch')!;
		const more = query<HTMLElement>('.appearance-custom-color')!;
		movingFocus(() => first.focus());
		const afterPassiveFocus = {
			patches: [...patches],
			checked: first.getAttribute('aria-checked'),
			description: query('.appearance-swatches [role="radiogroup"]')?.getAttribute('aria-description'),
		};
		movingFocus(() => press(first, 'ArrowRight', 39));
		const focused = dom.getActiveElement() as HTMLElement;
		press(more, 'Enter', 13);
		assert.deepStrictEqual({
			afterPassiveFocus,
			patches,
			checked: focused.getAttribute('aria-checked'),
			moreTabIndex: more.tabIndex,
			radioTabIndex: focused.tabIndex,
			expanded: more.getAttribute('aria-expanded'),
			panelTabIndex: query('.appearance-panel')!.hasAttribute('tabindex'),
		}, {
			afterPassiveFocus: { patches: [], checked: 'false', description: 'The selected items use different colors.' },
			patches: [{ color: 'terminal.ansiRed' }],
			checked: 'true', moreTabIndex: 0, radioTabIndex: 0, expanded: 'true', panelTabIndex: false,
		});
	});

	test('embedded icon grid selects the focused icon, while search results are only focused', () => {
		const { mount, query, patches } = setup();
		mount();
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		press(input, 'ArrowDown', 40);
		const fromSearch = patches.length;
		const grid = query('.icon-select-icons-container')!;
		grid.focus();
		press(grid, 'ArrowRight', 39);
		const previous = query('.icon-container.focused')!.getBoundingClientRect();
		press(grid, 'ArrowDown', 40);
		const next = query('.icon-container.focused')!.getBoundingClientRect();
		assert.deepStrictEqual({ fromSearch, fromGrid: patches.length - fromSearch > 0, rowMove: [next.left - previous.left, next.top - previous.top] }, {
			fromSearch: 0, fromGrid: true, rowMove: [0, 36],
		});
	});

	test('arrow navigation moves between the colors and the icon search without selecting', () => {
		const { mount, query, patches } = setup();
		mount();
		const custom = query('.appearance-custom-color')!;
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		movingFocus(() => custom.focus());
		movingFocus(() => press(custom, 'ArrowLeft', 37));
		const color = dom.getActiveElement() as HTMLElement;
		const enteredColors = color.matches('.appearance-swatch');
		movingFocus(() => press(color, 'ArrowDown', 40));
		const enteredSearch = dom.getActiveElement() === input;
		movingFocus(() => press(input, 'ArrowUp', 38));
		const returnedToColors = dom.getActiveElement() === color;
		assert.deepStrictEqual({ enteredColors, enteredSearch, returnedToColors, patches }, {
			enteredColors: true, enteredSearch: true, returnedToColors: true, patches: [],
		});
	});

	test('the custom picker tab stops follow the visual order, and Down from hex reaches the color field', () => {
		const { mount, expand, query, queryAll, swatches, patches } = setup({ appearance: { icon: undefined, color: '#808080' } });
		mount();
		expand('color');
		const hex = query('.appearance-hex-header')!;
		const field = query('[aria-label="Saturation and brightness"]')!;
		const hue = query('[aria-label="Hue"]')!;
		const tabStops = queryAll('.appearance-color-section [tabindex="0"]').filter(element => element.getClientRects().length > 0);
		hex.focus();
		press(hex, 'ArrowDown', 40);
		const downToField = dom.getActiveElement() === field;
		press(field, 'ArrowRight', 39);
		const afterColorChange = patches.length;
		movingFocus(() => hue.focus());
		movingFocus(() => swatches()[1].focus());
		assert.deepStrictEqual({
			tabOrder: tabStops.map(element => element === hex ? 'hex' : element.ariaLabel),
			visualOrder: hex.getBoundingClientRect().bottom <= field.getBoundingClientRect().top && field.getBoundingClientRect().right <= hue.getBoundingClientRect().left,
			downToField,
			focusChangedColor: patches.length !== afterColorChange,
		}, {
			tabOrder: ['hex', 'Saturation and brightness', 'Hue'],
			visualOrder: true,
			downToField: true,
			focusChangedColor: false,
		});
	});

	test('the color field adjusts saturation and brightness with the arrow keys', () => {
		const { mount, expand, query, patches } = setup({ appearance: { icon: undefined, color: '#808080' } });
		mount();
		expand('color');
		const field = query('[aria-label="Saturation and brightness"]')!;
		field.focus();
		press(field, 'ArrowRight', 39);
		press(field, 'ArrowDown', 40);
		assert.deepStrictEqual({
			changed: patches.length,
			saturation: field.getAttribute('aria-valuenow'),
			brightness: field.getAttribute('aria-valuetext'),
		}, { changed: 2, saturation: '1', brightness: '1% saturation, 49% brightness' });
	});

	test('the hue dial moves in the direction of the vertical arrow keys', () => {
		const { mount, expand, query } = setup({ appearance: { icon: undefined, color: '#408040' } });
		mount();
		expand('color');
		const hue = query('[aria-label="Hue"]')!;
		const dial = hue.querySelector<HTMLElement>('.slider')!;
		const position = () => parseFloat(dial.style.top);
		const initial = position();
		hue.focus();
		press(hue, 'ArrowUp', 38);
		const up = position();
		press(hue, 'ArrowDown', 40, { shiftKey: true });
		assert.deepStrictEqual({
			movedUp: up < initial,
			movedDown: position() > initial,
			hue: hue.getAttribute('aria-valuenow'),
		}, { movedUp: true, movedDown: true, hue: '129' });
	});

	test('embedded color controls use a standard focus stroke separated from their fill', function () {
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}
		const { mount, expand, host, query } = setup();
		host.classList.add('monaco-workbench');
		host.style.setProperty('--vscode-focusBorder', 'rgb(0, 0, 255)');
		host.style.setProperty('--vscode-strokeThickness', '1px');
		mount();
		expand('color');
		const themes = ['vs-dark', 'vs', 'hc-black', 'hc-light'];
		const actual = themes.map(theme => {
			host.classList.remove(...themes);
			host.classList.add(theme);
			const paint = (selector: string) => {
				const element = query<HTMLElement>(selector)!;
				element.focus();
				const style = dom.getWindow(element).getComputedStyle(element.closest('.monaco-inputbox') ?? element);
				return [element.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.outlineOffset];
			};
			const header = paint('.appearance-hex-header');
			const field = paint('[aria-label="Saturation and brightness"]');
			const hue = paint('[aria-label="Hue"]');
			press(query('.appearance-hex-header')!, 'Enter', 13);
			const input = paint('.appearance-hex-input');
			const inputInnerOutline = dom.getWindow(host).getComputedStyle(query('.appearance-hex-input')!).outlineWidth;
			press(query('.appearance-hex-input')!, 'Escape', 27);
			return { header, field, hue, input, inputInnerOutline };
		});
		const ring = [true, 'solid', '1px', '1px'];
		assert.deepStrictEqual(actual, themes.map(() => ({ header: ring, field: ring, hue: ring, input: [true, 'solid', '1px', '-1px'], inputInnerOutline: '0px' })));
	});

	test('preset and icon-grid focus rings stay separate from the selection marker', function () {
		if (!mainWindow.document.hasFocus()) {
			this.skip();
		}
		const { mount, expand, host, query, swatches } = setup({ appearance: { icon: 'rocket', color: 'terminal.ansiRed' } });
		host.classList.add('monaco-workbench');
		host.style.setProperty('--vscode-focusBorder', 'rgb(0, 0, 255)');
		host.style.setProperty('--vscode-strokeThickness', '1px');
		mount();
		expand('icon');
		const paint = (element: HTMLElement) => {
			const style = dom.getWindow(element).getComputedStyle(element);
			return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.boxShadow, style.borderTopWidth];
		};
		const themes = ['vs-dark', 'vs', 'hc-black', 'hc-light'];
		const actual = themes.map(theme => {
			host.classList.remove(...themes);
			host.classList.add(theme);
			swatches()[1].focus();
			const preset = { focusVisible: swatches()[1].matches(':focus-visible'), boundary: paint(swatches()[1]) };
			const input = query<HTMLInputElement>('.icon-select-input-container input')!;
			input.focus();
			press(input, 'ArrowDown', 40);
			const grid = query('.icon-select-icons-container')!;
			const icon = { focusVisible: grid.matches(':focus-visible'), boundary: paint(query('.icon-container.focused')!) };
			return { preset, icon };
		});
		const state = { focusVisible: true, boundary: ['solid', '1px', '1px', 'none', '0px'] };
		assert.deepStrictEqual(actual, themes.map(() => ({ preset: state, icon: state })));
	});

	test('embedded presets and icon cells leave room for their separated focus outlines', () => {
		const { mount, expand, query, queryAll } = setup();
		mount();
		const presets = queryAll('.appearance-swatches .appearance-choice:not([hidden])').map(element => element.getBoundingClientRect());
		expand('icon');
		const grid = query('.icon-select-icons-container')!;
		const icons = queryAll('.icon-container').map(element => element.getBoundingClientRect());
		const firstRow = icons.filter(rect => rect.top === icons[0].top);
		const gridBox = grid.getBoundingClientRect();
		assert.deepStrictEqual({
			presetGaps: presets.slice(1).every((rect, index) => rect.left - presets[index].right >= 4),
			targets: presets.map(rect => [rect.width, rect.height]),
			gridGap: icons[firstRow.length].top - icons[0].bottom,
			edgeGutters: [icons[0].left - gridBox.left, icons[0].top - gridBox.top, gridBox.right - firstRow.at(-1)!.right].every(gap => gap >= 2),
		}, { presetGaps: true, targets: Array.from({ length: 9 }, () => [28, 28]), gridGap: 4, edgeGutters: true });
	});

	test('a chosen color and icon keep their bottom marker, and glyphs stay centered', () => {
		const { mount, expand, host, query, queryAll } = setup({ appearance: { icon: 'rocket', color: 'terminal.ansiRed' } });
		host.style.setProperty('--vscode-foreground', 'rgb(255, 255, 255)');
		mount();
		const geometry = (elements: HTMLElement[]) => elements.every(element => {
			const target = element.getBoundingClientRect();
			const glyph = element.firstElementChild!.getBoundingClientRect();
			return glyph.left + glyph.right === target.left + target.right && glyph.top + glyph.bottom === target.top + target.bottom;
		});
		const marker = (element: HTMLElement) => {
			const style = dom.getWindow(element).getComputedStyle(element, '::after');
			return [style.width, style.height, style.bottom, style.backgroundColor, style.borderStyle];
		};
		const presetsCentered = geometry(queryAll('.appearance-preset-group .appearance-choice'));
		const presetMarker = marker(query('.appearance-swatch[aria-checked="true"]')!);
		expand('icon');
		const iconsCentered = geometry(queryAll('.icon-container'));
		const iconMarker = marker(query('.icon-container.current')!);
		type(query<HTMLInputElement>('.icon-select-input-container input')!, '🚀');
		const emojiCentered = geometry(queryAll('.icon-container'));
		const selected = ['12px', '3px', '0px', 'rgb(255, 255, 255)', 'none'];
		assert.deepStrictEqual({ presetsCentered, presetMarker, iconsCentered, iconMarker, emojiCentered }, {
			presetsCentered: true, presetMarker: selected, iconsCentered: true, iconMarker: selected, emojiCentered: true,
		});
	});

	test('the hex field accepts valid colors, cancels and rejects invalid edits without dismissing the form', () => {
		const { mount, expand, query, patches } = setup({ appearance: { icon: undefined, color: '#123456' } });
		const embedded = mount();
		expand('color');
		const header = query('.appearance-hex-header')!;
		const input = query<HTMLInputElement>('.appearance-hex-input')!;
		press(header, 'Enter', 13);
		const selected = [input.selectionStart, input.selectionEnd];
		type(input, 'ab12cd');
		press(input, 'Enter', 13);
		press(header, 'F2', 113);
		type(input, '#ff0000');
		const escape = press(input, 'Escape', 27);
		press(header, ' ', 32);
		type(input, '#12');
		press(input, 'Enter', 13);
		assert.deepStrictEqual({
			selected, patches, value: query('.appearance-hex-value')!.textContent,
			editing: query('.appearance-color-editor')!.classList.contains('editing'),
			focused: dom.getActiveElement() === header, escapeHandled: escape.defaultPrevented, connected: embedded.domNode.isConnected,
		}, { selected: [0, 7], patches: [{ color: '#ab12cd' }], value: '#ab12cd', editing: false, focused: true, escapeHandled: true, connected: true });
	});

	test('the hex header and its icon use whichever of black or white contrasts more', () => {
		const { mount, expand, host, query } = setup({ appearance: { icon: 'rocket', color: '#1e1e1e' } });
		host.classList.add('monaco-workbench');
		host.style.setProperty('--vscode-icon-foreground', 'rgb(1, 2, 3)');
		dom.append(host, dom.$('style')).textContent = '.monaco-workbench .codicon { color: var(--vscode-icon-foreground); }';
		mount();
		expand('color');
		const header = query('.appearance-hex-header')!;
		const actual = ['#1e1e1e', '#3b8eea', '#e5e510'].map(color => {
			press(header, 'Enter', 13);
			const hex = query<HTMLInputElement>('.appearance-hex-input')!;
			type(hex, color);
			press(hex, 'Enter', 13);
			return [header, header.querySelector<HTMLElement>('.codicon')!].map(element => dom.getWindow(element).getComputedStyle(element).color);
		});
		const white = 'rgb(255, 255, 255)', black = 'rgb(0, 0, 0)';
		assert.deepStrictEqual(actual, [[white, white], [black, black], [black, black]]);
	});

	test('a stored non-preset color keeps its value and accessible name without a write on open', () => {
		const { mount, expand, theme, query, swatches, providers, patches } = setup({ appearance: { icon: undefined, color: 'terminal.ansiBrightBlue' } });
		theme.setTheme(new TestColorTheme({ 'terminal.ansiBrightBlue': '#3b8eea' }));
		mount();
		expand('color');
		const header = query('.appearance-hex-header')!;
		header.focus();
		press(header, 'F2', 113, { altKey: true });
		assert.deepStrictEqual({ checked: checked(swatches()), count: swatches().length, hex: query('.appearance-hex-value')?.textContent, content: providers[0].provideContent(), patches }, {
			checked: [], count: 8, hex: '#3b8eea', content: 'Color: Bright Blue\nIcon: Default', patches: [],
		});
	});

	test('the hex color shows the default color\'s value without writing it', () => {
		const { mount, expand, theme, query, patches } = setup({ defaultColor: 'descriptionForeground' });
		theme.setTheme(new TestColorTheme({ 'descriptionForeground': '#717171' }));
		mount();
		expand('color');
		const header = query('.appearance-hex-header')!;
		press(header, 'Enter', 13);
		const input = query<HTMLInputElement>('.appearance-hex-input')!;
		const shown = { hex: query('.appearance-hex-value')?.textContent, label: header.getAttribute('aria-label'), input: input.value };
		// Committing the unchanged value keeps Default rather than storing the theme's color
		press(input, 'Enter', 13);
		assert.deepStrictEqual({ shown, patches }, {
			shown: { hex: '#717171', label: 'Hex color #717171, default', input: '#717171' }, patches: [],
		});
	});

	test('with a custom color, Custom Color says so and Left moves to the color before it', () => {
		const { mount, query } = setup({ appearance: { icon: undefined, color: '#123456' } });
		mount();
		const custom = query('.appearance-custom-color')!;
		movingFocus(() => custom.focus());
		movingFocus(() => press(custom, 'ArrowLeft', 37));
		const swatches = [...custom.parentElement!.querySelectorAll('.appearance-swatch')];
		assert.deepStrictEqual({ description: custom.getAttribute('aria-description'), focusedLast: dom.getActiveElement() === swatches.at(-1) }, {
			description: 'Selected: #123456', focusedLast: true,
		});
	});

	test('the colors focus the selected one, including a non-preset color that Custom Color holds', () => {
		const focused = (color: string) => {
			const { mount } = setup({ appearance: { icon: undefined, color } });
			const embedded = mount();
			embedded.focus('color');
			const active = dom.getActiveElement();
			const result = active?.getAttribute('aria-label');
			embedded.dispose();
			return result;
		};
		assert.deepStrictEqual([focused('terminal.ansiBlue'), focused('#123456')], ['Blue', 'Custom Color']);
	});

	test('only the icon grid scrolls while the colors and search stay in place', () => {
		const { mount, expand, query } = setup();
		const embedded = mount();
		expand('icon');
		const grid = query('.icon-select-icons-container')!;
		const fixed = () => ['.appearance-custom-color', '.icon-select-input-container input'].map(selector => Math.round(query(selector)!.getBoundingClientRect().top));
		const before = fixed();
		grid.scrollTop = 200;
		grid.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true }));
		const option = grid.querySelector<HTMLElement>('[role="option"]')!;
		assert.deepStrictEqual({
			panelScrolls: embedded.domNode.scrollHeight > embedded.domNode.clientHeight + 1,
			gridScrolls: grid.scrollHeight > grid.clientHeight,
			gridBounded: grid.clientHeight > 0 && grid.clientHeight <= 144,
			cell: [option.offsetWidth, option.offsetHeight], fixedUnchanged: fixed().every((top, index) => top === before[index]),
		}, { panelScrolls: false, gridScrolls: true, gridBounded: true, cell: [32, 32], fixedUnchanged: true });
	});

	test('the icon grid fills the room its host gives it with whole rows only', () => {
		const { mount, expand, query } = setup();
		const embedded = mount();
		expand('icon');
		const viewport = query('.icon-select-icons-container')!.closest<HTMLElement>('.monaco-scrollable-element')!;
		const searchBottom = query('.icon-select-input-container')!.getBoundingClientRect().bottom;
		// Room for five rows of 36px and part of a sixth
		embedded.layout(searchBottom + 200);
		assert.strictEqual(Math.round(viewport.getBoundingClientRect().height), 180);
	});

	test('one emoji entered in the search applies without rewriting native text or selection', () => {
		const { mount, expand, query, queryAll, patches } = setup();
		const embedded = mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const first = () => queryAll('.icon-select-icons-container [role="option"]')[0];
		type(input, 'rock');
		type(input, '1');
		const searched = { patches: patches.length, value: input.value };
		type(input, ' 🚀 ');
		const applied = { value: input.value, selection: [input.selectionStart, input.selectionEnd], searchFocused: dom.getActiveElement() === input, first: first().ariaLabel, current: first().getAttribute('aria-current') };
		type(input, '❤');
		assert.deepStrictEqual({ searched, applied, connected: embedded.domNode.isConnected, patches }, {
			searched: { patches: 0, value: '1' },
			applied: { value: ' 🚀 ', selection: [4, 4], searchFocused: true, first: 'Emoji: 🚀', current: 'true' },
			connected: true, patches: [{ icon: '🚀' }, { icon: '❤\uFE0F' }],
		});
	});

	test('repeated emoji commits preserve native selection, while a paste replaces previous commits', () => {
		const { mount, expand, query, patches } = setup();
		mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const state = () => ({ value: input.value, selection: [input.selectionStart, input.selectionEnd], focused: dom.getActiveElement() === input });
		const replaceSelection = (text: string) => input.setRangeText(text, input.selectionStart!, input.selectionEnd!, 'end');
		const compose = (emoji: string) => {
			input.dispatchEvent(new CompositionEvent('compositionstart'));
			input.dispatchEvent(new CompositionEvent('compositionupdate', { data: emoji }));
			replaceSelection(emoji);
			input.dispatchEvent(new InputEvent('input', { data: emoji, inputType: 'insertCompositionText', isComposing: true, bubbles: true }));
			input.dispatchEvent(new CompositionEvent('compositionend', { data: emoji }));
			input.dispatchEvent(new InputEvent('input', { data: emoji, inputType: 'insertText', bubbles: true }));
			return state();
		};
		const insert = (emoji: string) => {
			input.dispatchEvent(new Event('paste', { bubbles: true }));
			replaceSelection(emoji);
			input.dispatchEvent(new InputEvent('input', { data: emoji, inputType: 'insertText', bubbles: true }));
			return state();
		};
		const picks = [compose('🚀'), compose('🎉'), insert('🍕'), compose('🍕')];
		assert.deepStrictEqual({ picks, patches }, {
			picks: ['🚀', '🚀🎉', '🍕', '🍕🍕'].map(value => ({ value, selection: [value.length, value.length], focused: true })),
			patches: [{ icon: '🚀' }, { icon: '🎉' }, { icon: '🍕' }],
		});
	});

	test('an input method converting its own script applies only when composition ends and owns Escape', () => {
		const { mount, expand, query, patches } = setup();
		mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.dispatchEvent(new CompositionEvent('compositionstart'));
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'すし' }));
		type(input, 'すし');
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '🍣' }));
		type(input, '🍣');
		const escape = press(input, 'Escape', 27, { isComposing: true });
		const composing = { patches: patches.length, value: input.value };
		input.dispatchEvent(new CompositionEvent('compositionend', { data: '🍣' }));
		assert.deepStrictEqual({ composing, value: input.value, escapeHandled: escape.defaultPrevented, patches }, {
			composing: { patches: 0, value: '🍣' }, value: '🍣', escapeHandled: false, patches: [{ icon: '🍣' }],
		});
	});

	test('an emoji picker applies its emoji without rewriting composition text', () => {
		const { mount, expand, query, patches } = setup();
		mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		input.dispatchEvent(new CompositionEvent('compositionstart'));
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'rock' }));
		type(input, 'rock');
		const searching = patches.length;
		input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '🚀' }));
		type(input, '🚀');
		const picked = { value: input.value, focused: dom.getActiveElement() === input };
		input.dispatchEvent(new CompositionEvent('compositionend', { data: '🚀' }));
		assert.deepStrictEqual({ searching, picked, value: input.value, patches }, {
			searching: 0, picked: { value: '🚀', focused: true }, value: '🚀', patches: [{ icon: '🚀' }],
		});
	});

	test('emoji inserted after typed search text applies, and the next ordinary edit replaces committed text', () => {
		const { mount, expand, query, patches } = setup();
		mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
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
		assert.deepStrictEqual({ inserted, composed, searched: { value: input.value, result: query('[role="option"]')?.ariaLabel }, patches }, {
			inserted: { value: 'roc🚀', selection: [5, 5] }, composed: { value: 'par🎉', selection: [5, 5] },
			searched: { value: 'rocket', result: 'rocket' }, patches: [{ icon: '🚀' }, { icon: '🎉' }],
		});
	});

	function renderIconPanel(services: InstantiationService, host: HTMLElement, options: IAppearanceCustomizationOptions, emojiPicker: IAppearanceEmojiPicker | undefined) {
		const model = new AppearanceCustomizationModel(options);
		store.add(toDisposable(() => model.close()));
		const panel = store.add(services.invokeFunction(accessor => new AppearanceCombinedPanel(host, model, {
			showAccessibleView: () => { }, getAccessibleViewType: () => undefined, emojiPicker,
		}, { hoverService: accessor.get(IHoverService), themeService: accessor.get(IThemeService), contextKeyService: accessor.get(IContextKeyService) })));
		const input = panel.domNode.querySelector<HTMLInputElement>('.icon-select-input-container input')!;
		return {
			placeholder: input.placeholder, ariaLabel: input.ariaLabel, description: input.getAttribute('aria-description'),
			hintElement: !!panel.domNode.querySelector('.appearance-emoji-hint'),
		};
	}

	test('the icon search describes the emoji shortcut, without a visible hint, only where emoji insertion is supported', () => {
		const { services, host, options } = setup();
		const picker = { shortcut: 'Shortcut' };
		assert.deepStrictEqual({
			emojiPicker: renderIconPanel(services, host, options, picker),
			noEmojiPicker: renderIconPanel(services, host, options, undefined),
			codicons: renderIconPanel(services, host, { ...options, capabilities: { name: false, customColor: false, emoji: false } }, picker),
		}, {
			emojiPicker: { placeholder: 'Search icons or enter an emoji', ariaLabel: 'Search icons', description: 'Emoji picker: Shortcut', hintElement: false },
			noEmojiPicker: { placeholder: 'Search icons or enter an emoji', ariaLabel: 'Search icons', description: null, hintElement: false },
			codicons: { placeholder: 'Search icons', ariaLabel: 'Search icons', description: null, hintElement: false },
		});
	});

	test('the embedded search names the OS emoji picker shortcut where the desktop app has one', () => {
		const { mount, expand, query } = setup();
		mount();
		expand('icon');
		const desktop = !isWeb && (isWindows || isMacintosh);
		assert.strictEqual(query('.icon-select-input-container input')?.getAttribute('aria-description') ?? undefined, !desktop ? undefined : isMacintosh ? 'Emoji picker: \u2303\u2318Space' : 'Emoji picker: Windows+.');
	});

	test('the icon catalog retains exact aliases and searches metadata without writing on open', () => {
		const { mount, expand, query, queryAll, patches } = setup({ appearance: { icon: 'plus', color: undefined } });
		mount();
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

	test('the expanded catalog marks the default icon and choosing it clears only the icon', () => {
		const { mount, expand, query, patches, resets } = setup({ defaultIcon: Codicon.folder, appearance: { icon: undefined, color: 'terminal.ansiRed' } });
		mount();
		expand('icon');
		const initial = { current: query('[aria-current="true"]')?.ariaLabel, patches: [...patches] };
		type(query<HTMLInputElement>('.icon-select-input-container input')!, 'rocket');
		click(query('[role="option"][aria-label="rocket"]')!);
		type(query<HTMLInputElement>('.icon-select-input-container input')!, 'folder');
		click(query('[role="option"][aria-label="folder"]')!);
		assert.deepStrictEqual({ initial, patches, resets, current: query('[aria-current="true"]')?.ariaLabel, color: query('.appearance-swatch[aria-checked="true"]')?.ariaLabel }, {
			initial: { current: 'folder', patches: [] }, patches: [{ icon: 'rocket' }], resets: ['icon'], current: 'folder', color: 'Red',
		});
	});

	test('refreshes exact search and the current alias when the product icon theme changes', () => {
		const current = 'terminal-decoration-mark';
		const searched = 'debug-stackframe-dot';
		const { mount, expand, query, theme, patches } = setup({ appearance: { icon: current, color: undefined } });
		const switchTheme = (productIconTheme: ReturnType<IThemeService['getProductIconTheme']>) => {
			theme._productIconTheme = productIconTheme;
			theme._onProductIconThemeChange.fire(productIconTheme);
		};
		const defaultTheme = theme.getProductIconTheme();
		const customTheme = { getIcon: (icon: { id: string }) => [current, searched].includes(icon.id) ? { fontCharacter: '\\ea60' } : undefined };
		switchTheme(customTheme);
		mount();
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
		const { mount, expand, query, queryAll } = setup({ appearance: { icon: 'add-compact', color: undefined } });
		mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		const excluded = ['add-compact', 'add-small', 'terminal-decoration-mark'];
		const results = ['', ...excluded].map(value => {
			type(input, value);
			return queryAll('[role="option"]').map(option => option.ariaLabel).filter(id => id !== null && excluded.includes(id));
		});
		assert.deepStrictEqual(results, [[], [], [], []]);
	});

	test('accessible view preserves the embedded control and search, then returns focus without closing', async () => {
		const { mount, expand, query, providers, patches, summaries } = setup();
		const embedded = mount();
		expand('icon');
		const input = query<HTMLInputElement>('.icon-select-input-container input')!;
		type(input, 'rock');
		input.focus();
		press(input, 'F2', 113, { altKey: true });
		const shown = { connected: embedded.domNode.isConnected, closes: summaries.length, content: providers[0].provideContent() };
		providers[0].onClose();
		await Promise.resolve();
		const returned = { sameInput: query('.icon-select-input-container input') === input, value: input.value, focused: dom.getActiveElement() === input };
		embedded.dispose();
		providers[0].dispose();
		assert.deepStrictEqual({ shown, returned, patches, closes: summaries.length }, {
			shown: { connected: true, closes: 0, content: 'Color: Default\nIcon: Default' },
			returned: { sameInput: true, value: 'rock', focused: true }, patches: [], closes: 1,
		});
	});

	test('help preserves an unapplied hex draft and normal blur applies it after returning', async () => {
		const { mount, expand, query, target, providers, patches } = setup({ appearance: { icon: undefined, color: '#123456' } });
		mount();
		expand('color');
		press(query('.appearance-hex-header')!, 'Enter', 13);
		const input = query<HTMLInputElement>('.appearance-hex-input')!;
		type(input, '#abcdef');
		press(input, 'F1', 112, { altKey: true });
		const whileShown = { patches: [...patches], value: input.value, editing: query('.appearance-color-editor')!.classList.contains('editing') };
		providers[0].onClose();
		await Promise.resolve();
		const returned = { value: input.value, focused: dom.getActiveElement() === input };
		target.focus();
		input.dispatchEvent(new FocusEvent('blur'));
		assert.deepStrictEqual({ whileShown, returned, patches }, {
			whileShown: { patches: [], value: '#abcdef', editing: true }, returned: { value: '#abcdef', focused: true }, patches: [{ color: '#abcdef' }],
		});
	});

	test('disposing an embedded form while help is open cannot resurrect it or steal focus', async () => {
		const { mount, query, target, providers, summaries } = setup();
		const embedded = mount();
		const more = query('.appearance-custom-color')!;
		more.focus();
		press(more, 'F1', 112, { altKey: true });
		embedded.dispose();
		providers[0].onClose();
		await Promise.resolve();
		assert.deepStrictEqual({ connected: embedded.domNode.isConnected, focused: dom.getActiveElement() === target, closes: summaries.length }, {
			connected: false, focused: true, closes: 1,
		});
	});

	test('help and accessible view use the user keybindings and describe the form, not a menu', () => {
		const { mount, query, providers, keybindings } = setup();
		mount();
		keybindings.delete('alt+F1');
		keybindings.set('shift+alt+F1', 'editor.action.accessibilityHelp');
		const more = query('.appearance-custom-color')!;
		more.focus();
		const unbound = press(more, 'F1', 112, { altKey: true });
		const help = press(more, 'F1', 112, { altKey: true, shiftKey: true });
		const content = providers[0].provideContent();
		more.focus();
		press(more, 'F2', 113, { altKey: true });
		assert.deepStrictEqual({
			unboundPrevented: unbound.defaultPrevented, helpPrevented: help.defaultPrevented,
			types: providers.map(provider => provider.options.type),
			form: content.includes('Use Tab to move through the form'), menu: content.includes('menu'),
		}, { unboundPrevented: false, helpPrevented: true, types: [AccessibleViewType.Help, AccessibleViewType.View], form: true, menu: false });
	});

	test('replacing and disposing embedded controls reports each close once without clearing the replacement', () => {
		const { mount, summaries } = setup();
		const first = mount();
		const second = mount();
		first.dispose();
		const replaced = { firstConnected: first.domNode.isConnected, secondConnected: second.domNode.isConnected, closes: summaries.length };
		second.dispose();
		second.dispose();
		assert.deepStrictEqual({ replaced, finalCloses: summaries.length }, {
			replaced: { firstConnected: false, secondConnected: true, closes: 1 }, finalCloses: 2,
		});
	});

	test('mixed values stay unselected until the host synchronizes a draft', () => {
		const { mount, query, swatches, patches } = setup({ appearance: { icon: mixedAppearanceValue, color: mixedAppearanceValue } });
		const embedded = mount();
		const initial = { checked: checked(swatches()), description: query('.appearance-swatches [role="radiogroup"]')?.getAttribute('aria-description') };
		embedded.update({ icon: 'bell', color: 'terminal.ansiRed' });
		assert.deepStrictEqual({ initial, synced: checked(swatches()), icon: query('[aria-current="true"]')?.ariaLabel, patches }, {
			initial: { checked: [], description: 'The selected items use different colors.' }, synced: [1], icon: 'bell', patches: [],
		});
	});
});
