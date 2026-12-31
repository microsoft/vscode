/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { ReferenceWidget } from '../../../../../editor/contrib/gotoSymbol/browser/peek/referencesWidget.js';
import { ReferencesModel } from '../../../../../editor/contrib/gotoSymbol/browser/referencesModel.js';
import { IPeekViewService } from '../../../../../editor/contrib/peekView/browser/peekView.js';
import { instantiateTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('ReferenceWidget', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases the text model of a file that loads after the widget is closed', async () => {
		let referenceCount = 0;
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IPeekViewService, upcastPartial<IPeekViewService>({ addExclusiveWidget: () => { } }));
		instantiationService.stub(ITextModelService, new class extends mock<ITextModelService>() {
			override async createModelReference() {
				referenceCount++;
				return { object: upcastPartial<IResolvedTextEditorModel>({}), dispose: () => { referenceCount--; } };
			}
		});
		const editor = disposables.add(instantiateTestCodeEditor(instantiationService, null));
		const range = new Range(1, 1, 1, 1);
		const model = new ReferencesModel([{ uri: URI.file('/a'), range }, { uri: URI.file('/b'), range }], '');
		const widget = instantiationService.createInstance(ReferenceWidget, editor, false, { ratio: 0.7, heightInLines: 10 });
		await widget.setModel(model);
		widget.setSelection(model.references[0]); // expands the file, which loads it
		const isLoading = referenceCount > 0;
		widget.dispose();
		model.dispose();
		await timeout(0);

		assert.deepStrictEqual({ isLoading, referenceCount }, { isLoading: true, referenceCount: 0 });
	});
});
