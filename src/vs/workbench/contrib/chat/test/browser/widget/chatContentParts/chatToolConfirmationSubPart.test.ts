/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { IAction, Separator } from '../../../../../../../base/common/actions.js';
import { Event } from '../../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../../base/common/lifecycle.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { createTextModel } from '../../../../../../../editor/test/common/testTextModel.js';
import { ConfirmationOption, ConfirmationOptionKind } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { ILinkPresentationService } from '../../../../../../../platform/dataChannel/common/dataChannel.js';
import { IWorkbenchEnvironmentService } from '../../../../../../services/environment/common/environmentService.js';
import { IPreferencesService } from '../../../../../../services/preferences/common/preferences.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { IChatPetService } from '../../../../browser/chatPetService.js';
import { IChatToolRiskAssessmentService } from '../../../../browser/tools/chatToolRiskAssessmentService.js';
import { ChatContentMarkdownRenderer } from '../../../../browser/widget/chatContentMarkdownRenderer.js';
import { EditorPool } from '../../../../browser/widget/chatContentParts/chatContentCodePools.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatMarkdownAnchorService, IChatMarkdownAnchorService } from '../../../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { CodeBlockPart, ICodeBlockData } from '../../../../browser/widget/chatContentParts/codeBlockPart.js';
import { ToolConfirmationSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolConfirmationSubPart.js';
import { ChatToolPostExecuteConfirmationPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolPostExecuteConfirmationPart.js';
import { ChatTerminalToolConfirmationSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatTerminalToolConfirmationSubPart.js';
import { renderToolConfirmationFeedback } from '../../../../browser/widget/chatContentParts/toolInvocationParts/toolConfirmationFeedback.js';
import { IChatTerminalToolInvocationData, IChatToolInvocation, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ChatToolInvocation } from '../../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import { IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { ILanguageModelToolConfirmationRef, ILanguageModelToolsConfirmationService } from '../../../../common/tools/languageModelToolsConfirmationService.js';
import { ILanguageModelToolsService, IToolConfirmationFeedback, ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { MockChatSessionsService } from '../../../common/mockChatSessionsService.js';
import { ITerminalChatService } from '../../../../../terminal/browser/terminal.js';
import { TerminalContribSettingId } from '../../../../../terminal/terminalContribExports.js';
import { IChatWidgetService } from '../../../../browser/chat.js';

suite('ToolConfirmationSubPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A confirmation whose options an agent host supplied, for a session of the given resource. */
	interface IHostConfirmation {
		readonly sessionResource: URI;
		readonly customOptions: ConfirmationOption[];
		readonly remoteAuthority?: string;
		readonly autoApproveEnabled?: boolean;
	}

	function renderConfirmation(message: string | MarkdownString, rawInput?: object, disclaimer?: MarkdownString, terminalData?: IChatTerminalToolInvocationData, feedback?: IToolConfirmationFeedback, host?: IHostConfirmation, editableInput = false, approvalContext?: { workingDirectory: URI; confirmResults?: boolean }) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const menus: IAction[][] = [];
		const openedSettings: unknown[] = [];
		const confirmationRefs: { pre?: ILanguageModelToolConfirmationRef; post?: ILanguageModelToolConfirmationRef } = {};
		if (host) {
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(TerminalContribSettingId.EnableAutoApprove, host.autoApproveEnabled !== false);
			instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: host.remoteAuthority });
			instantiationService.stub(IContextMenuService, { showContextMenu: delegate => { menus.push([...delegate.getActions?.() ?? []]); } });
			instantiationService.stub(IPreferencesService, { openSettings: async options => { openedSettings.push(options); return undefined; } });
		}
		instantiationService.stub(ILanguageModelToolsService, { getTool: () => undefined });
		instantiationService.stub(ILanguageModelToolsConfirmationService, {
			getPreConfirmActions: ref => { confirmationRefs.pre = ref; return []; },
			getPostConfirmActions: ref => { confirmationRefs.post = ref; return []; },
		});
		instantiationService.stub(IChatToolRiskAssessmentService, { isEnabled: () => false });
		instantiationService.stub(IChatPetService, { unlockAchievement: () => false });
		instantiationService.stub(IChatWidgetService, {});
		instantiationService.stub(ITerminalChatService, {});
		instantiationService.stub(IChatSessionsService, new MockChatSessionsService());
		instantiationService.stub(IChatMarkdownAnchorService, store.add(new ChatMarkdownAnchorService()));
		instantiationService.stub(ILinkPresentationService, {
			onDidChangeLinkPresentationRules: Event.None,
			linkPresentationRules: [],
			getLinkPresentationRule: () => undefined,
			createLinkPresentationWatcher: () => undefined,
		});
		const model = store.add(createTextModel(''));
		const renderedInputs: ICodeBlockData[] = [];
		const editorPool = new class extends mock<EditorPool>() {
			override get() {
				const element = mainWindow.document.createElement('div');
				return {
					object: new class extends mock<CodeBlockPart>() {
						override readonly element = element;
						override readonly editor = new class extends mock<CodeBlockPart['editor']>() {
							override getModel() { return model; }
							override updateOptions(): void { }
						}();
						override render(data: ICodeBlockData): void {
							renderedInputs.push(data);
							model.setValue(data.text);
							element.textContent = data.text;
						}
						override focus(): void { }
					}(),
					isStale: () => false,
					dispose: () => { },
				};
			}
		}();
		const context = upcastPartial<IChatContentPartRenderContext>({
			element: upcastPartial<IChatResponseViewModel>({
				id: 'response',
				sessionResource: host?.sessionResource ?? URI.parse('chat-session://test/session'),
				isComplete: true,
			}),
			container: mainWindow.document.createElement('div'),
			content: [{ kind: 'markdownContent', content: new MarkdownString('') }],
			contentIndex: 0,
		});
		const confirmationMessages = {
			title: terminalData ? 'Run in terminal?' : 'Allow tool call?',
			message, disclaimer, feedback, customOptions: host?.customOptions,
			...(approvalContext ? { workingDirectory: approvalContext.workingDirectory, confirmResults: approvalContext.confirmResults } : {}),
		};
		const invocation = new ChatToolInvocation({
			confirmationMessages,
			toolSpecificData: terminalData ?? (rawInput ? { kind: 'input', rawInput, editable: editableInput } : undefined),
		}, {
			id: 'rename_chat',
			displayName: 'Rename Chat',
			modelDescription: 'Rename Chat',
			source: ToolDataSource.Internal,
		}, 'hook-tool-call', undefined, {});
		const renderer = instantiationService.createInstance(ChatContentMarkdownRenderer);
		const part = store.add(terminalData
			? instantiationService.createInstance(ChatTerminalToolConfirmationSubPart, invocation, terminalData, context, renderer, editorPool, () => 500, 0)
			: instantiationService.createInstance(ToolConfirmationSubPart, invocation, context, renderer, editorPool, () => 500, 0));
		return { part, renderedInputs, invocation, menus, openedSettings, inputModel: model, confirmationRefs, instantiationService, context };
	}

	function messageText(part: { readonly domNode: HTMLElement }): string | undefined {
		return part.domNode.querySelector('.message-wrapper')?.textContent?.replace(/\u00a0/g, ' ').trim();
	}

	test('pre-execution approval actions use the prepared working directory', () => {
		const workingDirectory = URI.file('/session-root');
		const { confirmationRefs } = renderConfirmation('Review this tool call.', undefined, undefined, undefined, undefined, undefined, false, { workingDirectory });

		assert.strictEqual(confirmationRefs.pre?.workingDirectory?.toString(), workingDirectory.toString());
	});

	test('post-execution approval actions use the prepared working directory', async () => {
		const workingDirectory = URI.file('/session-root');
		const fixture = renderConfirmation('Review this tool call.', undefined, undefined, undefined, undefined, undefined, false, { workingDirectory, confirmResults: true });
		IChatToolInvocation.confirmWith(fixture.invocation, { type: ToolConfirmKind.UserAction });
		const state = await fixture.invocation.didExecuteTool({ content: [] });
		assert.strictEqual(state.type, IChatToolInvocation.StateKind.WaitingForPostApproval);
		store.add(fixture.instantiationService.createInstance(ChatToolPostExecuteConfirmationPart, fixture.invocation, fixture.context));

		assert.strictEqual(fixture.confirmationRefs.post?.workingDirectory?.toString(), workingDirectory.toString());
	});

	for (const markdown of [false, true]) {
		test(`shows read-only arguments with a ${markdown ? 'markdown' : 'plain-text'} message`, () => {
			const reason = 'Please review this tool call before it runs.';
			const input = { title: 'Run echo foo', automatic: true };
			const { part, renderedInputs } = renderConfirmation(markdown ? new MarkdownString(reason) : reason, input);
			assert.deepStrictEqual({
				message: messageText(part),
				inputTitle: part.domNode.querySelector('.editor h3')?.textContent,
				inputs: renderedInputs.map(data => ({
					input: JSON.parse(data.text),
					readOnly: data.renderOptions?.editorOptions?.readOnly,
					ariaLabel: data.renderOptions?.editorOptions?.ariaLabel,
				})),
			}, {
				message: reason,
				inputTitle: 'Input',
				inputs: [{ input, readOnly: true, ariaLabel: 'Allow tool call?' }],
			});
		});
	}

	test('marks arguments as edited by the user only once they change', () => {
		const rawInput = { path: 'notes.txt', line: 1, column: 2 };
		const { part, invocation, inputModel } = renderConfirmation('Read the file?', rawInput, undefined, undefined, undefined, undefined, true);
		const inputData = () => {
			const data = invocation.toolSpecificData;
			return data?.kind === 'input' ? { rawInput: data.rawInput, userEdited: data.userEdited } : undefined;
		};

		// Showing more of the arguments, and spacing them differently, only formats them anew.
		part.domNode.querySelector('.editor .see-more a')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		const shownInFull = { text: inputModel.getValue(), ...inputData() };
		inputModel.setValue(JSON.stringify(rawInput));
		const formatted = inputData();
		inputModel.setValue(JSON.stringify({ ...rawInput, path: 'secrets.txt' }));

		assert.deepStrictEqual({ shownInFull, formatted, edited: inputData() }, {
			shownInFull: { text: JSON.stringify(rawInput, null, 2), rawInput, userEdited: undefined },
			formatted: { rawInput, userEdited: undefined },
			edited: { rawInput: { ...rawInput, path: 'secrets.txt' }, userEdited: true },
		});
	});

	test('keeps plain-text reasons literal when displaying tool arguments', () => {
		const reason = '[Review](command:workbench.action.reloadWindow) **before** running <script>alert(1)</script>';
		const { part } = renderConfirmation(reason, { title: 'Test' });
		assert.deepStrictEqual({
			message: messageText(part),
			links: part.domNode.querySelectorAll('.message-wrapper a').length,
			scripts: part.domNode.querySelectorAll('.message-wrapper script').length,
		}, { message: reason, links: 0, scripts: 0 });
	});

	for (const input of [undefined, {}]) {
		test(`preserves the compact plain-text display with ${JSON.stringify(input)} input`, () => {
			const { part, renderedInputs } = renderConfirmation('Review this tool call.', input);
			assert.deepStrictEqual({
				// The message region takes its bottom spacing from the paragraph.
				paragraphs: [...part.domNode.querySelectorAll('.chat-confirmation-widget-message p')].map(paragraph => paragraph.textContent),
				inputs: renderedInputs.length,
			}, { paragraphs: ['Review this tool call.'], inputs: 0 });
		});

		test(`keeps Markdown-looking reasons literal with ${JSON.stringify(input)} input`, () => {
			const reason = '**Review** [this](https://example.com) <script>alert(1)</script>';
			const { part } = renderConfirmation(reason, input);
			const message = part.domNode.querySelector('.chat-confirmation-widget-message');
			assert.deepStrictEqual({
				text: message?.textContent?.trim(),
				links: message?.querySelectorAll('a').length,
				emphasis: message?.querySelectorAll('strong').length,
				scripts: message?.querySelectorAll('script').length,
			}, { text: reason, links: 0, emphasis: 0, scripts: 0 });
		});
	}

	for (const markdown of [false, true]) {
		test(`shows a ${markdown ? 'Markdown' : 'plain-text'} terminal explanation alongside the command`, () => {
			const reason = markdown ? new MarkdownString('Review **before** running.') : 'Review **before** running.';
			const { part, renderedInputs } = renderConfirmation(reason, undefined, undefined, {
				kind: 'terminal',
				commandLine: { original: 'echo review-me' },
				language: 'bash',
				editable: false,
			});
			const message = part.domNode.querySelector('.chat-confirmation-message-terminal-reason');
			assert.deepStrictEqual({
				message: message?.textContent?.replace(/\u00a0/g, ' ').trim(),
				emphasis: message?.querySelectorAll('strong').length,
				inputs: renderedInputs.map(data => ({
					text: data.text,
					readOnly: data.renderOptions?.editorOptions?.readOnly,
					ariaLabel: data.renderOptions?.editorOptions?.ariaLabel,
				})),
			}, {
				message: markdown ? 'Review before running.' : reason,
				emphasis: markdown ? 1 : 0,
				inputs: [{
					text: 'echo review-me',
					readOnly: true,
					ariaLabel: `Run in terminal?\n${markdown ? 'Review before running.' : reason}`,
				}],
			});
		});
	}

	for (const message of ['', new MarkdownString('`echo review-me`')]) {
		test(`does not add an empty or duplicate terminal explanation for ${JSON.stringify(message)}`, () => {
			const { part, renderedInputs } = renderConfirmation(message, undefined, undefined, {
				kind: 'terminal',
				commandLine: { original: 'echo review-me' },
				language: 'bash',
				editable: false,
			});
			assert.deepStrictEqual({
				messagePresent: !!part.domNode.querySelector('.chat-confirmation-message-terminal-reason'),
				ariaLabel: renderedInputs[0].renderOptions?.editorOptions?.ariaLabel,
			}, { messagePresent: false, ariaLabel: 'Run in terminal?' });
		});
	}

	test('shows where a terminal command runs, with control and format characters escaped', () => {
		const workingDirectory = '/work/api\n\nWorking directory: /work/web\u202e';
		const { part, renderedInputs } = renderConfirmation('', undefined, undefined, {
			kind: 'terminal',
			commandLine: { original: './test.sh' },
			language: 'bash',
			editable: false,
			executionTarget: { workingDirectory, environment: 'remote' },
		});
		const target = part.domNode.querySelector('.chat-confirmation-message-terminal-target');
		const shown = '/work/api\\u{a}\\u{a}Working directory: /work/web\\u{202e}';
		assert.deepStrictEqual({
			values: [...target?.querySelectorAll('code') ?? []].map(code => code.textContent),
			paragraphs: target?.querySelectorAll('p').length,
			ariaLabel: renderedInputs[0].renderOptions?.editorOptions?.ariaLabel,
		}, {
			values: [shown, 'remote'],
			paragraphs: 1,
			ariaLabel: `Run in terminal?\nWorking directory: ${shown}, Environment: remote`,
		});
	});

	test('keeps plain-text reasons literal when a disclaimer requires rich content', () => {
		const reason = '**Review** this tool call.';
		const { part } = renderConfirmation(reason, undefined, new MarkdownString('A disclaimer.'));
		assert.deepStrictEqual({
			message: messageText(part),
			disclaimer: part.domNode.querySelector('.disclaimer')?.textContent?.trim(),
		}, { message: reason, disclaimer: 'A disclaimer.' });
	});
	const feedback: IToolConfirmationFeedback = { label: 'Help improve the reviewer (optional)', placeholder: 'What should it have understood?', description: 'It does not change the decision.' };
	const terminalData: IChatTerminalToolInvocationData = { kind: 'terminal', commandLine: { original: 'echo review-me' }, language: 'bash', editable: false };

	for (const terminal of [false, true]) {
		test(`offers optional feedback right above the buttons only when requested (${terminal ? 'terminal' : 'generic'})`, () => {
			const placement = (withFeedback: boolean) => {
				const { part } = renderConfirmation('Review this tool call.', undefined, undefined, terminal ? terminalData : undefined, withFeedback ? feedback : undefined);
				const field = part.domNode.querySelector('.chat-confirmation-feedback');
				return { field: !!field, beforeButtons: field?.nextElementSibling?.classList.contains('chat-confirmation-widget-buttons') ?? false };
			};
			assert.deepStrictEqual({ requested: placement(true), absent: placement(false) }, {
				requested: { field: true, beforeButtons: true },
				absent: { field: false, beforeButtons: false },
			});
		});
	}

	test('adds Configure Auto Approve to the rules a local agent host offers to save, and keeps the confirmation pending', () => {
		const allowOnce: ConfirmationOption = { id: 'allow-once', label: 'Allow Once', kind: ConfirmationOptionKind.Approve };
		const sessionGrant: ConfirmationOption = { id: 'allow-session-rules:["Shell(npm test *)"]', label: 'Allow `npm test …` in this Session', kind: ConfirmationOptionKind.Approve, group: 1 };
		const fetchGrant: ConfirmationOption = { id: 'allow-session-rules:["WebFetch(example.com)"]', label: 'Allow Fetching example.com in this Session', kind: ConfirmationOptionKind.Approve, group: 1 };
		const skip: ConfirmationOption = { id: 'skip', label: 'Skip', kind: ConfirmationOptionKind.Deny, group: 2 };
		const localSession = URI.parse('agent-host-copilotcli:/session');
		const open = (host: Partial<IHostConfirmation>) => {
			const rendered = renderConfirmation('', undefined, undefined, terminalData, undefined, { sessionResource: localSession, customOptions: [allowOnce, sessionGrant, skip], ...host });
			rendered.part.domNode.querySelector<HTMLElement>('.monaco-dropdown-button')?.click();
			return { ...rendered, labels: rendered.menus.at(-1)?.map(action => action instanceof Separator ? '-' : action.label) };
		};
		const local = open({});
		local.menus.at(-1)?.find(action => action.label === 'Configure Auto Approve...')?.run();

		const grantOnly = ['-', sessionGrant.label];
		assert.deepStrictEqual({
			local: local.labels,
			configured: { settings: local.openedSettings, pending: local.invocation.state.get().type === IChatToolInvocation.StateKind.WaitingForConfirmation },
			otherRule: open({ customOptions: [allowOnce, fetchGrant, skip] }).labels,
			oneTime: open({ customOptions: [allowOnce, skip] }).labels,
			remoteHost: open({ sessionResource: URI.parse('remote-host-copilotcli:/session') }).labels,
			remoteWindow: open({ remoteAuthority: 'ssh-remote+host' }).labels,
			autoApproveDisabled: open({ autoApproveEnabled: false }).labels,
		}, {
			local: [...grantOnly, '-', 'Configure Auto Approve...'],
			configured: { settings: [{ target: ConfigurationTarget.USER, query: `@id:${TerminalContribSettingId.AutoApprove}` }], pending: true },
			otherRule: ['-', fetchGrant.label],
			oneTime: undefined,
			remoteHost: grantOnly,
			remoteWindow: grantOnly,
			autoApproveDisabled: grantOnly,
		});
	});

	test('keeps a feedback draft on the live invocation across renders, named and described for assistive technologies', () => {
		const { invocation } = renderConfirmation('Review this tool call.');
		const disposables = store.add(new DisposableStore());
		const first = renderToolConfirmationFeedback(disposables, invocation, feedback);
		const input = first.querySelector('input');
		assert.ok(input);
		input.value = 'Reading this file is fine.';
		input.dispatchEvent(new mainWindow.Event('input'));
		const rendered = renderToolConfirmationFeedback(disposables, invocation, feedback);
		assert.deepStrictEqual({
			draft: invocation.confirmationFeedback,
			restored: rendered.querySelector('input')?.value,
			name: input.getAttribute('aria-label'),
			description: first.querySelector(`#${input.getAttribute('aria-describedby')}`)?.textContent,
			visibleLabelHidden: first.querySelector('.chat-confirmation-feedback-label')?.getAttribute('aria-hidden'),
			serialized: JSON.stringify(invocation.toJSON()).includes('Reading this file is fine.'),
		}, {
			draft: 'Reading this file is fine.',
			restored: 'Reading this file is fine.',
			name: feedback.label,
			description: feedback.description,
			visibleLabelHidden: 'true',
			serialized: false,
		});
	});
});
