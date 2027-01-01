/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { getBaseLayerHoverDelegate, setBaseLayerHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate2.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ListSettingWidget } from '../../browser/settingsWidgets.js';

suite('ListSettingWidget', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the hover of the dropdown when canceling the edit', () => {
		const hovers = new Set<HTMLElement>();
		const previous = getBaseLayerHoverDelegate();
		setBaseLayerHoverDelegate({
			...previous,
			setupManagedHover: (delegate, target, content) => {
				const hover = previous.setupManagedHover(delegate, target, content);
				if (!target.classList.contains('monaco-select-box')) {
					return hover;
				}
				hovers.add(target);
				return { ...hover, dispose: () => { hover.dispose(); hovers.delete(target); } };
			},
		});
		disposables.add(toDisposable(() => setBaseLayerHoverDelegate(previous)));

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const container = $('div');
		const widget = disposables.add(instantiationService.createInstance(ListSettingWidget, container));
		widget.setValue([{ value: { type: 'enum', data: 'one', options: [{ value: 'one' }, { value: 'two' }] } }]);

		container.querySelector<HTMLElement>('.setting-list-row .codicon-settings-edit')!.click();
		const editing = hovers.size;
		widget.cancelEdit();

		assert.deepStrictEqual({ editing, canceled: hovers.size }, { editing: 1, canceled: 0 });
	});
});
