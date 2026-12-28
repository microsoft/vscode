/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener, append, EventType, isHTMLElement } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IQuickInputHideEvent, IQuickInputService, IQuickWidget, QuickInputHideReason } from '../../../../../platform/quickinput/common/quickInput.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { getIconRegistry, IconContribution } from '../../../../../platform/theme/common/iconRegistry.js';
import { TerminalIconPicker } from '../../../../contrib/terminal/browser/terminalIconPicker.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ProductIconThemeData } from '../../../themes/browser/productIconThemeData.js';
import { getPickableIcons, IconPicker, resolvePickableIcon } from '../../browser/iconPicker.js';
import { WorkbenchIconSelectBox } from '../../browser/iconSelectBox.js';
import { DEFAULT_ICON } from '../../common/userDataProfileIcons.js';
import '../../../../../platform/quickinput/browser/media/quickInput.css';

suite('Shared IconPicker', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const host = append(mainWindow.document.body, $('div'));
		host.style.width = '600px';
		disposables.add(toDisposable(() => host.remove()));
		const hidden = disposables.add(new Emitter<IQuickInputHideEvent>());
		let grid: HTMLElement | undefined;
		let disposed = false;
		const quickWidget = upcastPartial<IQuickWidget>({
			onDidHide: hidden.event,
			buttons: [],
			show() {
				if (isHTMLElement(this.widget)) {
					grid = append(host, this.widget);
				}
			},
			hide() {
				hidden.fire({ reason: QuickInputHideReason.Gesture });
			},
			dispose() {
				disposed = true;
				grid?.remove();
				hidden.fire({ reason: QuickInputHideReason.Other });
			},
		});
		instantiationService.stub(IQuickInputService, 'createQuickWidget', () => quickWidget);
		const picker = disposables.add(instantiationService.createInstance(IconPicker));
		return { picker, host, hidden, quickWidget, grid: () => grid!, reset: () => grid!.querySelector<HTMLElement>('[aria-label="Reset to Default"]')!, disposed: () => disposed };
	}

	test('the picker offers the icons registered when it opens, without blank, aliases or icons of other icons', async () => {
		const registry = getIconRegistry();
		disposables.add(toDisposable(() => ['test-pickable-glyph', 'test-pickable-alias', 'test-pickable-reference'].forEach(id => registry.deregisterIcon(id))));
		registry.registerIcon('test-pickable-glyph', { fontCharacter: '\\f8ff' });
		registry.registerIcon('test-pickable-alias', { fontCharacter: '\\f8ff' });
		registry.registerIcon('test-pickable-reference', Codicon.rocket);
		const harness = setup();
		const result = harness.picker.pickIcons();
		const ids = new Set([...harness.grid().querySelectorAll<HTMLElement>('.icon-container')].map(icon => icon.title));
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		await result;
		assert.deepStrictEqual(['blank', 'rocket', 'test-pickable-glyph', 'test-pickable-alias', 'test-pickable-reference'].map(id => ids.has(id)), [false, true, true, false, false]);
	});

	test('excludes small and compact codicon variants and their aliases while keeping standard icons', () => {
		const icons = [
			'add', 'add-small', 'add-compact',
			'arrow-down', 'arrow-small-down',
			'circle-filled', 'circle-filled-compact', 'circle-small-filled', 'circle-small-filled-compact',
			'debug-stackframe-dot', 'terminal-decoration-mark',
			'close', 'close-small',
			'layout-density-compact',
		];
		assert.deepStrictEqual(
			getPickableIcons().map(icon => icon.id).filter(id => icons.includes(id)).sort(),
			['add', 'arrow-down', 'circle-filled', 'close', 'layout-density-compact'],
		);
	});

	test('keeps custom font icons even when their name or codepoint matches a variant', () => {
		const registry = getIconRegistry();
		const smallLogoId = 'test-small-logo';
		const compactLogoId = 'test-compact-logo';
		const font = { id: 'test-picker-font', definition: { src: [] } };
		disposables.add(toDisposable(() => [smallLogoId, compactLogoId].forEach(id => registry.deregisterIcon(id))));
		registry.registerIcon(smallLogoId, { font, fontCharacter: '\\ea60' });
		registry.registerIcon(compactLogoId, { font, fontCharacter: '\\ec9f' });
		const expected = ['add', compactLogoId, smallLogoId];
		assert.deepStrictEqual(getPickableIcons().map(icon => icon.id).filter(id => expected.includes(id)).sort(), expected);
	});

	test('exact lookup honors a themed glyph when the fallback is excluded or unavailable', () => {
		const registry = getIconRegistry();
		const alias = registry.registerIcon('test-picker-compact-reference', Codicon.addCompact);
		const indirect = registry.registerIcon('test-picker-indirect-reference', alias);
		const missingFallback = registry.registerIcon('test-picker-missing-reference', { id: 'test-picker-unregistered' });
		const cyclic = registry.registerIcon('test-picker-cycle', { id: 'test-picker-cycle' });
		disposables.add(toDisposable(() => [indirect, alias, missingFallback, cyclic].forEach(icon => registry.deregisterIcon(icon.id))));
		const theme = ProductIconThemeData.createUnloadedTheme('test-picker');
		for (const icon of [indirect, missingFallback, Codicon.addCompact]) {
			theme.iconThemeDocument.iconDefinitions.set(icon.id, { fontCharacter: '\\ea60' });
		}
		const excludedDefinition = IconContribution.getDefinition(registry.getIcon(Codicon.addSmall.id)!, registry)!;
		theme.iconThemeDocument.iconDefinitions.set(Codicon.add.id, excludedDefinition);
		assert.deepStrictEqual([
			resolvePickableIcon(indirect.id)?.id,
			resolvePickableIcon(indirect.id, theme)?.id,
			resolvePickableIcon(missingFallback.id)?.id,
			resolvePickableIcon(missingFallback.id, theme)?.id,
			resolvePickableIcon(cyclic.id, theme)?.id,
			resolvePickableIcon(Codicon.addCompact.id, theme)?.id,
			resolvePickableIcon(Codicon.add.id, theme)?.id,
		], [undefined, indirect.id, undefined, missingFallback.id, undefined, undefined, undefined]);
	});

	test('terminal and session consumers share the original icon picker implementation', () => {
		assert.strictEqual(TerminalIconPicker, IconPicker);
	});

	for (const action of ['select', 'reset', 'cancel']) {
		test(`QuickWidget supports ${action} entirely inside the icon-select UI`, async () => {
			const harness = setup();
			const result = harness.picker.pickIcons();
			assert.deepStrictEqual({
				title: harness.quickWidget.title,
				buttons: harness.quickWidget.buttons,
				reset: harness.reset().getAttribute('role'),
				embeddedLists: harness.grid().querySelectorAll('.quick-input-list').length,
			}, {
				title: 'Change icon',
				buttons: [],
				reset: 'button',
				embeddedLists: 0,
			});
			if (action === 'cancel') {
				harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
			} else if (action === 'reset') {
				harness.reset().click();
			} else {
				harness.grid().querySelector<HTMLElement>('.icon-container[title="rocket"]')!.click();
			}
			harness.hidden.fire({ reason: QuickInputHideReason.Other });
			const selected = await result;
			assert.deepStrictEqual({ selected: selected ? { id: selected.id } : selected, disposed: harness.disposed() }, {
				selected: action === 'cancel' ? undefined : action === 'reset' ? null : { id: 'rocket' },
				disposed: true,
			});
		});
	}

	test('Enter in the icon grid selects an icon rather than resetting', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		harness.grid().querySelector<HTMLInputElement>('input')!.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const selected = await result;
		assert.strictEqual(selected?.id !== undefined, true);
	});

	test('accepting an empty icon search neither resets nor throws', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		const input = harness.grid().querySelector<HTMLInputElement>('input')!;
		input.value = 'no matching icon';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		assert.strictEqual(await result, undefined);
	});

	test('searches names, aliases, tags, categories, and descriptions for deduplicated codicons', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		const input = harness.grid().querySelector<HTMLInputElement>('input')!;
		for (const value of ['add', 'repo-create', 'COMBINE', 'action', 'create new item']) {
			input.value = value;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			assert.ok(harness.grid().querySelector('[role="option"][aria-label="add"]'), `Missing add for ${value}`);
		}
		input.value = 'repo-create';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		assert.strictEqual((await result)?.id, 'add');
	});

	for (const [key, keyCode] of [['Enter', 13], [' ', 32], ['Escape', 27]] as const) {
		test(`${key} on the reset action does not select the active icon`, async () => {
			const harness = setup();
			const result = harness.picker.pickIcons();
			const reset = harness.reset();
			reset.focus();
			// The test window may lack OS focus, where focus() fires no focus event; the action bar needs one to know which action Enter and Space run
			reset.dispatchEvent(new mainWindow.FocusEvent('focus'));
			reset.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
			reset.dispatchEvent(new mainWindow.KeyboardEvent('keyup', { key, keyCode, bubbles: true }));
			assert.strictEqual(await result, key === 'Escape' ? undefined : null);
		});
	}

	test('reset isolates grid navigation without swallowing workbench shortcuts', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		const reset = harness.reset();
		const selectedIcon = harness.grid().querySelector('.icon-container.focused')!;
		const bubbled: string[] = [];
		disposables.add(addDisposableListener(harness.host, EventType.KEY_DOWN, event => bubbled.push(event.key)));
		reset.focus();
		for (const event of [
			{ key: 'F1', keyCode: 112 },
			{ key: 'P', keyCode: 80, ctrlKey: true, shiftKey: true },
			{ key: 'Escape', keyCode: 27, shiftKey: true },
			{ key: 'ArrowDown', keyCode: 40, ctrlKey: true },
			{ key: 'Tab', keyCode: 9 },
			{ key: 'ArrowUp', keyCode: 38 },
			{ key: 'ArrowDown', keyCode: 40 },
			{ key: 'ArrowLeft', keyCode: 37 },
			{ key: 'ArrowRight', keyCode: 39 },
			{ key: 'Home', keyCode: 36 },
			{ key: 'End', keyCode: 35 },
		]) {
			reset.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { ...event, bubbles: true, cancelable: true }));
		}
		assert.deepStrictEqual({
			bubbled,
			resetFocused: mainWindow.document.activeElement === reset,
			iconUnchanged: harness.grid().querySelector('.icon-container.focused') === selectedIcon,
		}, { bubbled: ['F1', 'P', 'Escape', 'ArrowDown', 'Tab'], resetFocused: true, iconUnchanged: true });
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		await result;
	});

	test('reset follows the search input on its row, so nothing but icons renders below the search', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		const search = harness.grid().querySelector<HTMLElement>('.monaco-inputbox')!.getBoundingClientRect();
		const reset = harness.reset().getBoundingClientRect();
		const icons = harness.grid().querySelector<HTMLElement>('[role="listbox"]')!;
		const tabOrder = [...harness.grid().querySelectorAll<HTMLElement>('input, [tabindex="0"]')].map(element => element.tagName === 'INPUT' ? 'search' : element === icons ? 'icons' : element.ariaLabel);
		assert.deepStrictEqual({
			tabOrder,
			sameRow: reset.top >= search.top && reset.bottom <= search.bottom,
			afterSearch: reset.left >= search.right,
			aboveIcons: reset.bottom <= icons.getBoundingClientRect().top,
			text: harness.grid().textContent,
		}, { tabOrder: ['search', 'Reset to Default', 'icons'], sameRow: true, afterSearch: true, aboveIcons: true, text: '' });
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		await result;
	});

	test('other icon-select consumers do not acquire a reset action', () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const box = disposables.add(instantiationService.createInstance(WorkbenchIconSelectBox, {
			icons: [Codicon.rocket],
			inputBoxStyles: defaultInputBoxStyles,
		}));
		assert.strictEqual(box.domNode.querySelector('[aria-label="Reset to Default"]'), null);
	});

	test('workbench icon selectors search codicon metadata and keep non-codicon names searchable', () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const box = disposables.add(instantiationService.createInstance(WorkbenchIconSelectBox, {
			icons: [Codicon.add, { id: 'custom-icon' }],
			inputBoxStyles: defaultInputBoxStyles,
		}));
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		const results: string[][] = [];
		for (const value of ['repo-create', 'combine', 'custom-icon', 'no matching icon']) {
			input.value = value;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			results.push([...box.domNode.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.ariaLabel!));
		}
		assert.deepStrictEqual(results, [['add'], ['add'], ['custom-icon'], []]);
	});

	test('searches metadata through registered icon aliases', () => {
		const registry = getIconRegistry();
		const alias = registry.registerIcon('test-profile-icon-alias', DEFAULT_ICON);
		disposables.add(toDisposable(() => registry.deregisterIcon(alias.id)));
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const box = disposables.add(instantiationService.createInstance(WorkbenchIconSelectBox, {
			icons: [DEFAULT_ICON, alias, { id: 'custom-icon' }],
			inputBoxStyles: defaultInputBoxStyles,
		}));
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		const results: string[][] = [];
		for (const value of ['preferences', 'gear', 'custom-icon', 'no matching icon']) {
			input.value = value;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			results.push([...box.domNode.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.ariaLabel!));
		}
		assert.deepStrictEqual(results, [
			[DEFAULT_ICON.id, alias.id],
			[DEFAULT_ICON.id, alias.id],
			['custom-icon'],
			[],
		]);
	});

	test('search updates do not repeatedly grow the custom picker', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		const input = harness.grid().querySelector<HTMLInputElement>('input')!;
		const heights = [harness.grid().clientHeight];
		for (const value of ['rocket', '', 'no matching icon', '']) {
			input.value = value;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			heights.push(harness.grid().clientHeight);
		}
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		await result;
		assert.deepStrictEqual(heights, heights.map(() => heights[0]));
	});

	test('the grid fills the standard picker width on open, shrink, and grow', async () => {
		const harness = setup();
		const result = harness.picker.pickIcons();
		const widths = [harness.grid().clientWidth];
		for (const width of [280, 720]) {
			harness.host.style.width = `${width}px`;
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
			widths.push(harness.grid().clientWidth);
		}
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		await result;
		assert.deepStrictEqual(widths, [600, 280, 720]);
	});

	test('the quick input frame takes the overlay corner radius only while the picker is open', async () => {
		const harness = setup();
		harness.host.style.setProperty('--vscode-cornerRadius-large', '8px');
		harness.host.style.setProperty('--vscode-cornerRadius-xLarge', '12px');
		const frame = append(harness.host, $('.quick-input-widget'));
		const radius = () => mainWindow.getComputedStyle(frame).borderTopLeftRadius;
		const result = harness.picker.pickIcons();
		const open = radius();
		harness.hidden.fire({ reason: QuickInputHideReason.Gesture });
		await result;
		assert.deepStrictEqual({ open, closed: radius() }, { open: '8px', closed: '12px' });
	});
});
