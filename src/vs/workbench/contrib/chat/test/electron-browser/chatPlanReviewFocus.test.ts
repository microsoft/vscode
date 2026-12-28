/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ipcRenderer } from '../../../../../base/parts/sandbox/electron-browser/globals.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import '../../browser/widget/chatContentParts/media/chatPlanReview.css';

/** Focus styles only match while the document has focus, so give the test's web contents real focus. */
async function setWebContentsFocus(focused: boolean): Promise<void> {
	const changed = mainWindow.document.hasFocus() === focused
		? undefined
		: new Promise<void>(resolve => mainWindow.addEventListener(focused ? dom.EventType.FOCUS : dom.EventType.BLUR, () => resolve(), { once: true }));
	await ipcRenderer.invoke('vscode:test-set-web-contents-focus', focused);
	await changed;
}

suite('ChatPlanReviewPart - focused suggestion', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => setWebContentsFocus(true));

	test('a suggested action\'s keyboard focus does not look like its suggestion marker', () => {
		const root = dom.append(mainWindow.document.body, dom.$('.monaco-workbench'));
		root.style.setProperty('--vscode-focusBorder', '#007fd4');
		store.add(toDisposable(() => root.remove()));
		const container = dom.append(dom.append(root, dom.$('.interactive-session')), dom.$('.chat-plan-review-container'));
		// A button, and a split button's wrapper, whose focus is in one of its own buttons.
		const button = dom.append(container, dom.$('a.monaco-button.chat-plan-review-suggested-action', { tabIndex: 0 }));
		const split = dom.append(container, dom.$('.monaco-button-dropdown.chat-plan-review-suggested-action'));
		const primary = dom.append(split, dom.$('a.monaco-button', { tabIndex: 0 }));
		const outline = (element: HTMLElement) => mainWindow.getComputedStyle(element).outlineStyle;
		const unfocused = [outline(button), outline(split)];
		button.focus();
		const buttonFocused = outline(button);
		primary.focus();
		assert.deepStrictEqual({ unfocused, focused: [buttonFocused, outline(split), outline(primary)] }, { unfocused: ['dashed', 'dashed'], focused: ['solid', 'none', 'solid'] });
	});
});
