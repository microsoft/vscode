/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { isDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInput, IQuickInputService, QuickInputType } from '../../../../../platform/quickinput/common/quickInput.js';
import { QuickInputAccessibilityHelp } from '../../browser/quickInputAccessibilityHelp.js';

suite('QuickInputAccessibilityHelp', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(type: QuickInputType) {
		const quickInput = new class extends mock<IQuickInput>() {
			override readonly type = type;
			override ignoreFocusOut = false;
		};
		let focusCalls = 0;
		const quickInputService = new class extends mock<IQuickInputService>() {
			override currentQuickInput = quickInput;
			override focus() { focusCalls++; }
		};
		const accessor: ServicesAccessor = { get: () => quickInputService as never };
		const provider = new QuickInputAccessibilityHelp().getProvider(accessor);
		if (provider) {
			store.add(provider);
		}
		return { quickInput, provider, focusCalls: () => focusCalls };
	}

	test('leaves a quick widget, such as Quick Chat, to its own help', () => {
		assert.strictEqual(setup(QuickInputType.QuickWidget).provider, undefined);
	});

	test('keeps the quick input open while the help is shown, also when the help is replaced without being closed', () => {
		const { quickInput, provider } = setup(QuickInputType.QuickPick);
		const opened = provider!.onOpen!();
		const whileOpen = quickInput.ignoreFocusOut;
		assert.ok(isDisposable(opened));
		opened.dispose();
		assert.deepStrictEqual({ whileOpen, afterTeardown: quickInput.ignoreFocusOut }, { whileOpen: true, afterTeardown: false });
	});

	test('closing the help returns focus to where it was, or else to the quick input', () => {
		const list = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		const outside = mainWindow.document.body.appendChild(mainWindow.document.createElement('button'));
		try {
			list.tabIndex = 0;
			list.focus();
			const { provider, focusCalls } = setup(QuickInputType.QuickPick);
			outside.focus();
			provider!.onClose();
			const returned = { focused: mainWindow.document.activeElement === list, focusCalls: focusCalls() };

			outside.focus();
			list.remove();
			provider!.onClose();
			assert.deepStrictEqual({ returned, fallbackFocusCalls: focusCalls() }, { returned: { focused: true, focusCalls: 0 }, fallbackFocusCalls: 1 });
		} finally {
			list.remove();
			outside.remove();
		}
	});
});
