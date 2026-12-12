/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';
import { insertFinalNewLine } from '../../browser/insertFinalNewLineCommand.js';

suite('Editor Contrib - Insert Final New Line', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('inserts a final new line only when it is missing', () => {
		const result = ['foo', 'foo\n  ', 'foo\n', 'foo\r\nbar', ''].map(text => {
			const model = createTextModel(text);
			const edit = insertFinalNewLine(model);
			if (edit) {
				model.applyEdits([edit]);
			}
			const value = model.getValue();
			model.dispose();
			return value;
		});

		assert.deepStrictEqual(result, ['foo\n', 'foo\n  \n', 'foo\n', 'foo\r\nbar\r\n', '']);
	});
});
