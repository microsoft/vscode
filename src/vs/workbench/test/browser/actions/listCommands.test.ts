/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../base/browser/dom.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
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
});
