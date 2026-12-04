/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { withAsyncTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IAgentFeedbackService } from '../../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { IAgentFeedback } from '../../../../../workbench/contrib/sessions/browser/agentFeedbackModel.js';
import { ICodeReviewService } from '../../../../../workbench/contrib/sessions/browser/codeReviewService.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { AgentFeedbackEditorInputContribution } from '../../browser/agentFeedbackEditorInputContribution.js';

suite('AgentFeedbackEditorInputContribution', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function pressEnter(target: HTMLElement, modifiers: KeyboardEventInit): KeyboardEvent {
		const event = new KeyboardEvent('keydown', { key: 'Enter', ...modifiers, bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { get: () => 13 });
		target.dispatchEvent(event);
		return event;
	}

	test('Enter and Ctrl/Cmd+Enter add the feedback; Shift+Enter inserts a newline', async () => {
		const session = URI.parse('test://session/feedback-input');
		const added: string[] = [];
		const services = new ServiceCollection();
		services.set(IAgentFeedbackService, new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedbackScope = Event.None;
			override getFeedbackSessionResource(): URI { return session; }
			override getSessionForFile(): ISession | undefined { return undefined; }
			override addFeedback(_sessionResource: URI, _resourceUri: URI, _range: IRange, text: string): IAgentFeedback {
				added.push(text);
				return upcastPartial<IAgentFeedback>({ text });
			}
		});
		services.set(ICodeReviewService, new class extends mock<ICodeReviewService>() { }());
		services.set(IContextMenuService, new class extends mock<IContextMenuService>() { }());
		// Feedback is only offered when chat is enabled; report that gate as satisfied.
		services.set(IContextKeyService, new class extends MockContextKeyService {
			override contextMatchesRules(): boolean { return true; }
		}());

		const results: { key: string; defaultPrevented: boolean; propagated: number; added: string[]; visible: boolean }[] = [];
		await withAsyncTestCodeEditor(['const value = 1;'], { serviceCollection: services }, async (testEditor, _viewModel, instantiationService) => {
			const disposables = new DisposableStore();
			const container = append(mainWindow.document.body, $('div'));
			container.style.width = '600px';
			container.style.height = '200px';
			let contribution: AgentFeedbackEditorInputContribution | undefined;
			try {
				const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, { dimension: { width: 600, height: 200 } }, { contributions: [] }));
				editor.setModel(testEditor.getModel());
				const input = contribution = instantiationService.createInstance(AgentFeedbackEditorInputContribution, editor);
				editor.setPosition(new Position(1, 1));

				let propagated = 0;
				disposables.add(addDisposableListener(container, 'keydown', () => propagated++));
				const press = async (key: string, modifiers: KeyboardEventInit, value: string) => {
					// Adding the feedback hides the input, so reopen it before each keystroke.
					let widget = container.querySelector<HTMLElement>('.agent-feedback-input-widget');
					if (!widget || widget.style.display === 'none') {
						input.showAtCurrentLine(false);
						await timeout(0);
						widget = container.querySelector<HTMLElement>('.agent-feedback-input-widget')!;
					}
					const textarea = widget.querySelector('textarea')!;
					textarea.value = value;
					const event = pressEnter(textarea, modifiers);
					results.push({ key, defaultPrevented: event.defaultPrevented, propagated, added: [...added], visible: widget.style.display !== 'none' });
				};

				await press('Shift+Enter', { shiftKey: true }, 'first line');
				await press('Ctrl/Cmd+Enter', isMacintosh ? { metaKey: true } : { ctrlKey: true }, 'first line\nsecond line');
				await press('Enter', {}, 'third line');
			} finally {
				contribution?.dispose();
				disposables.dispose();
				container.remove();
			}
		});

		assert.deepStrictEqual(results, [
			{ key: 'Shift+Enter', defaultPrevented: false, propagated: 0, added: [], visible: true },
			{ key: 'Ctrl/Cmd+Enter', defaultPrevented: true, propagated: 0, added: ['first line\nsecond line'], visible: false },
			{ key: 'Enter', defaultPrevented: true, propagated: 0, added: ['first line\nsecond line', 'third line'], visible: false },
		]);
	});
});
