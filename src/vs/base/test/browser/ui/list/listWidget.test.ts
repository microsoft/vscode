/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../browser/dom.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../browser/ui/list/list.js';
import { List } from '../../../../browser/ui/list/listWidget.js';
import { range } from '../../../../common/arrays.js';
import { timeout } from '../../../../common/async.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

// Provided by the Playwright browser unit test runner.
declare const __pressTabInTests: (() => Promise<void>) | undefined;

suite('ListWidget', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createListWithRowControls(...controls: HTMLElement[]): List<number> {
		const container = document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		const delegate: IListVirtualDelegate<number> = {
			getHeight: () => 20,
			getTemplateId: () => 'row'
		};
		const renderer: IListRenderer<number, void> = {
			templateId: 'row',
			renderTemplate(container) { container.append(...controls); },
			renderElement() { },
			disposeTemplate() { }
		};
		const list = store.add(new List('test', container, delegate, [renderer]));
		list.layout(100, 400);
		list.splice(0, 0, [0]);
		list.focusFirst();
		return list;
	}

	function tabFromList(list: List<number>): KeyboardEvent {
		list.domFocus();
		const event = new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true, cancelable: true });
		list.getHTMLElement().dispatchEvent(event);
		return event;
	}

	test('Tab enters the first naturally tabbable control in the focused row', () => {
		const hiddenHeader = $('div', { hidden: true }, $('button', { tabindex: 0 }, 'Header action'));
		const excludedLink = $('a', { href: '#', tabindex: -1 }, 'Excluded link');
		const link = $('a', { href: '#' }, 'Documentation');
		const footerAction = $('button', { tabindex: 0 }, 'Footer action');
		const list = createListWithRowControls(hiddenHeader, excludedLink, link, footerAction);

		assert.strictEqual(tabFromList(list).defaultPrevented, true);
		assert.strictEqual(document.activeElement, link);
	});

	test('Tab skips disabled and inert controls and keeps the browser default when none can receive focus', () => {
		const disabled = $('input', { disabled: true, tabindex: 0 });
		const inert = $('div', { inert: true }, $('button', { tabindex: 0 }, 'Unavailable'));
		const button = $<HTMLButtonElement>('button', {}, 'Available');
		const list = createListWithRowControls(disabled, inert, button);

		assert.strictEqual(tabFromList(list).defaultPrevented, true);
		assert.strictEqual(document.activeElement, button);

		button.disabled = true;
		assert.strictEqual(tabFromList(list).defaultPrevented, false);
		assert.strictEqual(document.activeElement, list.getHTMLElement());
	});

	test('Tab respects the checked radio and its position in a group', () => {
		const unchecked = $('input', { type: 'radio', name: 'options' });
		const checked = $<HTMLInputElement>('input', { type: 'radio', name: 'options' });
		checked.checked = true;
		const list = createListWithRowControls(unchecked, checked);

		tabFromList(list);
		assert.strictEqual(document.activeElement, checked);

		const button = $('button', {}, 'Middle action');
		checked.before(button);
		tabFromList(list);
		assert.strictEqual(document.activeElement, button);

		checked.disabled = true;
		tabFromList(list);
		assert.strictEqual(document.activeElement, unchecked);

		checked.disabled = false;
		const collapsed = $('details', {}, $('summary', {}, 'More options'));
		checked.before(collapsed);
		collapsed.append(checked);
		tabFromList(list);
		assert.strictEqual(document.activeElement, unchecked);
	});

	test('Tab treats same-name radios with separate form owners as separate groups', () => {
		const unchecked = $('input', { type: 'radio', name: 'options' });
		const checked = $('input', { type: 'radio', name: 'options', checked: true });
		const list = createListWithRowControls($('form', {}, unchecked), $('form', {}, checked));

		tabFromList(list);
		assert.strictEqual(document.activeElement, unchecked);
	});

	test('Tab from the list skips positive tab stops and falls back to native navigation', () => {
		const ordinary = $('button', {}, 'Ordinary');
		const positive = $('button', { tabindex: 1 }, 'Positive');
		const list = createListWithRowControls(positive, ordinary);

		assert.strictEqual(tabFromList(list).defaultPrevented, true);
		assert.strictEqual(document.activeElement, ordinary);

		ordinary.remove();
		assert.strictEqual(tabFromList(list).defaultPrevented, false);
	});

	test('successive native Tab presses move through and out of the list', async function () {
		if (typeof __pressTabInTests !== 'function') {
			return this.skip();
		}

		const ordinary = $('button', {}, 'Ordinary');
		const positive = $('button', { tabindex: 1 }, 'Positive');
		const later = $('input', { 'aria-label': 'Later' });
		const list = createListWithRowControls(ordinary, positive, later);
		const outside = $('input', { 'aria-label': 'After the list' });
		list.getHTMLElement().after(outside);
		list.domFocus();

		for (const expected of [ordinary, later, outside]) {
			await __pressTabInTests();
			assert.strictEqual(document.activeElement, expected);
		}
	});

	test('Enter on native row controls is left to the browser', () => {
		const button = $('button', {}, $('span', {}, 'Row action'));
		const link = $('a', { href: '#' }, 'Documentation');
		const list = createListWithRowControls(button, link);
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
});
