/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../base/browser/dom.js';
import { ActionBar } from '../../../base/browser/ui/actionbar/actionbar.js';
import { Menu, unthemedMenuStyles } from '../../../base/browser/ui/menu/menu.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Action, Separator } from '../../../base/common/actions.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import '../../browser/media/phoneLayout.css';

suite('Sessions - Phone Layout', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps menu separators compact and toolbar actions tappable', () => {
		const host = append(mainWindow.document.body, $('.monaco-workbench.agent-sessions-workbench'));
		store.add(toDisposable(() => host.remove()));
		const menuHost = append(host, $('.context-view'));
		store.add(new Menu(menuHost, [
			store.add(new Action('copy', 'Copy')),
			new Separator(),
			store.add(new Action('newChat', 'New Chat')),
		], {}, unthemedMenuStyles));
		const toolbarHost = append(host, $('div'));
		const toolbar = store.add(new ActionBar(toolbarHost));
		toolbar.push(store.add(new Action('open', 'Open')), { label: true });

		const separator = menuHost.querySelector<HTMLElement>('.action-item > .action-label.separator')!;
		const action = toolbarHost.querySelector<HTMLElement>('.action-item > .action-label')!;
		const desktopSeparatorHeight = separator.getBoundingClientRect().height;

		host.classList.add('phone-layout');

		assert.strictEqual(separator.getBoundingClientRect().height, desktopSeparatorHeight);
		assert.ok(action.getBoundingClientRect().height >= 44);
	});
});
