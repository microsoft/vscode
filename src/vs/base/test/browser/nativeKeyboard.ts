/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../browser/dom.js';

// The browser and Electron runners supply trusted key input, including browser default actions.
type PressKey = (key: string) => Promise<void>;
declare const __pressKeyInTests: PressKey | undefined;

export function testWithNativeKeys(title: string, run: (pressKey: PressKey) => Promise<void>): void {
	test(title, async function () {
		if (typeof __pressKeyInTests !== 'function') {
			return this.skip();
		}
		await run(__pressKeyInTests);
	});
}

// Browser and OS keyboard settings can skip anchors and buttons even with tabindex="0".
export async function nativeTabVisits(pressKey: PressKey, control: HTMLElement): Promise<boolean> {
	const start = $('input');
	const end = $('input');
	const reference = document.body.appendChild($('div', {}, start, control, end));
	try {
		start.focus();
		await pressKey('Tab');
		assert.ok(document.activeElement === control || document.activeElement === end);
		return document.activeElement === control;
	} finally {
		reference.remove();
	}
}
