/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Color } from '../../../../../base/common/color.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../common/core/range.js';
import { withTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { ColorPickerModel } from '../../browser/colorPickerModel.js';
import { updateEditorModel } from '../../browser/colorPickerParticipantUtils.js';

suite('colorPickerParticipantUtils', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('updateEditorModel does not leave tracked ranges in the text model', () => {
		withTestCodeEditor('color: red;', {}, editor => {
			const model = editor.getModel();
			const decorationCount = model.getAllDecorations().length;
			const colorPickerModel = store.add(new ColorPickerModel(Color.red, [{ label: 'green' }], 0));
			const range = updateEditorModel(editor, new Range(1, 8, 1, 11), colorPickerModel);
			assert.deepStrictEqual(
				{ colorText: model.getValueInRange(range), decorationCount: model.getAllDecorations().length },
				{ colorText: 'green', decorationCount }
			);
		});
	});

	test('updateEditorModel removes the tracked range when its edit detaches the text model', () => {
		withTestCodeEditor('color: red;', {}, editor => {
			const model = editor.getModel();
			store.add(editor.onDidChangeModelContent(() => editor.setModel(null)));
			const colorPickerModel = store.add(new ColorPickerModel(Color.red, [{ label: 'green' }], 0));
			const range = updateEditorModel(editor, new Range(1, 8, 1, 11), colorPickerModel);
			assert.deepStrictEqual(
				{ colorText: model.getValueInRange(range), decorationCount: model.getAllDecorations().length },
				{ colorText: 'green', decorationCount: 0 }
			);
		});
	});

	test('updateEditorModel removes the tracked range when the edits overlap', () => {
		withTestCodeEditor('color: red;', {}, editor => {
			const model = editor.getModel();
			const decorationCount = model.getAllDecorations().length;
			const presentation = { label: 'green', additionalTextEdits: [{ range: new Range(1, 1, 1, 9), text: '' }] };
			const colorPickerModel = store.add(new ColorPickerModel(Color.red, [presentation], 0));
			assert.throws(() => updateEditorModel(editor, new Range(1, 8, 1, 11), colorPickerModel), /Overlapping ranges/);
			assert.strictEqual(model.getAllDecorations().length, decorationCount);
		});
	});
});
