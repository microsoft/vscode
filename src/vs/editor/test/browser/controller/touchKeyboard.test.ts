/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TouchKeyboard } from '../../../browser/controller/touchKeyboard.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { instantiateTextModel } from '../../common/testTextModel.js';
import { createCodeEditorServices } from '../testCodeEditor.js';

suite('TouchKeyboard', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let input: HTMLTextAreaElement;
	let viewport: EventTarget & { width: number; height: number };
	let keyboard: TouchKeyboard;

	setup(() => {
		input = document.createElement('textarea');
		document.body.appendChild(input);
		viewport = Object.assign(new EventTarget(), { width: 412, height: 773 });
		keyboard = store.add(new TouchKeyboard([input], viewport as VisualViewport));
	});

	teardown(() => input.remove());

	function resize(height: number): void {
		viewport.height = height;
		viewport.dispatchEvent(new Event('resize'));
	}

	test('a swipe can release stale focus without disabling future focus', () => {
		input.focus();
		assert.strictEqual(keyboard.allowTap(40), false);
		assert.notStrictEqual(document.activeElement, input);
		assert.strictEqual(keyboard.allowTap(2), true);
		input.focus();
		assert.strictEqual(document.activeElement, input);
	});

	test('dismissal releases touch focus but small viewport changes do not', () => {
		keyboard.allowTap(0);
		input.focus();
		resize(730);
		resize(773);
		assert.strictEqual(document.activeElement, input);
		resize(436);
		keyboard.onScroll(90);
		assert.strictEqual(document.activeElement, input);
		resize(773);
		assert.notStrictEqual(document.activeElement, input);
	});

	test('the keyboard can already be open when the editor is created', () => {
		keyboard.dispose();
		viewport.height = 436;
		const second = store.add(new TouchKeyboard([input], viewport as VisualViewport));
		second.allowTap(0);
		input.focus();
		resize(773);
		assert.notStrictEqual(document.activeElement, input);
	});

	test('new editors and keyboard-command transfers accept focus without a touch', () => {
		const find = document.body.appendChild(document.createElement('input'));
		try {
			find.focus();
			input.focus(); // Quick Open creates an editor and calls focus programmatically.
			assert.strictEqual(document.activeElement, input);
			keyboard.onScroll(20);
			find.focus();
			input.focus(); // Return from Find without a Tab event.
			assert.strictEqual(document.activeElement, input);
			assert.strictEqual(input.inert, false);
		} finally {
			find.remove();
		}
	});

	test('read-only taps retain focus and suppress software input only while read-only', () => {
		keyboard.setReadOnly(true);
		assert.strictEqual(keyboard.allowTap(0), true);
		input.focus();
		keyboard.onScroll(20);
		assert.strictEqual(document.activeElement, input);
		assert.strictEqual(input.inputMode, 'none');
		keyboard.setReadOnly(false);
		assert.strictEqual(input.hasAttribute('inputmode'), false);
	});

	test('a read-only buffer can focus and copy its model selection', () => {
		const services = createCodeEditorServices(store);
		const model = store.add(instantiateTextModel(services, 'copy this text'));
		const container = document.body.appendChild(document.createElement('div'));
		try {
			const editor = store.add(services.createInstance(CodeEditorWidget, container, { readOnly: true, editContext: false }, { contributions: [] }));
			editor.setModel(model);
			editor.focus();
			assert.strictEqual(editor.hasTextFocus(), true);
			editor.setSelection({ startLineNumber: 1, startColumn: 6, endLineNumber: 1, endColumn: 10 });
			const clipboardData = new DataTransfer();
			document.activeElement!.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
			assert.strictEqual(clipboardData.getData('text/plain'), 'this');
		} finally {
			container.remove();
		}
	});
});
