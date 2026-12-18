/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IListRenderer, IListVirtualDelegate } from '../../../../browser/ui/list/list.js';
import { DefaultStyleController, List, unthemedListStyles } from '../../../../browser/ui/list/listWidget.js';
import { range } from '../../../../common/arrays.js';
import { timeout } from '../../../../common/async.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('ListWidget', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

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

		for (const [count, expectedDown, expectedUp] of [[2, 29, 10], [3, 39, 0]]) {
			listWidget.scrollTop = 0;
			listWidget.setFocus([9]);
			await Promise.all(range(count).map(() => listWidget.focusNextPage()));
			const afterPageDown = listWidget.getFocus()[0];

			listWidget.scrollTop = 600;
			listWidget.setFocus([30]);
			await Promise.all(range(count).map(() => listWidget.focusPreviousPage()));
			assert.deepStrictEqual({ afterPageDown, afterPageUp: listWidget.getFocus()[0] }, { afterPageDown: expectedDown, afterPageUp: expectedUp });
		}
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

	test('Tab focuses the first rendered enabled row action', function () {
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
		listWidget.domFocus();
		listWidget.getHTMLElement().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));

		assert.strictEqual(document.activeElement, element.querySelectorAll('button')[3]);
	});

	test('Shift+Tab on the first row action moves focus back to the list', function () {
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
				const firstAction = document.createElement('button');
				firstAction.tabIndex = 0;
				const secondAction = document.createElement('button');
				secondAction.tabIndex = 0;
				container.append(firstAction, secondAction);
			},
			renderElement() { },
			disposeTemplate() { }
		};

		const listWidget = store.add(new List<number>('test', element, delegate, [renderer]));
		listWidget.layout(20);
		listWidget.splice(0, 0, [0]);
		listWidget.setFocus([0]);
		listWidget.domFocus();
		listWidget.getHTMLElement().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));

		const [firstAction, secondAction] = element.querySelectorAll('button');
		assert.strictEqual(document.activeElement, firstAction);

		// from the second action, Shift+Tab is left to the browser
		secondAction.focus();
		const fromSecondAction = new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, shiftKey: true, bubbles: true, cancelable: true });
		secondAction.dispatchEvent(fromSecondAction);
		assert.strictEqual(fromSecondAction.defaultPrevented, false);
		assert.strictEqual(document.activeElement, secondAction);

		// from the first action, it returns to the list
		firstAction.focus();
		const fromFirstAction = new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, shiftKey: true, bubbles: true, cancelable: true });
		firstAction.dispatchEvent(fromFirstAction);
		assert.strictEqual(fromFirstAction.defaultPrevented, true);
		assert.strictEqual(document.activeElement, listWidget.getHTMLElement());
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

	test('styles a drop-target row with the hover outline', function () {
		const styleElement = document.createElement('style');
		new DefaultStyleController(styleElement, 'test-list').style({
			...unthemedListStyles,
			listDropOverBackground: 'black',
			listHoverOutline: 'blue',
		});

		const dropTargetRules = (styleElement.textContent ?? '').split('\n').filter(rule => rule.includes('.drop-target,') || rule.includes('.drop-target {')).map(rule => rule.trim());
		assert.deepStrictEqual(dropTargetRules, [
			'.monaco-list.test-list.drop-target,',
			'.monaco-list.test-list .monaco-list-rows.drop-target,',
			'.monaco-list.test-list .monaco-list-row.drop-target { background-color: black !important; color: inherit !important; }',
			'.monaco-list.test-list .monaco-list-row.drop-target { outline: 1px dashed blue; outline-offset: -1px; }',
		]);
	});
});
