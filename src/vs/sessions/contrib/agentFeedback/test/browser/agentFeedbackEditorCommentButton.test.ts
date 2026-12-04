/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorContributionInstantiation } from '../../../../../editor/browser/editorExtensions.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { IEditorContribution } from '../../../../../editor/common/editorCommon.js';
import { withAsyncTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { CommentController, ID as commentControllerId } from '../../../../../workbench/contrib/comments/browser/commentsController.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING } from '../../../../../workbench/contrib/comments/common/commentsConfiguration.js';
import { IAgentFeedbackService } from '../../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { AgentFeedbackEditorCommentButtonContribution } from '../../browser/agentFeedbackEditorCommentButton.js';

suite('AgentFeedbackEditorCommentButtonContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function pressKey(target: Element, key: string, keyCode: number, modifiers: KeyboardEventInit = {}): KeyboardEvent {
		const event = new KeyboardEvent('keydown', { key, ...modifiers, bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { get: () => keyCode });
		target.dispatchEvent(event);
		return event;
	}

	test('starts a comment on the selection in the comment widget', async () => {
		const session = URI.parse('test://session/comment-button');
		const addedComments: (Range | undefined)[] = [];
		let commentingOwners: string[] = [];
		const onDidUpdateCommentingRanges = store.add(new Emitter<void>());
		class TestCommentController implements IEditorContribution, Pick<CommentController, 'onDidUpdateCommentingRanges' | 'getCommentingOwners' | 'addCommentAtLine'> {
			readonly onDidUpdateCommentingRanges = onDidUpdateCommentingRanges.event;
			getCommentingOwners(): string[] {
				return commentingOwners;
			}
			addCommentAtLine(range: Range | undefined): Promise<void> {
				addedComments.push(range);
				return Promise.resolve();
			}
			dispose(): void { }
		}

		const configurationService = new TestConfigurationService({ [AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: true });
		const keybindingService = new class extends MockKeybindingService {
			override inChordMode = false;
		}();
		const services = new ServiceCollection();
		services.set(IConfigurationService, configurationService);
		services.set(IKeybindingService, keybindingService);
		services.set(IAgentFeedbackService, new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedbackScope = Event.None;
			override getFeedbackSessionResource(): URI { return session; }
			override getSessionForFile(): ISession | undefined { return undefined; }
		});
		// Feedback is only offered when chat is enabled; report that gate as satisfied.
		services.set(IContextKeyService, new class extends MockContextKeyService {
			override contextMatchesRules(): boolean { return true; }
		}());

		const results: { step: string; button: string | undefined; addedComments: (Range | undefined)[] }[] = [];
		await withAsyncTestCodeEditor(['const value = 1;', 'const other = 2;'], { serviceCollection: services }, async (testEditor, _viewModel, instantiationService) => {
			const disposables = new DisposableStore();
			const container = append(mainWindow.document.body, $('div'));
			container.style.width = '600px';
			container.style.height = '200px';
			let contribution: AgentFeedbackEditorCommentButtonContribution | undefined;
			try {
				const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, { dimension: { width: 600, height: 200 } }, {
					contributions: [{ id: commentControllerId, ctor: TestCommentController, instantiation: EditorContributionInstantiation.Eager }],
				}));
				editor.setModel(testEditor.getModel());
				contribution = instantiationService.createInstance(AgentFeedbackEditorCommentButtonContribution, editor);
				editor.focus();

				const getButton = () => {
					const button = container.querySelector<HTMLButtonElement>('.agent-feedback-comment-button');
					return button && container.querySelector<HTMLElement>('.agent-feedback-comment-button-widget')!.style.display !== 'none' ? button : undefined;
				};
				const record = (step: string) => results.push({ step, button: getButton()?.getAttribute('aria-label') ?? undefined, addedComments: [...addedComments] });
				const textArea = editor.getDomNode()!.querySelector('textarea')!;
				const commandKey: KeyboardEventInit = { ctrlKey: !isMacintosh, metaKey: isMacintosh };

				editor.setSelection(new Selection(1, 7, 1, 12));
				record('select before the commenting ranges are computed');
				commentingOwners = ['vscode.agentFeedback'];
				onDidUpdateCommentingRanges.fire();
				record('commenting ranges computed');
				getButton()?.click();
				record('click');

				editor.setSelection(new Selection(2, 1, 2, 6));
				record('select again');
				keybindingService.inChordMode = true;
				const chordKeydown = pressKey(textArea, 'i', 73, commandKey);
				keybindingService.inChordMode = false;
				record(`keybinding as the second key of a chord (default prevented: ${chordKeydown.defaultPrevented})`);
				const keydown = pressKey(textArea, 'i', 73, commandKey);
				record(`keybinding (default prevented: ${keydown.defaultPrevented})`);

				editor.setSelection(new Selection(2, 7, 2, 12));
				const button = getButton()!;
				button.focus();
				const escape = pressKey(button, 'Escape', 27);
				record(`escape on the focused button (default prevented: ${escape.defaultPrevented}, editor focused: ${editor.hasTextFocus()})`);

				configurationService.setUserConfiguration(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING, false);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === AGENTS_WINDOW_EDITOR_COMMENTS_SETTING }));
				editor.setSelection(new Selection(1, 1, 1, 6));
				record('select with the setting off');
			} finally {
				contribution?.dispose();
				disposables.dispose();
				container.remove();
			}
		});

		const keybinding = isMacintosh ? 'Command+I' : 'Control+I';
		const label = `Add Comment (${keybinding})`;
		const [first, second] = [new Range(1, 7, 1, 12), new Range(2, 1, 2, 6)];
		assert.deepStrictEqual(results, [
			{ step: 'select before the commenting ranges are computed', button: undefined, addedComments: [] },
			{ step: 'commenting ranges computed', button: label, addedComments: [] },
			{ step: 'click', button: undefined, addedComments: [first] },
			{ step: 'select again', button: label, addedComments: [first] },
			{ step: 'keybinding as the second key of a chord (default prevented: false)', button: label, addedComments: [first] },
			{ step: 'keybinding (default prevented: true)', button: undefined, addedComments: [first, second] },
			{ step: 'escape on the focused button (default prevented: true, editor focused: true)', button: undefined, addedComments: [first, second] },
			{ step: 'select with the setting off', button: undefined, addedComments: [first, second] },
		]);
	});
});
