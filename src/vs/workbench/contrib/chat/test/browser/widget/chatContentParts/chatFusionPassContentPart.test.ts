/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IContextMenuDelegate } from '../../../../../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatFusionPassContentPart, setFusionPassResponseNodeRole } from '../../../../browser/widget/chatContentParts/chatFusionPassContentPart.js';
import { IChatMarkdownContent, IChatSubagentToolInvocationData, IChatToolInvocationSerialized, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ILanguageModelsService } from '../../../../common/languageModels.js';
import { ChatResponseModelChangeReason, IChatProgressResponseContent } from '../../../../common/model/chatModel.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import { ToolDataSource, ToolInvocationPresentation } from '../../../../common/tools/languageModelToolsService.js';

suite('ChatFusionPassContentPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: ReturnType<typeof workbenchInstantiationService>;
	let list: HTMLElement;

	setup(() => {
		instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(ILanguageModelsService, {
			lookupLanguageModel: () => undefined,
			getLanguageModelIds: () => [],
			onDidChangeLanguageModels: Event.None,
		});
		list = mainWindow.document.body.appendChild($('div.monaco-list', { tabindex: '0' }));
	});

	teardown(() => {
		mainWindow.getSelection()?.removeAllRanges();
		list.remove();
	});

	function tool(id: string, toolId: string, toolSpecificData?: IChatToolInvocationSerialized['toolSpecificData'], presentation?: IChatToolInvocationSerialized['presentation']): IChatToolInvocationSerialized {
		return {
			kind: 'toolInvocationSerialized',
			toolCallId: id,
			toolId,
			source: ToolDataSource.Internal,
			invocationMessage: id,
			originMessage: undefined,
			pastTenseMessage: undefined,
			resultDetails: undefined,
			isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
			isComplete: true,
			presentation,
			toolSpecificData,
		};
	}

	function pass(id: string, phaseKind: string, status: 'running' | 'succeeded'): IChatToolInvocationSerialized & { toolSpecificData: IChatSubagentToolInvocationData } {
		const data: IChatSubagentToolInvocationData = { kind: 'subagent', phaseStatus: status, fusionPass: { fusionId: 'run', phaseId: id, phaseKind, scope: 'root' } };
		return { ...tool(id, 'fusion_phase', data), toolSpecificData: data };
	}

	function markdown(text: string): IChatMarkdownContent {
		return { kind: 'markdownContent', content: new MarkdownString(text) };
	}

	/** A rendered node of the response, marked with its kind as the renderer marks each part. */
	function node(kind: string, ...children: (Node | string)[]): HTMLElement {
		const element = $('div', undefined, ...children);
		element.dataset.chatPartKind = kind;
		return element;
	}

	/** Renders the first part, a pass, with the nodes that follow its row, and returns how to report changes to the response. */
	function renderPass(parts: IChatProgressResponseContent[], isComplete: boolean, following: HTMLElement[]) {
		const onDidChange = store.add(new Emitter<ChatResponseModelChangeReason>());
		let complete = isComplete;
		const response = upcastPartial<IChatResponseViewModel>({
			setVote: () => { },
			get isComplete() { return complete; },
			isCanceled: false,
			sessionResource: URI.parse('chat-session://test/session'),
			response: upcastPartial<IChatResponseViewModel['response']>({ value: parts }),
			model: upcastPartial<IChatResponseViewModel['model']>({ onDidChange: onDidChange.event }),
		});
		const markdownRenderer = upcastPartial<IMarkdownRenderer>({ render: content => ({ element: $('div', undefined, content.value), dispose: () => { } }) });
		const context = upcastPartial<IChatContentPartRenderContext>({ element: response, content: [], contentIndex: 0, elementIndex: 0, container: $('div') });
		const part = store.add(instantiationService.createInstance(ChatFusionPassContentPart, parts[0] as IChatToolInvocationSerialized, context, markdownRenderer));
		list.append(part.domNode, ...following);
		// As the renderer does once it has rendered the response and marked its answer.
		part.updateOwnedOutput(isComplete);
		const changed = () => onDidChange.fire({ reason: 'other' });
		changed();
		/** Ends the run, before the renderer places its answer. */
		const endRun = () => {
			complete = true;
			changed();
		};
		return { part, changed, endRun };
	}

	function isHidden(element: HTMLElement): boolean {
		return element.classList.contains('chat-fusion-pass-output-hidden');
	}

	test('keeps a pass that handed work off open when a later pass shows output and once the run ends with it as the answer', () => {
		const handoffs: Record<string, IChatToolInvocationSerialized | undefined> = {
			none: undefined,
			createSession: tool('create', 'create_session'),
			sendMessage: tool('send', 'send_message', { kind: 'sessionCreated', openLink: 'agent-host-session://local/peer', label: 'Peer' }),
			subagent: tool('task', 'task', { kind: 'subagent', description: 'Explore' }),
			hiddenSubagent: tool('task', 'task', { kind: 'subagent', description: 'Explore' }, ToolInvocationPresentation.Hidden),
		};
		const movedPast = (handoff: IChatToolInvocationSerialized | undefined) => {
			const parts = [pass('draft', 'draft', 'succeeded'), tool('read', 'read_file'), ...(handoff ? [handoff] : []), pass('revision', 'revision', 'running'), markdown('Revising')];
			return renderPass(parts, false, [node('toolInvocation'), $('div.chat-fusion-pass'), node('markdownContent', 'Revising')]).part.expanded.get();
		};
		const answer = (handoff: IChatToolInvocationSerialized | undefined) => {
			const parts = [pass('primary', 'primary', 'succeeded'), tool('read', 'read_file'), ...(handoff ? [handoff] : []), markdown('Answer')];
			const answerNode = node('markdownContent', 'Answer');
			setFusionPassResponseNodeRole(answerNode, 'answerStart');
			return renderPass(parts, true, [node('toolInvocation'), answerNode]).part.expanded.get();
		};
		assert.deepStrictEqual({
			movedPast: Object.fromEntries(Object.entries(handoffs).map(([name, handoff]) => [name, movedPast(handoff)])),
			answer: Object.fromEntries(Object.entries(handoffs).map(([name, handoff]) => [name, answer(handoff)])),
		}, {
			movedPast: { none: false, createSession: true, sendMessage: true, subagent: true, hiddenSubagent: true },
			answer: { none: false, createSession: true, sendMessage: true, subagent: true, hiddenSubagent: true },
		});
	});

	test('hides none of the answer pass\'s output until the renderer places the answer, then closes only its work', () => {
		const [read, answer, check, closing] = [node('toolInvocation'), node('markdownContent', 'Answer'), node('toolInvocation'), node('markdownContent', 'Closing')];
		const parts = [pass('primary', 'primary', 'succeeded'), tool('read', 'read_file'), markdown('Answer'), tool('check', 'run_check'), markdown('Closing')];
		const { part, endRun } = renderPass(parts, false, [read, answer, check, closing]);
		endRun();
		const beforePlacement = [read, answer, check, closing].map(isHidden);
		setFusionPassResponseNodeRole(answer, 'answerStart');
		part.updateOwnedOutput(true);
		assert.deepStrictEqual({ beforePlacement, placed: [read, answer, check, closing].map(isHidden), expanded: part.expanded.get() }, {
			beforePlacement: [false, false, false, false],
			placed: [true, false, false, false],
			expanded: false,
		});
	});

	test('keeps output the reader is focused in showing until focus leaves it', () => {
		const control = $('button');
		const output = node('toolInvocation', control);
		const parts: IChatProgressResponseContent[] = [pass('draft', 'draft', 'succeeded'), tool('read', 'read_file'), pass('revision', 'revision', 'running')];
		const { part, changed } = renderPass(parts, false, [output, $('div.chat-fusion-pass')]);
		const elsewhere = list.appendChild($('button'));
		control.focus();
		parts.push(markdown('Revising'));
		changed();
		const whileFocused = { expanded: part.expanded.get(), hidden: isHidden(output), focused: mainWindow.document.activeElement === control };
		control.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: elsewhere }));
		const movingFocus = part.expanded.get();
		elsewhere.focus();
		elsewhere.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		assert.deepStrictEqual({ whileFocused, movingFocus, afterLeaving: { expanded: part.expanded.get(), hidden: isHidden(output) } }, {
			whileFocused: { expanded: true, hidden: false, focused: true },
			movingFocus: true,
			afterLeaving: { expanded: false, hidden: true },
		});
	});

	test('keeps output the reader selected showing until the selection goes', () => {
		const output = node('markdownContent', 'Draft text');
		const parts: IChatProgressResponseContent[] = [pass('draft', 'draft', 'succeeded'), markdown('Draft text'), pass('revision', 'revision', 'running')];
		const { part, changed } = renderPass(parts, false, [output, $('div.chat-fusion-pass')]);
		mainWindow.getSelection()!.selectAllChildren(output);
		parts.push(markdown('Revising'));
		changed();
		const whileSelected = { expanded: part.expanded.get(), hidden: isHidden(output) };
		mainWindow.getSelection()!.removeAllRanges();
		mainWindow.document.dispatchEvent(new mainWindow.Event('selectionchange'));
		assert.deepStrictEqual({ whileSelected, afterClearing: { expanded: part.expanded.get(), hidden: isHidden(output) } }, {
			whileSelected: { expanded: true, hidden: false },
			afterClearing: { expanded: false, hidden: true },
		});
	});

	test('leaves a row the reader closed closed while their selection stays in its output', () => {
		const first = node('markdownContent', 'Draft text');
		const nextRow = $('div.chat-fusion-pass');
		const parts: IChatProgressResponseContent[] = [pass('draft', 'draft', 'succeeded'), markdown('Draft text'), pass('revision', 'revision', 'running')];
		const { part, changed } = renderPass(parts, false, [first, nextRow]);
		mainWindow.getSelection()!.selectAllChildren(first);
		part.domNode.querySelector<HTMLElement>('.chat-used-context-label > .monaco-button')!.click();
		const later = node('markdownContent', 'More draft text');
		nextRow.before(later);
		mainWindow.getSelection()!.selectAllChildren(later);
		parts.push(markdown('Revising'));
		changed();
		mainWindow.document.dispatchEvent(new mainWindow.Event('selectionchange'));
		assert.deepStrictEqual({ expanded: part.expanded.get(), hidden: [isHidden(first), isHidden(later)] }, { expanded: false, hidden: [true, true] });
	});

	test('opens the pass\'s actions when the reader right-clicks one in its toolbar', () => {
		const menus: string[][] = [];
		instantiationService.stub(IContextMenuService, 'showContextMenu', (delegate: IContextMenuDelegate) => { menus.push(delegate.getActions().map(action => action.id)); });
		const draft = pass('draft', 'draft', 'succeeded');
		draft.toolSpecificData.chatResource = 'vscode-chat-session://local/draft';
		const { part } = renderPass([draft, markdown('Draft text')], false, [node('markdownContent', 'Draft text')]);
		const action = part.domNode.querySelector<HTMLElement>('.chat-fusion-pass-actions .action-label');
		action?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		assert.deepStrictEqual(menus, [['chat.fusionPass.openReadOnlyChat', 'chat.fusionPass.copyOutput']]);
	});

	test('keeps focus on Copy Output when the pass\'s chat arrives, and falls back to the list when no action is left', () => {
		const draft = pass('draft', 'draft', 'succeeded');
		const parts: IChatProgressResponseContent[] = [draft, markdown('Draft text')];
		const { part, changed } = renderPass(parts, false, [node('markdownContent', 'Draft text')]);
		const items = () => [...part.domNode.querySelectorAll<HTMLElement>('.chat-fusion-pass-actions .action-item')];
		items()[0].querySelector<HTMLElement>('.action-label')?.focus();
		const copyFocused = items()[0].contains(mainWindow.document.activeElement);
		draft.toolSpecificData.chatResource = 'vscode-chat-session://local/draft';
		changed();
		const afterChat = { actions: items().length, copyFocused: items()[1]?.contains(mainWindow.document.activeElement) };
		draft.toolSpecificData.chatResource = undefined;
		parts.pop();
		changed();
		assert.deepStrictEqual({ copyFocused, afterChat, afterRemoval: { actions: items().length, listFocused: mainWindow.document.activeElement === list } }, {
			copyFocused: true,
			afterChat: { actions: 2, copyFocused: true },
			afterRemoval: { actions: 0, listFocused: true },
		});
	});
});
