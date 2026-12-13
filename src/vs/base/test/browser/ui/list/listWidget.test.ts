/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener } from '../../../../browser/dom.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../browser/ui/list/list.js';
import { DefaultStyleController, IListOptions, List, unthemedListStyles } from '../../../../browser/ui/list/listWidget.js';
import { Toggle, unthemedToggleStyles } from '../../../../browser/ui/toggle/toggle.js';
import { range } from '../../../../common/arrays.js';
import { timeout } from '../../../../common/async.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';
import { nativeTabVisits, testWithNativeKeys } from '../../nativeKeyboard.js';

suite('ListWidget', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createListWithRows(...rows: HTMLElement[][]): List<number> {
		return createList(rows);
	}

	function createList(rows: HTMLElement[][], rowHeight = 20, options: IListOptions<number> = {}): List<number> {
		const container = document.body.appendChild($('div', { style: 'height: 100px; width: 400px' }));
		store.add(toDisposable(() => container.remove()));
		const delegate: IListVirtualDelegate<number> = {
			getHeight: () => rowHeight,
			getTemplateId: () => 'row'
		};
		const renderer: IListRenderer<number, HTMLElement> = {
			templateId: 'row',
			renderTemplate: container => container,
			renderElement(element, index, container) { container.replaceChildren(...rows[element]); },
			disposeTemplate() { }
		};
		const list = store.add(new List('test', container, delegate, [renderer], options));
		list.layout(100, 400);
		list.splice(0, 0, range(rows.length));
		list.focusFirst();
		return list;
	}

	testWithNativeKeys('type navigation starts a new prefix after the idle timeout', async pressKey => {
		const list = createList([[], [], []], 20, {
			typeNavigationEnabled: true,
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: index => ['Other', 'Alpha', 'Beta'][index] }
		});
		list.domFocus();
		await pressKey('a');
		assert.deepStrictEqual(list.getFocus(), [1]);
		await timeout(900);
		await pressKey('b');
		assert.deepStrictEqual(list.getFocus(), [2]);
	});

	testWithNativeKeys('disposing during a canceled Tab restores the row synchronously', async pressKey => {
		const input = $('input');
		const list = createListWithRows([input]);
		const root = list.getHTMLElement();
		const row = input.closest<HTMLElement>('.monaco-list-row')!;
		row.tabIndex = -1;
		let restored: number | undefined;
		root.addEventListener('keydown', event => event.preventDefault(), { once: true });
		row.addEventListener('focus', () => {
			list.dispose();
			restored = row.tabIndex;
		}, { once: true });
		list.domFocus();
		await pressKey('Tab');
		assert.strictEqual(restored, -1);
		await timeout(0);
		assert.notStrictEqual(document.activeElement, root);
	});

	testWithNativeKeys('Tab into a long row keeps a visible control in view', async pressKey => {
		const input = $('input');
		const list = createList([[$('div', { style: 'height: 150px' }), input]], 400, { scrollToActiveElement: true });
		list.domFocus();
		list.scrollTop = 140;
		const positions: number[] = [];
		store.add(addDisposableListener(list.getHTMLElement(), 'focus', () => positions.push(list.scrollTop), true));
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, input);
		assert.ok(positions.length > 0);
		assert.ok(positions.every(top => top === 140), positions.join(', '));

		list.domFocus();
		list.scrollTop = 240;
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, input);
		const viewport = list.getHTMLElement().getBoundingClientRect();
		const control = input.getBoundingClientRect();
		assert.ok(control.top >= viewport.top && control.bottom <= viewport.bottom);
	});

	testWithNativeKeys('Tab enters the focused row in native order and continues past the list', async pressKey => {
		const hidden = $('div', { hidden: true }, $('button', { tabindex: 0 }));
		const positive = $('button', { tabindex: 1 });
		const ordinary = $('input');
		const later = $('input');
		const list = createListWithRows([hidden, positive, $('a', { href: '#', tabindex: -1 }), ordinary, later]);
		const outside = $('input');
		list.getHTMLElement().after(outside);
		list.domFocus();

		for (const expected of [ordinary, later, outside]) {
			await pressKey('Tab');
			assert.strictEqual(document.activeElement, expected);
		}
		ordinary.remove();
		later.remove();
		list.domFocus();
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, outside);
	});

	testWithNativeKeys('Shift+Tab from the first control skips the temporary row stop', async pressKey => {
		const input = $('input');
		const list = createListWithRows([input]);
		const row = input.closest('.monaco-list-row')!;
		const originalTabIndex = row.getAttribute('tabindex');
		let tabIndexOnFocus: string | null | undefined;
		store.add(addDisposableListener(input, 'focus', () => { tabIndexOnFocus = row.getAttribute('tabindex'); }));

		list.domFocus();
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, input);
		assert.strictEqual(tabIndexOnFocus, originalTabIndex);
		await pressKey('Shift+Tab');
		assert.strictEqual(document.activeElement, list.getHTMLElement());
	});

	testWithNativeKeys('a canceled Tab preserves root focus and restores the row tabindex', async pressKey => {
		const input = $('input');
		const list = createListWithRows([input]);
		const root = list.getHTMLElement();
		const row = input.closest('.monaco-list-row')!;
		row.setAttribute('tabindex', '-1');
		root.addEventListener('keydown', event => event.preventDefault(), { once: true });
		list.domFocus();
		await pressKey('Tab');
		await timeout(0);
		assert.strictEqual(document.activeElement, root);
		assert.strictEqual(row.getAttribute('tabindex'), '-1');
	});

	testWithNativeKeys('Tab starts at the focused row and preserves native scroll and shadow stops', async pressKey => {
		const scroll = $('div', { style: 'height: 12px; overflow: auto' }, $('div', { style: 'height: 80px' }, 'Text'));
		const host = $('div');
		const shadow = host.attachShadow({ mode: 'open' });
		const inner = shadow.appendChild($('input'));
		const later = $('input');
		const list = createListWithRows([$('input')], [scroll, host, later]);
		list.setFocus([1]);

		// Some browsers make overflowing elements keyboard-focusable by default.
		const start = $('input');
		scroll.before(start);
		start.focus();
		await pressKey('Tab');
		const first = document.activeElement;
		start.remove();
		list.domFocus();
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, first);
		if (first === scroll) {
			await pressKey('Tab');
		}
		assert.strictEqual(shadow.activeElement, inner);
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, later);
	});

	testWithNativeKeys('Tab skips disabled and inert controls and uses native radio groups', async pressKey => {
		const unchecked = $('input', { type: 'radio', name: 'options' });
		const checked = $<HTMLInputElement>('input', { type: 'radio', name: 'options' });
		checked.checked = true;
		const start = $('input');
		const disabled = $('input', { disabled: true });
		const list = createListWithRows([disabled, $('div', { inert: true }, $('input')), unchecked, checked]);
		list.getHTMLElement().after($('input'));

		// Native Tab can skip radios entirely, depending on the browser and OS keyboard settings.
		const checkNativeOrder = async () => {
			disabled.before(start);
			start.focus();
			await pressKey('Tab');
			const expected = document.activeElement;
			start.remove();
			list.domFocus();
			await pressKey('Tab');
			assert.strictEqual(document.activeElement, expected);
		};

		await checkNativeOrder();
		checked.before($('input'));
		await checkNativeOrder();
		const otherForm = $('form');
		checked.before(otherForm);
		otherForm.append(checked);
		await checkNativeOrder();
	});

	testWithNativeKeys('Enter and Shift+Enter activate a row button once per press', async pressKey => {
		const button = $('button', {}, $('span', {}, 'Action'));
		const list = createListWithRows([button]);
		const events: string[] = [];
		button.onclick = () => events.push('click');
		store.add(addDisposableListener(document.body, 'keydown', event => {
			if (event.key === 'Enter') {
				events.push('ancestor Enter');
			}
		}));
		store.add(list.onPointer(() => events.push('pointer')));
		button.focus();
		for (const key of ['Enter', 'Shift+Enter']) {
			await pressKey(key);
			assert.deepStrictEqual({ events: events.splice(0), selection: list.getSelection() }, { events: ['click'], selection: [] });
		}

		list.domFocus();
		await pressKey('Enter');
		assert.deepStrictEqual(list.getSelection(), [0]);
	});

	testWithNativeKeys('Down from a button in a later row continues from that row', async pressKey => {
		const button = $('button');
		const list = createListWithRows([$('input')], [button], []);
		button.focus();
		await pressKey('ArrowDown');
		assert.deepStrictEqual(list.getFocus(), [2]);
		assert.strictEqual(document.activeElement, list.getHTMLElement());
	});

	for (const role of ['button', 'link', 'switch', 'menuitem']) {
		testWithNativeKeys(`Down from a tabbable ARIA ${role} continues from its row`, async pressKey => {
			const start = $('input');
			const action = $('span', { role, tabindex: 0 }, 'Show');
			const list = createListWithRows([start], [action], []);
			start.focus();
			await pressKey('Tab');
			assert.strictEqual(document.activeElement, action);
			await pressKey('ArrowDown');
			assert.deepStrictEqual(list.getFocus(), [2]);
			assert.strictEqual(document.activeElement, list.getHTMLElement());
		});
	}

	testWithNativeKeys('Down from a tabbable checkbox continues from its row without selecting it', async pressKey => {
		const start = $('input');
		const toggle = store.add(new Toggle({ title: 'Include', isChecked: false, ...unthemedToggleStyles }));
		const list = createListWithRows([start], [toggle.domNode], []);
		start.focus();
		await pressKey('Tab');
		assert.strictEqual(document.activeElement, toggle.domNode);
		await pressKey('Enter');
		assert.strictEqual(toggle.checked, true);
		assert.deepStrictEqual(list.getSelection(), []);
		await pressKey('ArrowDown');
		assert.deepStrictEqual(list.getFocus(), [2]);
		assert.strictEqual(document.activeElement, list.getHTMLElement());
	});

	testWithNativeKeys('editing a row allows typing and Enter without selecting the row', async pressKey => {
		const editor = $('div', { contenteditable: 'true' });
		const list = createListWithRows([editor]);
		editor.focus();
		await pressKey('a');
		await pressKey('Enter');
		await pressKey('b');
		assert.deepStrictEqual({ lines: editor.innerText.trim().split(/\n+/), selection: list.getSelection() }, { lines: ['a', 'b'], selection: [] });
	});

	test('Enter on native row controls is left to the browser', () => {
		const button = $('button', {}, $('span', {}, 'Row action'));
		const link = $('a', { href: '#' }, 'Documentation');
		const list = createListWithRows([button, link]);
		const pressEnter = (target: HTMLElement) => {
			target.focus();
			const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true });
			target.dispatchEvent(event);
			return event.defaultPrevented;
		};
		assert.strictEqual(pressEnter(button), false);
		assert.strictEqual(pressEnter(link), false);
		assert.deepStrictEqual(list.getSelection(), []);
		assert.strictEqual(pressEnter(list.getHTMLElement()), true);
		assert.deepStrictEqual(list.getSelection(), [0]);
	});

	test('Page up and down', async function () {
		const element = document.createElement('div');
		element.style.height = '200px';
		element.style.width = '200px';

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};

		let templatesCount = 0;

		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate() { templatesCount++; },
			renderElement() { },
			disposeTemplate() { templatesCount--; }
		};

		const listWidget = store.add(new List<number>('test', element, delegate, [renderer]));

		listWidget.layout(200);
		assert.strictEqual(templatesCount, 0, 'no templates have been allocated');
		listWidget.splice(0, 0, range(100));
		listWidget.focusFirst();

		listWidget.focusNextPage();
		assert.strictEqual(listWidget.getFocus()[0], 9, 'first page down moves focus to element at bottom');

		// scroll to next page is async
		listWidget.focusNextPage();
		await timeout(0);
		assert.strictEqual(listWidget.getFocus()[0], 19, 'page down to next page');

		listWidget.focusPreviousPage();
		assert.strictEqual(listWidget.getFocus()[0], 10, 'first page up moves focus to element at top');

		// scroll to previous page is async
		listWidget.focusPreviousPage();
		await timeout(0);
		assert.strictEqual(listWidget.getFocus()[0], 0, 'page down to previous page');
	});

	test('Page up and down with item taller than viewport #149502', async function () {
		const element = document.createElement('div');
		element.style.height = '200px';
		element.style.width = '200px';

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 200; },
			getTemplateId() { return 'template'; }
		};

		let templatesCount = 0;

		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate() { templatesCount++; },
			renderElement() { },
			disposeTemplate() { templatesCount--; }
		};

		const listWidget = store.add(new List<number>('test', element, delegate, [renderer]));

		listWidget.layout(200);
		assert.strictEqual(templatesCount, 0, 'no templates have been allocated');
		listWidget.splice(0, 0, range(100));
		listWidget.focusFirst();
		assert.strictEqual(listWidget.getFocus()[0], 0, 'initial focus is first element');

		// scroll to next page is async
		listWidget.focusNextPage();
		await timeout(0);
		assert.strictEqual(listWidget.getFocus()[0], 1, 'page down to next page');

		// scroll to previous page is async
		listWidget.focusPreviousPage();
		await timeout(0);
		assert.strictEqual(listWidget.getFocus()[0], 0, 'page up to next page');
	});

	test('splice preserves traits after the spliced range', function () {
		const element = document.createElement('div');
		element.style.height = '200px';
		element.style.width = '200px';

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};

		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate() { },
			renderElement() { },
			disposeTemplate() { }
		};

		const listWidget = store.add(new List<number>('test', element, delegate, [renderer]));

		listWidget.layout(200);
		listWidget.splice(0, 0, range(10));
		listWidget.setSelection([1, 3, 5, 7]);

		listWidget.splice(3, 1, [100, 101]);

		const renderedSelection = [...element.querySelectorAll('.monaco-list-row.selected')]
			.map(row => parseInt(row.getAttribute('data-index')!))
			.sort((a, b) => a - b);

		assert.deepStrictEqual({ selection: listWidget.getSelection(), renderedSelection }, {
			selection: [1, 6, 8],
			renderedSelection: [1, 6, 8]
		});
	});

	test('aria-activedescendant references a rendered element', function () {
		const element = document.createElement('div');
		element.style.height = '20px';
		element.style.width = '200px';

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};

		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate() { },
			renderElement() { },
			disposeTemplate() { }
		};

		const listWidget = store.add(new List<number>('test', element, delegate, [renderer], {
			accessibilityProvider: {
				getAriaLabel: element => String(element),
				getWidgetAriaLabel: () => 'Test list',
				getActiveDescendantId: () => undefined
			}
		}));
		listWidget.layout(20);
		listWidget.splice(0, 0, range(100));

		const listElement = element.querySelector<HTMLElement>('.monaco-list')!;
		const focusedElementId = listWidget.getElementID(50);

		listWidget.setFocus([50]);
		const beforeReveal = {
			activeDescendant: listElement.getAttribute('aria-activedescendant'),
			focusedElementRendered: element.querySelector(`#${focusedElementId}`) !== null
		};

		listWidget.reveal(50);
		const afterReveal = {
			activeDescendant: listElement.getAttribute('aria-activedescendant'),
			focusedElementRendered: element.querySelector(`#${focusedElementId}`) !== null
		};

		assert.deepStrictEqual({ beforeReveal, afterReveal }, {
			beforeReveal: {
				activeDescendant: null,
				focusedElementRendered: false
			},
			afterReveal: {
				activeDescendant: focusedElementId,
				focusedElementRendered: true
			}
		});
	});

	testWithNativeKeys('Tab focuses the first rendered enabled row action', async pressKey => {
		const element = document.createElement('div');
		element.style.height = '20px';
		element.style.width = '200px';
		document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));

		const delegate: IListVirtualDelegate<number> = {
			getHeight() { return 20; },
			getTemplateId() { return 'template'; }
		};

		const renderer: IListRenderer<number, void> = {
			templateId: 'template',
			renderTemplate(container) {
				const ignoredAction = document.createElement('button');
				ignoredAction.tabIndex = -1;
				const disabledAction = document.createElement('button');
				disabledAction.disabled = true;
				disabledAction.tabIndex = 0;
				const hiddenWrapper = document.createElement('div');
				hiddenWrapper.style.display = 'none';
				const hiddenAction = document.createElement('button');
				hiddenAction.tabIndex = 0;
				hiddenWrapper.appendChild(hiddenAction);
				const enabledAction = document.createElement('button');
				enabledAction.tabIndex = 0;
				container.append(ignoredAction, disabledAction, hiddenWrapper, enabledAction);
			},
			renderElement() { },
			disposeTemplate() { }
		};

		const listWidget = store.add(new List<number>('test', element, delegate, [renderer]));
		listWidget.layout(20);
		listWidget.splice(0, 0, [0]);
		listWidget.setFocus([0]);
		const visitsButton = await nativeTabVisits(pressKey, $('button', { tabindex: 0 }));
		const outside = element.appendChild($('input'));
		listWidget.domFocus();
		await pressKey('Tab');

		assert.strictEqual(document.activeElement, visitsButton ? element.querySelectorAll('button')[3] : outside);
	});

	test('styles a .hovered row like a pointer-hovered row', function () {
		const styleElement = document.createElement('style');
		new DefaultStyleController(styleElement, 'test-list').style({
			...unthemedListStyles,
			listHoverBackground: 'red',
			listHoverForeground: 'white',
			listHoverOutline: 'blue',
		});

		const hoverRules = (styleElement.textContent ?? '').split('\n').filter(rule => rule.includes('.monaco-list-row:is(:hover, .hovered)'));
		assert.deepStrictEqual(hoverRules, [
			'.monaco-list.test-list:not(.drop-target):not(.dragging) .monaco-list-row:is(:hover, .hovered):not(.selected):not(.focused) { background-color: red; }',
			'.monaco-list.test-list:not(.drop-target):not(.dragging) .monaco-list-row:is(:hover, .hovered):not(.selected):not(.focused) { color:  white; }',
			'.monaco-list.test-list .monaco-list-row:is(:hover, .hovered) { outline: 1px dashed blue; outline-offset: -1px; }',
		]);
	});
});
