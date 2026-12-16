/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { IActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Action } from '../../../../../base/common/actions.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SCMHistoryItemRefsActionViewItem, SCMRepositoryActionViewItem } from '../../browser/scmHistoryViewPane.js';
import { ISCMHistoryProvider } from '../../common/history.js';
import { ISCMProvider, ISCMRepository } from '../../common/scm.js';

suite('SCMHistoryViewPane - title action view items', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createRepository(): ISCMRepository {
		const provider = upcastPartial<ISCMProvider>({
			name: 'repo-a',
			historyProvider: observableValue<ISCMHistoryProvider | undefined>('historyProvider', undefined)
		});

		return upcastPartial<ISCMRepository>({ provider });
	}

	function render(viewItem: SCMRepositoryActionViewItem | SCMHistoryItemRefsActionViewItem) {
		const container = document.createElement('div');
		viewItem.render(container);

		return {
			label: container.querySelector('.name')?.textContent,
			keybinding: container.querySelector('.keybinding')?.textContent
		};
	}

	test('repository picker does not render its keybinding next to the label', () => {
		const action = store.add(new Action('workbench.scm.action.graph.pickRepository', 'Select Repository'));
		const options: IActionViewItemOptions = { keybinding: 'Shift+Alt+J' };
		const viewItem = store.add(new SCMRepositoryActionViewItem(createRepository(), action, options));

		assert.deepStrictEqual(render(viewItem), { label: 'repo-a', keybinding: undefined });
	});

	test('history item reference picker does not render its keybinding next to the label', () => {
		const action = store.add(new Action('workbench.scm.action.graph.pickHistoryItemRefs', 'Select History Item References'));
		const options: IActionViewItemOptions = { keybinding: 'Shift+Alt+K' };
		const viewItem = store.add(new SCMHistoryItemRefsActionViewItem(createRepository(), 'all', action, options));

		assert.deepStrictEqual(render(viewItem), { label: 'All', keybinding: undefined });
	});
});
