/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener, append } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Position } from '../../../../../../editor/common/core/position.js';
import { IRange } from '../../../../../../editor/common/core/range.js';
import { withAsyncTestCodeEditor } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAgentFeedbackService } from '../../../browser/agentFeedback.js';
import { IAgentFeedback } from '../../../browser/agentFeedbackModel.js';
import { ICodeReviewService } from '../../../browser/codeReviewService.js';
import { ISession } from '../../../../../services/sessions/common/session.js';
import { AgentFeedbackEditorInputContribution } from '../../../browser/agentFeedback/agentFeedbackEditorInputContribution.js';

suite('AgentFeedbackEditorInputContribution', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function pressEnter(target: HTMLElement, modifiers: KeyboardEventInit): KeyboardEvent {
		const event = new KeyboardEvent('keydown', { key: 'Enter', ...modifiers, bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { get: () => 13 });
		target.dispatchEvent(event);
		return event;
	}

	/** Runs `run` with the feedback input of a code editor that is rendered in `container`. */
	async function withFeedbackInput(agentFeedbackService: IAgentFeedbackService, run: (input: AgentFeedbackEditorInputContribution, container: HTMLElement) => Promise<void>): Promise<void> {
		const services = new ServiceCollection();
		services.set(IAgentFeedbackService, agentFeedbackService);
		services.set(ICodeReviewService, new class extends mock<ICodeReviewService>() { }());
		services.set(IContextMenuService, new class extends mock<IContextMenuService>() { }());
		// Feedback is only offered when chat is enabled; report that gate as satisfied.
		services.set(IContextKeyService, new class extends MockContextKeyService {
			override contextMatchesRules(): boolean { return true; }
		}());

		await withAsyncTestCodeEditor(['const value = 1;'], { serviceCollection: services }, async (testEditor, _viewModel, instantiationService) => {
			const disposables = new DisposableStore();
			const container = append(mainWindow.document.body, $('div'));
			container.style.width = '600px';
			container.style.height = '200px';
			let contribution: AgentFeedbackEditorInputContribution | undefined;
			try {
				const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, { dimension: { width: 600, height: 200 } }, { contributions: [] }));
				editor.setModel(testEditor.getModel());
				contribution = instantiationService.createInstance(AgentFeedbackEditorInputContribution, editor);
				editor.setPosition(new Position(1, 1));
				await run(contribution, container);
			} finally {
				contribution?.dispose();
				disposables.dispose();
				container.remove();
			}
		});
	}

	test('Enter and Ctrl/Cmd+Enter add the feedback; Shift+Enter inserts a newline', async () => {
		const session = URI.parse('test://session/feedback-input');
		const added: string[] = [];
		const agentFeedbackService = new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedbackScope = Event.None;
			override getFeedbackSessionResource(): URI { return session; }
			override getSessionForFile(): ISession | undefined { return undefined; }
			override addFeedback(_sessionResource: URI, _resourceUri: URI, _range: IRange, text: string): IAgentFeedback {
				added.push(text);
				return upcastPartial<IAgentFeedback>({ text });
			}
		};

		const results: { key: string; defaultPrevented: boolean; propagated: number; added: string[]; visible: boolean }[] = [];
		await withFeedbackInput(agentFeedbackService, async (input, container) => {
			const disposables = new DisposableStore();
			try {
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
				disposables.dispose();
			}
		});

		assert.deepStrictEqual(results, [
			{ key: 'Shift+Enter', defaultPrevented: false, propagated: 0, added: [], visible: true },
			{ key: 'Ctrl/Cmd+Enter', defaultPrevented: true, propagated: 0, added: ['first line\nsecond line'], visible: false },
			{ key: 'Enter', defaultPrevented: true, propagated: 0, added: ['first line\nsecond line', 'third line'], visible: false },
		]);
	});

	test('a draft stays with the session it is written for as its file moves to another session, and goes nowhere while the file has none; a draft for a new session goes with the session it becomes', async () => {
		let fileSession: URI | undefined = URI.parse('test://session/a');
		const onDidChangeFeedbackScope = new Emitter<void>();
		const added: string[] = [];
		const agentFeedbackService = new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedbackScope = onDidChangeFeedbackScope.event;
			override getFeedbackSessionResource(): URI | undefined { return fileSession; }
			override getSessionForFile(): ISession | undefined { return undefined; }
			override addFeedback(sessionResource: URI, _resourceUri: URI, _range: IRange, text: string): IAgentFeedback {
				added.push(`${text}: ${sessionResource.toString()}`);
				return upcastPartial<IAgentFeedback>({ text });
			}
		};

		try {
			await withFeedbackInput(agentFeedbackService, async (input, container) => {
				const writeThenMoveFileTo = async (text: string, session: URI | undefined) => {
					input.showAtCurrentLine(false);
					await timeout(0);
					const textarea = container.querySelector<HTMLTextAreaElement>('.agent-feedback-input-widget textarea')!;
					textarea.value = text;
					fileSession = session;
					onDidChangeFeedbackScope.fire();
					pressEnter(textarea, {});
				};

				// Such as when an editor window shows another chat that changed the file
				await writeThenMoveFileTo('for a', URI.parse('test://session/b'));
				fileSession = AGENT_FEEDBACK_NEW_SESSION_RESOURCE;
				await writeThenMoveFileTo('for the new session', URI.parse('test://session/created'));
				// Such as when feedback is turned off
				fileSession = URI.parse('test://session/a');
				await writeThenMoveFileTo('for no session', undefined);
			});
		} finally {
			onDidChangeFeedbackScope.dispose();
		}

		assert.deepStrictEqual(added, ['for a: test://session/a', 'for the new session: test://session/created']);
	});
});
