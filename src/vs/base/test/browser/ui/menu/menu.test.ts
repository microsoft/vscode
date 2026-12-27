/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $, append, Dimension, EventType, getWindow, ModifierKeyEmitter } from '../../../../browser/dom.js';
import { getMenuWidgetCSS, IMenuContentDelegate, layoutMenuContentAround, Menu, MenuContentAction, unthemedMenuStyles } from '../../../../browser/ui/menu/menu.js';
import { Action, ActionRunner, IAction, Separator, SubmenuAction, toAction } from '../../../../common/actions.js';
import { Codicon } from '../../../../common/codicons.js';
import { getCodiconFontCharacters } from '../../../../common/codiconsUtil.js';
import { ThemeIcon } from '../../../../common/themables.js';
import { EventType as TouchEventType } from '../../../../browser/touch.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../common/lifecycle.js';
import { isLinux, isWindows } from '../../../../common/platform.js';
import { ResolvedKeybinding } from '../../../../common/keybindings.js';
import { upcastPartial } from '../../../common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';
import { mainWindow } from '../../../../browser/window.js';


/**
 * Replaces `navigator.windowControlsOverlay` on the given window so the real
 * browser helpers observe a controlled overlay. Restores the original on dispose.
 */
function stubWindowControlsOverlay(targetWindow: Window, stub: { readonly visible: boolean; getTitlebarAreaRect(): DOMRect }): IDisposable {
	const navigator = targetWindow.navigator as Navigator & { windowControlsOverlay?: unknown };
	const original = Object.getOwnPropertyDescriptor(navigator, 'windowControlsOverlay');
	Object.defineProperty(navigator, 'windowControlsOverlay', { configurable: true, get: () => stub });
	return toDisposable(() => {
		if (original) {
			Object.defineProperty(navigator, 'windowControlsOverlay', original);
		} else {
			delete navigator.windowControlsOverlay;
		}
	});
}

suite('Menu', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		sinon.restore();
		ModifierKeyEmitter.getInstance().resetKeyStatus();
	});

	test('custom content keeps text editing, Tab and pointer activity inside the menu boundary', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const runs: string[] = [];
		let input: HTMLInputElement;
		let contentDisposed = 0;
		const action = disposables.add(new MenuContentAction('customize', 'Customize...', container => {
			input = append(container, $('input'));
			return { focus: () => input.focus(), dispose: () => { contentDisposed++; input.remove(); } };
		}, async () => { runs.push('fallback'); }));
		const menu = disposables.add(new Menu(host, [action, toAction({ id: 'plain', label: '&Plain', run: () => runs.push('plain') })], { enableMnemonics: true }, unthemedMenuStyles));
		let blurred = false;
		disposables.add(menu.onDidBlur(() => blurred = true));
		menu.trigger(0);
		await clock.tickAsync(100);
		const inputElement = input!;
		const prevented = [['ArrowLeft', 37], ['Home', 36], ['p', 80], [' ', 32], ['Tab', 9]].map(([key, keyCode]) => {
			const event = new KeyboardEvent(EventType.KEY_DOWN, { key: String(key), keyCode: Number(keyCode), bubbles: true, cancelable: true });
			inputElement.dispatchEvent(event);
			return event.defaultPrevented;
		});
		key(inputElement, EventType.KEY_UP, ' ', 32);
		inputElement.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 2 }));
		inputElement.dispatchEvent(new MouseEvent(EventType.MOUSE_UP, { bubbles: true }));
		await clock.tickAsync(1);
		const retainedFocus = document.activeElement === inputElement;
		const row = host.querySelector<HTMLElement>('.action-menu-item')!;
		const label = row.textContent;
		inputElement.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
		await clock.tickAsync(1);
		assert.deepStrictEqual({ prevented, retainedFocus, blurred, runs, label, contentDisposed, returned: document.activeElement === row, expanded: row.getAttribute('aria-expanded'), remaining: host.querySelector('.monaco-menu-content') }, {
			prevented: [false, false, false, false, false], retainedFocus: true, blurred: false, runs: [], label: 'Customize...', contentDisposed: 1, returned: true, expanded: 'false', remaining: null,
		});
		await action.run();
		assert.deepStrictEqual({ nativeLabel: action.label, runs }, { nativeLabel: 'Customize...', runs: ['fallback'] });
	});

	test('custom content can close the full stack from a nested menu', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		let delegate: IMenuContentDelegate;
		let disposed = 0;
		const content = disposables.add(new MenuContentAction('customize', 'Customize...', (container, host) => {
			delegate = host;
			const input = append(container, $('input'));
			return { focus: () => input.focus(), dispose: () => { disposed++; input.remove(); } };
		}, async () => { }));
		const menu = disposables.add(new Menu(host, [new SubmenuAction('outer', 'Outer', [content])], {}, unthemedMenuStyles));
		let cancelled = 0;
		disposables.add(menu.onDidCancel(() => { cancelled++; menu.dispose(); }));
		menu.trigger(0);
		const row = host.querySelector<HTMLElement>('.monaco-submenu .action-menu-item')!;
		row.dispatchEvent(new KeyboardEvent(EventType.KEY_UP, { key: 'ArrowRight', keyCode: 39, bubbles: true }));
		delegate!.closeAll();
		assert.deepStrictEqual({ cancelled, disposed, remaining: host.querySelector('.monaco-menu-content') }, { cancelled: 1, disposed: 1, remaining: null });
	});

	test('disabled custom content cannot open and enabled content reopens with a fresh lifetime', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		let rendered = 0;
		let disposed = 0;
		let delegate: IMenuContentDelegate;
		const action = disposables.add(new MenuContentAction('customize', 'Customize...', (container, host) => {
			delegate = host;
			rendered++;
			const input = append(container, $('input'));
			return { focus: () => input.focus(), dispose: () => { disposed++; input.remove(); } };
		}, async () => { }));
		action.enabled = false;
		const menu = disposables.add(new Menu(host, [action], {}, unthemedMenuStyles));
		menu.trigger(0);
		const disabledRendered = rendered;
		action.enabled = true;
		menu.trigger(0);
		delegate!.close();
		menu.trigger(0);
		menu.dispose();
		assert.deepStrictEqual({ disabledRendered, rendered, disposed }, { disabledRendered: 0, rendered: 2, disposed: 2 });
	});

	/** A menu with Change Icon and Change Color content items, like the appearance menu, and a plain action. */
	function createContentMenu(host: HTMLElement, size = { width: 200, height: 120 }) {
		const runs: string[] = [];
		const chosen: string[] = [];
		const state = { rendered: [] as string[], disposed: [] as string[], panel: undefined as HTMLElement | undefined, input: undefined as HTMLInputElement | undefined, choice: undefined as HTMLButtonElement | undefined };
		const create = (id: string, label: string) => disposables.add(new MenuContentAction(id, label, container => {
			state.rendered.push(id);
			const panel = state.panel = append(container, $(`div.panel.${id}`, { tabindex: '-1' }));
			panel.style.width = `${size.width}px`;
			panel.style.height = `${size.height}px`;
			const choice = state.choice = append(panel, $<HTMLButtonElement>('button', { type: 'button' }, `${id} choice`));
			choice.addEventListener('click', () => chosen.push(id));
			const input = state.input = append(panel, $('input'));
			return {
				focus: selectFirst => (selectFirst === false ? panel : input).focus(),
				retainOnWindowBlur: () => document.activeElement === input,
				dispose: () => { state.disposed.push(id); panel.remove(); },
			};
		}, async () => { runs.push(`fallback ${id}`); }));
		const actions = [create('icon', 'Change Icon'), create('color', 'Change Color'), toAction({ id: 'plain', label: 'Plain', run: () => runs.push('plain') })];
		const menu = disposables.add(new Menu(host, actions, {}, unthemedMenuStyles));
		const rows = Array.from(host.querySelectorAll<HTMLElement>('.action-menu-item'));
		const content = () => host.querySelector<HTMLElement>('.monaco-menu-content');
		const open = () => content()?.querySelector('.panel')?.classList[1];
		return { menu, runs, chosen, state, rows, content, open };
	}

	function key(target: HTMLElement, type: string, key: string, keyCode: number): void {
		target.dispatchEvent(new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true }));
	}

	function hover(target: HTMLElement): void {
		target.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 2 }));
	}

	test('content items are plain submenu rows whose content stays open while it is used, and the other item opens on hover', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const { menu, runs, chosen, state, rows, content, open } = createContentMenu(host);
		let cancelled = 0;
		disposables.add(menu.onDidCancel(() => cancelled++));
		const firstLevel = rows.map(row => ({ label: row.textContent, popup: row.getAttribute('aria-haspopup'), role: row.getAttribute('role') }));
		menu.focus(0);

		hover(rows[1]);
		await clock.tickAsync(300);
		const hovered = open();
		// The pointer moves into the content and chooses there
		rows[1].parentElement!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		hover(state.panel!);
		state.choice!.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true }));
		state.choice!.dispatchEvent(new MouseEvent(EventType.MOUSE_UP, { bubbles: true }));
		state.choice!.click();
		await clock.tickAsync(1000);
		const afterChoice = { open: open(), chosen: [...chosen], cancelled, runs: [...runs] };

		// Back in the first menu, the pointer rests on the other item, which opens its content in place of the first
		hover(rows[0]);
		await clock.tickAsync(1000);
		const switched = { open: open(), rendered: [...state.rendered], disposed: [...state.disposed], cancelled };
		hover(state.panel!);
		state.choice!.click();
		await clock.tickAsync(1000);
		const afterSecondChoice = { open: open(), chosen: [...chosen], cancelled };

		key(state.panel!, EventType.KEY_DOWN, 'Escape', 27);
		const escaped = { open: !!content(), returned: document.activeElement === rows[0], expanded: rows[0].getAttribute('aria-expanded'), cancelled };
		key(rows[0], EventType.KEY_DOWN, 'Escape', 27);
		key(rows[0], EventType.KEY_UP, 'Escape', 27);
		assert.deepStrictEqual({ firstLevel, hovered, afterChoice, switched, afterSecondChoice, escaped, cancelled, runs }, {
			firstLevel: [
				{ label: 'Change Icon', popup: 'dialog', role: 'menuitem' },
				{ label: 'Change Color', popup: 'dialog', role: 'menuitem' },
				{ label: 'Plain', popup: null, role: 'menuitem' },
			],
			hovered: 'color',
			afterChoice: { open: 'color', chosen: ['color'], cancelled: 0, runs: [] },
			switched: { open: 'icon', rendered: ['color', 'icon'], disposed: ['color'], cancelled: 0 },
			afterSecondChoice: { open: 'icon', chosen: ['color', 'icon'], cancelled: 0 },
			escaped: { open: false, returned: true, expanded: 'false', cancelled: 0 },
			cancelled: 1,
			runs: [],
		});
	});

	test('content opens from the keyboard into its first control, keeps focus inside, and Escape returns to its item', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const { menu, runs, state, rows, content, open } = createContentMenu(host);
		menu.focus(1);
		key(rows[1], EventType.KEY_DOWN, 'ArrowRight', 39);
		key(rows[1], EventType.KEY_UP, 'ArrowRight', 39);
		const opened = { open: open(), focus: document.activeElement === state.input, retain: menu.retainOnWindowBlur() };
		state.choice!.click();
		const afterChoice = { open: open(), focusInside: content()!.contains(document.activeElement) };
		state.panel!.focus();
		const retainOutsideField = menu.retainOnWindowBlur();
		key(state.panel!, EventType.KEY_DOWN, 'Escape', 27);
		const escaped = { open: !!content(), returned: document.activeElement === rows[1] };
		key(rows[1], EventType.KEY_DOWN, 'ArrowUp', 38);
		key(rows[1], EventType.KEY_UP, 'ArrowUp', 38);
		const movedUp = document.activeElement === rows[0];
		key(rows[0], EventType.KEY_DOWN, 'Enter', 13);
		key(rows[0], EventType.KEY_UP, 'Enter', 13);
		assert.deepStrictEqual({ opened, afterChoice, retainOutsideField, escaped, movedUp, reopened: open(), runs }, {
			opened: { open: 'color', focus: true, retain: true }, afterChoice: { open: 'color', focusInside: true }, retainOutsideField: false,
			escaped: { open: false, returned: true }, movedUp: true, reopened: 'icon', runs: [],
		});
	});

	test('Space follows the platform menu convention for content items', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const { menu, runs, state, rows, open } = createContentMenu(host);
		menu.focus(0);
		key(rows[0], EventType.KEY_DOWN, ' ', 32);
		key(rows[0], EventType.KEY_UP, ' ', 32);
		assert.deepStrictEqual({ open: open(), focused: document.activeElement === (isWindows ? rows[0] : state.input), runs }, {
			open: isWindows ? undefined : 'icon',
			focused: true,
			runs: [],
		});
	});

	test('content closes shortly after the pointer leaves it for its menu, but not when opened from the keyboard', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const { menu, state, rows, content } = createContentMenu(host);
		let cancelled = 0;
		disposables.add(menu.onDidCancel(() => cancelled++));
		menu.focus(1);
		hover(rows[1]);
		await clock.tickAsync(300);
		rows[1].parentElement!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_ENTER));
		hover(state.panel!);
		state.input!.focus();

		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		await clock.tickAsync(299);
		const withinGrace = !!content();
		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_ENTER));
		await clock.tickAsync(1000);
		const reentered = !!content();
		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		await clock.tickAsync(300);
		// Only the content closes; the first menu stays open with its item focused
		const left = { open: !!content(), returned: document.activeElement === rows[1], expanded: rows[1].getAttribute('aria-expanded'), cancelled };

		key(rows[1], EventType.KEY_DOWN, 'ArrowRight', 39);
		key(rows[1], EventType.KEY_UP, 'ArrowRight', 39);
		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		await clock.tickAsync(1000);
		assert.deepStrictEqual({ withinGrace, reentered, left, keyboard: { open: !!content(), focus: document.activeElement === state.input } }, {
			withinGrace: true, reentered: true, left: { open: false, returned: true, expanded: 'false', cancelled: 0 }, keyboard: { open: true, focus: true },
		});
	});

	test('content stays open with its field focused while the pointer is outside the window, as over an emoji picker', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const { menu, state, rows, content } = createContentMenu(host);
		menu.focus(1);
		hover(rows[1]);
		await clock.tickAsync(300);
		rows[1].parentElement!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_ENTER));
		hover(state.panel!);
		state.input!.focus();
		const leaveWindow = (target: HTMLElement) => target.dispatchEvent(new MouseEvent(EventType.MOUSE_OUT, { bubbles: true, relatedTarget: null }));

		leaveWindow(state.panel!);
		content()!.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE));
		await clock.tickAsync(1000);
		const fromContent = { open: !!content(), focus: document.activeElement === state.input };
		// The pointer can also cross the first menu on its way out of the window
		leaveWindow(rows[0]);
		await clock.tickAsync(1000);
		const fromMenu = { open: !!content(), focus: document.activeElement === state.input };
		// Back in the window away from the content, it closes as when the pointer leaves it for its menu
		host.dispatchEvent(new MouseEvent(EventType.MOUSE_OVER, { bubbles: true, relatedTarget: null }));
		await clock.tickAsync(300);
		assert.deepStrictEqual({ fromContent, fromMenu, back: { open: !!content(), returned: document.activeElement === rows[1] } }, {
			fromContent: { open: true, focus: true }, fromMenu: { open: true, focus: true }, back: { open: false, returned: true },
		});
	});

	for (const nearRightEdge of [false, true]) {
		test(`content is placed next to its row inside a transformed, offset menu${nearRightEdge ? ' and flips at the window edge' : ''}`, () => {
			const frame = append(document.body, $('div'));
			disposables.add(toDisposable(() => frame.remove()));
			// A transform makes the frame the containing block of fixed descendants, as frosted glass menus do
			frame.style.cssText = `position: fixed; top: 90px; left: ${nearRightEdge ? mainWindow.innerWidth - 260 : 120}px; width: 240px; transform: translateZ(0);`;
			const { menu, rows: [row], content } = createContentMenu(frame);
			menu.trigger(0);
			const rowBox = row.getBoundingClientRect();
			const box = content()!.getBoundingClientRect();
			assert.deepStrictEqual({
				side: nearRightEdge ? box.right <= rowBox.left + 1 : box.left >= rowBox.right - 1,
				aligned: Math.abs(box.top - rowBox.top) <= 12,
				inWindow: box.left >= 0 && box.right <= mainWindow.innerWidth,
			}, { side: true, aligned: true, inWindow: true });
		});
	}

	test('rich content with room beside its row keeps the side placement at full size', () => {
		const frame = append(document.body, $('div'));
		disposables.add(toDisposable(() => frame.remove()));
		// The menu position seen in the native window, with the window's room to its right
		frame.style.cssText = 'position: fixed; top: 150px; left: 51px; width: 272px;';
		const { menu, rows: [row], content } = createContentMenu(frame, { width: 290, height: 325 });
		menu.trigger(0);
		const rowBox = row.getBoundingClientRect();
		const container = content()!;
		const box = container.getBoundingClientRect();
		assert.deepStrictEqual({
			roomy: mainWindow.innerWidth >= rowBox.right + box.width && mainWindow.innerHeight >= rowBox.top + box.height,
			beside: box.left >= rowBox.right - 1,
			aligned: Math.abs(box.top - rowBox.top) <= 12,
			fullSize: box.width >= 290 && box.height >= 325,
			scrolls: container.style.overflow !== '' || container.scrollHeight > container.clientHeight,
		}, { roomy: true, beside: true, aligned: true, fullSize: true, scrolls: false });
	});

	test('content with no room beside its row opens below or above it, scrolling only when it cannot fit whole', () => {
		const place = (window: [number, number], row: [number, number, number, number]) => layoutMenuContentAround(new Dimension(...window), new Dimension(290, 325), { left: row[0], top: row[1], width: row[2], height: row[3] });
		assert.deepStrictEqual({
			// A 587x554 window with the menu at x51: neither side has 290px
			constrainedFirstRow: place([587, 554], [51, 226, 272, 32]),
			constrainedSecondRow: place([587, 554], [51, 268, 272, 32]),
			fitsBelow: place([587, 800], [51, 226, 272, 32]),
			narrowerThanContent: place([250, 600], [0, 100, 240, 32]),
			tooSmall: place([320, 200], [51, 80, 272, 32]),
		}, {
			constrainedFirstRow: { top: 258, left: 51, maxWidth: undefined, maxHeight: 296 },
			constrainedSecondRow: { top: 0, left: 51, maxWidth: undefined, maxHeight: 268 },
			fitsBelow: { top: 258, left: 51, maxWidth: undefined },
			narrowerThanContent: { top: 132, left: 0, maxWidth: 250 },
			tooSmall: { top: 0, left: 33, maxWidth: undefined, maxHeight: 200 },
		});
	});

	for (const tall of [false, true]) {
		test(`content wider than the space on either side keeps its row visible${tall ? ' and scrolls when taller than the space below' : ''}`, () => {
			const frame = append(document.body, $('div'));
			disposables.add(toDisposable(() => frame.remove()));
			frame.style.cssText = 'position: fixed; top: 90px; left: 100px; width: 240px;';
			const { menu, rows: [row], content } = createContentMenu(frame, { width: mainWindow.innerWidth - 120, height: tall ? mainWindow.innerHeight : 120 });
			menu.trigger(0);
			const rowBox = row.getBoundingClientRect();
			const container = content()!;
			const box = container.getBoundingClientRect();
			assert.deepStrictEqual({
				belowRow: box.top >= rowBox.bottom - 1,
				inWindow: box.left >= 0 && box.right <= mainWindow.innerWidth + 1 && box.bottom <= mainWindow.innerHeight + 1,
				scrolls: container.scrollHeight > container.clientHeight,
			}, { belowRow: true, inWindow: true, scrolls: tall });
		});
	}

	test('content that sizes itself in layout opens beside a row near the bottom of the window at its final size', () => {
		const frame = append(document.body, $('div'));
		disposables.add(toDisposable(() => frame.remove()));
		const height = Math.min(330, mainWindow.innerHeight - 40);
		frame.style.cssText = `position: fixed; top: ${mainWindow.innerHeight - 120}px; left: 100px; width: 240px;`;
		const action = disposables.add(new MenuContentAction('icon', 'Change Icon', container => {
			// Like an icon grid, the content is far taller than the window until layout sizes it
			const panel = append(container, $('div.panel', { tabindex: '-1' }));
			panel.style.cssText = `width: 200px; height: ${mainWindow.innerHeight + 1000}px;`;
			return { focus: () => panel.focus(), layout: () => { panel.style.height = `${height}px`; }, dispose: () => panel.remove() };
		}, async () => { }));
		const menu = disposables.add(new Menu(frame, [action, toAction({ id: 'plain', label: 'Plain', run: () => { } })], {}, unthemedMenuStyles));
		menu.trigger(0);
		const rowBox = frame.querySelector<HTMLElement>('.action-menu-item')!.getBoundingClientRect();
		const container = frame.querySelector<HTMLElement>('.monaco-menu-content')!;
		const box = container.getBoundingClientRect();
		assert.deepStrictEqual({
			beside: box.left >= rowBox.right - 1,
			overlapsRow: box.top < rowBox.bottom && box.bottom > rowBox.top,
			inWindow: box.top >= 0 && box.bottom <= mainWindow.innerHeight + 1,
			fullSize: box.height >= height,
			scrolls: container.style.overflow !== '',
		}, { beside: true, overlapsRow: true, inWindow: true, fullSize: true, scrolls: false });
	});

	test('content that grows while open stays where it is, moving only to fit the window, so the pointer stays over it', () => {
		const frame = append(document.body, $('div'));
		disposables.add(toDisposable(() => frame.remove()));
		frame.style.cssText = `position: fixed; top: ${mainWindow.innerHeight - 160}px; left: 100px; width: 240px;`;
		let delegate: IMenuContentDelegate;
		let panel: HTMLElement;
		const action = disposables.add(new MenuContentAction('appearance', 'Appearance', (container, host) => {
			delegate = host;
			panel = append(container, $('div.panel', { tabindex: '-1' }));
			panel.style.cssText = 'width: 200px; height: 60px;';
			return { focus: () => panel.focus(), dispose: () => panel.remove() };
		}, async () => { }));
		const menu = disposables.add(new Menu(frame, [action, toAction({ id: 'plain', label: 'Plain', run: () => { } })], {}, unthemedMenuStyles));
		menu.trigger(0);
		const container = frame.querySelector<HTMLElement>('.monaco-menu-content')!;
		const before = container.getBoundingClientRect();
		// Like More, near the bottom of the content, expanding a picker that no longer fits below
		const pointer = { x: before.left + 10, y: before.bottom - 5 };
		panel!.style.height = '260px';
		delegate!.layout!();
		const after = container.getBoundingClientRect();
		assert.deepStrictEqual({
			pointerInside: after.left <= pointer.x && pointer.x <= after.right && after.top <= pointer.y && pointer.y <= after.bottom,
			sameLeft: after.left === before.left,
			inWindow: after.top >= 0 && after.bottom <= mainWindow.innerHeight + 1,
			fullSize: after.height >= 260,
		}, { pointerInside: true, sameLeft: true, inWindow: true, fullSize: true });
	});

	test('a pointer heading for open content across sibling rows keeps it open, and resting on a sibling hands it the hover', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const frame = append(document.body, $('div'));
		disposables.add(toDisposable(() => frame.remove()));
		frame.style.cssText = `position: fixed; top: ${mainWindow.innerHeight - 180}px; left: 60px; width: 240px;`;
		let disposed = 0;
		let input: HTMLInputElement | undefined;
		const action = disposables.add(new MenuContentAction('icon', 'Change Icon', container => {
			const panel = append(container, $('div.panel', { tabindex: '-1' }));
			panel.style.cssText = 'width: 200px; height: 300px;';
			input = append(panel, $('input'));
			return { focus: () => panel.focus(), dispose: () => { disposed++; panel.remove(); } };
		}, async () => { }));
		const menu = disposables.add(new Menu(frame, [toAction({ id: 'first', label: 'First', run: () => { } }), toAction({ id: 'second', label: 'Second', run: () => { } }), action], {}, unthemedMenuStyles));
		const rows = Array.from(frame.querySelectorAll<HTMLElement>('.action-menu-item'));
		let hovered: Element | null = null;
		const move = async (x: number, y: number) => {
			const target = mainWindow.document.elementFromPoint(x, y);
			for (let left = hovered; left && left !== frame; left = left.parentElement) {
				if (!target || !left.contains(target)) {
					left.dispatchEvent(new MouseEvent(EventType.MOUSE_LEAVE, { clientX: x, clientY: y }));
				}
			}
			hovered = target;
			target?.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, clientX: x, clientY: y, movementX: 1 }));
			await clock.tickAsync(16);
		};
		const open = async () => {
			menu.trigger(2);
			const row = rows[2].getBoundingClientRect();
			await move(row.right - 30, row.top + row.height / 2);
			return row;
		};

		// Travel diagonally from the row to the search field in the content, across the rows above
		const row = await open();
		const goal = input!.getBoundingClientRect();
		const start = { x: row.right - 30, y: row.top + row.height / 2 };
		const end = { x: goal.left + 10, y: goal.top + goal.height / 2 };
		const crossed = new Set<string>();
		for (let step = 1; step <= 25; step++) {
			const x = start.x + (end.x - start.x) * step / 25;
			const y = start.y + (end.y - start.y) * step / 25;
			const hit = mainWindow.document.elementFromPoint(x, y)?.closest('.action-menu-item');
			if (hit && hit !== rows[2]) {
				crossed.add(hit.textContent ?? '');
			}
			await move(x, y);
		}
		await clock.tickAsync(1000);
		const travelled = { crossedSiblings: crossed.size > 0, open: !!frame.querySelector('.monaco-menu-content'), siblingFocused: rows.slice(0, 2).some(r => r === mainWindow.document.activeElement), disposed };

		// Resting on a sibling on the way hands it the hover and focus
		await move(start.x, start.y);
		const sibling = rows[1].getBoundingClientRect();
		await move(start.x + 10, sibling.top + sibling.height / 2);
		const heldWhileMoving = mainWindow.document.activeElement !== rows[1] && !!frame.querySelector('.monaco-menu-content');
		await clock.tickAsync(300);
		const restedFocus = mainWindow.document.activeElement === rows[1];
		assert.deepStrictEqual({ travelled, heldWhileMoving, restedFocus }, {
			travelled: { crossedSiblings: true, open: true, siblingFocused: false, disposed: 0 }, heldWhileMoving: true, restedFocus: true,
		});
	});

	for (const submenu of [false, true]) {
		for (const keyboard of [false, true]) {
			test(`selects alternatives at ${keyboard ? 'keyboard' : 'mouse'} activation time in a ${submenu ? 'submenu' : 'menu'}`, async () => {
				const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
				const host = append(document.body, $('div'));
				disposables.add(toDisposable(() => host.remove()));
				const context = { source: 'test' };
				const runs: unknown[] = [];
				const runner = disposables.add(new ActionRunner());
				disposables.add(runner.onWillRun(e => runs.push(e.action.id)));
				const alternative = toAction({ id: 'alternative', label: 'Alternative', run: (value: unknown) => runs.push(value) });
				const action = toAction({ id: 'primary', label: 'Primary', alt: alternative, run: (value: unknown) => runs.push(value) });
				const menu = disposables.add(new Menu(host, submenu ? [new SubmenuAction('submenu', 'Submenu', [action])] : [action], {
					context, actionRunner: runner
				}, unthemedMenuStyles));
				menu.focus(true);
				if (submenu) {
					menu.trigger(0);
				}
				await clock.tickAsync(100);
				const item = host.querySelector<HTMLElement>(submenu ? '.monaco-submenu .action-item' : '.action-item')!;

				for (const modifiers of [{}, { altKey: true }, { shiftKey: true }, { altKey: true, shiftKey: true }, {}]) {
					if (keyboard) {
						item.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { key: 'Enter', keyCode: 13, ...modifiers, bubbles: true }));
						item.dispatchEvent(new KeyboardEvent(EventType.KEY_UP, { key: 'Enter', keyCode: 13, ...modifiers, bubbles: true }));
					} else {
						item.dispatchEvent(new MouseEvent(EventType.MOUSE_UP, { ...modifiers, bubbles: true }));
					}
					await clock.tickAsync(1);
				}
				const shiftRuns = isWindows || isLinux ? ['alternative', context] : keyboard ? [] : ['primary', context];
				assert.deepStrictEqual(runs, ['primary', context, 'alternative', context, ...shiftRuns, 'alternative', context, 'primary', context]);
			});
		}
	}

	for (const modifier of ['Alt', 'Shift'] as const) {
		for (const submenu of [false, true]) {
			test(`${modifier} updates menu labels, mnemonics and state without hover in a ${submenu ? 'submenu' : 'menu'}`, () => {
				const window = getWindow(document.body);
				const modifiers = ModifierKeyEmitter.getInstance();
				modifiers.resetKeyStatus();
				const press = () => window.dispatchEvent(new KeyboardEvent('keydown', {
					key: modifier, keyCode: modifier === 'Alt' ? 18 : 16, altKey: modifier === 'Alt', shiftKey: modifier === 'Shift'
				}));
				const release = () => window.dispatchEvent(new KeyboardEvent('keyup', { key: modifier, keyCode: modifier === 'Alt' ? 18 : 16 }));
				const runs: string[] = [];
				const action = toAction({
					id: 'primary', label: '&Primary', class: 'primary-icon', checked: true, run: () => runs.push('primary'),
					alt: toAction({ id: 'alternative', label: '&Alternative', class: 'alternative-icon', run: () => runs.push('alternative') })
				});
				press();
				const host = append(document.body, $('div'));
				disposables.add(toDisposable(() => host.remove()));
				const menu = disposables.add(new Menu(host, submenu ? [new SubmenuAction('submenu', 'Submenu', [action, action])] : [action, action], {
					enableMnemonics: true,
					getKeyBinding: action => upcastPartial<ResolvedKeybinding>({ getLabel: () => `${action.id}-key` })
				}, unthemedMenuStyles));
				menu.focus(true);
				if (submenu) {
					menu.trigger(0);
				}
				const selector = submenu ? '.monaco-submenu .action-menu-item' : '.action-menu-item';
				const readItems = () => Array.from(host.querySelectorAll<HTMLElement>(selector), item => ({
					label: item.querySelector('.action-label')?.textContent,
					ariaLabel: item.querySelector('.action-label')?.getAttribute('aria-label'),
					mnemonic: item.getAttribute('aria-keyshortcuts'),
					keybinding: item.querySelector('.keybinding')?.textContent,
					role: item.getAttribute('role'),
					checked: item.getAttribute('aria-checked'),
					icons: Array.from(item.querySelector('.action-label')!.classList)
				}));
				const states = [readItems()];
				release();
				states.push(readItems());
				press();
				states.push(readItems());
				const useAlternative = modifier === 'Alt' || isWindows || isLinux;
				const primary = { label: 'Primary', ariaLabel: 'Primary', mnemonic: 'p', keybinding: 'primary-key', role: 'menuitemcheckbox', checked: 'true', icons: ['action-label'] };
				const alternative = { label: 'Alternative', ariaLabel: 'Alternative', mnemonic: 'a', keybinding: 'alternative-key', role: 'menuitem', checked: '', icons: ['action-label'] };
				const selected = useAlternative ? alternative : primary;
				assert.deepStrictEqual(states, [[selected, selected], [primary, primary], [selected, selected]]);

				const item = host.querySelector<HTMLElement>(selector)!;
				item.dispatchEvent(new KeyboardEvent('keydown', { key: useAlternative ? 'a' : 'p', bubbles: true }));
				item.dispatchEvent(new KeyboardEvent('keydown', { key: useAlternative ? 'a' : 'p', bubbles: true }));
				const mnemonicFocus = document.activeElement === host.querySelectorAll(selector)[1];
				item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, altKey: modifier === 'Alt', shiftKey: useAlternative && modifier === 'Shift', bubbles: true }));
				assert.deepStrictEqual({ runs, mnemonicFocus }, { runs: [useAlternative ? 'alternative' : 'primary'], mnemonicFocus: true });
			});
		}
	}

	test('disabled alternatives fall back to the primary action', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const runs: string[] = [];
		const action = toAction({
			id: 'primary', label: 'Primary', run: () => runs.push('primary'),
			alt: toAction({ id: 'alternative', label: 'Alternative', enabled: false, run: () => runs.push('alternative') })
		});
		disposables.add(new Menu(host, [action], {}, unthemedMenuStyles));
		await clock.tickAsync(100);
		host.querySelector<HTMLElement>('.action-item')!.dispatchEvent(new MouseEvent(EventType.MOUSE_UP, { altKey: true, bubbles: true }));
		await clock.tickAsync(1);
		assert.deepStrictEqual(runs, ['primary']);
	});

	test('renders group headers as labels that navigation, mnemonics and clicks skip', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const runs: string[] = [];
		const runner = disposables.add(new ActionRunner());
		disposables.add(runner.onWillRun(e => runs.push(e.action.id)));
		const groupTitles = new Map<IAction, string>();
		const action = (id: string, label: string, groupTitle?: string) => {
			const result = toAction({ id, label, run: () => { } });
			if (groupTitle) {
				groupTitles.set(result, groupTitle);
			}
			return result;
		};
		const menu = disposables.add(new Menu(host, [
			// The first group's title, from its first action
			action('open', '&Open', 'Recent'),
			new Separator(),
			// A separator with a label
			new Separator('Discover More'),
			action('create', '&Create'),
			new SubmenuAction('browse', '&Browse', [action('marketplace', 'Marketplace')]),
			// The header of an emptied group does not label the next group
			new Separator('Empty Group'),
			new Separator(),
			action('settings', '&Settings'),
			// A group title replaces the plain separator before its group
			new Separator(),
			action('help', '&Help', 'Support'),
			new Separator('Trailing'),
		], { actionRunner: runner, enableMnemonics: true, getGroupTitle: action => groupTitles.get(action) }, unthemedMenuStyles));
		await clock.tickAsync(100);

		const rowElements = Array.from(host.querySelectorAll<HTMLElement>('.actions-container > .action-item'));
		const rows = rowElements.map(row => {
			const header = row.querySelector('.menu-header-title');
			const line = row.querySelector<HTMLElement>('.action-label.separator');
			if (line) {
				return { header: header?.textContent, line: getWindow(row).getComputedStyle(line).display !== 'none', lineText: line.textContent, enabled: !row.classList.contains('disabled') };
			}
			const item = row.querySelector<HTMLElement>('.action-menu-item')!;
			const describedBy = item.getAttribute('aria-describedby');
			return {
				item: item.querySelector('.action-label')?.textContent,
				role: item.getAttribute('role'),
				position: `${item.getAttribute('aria-posinset')}/${item.getAttribute('aria-setsize')}`,
				describedBy: describedBy ? host.ownerDocument.getElementById(describedBy)?.textContent : undefined,
			};
		});

		const focused = () => rows[rowElements.findIndex((_, index) => menu.isFocused(index))];
		const press = (key: string, keyCode: number) => host.querySelector('.monaco-action-bar')!.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { key, keyCode, bubbles: true }));
		menu.focus(true);
		const navigation = [focused()];
		for (const [key, keyCode] of [['ArrowDown', 40], ['ArrowDown', 40], ['ArrowDown', 40], ['ArrowDown', 40], ['ArrowDown', 40], ['ArrowUp', 38]] as const) {
			press(key, keyCode);
			navigation.push(focused());
		}

		// The first letters of headers are not mnemonics
		press('r', 82);
		press('d', 68);
		for (const header of host.querySelectorAll('.menu-header')) {
			header.dispatchEvent(new MouseEvent(EventType.MOUSE_UP, { bubbles: true }));
			header.dispatchEvent(new MouseEvent(EventType.CLICK, { bubbles: true }));
		}
		await clock.tickAsync(1);
		const runsBeforeMnemonic = [...runs];
		press('c', 67);
		await clock.tickAsync(1);

		const open = { item: 'Open', role: 'menuitem', position: '1/5', describedBy: 'Recent' };
		const create = { item: 'Create', role: 'menuitem', position: '2/5', describedBy: 'Discover More' };
		const browse = { item: 'Browse', role: 'menuitem', position: '3/5', describedBy: 'Discover More' };
		const settings = { item: 'Settings', role: 'menuitem', position: '4/5', describedBy: undefined };
		const help = { item: 'Help', role: 'menuitem', position: '5/5', describedBy: 'Support' };
		assert.deepStrictEqual({ rows, navigation, runsBeforeMnemonic, runs }, {
			rows: [
				{ header: 'Recent', line: false, lineText: '', enabled: false },
				open,
				{ header: 'Discover More', line: true, lineText: '', enabled: false },
				create,
				browse,
				{ header: undefined, line: true, lineText: '', enabled: false },
				settings,
				{ header: 'Support', line: true, lineText: '', enabled: false },
				help,
			],
			navigation: [open, create, browse, settings, help, open, help],
			runsBeforeMnemonic: [],
			runs: ['create'],
		});
	});

	// A menu positioned under a resting pointer can receive synthetic pointer events,
	// so hover must react only when the pointer coordinates actually change.
	test('stationary mouse does not change focus (#110594, #148158)', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const menu = disposables.add(new Menu(host, [
			disposables.add(new Action('first', 'First')),
			disposables.add(new Action('second', 'Second'))
		], {}, unthemedMenuStyles));
		const actionItems = Array.from(host.querySelectorAll<HTMLElement>('.action-item'));
		const getFocusedActions = () => actionItems.map((_, index) => menu.isFocused(index));

		menu.focus(true);
		const focusStates = [getFocusedActions()];

		actionItems[1].dispatchEvent(new MouseEvent(EventType.MOUSE_OVER, { bubbles: true }));
		focusStates.push(getFocusedActions());

		actionItems[1].dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true }));
		focusStates.push(getFocusedActions());

		actionItems[1].dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 1 }));
		focusStates.push(getFocusedActions());

		actionItems[1].dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 1 }));
		focusStates.push(getFocusedActions());

		actionItems[0].dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: -1 }));
		focusStates.push(getFocusedActions());

		assert.deepStrictEqual(focusStates, [
			[true, false],
			[true, false],
			[true, false],
			[false, true],
			[false, true],
			[true, false]
		]);
	});

	test('stationary mouse does not open submenu (#110594, #148158)', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const host = append(document.body, $('.hc-black'));
		host.style.setProperty('--vscode-menu-selectionBorder', '#f38518');
		host.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
		host.style.setProperty('--vscode-strokeThickness', '1px');
		disposables.add(toDisposable(() => host.remove()));
		const submenu = new SubmenuAction('submenu', 'Submenu', [
			disposables.add(new Action('child', 'Child'))
		]);
		disposables.add(new Menu(host, [submenu], {}, unthemedMenuStyles));
		const submenuAction = host.querySelector<HTMLElement>('.action-item')!;
		const submenuItem = submenuAction.querySelector<HTMLElement>('.action-menu-item')!;

		submenuAction.dispatchEvent(new MouseEvent(EventType.MOUSE_OVER, { bubbles: true }));
		clock.tick(250);
		const expandedAfterMouseOver = submenuItem.getAttribute('aria-expanded');

		submenuAction.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true }));
		clock.tick(250);
		const expandedAfterStationaryMouseMove = submenuItem.getAttribute('aria-expanded');

		submenuAction.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementY: 1 }));
		clock.tick(250);

		assert.deepStrictEqual({
			expandedAfterMouseOver,
			expandedAfterStationaryMouseMove,
			expandedAfterMouseMove: submenuItem.getAttribute('aria-expanded'),
			expandedOutline: getWindow(submenuItem).getComputedStyle(submenuItem).outlineStyle,
		}, {
			expandedAfterMouseOver: 'false',
			expandedAfterStationaryMouseMove: 'false',
			expandedAfterMouseMove: 'true',
			expandedOutline: 'solid',
		});
	});

	suite('touch drag in a submenu (#331838)', () => {
		async function setup() {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			disposables.add(toDisposable(() => clock.restore()));
			const host = append(document.body, $('div'));
			host.style.position = 'absolute';
			host.style.top = `${getWindow(host).innerHeight - 120}px`;
			disposables.add(toDisposable(() => host.remove()));
			const child = toAction({ id: 'child', label: 'Child', run: () => { } });
			const items = [
				...Array.from({ length: 12 }, (_, i) => toAction({ id: `item${i}`, label: `Item ${i}`, run: () => { } })),
				new SubmenuAction('submenu', 'Submenu', [child, toAction({ id: 'child2', label: 'Child 2', run: () => { } })])
			];
			const menu = disposables.add(new Menu(host, items, {}, unthemedMenuStyles));
			const scrolls: { scrollTopChanged: boolean; scrollLeftChanged: boolean }[] = [];
			disposables.add(menu.onScroll(e => scrolls.push({ scrollTopChanged: e.scrollTopChanged, scrollLeftChanged: e.scrollLeftChanged })));
			const parentElement = host.querySelector<HTMLElement>('.monaco-menu')!;
			const submenuItem = host.querySelectorAll<HTMLElement>('.action-menu-item')[12];
			// Clamp the parent to its bottom before opening the submenu so scroll state is deterministic across engines.
			drag(parentElement, -1000);
			menu.focus(13);
			menu.trigger(12);
			await clock.tickAsync(100);
			return { host, menu, scrolls, submenuItem, parentElement, clock };
		}

		function drag(target: HTMLElement, translationY: number) {
			// Synthetic changes exercise the menu handler directly, not the browser's Gesture routing.
			const event = new Event(TouchEventType.Change, { bubbles: true, cancelable: true }) as Event & { translationY: number; translationX: number };
			event.translationX = 0;
			event.translationY = translationY;
			target.dispatchEvent(event);
		}

		function snapshot(host: HTMLElement, submenuItem: HTMLElement, scrolls: unknown[]) {
			return {
				expanded: submenuItem.getAttribute('aria-expanded'),
				parentFocused: host.querySelector('.monaco-menu')!.contains(host.ownerDocument.activeElement) && !host.querySelector('.monaco-submenu')?.contains(host.ownerDocument.activeElement),
				scrolls
			};
		}

		test('touch drag that does not change the parent scroll position keeps the submenu open', async () => {
			const { host, scrolls, submenuItem, parentElement } = await setup();
			scrolls.length = 0;
			// The parent is already scrolled to the bottom, so this drag is clamped and only re-lays out the submenu.
			drag(parentElement, -30);
			assert.deepStrictEqual(snapshot(host, submenuItem, scrolls), {
				expanded: 'true',
				parentFocused: false,
				scrolls: [{ scrollTopChanged: false, scrollLeftChanged: false }]
			});
		});

		test('touch drag that scrolls the parent dismisses the submenu', async () => {
			const { host, scrolls, submenuItem, parentElement, clock } = await setup();
			scrolls.length = 0;
			drag(parentElement, 30);
			await clock.tickAsync(500);
			// The number of scroll events differs between engines, so only record whether the parent scrolled vertically.
			assert.deepStrictEqual({ ...snapshot(host, submenuItem, []), scrolledVertically: scrolls.length > 0 && scrolls.every(e => e.scrollTopChanged && !e.scrollLeftChanged) }, {
				expanded: 'false',
				parentFocused: true,
				scrolls: [],
				scrolledVertically: true
			});
		});
	});

	for (const { name, classes } of [
		{ name: 'standard menus', classes: [] },
		{ name: 'frosted glass motion', classes: ['modern-ui-frosted-glass', 'monaco-enable-motion'] },
		{ name: 'reduced motion', classes: ['modern-ui-frosted-glass', 'monaco-reduce-motion'] },
		{ name: 'high contrast', classes: ['modern-ui-frosted-glass', 'monaco-enable-motion', 'hc-black'] },
	]) {
		for (const shadowDom of [false, true]) {
			test(`submenus open without animation with ${name} in ${shadowDom ? 'shadow' : 'regular'} DOM`, () => {
				const host = append(document.body, $('.monaco-workbench'));
				host.classList.add(...classes);
				disposables.add(toDisposable(() => host.remove()));
				const root = (shadowDom ? host.attachShadow({ mode: 'open' }) : host).appendChild($('.context-view'));
				const child = disposables.add(new Action('child', 'Child'));
				const nested = new SubmenuAction('nested', 'Nested', [child]);
				const submenu = new SubmenuAction('submenu', 'Submenu', [nested]);
				disposables.add(new Menu(root, [submenu], {}, unthemedMenuStyles));
				const window = getWindow(host);
				const motion = (container: HTMLElement) => ({
					container: window.getComputedStyle(container).animationName,
					content: window.getComputedStyle(container.querySelector<HTMLElement>(':scope > .monaco-scrollable-element')!).animationName,
					backdrop: window.getComputedStyle(container, '::before').animationName,
				});
				const rootMotion = motion(root);

				root.querySelector<HTMLElement>('.monaco-submenu-item')!.dispatchEvent(new KeyboardEvent(EventType.KEY_UP, { key: 'ArrowRight', keyCode: 39, bubbles: true }));
				const first = root.querySelector<HTMLElement>('.monaco-submenu')!;
				first.querySelector<HTMLElement>('.monaco-submenu-item')!.dispatchEvent(new KeyboardEvent(EventType.KEY_UP, { key: 'ArrowRight', keyCode: 39, bubbles: true }));
				const second = first.querySelector<HTMLElement>('.monaco-submenu')!;
				const noMotion = { container: 'none', content: 'none', backdrop: 'none' };

				assert.deepStrictEqual({
					rootMotion: motion(root),
					submenus: [motion(first), motion(second)],
					activeAnimations: first.getAnimations({ subtree: true }).length,
				}, {
					rootMotion,
					submenus: [noMotion, noMotion],
					activeAnimations: 0,
				});
			});
		}
	}

	suite('window controls overlay (#165454)', () => {
		interface IOpenOptions {
			readonly overlay: DOMRect | undefined;
			readonly left: number;
			readonly top: number;
			readonly nested?: boolean;
			readonly childCount?: number;
		}

		/**
		 * Opens a submenu (and optionally a nested submenu) and returns the
		 * client rects of every opened submenu level, outermost first.
		 */
		const openSubmenus = ({ overlay, left, top, nested, childCount = 2 }: IOpenOptions) => {
			const host = append(document.body, $('div'));
			host.style.position = 'fixed';
			host.style.top = `${top}px`;
			host.style.left = `${left}px`;
			const store = disposables.add(new DisposableStore());
			store.add(toDisposable(() => host.remove()));
			const root = append(host, $('.context-view'));
			const children = Array.from({ length: childCount }, (_, i) => store.add(new Action(`child${i}`, `Child ${i}`)));
			const leaf = new SubmenuAction('nested', 'Nested', children);
			const submenu = new SubmenuAction('submenu', 'Submenu', nested ? [leaf] : children);
			store.add(stubWindowControlsOverlay(getWindow(host), { visible: !!overlay, getTitlebarAreaRect: () => overlay! }));
			store.add(new Menu(root, [submenu], {}, unthemedMenuStyles));
			const open = (parent: HTMLElement) => {
				parent.querySelector<HTMLElement>('.monaco-submenu-item')!.dispatchEvent(new KeyboardEvent(EventType.KEY_UP, { key: 'ArrowRight', keyCode: 39, bubbles: true }));
				return parent.querySelector<HTMLElement>('.monaco-submenu')!;
			};
			const containers = [open(root)];
			if (nested) {
				containers.push(open(containers[0]));
			}
			const rects = containers.map(container => container.getBoundingClientRect());
			store.dispose();
			return rects;
		};

		const openSubmenu = (options: IOpenOptions) => openSubmenus(options).at(-1)!;

		const window = getWindow(document.body);
		const overlay = () => new DOMRect(80, 0, window.innerWidth - 200, 30);

		/**
		 * An overlay whose left or right window-control strip covers the given
		 * unadjusted submenu box, so that the box genuinely needs to move.
		 */
		const overlayCovering = (box: DOMRect, side: 'left' | 'right') => {
			const x = side === 'left' ? box.right + 10 : 40;
			const right = side === 'left' ? window.innerWidth - 40 : box.left - 10;
			return new DOMRect(x, 0, right - x, 30);
		};

		const intersects = (box: DOMRect, left: number, right: number, bottom: number) =>
			right > left && box.left < right && box.right > left && box.top < bottom && box.bottom > 0;

		const describe = (box: DOMRect, wco: DOMRect) => ({
			clearOfLeftButtons: !intersects(box, 0, wco.x, wco.height),
			clearOfRightButtons: !intersects(box, wco.x + wco.width, window.innerWidth, wco.height),
			inViewport: box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
			hasSize: box.width > 0 && box.height > 0,
		});

		const clear = { clearOfLeftButtons: true, clearOfRightButtons: true, inViewport: true, hasSize: true };

		for (const { side, position } of [
			{ side: 'left', position: () => ({ left: 0, top: 0 }) },
			{ side: 'right', position: () => ({ left: window.innerWidth - 150, top: 0 }) },
		] as const) {
			test(`submenus at the ${side} corner move clear of the buttons`, () => {
				const without = openSubmenu({ overlay: undefined, ...position() });
				const wco = overlayCovering(without, side);
				const withOverlay = openSubmenu({ overlay: wco, ...position() });
				assert.deepStrictEqual({
					withoutOverlay: describe(without, wco),
					withOverlay: describe(withOverlay, wco),
					movedDown: withOverlay.top >= wco.height,
					left: withOverlay.left,
				}, {
					withoutOverlay: { ...clear, [side === 'left' ? 'clearOfLeftButtons' : 'clearOfRightButtons']: false },
					withOverlay: clear,
					movedDown: true,
					left: without.left,
				});
			});
		}

		test('tall submenus placed upward into the titlebar band move clear of the buttons', () => {
			// A tall submenu opened near the bottom of the window does not fit below its
			// entry, so the layout places it upward near the top of the window. The band
			// is sized from that unadjusted placement so the submenu genuinely starts
			// inside it and overlaps the left buttons.
			const position = { left: 0, top: window.innerHeight - 40 };
			const childCount = 200;
			const without = openSubmenu({ overlay: undefined, ...position, childCount });
			const covering = overlayCovering(without, 'left');
			const wco = new DOMRect(covering.x, 0, covering.width, Math.max(without.top, 0) + 10);
			const withOverlay = openSubmenu({ overlay: wco, ...position, childCount });
			assert.deepStrictEqual({
				startsInBand: without.top < wco.height && without.bottom > wco.height,
				withoutOverlay: describe(without, wco),
				withOverlay: describe(withOverlay, wco),
			}, {
				startsInBand: true,
				withoutOverlay: { ...clear, clearOfLeftButtons: false },
				withOverlay: clear,
			});
		});

		test('submenus already clear of the buttons are not moved', () => {
			const wco = overlay();
			const position = { left: 200, top: 100 };
			const without = openSubmenu({ overlay: undefined, ...position });
			const withOverlay = openSubmenu({ overlay: wco, ...position });
			assert.deepStrictEqual({
				withOverlay: describe(withOverlay, wco),
				position: [withOverlay.left, withOverlay.top],
			}, {
				withOverlay: clear,
				position: [without.left, without.top],
			});
		});

		test('nested submenus also move clear of the buttons', () => {
			// The first-level submenu sits in the usable titlebar area, clear of both
			// strips, while the nested submenu expands into the right strip. Only
			// overlay handling at the nested level can move the nested submenu.
			const [parent, nested] = openSubmenus({ overlay: undefined, left: 0, top: 0, nested: true });
			const x = parent.left - 10;
			const wco = new DOMRect(x, 0, nested.left + 10 - x, 30);
			const [parentWithOverlay, nestedWithOverlay] = openSubmenus({ overlay: wco, left: 0, top: 0, nested: true });
			assert.deepStrictEqual({
				parent: describe(parent, wco),
				parentPosition: [parentWithOverlay.left, parentWithOverlay.top],
				nestedWithoutOverlay: describe(nested, wco),
				nestedWithOverlay: describe(nestedWithOverlay, wco),
			}, {
				parent: clear,
				parentPosition: [parent.left, parent.top],
				nestedWithoutOverlay: { ...clear, clearOfRightButtons: false },
				nestedWithOverlay: clear,
			});
		});
	});

	test('stationary pointer down switches a high contrast menu from focus to hover styling', () => {
		const host = append(document.body, $('.hc-black'));
		host.style.setProperty('--vscode-menu-selectionBorder', '#f38518');
		host.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
		host.style.setProperty('--vscode-strokeThickness', '1px');
		disposables.add(toDisposable(() => host.remove()));
		const menu = disposables.add(new Menu(host, [disposables.add(new Action('first', 'First'))], {}, unthemedMenuStyles));
		menu.focus(true);
		const menuElement = host.querySelector<HTMLElement>('.monaco-menu')!;
		menuElement.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { key: 'ArrowDown', keyCode: 40, bubbles: true }));
		const item = host.querySelector<HTMLElement>('.action-item')!;
		const label = item.querySelector<HTMLElement>('.action-menu-item')!;
		const describe = () => ({
			keyboard: menuElement.classList.contains('keyboard-navigation'),
			mouse: menuElement.classList.contains('mouse-navigation'),
			outline: getWindow(label).getComputedStyle(label).outlineStyle,
		});
		const keyboard = describe();
		const actionsList = menuElement.querySelector<HTMLElement>('.monaco-action-bar.vertical')!;
		actionsList.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 1 }));
		actionsList.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true }));
		const deadSpace = describe();
		item.classList.add('hovered');
		item.dispatchEvent(new MouseEvent(EventType.MOUSE_DOWN, { bubbles: true }));
		const pointer = describe();
		item.classList.remove('hovered');
		actionsList.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 1 }));
		const pointerAway = describe();

		assert.deepStrictEqual({ keyboard, deadSpace, pointer, pointerAway }, {
			keyboard: { keyboard: true, mouse: false, outline: 'solid' },
			deadSpace: { keyboard: true, mouse: false, outline: 'solid' },
			pointer: { keyboard: false, mouse: true, outline: 'dashed' },
			pointerAway: { keyboard: false, mouse: true, outline: 'solid' },
		});
	});

	test('keyboard navigation restores the focus outline after pointer navigation', () => {
		for (const theme of ['hc-black', 'hc-light']) {
			const host = append(document.body, $(`.${theme}`));
			host.style.setProperty('--vscode-menu-selectionBorder', '#007fd4');
			host.style.setProperty('--vscode-contrastActiveBorder', '#f38518');
			host.style.setProperty('--vscode-strokeThickness', '1px');
			disposables.add(toDisposable(() => host.remove()));
			const menu = disposables.add(new Menu(host, [
				disposables.add(new Action('first', 'First')),
				disposables.add(new Action('second', 'Second')),
			], {}, unthemedMenuStyles));
			menu.focus(true);
			const menuElement = host.querySelector<HTMLElement>('.monaco-menu')!;
			const items = [...host.querySelectorAll<HTMLElement>('.action-item')];
			const firstItem = items[0];
			firstItem.classList.add('hovered');

			const states = [
				{ key: 'ArrowDown', keyCode: 40 },
				{ key: 'ArrowUp', keyCode: 38 },
				{ key: 'Home', keyCode: 36 },
				{ key: 'End', keyCode: 35 },
			].map(({ key, keyCode }) => {
				firstItem.dispatchEvent(new MouseEvent(EventType.MOUSE_MOVE, { bubbles: true, movementX: 1 }));
				const focusedItem = host.querySelector<HTMLElement>('.action-item.focused > .action-menu-item')!;
				focusedItem.dispatchEvent(new KeyboardEvent(EventType.KEY_DOWN, { key, keyCode, bubbles: true }));
				const nextFocusedItem = host.querySelector<HTMLElement>('.action-item.focused > .action-menu-item')!;
				return {
					focused: items.indexOf(nextFocusedItem.parentElement!),
					keyboard: menuElement.classList.contains('keyboard-navigation'),
					mouse: menuElement.classList.contains('mouse-navigation'),
					outline: getWindow(nextFocusedItem).getComputedStyle(nextFocusedItem).outlineStyle,
				};
			});

			assert.deepStrictEqual(states, [1, 1, 0, 1].map(focused => ({
				focused, keyboard: true, mouse: false, outline: 'solid',
			})), theme);
		}
	});

	test('high contrast selection outline does not apply to nested submenu items (#327543)', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const shadowRoot = host.attachShadow({ mode: 'open' });

		const style = shadowRoot.appendChild($('style'));
		style.textContent = getMenuWidgetCSS(unthemedMenuStyles, true);

		const themeRoot = shadowRoot.appendChild($('.hc-black'));
		themeRoot.style.setProperty('--vscode-menu-selectionBorder', 'yellow');
		themeRoot.style.setProperty('--vscode-contrastActiveBorder', 'orange');
		themeRoot.style.setProperty('--vscode-strokeThickness', '1px');
		const menu = append(themeRoot, $('.monaco-menu'));
		const actionBar = append(menu, $('.monaco-action-bar.vertical'));
		const focusedAction = append(actionBar, $('.action-item.focused'));
		const focusedMenuItem = append(focusedAction, $('a.action-menu-item'));

		const submenuActionBar = append(append(append(focusedAction, $('.monaco-submenu')), $('.monaco-menu')), $('.monaco-action-bar.vertical'));
		const nestedMenuItem = append(append(submenuActionBar, $('.action-item')), $('a.action-menu-item'));

		const window = getWindow(host);
		const readOutline = (element: HTMLElement) => {
			const style = window.getComputedStyle(element);
			return {
				color: style.outlineColor,
				offset: style.outlineOffset,
				style: style.outlineStyle,
				width: style.outlineWidth,
			};
		};
		const keyboard = readOutline(focusedMenuItem);
		focusedAction.classList.add('hovered');
		menu.classList.add('mouse-navigation');
		const pointer = readOutline(focusedMenuItem);
		assert.deepStrictEqual({
			keyboard,
			pointer,
			nested: window.getComputedStyle(nestedMenuItem).outlineStyle,
		}, {
			keyboard: { color: 'rgb(255, 255, 0)', offset: '-1px', style: 'solid', width: '1px' },
			pointer: { color: 'rgb(255, 165, 0)', offset: '-1px', style: 'dashed', width: '1px' },
			nested: 'none',
		});
	});

	test('menu icons in a shadow DOM use the product icon theme variables (#138727)', () => {
		const host = append(document.body, $('div'));
		disposables.add(toDisposable(() => host.remove()));
		const shadowRoot = host.attachShadow({ mode: 'open' });
		const style = shadowRoot.appendChild($('style'));
		style.textContent = getMenuWidgetCSS(unthemedMenuStyles, true);
		const check = shadowRoot.appendChild($('span.menu-item-check' + ThemeIcon.asCSSSelector(Codicon.menuSelection)));
		const submenu = shadowRoot.appendChild($('span.submenu-indicator' + ThemeIcon.asCSSSelector(Codicon.menuSubmenu)));

		const window = getWindow(host);
		const readIcons = () => [check, submenu].map(element => {
			const before = window.getComputedStyle(element, '::before');
			return { content: before.content, fontFamily: before.fontFamily };
		});
		const defaults = readIcons().map(icon => icon.content);
		host.style.setProperty('--vscode-icon-menu-selection-content', `'A'`);
		host.style.setProperty('--vscode-icon-menu-selection-font-family', `'my-product-icons'`);
		host.style.setProperty('--vscode-icon-menu-submenu-content', `'B'`);
		host.style.setProperty('--vscode-icon-menu-submenu-font-family', `'my-product-icons'`);
		assert.deepStrictEqual({ defaults, themed: readIcons() }, {
			defaults: [Codicon.menuSelection, Codicon.menuSubmenu].map(icon => `"${String.fromCharCode(getCodiconFontCharacters()[icon.id])}"`),
			themed: [
				{ content: '"A"', fontFamily: 'my-product-icons' },
				{ content: '"B"', fontFamily: 'my-product-icons' },
			],
		});
	});
});
