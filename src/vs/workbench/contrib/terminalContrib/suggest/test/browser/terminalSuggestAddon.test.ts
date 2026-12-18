/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert, { strictEqual } from 'assert';
import type { Terminal } from '@xterm/xterm';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Event } from '../../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { TerminalCapabilityStore } from '../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { PosixShellType, WindowsShellType, GeneralShellType, ITerminalLogService } from '../../../../../../platform/terminal/common/terminal.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ITerminalConfigurationService } from '../../../../terminal/browser/terminal.js';
import { ITerminalCompletionService } from '../../browser/terminalCompletionService.js';
import { isInlineCompletionSupported, SuggestAddon } from '../../browser/terminalSuggestAddon.js';

suite('Terminal Suggest Addon - Inline Completion, Shell Type Support', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('should return true for supported shell types', () => {
		strictEqual(isInlineCompletionSupported(PosixShellType.Bash), true);
		strictEqual(isInlineCompletionSupported(PosixShellType.Zsh), true);
		strictEqual(isInlineCompletionSupported(PosixShellType.Fish), true);
		strictEqual(isInlineCompletionSupported(GeneralShellType.PowerShell), true);
		strictEqual(isInlineCompletionSupported(WindowsShellType.GitBash), true);
	});

	test('should return false for unsupported shell types', () => {
		strictEqual(isInlineCompletionSupported(GeneralShellType.NuShell), false);
		strictEqual(isInlineCompletionSupported(GeneralShellType.Julia), false);
		strictEqual(isInlineCompletionSupported(GeneralShellType.Node), false);
		strictEqual(isInlineCompletionSupported(GeneralShellType.Python), false);
		strictEqual(isInlineCompletionSupported(GeneralShellType.Xonsh), false);
		strictEqual(isInlineCompletionSupported(PosixShellType.Sh), false);
		strictEqual(isInlineCompletionSupported(PosixShellType.Csh), false);
		strictEqual(isInlineCompletionSupported(PosixShellType.Ksh), false);
		strictEqual(isInlineCompletionSupported(WindowsShellType.CommandPrompt), false);
		strictEqual(isInlineCompletionSupported(WindowsShellType.Wsl), false);
		strictEqual(isInlineCompletionSupported(GeneralShellType.Python), false);
		strictEqual(isInlineCompletionSupported(undefined), false);
	});
});

suite('Terminal Suggest Addon - click to hide', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('hides the widget on clicks in the terminal, in whichever window it lives', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ editor: { fontWeight: 'normal' }, terminal: { integrated: { suggest: { inlineSuggestion: 'off' } } } }));
		instantiationService.stub(ITerminalCompletionService, upcastPartial<ITerminalCompletionService>({}));
		instantiationService.stub(ITerminalConfigurationService, upcastPartial<ITerminalConfigurationService>({
			onConfigChanged: Event.None,
			getFont: () => ({ fontFamily: 'monospace', fontSize: 12, letterSpacing: 0, lineHeight: 1, charWidth: 7, charHeight: 14 }),
		}));
		instantiationService.stub(ITerminalLogService, new NullLogService());
		const contextKey = upcastPartial<IContextKey<boolean>>({ set: () => { }, reset: () => { } });
		const addon = store.add(instantiationService.createInstance(SuggestAddon, 'session', PosixShellType.Bash, store.add(new TerminalCapabilityStore()), contextKey));

		// The terminal starts in another window's document, like a terminal in an auxiliary window.
		const iframe = mainWindow.document.body.appendChild(mainWindow.document.createElement('iframe'));
		const otherDocument = iframe.contentDocument!;
		const terminalElement = otherDocument.body.appendChild(otherDocument.createElement('div'));
		const textarea = terminalElement.appendChild(otherDocument.createElement('textarea'));
		textarea.classList.add('xterm-helper-textarea');
		const outside = otherDocument.body.appendChild(otherDocument.createElement('div'));
		const xterm = upcastPartial<Terminal>({ element: terminalElement, textarea, onKey: Event.None, onScroll: Event.None, onResize: Event.None });
		try {
			addon.activate(xterm);
			addon.setContainerWithOverflow(mainWindow.document.createElement('div'));
			/* eslint-disable local/code-no-bracket-notation-for-identifiers -- create the widget without a completion round trip */
			const widget = addon['_ensureSuggestWidget'](xterm);
			/* eslint-enable local/code-no-bracket-notation-for-identifiers */
			let hides = 0;
			widget.hide = () => { hides++; };
			const clicks = () => {
				const before = hides;
				textarea.dispatchEvent(new MouseEvent('click', { bubbles: true }));
				const inside = hides - before;
				outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
				return { inside, outside: hides - before - inside };
			};

			const inOtherWindow = clicks();
			// Moving a terminal between windows moves the same element into the new document.
			mainWindow.document.body.appendChild(terminalElement);
			const afterMove = clicks();
			terminalElement.remove();

			assert.deepStrictEqual({ inOtherWindow, afterMove }, {
				inOtherWindow: { inside: 1, outside: 0 },
				afterMove: { inside: 1, outside: 0 },
			});
		} finally {
			iframe.remove();
		}
	});
});
