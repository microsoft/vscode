/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, isActiveElement } from '../../../../base/browser/dom.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { IIdentityProvider, IListRenderer, IListVirtualDelegate, NotSelectableGroupId } from '../../../../base/browser/ui/list/list.js';
import { ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IListService, WorkbenchList, WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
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

	for (const [command, start, scrollTop] of [['list.focusPageDown', 1, 0], ['list.focusPageUp', 4, 80]] as const) {
		test(`${command} does not restore explicitly cleared focus (#353401)`, async () => {
			const { instantiationService, listService, runCommand } = createServices();
			const container = mainWindow.document.body.appendChild($('div'));
			store.add(toDisposable(() => container.remove()));
			const input = container.appendChild($('input'));
			const list = store.add(instantiationService.createInstance(WorkbenchList<number>, 'test', container.appendChild($('div')), delegate, [renderer], { accessibilityProvider, selectionNavigation: true }));
			listService.lastFocusedList = list;
			list.layout(40);
			list.splice(0, 0, [0, 1, 2, 3, 4, 5]);
			list.scrollTop = scrollTop;
			list.setFocus([start]);
			list.setSelection([start]);
			list.domFocus();
			let opened = false;
			store.add(list.onDidOpen(() => opened = true));

			const cleared = Event.toPromise(list.onDidChangeFocus);
			runCommand(command);
			await cleared;
			list.setFocus([]);
			input.focus();
			await timeout(0);

			assert.deepStrictEqual({ focus: list.getFocus(), selection: list.getSelection(), opened, inputFocused: isActiveElement(input) }, {
				focus: [], selection: [start], opened: false, inputFocused: true
			});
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

	suite('Recursive collapse', () => {
		const key = 'workbench.tree.collapseRecursive';

		function createTree(enabled?: boolean) {
			const { instantiationService, listService, runCommand } = createServices();
			const configuration = new TestConfigurationService({ [key]: enabled });
			instantiationService.stub(IConfigurationService, configuration);
			const tree = listService.lastFocusedList = store.add(instantiationService.createInstance(WorkbenchObjectTree<number>, 'test', $('div'), delegate, [renderer], { accessibilityProvider }));
			tree.layout(200);
			tree.setChildren(null, [{ element: 1, children: [{ element: 2, children: [{ element: 3, children: [{ element: 4 }] }] }] }]);
			tree.setFocus([1]);
			const expanded = () => [1, 2, 3].filter(element => !tree.isCollapsed(element));
			return { tree, configuration, runCommand, expanded };
		}

		test('Alt reverses collapse but not expansion, including after a setting change', async () => {
			const { tree, configuration, expanded } = createTree();
			const click = (altKey = false) => {
				const twistie = tree.getHTMLElement().querySelector('.monaco-list-row[data-index="0"] .monaco-tl-twistie')!;
				twistie.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey }));
				return expanded();
			};

			const normal = click();
			click();
			const alt = click(true);
			await configuration.setUserConfiguration(key, true);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: candidate => candidate === key,
			});
			const altOpen = click(true);
			const altCollapse = click(true);
			click();
			const collapse = click();
			const reopen = click();

			assert.deepStrictEqual({ normal, alt, altOpen, altCollapse, collapse, reopen }, {
				normal: [2, 3], alt: [], altOpen: [1, 2, 3], altCollapse: [2, 3], collapse: [], reopen: [1],
			});
		});

		test('keyboard collapse and toggle honor the setting without changing explicit collapse requests', () => {
			const { tree, runCommand, expanded } = createTree(true);
			runCommand('list.collapse');
			const collapsed = expanded();
			runCommand('list.toggleExpand');
			const reopened = expanded();
			tree.expandAll();
			runCommand('list.toggleExpand');
			const toggled = expanded();
			tree.expandAll();
			tree.collapse(1, false);
			const shallow = expanded();
			runCommand('list.collapseAll');
			assert.deepStrictEqual({ collapsed, reopened, toggled, shallow, all: expanded() }, {
				collapsed: [], reopened: [1], toggled: [], shallow: [2, 3], all: [],
			});
		});

		test('Left on a collapsed folder moves to its parent without collapsing hidden descendants', () => {
			const { tree, runCommand, expanded } = createTree(true);
			tree.collapse(2, false);
			tree.setFocus([2]);
			runCommand('list.collapse');
			assert.deepStrictEqual({ focus: tree.getFocus(), expanded: expanded() }, { focus: [1], expanded: [1, 3] });
		});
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
