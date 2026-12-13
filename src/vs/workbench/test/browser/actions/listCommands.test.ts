/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { $, addDisposableListener } from '../../../../base/browser/dom.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { IIdentityProvider, IListRenderer, IListVirtualDelegate, NotSelectableGroupId } from '../../../../base/browser/ui/list/list.js';
import { ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { IterativePagedModel } from '../../../../base/common/paging.js';
import { nativeTabVisits, testWithNativeKeys } from '../../../../base/test/browser/nativeKeyboard.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IListService, WorkbenchList, WorkbenchObjectTree, WorkbenchPagedList } from '../../../../platform/list/browser/listService.js';
import { TestListService, workbenchInstantiationService } from '../workbenchTestServices.js';
import '../../../browser/actions/listCommands.js';

suite('List commands', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const delegate: IListVirtualDelegate<number> = { getHeight: () => 20, getTemplateId: () => 'number' };
	const renderer: IListRenderer<number, HTMLElement> & ITreeRenderer<number, void, HTMLElement> = {
		templateId: 'number',
		renderTemplate: container => container,
		renderElement: () => { },
		disposeTemplate: () => { },
	};
	const accessibilityProvider: IListAccessibilityProvider<number> = {
		getAriaLabel: element => String(element),
		getWidgetAriaLabel: () => 'test',
	};

	function createServices() {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const listService = new TestListService();
		instantiationService.stub(IListService, listService);
		const runCommand = (commandId: string) => instantiationService.invokeFunction(CommandsRegistry.getCommand(commandId)!.handler);
		return { instantiationService, listService, runCommand };
	}

	for (const { key, removeSelection } of [
		{ key: 'PageDown', removeSelection: false },
		{ key: 'PageUp', removeSelection: false },
		{ key: 'PageDown', removeSelection: true },
		{ key: 'PageUp', removeSelection: true }
	]) {
		testWithNativeKeys(`${key} yields to row action focus during scrolling (selected row removed: ${removeSelection})`, async pressKey => {
			const { instantiationService, listService, runCommand } = createServices();
			const panel = document.body.appendChild($('div'));
			store.add(toDisposable(() => panel.remove()));
			const actionRenderer = { ...renderer, renderTemplate: (container: HTMLElement) => container.appendChild($('span', { role: 'button', tabindex: 0 }, 'Show')) };
			const list: WorkbenchList<number> = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchList<number>, 'test', panel, delegate, [actionRenderer], { selectionNavigation: true, smoothScrolling: false }));
			list.layout(40, 300);
			list.splice(0, 0, [1, 2, 3, 4, 5, 6]);
			const down = key === 'PageDown';
			const start = down ? 1 : 4;
			const boundary = down ? 3 : 2;
			list.scrollTop = down ? 0 : 80;
			list.setFocus([start]);
			list.setSelection([start]);
			list.domFocus();
			const opened: number[] = [];
			store.add(list.onDidOpen(e => opened.push(e.element!)));
			store.add(addDisposableListener(panel, 'keydown', e => {
				if (e.key === key || e.key === 'Home') {
					e.preventDefault();
					runCommand(e.key === 'Home' ? 'list.focusFirst' : `list.focus${key}`);
				}
			}));

			// A microtask runs after the temporary focus clear, before the real scroll timeout.
			// Capture the outer page promise so the assertions also wait for recursive paging.
			const page = spy(list, down ? 'focusNextPage' : 'focusPreviousPage');
			const expectedSelection = removeSelection ? [] : [start];
			const interrupted = Event.toPromise(list.onDidChangeFocus).then(event => {
				assert.deepStrictEqual(event.indexes, []);
				if (removeSelection) {
					list.splice(start, 1);
				}
				const action = panel.querySelector<HTMLElement>(`[data-index="${boundary}"] [role=button]`)!;
				action.focus();
				assert.strictEqual(document.activeElement, action);
				assert.deepStrictEqual(list.getSelection(), expectedSelection);
				assert.deepStrictEqual(opened, []);
				return action;
			});
			await pressKey(key);
			assert.ok(page.called);
			const action = await interrupted;
			await page.firstCall.returnValue;
			await timeout(0);
			assert.deepStrictEqual(opened, []);
			assert.deepStrictEqual(list.getSelection(), expectedSelection);
			assert.deepStrictEqual(list.getFocus(), [boundary]);
			assert.strictEqual(document.activeElement, action);
			await pressKey('Home');
			assert.deepStrictEqual(list.getFocus(), [0]);
			assert.deepStrictEqual(list.getSelection(), removeSelection ? [] : [0]);
			assert.deepStrictEqual(opened, removeSelection ? [] : [1]);
		});
	}

	testWithNativeKeys('appending rows after Tab preserves selection navigation', async pressKey => {
		const { instantiationService, listService, runCommand } = createServices();
		const panel = document.body.appendChild($('div'));
		store.add(toDisposable(() => panel.remove()));
		const linkRenderer = { ...renderer, renderTemplate: (container: HTMLElement) => container.appendChild($('a', { href: '#' }, 'Code')) };
		const list: WorkbenchList<number> = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchList<number>, 'test', panel, delegate, [linkRenderer], { selectionNavigation: true }));
		list.layout(100, 300);
		list.splice(0, 0, [0, 1, 2]);
		list.setFocus([0]);
		list.setSelection([0]);
		const opened: number[] = [];
		store.add(list.onDidOpen(e => opened.push(e.element!)));
		store.add(addDisposableListener(panel, 'keydown', event => {
			if (event.key === 'ArrowDown') {
				runCommand('list.focusDown');
			}
		}));
		const links = panel.querySelectorAll('a');
		const visitsLinks = await nativeTabVisits(pressKey, $('a', { href: '#' }, 'Code'));
		links[0].focus();
		if (visitsLinks) {
			await pressKey('Tab');
		} else {
			links[1].focus();
		}
		assert.strictEqual(document.activeElement, links[1]);
		list.splice(3, 0, [3]);
		assert.deepStrictEqual(list.getFocus(), [1]);
		assert.deepStrictEqual(list.getSelection(), [0]);
		assert.deepStrictEqual(opened, []);
		await pressKey('ArrowDown');
		assert.deepStrictEqual(list.getSelection(), [2]);
		assert.deepStrictEqual(opened, [2]);
	});

	for (const { change, selections, expected } of [
		{ change: 'single selection', selections: [[1]], expected: [1] },
		{ change: 'multiple selection', selections: [[0, 1]], expected: [0, 1] },
		{ change: 'cleared selection', selections: [[]], expected: [] },
		{ change: 'reselected original row', selections: [[0, 1], [0]], expected: [0] },
		{ change: 'passive insertion', selections: undefined, expected: [3] }
	]) {
		testWithNativeKeys(`PageDown from a row action respects a ${change} during scrolling`, async pressKey => {
			const { instantiationService, listService, runCommand } = createServices();
			const panel = document.body.appendChild($('div'));
			store.add(toDisposable(() => panel.remove()));
			const actionRenderer = { ...renderer, renderTemplate: (container: HTMLElement) => container.appendChild($('span', { role: 'button', tabindex: 0 }, 'Show')) };
			const list: WorkbenchList<number> = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchList<number>, 'test', panel, delegate, [actionRenderer], { selectionNavigation: true, smoothScrolling: false }));
			list.layout(40, 300);
			list.splice(0, 0, [1, 2, 3, 4, 5]);
			list.setFocus([0]);
			list.setSelection([0]);
			const opened: number[] = [];
			store.add(list.onDidOpen(e => opened.push(e.element!)));
			store.add(addDisposableListener(panel, 'keydown', event => {
				if (event.key === 'PageDown') {
					event.preventDefault();
					runCommand('list.focusPageDown');
				} else if (event.key === 'Home') {
					runCommand('list.focusFirst');
				}
			}));
			const actions = panel.querySelectorAll<HTMLElement>('[role=button]');
			actions[0].focus();
			await pressKey('Tab');
			assert.strictEqual(document.activeElement, actions[1]);
			assert.deepStrictEqual(list.getFocus(), [1]);
			assert.deepStrictEqual(list.getSelection(), [0]);

			// Change the selection or the model while PageDown waits for scrolling.
			const interrupt = Event.toPromise(list.onDidChangeFocus).then(event => {
				assert.deepStrictEqual(event.indexes, []);
				if (selections) {
					for (const selection of selections) {
						list.setSelection(selection);
					}
				} else {
					list.splice(0, 0, [6]);
				}
			});
			const reached = Event.toPromise(Event.filter(list.onDidChangeFocus, e => e.indexes.length > 0));
			await pressKey('PageDown');
			await interrupt;
			await reached;
			await timeout(0);
			assert.deepStrictEqual(list.getFocus(), [3]);
			assert.deepStrictEqual(list.getSelection(), expected);
			assert.deepStrictEqual(opened, selections ? [] : [3]);
			await pressKey('Home');
			assert.deepStrictEqual(list.getFocus(), [0]);
			assert.deepStrictEqual(list.getSelection(), selections ? expected : [0]);
			assert.deepStrictEqual(opened, selections ? [] : [3, 6]);
		});
	}

	testWithNativeKeys('Down can focus the next page placeholder without reading an unresolved item', async pressKey => {
		const { instantiationService, listService, runCommand } = createServices();
		const panel = document.body.appendChild($('div'));
		store.add(toDisposable(() => panel.remove()));
		const pagedRenderer = { ...renderer, renderPlaceholder: () => { } };
		const list = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchPagedList<number>, 'test', panel, delegate, [pagedRenderer], { selectionNavigation: true }));
		list.layout(80, 300);
		const model = new IterativePagedModel({ firstPage: { items: [0, 1], hasMore: true }, getNextPage: () => new Promise<never>(() => { }) });
		const get = spy(model, 'get');
		list.model = model;
		store.add(addDisposableListener(panel, 'keydown', event => {
			if (event.key === 'ArrowDown') {
				runCommand('list.focusDown');
			} else if (event.key === 'Home') {
				runCommand('list.focusFirst');
			}
		}));

		for (const selection of [[], [1]]) {
			list.setFocus([1]);
			list.setSelection(selection);
			list.domFocus();
			await pressKey('ArrowDown');
			assert.deepStrictEqual(list.getFocus(), [2]);
			assert.deepStrictEqual(list.getSelection(), selection);
			await pressKey('Home');
			assert.deepStrictEqual(list.getFocus(), [0]);
			assert.deepStrictEqual(list.getSelection(), selection.length ? [0] : []);
		}
		assert.strictEqual(get.calledWith(2), false);
	});

	for (const key of ['PageDown', 'PageUp']) {
		testWithNativeKeys(`${key} scrolling to a placeholder preserves selection navigation`, async pressKey => {
			const { instantiationService, listService, runCommand } = createServices();
			const panel = document.body.appendChild($('div'));
			store.add(toDisposable(() => panel.remove()));
			const list: WorkbenchPagedList<number> = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchPagedList<number>, 'test', panel, delegate, [{ ...renderer, renderPlaceholder: () => { } }], { selectionNavigation: true, smoothScrolling: false }));
			list.layout(40, 300);
			const down = key === 'PageDown';
			const start = down ? 1 : 4;
			const placeholder = down ? 3 : 2;
			const appended = store.add(new Emitter<number>());
			let length = 6;
			list.model = {
				get length() { return length; },
				onDidIncrementLength: appended.event,
				isResolved: index => index !== placeholder,
				get: index => {
					assert.notStrictEqual(index, placeholder);
					return index + 1;
				},
				resolve: () => new Promise<never>(() => { })
			};
			const opened: number[] = [];
			store.add(list.onDidOpen(e => opened.push(e.element!)));
			store.add(addDisposableListener(panel, 'keydown', event => {
				if (event.key === key || event.key === 'Home') {
					event.preventDefault();
					runCommand(event.key === 'Home' ? 'list.focusFirst' : 'list.focus' + key);
				}
			}));
			list.scrollTop = down ? 0 : 80;
			list.setFocus([start]);
			list.setSelection([start]);
			list.domFocus();
			// A page can arrive while focus is temporarily empty.
			const append = Event.toPromise(list.widget.onDidChangeFocus).then(event => {
				assert.deepStrictEqual(event.indexes, []);
				appended.fire(++length);
			});
			const reached = Event.toPromise(Event.filter(list.widget.onDidChangeFocus, e => e.indexes[0] === placeholder));
			await pressKey(key);
			await append;
			await reached;
			assert.deepStrictEqual(list.getSelection(), [start]);
			assert.deepStrictEqual(opened, []);
			await pressKey('Home');
			assert.deepStrictEqual(list.getSelection(), [0]);
			assert.deepStrictEqual(opened, [1]);

			// A listener deliberately clearing focus during the scroll must still reset navigation.
			list.scrollTop = down ? 0 : 80;
			list.setFocus([start]);
			list.setSelection([start]);
			store.add(Event.once(list.widget.onDidChangeFocus)(() => list.setFocus([])));
			const reachedAgain = Event.toPromise(Event.filter(list.widget.onDidChangeFocus, e => e.indexes[0] === placeholder));
			await pressKey(key);
			await reachedAgain;
			await pressKey('Home');
			assert.deepStrictEqual(list.getFocus(), [0]);
			assert.deepStrictEqual(list.getSelection(), [start]);
			assert.deepStrictEqual(opened, [1]);
		});
	}

	test('Shift+Arrow starts a new tree selection when the focus moved away from the selection', () => {
		const { instantiationService, listService, runCommand } = createServices();
		const tree = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchObjectTree<number>, 'test', $('div'), delegate, [renderer], { accessibilityProvider }));
		tree.layout(200);
		tree.setChildren(null, [{ element: 0, children: [{ element: 1 }, { element: 2 }, { element: 3 }] }]);

		// The folder is selected and a plain arrow key moved the focus to its first child
		tree.setSelection([0]);
		tree.setFocus([1]);

		runCommand('list.expandSelectionDown');
		const afterFirst = tree.getSelection();
		runCommand('list.expandSelectionDown');
		const afterSecond = tree.getSelection();
		runCommand('list.expandSelectionUp');

		assert.deepStrictEqual({ afterFirst, afterSecond, afterShrink: tree.getSelection() }, {
			afterFirst: [1, 2],
			afterSecond: [1, 2, 3],
			afterShrink: [1, 2],
		});
	});

	test('Shift+Arrow starts a new list selection when the focus moved away from the selection', () => {
		const { instantiationService, listService, runCommand } = createServices();
		const list = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchList<number>, 'test', $('div'), delegate, [renderer], { accessibilityProvider }));
		list.layout(200);
		list.splice(0, 0, [0, 1, 2, 3]);
		list.setSelection([0]);
		list.setFocus([1]);

		runCommand('list.expandSelectionDown');

		assert.deepStrictEqual(list.getSelection(), [1, 2]);
	});

	// Items that are multiples of 10 are headers that can't be selected
	const identityProvider: IIdentityProvider<number> = {
		getId: element => String(element),
		getGroupId: element => element % 10 === 0 ? NotSelectableGroupId : 1,
	};

	test('Shift+Arrow from a tree header does not select the header', () => {
		const { instantiationService, listService, runCommand } = createServices();
		const tree = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchObjectTree<number>, 'test', $('div'), delegate, [renderer], { accessibilityProvider, identityProvider }));
		tree.layout(200);
		tree.setChildren(null, [{ element: 10 }, { element: 11 }, { element: 12 }]);
		tree.setFocus([10]);

		runCommand('list.expandSelectionDown');

		assert.deepStrictEqual(tree.getSelection(), [11]);
	});

	test('Shift+Arrow keeps the list selection when it crosses a header', () => {
		const { instantiationService, listService, runCommand } = createServices();
		const list = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchList<number>, 'test', $('div'), delegate, [renderer], { accessibilityProvider, identityProvider }));
		list.layout(200);
		list.splice(0, 0, [11, 20, 21]);
		list.setSelection([0]);
		list.setFocus([0]);

		runCommand('list.expandSelectionDown');
		runCommand('list.expandSelectionDown');

		assert.deepStrictEqual(list.getSelection(), [0, 2]);
	});
});
