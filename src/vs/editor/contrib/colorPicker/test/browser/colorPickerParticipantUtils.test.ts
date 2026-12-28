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
			const model = editor.getModel()!;
			const initialDecorationCount = model.getAllDecorations().length;
			let range = new Range(1, 8, 1, 11);
			for (const label of ['green', 'rgb(0, 0, 255)', 'red']) {
				const colorPickerModel = store.add(new ColorPickerModel(Color.red, [{ label }], 0));
				range = updateEditorModel(editor, range, colorPickerModel);
				assert.strictEqual(model.getValueInRange(range), label);
			}
			assert.strictEqual(model.getValue(), 'color: red;');
			assert.strictEqual(model.getAllDecorations().length, initialDecorationCount);
		});
	});
});
