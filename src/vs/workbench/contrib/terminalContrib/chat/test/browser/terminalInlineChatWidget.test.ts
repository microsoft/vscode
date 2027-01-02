/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Terminal as RawXtermTerminal } from '@xterm/xterm';
import { strictEqual } from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ChatWidget } from '../../../../chat/browser/widget/chatWidget.js';
import { ChatInputPart } from '../../../../chat/browser/widget/input/chatInputPart.js';
import { IChatAgentService } from '../../../../chat/common/participants/chatAgents.js';
import { ITerminalInstance, IXtermTerminal } from '../../../../terminal/browser/terminal.js';
import { TerminalChatWidget, TerminalInlineChatWidget } from '../../browser/terminalChatWidget.js';

suite('TerminalInlineChatWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('is disposed together with the terminal chat widget', () => {
		let disposeCount = 0;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IContextKeyService, store.add(new MockContextKeyService()));
		instantiationService.stub(IChatAgentService, { getDefaultAgent: () => undefined });
		instantiationService.stubInstance(TerminalInlineChatWidget, {
			chatWidget: {
				onDidChangeViewModel: Event.None,
				onDidChangeContentHeight: Event.None,
				input: { selectedLanguageModel: observableValue('selectedLanguageModel', undefined) } as Partial<ChatInputPart> as ChatInputPart
			} as Partial<ChatWidget> as ChatWidget,
			domNode: mainWindow.document.createElement('div'),
			onDidChangeHeight: Event.None,
			requestInProgress: observableValue('requestInProgress', false),
			reset: () => { },
			toggleStatus: () => { },
			updateToolbar: () => { },
			dispose: () => { disposeCount++; }
		});
		const instance = {
			onDimensionsChanged: Event.None,
			onDidChangeShellType: Event.None,
			focus: () => { },
			getContribution: () => null
		} as Partial<ITerminalInstance> as ITerminalInstance;
		const xterm = { raw: { onCursorMove: Event.None } } as unknown as IXtermTerminal & { raw: RawXtermTerminal };

		instantiationService.createInstance(TerminalChatWidget, mainWindow.document.createElement('div'), instance, xterm).dispose();

		strictEqual(disposeCount, 1);
	});
});
