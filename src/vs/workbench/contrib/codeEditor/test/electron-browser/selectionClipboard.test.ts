/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { isLinux } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { SelectionClipboard } from '../../electron-browser/selectionClipboard.js';

suite('SelectionClipboard', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	(isLinux ? test : test.skip)('publishes the final mouse selection on left button release', () => {
		const container = document.body.appendChild(document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const editor = store.add(createCodeEditorServices(store).createInstance(CodeEditorWidget, container, {}, { contributions: [] }));
		editor.setModel(store.add(createTextModel('alpha beta')));
		editor.layout({ width: 400, height: 80 });
		editor.render(true);
		const clipboard = new TestClipboardService();
		const writeText = sinon.spy(clipboard, 'writeText');
		store.add(new SelectionClipboard(editor, clipboard));

		editor.setSelection(new Selection(1, 1, 1, 6), 'mouse');
		editor.setSelection(new Selection(1, 7, 1, 11), 'mouse');
		const viewLines = container.querySelector('.view-lines')!;
		viewLines.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
		assert.strictEqual(writeText.callCount, 0);

		viewLines.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
		assert.deepStrictEqual(writeText.args, [['beta', 'selection']]);
	});
});
