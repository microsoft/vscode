/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
