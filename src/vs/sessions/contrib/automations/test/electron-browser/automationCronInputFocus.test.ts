/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../base/browser/dom.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ipcRenderer } from '../../../../../base/parts/sandbox/electron-browser/globals.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { AutomationCronInput } from '../../browser/automationCronInput.js';
import '../../browser/media/automationDialog.css';

async function setWebContentsFocus(focused: boolean): Promise<void> {
	const changed = mainWindow.document.hasFocus() === focused
		? undefined
		: new Promise<void>(resolve => mainWindow.addEventListener(focused ? DOM.EventType.FOCUS : DOM.EventType.BLUR, () => resolve(), { once: true }));
	await ipcRenderer.invoke('vscode:test-set-web-contents-focus', focused);
	await changed;
}

suite('Automation cron caption visibility', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create() {
		const container = DOM.append(mainWindow.document.body, DOM.$('div'));
		container.style.position = 'fixed';
		container.style.top = '20px';
		container.style.left = '20px';
		container.style.width = '500px';
		store.add(toDisposable(() => container.remove()));
		store.add(new AutomationCronInput(container, '0 9 * * *', Intl.DateTimeFormat().resolvedOptions().timeZone, new class extends mock<IContextViewService>() { }, NullHoverService));
		const elements = Array.from(container.querySelectorAll<HTMLInputElement>('input'));
		const captions = Array.from(container.querySelectorAll<HTMLElement>('.automation-cron-caption'));
		const visibleCaptions = () => captions.map(caption => mainWindow.getComputedStyle(caption).visibility);
		return { container, elements, visibleCaptions };
	}

	setup(async () => {
		await setWebContentsFocus(true);
		await ipcRenderer.invoke('vscode:test-pointer-leave');
	});

	teardown(async () => {
		await ipcRenderer.invoke('vscode:test-pointer-leave');
		await setWebContentsFocus(true);
	});

	test('shows only the focused field caption until focus leaves the cron input', () => {
		const { container, elements, visibleCaptions } = create();
		container.style.pointerEvents = 'none';
		const initial = visibleCaptions();
		const focused = elements.map(element => {
			element.focus();
			return visibleCaptions();
		});
		const outside = DOM.append(container, DOM.$('input'));
		outside.focus();
		assert.deepStrictEqual({ initial, focused, outside: visibleCaptions() }, {
			initial: elements.map(() => 'hidden'),
			focused: elements.map((_, focusedIndex) => elements.map((_, index) => index === focusedIndex ? 'visible' : 'hidden')),
			outside: elements.map(() => 'hidden'),
		});
	});
});
