/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { DisposableStore, IReference } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { CallHierarchyTreePeekWidget } from '../../browser/callHierarchyPeek.js';

interface ITestCallHierarchyTreePeekWidget {
	_updatePreview(): Promise<void>;
}

suite('CallHierarchyTreePeekWidget', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('releases a preview model that loads after the widget is disposed', async () => {
		const deferred = new DeferredPromise<IReference<IResolvedTextEditorModel>>();
		const previewDisposable = new DisposableStore();
		let setModelCount = 0;
		const uri = URI.file('/file.txt');
		const widget: ITestCallHierarchyTreePeekWidget = Object.assign(Object.create(CallHierarchyTreePeekWidget.prototype), {
			_tree: { getFocus: () => [{ item: { uri }, model: { root: { uri } } }] },
			_editor: { setModel: () => setModelCount++ },
			_previewDisposable: previewDisposable,
			_textModelService: new class extends mock<ITextModelService>() {
				override createModelReference() { return deferred.p; }
			}
		});

		const updated = widget._updatePreview();
		previewDisposable.dispose();
		let disposeCount = 0;
		deferred.complete({ object: new class extends mock<IResolvedTextEditorModel>() { }, dispose: () => disposeCount++ });
		await updated;

		assert.deepStrictEqual({ disposeCount, setModelCount }, { disposeCount: 1, setModelCount: 0 });
	});
});
