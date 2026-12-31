/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getEditorGroupKeyRepeatInfo } from '../../browser/editorAccessibilityHelp.js';

suite('EditorAccessibilityHelp', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('names the default shortcuts of Focus and Move Editor Group, the only ones whose arrow alone then repeats them, not the current ones', () => {
		const info = getEditorGroupKeyRepeatInfo();
		assert.deepStrictEqual(['Ctrl+K Ctrl+arrow', 'Cmd+K Cmd+arrow', 'Ctrl+K arrow', 'Cmd+K arrow', '<keybinding:'].map(text => info.includes(text)), [true, true, true, true, false]);
	});
});