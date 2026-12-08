/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { addDisposableListener, EventType } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { EVENT_KEY_CODE_MAP, KeyChord, KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { decodeKeybinding, KeyCodeChord } from '../../../../../base/common/keybindings.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { OS } from '../../../../../base/common/platform.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IKeyboardLayoutService } from '../../../../../platform/keyboardLayout/common/keyboardLayout.js';
import '../../../../browser/parts/editor/editor.contribution.js';
import { IJSONContributionRegistry, Extensions as JSONExtensions } from '../../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ChordRepeatContext } from '../../../../common/contextkeys.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { endKeybindingRepeatOnInput, WorkbenchKeybindingService } from '../../browser/keybindingService.js';
import { FallbackKeyboardMapper } from '../../common/fallbackKeyboardMapper.js';

suite('Keybinding repeat', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	// Presses the keys of `keybinding` where `target` has focus, as a keyboard of this OS does: for an iframe, in a webview,
	// which forwards them to its window once it handled them.
	function press(keybinding: number, target: HTMLElement = mainWindow.document.body): void {
		for (const { keyCode, ctrlKey, shiftKey, altKey, metaKey } of decodeKeybinding(keybinding, OS)!.chords as KeyCodeChord[]) {
			const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, keyCode: Number(Object.keys(EVENT_KEY_CODE_MAP).find(code => EVENT_KEY_CODE_MAP[Number(code)] === keyCode)), ctrlKey, shiftKey, altKey, metaKey });
			if (target.tagName === 'IFRAME') {
				Object.defineProperty(event, 'target', { get: () => target });
			}
			(target.tagName === 'IFRAME' ? mainWindow : target).dispatchEvent(event);
		}
	}

	test('the keybinding service of the workbench repeats Focus and Move Editor Group with the last key of their chords alone, Focus only with its modifiers, until a click, but not in a native or contenteditable field, and it can be created again once disposed', () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const ran: string[] = [];
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({ executeCommand: async (command: string) => { ran.push(command); return undefined; } }));
		const contextKeyService = instantiationService.stub(IContextKeyService, disposables.add(new ContextKeyService(new TestConfigurationService())));
		// An editor has focus, not a view.
		contextKeyService.createKey('focusedView', '');
		instantiationService.stub(IKeyboardLayoutService, upcastPartial<IKeyboardLayoutService>({ onDidChangeKeyboardLayout: Event.None, getKeyboardMapper: () => new FallbackKeyboardMapper(false, OS), validateCurrentKeyboardMapping: () => false }));
		const keybindingService = instantiationService.createInstance(WorkbenchKeybindingService);
		const chord = (key: number) => KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, key);
		const [input, field] = ['input', 'div'].map(tag => mainWindow.document.body.appendChild(mainWindow.document.createElement(tag)));
		disposables.add(toDisposable(() => [input, field].forEach(element => element.remove())));
		field.contentEditable = 'plaintext-only';

		press(chord(KeyMod.CtrlCmd | KeyCode.RightArrow));
		press(KeyMod.CtrlCmd | KeyCode.LeftArrow);
		press(KeyCode.RightArrow);
		press(chord(KeyCode.RightArrow));
		press(KeyCode.LeftArrow);
		mainWindow.document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		press(KeyCode.LeftArrow);
		press(chord(KeyCode.RightArrow));
		press(KeyCode.LeftArrow, field);
		input.focus();
		input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		press(chord(KeyCode.RightArrow));
		press(KeyCode.LeftArrow, input);
		keybindingService.dispose();
		const schemaRegistered = !!Registry.as<IJSONContributionRegistry>(JSONExtensions.JSONContribution).getSchemaContributions().schemas['vscode://schemas/keybindings'];
		instantiationService.createInstance(WorkbenchKeybindingService).dispose();

		assert.deepStrictEqual({ ran: ran.filter(command => command.startsWith('workbench.action.')), schemaRegistered }, {
			ran: [
				'workbench.action.focusRightGroup', 'workbench.action.focusLeftGroup',
				'workbench.action.moveActiveEditorGroupRight', 'workbench.action.moveActiveEditorGroupLeft',
				'workbench.action.moveActiveEditorGroupRight', 'workbench.action.moveActiveEditorGroupRight',
			],
			schemaRegistered: false,
		});
	});

	test('a key that a widget stopped or handled, a key from a webview, a click, focus leaving the window, or the window closing ends a repeat', () => {
		let ended = 0;
		const listener = endKeybindingRepeatOnInput(mainWindow, () => ended++);
		// A widget that stops the keys and clicks it gets, with a webview, and a widget that handles keys.
		const [stopping, handling] = [0, 1].map(() => mainWindow.document.body.appendChild(mainWindow.document.createElement('div')));
		disposables.add(toDisposable(() => [stopping, handling].forEach(element => element.remove())));
		disposables.add(addDisposableListener(stopping, EventType.KEY_DOWN, e => e.stopPropagation()));
		disposables.add(addDisposableListener(stopping, EventType.POINTER_DOWN, e => e.stopPropagation()));
		disposables.add(addDisposableListener(handling, EventType.KEY_DOWN, e => e.preventDefault()));
		const webview = stopping.appendChild(mainWindow.document.createElement('iframe'));
		const ends = (input: () => void) => {
			const before = ended;
			input();
			return ended - before;
		};

		assert.deepStrictEqual({
			key: ends(() => press(KeyCode.LeftArrow)),
			handledKey: ends(() => press(KeyCode.LeftArrow, handling)),
			stoppedKey: ends(() => press(KeyCode.LeftArrow, stopping)),
			keyAfterStoppedKey: ends(() => press(KeyCode.LeftArrow)),
			webviewKey: ends(() => press(KeyCode.LeftArrow, webview)),
			click: ends(() => stopping.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))),
			blur: ends(() => mainWindow.dispatchEvent(new FocusEvent('blur'))),
			closing: ends(() => listener.dispose()),
		}, { key: 0, handledKey: 1, stoppedKey: 0, keyAfterStoppedKey: 1, webviewKey: 1, click: 1, blur: 1, closing: 1 });
	});

	test('the last key of a chord repeats it in an editor, but not in the terminal, nor while a question carousel has focus or suggestions, inline suggestions or parameter hints show', () => {
		const holds = (keys: string[]) => {
			const context = disposables.add(new ContextKeyService(new TestConfigurationService()));
			keys.forEach(key => context.createKey(key, true));
			return context.contextMatchesRules(ChordRepeatContext);
		};
		assert.deepStrictEqual(
			[[], ['inputFocus', 'textInputFocus'], ['terminalFocus'], ['inChatQuestionCarousel'], ['suggestWidgetVisible'], ['inlineSuggestionVisible'], ['parameterHintsVisible']].map(holds),
			[true, true, false, false, false, false, false]);
	});
});