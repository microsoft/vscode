/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CallHierarchyTreePeekWidget } from '../../browser/callHierarchyPeek.js';

suite('CallHierarchyTreePeekWidget', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('releases a preview model that loads after the widget is disposed', async () => {
		const previewDisposable = new DisposableStore();
		const item = { uri: URI.file('/file.txt') };
		let disposeCount = 0;
		let setModelCount = 0;
		const widget: { _updatePreview(): Promise<void> } = Object.assign(Object.create(CallHierarchyTreePeekWidget.prototype), {
			_tree: { getFocus: () => [{ item, model: { root: item } }] },
			_editor: { setModel: () => setModelCount++ },
			_previewDisposable: previewDisposable,
			_textModelService: { createModelReference: async () => ({ object: {}, dispose: () => disposeCount++ }) }
		});

		const updated = widget._updatePreview();
		previewDisposable.dispose();
		await updated;

		assert.deepStrictEqual({ disposeCount, setModelCount }, { disposeCount: 1, setModelCount: 0 });
	});
});
