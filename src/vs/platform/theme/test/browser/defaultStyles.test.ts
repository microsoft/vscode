/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getWindow } from '../../../../base/browser/dom.js';
import { getMenuWidgetCSS } from '../../../../base/browser/ui/menu/menu.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { defaultMenuStyles } from '../../browser/defaultStyles.js';

suite('Default theme styles', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('menu border falls back to editor widget border when menu.border is undefined', () => {
		const styleElement = document.createElement('style');
		styleElement.textContent = getMenuWidgetCSS(defaultMenuStyles, false);
		document.head.appendChild(styleElement);
		disposables.add(toDisposable(() => styleElement.remove()));

		const menu = document.createElement('div');
		menu.classList.add('monaco-menu');
		menu.style.setProperty('--vscode-strokeThickness', '1px');
		menu.style.setProperty('--vscode-menu-border', 'var(--vscode-menu-border)');
		menu.style.setProperty('--vscode-editorWidget-border', 'rgb(12, 34, 56)');
		document.body.appendChild(menu);
		disposables.add(toDisposable(() => menu.remove()));

		const style = getWindow(menu).getComputedStyle(menu);
		assert.deepStrictEqual([style.borderTopStyle, style.borderTopWidth, style.borderTopColor], ['solid', '1px', 'rgb(12, 34, 56)']);
	});
});
