/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { timeout } from '../../../../../base/common/async.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { withAsyncTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ICodeReviewService } from '../../../../../workbench/contrib/sessions/browser/codeReviewService.js';
import { IAgentFeedbackService } from '../../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { IAgentFeedback } from '../../../../../workbench/contrib/sessions/browser/agentFeedbackModel.js';
import { AgentFeedbackEditorInputContribution } from '../../browser/agentFeedbackEditorInputContribution.js';

suite('AgentFeedbackEditorInputContribution', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function pressEnter(target: HTMLElement, init: KeyboardEventInit = {}): boolean {
		const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
		Object.defineProperty(event, 'keyCode', { get: () => 13 });
		target.dispatchEvent(event);
		return event.defaultPrevented;
	}

	test('Shift+Enter keeps typing in the input and Enter adds the feedback', async () => {
		const session = URI.parse('test://session/shift-enter');
		const added: string[] = [];
		const services = new ServiceCollection();
		services.set(IContextKeyService, new class extends MockContextKeyService {
			override contextMatchesRules(): boolean { return true; }
		});
		services.set(IAgentFeedbackService, new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedback = Event.None;
			override readonly onDidChangeFeedbackScope = Event.None;
			override getFeedbackSessionResource(): URI { return session; }
			override getSessionForFile() { return undefined; }
			override getFeedback() { return []; }
			override addFeedback(_session: URI, _resource: URI, _range: IRange, text: string): IAgentFeedback {
				added.push(text);
				return new class extends mock<IAgentFeedback>() { };
			}
		});
		services.set(ICodeReviewService, new class extends mock<ICodeReviewService>() { });
		services.set(IContextMenuService, new class extends mock<IContextMenuService>() { });

		await withAsyncTestCodeEditor(['const a = 1;', 'const b = 2;'], { serviceCollection: services }, async (testEditor, _viewModel, instantiationService) => {
			const disposables = new DisposableStore();
			const container = append(mainWindow.document.body, $('div'));
			try {
				const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, {
					dimension: { width: 600, height: 200 },
				}, { contributions: [] }));
				editor.setModel(testEditor.getModel());
				const contribution = disposables.add(instantiationService.createInstance(AgentFeedbackEditorInputContribution, editor));

				editor.setPosition(new Position(1, 1));
				contribution.showAtCurrentLine();
				await timeout(0);
				const input = container.querySelector<HTMLTextAreaElement>('.agent-feedback-input-widget textarea');
				assert.ok(input, 'the feedback input is shown');

				input.value = 'line one';
				const shiftEnterPrevented = pressEnter(input, { shiftKey: true });
				const afterShiftEnter = { visible: input.isConnected && input.offsetParent !== null, added: [...added] };

				const enterPrevented = pressEnter(input);

				assert.deepStrictEqual({ shiftEnterPrevented, afterShiftEnter, enterPrevented, added }, {
					shiftEnterPrevented: false,
					afterShiftEnter: { visible: true, added: [] },
					enterPrevented: true,
					added: ['line one'],
				});
			} finally {
				disposables.dispose();
				container.remove();
			}
		});
	});
});
