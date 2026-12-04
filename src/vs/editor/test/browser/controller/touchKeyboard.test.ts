/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TouchKeyboard } from '../../../browser/controller/touchKeyboard.js';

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

	test('a drag ending near its origin does not unlock the input', () => {
		assert.strictEqual(keyboard.allowTap(40, false), false);
		input.focus();
		assert.notStrictEqual(document.activeElement, input);
		assert.strictEqual(keyboard.allowTap(2, false), true);
		input.focus();
		assert.strictEqual(document.activeElement, input);
	});

	test('dismissal releases focus until the next tap', () => {
		keyboard.allowTap(0, false);
		input.focus();
		resize(730);
		resize(773);
		assert.strictEqual(document.activeElement, input);
		resize(436);
		resize(773);
		assert.notStrictEqual(document.activeElement, input);
		input.focus();
		assert.notStrictEqual(document.activeElement, input);
		keyboard.allowTap(0, false);
		input.focus();
		assert.strictEqual(document.activeElement, input);
	});

	test('a read-only tap permits selection but leaves the keyboard dismissed', () => {
		keyboard.allowTap(0, false);
		input.focus();
		assert.strictEqual(keyboard.allowTap(0, true), true);
		assert.strictEqual(input.inert, true);
	});

	test('physical keyboard navigation can still focus the editor', () => {
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
		input.focus();
		assert.strictEqual(document.activeElement, input);
	});
});
