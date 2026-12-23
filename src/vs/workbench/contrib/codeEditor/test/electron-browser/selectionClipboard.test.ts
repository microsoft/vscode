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
import { Range } from '../../../../../editor/common/core/range.js';
import { DragAndDropController } from '../../../../../editor/contrib/dnd/browser/dnd.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { SelectionClipboard } from '../../electron-browser/selectionClipboard.js';

suite('SelectionClipboard', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	function createSelectionEditor(clipboard: TestClipboardService) {
		const container = document.body.appendChild(document.createElement('div'));
		container.style.cssText = 'position: fixed; top: 0; left: 0; width: 400px; height: 80px';
		store.add(toDisposable(() => container.remove()));
		const sibling = document.body.appendChild(document.createElement('div'));
		sibling.style.cssText = 'position: fixed; top: 0; left: 400px; width: 40px; height: 80px';
		store.add(toDisposable(() => sibling.remove()));
		const editor = store.add(createCodeEditorServices(store).createInstance(CodeEditorWidget, container, { editContext: false }, { contributions: [] }));
		editor.setModel(store.add(createTextModel('alpha beta')));
		editor.layout({ width: 400, height: 80 });
		editor.render(true);
		store.add(new SelectionClipboard(editor, clipboard));

		const line = container.querySelector('.view-line span span')!;
		const at = (column: number): PointerEventInit => {
			const { left, top, height } = editor.getScrolledVisiblePosition({ lineNumber: 1, column })!;
			return { bubbles: true, cancelable: true, clientX: left + 1, clientY: top + height / 2, button: 0, buttons: 1, pointerId: 7, pointerType: 'mouse', detail: 1 };
		};
		const press = (column: number, shiftKey = false) => {
			// A synthetic pointer has no native capture, exercising the drag monitor's window fallback.
			const down = { ...at(column), shiftKey };
			line.dispatchEvent(new PointerEvent('pointerdown', down));
			line.dispatchEvent(new MouseEvent('mousedown', down));
		};
		const selectBeta = () => {
			press(7);
			line.dispatchEvent(new PointerEvent('pointermove', at(9)));
			line.dispatchEvent(new PointerEvent('pointermove', at(11)));
		};
		const release = (outside: boolean, column = 11, shiftKey = false) => {
			const target = outside ? sibling : line;
			const up = { ...at(column), ...(outside ? { clientX: 410 } : {}), buttons: 0, shiftKey };
			target.dispatchEvent(new PointerEvent('pointerup', up));
			target.dispatchEvent(new MouseEvent('mouseup', up));
		};
		const moveOutside = (buttons: number) => sibling.dispatchEvent(new PointerEvent('pointermove', { ...at(11), clientX: 410, button: -1, buttons }));
		return { editor, line, press, selectBeta, release, moveOutside };
	}

	function startSelection() {
		const clipboard = new TestClipboardService();
		const writeText = sinon.spy(clipboard, 'writeText');
		const fixture = createSelectionEditor(clipboard);
		fixture.selectBeta();
		assert.strictEqual(fixture.editor.getModel()!.getValueInRange(fixture.editor.getSelection()!), 'beta');
		assert.strictEqual(writeText.callCount, 0);
		return { ...fixture, writeText };
	}

	for (const outside of [false, true]) {
		(isLinux ? test : test.skip)(`publishes the final mouse selection on release ${outside ? 'outside' : 'inside'} the editor`, () => {
			const { line, writeText, release } = startSelection();
			line.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
			assert.strictEqual(writeText.callCount, 0);
			release(outside);
			assert.deepStrictEqual(writeText.args, [['beta', 'selection']]);
		});
	}

	(isLinux ? test : test.skip)('publishes when a move outside the editor reports that the left button was released', () => {
		const { moveOutside, release, writeText } = startSelection();
		moveOutside(0);
		assert.deepStrictEqual(writeText.args, [['beta', 'selection']]);
		release(true);
		assert.strictEqual(writeText.callCount, 1);
	});

	(isLinux ? test : test.skip)('does not flush when a move reports another button pressed with the left button', () => {
		const { moveOutside, writeText } = startSelection();
		moveOutside(3);
		assert.strictEqual(writeText.callCount, 0);
	});

	for (const cancellation of ['Escape', 'layout change']) {
		(isLinux ? test : test.skip)(`does not flush after ${cancellation} cancels the drag`, () => {
			const { editor, writeText, release } = startSelection();
			if (cancellation === 'Escape') {
				document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
			} else {
				editor.layout({ width: 400, height: 120 });
				editor.render(true);
			}
			release(true);
			assert.strictEqual(writeText.callCount, 0);
		});
	}

	for (const selectWord of [true, false]) {
		(isLinux ? test : test.skip)(selectWord ? 'an older editor timer cannot overwrite a newer mouse selection' : 'an empty click in another editor preserves the pending selection', () => {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			const clipboard = new TestClipboardService();
			const writeText = sinon.spy(clipboard, 'writeText');
			const first = createSelectionEditor(clipboard);
			const second = createSelectionEditor(clipboard);
			first.editor.setSelection(new Range(1, 1, 1, 6), 'keyboard');
			clock.tick(45);
			if (selectWord) {
				second.selectBeta();
			} else {
				second.press(11);
			}
			second.release(false);
			clock.tick(100);
			assert.deepStrictEqual(writeText.args, [[selectWord ? 'beta' : 'alpha', 'selection']]);
		});
	}

	(isLinux ? test : test.skip)('Shift-click inside a selection publishes the shortened range on release', () => {
		const clipboard = new TestClipboardService();
		const writeText = sinon.spy(clipboard, 'writeText');
		const { editor, press, release } = createSelectionEditor(clipboard);
		store.add(new DragAndDropController(editor));
		editor.setSelection(new Range(1, 1, 1, 11));
		press(6, true);
		release(false, 6, true);
		assert.deepStrictEqual(writeText.args, [['alpha', 'selection']]);
	});
});
