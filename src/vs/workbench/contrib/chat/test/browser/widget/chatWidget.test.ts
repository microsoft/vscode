/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { toAction } from '../../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { createStringDataTransferItem, VSDataTransfer } from '../../../../../../base/common/dataTransfer.js';
import { HierarchicalKind } from '../../../../../../base/common/hierarchicalKind.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { autorun, constObservable, derived, IObservable, IReader, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mockObject, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { setARIAContainer, status } from '../../../../../../base/browser/ui/aria/aria.js';
import { OffsetRange } from '../../../../../../editor/common/core/ranges/offsetRange.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { CopyPasteController } from '../../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { IBulkEditService } from '../../../../../../editor/browser/services/bulkEditService.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { DocumentPasteEditProvider } from '../../../../../../editor/common/languages.js';
import { ITestCodeEditor, withAsyncTestCodeEditor, withTestCodeEditor } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { withNextActionPredictionSteer } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { AgentHostClaudeAgentEnabledSettingId, AgentHostCodexAgentEnabledSettingId } from '../../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IUndoRedoService } from '../../../../../../platform/undoRedo/common/undoRedo.js';
import { ISharedWebContentExtractorService } from '../../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { ResolvedKeybinding } from '../../../../../../base/common/keybindings.js';
import { NextActionPredictionEnabledSettingId, NextActionPredictionSuggestOnRequestSettingId } from '../../../common/sessionObserver/chatSessionObserver.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { createDecorator, IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ILinkDescriptor, ILinkOptions, Link } from '../../../../../../platform/opener/browser/link.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY, NullManagedSettingsService, requiresCopilotAgentHost } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { SaveReason } from '../../../../../common/editor.js';
import { IEditorService, ISaveAllEditorsOptions, ISaveEditorsResult } from '../../../../../services/editor/common/editorService.js';
import { TestEditorService } from '../../../../../test/browser/workbenchTestServices.js';
import { IChatAttachmentResolveService } from '../../../browser/attachments/chatAttachmentResolveService.js';
import { ChatAttachmentModel, IChatAttachmentChangeEvent } from '../../../browser/attachments/chatAttachmentModel.js';
import { ChatWidgetPasteTarget } from '../../../browser/attachments/chatWidgetPasteTarget.js';
import { ChatSubmitRequestOutcome, IChatSubmitRequestHandlerService, IChatSubmitRequestResult } from '../../../browser/chatSubmitRequestHandlerService.js';
import { IChatTipService } from '../../../browser/chatTipService.js';
import { ChatSuggestedRequestService } from '../../../browser/sessionObserver/chatSuggestedRequestService.js';
import { ChatUserInteraction, ChatUserInteractionTimingResult, IChatUserInteractionOptions } from '../../../browser/chatUserInteractionTelemetry.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { acceptAndAwaitSentRequest, ChatWidget, computeChatSessionStateIndicatorState, getImmediateSilentSlashCommandPart, IChatWidgetRequestAcceptedEvent, layoutChatWidgetForInputHeight, saveAllBeforeChatSend, shouldShowChatTip, shouldShowChatWelcome, shouldUnlockChatPetQueueOrSteeringMessage, shouldUnlockChatPetRequestRevision } from '../../../browser/widget/chatWidget.js';
import { IChatListItemTemplate } from '../../../browser/widget/chatListRenderer.js';
import { ChatViewPaneTarget, IChatAcceptInputOptions, IChatListItemRendererOptions, IChatScrollAnchor, IChatWidget, IChatWidgetService, IChatWidgetViewModelChangeEvent, IChatWidgetViewOptions } from '../../../browser/chat.js';
import { ChatInputPart } from '../../../browser/widget/input/chatInputPart.js';
import { createPastedTextArtifact } from '../../../browser/widget/input/editor/chatPasteProviders.js';
import { ChatRequestVariableSet, ChatSessionReferenceVariableId } from '../../../common/attachments/chatVariableEntries.js';
import { ChatOpenDiagnosticsService } from '../../../common/chatOpenDiagnosticsService.js';
import { clearChatMarks } from '../../../common/chatPerf.js';
import { CloudSandboxSessionTrace } from '../../../common/cloudSandboxSessionTrace.js';
import { ChatRequestQueueKind, ChatSendResult, ChatSendResultSent, IChatSendRequestData, IChatSendRequestOptions, IChatService } from '../../../common/chatService/chatService.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatPermissionLevel } from '../../../common/constants.js';
import { IChatMode } from '../../../common/chatModes.js';
import { ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';
import { ChatResponseModelChangeReason, IChatChangeEvent, IChatModel, IChatRequestModel, IChatRequestNeedsInputInfo, IChatResponseModel } from '../../../common/model/chatModel.js';
import { computeChatModelIsIdle } from '../../../common/model/chatModelIdle.js';
import { ChatViewModel, IChatRequestViewModel, IChatScheduledRequestEditing } from '../../../common/model/chatViewModel.js';
import { IIntendedModelSelection, ModelSelectionReason } from '../../../common/modelSelection.js';
import { ChatRequestAgentPart, ChatRequestDynamicVariablePart, ChatRequestSlashCommandPart, ChatRequestSlashPromptPart, ChatRequestTextPart, IParsedChatRequest } from '../../../common/requestParser/chatParserTypes.js';
import { IChatAgentData, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { IChatVariablesService, IDynamicVariable } from '../../../common/attachments/chatVariables.js';
import { IChatSlashCommandService } from '../../../common/participants/chatSlashCommands.js';
import { IPromptsService, PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { PromptFileParser } from '../../../common/promptSyntax/promptFileParser.js';
import { PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { ChatDynamicVariableModel, dynamicVariableDecorationType } from '../../../browser/attachments/chatDynamicVariables.js';
import { ChatRequestParser } from '../../../common/requestParser/chatRequestParser.js';
import { ToolAndToolSetEnablementMap } from '../../../common/tools/languageModelToolsService.js';
import { observePromptTimelineHostWidth } from '../../../browser/promptTimeline/promptTimelineWidgetContrib.js';
import { ChatContentMarkdownRenderer } from '../../../browser/widget/chatContentMarkdownRenderer.js';
import { ChatSuggestNextWidget } from '../../../browser/widget/chatContentParts/chatSuggestNextWidget.js';
import { CHAT_READ_ONLY_BANNER_HEIGHT, ChatReadOnlyBanner, IChatReadOnlyBannerContent } from '../../../browser/widget/chatReadOnlyBanner.js';
import { getSubagentEditorResource } from '../../../browser/widget/chatContentParts/chatSubagentOpenChat.js';
import { IChatViewWelcomeContent } from '../../../browser/viewsWelcome/chatViewWelcomeController.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { createChatUserInteractionTestHarness } from '../chatUserInteractionTestUtils.js';
import { getChatSessionType, LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { ChatSessionArchiveActionWording } from '../../../../../../platform/chat/common/sessionArchiveActions.js';
import { IChatSessionsService, ResolvedChatSessionsExtensionPoint, SessionType } from '../../../common/chatSessionsService.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { MockChatModel } from '../../common/model/mockChatModel.js';
import '../../../../modernUI/browser/media/sidebarColors.css';

suite('ChatWidget', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createInputWidget(editor: ITestCodeEditor, services: TestInstantiationService) {
		const attachments = store.add(new ChatAttachmentModel(upcastPartial<IFileService>({}), upcastPartial<ISharedWebContentExtractorService>({}), upcastPartial<IChatAttachmentResolveService>({})));
		const input: ChatInputPart = Object.create(ChatInputPart.prototype, {
			_inputEditor: { value: editor },
			attachmentModel: { value: attachments },
		});
		const contribs: ChatDynamicVariableModel[] = [];
		const widget: ChatWidget = Object.create(ChatWidget.prototype, {
			input: { value: input },
			contribs: { value: contribs },
			undoRedoService: { value: services.get(IUndoRedoService) },
			onDidChangeActiveInputEditor: { value: Event.None },
		});
		store.add(services.get(ICodeEditorService).registerDecorationType('test', dynamicVariableDecorationType, {}));
		const variables = store.add(new ChatDynamicVariableModel(widget, upcastPartial<ILabelService>({ getUriLabel: uri => uri.path })));
		contribs.push(variables);
		return { widget, variables };
	}

	test('repeated prefills keep the draft one undo step away, separate from typing and resets', () => {
		withTestCodeEditor('Unsent\r\ndraft', {}, (editor, _, services) => {
			const { widget } = createInputWidget(editor, services);
			widget.setInput('Create a skill\nfor ', { undoable: true });
			widget.setInput('Create a skill\nfor ', { undoable: true });
			editor.trigger('keyboard', 'type', { text: 'testing' });
			const values = [editor.getValue()];
			editor.getModel().undo();
			values.push(editor.getValue());
			editor.getModel().undo();
			values.push(editor.getValue());
			widget.setInput('Restored session');
			editor.getModel().undo();
			values.push(editor.getValue());
			assert.deepStrictEqual(values, ['Create a skill\r\nfor testing', 'Create a skill\r\nfor ', 'Unsent\r\ndraft', 'Restored session']);
		});
	});

	test('a prefill does not inherit matching references and undo restores the original skill and file', () => {
		withTestCodeEditor('/review #file', {}, (editor, _, services) => {
			const { widget, variables } = createInputWidget(editor, services);
			const skill: IDynamicVariable = { id: 'review', range: new Range(1, 1, 1, 8), data: { $mid: 'agentHostCompletion', kind: 'skill' } };
			const file: IDynamicVariable = { id: 'file', range: new Range(1, 9, 1, 14), isFile: true, data: URI.file('/notes.md') };
			variables.addReference(skill);
			variables.addReference(file);
			const prompt = 'Explain what /reviewer stands for.';
			widget.setInput(prompt, { undoable: true });
			const state = () => [editor.getValue(), variables.variables];
			const prefilled = state();
			editor.getModel().undo();
			const undone = state();
			editor.getModel().redo();
			assert.deepStrictEqual({ prefilled, undone, redone: state() }, {
				prefilled: [prompt, []],
				undone: ['/review #file', [skill, file]],
				redone: [prompt, []],
			});
		});
	});

	test('undoing a prefill without inline pills restores pasted contents as well as their mentions', () => {
		const first = createPastedTextArtifact('First log\n', [], { minLength: 1 })!;
		const second = createPastedTextArtifact('Second log\n', [first.attachment], { minLength: 1 })!;
		const draft = `${first.referenceText} and ${second.referenceText}`;
		withTestCodeEditor(draft, {}, (editor, _, services) => {
			const { widget, variables } = createInputWidget(editor, services);
			const onDidChangeParsedInput = store.add(new Emitter<void>());
			Object.defineProperties(widget.input, {
				currentModeKind: { value: ChatModeKind.Agent },
				selectedToolsModel: { value: { entriesMap: constObservable(ToolAndToolSetEnablementMap.fromEntries([])) } },
			});
			Object.defineProperties(widget, {
				viewOptions: { value: {} },
				_viewModel: { value: { model: { sessionResource: URI.parse('chat-session:/session') } } },
				_location: { value: { location: ChatAgentLocation.Chat } },
				requestParser: { value: new ChatRequestParser(upcastPartial<IChatAgentService>({}), upcastPartial<IChatVariablesService>({}), upcastPartial<IChatSlashCommandService>({}), upcastPartial<IPromptsService>({})) },
				_onDidChangeParsedInput: { value: onDidChangeParsedInput },
				onDidChangeParsedInput: { value: onDidChangeParsedInput.event },
			});
			store.add(editor.onDidChangeModelContent(() => widget.refreshParsedInput()));
			const observePromptAttachments = Reflect.get(ChatWidget.prototype, 'observePromptAttachments') as (this: ChatWidget) => IDisposable;
			store.add(observePromptAttachments.call(widget));
			const paste = new ChatWidgetPasteTarget(widget);
			for (const { attachment, referenceText } of [first, second]) {
				const start = draft.indexOf(referenceText) + 1;
				paste.addInlineAttachment(attachment, referenceText, new Range(1, start, 1, start + referenceText.length));
			}
			const state = () => ({
				text: editor.getValue(),
				references: variables.variables,
				attachments: widget.attachmentModel.attachments,
			});
			const original = state();
			assert.deepStrictEqual(original.attachments.map(entry => entry.value), [first.attachment.value, second.attachment.value]);
			widget.setInput('New prompt', { undoable: true });
			const prefilled = state();
			editor.getModel().undo();
			const undone = state();
			editor.getModel().redo();
			const replacement = { text: 'New prompt', references: [], attachments: [] };
			assert.deepStrictEqual({ prefilled, undone, redone: state() }, { prefilled: replacement, undone: original, redone: replacement });
		});
	});

	test('a prefill during chat preparation restores the draft selection on undo and the end cursor on redo', () => {
		withTestCodeEditor('Line one\nLine two', { readOnly: true }, (editor, _, services) => {
			const { widget } = createInputWidget(editor, services);
			editor.setSelection(new Range(1, 3, 2, 5));
			widget.setInput('New prompt\n', { undoable: true });
			editor.updateOptions({ readOnly: false });
			const state = () => [editor.getValue(), editor.getSelection().toString()];
			const prefilled = state();
			editor.getModel().undo();
			const undone = state();
			editor.getModel().redo();
			assert.deepStrictEqual({ prefilled, undone, redone: state() }, {
				prefilled: ['New prompt\n', '[2,1 -> 2,1]'],
				undone: ['Line one\nLine two', '[1,3 -> 2,5]'],
				redone: ['New prompt\n', '[2,1 -> 2,1]'],
			});
		});
	});

	test('chat surface colors follow scoped side bar theme overrides', () => {
		const root = dom.append(document.body, dom.$('.monaco-workbench.modern-ui'));
		root.style.cssText = '--vscode-sideBar-background: #ffffff; --vscode-sideBar-foreground: #000000; --vscode-modernSideBar-background: #000000; --vscode-modernSideBar-foreground: #ffffff; --vscode-panel-background: #123456;';
		store.add(toDisposable(() => root.remove()));

		const actual = ['sidebar', 'auxiliarybar'].map(part => {
			const sidebar = dom.append(root, dom.$(`.part.${part}`));
			const container = dom.append(sidebar, dom.$('.interactive-session'));
			const message = dom.append(container, dom.$('.interactive-item-container'));
			message.style.backgroundColor = 'var(--vscode-chat-list-background)';
			const styles = { listForeground: 'sideBar.foreground', listBackground: 'sideBar.background', overlayBackground: 'sideBar.background', inputEditorBackground: 'sideBar.background', resultEditorBackground: 'editor.background' };
			const widget = Object.assign(Object.create(ChatWidget.prototype), {
				container,
				styles,
				editorOptions: { configuration: { resultEditor: {} } },
			}) as ChatWidget;
			const update = Reflect.get(ChatWidget.prototype, 'onDidStyleChange') as (this: ChatWidget) => void;
			update.call(widget);
			const read = () => {
				const style = dom.getWindow(message).getComputedStyle(message);
				return [style.backgroundColor, style.color];
			};
			const modern = read();
			root.classList.remove('modern-ui');
			const legacy = read();
			root.classList.add('modern-ui');
			const restored = read();
			root.style.removeProperty('--vscode-modernSideBar-background');
			root.style.removeProperty('--vscode-modernSideBar-foreground');
			const unset = read();
			root.style.setProperty('--vscode-modernSideBar-background', '#000000');
			root.style.setProperty('--vscode-modernSideBar-foreground', '#ffffff');
			widget.setStyles({ ...styles, listBackground: 'panel.background' });
			return { modern, legacy, restored, unset, changedBackground: read() };
		});
		assert.deepStrictEqual(actual, Array.from({ length: 2 }, () => ({
			modern: ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'],
			legacy: ['rgb(255, 255, 255)', 'rgb(0, 0, 0)'],
			restored: ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'],
			unset: ['rgb(255, 255, 255)', 'rgb(0, 0, 0)'],
			changedBackground: ['rgb(18, 52, 86)', 'rgb(255, 255, 255)'],
		})));
	});

	test('updates the empty-chat welcome title when agents share a greeting', () => {
		const message = observableValue<string | undefined>('message', 'Hello');
		const currentMode = observableValue<IChatMode>('mode', upcastPartial<IChatMode>({ name: constObservable('First Agent'), welcomeMessage: constObservable('Hello'), isBuiltin: false }));
		let renders = 0;
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			welcomeMessageContainer: dom.$('div'),
			renderWelcomeViewContentIfNeeded: () => { renders++; },
		}) as ChatWidget;
		const observe = Reflect.get(ChatWidget.prototype, '_observeAgentEmptyChatMessage') as (this: ChatWidget, input: ChatInputPart) => IDisposable;
		const getWelcomeViewContent = Reflect.get(ChatWidget.prototype, 'getWelcomeViewContent') as (this: ChatWidget, additionalMessage: undefined) => IChatViewWelcomeContent;

		store.add(observe.call(widget, upcastPartial<ChatInputPart>({ currentModeObs: currentMode })));
		currentMode.set(upcastPartial<IChatMode>({ name: constObservable('Second Agent'), welcomeMessage: message, isBuiltin: false }), undefined);
		const title = getWelcomeViewContent.call(widget, undefined).title;
		message.set('Updated', undefined);
		const updated = getWelcomeViewContent.call(widget, undefined).message;
		currentMode.set(upcastPartial<IChatMode>({ name: constObservable('Agent'), isBuiltin: true }), undefined);
		assert.deepStrictEqual({ title, updated: typeof updated === 'string' ? updated : updated.value, renders }, { title: 'Second Agent', updated: 'Updated', renders: 4 });
	});

	test('model binding only resets tip rotation when the widget owns the tip', () => {
		const resetCounts: number[] = [];
		for (const renderGettingStartedTip of [undefined, true, false]) {
			let resets = 0;
			const model = store.add(new MockChatModel(URI.parse('test:/session')));
			const inputPart = upcastPartial<ChatInputPart>({
				clearTodoListWidget: () => { },
				clearArtifactsWidget: () => { },
				setInputModel: () => { throw new Error('stop after tip initialization'); },
			});
			const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
				container: dom.$('div'),
				inputPartDisposable: { value: inputPart },
				viewOptions: { renderGettingStartedTip },
				logService: new NullLogService(),
				_setResponseIdentity: () => { },
				chatSuggestNextWidget: { hide: () => { } },
				chatTipService: upcastPartial<IChatTipService>({ resetSession: () => { resets++; } }),
				clearGettingStartedTip: () => { },
			});

			assert.throws(() => widget.setModel(model), /stop after tip initialization/);
			resetCounts.push(resets);
		}

		assert.deepStrictEqual(resetCounts, [1, 1, 0]);
	});

	test('history failure updates the existing read-only banner without repeating announcements or retaining hovers', () => {
		let activeHovers = 0;
		let createdHovers = 0;
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IOpenerService, { open: async () => true });
		instantiation.stub(IHoverService, upcastPartial<IHoverService>({
			setupDelayedHover: () => {
				activeHovers++;
				createdHovers++;
				return toDisposable(() => activeHovers--);
			},
		}));
		const banner = store.add(instantiation.createInstance(ChatReadOnlyBanner));
		banner.setVisible(true);
		banner.setContent({ message: 'Couldn\'t refresh this conversation. Recent messages may be missing.' });
		const text = banner.domNode.querySelector('.chat-readonly-banner-text')!;
		const firstNode = text.firstChild;
		banner.setContent({ message: 'Couldn\'t refresh this conversation. Recent messages may be missing.' });
		const updating = { message: text.textContent, sameNode: firstNode === text.firstChild, activeHovers, createdHovers };
		banner.setContent({ message: 'This chat is read-only' });
		const restored = text.textContent;
		banner.dispose();
		assert.deepStrictEqual({ updating, restored, activeHovers, role: banner.domNode.getAttribute('role') }, {
			updating: { message: 'Couldn\'t refresh this conversation. Recent messages may be missing.', sameNode: true, activeHovers: 1, createdHovers: 2 },
			restored: 'This chat is read-only', activeHovers: 0, role: 'status',
		});
	});

	test('announces next actions once, after the completed response and without replacing it or moving focus', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const host = dom.append(mainWindow.document.body, dom.$('div'));
		setARIAContainer(host);
		store.add(toDisposable(() => host.remove()));
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IConfigurationService, new TestConfigurationService());
		instantiation.stub(IContextMenuService, upcastPartial<IContextMenuService>({}));
		instantiation.stub(IChatSessionsService, upcastPartial<IChatSessionsService>({ getAllChatSessionContributions: () => [] }));
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		instantiation.stub(IHoverService, NullHoverService);
		const suggestNext = store.add(instantiation.createInstance(ChatSuggestNextWidget));
		const plan = upcastPartial<IChatMode>({
			id: 'plan', name: constObservable('Plan'), label: constObservable('Plan'),
			handOffs: constObservable([{ agent: 'agent', label: 'Start Implementation', prompt: 'Implement', send: true }, { agent: 'agent', label: 'Open in Editor', prompt: 'Open' }]),
		});
		const response = { setVote: () => { }, isComplete: true, isCanceled: false, model: { request: { modeInfo: { modeInstructions: { name: 'Plan' } } } } };
		const state = { permissionLevel: ChatPermissionLevel.Default, autoHandoffs: 0 };
		const viewModel = { getItems: () => [response], model: { getRequests: () => [{ response }] } };
		const inputPart = {
			currentChatModesObs: constObservable({ findModeByName: (name: string) => name === 'Plan' ? plan : undefined }),
			get currentModeInfo() { return { permissionLevel: state.permissionLevel }; },
			clearTodoListWidget: () => { }, setVisible: () => { },
		};
		const onDidHide = store.add(new Emitter<void>());
		const widget: {
			onDidCompleteRequest(): void;
			renderChatSuggestNextWidget(): void;
			setVisible(visible: boolean): void;
			_viewModel: object;
		} = Object.assign(Object.create(ChatWidget.prototype), {
			lifecycleService: { willShutdown: false }, _readOnly: false, _visible: observableValue('visible', true), visibleChangeCount: 0, _viewModel: viewModel,
			chatSuggestNextWidget: suggestNext, suggestNextAnnouncement: store.add(new MutableDisposable()),
			inputPartDisposable: { value: inputPart }, configurationService: new TestConfigurationService(), listWidget: { setVisible: () => { } },
			telemetryService: NullTelemetryService, handleNextPromptSelection: () => state.autoHandoffs++, _onDidHide: onDidHide, onDidHide: onDidHide.event,
			visibilityTimeoutDisposable: store.add(new MutableDisposable()), visibilityAnimationFrameDisposable: store.add(new MutableDisposable()),
			listContainer: host, _onDidShow: { fire: () => { } }, onDidChangeItems: () => { }, revealPendingRequest: () => { },
		});
		host.appendChild(suggestNext.domNode);
		const focused = dom.append(host, dom.$('textarea'));
		focused.focus();

		host.appendChild(suggestNext.statusNode);
		const responseRegions = () => Array.from(host.querySelectorAll('.monaco-status'), region => region.textContent).filter(Boolean);
		/** What the next actions region holds once a completion had time to be announced. */
		const announced = async (act: () => void, hideFirst = true) => {
			if (hideFirst) {
				suggestNext.hide();
			}
			suggestNext.statusNode.textContent = '';
			act();
			await timeout(1000);
			return suggestNext.statusNode.textContent;
		};
		// The response is spoken through the shared status region right after it completes.
		suggestNext.hide();
		widget.onDidCompleteRequest();
		status('A response');
		const whenResponseIsSpoken = { response: responseRegions(), nextActions: suggestNext.statusNode.textContent };
		await timeout(1000);
		const completed = { whenResponseIsSpoken, afterwards: { response: responseRegions(), nextActions: suggestNext.statusNode.textContent } };
		const focusKept = mainWindow.document.activeElement === focused;
		const visibilityReasserted = await announced(() => {
			widget.onDidCompleteRequest();
			widget.setVisible(true);
		});
		widget.renderChatSuggestNextWidget();
		const clearedWhenRerendered = suggestNext.statusNode.textContent;
		const alreadyShown = await announced(() => widget.onDidCompleteRequest(), false);
		suggestNext.statusNode.textContent = 'Announced';
		suggestNext.hide();
		const clearedWhenHidden = suggestNext.statusNode.textContent;
		const silent = {
			alreadyShown,
			restoredOrRerendered: await announced(() => widget.renderChatSuggestNextWidget()),
			cancelled: await announced(() => {
				response.isCanceled = true;
				widget.onDidCompleteRequest();
				response.isCanceled = false;
			}),
			automaticHandoff: await announced(() => {
				state.permissionLevel = ChatPermissionLevel.Autopilot;
				widget.onDidCompleteRequest();
				state.permissionLevel = ChatPermissionLevel.Default;
			}),
			chatHiddenThenShown: await announced(() => {
				widget.onDidCompleteRequest();
				widget.setVisible(false);
				widget.setVisible(true);
			}),
			completedWhileChatHidden: await announced(() => {
				widget.setVisible(false);
				widget.onDidCompleteRequest();
				widget.setVisible(true);
			}),
			actionsHiddenThenShown: await announced(() => {
				widget.onDidCompleteRequest();
				suggestNext.hide();
				widget.renderChatSuggestNextWidget();
			}),
			otherChat: await announced(() => {
				widget.onDidCompleteRequest();
				widget._viewModel = { ...viewModel };
			}),
			actionsNotPresented: await announced(() => {
				widget._viewModel = viewModel;
				suggestNext.domNode.remove();
				widget.onDidCompleteRequest();
			}),
		};

		const nextActions = 'Next actions available: Start Implementation, Start with Autopilot, Open in Editor';
		assert.deepStrictEqual({ completed, focusKept, visibilityReasserted, clearedWhenRerendered, clearedWhenHidden, silent, autoHandoffs: state.autoHandoffs }, {
			completed: {
				whenResponseIsSpoken: { response: ['A response'], nextActions: '' },
				afterwards: { response: ['A response'], nextActions },
			},
			focusKept: true, visibilityReasserted: nextActions, clearedWhenRerendered: '', clearedWhenHidden: '',
			silent: {
				alreadyShown: '', restoredOrRerendered: '', cancelled: '', automaticHandoff: '', chatHiddenThenShown: '',
				completedWhileChatHidden: '', actionsHiddenThenShown: '', otherChat: '', actionsNotPresented: '',
			},
			autoHandoffs: 1,
		});
	}));

	test('records the first visible transcript refresh once on the correlated local trace', () => {
		const messages: string[] = [];
		const logService = new class extends NullLogService {
			override info(message: string): void { messages.push(message); }
		}();
		const trace = store.add(new CloudSandboxSessionTrace(logService));
		const resource = URI.parse('test:/private-session');
		const model = upcastPartial<IChatModel>({ sessionResource: resource });
		trace.associate(model);
		const visible = observableValue('visible', false);
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			_visible: visible,
			_viewModel: upcastPartial<ChatViewModel>({ model, sessionResource: resource, getItems: () => [] }),
			_pendingFirstRenderSessionResource: resource,
			_onWillMaybeChangeHeight: store.add(new Emitter<void>()),
			_onDidChangeFindableContent: store.add(new Emitter<void>()),
			logService,
			chatOpenDiagnosticsService: store.add(new ChatOpenDiagnosticsService(new NullLogService())),
			listWidget: { setVisibleChangeCount: () => { }, refresh: () => { } },
			renderWelcomeViewContentIfNeeded: () => { },
			renderFollowups: () => { },
		}) as { onDidChangeItems(): void };
		widget.onDidChangeItems();
		const whileHidden = messages.filter(message => message.includes('event=firstRender')).length;
		visible.set(true, undefined);
		widget.onDidChangeItems();
		widget.onDidChangeItems();

		assert.deepStrictEqual({
			whileHidden,
			whenVisible: messages.filter(message => message.includes(`traceId=${trace.id} event=firstRender`)).length,
			privateData: messages.some(message => message.includes('private-session')),
		}, { whileHidden: 0, whenVisible: 1, privateData: false });
	});

	function createRespondentWidget(lockedAgent: boolean, selectedChat = constObservable(URI.parse('agent-host-copilotcli:/session#peer')), sandboxedChat?: URI) {
		const resource = selectedChat.get();
		let placeholder: string | undefined;
		const viewModel = upcastPartial<ChatViewModel>({
			get sessionResource() { return selectedChat.get(); },
			get inputPlaceholder() { return placeholder; },
			setInputPlaceholder: (text: string) => { placeholder = text; },
			resetInputPlaceholder: () => { placeholder = undefined; },
		});
		const editorPlaceholders: (string | undefined)[] = [];
		const rendererOptions: (IChatListItemRendererOptions['responseIdentity'])[] = [];
		const modelPools: ({ pool: string | undefined; resource: string | undefined; revalidate?: boolean } | { cleared: true; revalidate?: boolean } | undefined)[] = [];
		const contextKeyService = new MockContextKeyService();
		const requestInProgress = ChatContextKeys.requestInProgress.bindTo(contextKeyService);
		const hasActiveRequest = ChatContextKeys.hasActiveRequest.bindTo(contextKeyService);
		requestInProgress.set(true);
		hasActiveRequest.set(true);
		const toolbarStates: { requestInProgress: boolean; hasActiveRequest: boolean }[] = [];
		let listViewModel: ChatViewModel | undefined = viewModel;
		const listViewModelsOnRefresh: (string | undefined)[] = [];
		const inputPart = upcastPartial<ChatInputPart>({
			sandboxToggleChecked: derived(reader => selectedChat.read(reader) === sandboxedChat),
			currentModeObs: observableValue('mode', upcastPartial<ReturnType<ChatInputPart['currentModeObs']['get']>>({ id: 'agent' })),
			inputEditor: upcastPartial<CodeEditorWidget>({ updateOptions: (options: { placeholder?: string }) => { editorPlaceholders.push(options.placeholder); } }),
			setModelSessionTypeOverride: (override: { readonly sessionType: string | undefined } | undefined, target?: URI, options?: { readonly revalidate?: boolean }) => {
				modelPools.push(override ? { pool: override.sessionType, resource: target?.fragment, ...(options?.revalidate === false ? { revalidate: false } : {}) } : (options?.revalidate === false ? { cleared: true, revalidate: false } : undefined));
			},
			flushInputStateToModel: () => { },
			refreshToolbars: () => toolbarStates.push({ requestInProgress: !!requestInProgress.get(), hasActiveRequest: !!hasActiveRequest.get() }),
		});
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_viewModel: viewModel,
			...(lockedAgent ? { _lockedAgent: { id: 'agent-host-copilotcli', name: 'copilot', displayName: 'Copilot', prefix: '@copilot ' } } : {}),
			_appliedInputPlaceholder: false,
			_isLoading: observableValue('isLoading', false),
			optimisticInputProgress: constObservable(undefined),
			inputPartDisposable: { value: inputPart },
			configurationService: new TestConfigurationService(),
			chatSessionsService: upcastPartial<IChatSessionsService>({ getChatSessionContribution: () => undefined }),
			listWidget: {
				updateRendererOptions: (options: IChatListItemRendererOptions) => { rendererOptions.push(options.responseIdentity); },
				setViewModel: (value: ChatViewModel | undefined) => { listViewModel = value; },
			},
			rerenderListIfConnected: () => { },
			container: dom.$('div'),
			viewModelDisposables: store.add(new DisposableStore()),
			logService: new NullLogService(),
			_onDidChangeViewModel: store.add(new Emitter<IChatWidgetViewModelChangeEvent>()),
			_gettingStartedTip: { value: undefined },
			updateSessionStateIndicator: () => { },
			clearGettingStartedTip: () => { },
			updateWorkingProgressBorder: () => { },
			onDidChangeItems: () => { listViewModelsOnRefresh.push(listViewModel?.sessionResource.toString()); },
			_hasPendingRequestsContextKey: { set: () => { } },
			requestInProgress,
			hasActiveRequest,
			_chatSessionSupportsRenameContextKey: { set: () => { } },
			viewOptions: { isSessionsWindow: true },
		});
		return { widget, resource, get placeholder() { return placeholder; }, editorPlaceholders, rendererOptions, modelPools, toolbarStates, listViewModelsOnRefresh };
	}

	test('restores the sandbox label when switching between chats with the same placeholder', () => {
		const plain = URI.parse('agent-host-copilotcli:/plain');
		const sandboxed = URI.parse('agent-host-copilotcli:/sandboxed');
		const selected = observableValue('selectedChat', plain);
		const { widget, editorPlaceholders } = createRespondentWidget(true, selected, sandboxed);
		for (const resource of [plain, sandboxed, plain, sandboxed]) {
			selected.set(resource, undefined);
			widget.setRespondent({ label: 'Copilot', icon: Codicon.copilot, modelSessionType: undefined });
		}
		assert.deepStrictEqual(editorPlaceholders, ['Chat with Copilot', 'Chat with Copilot (sandbox enabled)', 'Chat with Copilot', 'Chat with Copilot (sandbox enabled)']);
	});

	test('in a Copilot chat with a session and Next Action Prediction on, the empty input names the key that asks for a suggestion, as it is bound now', () => {
		const { widget, editorPlaceholders } = createRespondentWidget(true);
		let key = 'Ctrl+\'';
		let empty = true;
		const configurationService = new TestConfigurationService({ [NextActionPredictionEnabledSettingId]: true });
		Object.assign(widget, {
			_lockedAgent: { id: 'agent-host-copilotcli', name: 'copilot', displayName: 'Copilot', prefix: '@copilot ', agentHostProviderId: 'copilotcli' },
			configurationService,
			keybindingService: upcastPartial<IKeybindingService>({ lookupKeybinding: () => upcastPartial<ResolvedKeybinding>({ getLabel: () => key }) }),
			_sessionIsEmptyContextKey: { get: () => empty },
		});
		// A new chat has no session to ask until its first send.
		widget.setRespondent({ label: 'Copilot', icon: Codicon.copilot, modelSessionType: undefined });
		// What the first send, a rebinding or a settings change triggers.
		const reapply = () => (widget as unknown as { _applyInputPlaceholder(): void })._applyInputPlaceholder();
		empty = false;
		reapply();
		key = 'Ctrl+Alt+\'';
		reapply();
		configurationService.setUserConfiguration(NextActionPredictionSuggestOnRequestSettingId, false);
		reapply();
		configurationService.setUserConfiguration(NextActionPredictionSuggestOnRequestSettingId, true);
		configurationService.setUserConfiguration(NextActionPredictionEnabledSettingId, false);
		reapply();
		assert.deepStrictEqual(editorPlaceholders, ['Chat with Copilot', 'Chat with Copilot (Ctrl+\' to suggest)', 'Chat with Copilot (Ctrl+Alt+\' to suggest)', 'Chat with Copilot', 'Chat with Copilot']);
	});

	test('unbinding clears running-request controls before refreshing the toolbars', () => {
		const harness = createRespondentWidget(true);
		harness.widget.setModel(undefined);
		assert.deepStrictEqual(harness.toolbarStates, [{ requestInProgress: false, hasActiveRequest: false }]);
	});

	test('unbinding releases the outgoing view model from the transcript list before it refreshes', () => {
		// A disposed view model still lists its chat's pending requests, which would otherwise show while the next chat loads.
		const harness = createRespondentWidget(true);
		harness.widget.setModel(undefined);
		assert.deepStrictEqual(harness.listViewModelsOnRefresh, [undefined]);
	});

	test('shows the incoming agent placeholder while switching chats before the model binds', () => {
		const { widget, editorPlaceholders } = createRespondentWidget(true);
		const copilot = URI.parse('agent-host-copilotcli:/next');
		const cloud = URI.parse('cloud:/other');
		Object.assign(widget, {
			chatSessionsService: upcastPartial<IChatSessionsService>({
				getChatSessionContribution: type => type === copilot.scheme
					? upcastPartial<ResolvedChatSessionsExtensionPoint>({ name: 'copilot', displayName: 'Copilot' })
					: upcastPartial<ResolvedChatSessionsExtensionPoint>({ inputPlaceholder: 'Chat with Copilot Cloud' }),
			}),
		});
		widget.setRespondent({ label: 'Copilot', icon: Codicon.copilot, modelSessionType: undefined });
		const before = editorPlaceholders.at(-1);
		widget.setModel(undefined);
		widget.setLoading(true, copilot);
		const during = editorPlaceholders.at(-1);
		widget.setLoading(true, copilot, { label: 'Claude', icon: Codicon.claude, modelSessionType: undefined });
		const peer = editorPlaceholders.at(-1);
		widget.setLoading(true, cloud);
		const other = editorPlaceholders.at(-1);
		widget.setLoading(false);

		assert.deepStrictEqual({ before, during, peer, other, failed: editorPlaceholders.at(-1) }, {
			before: 'Chat with Copilot', during: 'Chat with Copilot', peer: 'Chat with Claude', other: 'Chat with Copilot Cloud', failed: undefined,
		});
	});

	test('presents a chat answered by another agent with that agent, and restores its session type\'s presentation', () => {
		const harness = createRespondentWidget(true);
		harness.widget.setRespondent({ label: 'Claude', icon: Codicon.claude, modelSessionType: 'agent-host-claude' });
		const answeredByClaude = harness.placeholder;
		harness.widget.setRespondent({ label: 'Claude', icon: Codicon.claude, modelSessionType: 'agent-host-claude' });
		harness.widget.setRespondent(undefined);

		assert.deepStrictEqual({ answeredByClaude, restored: harness.placeholder, editorPlaceholders: harness.editorPlaceholders, rendererOptions: harness.rendererOptions, modelPools: harness.modelPools }, {
			answeredByClaude: 'Chat with Claude',
			restored: 'Chat with Copilot',
			editorPlaceholders: ['Chat with Claude', 'Chat with Copilot'],
			rendererOptions: [{ label: 'Claude', icon: Codicon.claude }, undefined],
			modelPools: [{ pool: 'agent-host-claude', resource: 'peer' }, undefined],
		});
	});

	test('clears its own placeholder when a respondent chat gives way to a plain chat, and never touches one it did not set', () => {
		const untouched = createRespondentWidget(false);
		untouched.widget.setRespondent(undefined);
		const harness = createRespondentWidget(false);
		harness.widget.setRespondent({ label: 'Claude', icon: Codicon.claude, modelSessionType: undefined });
		harness.widget.setRespondent(undefined);

		assert.deepStrictEqual({ untouched: untouched.editorPlaceholders, editorPlaceholders: harness.editorPlaceholders, placeholder: harness.placeholder, modelPools: harness.modelPools }, {
			untouched: [],
			editorPlaceholders: ['Chat with Claude', undefined],
			placeholder: undefined,
			modelPools: [{ pool: undefined, resource: 'peer' }, undefined],
		});
	});

	test('switching from a respondent chat never revalidates its model against another pool, and unbinding drops the respondent', () => {
		const harness = createRespondentWidget(true);
		harness.widget.setRespondent({ label: 'Claude', icon: Codicon.claude, modelSessionType: 'agent-host-claude' });
		const incoming = harness.resource.with({ fragment: 'incoming' });
		// The incoming chat has none: the bound chat's pool stays until the incoming chat binds.
		harness.widget.setRespondent(undefined, incoming);
		const afterNoneAhead = [...harness.modelPools];
		// The incoming chat has its own: it replaces the bound chat's pool without revalidating it.
		harness.widget.setRespondent({ label: 'Codex', icon: Codicon.openai, modelSessionType: 'agent-host-codex' }, incoming);
		harness.widget.setModel(undefined);
		// A stale respondent never survives an unbind, e.g. when the incoming chat then fails to load.
		harness.widget.setRespondent(undefined, incoming);

		assert.deepStrictEqual({ afterNoneAhead, modelPools: harness.modelPools, rendererOptions: harness.rendererOptions }, {
			afterNoneAhead: [{ pool: 'agent-host-claude', resource: 'peer' }],
			modelPools: [
				{ pool: 'agent-host-claude', resource: 'peer' },
				{ pool: 'agent-host-codex', resource: 'incoming', revalidate: false },
				{ cleared: true, revalidate: false },
			],
			rendererOptions: [{ label: 'Claude', icon: Codicon.claude }, undefined],
		});
	});

	test('a respondent set ahead for an incoming chat leaves the bound chat\'s presentation alone', () => {
		const harness = createRespondentWidget(true);
		harness.widget.setRespondent({ label: 'Claude', icon: Codicon.claude, modelSessionType: 'agent-host-claude' }, harness.resource.with({ fragment: 'incoming' }));

		assert.deepStrictEqual({ editorPlaceholders: harness.editorPlaceholders, rendererOptions: harness.rendererOptions, modelPools: harness.modelPools }, {
			editorPlaceholders: [],
			rendererOptions: [],
			modelPools: [{ pool: 'agent-host-claude', resource: 'incoming', revalidate: false }],
		});
	});

	function createRequestToolsWidget() {
		const sessionA = upcastPartial<ChatViewModel>({ sessionResource: URI.parse('test:/a') });
		const sessionB = upcastPartial<ChatViewModel>({ sessionResource: URI.parse('test:/b') });
		const viewModel = observableValue('viewModel', sessionA);
		const mode = observableValue('mode', upcastPartial<IChatMode>({ id: 'agent' }));
		const toolsOwner: { widget: ChatWidget | undefined } = { widget: undefined };
		const tools = observableValue(toolsOwner, { toolA: true });
		const widgetReference = observableValue<ChatWidget | undefined>('requestToolsWidget', undefined);
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			_store: store.add(new DisposableStore()),
			_requestToolsWidget: widgetReference,
			_requestToolsSources: new WeakMap<object, typeof tools>(),
			_viewModel: sessionA,
			_viewModelObs: viewModel,
			inputPartDisposable: { value: {} },
		}) as ChatWidget;
		const input = {
			currentModeObs: mode,
			currentModeInfo: { kind: ChatModeKind.Agent },
			selectedToolsModel: { userSelectedTools: tools },
		};
		Object.defineProperty(widget, 'input', { value: input, configurable: true });
		toolsOwner.widget = widget;
		widgetReference.set(widget, undefined);
		return { widget, widgetReference, sessionA, sessionB, viewModel, mode, tools, input };
	}

	function captureReplacedRequestTools(retainRequest: boolean) {
		const { widget, tools, input } = createRequestToolsWidget();
		store.add(toDisposable(() => widget.dispose()));
		const scopedTools = widget.getModeRequestOptions().userSelectedTools!;
		tools.set({ toolA: false }, undefined);
		Object.defineProperty(widget, 'input', {
			value: { ...input, selectedToolsModel: { userSelectedTools: observableValue('replacementTools', { toolA: true }) } },
		});
		return {
			widget,
			source: new WeakRef(tools),
			request: new WeakRef(scopedTools),
			scopedTools: retainRequest ? scopedTools : undefined,
		};
	}

	test('request tools preserve their original input source across GC and release it on widget disposal', async function () {
		if (typeof globalThis.gc !== 'function') {
			this.skip();
		}
		const captured = captureReplacedRequestTools(true);
		await timeout(0);
		await globalThis.gc!({ type: 'major', execution: 'async' });
		const beforeDisposal = {
			sourceAlive: captured.source.deref() !== undefined,
			tools: captured.scopedTools!.get(),
		};
		captured.widget.dispose();
		await timeout(0);
		await globalThis.gc!({ type: 'major', execution: 'async' });

		assert.deepStrictEqual({
			beforeDisposal,
			afterDisposal: {
				source: captured.source.deref(),
				tools: captured.scopedTools!.get(),
			},
		}, {
			beforeDisposal: { sourceAlive: true, tools: { toolA: false } },
			afterDisposal: { source: undefined, tools: { toolA: false } },
		});
	});

	test('a live widget does not retain the tools source of a collected request', async function () {
		if (typeof globalThis.gc !== 'function') {
			this.skip();
		}
		const captured = captureReplacedRequestTools(false);
		await timeout(0);
		await globalThis.gc!({ type: 'major', execution: 'async' });

		assert.deepStrictEqual({
			request: captured.request.deref(),
			source: captured.source.deref(),
		}, {
			request: undefined,
			source: undefined,
		});
	});

	for (const observed of [false, true]) {
		test(`disposal freezes the last tools snapshot (${observed ? 'observed' : 'unobserved'})`, () => {
			const { widget, tools } = createRequestToolsWidget();
			const scopedTools = widget.getModeRequestOptions().userSelectedTools!;
			if (observed) {
				scopedTools.recomputeInitiallyAndOnChange(store.add(new DisposableStore()));
			}
			scopedTools.get();
			tools.set({ toolA: false }, undefined);
			widget.dispose();
			widget.dispose();
			tools.set({ toolA: true }, undefined);

			assert.deepStrictEqual(scopedTools.get(), { toolA: !observed });
		});

		test(`request tools release their widget on disposal (${observed ? 'observed' : 'unobserved'})`, () => {
			const { widget, widgetReference, sessionA, sessionB, viewModel, mode, tools, input } = createRequestToolsWidget();
			const scopedTools = widget.getModeRequestOptions().userSelectedTools!;
			if (observed) {
				scopedTools.recomputeInitiallyAndOnChange(store.add(new DisposableStore()));
			}
			const snapshots = [scopedTools.get()];
			tools.set({ toolA: false }, undefined);
			snapshots.push(scopedTools.get());
			viewModel.set(sessionB, undefined);
			tools.set({ toolA: true }, undefined);
			snapshots.push(scopedTools.get());
			mode.set(upcastPartial<IChatMode>({ id: 'ask' }), undefined);
			viewModel.set(sessionA, undefined);
			snapshots.push(scopedTools.get());
			mode.set(upcastPartial<IChatMode>({ id: 'agent' }), undefined);
			snapshots.push(scopedTools.get());
			Object.defineProperty(widget, 'input', {
				value: { ...input, selectedToolsModel: { userSelectedTools: observableValue('otherTools', { toolA: true }) } },
			});
			tools.set({ toolA: false }, undefined);
			snapshots.push(scopedTools.get());
			widget.dispose();
			tools.set({ toolA: true }, undefined);
			snapshots.push(scopedTools.get());

			assert.deepStrictEqual({
				widgetReleased: widgetReference.get() === undefined,
				snapshots,
			}, {
				widgetReleased: true,
				snapshots: [
					{ toolA: true }, { toolA: false }, { toolA: false },
					{ toolA: false }, { toolA: true }, { toolA: false }, { toolA: false },
				],
			});
		});

		function captureDisposedWidget() {
			const { widget } = createRequestToolsWidget();
			const scopedTools = widget.getModeRequestOptions().userSelectedTools!;
			if (observed) {
				scopedTools.recomputeInitiallyAndOnChange(store.add(new DisposableStore()));
			}
			widget.dispose();
			return { widget: new WeakRef(widget), scopedTools };
		}

		test(`request tools allow a disposed widget to be collected (${observed ? 'observed' : 'unobserved'})`, async function () {
			if (typeof globalThis.gc !== 'function') {
				this.skip();
			}
			const captured = captureDisposedWidget();
			await timeout(0);
			await globalThis.gc!({ type: 'major', execution: 'async' });

			assert.deepStrictEqual({
				widget: captured.widget.deref(),
				tools: captured.scopedTools.get(),
			}, {
				widget: undefined,
				tools: { toolA: true },
			});
		});
	}

	function createTranscriptProgressWidget() {
		const container = dom.append(mainWindow.document.body, dom.$('.interactive-session'));
		store.add(toDisposable(() => container.remove()));
		const instantiationService = mockObject<IInstantiationService>()();
		instantiationService.createInstance.callsFake((ctor: typeof ChatContentMarkdownRenderer | typeof Link, element?: HTMLElement, link?: ILinkDescriptor, options?: ILinkOptions) => {
			if (ctor === ChatContentMarkdownRenderer) {
				return { render: () => ({ element: dom.$('span'), dispose: () => { } }) };
			}
			if (ctor === Link) {
				return new Link(element!, link!, options, upcastPartial<IHoverService>({}), upcastPartial<IOpenerService>({}));
			}
			return { domNode: dom.$('.progress-container', undefined, element!), iconElement: dom.$('div'), dispose: () => { } };
		});
		const widgetStore = store.add(new DisposableStore());
		const contextKeyService = store.add(new MockContextKeyService());
		const inputEnablement: boolean[] = [];
		const transcriptProgressAction = observableValue<{ readonly label: string; readonly run: () => void } | undefined>('progressAction', undefined);
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			_store: widgetStore,
			container,
			listContainer: dom.append(container, dom.$('.interactive-list')),
			transcriptProgressPart: store.add(new MutableDisposable<DisposableStore>()),
			transcriptProgressAction,
			instantiationService,
			contextKeyService,
			transcriptProgressActiveContext: ChatContextKeys.transcriptProgressActive.bindTo(contextKeyService),
			_readOnly: false,
			_readOnlyContextKey: ChatContextKeys.readOnly.bindTo(contextKeyService),
			inputPartDisposable: { value: { setInputEnabled: (enabled: boolean) => inputEnablement.push(enabled) } },
			updateChatViewVisibility: () => { },
		}) as ChatWidget;
		return { widget, container, contextKeyService, inputEnablement, transcriptProgressAction };
	}

	test('only preparation disables input and completion or cancellation re-enables it', () => {
		const { widget, inputEnablement } = createTranscriptProgressWidget();
		widget.setTranscriptProgress('Connecting');
		widget.setTranscriptProgress('Preparing', undefined, { onCancel: () => { } });
		widget.setTranscriptProgress('Starting', undefined, { onCancel: () => { } });
		widget.setTranscriptProgress('Ready', undefined, { complete: true });
		widget.setTranscriptProgress('Preparing again', undefined, { onCancel: () => widget.setTranscriptProgress(undefined) });
		widget.cancelTranscriptProgress();
		assert.deepStrictEqual(inputEnablement, [false, true, false, true]);
	});

	test('disabled input blocks editing and attachment controls but leaves Stop focusable', () => {
		const container = dom.append(mainWindow.document.body, dom.$('div'));
		store.add(toDisposable(() => container.remove()));
		const editorContainer = dom.append(container, dom.$('div'));
		const editor = dom.append(editorContainer, mainWindow.document.createElement('textarea'));
		editor.value = 'Existing draft';
		const attachmentsContainer = dom.append(container, dom.$('div'));
		const toolbar = dom.append(container, dom.$('div'));
		const secondaryToolbarContainer = dom.append(container, dom.$('div'));
		const stop = dom.append(container, dom.$('button'));
		let dropDisabled = false;
		const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			inputEnabled: true,
			_inputEditorElement: editorContainer,
			_inputEditor: {
				updateOptions: (options: { readOnly: boolean }) => { editor.readOnly = options.readOnly; },
				hasWidgetFocus: () => mainWindow.document.activeElement === editor,
				focus: () => editor.focus(),
			},
			attachmentsContainer,
			inputActionsToolbar: { getElement: () => toolbar },
			secondaryToolbarContainer,
			executeToolbar: { focus: () => stop.focus() },
			dnd: { setDisabledOverlay: (disabled: boolean) => { dropDisabled = disabled; } },
		});
		const state = () => ({
			readOnly: editor.readOnly,
			inert: [editorContainer, attachmentsContainer, toolbar, secondaryToolbarContainer].map(element => element.inert),
			dropDisabled,
			focused: mainWindow.document.activeElement === stop ? 'stop' : mainWindow.document.activeElement === editor ? 'editor' : 'none',
			value: editor.value,
		});
		input.focus();
		input.setInputEnabled(false);
		const disabled = state();
		editor.focus();
		const cannotFocusEditor = mainWindow.document.activeElement === stop;
		input.setInputEnabled(true);
		input.focus();
		assert.deepStrictEqual({ disabled, cannotFocusEditor, enabled: state() }, {
			disabled: { readOnly: true, inert: [true, true, true, true], dropDisabled: true, focused: 'stop', value: 'Existing draft' },
			cannotFocusEditor: true,
			enabled: { readOnly: false, inert: [false, false, false, false], dropDisabled: false, focused: 'editor', value: 'Existing draft' },
		});
	});

	test('transcript progress shows a keyboard-accessible detail action outside the live region', () => {
		const { widget, container } = createTranscriptProgressWidget();
		let opened = 0;
		widget.setTranscriptProgress('Building', 'Building container', { detail: { label: 'Show Log', run: () => opened++ } });
		const link = container.querySelector<HTMLAnchorElement>('a')!;
		const status = container.querySelector('[role=status]')!;
		link.focus();
		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		link.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true }));
		link.click();

		assert.deepStrictEqual({
			label: link.textContent,
			tabIndex: link.tabIndex,
			focused: mainWindow.document.activeElement === link,
			opened,
			linkInLiveRegion: status.contains(link),
			linkHidden: !!link.closest('[aria-hidden=true]'),
			statusLabel: status.getAttribute('aria-label'),
			shimmer: !!container.querySelector('.shimmer-progress'),
		}, {
			label: 'Show Log',
			tabIndex: 0,
			focused: true,
			opened: 3,
			linkInLiveRegion: false,
			linkHidden: false,
			statusLabel: 'Building container',
			shimmer: true,
		});
	});

	test('transcript progress cancellation uses the latest callback without a separate button', () => {
		const { widget, container, contextKeyService } = createTranscriptProgressWidget();
		const calls: string[] = [];
		widget.setTranscriptProgress('Building', undefined, { onCancel: () => calls.push('old') });
		const status = container.querySelector('[role=status]');
		widget.setTranscriptProgress('Starting', undefined, { onCancel: () => calls.push('new') });
		const active = contextKeyService.getContextKeyValue(ChatContextKeys.transcriptProgressActive.key);
		const cancelled = widget.cancelTranscriptProgress();
		widget.setTranscriptProgress('Started', undefined, { complete: true, onCancel: () => calls.push('completed') });

		assert.deepStrictEqual({
			calls,
			sameStatus: container.querySelector('[role=status]') === status,
			active,
			cancelled,
			completedActive: widget.isTranscriptProgressActive,
			completedContext: contextKeyService.getContextKeyValue(ChatContextKeys.transcriptProgressActive.key),
			cancelCompleted: widget.cancelTranscriptProgress(),
			customButton: !!container.querySelector('.monaco-button'),
			complete: !!container.querySelector('.show-checkmarks'),
		}, { calls: ['new'], sameStatus: true, active: true, cancelled: true, completedActive: false, completedContext: false, cancelCompleted: false, customButton: false, complete: true });
	});

	test('transcript progress updates preserve detail focus and use the latest action', () => {
		const { widget, container } = createTranscriptProgressWidget();
		const calls: string[] = [];
		widget.setTranscriptProgress('Building', undefined, { detail: { label: 'Show Log', run: () => calls.push('old') } });
		const link = container.querySelector<HTMLAnchorElement>('a')!;
		link.focus();
		widget.setTranscriptProgress('Starting', undefined, { detail: { label: 'Show Log', run: () => calls.push('new') } });
		const focusedAfterUpdate = mainWindow.document.activeElement === link;
		link.click();
		widget.setTranscriptProgress(undefined);
		const hiddenAfterClearing = !!link.closest('[hidden]');
		link.click();
		widget.setTranscriptProgress('Ready', undefined, { complete: true });
		assert.deepStrictEqual({
			sameLink: container.querySelector('a') === link,
			focusedAfterUpdate,
			hiddenAfterClearing,
			hiddenWithoutAction: !!link.closest('[hidden]'),
			calls,
		}, {
			sameLink: true,
			focusedAfterUpdate: true,
			hiddenAfterClearing: true,
			hiddenWithoutAction: true,
			calls: ['new'],
		});
	});

	test('progress rendered by the transcript supplies an inline action without a duplicate overlay', () => {
		const { widget, container, contextKeyService, transcriptProgressAction } = createTranscriptProgressWidget();
		const calls: string[] = [];
		widget.setTranscriptProgress('Preparing', undefined, { inTranscript: true, onCancel: () => { } });
		const progress = container.querySelector<HTMLElement>('.chat-transcript-progress')!;
		const hiddenWithoutLog = progress.hidden;
		widget.setTranscriptProgress('Starting', undefined, { inTranscript: true, detail: { label: 'Show Log', run: () => calls.push('old') }, onCancel: () => { } });
		widget.setTranscriptProgress('Initializing', undefined, { inTranscript: true, detail: { label: 'Show Log', run: () => calls.push('new') }, onCancel: () => calls.push('cancel') });
		transcriptProgressAction.get()?.run();
		widget.cancelTranscriptProgress();
		assert.deepStrictEqual({
			hiddenWithoutLog,
			hiddenWithLog: progress.hidden,
			actionLabel: transcriptProgressAction.get()?.label,
			readOnly: contextKeyService.getContextKeyValue(ChatContextKeys.readOnly.key),
			calls,
		}, {
			hiddenWithoutLog: true,
			hiddenWithLog: true,
			actionLabel: 'Show Log',
			readOnly: true,
			calls: ['new', 'cancel'],
		});
		widget.setTranscriptProgress(undefined);
		assert.deepStrictEqual({ hidden: progress.hidden, action: transcriptProgressAction.get() }, { hidden: true, action: undefined });
	});

	test('transcript preparation blocks submissions without a model or touching the draft', async () => {
		const { widget } = createTranscriptProgressWidget();
		widget.setTranscriptProgress('Preparing', undefined, { onCancel: () => { } });
		assert.deepStrictEqual(await Promise.all([
			widget.acceptInput('follow up'),
			widget.acceptInput(undefined, { queue: ChatRequestQueueKind.Queued }),
			widget.acceptInput(undefined, { queue: ChatRequestQueueKind.Steering }),
			widget.acceptInput(undefined, { cancelCurrentRequest: true }),
		]), [undefined, undefined, undefined, undefined]);
	});

	test('a host that sends through its submit handler decides whether input is blocked, not the bound chat model', async () => {
		const reached: string[] = [];
		const submit = async (hostSubmit: boolean) => {
			const widget = Object.create(ChatWidget.prototype) as ChatWidget;
			Object.defineProperties(widget, {
				_store: { value: store.add(new DisposableStore()) },
				viewOptions: { value: hostSubmit ? { hostSubmit: { canSubmit: constObservable(true) } } : {} },
				// A placeholder local chat, as blocked by a policy that requires the agent host.
				viewModel: { value: { model: { isInputBlocked: constObservable(true) }, sessionResource: LocalChatSessionUri.forSession('placeholder') } },
				input: { value: { inputEditor: { getContribution: () => null }, hasPendingProgrammaticModelSelection: false, isManagedSettingsRefreshBlocked: false } },
				// The first step past the input checks.
				getParticipantForLocalChat: { value: () => { reached.push(hostSubmit ? 'hostSubmit' : 'widget'); return undefined; } },
				instantiationService: { value: { createInstance: () => { throw new Error('stop after the input checks'); } } },
			});
			await widget.acceptInput('Build it').catch(() => undefined);
		};

		await submit(false);
		await submit(true);

		assert.deepStrictEqual(reached, ['hostSubmit']);
	});

	test('transcript progress context is independent of request context and clears with its callback', () => {
		const { widget, contextKeyService } = createTranscriptProgressWidget();
		const requestInProgress = ChatContextKeys.requestInProgress.bindTo(contextKeyService);
		const hasActiveRequest = ChatContextKeys.hasActiveRequest.bindTo(contextKeyService);
		const states: boolean[] = [];
		const record = () => states.push(widget.isTranscriptProgressActive && !!contextKeyService.getContextKeyValue(ChatContextKeys.transcriptProgressActive.key));
		widget.setTranscriptProgress('Preparing', undefined, { onCancel: () => { } });
		record();
		requestInProgress.set(true);
		hasActiveRequest.set(true);
		record();
		requestInProgress.set(false);
		hasActiveRequest.set(false);
		record();
		widget.setTranscriptProgress('Starting');
		record();
		widget.setTranscriptProgress('Preparing', undefined, { onCancel: () => { } });
		widget.setTranscriptProgress(undefined);
		record();
		assert.deepStrictEqual(states, [true, true, true, false, false]);
	});

	test('transcript progress clearing hides the detail action and preserves the message-only API', () => {
		const { widget, container } = createTranscriptProgressWidget();
		let opened = false;
		widget.setTranscriptProgress('Building', undefined, { detail: { label: 'Show Log', run: () => opened = true }, onCancel: () => { } });
		const link = container.querySelector<HTMLAnchorElement>('a')!;
		widget.setTranscriptProgress(undefined);
		link.click();
		const cleared = {
			hidden: container.querySelector<HTMLElement>('.chat-transcript-progress')!.hidden,
			linkHidden: !!link.closest('[hidden]'),
			active: widget.isTranscriptProgressActive,
			opened,
		};
		widget.setTranscriptProgress('Connecting');

		assert.deepStrictEqual({
			cleared,
			hidden: container.querySelector<HTMLElement>('.chat-transcript-progress')!.hidden,
			linkHidden: !!link.closest('[hidden]'),
			statusLabel: container.querySelector('[role=status]')!.getAttribute('aria-label'),
			shimmer: !!container.querySelector('.shimmer-progress'),
		}, {
			cleared: { hidden: true, linkHidden: true, active: false, opened: false },
			hidden: false,
			linkHidden: true,
			statusLabel: 'Connecting',
			shimmer: true,
		});
	});

	class RecordingEditorService extends TestEditorService {
		readonly saveAllCalls: (ISaveAllEditorsOptions | undefined)[] = [];

		override async saveAll(options?: ISaveAllEditorsOptions): Promise<ISaveEditorsResult> {
			this.saveAllCalls.push(options);
			return { success: true, editors: [] };
		}
	}

	function createRequestEditWidget(currentInput: string, currentAttachmentIds: readonly string[], confirmResult = false) {
		const editing = {};
		let confirmationCount = 0;
		let finishedCount = 0;
		let focusCount = 0;
		const widget = Object.create(ChatWidget.prototype) as ChatWidget;
		Object.defineProperties(widget, {
			viewModel: { value: { editing } },
			input: {
				value: {
					inputEditor: { getValue: () => currentInput },
					getPromptText: () => currentInput,
					attachmentModel: { getAttachmentIDs: () => new Set(currentAttachmentIds) },
					focus: () => focusCount++,
				}
			},
			_requestEditSnapshot: {
				value: {
					input: 'original request',
					attachmentIds: new Set(['original-attachment']),
				},
				writable: true,
			},
			_requestEditCancellationPending: { value: false, writable: true },
			dialogService: {
				value: {
					confirm: async () => {
						confirmationCount++;
						return { confirmed: confirmResult };
					}
				}
			},
			finishedEditing: { value: () => finishedCount++ },
		});

		return {
			widget,
			result: () => ({ confirmationCount, finishedCount, focusCount }),
		};
	}

	test('shows a request once the chat has it and a page of older history that was read for it has loaded, and holds auto-scroll until then', async () => {
		const log: string[] = [];
		const items = [upcastPartial<IChatRequestViewModel>({ id: 'turn-3', message: undefined })];
		const cursor = observableValue<string | undefined>('cursor', 'page-2');
		let listed = new Set<object>(items);
		let holds = 0;
		const viewModel = upcastPartial<ChatViewModel>({
			getItems: () => items,
			model: upcastPartial<IChatModel>({
				olderHistoryCursor: cursor,
				loadOlderHistory: async () => {
					const page = cursor.get();
					log.push(`load ${page}, holds ${holds}`);
					items.unshift(upcastPartial<IChatRequestViewModel>({ id: page === 'page-2' ? 'turn-2' : 'turn-1', message: undefined }));
					// A page arrives in steps, and the transcript refreshes after each.
					batchHandler.revealPendingRequest();
					cursor.set(page === 'page-2' ? 'page-1' : undefined, undefined);
					log.push(`loaded ${page}`);
				},
			}),
		});
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_viewModel: viewModel,
			_visible: observableValue('visible', true),
			_requestReveal: store.add(new MutableDisposable()),
			_revealedRequestAutoScrollHold: store.add(new MutableDisposable()),
			logService: new NullLogService(),
			listWidget: {
				hasElement: (item: object) => listed.has(item),
				refresh: () => { listed = new Set(items); log.push('refresh'); },
				reveal: (item: IChatRequestViewModel, relativeTop: number) => log.push(`reveal ${item.id} at ${relativeTop}, holds ${holds}`),
				acquireAutoScrollHold: () => { holds++; return toDisposable(() => holds--); },
			},
		});
		const batchHandler = widget as unknown as { revealPendingRequest(): void };

		widget.revealRequest('turn-1');
		await timeout(0);
		await timeout(0);

		assert.deepStrictEqual({ log, holds }, {
			log: ['load page-2, holds 1', 'loaded page-2', 'load page-1, holds 1', 'loaded page-1', 'refresh', 'reveal turn-1 at 0, holds 0'],
			holds: 0,
		});
	});

	test('forwards sticky scroll DOM state from the list widget', () => {
		const stickyScrollDomNode = mainWindow.document.createElement('div');
		const onDidChangeStickyScrollDomNode = store.add(new Emitter<HTMLElement | undefined>()).event;
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			listWidget: { stickyScrollDomNode, onDidChangeStickyScrollDomNode },
		}) as ChatWidget;

		assert.deepStrictEqual({
			domNode: widget.stickyScrollDomNode,
			event: widget.onDidChangeStickyScrollDomNode,
		}, {
			domNode: stickyScrollDomNode,
			event: onDidChangeStickyScrollDomNode,
		});
	});

	test('does not send a picker fallback over an existing agent host conversation model', () => {
		const savedModelId = 'agent-host-codex:@provider=openai:future-model';
		const fallbackModelId = 'agent-host-codex:@provider=vscode-proxy:default-model';
		const routerModelId = 'agent-host-copilotcli:model-router:daily';
		const configuration = { thinkingLevel: 'medium' };
		const scenarios = [
			{ provider: 'codex', hasRequests: true, intendedModelId: savedModelId },
			{ provider: 'codex', hasRequests: true, intendedModelId: fallbackModelId },
			{ provider: 'codex', hasRequests: false, intendedModelId: savedModelId },
			{ provider: undefined, hasRequests: true, intendedModelId: savedModelId },
			{ provider: 'codex', hasRequests: true, intendedModelId: undefined },
			// A model router is picked for each turn, so the turn names it rather than keeping the session's model.
			{ provider: 'copilotcli', hasRequests: true, intendedModelId: routerModelId, intendedModelMetadata: { modelRouterRoutes: [] } },
			{ provider: 'copilotcli', hasRequests: true, intendedModelId: routerModelId, intendedModelMetadata: {} },
		];
		const selections = scenarios.map(scenario => {
			const widget = Object.create(ChatWidget.prototype) as ChatWidget;
			Object.defineProperties(widget, {
				_lockedAgent: { value: { agentHostProviderId: scenario.provider } },
				viewModel: {
					value: {
						model: {
							inputModel: {
								intendedModel: scenario.intendedModelId ? {
									modelId: scenario.intendedModelId,
									...(scenario.intendedModelMetadata ? { model: { identifier: scenario.intendedModelId, metadata: scenario.intendedModelMetadata } } : {}),
								} : undefined,
							},
							getRequests: () => scenario.hasRequests ? [{}] : [],
						},
					},
				},
				input: {
					value: {
						currentLanguageModel: fallbackModelId,
						getModelConfiguration: () => configuration,
					},
				},
			});
			return widget.getSelectedModelRequestOptions();
		});

		const selectedFallback = { userSelectedModelId: fallbackModelId, userSelectedModelConfiguration: configuration };
		assert.deepStrictEqual(selections, [
			{ userSelectedModelId: undefined, userSelectedModelConfiguration: undefined },
			selectedFallback,
			selectedFallback,
			selectedFallback,
			selectedFallback,
			{ userSelectedModelId: routerModelId, userSelectedModelConfiguration: configuration },
			{ userSelectedModelId: undefined, userSelectedModelConfiguration: undefined },
		]);
	});

	test('saves non-untitled editors before sending by default', async () => {
		const configurationService = new TestConfigurationService();
		const editorService = store.add(new RecordingEditorService());

		await saveAllBeforeChatSend(configurationService, editorService);
		await configurationService.setUserConfiguration(ChatConfiguration.SaveBeforeSend, false);
		await saveAllBeforeChatSend(configurationService, editorService);

		assert.deepStrictEqual(editorService.saveAllCalls, [{
			includeUntitled: false,
			reason: SaveReason.EXPLICIT,
		}]);
	});

	function createStartEditingWidget(input: object, request: IChatRequestViewModel, configurationService: TestConfigurationService, dynamicVariableModel?: ChatDynamicVariableModel) {
		let editing: IChatRequestViewModel | undefined;
		const widget = Object.create(ChatWidget.prototype) as ChatWidget;
		Object.defineProperties(widget, {
			_store: { value: store },
			_editingAutoScrollHold: { value: store.add(new MutableDisposable()) },
			_editingDisposables: { value: store.add(new MutableDisposable()) },
			configurationService: { value: configurationService },
			telemetryService: { value: NullTelemetryService },
			viewModel: {
				value: {
					model: { getRequests: () => [], setCheckpoint: () => { } },
					sessionResource: URI.parse('agent-host-copilot:/session'),
					get editing() { return editing; },
					setEditing: (request: IChatRequestViewModel | undefined) => { editing = request; },
				},
			},
			input: { value: input },
			inputPart: { value: input },
			contribs: { value: dynamicVariableModel ? [dynamicVariableModel] : [] },
			onDidChangeItems: { value: () => { } },
			listWidget: {
				value: {
					getTemplateDataForRequestId: () => ({ currentElement: request }),
					acquireAutoScrollHold: () => Disposable.None,
				},
			},
		});
		return widget;
	}

	test('scheduled inline input inherits the conversation model, configuration, and model pool', () => {
		const input = mockObject<ChatInputPart>()({});
		input.requestModelByIdentifier.resolves(true);
		const resource = URI.parse('agent-host-copilot:/session');
		const modelConfiguration = { reasoningEffort: 'high' };
		const mainInput = mockObject<ChatInputPart>()({
			currentModeObs: constObservable(upcastPartial<IChatMode>({ id: 'agent' })),
			currentModeInfo: upcastPartial<ChatInputPart['currentModeInfo']>({ permissionLevel: ChatPermissionLevel.Default }),
			currentLanguageModel: 'agent-host-copilot:opus',
		});
		mainInput.getModelConfiguration.returns(modelConfiguration);
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_respondent: { resource, respondent: { modelSessionType: 'agent-host-copilot' } },
			_scheduledRequestEdit: {},
			createInput: () => { },
			_onDidChangeActiveInputEditor: { fire: () => { } },
		});
		Object.defineProperties(widget, { input: { value: input }, inputPart: { value: mainInput } });
		const container = dom.$('div');
		const timestamp = dom.append(container, dom.$('div'));
		const create = Reflect.get(ChatWidget.prototype, 'createInlineInput') as (this: ChatWidget, item: IChatListItemTemplate, store: DisposableStore, type: undefined) => void;
		create.call(widget, upcastPartial<IChatListItemTemplate>({ requestTimestampContainer: timestamp }), store.add(new DisposableStore()), undefined);
		assert.deepStrictEqual({
			pool: input.setModelSessionTypeOverride.args,
			model: input.requestModelByIdentifier.args,
			mode: input.setChatMode.args,
			mainModelChanged: mainInput.requestModelByIdentifier.called,
		}, {
			pool: [[{ sessionType: 'agent-host-copilot' }, resource]],
			model: [['agent-host-copilot:opus', modelConfiguration]],
			mode: [['agent']],
			mainModelChanged: false,
		});
	});

	test('scheduled inline editing captures text deletion and attachment removal', async () => {
		await withAsyncTestCodeEditor('Message', {}, async editor => {
			const attachmentChange = store.add(new Emitter<void>());
			const attachments = [{ id: 'context', kind: 'generic' as const, name: 'Context', value: 'Captured context' }];
			const state: IChatScheduledRequestEditing = {
				text: 'Message', runAt: '2099-01-15T10:00:00Z', description: 'Tomorrow',
				selectTime: toAction({ id: 'time', label: 'Time', run: async () => { } }),
				save: async () => { }, cancel: () => { },
			};
			const input = {
				inputEditor: editor,
				onDidChangeDraft: Event.None,
				attachmentModel: { attachments, onDidChange: attachmentChange.event, addContext: () => { } },
				setValue: (text: string) => editor.setValue(text),
				focus: () => editor.focus(),
			};
			const widget = Object.setPrototypeOf({
				input,
				inputContainer: dom.$('div'),
				viewModel: undefined,
				_editingDisposables: store.add(new MutableDisposable<DisposableStore>()),
				_editingAutoScrollHold: store.add(new MutableDisposable<IDisposable>()),
				createInlineInput: () => { },
				inputPart: {
					toggleChatInputOverlay: () => { },
					dnd: { setDisabledOverlay: () => { } },
					onDidClickOverlay: Event.None,
				},
				listWidget: { acquireAutoScrollHold: () => toDisposable(() => { }) },
			}, ChatWidget.prototype);
			widget.renderScheduledRequestInput({}, { id: 'later', editing: state });
			editor.executeEdits('test', [{ range: new Range(1, 4, 1, 8), text: '' }]);
			const afterDeletion = { text: state.text, attachmentIds: state.input?.attachments.map(attachment => attachment.id) };
			attachments.length = 0;
			attachmentChange.fire();
			assert.deepStrictEqual({ afterDeletion, input: state.input }, {
				afterDeletion: { text: 'Mes', attachmentIds: ['context'] },
				input: { inputText: 'Mes', attachments: [], references: [] },
			});
		});
	});

	test('scheduled inline submission saves instead of sending and retains the editor on failure', async () => {
		const calls: string[] = [];
		const state: IChatScheduledRequestEditing = {
			text: 'Scheduled edit', runAt: '2099-01-15T10:00:00Z', description: 'Tomorrow',
			selectTime: toAction({ id: 'time', label: 'Time', run: async () => { } }),
			save: async () => { calls.push('save'); throw new Error('conflict'); },
			cancel: () => { calls.push('cancel'); },
		};
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_scheduledRequestEdit: { id: 'scheduled:later', state },
			isInputSubmissionBlocked: () => { throw new Error('Must not enter ordinary submission'); },
		});
		Object.defineProperty(widget, 'input', { value: { inputEditor: { getContribution: () => undefined } } });

		await assert.rejects(() => widget.acceptInput(), /conflict/);
		state.save = async () => { calls.push('save'); };
		const response = await widget.acceptInput();
		await widget.cancelEditing();
		assert.deepStrictEqual({ calls, response }, { calls: ['save', 'save', 'cancel'], response: undefined });
	});

	test('editing a steering request passes its model and configuration to the input', async () => {
		const modelId = 'agent-host-copilot:claude-opus-4.8';
		const modelConfiguration = { reasoningEffort: 'xhigh' };
		const configurationService = new TestConfigurationService();
		await configurationService.setUserConfiguration('chat.editRequests', 'input');
		const input = mockObject<ChatInputPart>()({
			element: mainWindow.document.createElement('div'),
			inputEditor: upcastPartial<ChatInputPart['inputEditor']>({
				getValue: () => 'original request', getModel: () => null, focus: () => { },
			}),
			attachmentModel: upcastPartial<ChatInputPart['attachmentModel']>({ getAttachmentIDs: () => new Set() }),
			dnd: upcastPartial<ChatInputPart['dnd']>({ setDisabledOverlay: () => { } }),
			onDidClickOverlay: Event.None,
		});
		input.requestModelByIdentifier.resolves(true);
		const request = upcastPartial<IChatRequestViewModel>({
			id: 'request',
			message: { text: 'original request', parts: [] },
			messageText: 'original request',
			variables: [],
			modelId,
			modelConfiguration,
			pendingKind: ChatRequestQueueKind.Steering,
		});
		const widget = createStartEditingWidget(input, request, configurationService);

		widget.startEditing(request.id);

		assert.deepStrictEqual(input.requestModelByIdentifier.firstCall.args, [modelId, modelConfiguration]);
	});

	test('cannot start editing a steer applied by the assistant', () => {
		const input = mockObject<ChatInputPart>()({});
		const request = upcastPartial<IChatRequestViewModel>({
			id: 'assistant-steer',
			agentHostMetadata: withNextActionPredictionSteer(undefined),
		});
		const widget = createStartEditingWidget(input, request, new TestConfigurationService());

		widget.startEditing(request.id);

		assert.strictEqual(widget.viewModel?.editing, undefined);
		assert.strictEqual(input.requestModelByIdentifier.called, false);
	});

	test('inline session references preserve their kind, title and metadata when edited and resent', async () => {
		const text = 'Compare #session:Target';
		const target = URI.parse('opaque-host-session:/target');
		const references: IDynamicVariable[] = [{
			id: ChatSessionReferenceVariableId, fullName: 'Target', data: target, range: new Range(1, 9, 1, 24), _meta: { source: 'test' },
		}];
		const parser = new ChatRequestParser(
			upcastPartial<IChatAgentService>({}),
			upcastPartial<IChatVariablesService>({ getDynamicVariables: () => references, getSelectedToolAndToolSets: () => ToolAndToolSetEnablementMap.fromEntries([]) }),
			upcastPartial<IChatSlashCommandService>({}),
			upcastPartial<IPromptsService>({}),
		);
		const session = URI.parse('agent-host-copilot:/session');
		const first = parser.parseChatRequest(session, text);
		const variables = first.parts.filter((part): part is ChatRequestDynamicVariablePart => part instanceof ChatRequestDynamicVariablePart).map(part => part.toVariableEntry());
		const model = store.add(createTextModel(text));
		const input = mockObject<ChatInputPart>()({
			element: mainWindow.document.createElement('div'),
			inputEditor: upcastPartial<ChatInputPart['inputEditor']>({ getValue: () => text, getModel: () => model, focus: () => { } }),
			attachmentModel: upcastPartial<ChatInputPart['attachmentModel']>({ getAttachmentIDs: () => new Set(), addContext: () => { } }),
			dnd: upcastPartial<ChatInputPart['dnd']>({ setDisabledOverlay: () => { } }),
			onDidClickOverlay: Event.None,
		});
		const configurationService = new TestConfigurationService();
		await configurationService.setUserConfiguration('chat.editRequests', 'input');
		const request = upcastPartial<IChatRequestViewModel>({ id: 'request', message: first, messageText: text, variables });
		const dynamicVariableModel = upcastPartial<ChatDynamicVariableModel>({
			id: ChatDynamicVariableModel.ID, addReference: reference => { references.push(reference); },
		});
		const widget = createStartEditingWidget(input, request, configurationService, dynamicVariableModel);
		references.length = 0;

		widget.startEditing(request.id);

		const resent = parser.parseChatRequest(session, text).parts
			.filter((part): part is ChatRequestDynamicVariablePart => part instanceof ChatRequestDynamicVariablePart)
			.map(part => part.toVariableEntry());
		assert.deepStrictEqual(resent, variables);
	});

	test('parses its cleared input while its editor group or window closes', () => {
		// Closing a group or window disposes the group's instantiation service, and with it the widget's child service,
		// before the editor panes; the New Session prompt options then clear the generated prompt the input shows.
		const groupInstantiationService = new InstantiationService(undefined, true);
		const instantiationService = groupInstantiationService.createChild(new ServiceCollection());
		groupInstantiationService.dispose();
		const { part } = createFakeInputPart('main', '');
		const widget = Object.create(ChatWidget.prototype) as ChatWidget;
		Object.defineProperties(widget, {
			viewOptions: { value: {} },
			instantiationService: { value: instantiationService },
			requestParser: {
				value: new ChatRequestParser(
					upcastPartial<IChatAgentService>({}),
					upcastPartial<IChatVariablesService>({}),
					upcastPartial<IChatSlashCommandService>({}),
					upcastPartial<IPromptsService>({}),
				),
			},
			_viewModel: { value: { model: { sessionResource: URI.parse('chat-session:/session') } } },
			_location: { value: { location: ChatAgentLocation.Chat } },
			_onDidChangeParsedInput: { value: store.add(new Emitter<void>()) },
			input: { value: part },
			contribs: { value: [] },
		});

		assert.deepStrictEqual(widget.parsedInput, { text: '', parts: [] });
	});

	function createFakeInputPart(name: string, value = 'original request') {
		const onDidFocus = store.add(new Emitter<void>());
		const entriesMap = observableValue(`${name}.entriesMap`, ToolAndToolSetEnablementMap.fromMap(new Map()));
		const counts = { updateContext: 0, dispose: 0 };
		const part = upcastPartial<ChatInputPart>({
			element: mainWindow.document.createElement('div'),
			inputUri: URI.parse(`chat-input:/${name}`),
			inputEditor: upcastPartial<ChatInputPart['inputEditor']>({
				getValue: () => value, getModel: () => null, focus: () => { },
				onDidChangeModelContent: Event.None, onDidChangeCursorSelection: Event.None,
			}),
			getPromptText: () => value,
			inlineAttachments: undefined,
			attachmentModel: upcastPartial<ChatInputPart['attachmentModel']>({
				attachments: [], getAttachmentIDs: () => new Set(), addContext: () => { },
				updateContext: () => { counts.updateContext++; },
			}),
			selectedToolsModel: upcastPartial<ChatInputPart['selectedToolsModel']>({ entriesMap }),
			selectedLanguageModel: observableValue(`${name}.model`, undefined),
			height: observableValue(`${name}.height`, 0),
			currentModeObs: observableValue(`${name}.mode`, upcastPartial<ReturnType<ChatInputPart['currentModeObs']['get']>>({ id: 'agent', name: constObservable('Agent'), isBuiltin: true })),
			sandboxToggleChecked: observableValue(`${name}.sandbox`, false),
			currentModeInfo: upcastPartial<ChatInputPart['currentModeInfo']>({}),
			dnd: upcastPartial<ChatInputPart['dnd']>({ setDisabledOverlay: () => { } }),
			onDidLoadInputState: Event.None,
			onDidChangeDraft: Event.None,
			onDidFocus: onDidFocus.event,
			onDidAcceptFollowup: Event.None,
			onDidChangeCurrentChatMode: Event.None,
			onDidClickOverlay: Event.None,
			render: () => { },
			layout: () => { },
			setChatMode: () => { },
			setPermissionLevel: () => { },
			setEditing: () => { },
			toggleChatInputOverlay: () => { },
			renderAttachedContext: () => { },
			setValue: () => { },
			focus: () => { },
			dispose: () => { counts.dispose++; },
		});
		return { part, onDidFocus, entriesMap, counts };
	}

	async function checkInlineEditCleanup(consumedSteering: boolean) {
		const configurationService = new TestConfigurationService();
		await configurationService.setUserConfiguration('chat.editRequests', 'inline');
		const main = createFakeInputPart('main');
		const inline = createFakeInputPart('inline');
		const onDidChangeAgents = store.add(new Emitter<void>());
		const onDidChangeContext = store.add(new Emitter<void>());
		let scopedServiceDisposed = false;
		let disposedTipPresenters = 0;
		const instantiationService = {
			createChild: () => ({ createInstance: () => inline.part, dispose: () => { scopedServiceDisposed = true; } }),
			createInstance: (ctor: unknown) => ctor === ChatInputPart ? main.part : { dispose: () => { disposedTipPresenters++; } },
		};
		const inlineInputHolder = store.add(new MutableDisposable<ChatInputPart>());
		const handoffs = observableValue<readonly IChatRequestModel[]>('handoffs', []);
		const request = upcastPartial<IChatRequestViewModel>({
			id: 'request',
			message: { text: 'original request', parts: [] },
			messageText: 'original request',
			variables: [],
			pendingKind: consumedSteering ? ChatRequestQueueKind.Steering : undefined,
		});
		const rowContainer = mainWindow.document.createElement('div');
		const requestTimestampContainer = dom.append(rowContainer, dom.$('div'));
		let editing: IChatRequestViewModel | undefined;
		const widget = Object.create(ChatWidget.prototype) as ChatWidget;
		Object.defineProperties(widget, {
			_store: { value: store.add(new DisposableStore()) },
			_editingAutoScrollHold: { value: store.add(new MutableDisposable()) },
			_editingDisposables: { value: store.add(new MutableDisposable()) },
			inputPartDisposable: { value: store.add(new MutableDisposable()) },
			inlineInputPartDisposable: { value: inlineInputHolder },
			mainPasteTargetRegistration: { value: store.add(new MutableDisposable()) },
			inlinePasteTargetRegistration: { value: store.add(new MutableDisposable()) },
			_gettingStartedTip: { value: store.add(new MutableDisposable()) },
			customizationMigrationNotice: { value: store.add(new MutableDisposable()) },
			_onDidChangeActiveInputEditor: { value: { fire: () => { } } },
			_onDidChangeContentHeight: { value: { fire: () => { } } },
			inputContainer: { value: undefined, writable: true },
			location: { value: ChatAgentLocation.Chat },
			viewContext: { value: {} },
			viewOptions: { value: {} },
			optimisticInputProgress: { value: constObservable(undefined) },
			instantiationService: { value: instantiationService },
			chatPasteTargetService: { value: { registerTarget: () => Disposable.None } },
			chatAgentService: { value: { onDidChangeAgents: onDidChangeAgents.event } },
			contextKeyService: { value: { onDidChangeContext: onDidChangeContext.event } },
			configurationService: { value: configurationService },
			telemetryService: { value: NullTelemetryService },
			logService: { value: new NullLogService() },
			viewModel: {
				value: {
					model: { getRequests: () => [], setCheckpoint: () => { }, pendingRequestHandoffs: handoffs },
					sessionResource: URI.parse('chat-session:/session'),
					get editing() { return editing; },
					setEditing: (request: IChatRequestViewModel | undefined) => { editing = request; },
				},
			},
			contribs: { value: [] },
			refreshParsedInput: { value: () => { } },
			onDidChangeItems: { value: () => { } },
			listWidget: {
				value: {
					getTemplateDataForRequestId: () => ({ currentElement: request, rowContainer, requestTimestampContainer }),
					acquireAutoScrollHold: () => Disposable.None,
					setStickyProgressContainer: () => { },
				},
			},
		});
		const createInput = (ChatWidget.prototype as unknown as { createInput(container: HTMLElement): void }).createInput;
		createInput.call(widget, mainWindow.document.createElement('div'));

		widget.startEditing(request.id);
		const whileEditing = { input: widget.input === inline.part, focusListener: inline.onDidFocus.hasListeners() };
		main.entriesMap.set(ToolAndToolSetEnablementMap.fromMap(new Map()), undefined);
		if (consumedSteering) {
			handoffs.set([upcastPartial<IChatRequestModel>({ id: request.id })], undefined);
			const onDidChangeItems = (ChatWidget.prototype as unknown as { onDidChangeItems(): void }).onDidChangeItems;
			onDidChangeItems.call(widget);
		} else {
			widget.finishedEditing();
		}
		const updatesAfterEdit = main.counts.updateContext + inline.counts.updateContext;
		inline.entriesMap.set(ToolAndToolSetEnablementMap.fromMap(new Map()), undefined);

		assert.deepStrictEqual({
			whileEditing,
			input: widget.input === main.part,
			inlineDisposed: inline.counts.dispose > 0,
			inlineInputHeld: inlineInputHolder.value !== undefined,
			disposedTipPresenters,
			scopedServiceDisposed,
			inlineFocusListener: inline.onDidFocus.hasListeners(),
			mainFocusListener: main.onDidFocus.hasListeners(),
			toolUpdatesFromInlineInput: main.counts.updateContext + inline.counts.updateContext - updatesAfterEdit,
			rowChildren: rowContainer.childElementCount,
			editing: editing?.id,
		}, {
			whileEditing: { input: true, focusListener: true },
			input: true,
			inlineDisposed: true,
			inlineInputHeld: false,
			disposedTipPresenters: 0,
			scopedServiceDisposed: true,
			inlineFocusListener: false,
			mainFocusListener: true,
			toolUpdatesFromInlineInput: 0,
			rowChildren: 1,
			editing: undefined,
		});
	}

	for (const consumedSteering of [false, true]) {
		test(`releases the inline request edit input and its subscriptions (${consumedSteering ? 'consumed steering' : 'finished edit'})`, () => checkInlineEditCleanup(consumedSteering));
	}

	test('confirms before cancelling changed request edits', async () => {
		const scenarios = [
			{ name: 'unchanged', input: 'original request', attachmentIds: ['original-attachment'] },
			{ name: 'text changed', input: 'edited request', attachmentIds: ['original-attachment'] },
			{ name: 'attachment added', input: 'original request', attachmentIds: ['original-attachment', 'new-attachment'] },
			{ name: 'attachment removed', input: 'original request', attachmentIds: [] },
		];
		const actual = [];

		for (const scenario of scenarios) {
			const requestEdit = createRequestEditWidget(scenario.input, scenario.attachmentIds);
			await requestEdit.widget.cancelEditing();
			actual.push({ name: scenario.name, ...requestEdit.result() });
		}
		assert.deepStrictEqual(actual, [
			{ name: 'unchanged', confirmationCount: 0, finishedCount: 1, focusCount: 0 },
			{ name: 'text changed', confirmationCount: 1, finishedCount: 0, focusCount: 1 },
			{ name: 'attachment added', confirmationCount: 1, finishedCount: 0, focusCount: 1 },
			{ name: 'attachment removed', confirmationCount: 1, finishedCount: 0, focusCount: 1 },
		]);
	});

	test('confirmed cancellation discards changed request edits', async () => {
		const requestEdit = createRequestEditWidget('edited request', ['original-attachment'], true);

		await requestEdit.widget.cancelEditing();

		assert.deepStrictEqual(requestEdit.result(), {
			confirmationCount: 1,
			finishedCount: 1,
			focusCount: 0,
		});
	});

	test('transcript overlays suppress the welcome state', () => {
		assert.deepStrictEqual({
			unavailable: shouldShowChatWelcome(undefined, false),
			progressBeforeModel: shouldShowChatWelcome(undefined, true),
			empty: shouldShowChatWelcome(0, false),
			progress: shouldShowChatWelcome(0, true),
			message: shouldShowChatWelcome(1, false),
		}, {
			unavailable: undefined,
			progressBeforeModel: false,
			empty: true,
			progress: false,
			message: false,
		});
	});

	test('agent-host harnesses share the local welcome content in each chat mode', () => {
		const input = { currentModeKind: ChatModeKind.Agent };
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			inputPartDisposable: { value: input },
			chatSessionsService: { getChatSessionContribution: () => undefined },
		}) as {
			_lockedAgent?: { id: string; prefix: string; agentHostProviderId?: string };
			getWelcomeViewContent(additionalMessage: string): IChatViewWelcomeContent;
		};
		const results = [];
		const expected = [];
		for (const mode of [ChatModeKind.Agent, ChatModeKind.Ask, ChatModeKind.Edit]) {
			input.currentModeKind = mode;
			widget._lockedAgent = undefined;
			const local = widget.getWelcomeViewContent('Additional welcome message');
			for (const id of [SessionType.AgentHostCopilot, 'remote-test-copilotcli', 'agent-host-claude']) {
				widget._lockedAgent = { id, prefix: `@${id} `, agentHostProviderId: id.endsWith('claude') ? 'claude' : 'copilotcli' };
				results.push(widget.getWelcomeViewContent('Additional welcome message'));
				expected.push(local);
			}
		}
		widget._lockedAgent = { id: 'cloud', prefix: '@copilot ' };
		const cloud = widget.getWelcomeViewContent('Additional welcome message');

		assert.deepStrictEqual({
			agentHost: results,
			cloud: cloud.title,
		}, {
			agentHost: expected,
			cloud: 'Delegate to @copilot ',
		});
	});

	test('switching to an agent-host harness preserves the signed-out welcome and instructions hint', () => {
		const container = dom.$('.chat-welcome-view-container');
		const contents: IChatViewWelcomeContent[] = [];
		let instructionsHintCalls = 0;
		const widget = Object.assign(Object.create(ChatWidget.prototype), {
			_location: { location: ChatAgentLocation.Chat },
			_viewModel: { getItems: () => [] },
			inputPartDisposable: { value: { currentModeKind: ChatModeKind.Agent } },
			viewOptions: {},
			lifecycleService: { willShutdown: false },
			chatAgentService: { getDefaultAgent: () => undefined },
			chatEntitlementService: { anonymous: false, sentiment: { completed: false } },
			chatSessionsService: { getChatSessionContribution: () => undefined },
			welcomePart: store.add(new MutableDisposable()),
			welcomeMessageContainer: container,
			welcomeContentContainer: dom.$('.chat-welcome-content'),
			welcomeContentSpacer: dom.$('.chat-welcome-content-spacer'),
			instantiationService: {
				createInstance: (_ctor: object, content: IChatViewWelcomeContent) => {
					contents.push(content);
					return Object.assign(toDisposable(() => { }), {
						element: dom.$('div', undefined, content.title),
						needsRerender: () => true,
					});
				},
			},
			_getGenerateInstructionsMessage: () => {
				instructionsHintCalls++;
				return 'Generate Agent Instructions';
			},
			updateChatViewVisibility: () => { },
		}) as {
			_lockedAgent?: { id: string; prefix: string; agentHostProviderId?: string };
			renderWelcomeViewContentIfNeeded(): void;
		};

		widget.renderWelcomeViewContentIfNeeded();
		widget._lockedAgent = { id: SessionType.AgentHostCopilot, prefix: `@${SessionType.AgentHostCopilot} `, agentHostProviderId: 'copilotcli' };
		widget.renderWelcomeViewContentIfNeeded();
		widget._lockedAgent = { id: 'cloud', prefix: '@copilot ' };
		widget.renderWelcomeViewContentIfNeeded();
		widget._lockedAgent = undefined;
		widget.renderWelcomeViewContentIfNeeded();

		assert.deepStrictEqual({
			contents: contents.map(content => ({ title: content.title, additionalMessage: content.additionalMessage })),
			instructionsHintCalls,
			restored: container.textContent,
		}, {
			contents: [
				{ title: 'Build with Agent', additionalMessage: 'Generate Agent Instructions' },
				{ title: 'Build with Agent', additionalMessage: 'Generate Agent Instructions' },
				{ title: 'Delegate to @copilot ', additionalMessage: undefined },
				{ title: 'Build with Agent', additionalMessage: 'Generate Agent Instructions' },
			],
			instructionsHintCalls: 3,
			restored: 'Build with Agent',
		});
	});

	test('loading suppresses the getting-started tip', () => {
		assert.deepStrictEqual([
			shouldShowChatTip(0, false, false),
			shouldShowChatTip(0, false, true),
		], [true, false]);
	});

	test('tracks unvisited completions and needs-input precedence', () => {
		const active = computeChatSessionStateIndicatorState({
			requestNeedsInput: false,
			isIdle: false,
			containsFocus: true,
			requestWasActive: false,
			requestBecameActive: true,
			hasUnvisitedCompletion: false,
		});
		const completedWhileWindowBlurred = computeChatSessionStateIndicatorState({
			requestNeedsInput: false,
			isIdle: true,
			containsFocus: false,
			requestWasActive: active.requestActive,
			requestBecameActive: false,
			hasUnvisitedCompletion: active.hasUnvisitedCompletion,
		});
		const windowRefocusedElsewhere = computeChatSessionStateIndicatorState({
			requestNeedsInput: false,
			isIdle: true,
			containsFocus: false,
			requestWasActive: completedWhileWindowBlurred.requestActive,
			requestBecameActive: false,
			hasUnvisitedCompletion: completedWhileWindowBlurred.hasUnvisitedCompletion,
		});
		const chatRefocused = computeChatSessionStateIndicatorState({
			requestNeedsInput: false,
			isIdle: true,
			containsFocus: true,
			requestWasActive: windowRefocusedElsewhere.requestActive,
			requestBecameActive: false,
			hasUnvisitedCompletion: windowRefocusedElsewhere.hasUnvisitedCompletion,
		});
		const needsInput = computeChatSessionStateIndicatorState({
			requestNeedsInput: true,
			isIdle: false,
			containsFocus: true,
			requestWasActive: chatRefocused.requestActive,
			requestBecameActive: false,
			hasUnvisitedCompletion: chatRefocused.hasUnvisitedCompletion,
		});
		const fastUnfocusedCompletion = computeChatSessionStateIndicatorState({
			requestNeedsInput: false,
			isIdle: true,
			containsFocus: false,
			requestWasActive: false,
			requestBecameActive: true,
			hasUnvisitedCompletion: false,
		});

		assert.deepStrictEqual({ active, completedWhileWindowBlurred, windowRefocusedElsewhere, chatRefocused, needsInput, fastUnfocusedCompletion }, {
			active: { state: 'inProgress', requestActive: true, hasUnvisitedCompletion: false },
			completedWhileWindowBlurred: { state: 'idle', requestActive: false, hasUnvisitedCompletion: true },
			windowRefocusedElsewhere: { state: 'idle', requestActive: false, hasUnvisitedCompletion: true },
			chatRefocused: { state: 'idle', requestActive: false, hasUnvisitedCompletion: false },
			needsInput: { state: 'needsInput', requestActive: true, hasUnvisitedCompletion: false },
			fastUnfocusedCompletion: { state: 'idle', requestActive: false, hasUnvisitedCompletion: true },
		});
	});

	test('keeps queued work active unless an error or cancellation strands it', () => {
		const base = {
			requestInProgress: false,
			requestNeedsInput: false,
			pendingRequestCount: 1,
			lastResponseIsCanceled: false,
			lastResponseHasError: false,
		};

		assert.deepStrictEqual({
			queued: computeChatModelIsIdle(base),
			canceled: computeChatModelIsIdle({ ...base, lastResponseIsCanceled: true }),
			failed: computeChatModelIsIdle({ ...base, lastResponseHasError: true }),
			drained: computeChatModelIsIdle({ ...base, pendingRequestCount: 0 }),
		}, {
			queued: false,
			canceled: true,
			failed: true,
			drained: true,
		});
	});

	test('coalesces a queued request handoff without an idle completion state', async () => {
		const onDidChange = store.add(new Emitter<'pendingChanged' | 'addRequest'>());
		const states: ReturnType<typeof computeChatSessionStateIndicatorState>[] = [];
		let pendingRequestCount = 1;
		let requestInProgress = false;
		store.add(Event.accumulate(onDidChange.event)(events => {
			states.push(computeChatSessionStateIndicatorState({
				requestNeedsInput: false,
				isIdle: computeChatModelIsIdle({
					requestInProgress,
					requestNeedsInput: false,
					pendingRequestCount,
					lastResponseIsCanceled: false,
					lastResponseHasError: false,
				}),
				containsFocus: false,
				requestWasActive: true,
				requestBecameActive: events.includes('addRequest'),
				hasUnvisitedCompletion: false,
			}));
		}));

		pendingRequestCount = 0;
		onDidChange.fire('pendingChanged');
		requestInProgress = true;
		onDidChange.fire('addRequest');
		await timeout(10);

		assert.deepStrictEqual(states, [{
			state: 'inProgress',
			requestActive: true,
			hasUnvisitedCompletion: false,
		}]);
	});

	test('sticky request click survives synchronous template disposal during reveal', () => {
		const request = upcastPartial<IChatRequestViewModel>({
			id: 'request',
			message: upcastPartial<IParsedChatRequest>({}),
		});
		const stickyRow = mainWindow.document.createElement('div');
		stickyRow.classList.add('monaco-tree-sticky-row');
		const rowContainer = mainWindow.document.createElement('div');
		stickyRow.appendChild(rowContainer);
		const stickyTemplate = upcastPartial<IChatListItemTemplate>({ currentElement: request, rowContainer });
		const realTemplate = upcastPartial<IChatListItemTemplate>({});
		let revealedRequest: IChatRequestViewModel | undefined;
		let requestedTemplateId: string | undefined;
		let clickedTemplate: IChatListItemTemplate | undefined;
		const widget = Object.create(ChatWidget.prototype) as unknown as {
			handleRequestClick(item: IChatListItemTemplate): void;
		};
		Object.defineProperties(widget, {
			listWidget: {
				value: {
					reveal: (element: IChatRequestViewModel) => {
						revealedRequest = element;
						stickyTemplate.currentElement = undefined;
					},
					getTemplateDataForRequestId: (requestId: string) => {
						requestedTemplateId = requestId;
						return realTemplate;
					},
				},
			},
			clickedRequest: { value: (item: IChatListItemTemplate) => clickedTemplate = item },
		});

		widget.handleRequestClick(stickyTemplate);

		assert.deepStrictEqual({
			revealedRequest,
			requestedTemplateId,
			clickedTemplate,
		}, {
			revealedRequest: request,
			requestedTemplateId: request.id,
			clickedTemplate: realTemplate,
		});
	});

	test('only unlocks request revision for edited user submissions', () => {
		assert.deepStrictEqual([
			shouldUnlockChatPetRequestRevision(false, false),
			shouldUnlockChatPetRequestRevision(false, true),
			shouldUnlockChatPetRequestRevision(true, false),
			shouldUnlockChatPetRequestRevision(true, true),
		], [false, false, false, true]);
	});

	test('only unlocks queue or steering for queued user submissions', () => {
		assert.deepStrictEqual([
			shouldUnlockChatPetQueueOrSteeringMessage(false, undefined),
			shouldUnlockChatPetQueueOrSteeringMessage(true, undefined),
			shouldUnlockChatPetQueueOrSteeringMessage(false, ChatRequestQueueKind.Queued),
			shouldUnlockChatPetQueueOrSteeringMessage(true, ChatRequestQueueKind.Queued),
			shouldUnlockChatPetQueueOrSteeringMessage(true, ChatRequestQueueKind.Steering),
		], [false, false, false, true, true]);
	});

	test('identifies only leading silent execute-immediately slash commands', () => {
		const command = new ChatRequestSlashCommandPart(
			new OffsetRange(0, 7),
			new Range(1, 1, 1, 8),
			{
				command: 'models',
				detail: 'Open models',
				executeImmediately: true,
				silent: true,
				locations: [ChatAgentLocation.Chat],
			},
		);
		const nonSilentCommand = new ChatRequestSlashCommandPart(
			new OffsetRange(0, 5),
			new Range(1, 1, 1, 6),
			{
				command: 'help',
				detail: 'Show help',
				executeImmediately: true,
				silent: false,
				locations: [ChatAgentLocation.Chat],
			},
		);
		const delayedCommand = new ChatRequestSlashCommandPart(
			new OffsetRange(0, 7),
			new Range(1, 1, 1, 8),
			{
				command: 'rename',
				detail: 'Rename chat',
				executeImmediately: false,
				silent: true,
				locations: [ChatAgentLocation.Chat],
			},
		);
		const prefix = new ChatRequestTextPart(new OffsetRange(0, 1), new Range(1, 1, 1, 2), ' ');
		const shiftedCommand = new ChatRequestSlashCommandPart(
			new OffsetRange(1, 8),
			new Range(1, 2, 1, 9),
			command.slashCommand,
		);

		assert.deepStrictEqual([
			getImmediateSilentSlashCommandPart({ text: '/models', parts: [command] } satisfies IParsedChatRequest)?.slashCommand.command,
			getImmediateSilentSlashCommandPart({ text: '/help', parts: [nonSilentCommand] } satisfies IParsedChatRequest)?.slashCommand.command,
			getImmediateSilentSlashCommandPart({ text: '/rename', parts: [delayedCommand] } satisfies IParsedChatRequest)?.slashCommand.command,
			getImmediateSilentSlashCommandPart({ text: ' /models', parts: [prefix, shiftedCommand] } satisfies IParsedChatRequest)?.slashCommand.command,
		], [
			'models',
			undefined,
			undefined,
			undefined,
		]);
	});

	test('input height changes update the budget without re-laying out the input', () => {
		const calls: unknown[] = [];
		const target = {
			setInputPartMaxHeightOverride: (height: number | undefined) => calls.push(['setInputPartMaxHeightOverride', height]),
			layoutForInputHeight: (height: number, width: number) => calls.push(['layoutForInputHeight', height, width]),
		};

		layoutChatWidgetForInputHeight(target, 600, 420, 720);

		assert.deepStrictEqual(calls, [
			['setInputPartMaxHeightOverride', 600],
			['layoutForInputHeight', 420, 720],
		]);
	});

	test('chat width follows chat.maxContentWidth unless the host overrides it', () => {
		const inputWidths: number[] = [];
		const layoutWidths: number[] = [];
		const maxContentWidth = observableValue('maxContentWidth', 950);
		const container = mainWindow.document.createElement('div');
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			chatLayoutService: { maxContentWidth },
			container,
			viewOptions: {},
			_location: { location: ChatAgentLocation.Chat },
			chatSuggestNextWidget: { height: 0 },
			inputPartDisposable: {
				value: {
					setMaxHeight: () => { },
					layout: (width: number) => inputWidths.push(width),
				}
			},
			_layoutListForInputHeight: () => { },
			_onDidLayout: { fire: ({ width }: { width: number }) => layoutWidths.push(width) },
		});
		const cssMaxWidths: string[] = [];
		const layoutWithStyle = (width: number) => {
			widget.layout(600, width);
			cssMaxWidths.push(container.style.getPropertyValue('--chat-max-content-width'));
		};

		layoutWithStyle(1400);
		maxContentWidth.set(1200, undefined);
		widget.setMaximumWidth(undefined);
		layoutWithStyle(1400);
		maxContentWidth.set(Number.POSITIVE_INFINITY, undefined);
		widget.setMaximumWidth(undefined);
		layoutWithStyle(1400);
		maxContentWidth.set(950, undefined);
		widget.setMaximumWidth(Number.POSITIVE_INFINITY);
		layoutWithStyle(1400);
		widget.setMaximumWidth(undefined);
		layoutWithStyle(1400);

		assert.deepStrictEqual({ inputWidths, layoutWidths, cssMaxWidths }, {
			inputWidths: [950, 1200, 1400, 1400, 950],
			layoutWidths: [950, 1200, 1400, 1400, 950],
			cssMaxWidths: ['', '1200px', 'none', 'none', '950px'],
		});
	});

	test('a content-sized chat follows a chat.maxContentWidth change at the width it gets and fits its content', () => {
		const layouts: Array<[number, number] | 'fitContent'> = [];
		const container = mainWindow.document.createElement('div');
		// The stylesheet now caps the container at the new width.
		Object.defineProperty(container, 'offsetWidth', { value: 400 });
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			chatLayoutService: { maxContentWidth: observableValue('maxContentWidth', 400) },
			container,
			viewOptions: {},
			_location: { location: ChatAgentLocation.Chat },
			chatSuggestNextWidget: { height: 0 },
			inputPartDisposable: { value: { setMaxHeight: () => { }, layout: () => { } } },
			_layoutListForInputHeight: () => { },
			_onDidLayout: { fire: ({ width, height }: { width: number; height: number }) => layouts.push([width, height]) },
			// Like Quick Chat after its sash was dragged and reset.
			_dynamicMessageLayoutData: { numOfMessages: 2, maxHeight: 800, enabled: true },
			bodyDimension: new dom.Dimension(600, 300),
			requestedLayoutDimension: new dom.Dimension(600, 700),
			layoutDynamicChatTreeItemMode: () => layouts.push('fitContent'),
		});

		(Reflect.get(ChatWidget.prototype, 'relayoutForMaximumWidth') as (this: ChatWidget) => void).call(widget);

		assert.deepStrictEqual({ layouts, cssMaxWidth: container.style.getPropertyValue('--chat-max-content-width') }, {
			layouts: [[400, 300], 'fitContent'],
			cssMaxWidth: '400px',
		});
	});

	function createRerenderWidget() {
		const domNode = mainWindow.document.createElement('div');
		let rerenders = 0;
		const layoutHeights: number[] = [];
		const discardingSlot = { set value(disposable: IDisposable | undefined) { disposable?.dispose(); } };
		const visible = observableValue('visible', true);
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_readOnly: false,
			_draftOnly: observableValue('draftOnly', false),
			_visible: visible,
			visibleChangeCount: 0,
			viewOptions: { renderStyle: 'minimal' },
			_readOnlyContextKey: { set: () => { } },
			chatSuggestNextWidget: { hide: () => { }, height: 0 },
			hasInputFocus: () => false,
			setInputVisible: () => { },
			renderChatSuggestNextWidget: () => { },
			bodyDimension: { width: 100, height: 100 },
			_inputVisible: true,
			_inputVisibleObs: observableValue('inputVisible', true),
			inputPartDisposable: { value: { height: observableValue('inputHeight', 10), element: { offsetHeight: 10 }, setVisible: () => { } } },
			listContainer: mainWindow.document.createElement('div'),
			welcomeMessageContainer: mainWindow.document.createElement('div'),
			visibilityTimeoutDisposable: discardingSlot,
			visibilityAnimationFrameDisposable: discardingSlot,
			_onDidChangeHeight: { fire: () => { } },
			_onDidShow: { fire: () => { } },
			_onDidHide: { fire: () => { } },
			listWidget: {
				domNode,
				isScrolledToBottom: false,
				isAutoScrollHeld: false,
				lastItem: undefined,
				updateRendererOptions: () => { },
				setVisible: () => { },
				layout: (height: number) => layoutHeights.push(height),
				rerender: () => rerenders++,
			},
		});
		return { widget, domNode, layoutHeights, visible, rerenders: () => rerenders };
	}

	test('passes read-only transitions to the renderer independently of request editing', () => {
		const rendererOptions: IChatListItemRendererOptions[] = [];
		const inputVisibility: boolean[] = [];
		let rerenders = 0;
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_readOnly: false,
			_draftOnly: observableValue('draftOnly', false),
			_visible: observableValue('visible', true),
			_readOnlyContextKey: { set: () => { } },
			chatSuggestNextWidget: { hide: () => { } },
			hasInputFocus: () => false,
			setInputVisible: (visible: boolean) => inputVisibility.push(visible),
			renderChatSuggestNextWidget: () => { },
			listWidget: {
				updateRendererOptions: (options: IChatListItemRendererOptions) => rendererOptions.push(options),
				domNode: { isConnected: true, offsetHeight: 100 },
				rerender: () => rerenders++,
			},
		});

		widget.setReadOnly(true);
		widget.setReadOnly(true, true);
		widget.setReadOnly(false);

		assert.deepStrictEqual({ rendererOptions, rerenders, inputVisibility }, {
			rendererOptions: [{ editable: false, readOnly: true }, { editable: false, readOnly: true }, { editable: true, readOnly: false }],
			rerenders: 2,
			inputVisibility: [false, true, true],
		});
	});

	test('only rerenders the list when the read-only state changes what rows render', () => {
		const { widget, domNode, rerenders } = createRerenderWidget();
		mainWindow.document.body.appendChild(domNode);
		domNode.style.height = '100px';
		store.add(toDisposable(() => domNode.remove()));
		const counts: number[] = [];

		for (const readOnly of [false, false, false, true, true, false]) {
			widget.setReadOnly(readOnly);
			counts.push(rerenders());
		}

		assert.deepStrictEqual(counts, [1, 1, 1, 2, 2, 3]);
	});

	test('rerenders rows left stale by a read-only change while hidden', () => {
		const { widget, domNode, visible, rerenders } = createRerenderWidget();
		mainWindow.document.body.appendChild(domNode);
		domNode.style.height = '100px';
		store.add(toDisposable(() => domNode.remove()));
		const counts: number[] = [];

		widget.setReadOnly(false);
		counts.push(rerenders());
		visible.set(false, undefined);
		widget.setReadOnly(true);
		counts.push(rerenders());
		visible.set(true, undefined);
		widget.setReadOnly(true);
		counts.push(rerenders());
		widget.setReadOnly(true);
		counts.push(rerenders());

		assert.deepStrictEqual(counts, [1, 1, 2, 2]);
	});

	test('keeps the sandbox composer visible while live content is unavailable', () => {
		const container = dom.append(mainWindow.document.body, dom.$('.interactive-session'));
		store.add(toDisposable(() => container.remove()));
		const inputContainer = dom.append(container, dom.$('.interactive-input-part'));
		const input = dom.append(inputContainer, dom.$<HTMLTextAreaElement>('textarea'));
		const transcript = dom.append(container, dom.$('div'));
		transcript.tabIndex = 0;
		const readOnly = observableValue('readOnly', true);
		const blocked = observableValue('blocked', true);
		let archived = false;
		const sessionChanges = store.add(new Emitter<void>());
		const model = upcastPartial<IChatModel>({
			sessionResource: URI.parse('remote-agent-host-test:/session'),
			isReadOnly: readOnly,
			isInputBlocked: blocked,
		});
		const draftOnly = observableValue('draftOnly', false);
		const widget: {
			observeSessionArchived(model: IChatModel): IObservable<boolean>;
			updateReadOnlyState(model: IChatModel, archived: boolean, reader: IReader): void;
		} = Object.assign(Object.create(ChatWidget.prototype), {
			_readOnly: false,
			_draftOnly: draftOnly,
			_inputVisibleObs: observableValue('inputVisible', true),
			_visible: constObservable(false),
			_readOnlyContextKey: { set: () => { } },
			policyRequiresAgentHost: constObservable(false),
			agentSessionsService: {
				model: { onDidChangeSessions: sessionChanges.event },
				getSession: () => ({ isArchived: () => archived }),
			},
			chatSuggestNextWidget: { hide: () => { } },
			hasInputFocus: () => mainWindow.document.activeElement === input,
			inputPartDisposable: { value: { element: inputContainer } },
			renderChatSuggestNextWidget: () => { },
			listWidget: {
				focusLastItem: () => -1,
				focus: () => transcript.focus(),
				updateRendererOptions: () => { },
			},
		});
		const sessionArchived = widget.observeSessionArchived(model);
		store.add(autorun(reader => widget.updateReadOnlyState(model, sessionArchived.read(reader), reader)));
		input.value = 'Keep this draft';
		input.focus();
		input.setSelectionRange(2, 6);
		const snapshot = () => ({
			visible: !inputContainer.classList.contains('chat-input-hidden'),
			focused: mainWindow.document.activeElement === input,
			draftOnly: draftOnly.get(),
			text: input.value,
			selection: [input.selectionStart, input.selectionEnd],
		});
		const recorded = snapshot();
		archived = true;
		sessionChanges.fire();
		const archivedWhileBlocked = snapshot();
		archived = false;
		sessionChanges.fire();
		input.focus();
		const unarchived = snapshot();
		readOnly.set(false, undefined);
		blocked.set(false, undefined);
		const live = snapshot();
		readOnly.set(true, undefined);

		const draft = { visible: true, focused: true, draftOnly: true, text: 'Keep this draft', selection: [2, 6] };
		const restricted = { ...draft, visible: false, focused: false, draftOnly: false };
		assert.deepStrictEqual({ recorded, archivedWhileBlocked, unarchived, live, restricted: snapshot() }, {
			recorded: draft,
			archivedWhileBlocked: restricted,
			unarchived: draft,
			live: { ...draft, draftOnly: false },
			restricted,
		});
	});

	test('offline subagent composers inherit parent archive state without losing child restrictions', () => {
		const parentResource = URI.parse('remote-agent-host-test:/session?owner=one');
		const childResource = getSubagentEditorResource({
			parentSessionResource: parentResource.toString(), chatResource: 'custom-chat:/opaque-worker',
		});
		assert.ok(childResource);
		let parentArchived = true;
		let childArchived = true;
		const sessions = new ResourceMap<{ isArchived(): boolean }>();
		sessions.set(parentResource, { isArchived: () => parentArchived });
		const sessionChanges = store.add(new Emitter<void>());
		const model = upcastPartial<IChatModel>({
			sessionResource: childResource, isReadOnly: constObservable(true), isInputBlocked: constObservable(true),
		});
		let inputState = { readOnly: false, keepInputVisible: false };
		const widget: {
			observeSessionArchived(model: IChatModel): IObservable<boolean>;
			updateReadOnlyState(model: IChatModel, archived: boolean, reader: IReader): void;
		} = Object.assign(Object.create(ChatWidget.prototype), {
			policyRequiresAgentHost: constObservable(false),
			agentSessionsService: {
				model: { onDidChangeSessions: sessionChanges.event },
				getSession: (resource: URI) => sessions.get(resource),
			},
			setReadOnly: (readOnly: boolean, keepInputVisible: boolean) => inputState = { readOnly, keepInputVisible },
		});
		const archived = widget.observeSessionArchived(model);
		store.add(autorun(reader => widget.updateReadOnlyState(model, archived.read(reader), reader)));
		const states = [inputState];
		parentArchived = false;
		sessionChanges.fire();
		states.push(inputState);
		sessions.set(childResource, { isArchived: () => childArchived });
		sessionChanges.fire();
		states.push(inputState);
		parentArchived = true;
		childArchived = false;
		sessionChanges.fire();
		states.push(inputState);

		assert.deepStrictEqual(states, [
			{ readOnly: true, keepInputVisible: false },
			{ readOnly: true, keepInputVisible: true },
			{ readOnly: true, keepInputVisible: false },
			{ readOnly: true, keepInputVisible: false },
		]);
	});

	test('history recovery remains visible beside a blocked composer', async () => {
		const { widget, layoutHeights } = createRerenderWidget();
		const inputElement = dom.$('div');
		let bannerVisible = false;
		let message: string | undefined;
		let action: { label: string; run: () => Promise<void> } | undefined;
		let retries = 0;
		Object.assign(widget, {
			setInputVisible: ChatWidget.prototype.setInputVisible,
			inputPartDisposable: { value: { height: constObservable(10), element: inputElement } },
			readOnlyBanner: {
				get visible() { return bannerVisible; },
				setVisible: (visible: boolean) => bannerVisible = visible,
				setContent: (content: IChatReadOnlyBannerContent) => {
					message = content.message;
					action = content.action as typeof action;
				},
			},
		});
		widget.setReadOnly(true, true, {
			kind: 'live', message: 'Live history unavailable',
			action: { label: 'Retry', run: async () => { retries++; } },
		});
		const failed = { inputVisible: !inputElement.classList.contains('chat-input-hidden'), bannerVisible, message, action: action?.label };
		await action?.run();
		widget.setReadOnly(true, true, { kind: 'live', isLoading: true, message: 'Reopening conversation...' });
		const reopening = { inputVisible: !inputElement.classList.contains('chat-input-hidden'), bannerVisible, message, action: action?.label };
		widget.setReadOnly(true, true, undefined);
		widget.setReadOnly(true, true, undefined);

		assert.deepStrictEqual({ failed, reopening, inputVisible: !inputElement.classList.contains('chat-input-hidden'), bannerVisible, retries, layoutHeights }, {
			failed: { inputVisible: true, bannerVisible: true, message: 'Live history unavailable', action: 'Retry' },
			reopening: { inputVisible: true, bannerVisible: true, message: 'Reopening conversation...', action: undefined },
			inputVisible: true, bannerVisible: false, retries: 1,
			layoutHeights: [90 - CHAT_READ_ONLY_BANNER_HEIGHT, 90],
		});
	});

	test('applies read-only to rendered rows on the first layout after the list is attached', () => {
		const { widget, domNode, rerenders } = createRerenderWidget();
		domNode.style.height = '50px';

		widget.setReadOnly(true);
		widget.layoutForInputHeight(100, 100);
		const whileDetached = rerenders();
		mainWindow.document.body.appendChild(domNode);
		try {
			widget.layoutForInputHeight(100, 100);
			widget.layoutForInputHeight(100, 100);
		} finally {
			domNode.remove();
		}

		assert.deepStrictEqual({ whileDetached, afterAttachedLayouts: rerenders() }, { whileDetached: 0, afterAttachedLayouts: 1 });
	});

	test('does not rerender a connected list that measures 0px when shown again until it is laid out', () => {
		const { widget, domNode, rerenders } = createRerenderWidget();
		domNode.style.display = 'none';
		mainWindow.document.body.appendChild(domNode);
		store.add(toDisposable(() => domNode.remove()));
		widget.setReadOnly(true);
		widget.setVisible(false);
		widget.setVisible(true);
		const whileHidden = rerenders();

		domNode.style.display = '';
		domNode.style.height = '50px';
		widget.layoutForInputHeight(100, 100);
		widget.layoutForInputHeight(100, 100);

		assert.deepStrictEqual({ whileHidden, afterLayouts: rerenders() }, { whileHidden: 0, afterLayouts: 1 });
	});

	for (const mode of ['local', 'remote', 'unsupported'] as const) {
		const canMove = mode !== 'unsupported';
		const isRemote = mode === 'remote';
		test(`policy read-only banner follows history switches and does not relabel other read-only states (${mode})`, () => {
			const offered: object[] = [];
			const instantiation = store.add(new TestInstantiationService());
			instantiation.stub(IHoverService, NullHoverService);
			instantiation.stub(IOpenerService, { open: async () => true });
			const banner = store.add(instantiation.createInstance(ChatReadOnlyBanner));
			const container = dom.$('div');
			container.appendChild(banner.domNode);
			dom.append(container, dom.$('div'));
			const policy = observableValue('policy', true);
			const sessionChanges = store.add(new Emitter<void>());
			let archivedState = false;
			let readOnlyUpdates = 0;
			const local = upcastPartial<IChatModel>({
				sessionResource: LocalChatSessionUri.forSession('old-local'), hasRequests: true,
				isReadOnly: constObservable(false), isInputBlocked: policy,
			});
			const copilot = upcastPartial<IChatModel>({
				sessionResource: URI.from({ scheme: SessionType.AgentHostCopilot, path: '/new' }), hasRequests: true,
				isReadOnly: constObservable(false), isInputBlocked: constObservable(false),
			});
			const inline = upcastPartial<IChatModel>({
				sessionResource: LocalChatSessionUri.forSession('inline'), initialLocation: ChatAgentLocation.EditorInline,
				hasRequests: true, isReadOnly: constObservable(false), isInputBlocked: constObservable(false),
			});
			const archived = upcastPartial<IChatModel>({
				sessionResource: LocalChatSessionUri.forSession('archived'), hasRequests: true,
				isReadOnly: constObservable(true), isInputBlocked: constObservable(false),
			});
			const selected = observableValue('selected', local);
			const visible = observableValue('visible', false);
			const widget: {
				observeSessionArchived(model: IChatModel): IObservable<boolean>;
				updateReadOnlyState(model: IChatModel, archived: boolean, reader: IReader): void;
				reportMigrationOffers(model: IChatModel, archived: IObservable<boolean>): IDisposable;
				_viewModel: { sessionResource: URI; model: IChatModel };
			} = Object.assign(Object.create(ChatWidget.prototype), {
				_readOnly: false, _draftOnly: observableValue('draftOnly', false), _visible: visible,
				_readOnlyContextKey: { set: () => { } }, policyRequiresAgentHost: policy, readOnlyBanner: banner, readOnlyBannerMessage: 'This chat is read-only',
				agentSessionsService: {
					model: { onDidChangeSessions: sessionChanges.event },
					getSession: () => ({ isArchived: () => selected.get() === local && archivedState }),
				},
				chatSuggestNextWidget: { hide: () => { } }, hasInputFocus: () => false,
				setInputVisible: () => { }, renderChatSuggestNextWidget: () => { },
				listWidget: { updateRendererOptions: () => { readOnlyUpdates++; }, domNode: { isConnected: false } },
				inputPartDisposable: { value: { inputUri: URI.parse('vscode-chat-input:policy-banner') } },
				_agentHostService: {
					supportsConversationImport: canMove,
					clientConnectionKind: isRemote ? AgentHostClientConnectionKind.RemoteExtensionHost : AgentHostClientConnectionKind.Local,
					initializeResult: constObservable({}),
				},
				viewOptions: {}, viewContext: {},
				telemetryService: { publicLog2: (event: string, data: object) => { if (event === 'chat.localChatMigrationOffered') { offered.push(data); } } },
			});
			store.add(autorun(reader => {
				const model = selected.read(reader);
				widget._viewModel = { sessionResource: model.sessionResource, model };
				const archived = widget.observeSessionArchived(model);
				reader.store.add(autorun(reader => widget.updateReadOnlyState(model, archived.read(reader), reader)));
				reader.store.add(widget.reportMigrationOffers(model, archived));
			}));
			const snapshot = () => ({
				visible: banner.visible, text: banner.domNode.querySelector('.chat-readonly-banner-text')?.textContent,
				action: banner.domNode.querySelector('a')?.textContent,
				atTop: container.firstChild === banner.domNode,
			});
			const original = snapshot();
			// An offer counts only once the chat is shown.
			const offeredWhileHidden = offered.length;
			visible.set(true, undefined);
			const initialUpdates = readOnlyUpdates;
			sessionChanges.fire();
			const unrelatedUpdateChangedBanner = readOnlyUpdates !== initialUpdates;
			selected.set(copilot, undefined);
			const away = snapshot();
			selected.set(inline, undefined);
			const inlineUnderPolicy = snapshot();
			selected.set(local, undefined);
			const returned = snapshot();
			archivedState = true;
			sessionChanges.fire();
			const archivedUnderPolicy = snapshot();
			selected.set(copilot, undefined);
			const otherProviderWhileArchived = snapshot();
			selected.set(local, undefined);
			policy.set(false, undefined);
			const archivedAfterRemoval = snapshot();
			archivedState = false;
			sessionChanges.fire();
			const removed = snapshot();
			selected.set(archived, undefined);
			assert.deepStrictEqual({ original, unrelatedUpdateChangedBanner, away, inlineUnderPolicy, returned, archivedUnderPolicy, otherProviderWhileArchived, archivedAfterRemoval, removed, archived: snapshot(), offeredWhileHidden, offered }, {
				original: { visible: true, text: 'This chat is read-only because your organization requires the new Copilot experience.', action: canMove ? 'Move to Copilot' : 'Continue in Copilot', atTop: true },
				unrelatedUpdateChangedBanner: false,
				away: { visible: false, text: 'This chat is read-only', action: '', atTop: true },
				inlineUnderPolicy: { visible: false, text: 'This chat is read-only', action: '', atTop: true },
				returned: original,
				// Without import support or on a remote host, an archived chat still offers the manual banner action.
				archivedUnderPolicy: canMove && !isRemote ? { visible: true, text: 'This chat is read-only', action: '', atTop: true } : original,
				otherProviderWhileArchived: { visible: false, text: 'This chat is read-only', action: '', atTop: true },
				archivedAfterRemoval: { visible: false, text: 'This chat is read-only', action: '', atTop: true },
				removed: { visible: false, text: 'This chat is read-only', action: '', atTop: true },
				archived: { visible: true, text: 'This chat is read-only', action: '', atTop: true },
				offeredWhileHidden: 0,
				// The policy chat is reported as offered to be moved once, however often it is shown again.
				offered: [{ policyRequired: true, hasRequests: true, archived: false, blockedReason: canMove ? 'none' : 'importUnsupported', remoteExtensionHost: isRemote, location: 'editor' }],
			});
		});
	}

	test('offers to restore an archived Agent Host session from the read-only banner', () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(IOpenerService, { open: async () => true });
		const banner = store.add(instantiation.createInstance(ChatReadOnlyBanner));
		const sessionChanges = store.add(new Emitter<void>());
		let archivedState = true;
		const session = {
			isArchived: () => archivedState,
			setArchived: (archived: boolean) => { archivedState = archived; sessionChanges.fire(); },
		};
		const model = upcastPartial<IChatModel>({
			sessionResource: URI.from({ scheme: SessionType.AgentHostCopilot, path: '/done' }), hasRequests: true,
			isReadOnly: constObservable(false), isInputBlocked: constObservable(false),
		});
		const widget: {
			observeSessionArchived(model: IChatModel): IObservable<boolean>;
			updateReadOnlyState(model: IChatModel, archived: boolean, reader: IReader): void;
		} = Object.assign(Object.create(ChatWidget.prototype), {
			_readOnly: false, _draftOnly: observableValue('draftOnly', false), _visible: observableValue('visible', true),
			_readOnlyContextKey: { set: () => { } }, policyRequiresAgentHost: constObservable(false),
			readOnlyBanner: banner, readOnlyBannerMessage: 'This chat is read-only',
			archiveActionWording: constObservable(ChatSessionArchiveActionWording.MarkAsDone),
			agentSessionsService: { model: { onDidChangeSessions: sessionChanges.event }, getSession: () => session },
			chatSuggestNextWidget: { hide: () => { } }, hasInputFocus: () => false,
			setInputVisible: () => { }, renderChatSuggestNextWidget: () => { },
			listWidget: { updateRendererOptions: () => { }, domNode: { isConnected: false } },
			_viewModel: { sessionResource: model.sessionResource, model },
			viewOptions: {},
		});
		const archived = widget.observeSessionArchived(model);
		store.add(autorun(reader => widget.updateReadOnlyState(model, archived.read(reader), reader)));
		const link = () => banner.domNode.querySelector<HTMLElement>('.chat-readonly-banner-action:not([hidden]) .monaco-link');
		const snapshot = () => ({ visible: banner.visible, text: banner.domNode.querySelector('.chat-readonly-banner-text')?.textContent, action: link()?.textContent });
		const done = snapshot();
		link()!.click();

		assert.deepStrictEqual({ done, restored: snapshot(), archivedState }, {
			done: { visible: true, text: 'Archived sessions are read-only.', action: 'Restore' },
			restored: { visible: false, text: 'This chat is read-only', action: undefined },
			archivedState: false,
		});
	});

	test('restoring an archived chat restores its archived session alone, keeping the chat\'s own archived state', () => {
		const parentResource = URI.parse('remote-agent-host-test:/session?owner=one');
		const peerResource = getSubagentEditorResource({ parentSessionResource: parentResource.toString(), chatResource: 'custom-chat:/peer' });
		assert.ok(peerResource);
		const restore = (parentArchived: boolean) => {
			const archived = new ResourceMap<boolean>([[parentResource, parentArchived], [peerResource, true]]);
			const sessions = new ResourceMap([parentResource, peerResource].map(resource => [resource, {
				isArchived: () => archived.get(resource)!,
				setArchived: (value: boolean) => archived.set(resource, value),
			}] as const));
			const widget: { restoreArchivedSession(resource: URI): void } = Object.assign(Object.create(ChatWidget.prototype), {
				agentSessionsService: { getSession: (resource: URI) => sessions.get(resource) },
			});
			widget.restoreArchivedSession(peerResource);
			return { parent: archived.get(parentResource), peer: archived.get(peerResource) };
		};

		assert.deepStrictEqual({ bothArchived: restore(true), peerArchived: restore(false) }, {
			bothArchived: { parent: false, peer: true },
			peerArchived: { parent: false, peer: false },
		});
	});

	test('read-only banner disables its action while it is running', async () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(IOpenerService, { open: async () => true });
		const banner = store.add(instantiation.createInstance(ChatReadOnlyBanner));
		const pending = new DeferredPromise<void>();
		let calls = 0;
		banner.setContent({ message: 'This chat is read-only', action: { label: 'Move to Copilot', run: () => { calls++; return pending.p; } } });
		banner.setVisible(true);
		const link = banner.domNode.querySelector('a')!;
		const snapshot = () => ({ calls, disabled: link.getAttribute('aria-disabled'), tabIndex: link.tabIndex });
		link.click();
		link.click();
		const running = snapshot();
		await pending.complete();
		const finished = snapshot();
		link.click();
		await pending.p;
		assert.deepStrictEqual({ running, finished, retried: snapshot() }, {
			running: { calls: 1, disabled: 'true', tabIndex: -1 },
			finished: { calls: 1, disabled: 'false', tabIndex: 0 },
			retried: { calls: 2, disabled: 'false', tabIndex: 0 },
		});
	});

	function createAutomaticMigrationFixture(options: { location?: ChatAgentLocation; resource?: URI; hasRequests?: boolean; isSessionsWindow?: boolean; providerDisabled?: boolean; supportsConversationImport?: boolean } = {}) {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(IOpenerService, { open: async () => true });
		const banner = store.add(instantiation.createInstance(ChatReadOnlyBanner));
		banner.setContent({ message: 'Original chat' });
		const visible = observableValue('visible', false);
		const policy = observableValue('policy', false);
		const archived = observableValue('archived', false);
		const requestInProgress = observableValue('requestInProgress', false);
		const readOnly = observableValue('readOnly', true);
		const initializeResult = observableValue('initializeResult', 0);
		let supportsConversationImport = options.supportsConversationImport ?? true;
		const modelChanges = store.add(new Emitter<IChatChangeEvent>());
		let providerDisabled = options.providerDisabled ?? true;
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				const value = super.inspect<T>(key);
				return { ...value, policyValue: providerDisabled && (key === AgentHostClaudeAgentEnabledSettingId || key === AgentHostCodexAgentEnabledSettingId) ? value.value : undefined };
			}
		}({ [AgentHostClaudeAgentEnabledSettingId]: false, [AgentHostCodexAgentEnabledSettingId]: false });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		let hasRequests = options.hasRequests ?? true;
		const model = upcastPartial<IChatModel>({
			sessionResource: options.resource ?? LocalChatSessionUri.forSession('automatic-migration'),
			initialLocation: options.location ?? ChatAgentLocation.Chat,
			get hasRequests() { return hasRequests; },
			requestInProgress,
			isReadOnly: readOnly,
			onDidChange: modelChanges.event,
		});
		const errors: string[] = [];
		const automaticCalls: { resource: string; trigger: string }[] = [];
		let automaticRun = async () => { };
		let moveRun = async (_trigger: string) => { };
		const widget: { autoMigratePolicySession(model: IChatModel, archived: IObservable<boolean>): IDisposable } = Object.assign(Object.create(ChatWidget.prototype), {
			_visible: visible, policyRequiresAgentHost: policy, readOnlyBanner: options.isSessionsWindow ? undefined : banner,
			_viewModel: { model },
			viewOptions: { isSessionsWindow: options.isSessionsWindow },
			_agentHostService: { get supportsConversationImport() { return supportsConversationImport; }, initializeResult },
			configurationService,
			policyContinuationService: { continueInCopilot: async (resource: URI, trigger: string) => { automaticCalls.push({ resource: resource.toString(), trigger }); await automaticRun(); } },
			// The Local move runs the Move to Copilot command, which reports its trigger.
			commandService: { executeCommand: (_id: string, context: { trigger: string }) => moveRun(context.trigger) },
			inputPartDisposable: { value: { inputUri: URI.parse('vscode-chat-input:automatic-migration') } },
			logService: { error: (message: string) => errors.push(message) },
			setReadOnly: () => banner.setContent({ ...banner.content, message: 'Original chat' }),
		});
		const observation = store.add(widget.autoMigratePolicySession(model, archived));
		return {
			widget, banner, visible, policy, archived, requestInProgress, readOnly, errors, observation, automaticCalls,
			setHasRequests: (value: boolean) => { hasRequests = value; modelChanges.fire({ kind: 'initialize' }); },
			setAutomaticRun: (run: () => Promise<void>) => { automaticRun = run; },
			/** Offers Move to Copilot in the banner; `run` stands in for the command, both when the user chooses it and when it runs on its own. */
			setMoveAction: (run: (trigger: string) => Promise<void>) => {
				moveRun = run;
				banner.setContent({ ...banner.content, action: { label: 'Move to Copilot', run: () => run('manual') } });
			},
			setProviderDisabled: (value: boolean) => { providerDisabled = value; configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: () => true })); },
			setSupportsConversationImport: (value: boolean) => { supportsConversationImport = value; initializeResult.set(initializeResult.get() + 1, undefined); },
			moveAway: () => Object.assign(widget, { _viewModel: undefined }),
		};
	}

	for (const provider of ['claude', 'codex'] as const) {
		test(`automatically migrates displayed policy-disabled ${provider} history after the active request settles`, async () => {
			const fixture = createAutomaticMigrationFixture({ resource: URI.from({ scheme: `agent-host-${provider}`, path: '/policy-disabled' }) });
			fixture.banner.setContent({ ...fixture.banner.content, action: { label: 'Continue in Copilot', run: async () => { } } });
			fixture.policy.set(true, undefined);
			fixture.requestInProgress.set(true, undefined);
			fixture.visible.set(true, undefined);
			await timeout(0);
			const activeCalls = fixture.automaticCalls.length;
			fixture.requestInProgress.set(false, undefined);
			await timeout(0);
			fixture.visible.set(false, undefined);
			fixture.visible.set(true, undefined);
			await timeout(0);
			assert.deepStrictEqual({ activeCalls, calls: fixture.automaticCalls }, { activeCalls: 0, calls: [{ resource: `agent-host-${provider}:/policy-disabled`, trigger: 'automatic' }] });
		});
	}

	for (const isSessionsWindow of [false, true]) {
		test(`starts automatic recovery when provider policy and history arrive in the ${isSessionsWindow ? 'Agents' : 'Editor'} window`, async () => {
			const fixture = createAutomaticMigrationFixture({ resource: URI.parse('agent-host-claude:/hot-policy'), hasRequests: false, providerDisabled: false, isSessionsWindow });
			fixture.banner.setContent({ ...fixture.banner.content, action: { label: 'Continue in Copilot', run: async () => { } } });
			fixture.visible.set(true, undefined);
			fixture.policy.set(true, undefined);
			fixture.setHasRequests(true);
			await timeout(0);
			const beforeProviderPolicy = fixture.automaticCalls.length;
			fixture.setProviderDisabled(true);
			await timeout(0);
			assert.deepStrictEqual({ beforeProviderPolicy, calls: fixture.automaticCalls }, {
				beforeProviderPolicy: 0, calls: [{ resource: 'agent-host-claude:/hot-policy', trigger: 'automatic' }],
			});
		});
	}

	for (const scenario of ['hidden', 'busy', 'unmanaged', 'provider-available', 'writable', 'history-not-ready', 'archived'] as const) {
		test(`waits while the policy-disabled source is ${scenario}`, async () => {
			const fixture = createAutomaticMigrationFixture({ resource: URI.parse('agent-host-codex:/waiting'), hasRequests: scenario !== 'history-not-ready', providerDisabled: scenario !== 'provider-available' });
			fixture.banner.setContent({ ...fixture.banner.content, action: { label: 'Continue in Copilot', run: async () => { } } });
			fixture.archived.set(scenario === 'archived', undefined);
			fixture.readOnly.set(scenario !== 'writable', undefined);
			fixture.requestInProgress.set(scenario === 'busy', undefined);
			fixture.policy.set(scenario !== 'unmanaged', undefined);
			fixture.visible.set(scenario !== 'hidden', undefined);
			await timeout(0);
			const deferred = fixture.automaticCalls.length;
			fixture.archived.set(false, undefined);
			fixture.readOnly.set(true, undefined);
			fixture.requestInProgress.set(false, undefined);
			fixture.policy.set(true, undefined);
			fixture.visible.set(true, undefined);
			fixture.setProviderDisabled(true);
			fixture.setHasRequests(true);
			await timeout(0);
			assert.deepStrictEqual({ deferred, calls: fixture.automaticCalls }, { deferred: 0, calls: [{ resource: 'agent-host-codex:/waiting', trigger: 'automatic' }] });
		});
	}

	test('a failed Agent Host automatic continuation retains the manual banner action', async () => {
		const fixture = createAutomaticMigrationFixture({ resource: URI.parse('agent-host-claude:/failure') });
		let manualCalls = 0;
		fixture.banner.setContent({ ...fixture.banner.content, action: { label: 'Continue in Copilot', run: async () => { manualCalls++; } } });
		fixture.setAutomaticRun(async () => { throw new Error('Import failed'); });
		fixture.policy.set(true, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		fixture.visible.set(false, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		const link = fixture.banner.domNode.querySelector('a')!;
		link.click();
		await timeout(0);
		assert.deepStrictEqual({ automaticCalls: fixture.automaticCalls.length, manualCalls, message: fixture.banner.domNode.querySelector('.chat-readonly-banner-text')?.textContent, disabled: link.getAttribute('aria-disabled') }, {
			automaticCalls: 1, manualCalls: 1, message: 'Couldn\'t move this chat to Copilot. Use Continue in Copilot to try again.', disabled: 'false',
		});
	});

	for (const policyDuringRequest of [false, true]) {
		test(`automatically migrates a chat that started empty when policy arrives ${policyDuringRequest ? 'during' : 'after'} its request`, async () => {
			const fixture = createAutomaticMigrationFixture({ hasRequests: false });
			let calls = 0;
			fixture.setMoveAction(async () => { calls++; });
			fixture.visible.set(true, undefined);
			fixture.setHasRequests(true);
			fixture.requestInProgress.set(true, undefined);
			if (policyDuringRequest) {
				fixture.policy.set(true, undefined);
			}
			await timeout(0);
			const beforeCompletion = calls;
			fixture.requestInProgress.set(false, undefined);
			fixture.policy.set(true, undefined);
			await timeout(0);
			const afterCompletion = calls;
			fixture.requestInProgress.set(true, undefined);
			fixture.requestInProgress.set(false, undefined);
			await timeout(0);
			assert.deepStrictEqual({ beforeCompletion, afterCompletion, finalCalls: calls }, {
				beforeCompletion: 0, afterCompletion: 1, finalCalls: 1,
			});
		});
	}

	test('automatically migrates displayed Local history once after policy and the active request settle', async () => {
		const fixture = createAutomaticMigrationFixture();
		let calls = 0;
		fixture.setMoveAction(async () => { calls++; });
		fixture.policy.set(true, undefined);
		await timeout(0);
		const hiddenCalls = calls;
		fixture.requestInProgress.set(true, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		const activeCalls = calls;
		fixture.requestInProgress.set(false, undefined);
		const immediateCalls = calls;
		await timeout(0);
		const displayedCalls = calls;
		fixture.visible.set(false, undefined);
		fixture.visible.set(true, undefined);
		fixture.policy.set(false, undefined);
		fixture.policy.set(true, undefined);
		await timeout(0);
		assert.deepStrictEqual({ hiddenCalls, activeCalls, immediateCalls, displayedCalls, finalCalls: calls }, {
			hiddenCalls: 0, activeCalls: 0, immediateCalls: 0, displayedCalls: 1, finalCalls: 1,
		});
	});

	test('marks the Local move it runs on its own as automatic, and one the user chooses as manual', async () => {
		const fixture = createAutomaticMigrationFixture();
		const triggers: string[] = [];
		fixture.setMoveAction(async trigger => { triggers.push(trigger); });
		fixture.policy.set(true, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		await fixture.banner.runAction();
		assert.deepStrictEqual(triggers, ['automatic', 'manual']);
	});

	test('marks a move the user chooses while an automatic move is still running as manual', async () => {
		const fixture = createAutomaticMigrationFixture();
		const triggers: string[] = [];
		const automaticMove = new DeferredPromise<void>();
		fixture.setMoveAction(async trigger => {
			triggers.push(trigger);
			if (trigger === 'automatic') {
				await automaticMove.p;
			}
		});
		fixture.policy.set(true, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		// The user moves to another chat whose banner offers its own move, while the first one is still running.
		fixture.setMoveAction(async trigger => { triggers.push(trigger); });
		await fixture.banner.runAction();
		automaticMove.complete();
		assert.deepStrictEqual(triggers, ['automatic', 'manual']);
	});

	test('does not automatically continue Local history when the host cannot import it, and migrates once import support arrives', async () => {
		const fixture = createAutomaticMigrationFixture({ supportsConversationImport: false });
		let calls = 0;
		fixture.setMoveAction(async () => { calls++; });
		fixture.policy.set(true, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		const beforeImportSupport = calls;
		fixture.setSupportsConversationImport(true);
		await timeout(0);
		assert.deepStrictEqual({ beforeImportSupport, afterImportSupport: calls }, { beforeImportSupport: 0, afterImportSupport: 1 });
	});

	for (const trigger of ['deny rules', 'explicit Local prohibition'] as const) {
		test(`Local migration starts on ${trigger}, not other permission settings`, async () => {
			const configuration = new TestConfigurationService();
			store.add(configuration.onDidChangeConfigurationEmitter);
			let allowLocal = true;
			let denyRules = '[]';
			const managedSettings = new class extends NullManagedSettingsService {
				override getManagedSettingValue(key: string) { return key === COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY ? allowLocal : key === 'permissions.deny' ? denyRules : undefined; }
				override getManagedSettings() { return { [COPILOT_TEMPORARY_ALLOW_LOCAL_HARNESS_KEY]: allowLocal, 'permissions.deny': denyRules, 'permissions.ask': '["Shell"]', 'permissions.defaultMode': 'manual' }; }
			}();
			const fixture = createAutomaticMigrationFixture();
			let calls = 0;
			fixture.setMoveAction(async () => { calls++; });
			fixture.visible.set(true, undefined);
			fixture.policy.set(requiresCopilotAgentHost(managedSettings, configuration), undefined);
			await timeout(0);
			const before = calls;
			if (trigger === 'deny rules') {
				denyRules = '["Shell"]';
			} else {
				allowLocal = false;
			}
			fixture.policy.set(requiresCopilotAgentHost(managedSettings, configuration), undefined);
			await timeout(0);
			assert.deepStrictEqual({ before, after: calls, errors: fixture.errors }, { before: 0, after: 1, errors: [] });
		});
	}

	for (const scenario of ['inline', 'terminal', 'empty', 'copilot', 'archived', 'unmanaged'] as const) {
		test(`does not automatically migrate ${scenario} chats`, async () => {
			const fixture = createAutomaticMigrationFixture({
				location: scenario === 'inline' ? ChatAgentLocation.EditorInline : scenario === 'terminal' ? ChatAgentLocation.Terminal : ChatAgentLocation.Chat,
				resource: scenario === 'copilot' ? URI.from({ scheme: SessionType.AgentHostCopilot, path: '/existing' }) : undefined,
				hasRequests: scenario !== 'empty',
			});
			let calls = 0;
			fixture.setMoveAction(async () => { calls++; });
			fixture.archived.set(scenario === 'archived', undefined);
			fixture.policy.set(scenario !== 'unmanaged', undefined);
			fixture.visible.set(true, undefined);
			await timeout(0);
			assert.strictEqual(calls, 0);
		});
	}

	for (const scenario of ['hidden', 'disposed', 'policy-removed', 'archived', 'moved'] as const) {
		test(`cancels scheduled automatic migration when ${scenario}`, async () => {
			const fixture = createAutomaticMigrationFixture();
			let calls = 0;
			fixture.setMoveAction(async () => { calls++; });
			fixture.policy.set(true, undefined);
			fixture.visible.set(true, undefined);
			if (scenario === 'hidden') {
				fixture.visible.set(false, undefined);
			} else if (scenario === 'disposed') {
				fixture.observation.dispose();
			} else if (scenario === 'policy-removed') {
				fixture.policy.set(false, undefined);
			} else if (scenario === 'moved') {
				fixture.moveAway();
			} else {
				fixture.archived.set(true, undefined);
			}
			await timeout(0);
			assert.strictEqual(calls, 0);
		});
	}

	test('failed automatic migration keeps an enabled manual retry without automatically retrying', async () => {
		const fixture = createAutomaticMigrationFixture();
		let calls = 0;
		fixture.setMoveAction(async () => {
			if (++calls === 1) {
				throw new Error('Host unavailable');
			}
		});
		fixture.visible.set(true, undefined);
		fixture.policy.set(true, undefined);
		await timeout(0);
		fixture.visible.set(false, undefined);
		fixture.visible.set(true, undefined);
		await timeout(0);
		const failedCalls = calls;
		const message = fixture.banner.domNode.querySelector('.chat-readonly-banner-text')?.textContent;
		const link = fixture.banner.domNode.querySelector('a')!;
		const disabled = link.getAttribute('aria-disabled');
		link.click();
		await timeout(0);
		assert.deepStrictEqual({ failedCalls, message, disabled, calls, errors: fixture.errors }, {
			failedCalls: 1,
			message: 'Couldn\'t move this chat to Copilot. Use Move to Copilot to try again.',
			disabled: 'false', calls: 2, errors: ['Failed to automatically move Local chat to Copilot'],
		});
	});

	test('cancelled automatic migration restores the ordinary banner without reporting an error', async () => {
		const fixture = createAutomaticMigrationFixture();
		fixture.setMoveAction(async () => { throw new CancellationError(); });
		fixture.visible.set(true, undefined);
		fixture.policy.set(true, undefined);
		await timeout(0);
		assert.deepStrictEqual({ message: fixture.banner.domNode.querySelector('.chat-readonly-banner-text')?.textContent, errors: fixture.errors }, {
			message: 'Original chat', errors: [],
		});
	});

	test('draft input events include IME and exclude focus, restored content, and restored attachments', async () => {
		const typed = store.add(new Emitter<string>());
		const pasted = store.add(new Emitter<void>());
		const compositionEnded = store.add(new Emitter<void>());
		const focused = store.add(new Emitter<void>());
		const contentChanged = store.add(new Emitter<void>());
		const attachments = store.add(new Emitter<IChatAttachmentChangeEvent>());
		const draftChanged = store.add(new Emitter<void>());
		let changes = 0;
		store.add(draftChanged.event(() => changes++));
		const input: { _isSyncingToOrFromInputModel: boolean; _createDraftChangeListeners(): DisposableStore; restoreAttachments: ChatInputPart['restoreAttachments'] } = Object.assign(Object.create(ChatInputPart.prototype), {
			_inputEditor: {
				onDidType: typed.event,
				onDidPaste: pasted.event,
				onDidCompositionEnd: compositionEnded.event,
				onDidFocusEditorText: focused.event,
				onDidChangeModelContent: contentChanged.event,
			},
			_attachmentModel: {
				onDidChange: attachments.event,
				clearAndSetContext: (...added: IChatAttachmentChangeEvent['added']) => attachments.fire({ added, deleted: [], updated: [] }),
			},
			_onDidChangeDraft: draftChanged,
			_isSyncingToOrFromInputModel: true,
		});
		const listeners = store.add(input._createDraftChangeListeners());
		const added: IChatAttachmentChangeEvent = {
			added: [{ kind: 'file', id: 'file', name: 'file', value: URI.file('/file') }], deleted: [], updated: [],
		};
		focused.fire();
		contentChanged.fire();
		attachments.fire(added);
		const restored = changes;
		input._isSyncingToOrFromInputModel = false;
		await input.restoreAttachments(added.added);
		const recalled = changes;
		compositionEnded.fire();
		const composedWithIme = changes;
		typed.fire('a');
		pasted.fire();
		attachments.fire(added);
		attachments.fire({ added: [], deleted: ['file'], updated: [] });
		const composed = changes;
		listeners.dispose();
		typed.fire('b');
		pasted.fire();
		compositionEnded.fire();
		attachments.fire(added);

		assert.deepStrictEqual({ restored, recalled, composedWithIme, composed, disposed: changes }, { restored: 0, recalled: 0, composedWithIme: 1, composed: 4, disposed: 4 });
	});

	test('a visible read-only composer refuses send and queue operations', async () => {
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), { _readOnly: true });
		const sent = await widget.acceptInput('unsent draft');
		const queued = await widget.acceptInput('unsent draft', { queue: ChatRequestQueueKind.Queued });
		assert.deepStrictEqual({ sent, queued }, { sent: undefined, queued: undefined });
	});

	test('re-lays out embedded editors when chat item padding changes', () => {
		const rendererOptions: IChatListItemRendererOptions[] = [];
		let layouts = 0;
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			bodyDimension: { width: 800, height: 600 },
			listWidget: {
				updateRendererOptions: (options: IChatListItemRendererOptions) => rendererOptions.push(options),
			},
			_layoutListForInputHeight: () => layouts++,
		});

		widget.setContentHorizontalPadding(88);

		assert.deepStrictEqual({ rendererOptions, layouts }, {
			rendererOptions: [{ contentHorizontalPadding: 88 }],
			layouts: 1,
		});
	});

	test('captures and restores transcript scroll state', () => {
		const anchor: IChatScrollAnchor = { requestId: 'request_1', kind: 'response', offset: 40 };
		const removed: IChatScrollAnchor = { requestId: 'request_removed', kind: 'request', offset: 0 };
		const revealed: IChatScrollAnchor[] = [];
		const listWidget = {
			scrollTop: 200,
			scrollHeight: 1000,
			renderHeight: 300,
			get isScrolledToBottom() {
				return this.scrollTop + this.renderHeight >= this.scrollHeight - 2;
			},
			scrollToEnd() {
				this.scrollTop = this.scrollHeight - this.renderHeight;
			},
			getScrollAnchor: () => anchor,
			revealScrollAnchor(target: IChatScrollAnchor) {
				revealed.push(target);
				if (target.requestId !== anchor.requestId) {
					return false;
				}
				this.scrollTop = 640;
				return true;
			},
		};
		const widget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), { listWidget });

		const scrolledUp = widget.getViewState();
		widget.restoreViewState({ scrollTop: 350, isAtBottom: false, scrollAnchor: anchor });
		const anchoredScrollTop = listWidget.scrollTop;
		widget.restoreViewState({ scrollTop: 350, isAtBottom: false, scrollAnchor: removed });
		const removedAnchorScrollTop = listWidget.scrollTop;
		widget.restoreViewState({ scrollTop: 450 });
		const legacyScrollTop = listWidget.scrollTop;
		widget.restoreViewState({ scrollTop: 200, isAtBottom: true });

		assert.deepStrictEqual({
			scrolledUp,
			anchoredScrollTop,
			removedAnchorScrollTop,
			legacyScrollTop,
			atBottom: widget.getViewState(),
			revealed,
		}, {
			scrolledUp: { scrollTop: 200, isAtBottom: false, scrollAnchor: anchor },
			anchoredScrollTop: 640,
			removedAnchorScrollTop: 350,
			legacyScrollTop: 450,
			atBottom: { scrollTop: 700, isAtBottom: true, scrollAnchor: undefined },
			revealed: [anchor, removed],
		});
	});

	test('prompt timeline width follows explicit widget layout', () => {
		const onDidLayout = new Emitter<{ width: number; height: number }>();
		const host = document.createElement('div');
		Object.defineProperty(host, 'clientWidth', { value: 320 });
		const widths: number[] = [];
		const observation = observePromptTimelineHostWidth(
			{ onDidLayout: onDidLayout.event },
			host,
			{ setHostWidth: width => widths.push(width) },
		);

		onDidLayout.fire({ width: 480, height: 600 });
		observation.dispose();
		onDidLayout.fire({ width: 640, height: 600 });
		onDidLayout.dispose();
		assert.deepStrictEqual(widths, [320, 480]);
	});
});

suite('ChatWidget - acceptInput submission', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createSession(resource: URI) {
		const hasActiveRequest = observableValue('hasActiveRequest', false);
		const requestInProgress = observableValue('requestInProgress', false);
		const requestNeedsInput = observableValue<IChatRequestNeedsInputInfo | undefined>('requestNeedsInput', undefined);
		const isInputBlocked = observableValue('isInputBlocked', false);
		const inputModel = mockObject<IChatModel['inputModel']>()();
		const model = upcastPartial<IChatModel>({
			sessionResource: resource,
			onDidDispose: store.add(new Emitter<void>()).event,
			hasActiveRequest,
			requestInProgress,
			requestNeedsInput,
			isInputBlocked,
			inputModel: upcastPartial<IChatModel['inputModel']>({ setState: inputModel.setState }),
			getRequests: () => [upcastPartial<IChatRequestModel>({ id: 'existing-request' })],
			getPendingRequests: () => [],
		});
		const viewModel = upcastPartial<ChatViewModel>({ model, sessionResource: resource, getItems: () => [] });
		store.add(toDisposable(() => clearChatMarks(resource)));
		return { model, viewModel, isInputBlocked, inputModel, hasActiveRequest, requestInProgress, requestNeedsInput };
	}

	function createSubmissionWidget(createInteraction?: (options: IChatUserInteractionOptions) => ChatUserInteraction, inputText = 'Test and fix the app') {
		const original = createSession(URI.parse('agent-host-copilot:/existing-a'));
		const widgetStore = store.add(new DisposableStore());
		const onDidChangeViewModel = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const onDidAcceptRequest = store.add(new Emitter<IChatWidgetRequestAcceptedEvent>());
		const acceptedRequests: URI[] = [];
		store.add(onDidAcceptRequest.event(({ sessionResource }) => acceptedRequests.push(sessionResource)));
		const attachments = new ChatRequestVariableSet();
		const contribs: IChatWidget['contribs'][number][] = [];
		const parts: IParsedChatRequest['parts'][number][] = [];
		const parsedInput = { text: inputText, parts } satisfies IParsedChatRequest;
		const policyRequiresAgentHost = observableValue('policyRequiresAgentHost', false);
		const contextKeyService = store.add(new MockContextKeyService());
		const pasteController = mockObject<CopyPasteController>()();
		pasteController.finishedPaste.resolves(true);
		const editor = mockObject<ChatInputPart['inputEditor']>()();
		editor.getContribution.returns(pasteController);
		const input = mockObject<ChatInputPart>()({
			inputEditor: upcastPartial<ChatInputPart['inputEditor']>({ getValue: () => parsedInput.text, getContribution: editor.getContribution }),
			inputUri: URI.parse('vscode-chat-input:composer'),
			boundSessionResource: original.model.sessionResource,
			getPromptText: () => parsedInput.text,
			inlineAttachments: undefined,
			currentModeKind: ChatModeKind.Ask,
			currentModeInfo: upcastPartial<ChatInputPart['currentModeInfo']>({ kind: ChatModeKind.Ask, isBuiltin: true }),
			currentLanguageModel: undefined,
			hasPendingProgrammaticModelSelection: false,
			isManagedSettingsRefreshBlocked: false,
			generating: undefined,
			attachmentModel: upcastPartial<IChatWidget['attachmentModel']>({ attachments: [] }),
			selectedToolsModel: upcastPartial<ChatInputPart['selectedToolsModel']>({
				entriesMap: observableValue('tools', ToolAndToolSetEnablementMap.fromEntries([])),
				userSelectedTools: observableValue('userSelectedTools', {}),
			}),
		});
		input.getAttachedContext.returns(attachments);
		input.getAttachedAndImplicitContext.returns(attachments);
		const editorService = mockObject<IEditorService>()();
		editorService.saveAll.resolves({ success: true, editors: [] });
		editorService.findEditors.returns([]);
		const chatService = mockObject<IChatService>()();
		const chatWidgetService = mockObject<IChatWidgetService>()();
		const chatSessionsService = mockObject<IChatSessionsService>()();
		const response = upcastPartial<IChatResponseModel>({
			requestId: 'submitted-request',
			session: original.model,
			onDidChange: store.add(new Emitter<ChatResponseModelChangeReason>()).event,
			response: upcastPartial<IChatResponseModel['response']>({ value: [] }),
			isComplete: true,
		});
		const sent: ChatSendResultSent = {
			kind: 'sent',
			data: upcastPartial<IChatSendRequestData>({
				responseCreatedPromise: Promise.resolve(response),
				responseCompletePromise: Promise.resolve(),
			}),
		};
		chatService.sendRequest.resolves(sent);
		const chatSubmitRequestHandlerService = mockObject<IChatSubmitRequestHandlerService>()();
		const customizationHarnessService = mockObject<ICustomizationHarnessService>()();
		chatSubmitRequestHandlerService.tryHandle.resolves({ outcome: ChatSubmitRequestOutcome.Continue });
		const chatAttachmentResolveService = mockObject<IChatAttachmentResolveService>()();
		chatAttachmentResolveService.resolveDirectoryImages.resolves([]);
		const parser = upcastPartial<ChatRequestParser>({
			parseChatRequest: () => parsedInput,
			parseChatRequestWithReferences: () => parsedInput,
		});
		const instantiationService = mockObject<IInstantiationService>()();
		instantiationService.createInstance.callsFake((ctor: typeof ChatUserInteraction | typeof ChatRequestParser, options?: IChatUserInteractionOptions) =>
			ctor === ChatUserInteraction ? (createInteraction?.(options!) ?? new ChatUserInteraction(options!, NullTelemetryService, new NullLogService(), {
				_serviceBrand: undefined,
				begin: () => ({ rendererId: 'test', interactionOrdinal: 1 }),
				report: () => { },
				flush: async () => ({ schemaVersion: 1, started: 0, completed: 0, failed: 0 }),
			}, upcastPartial<ILanguageModelsService>({ lookupLanguageModel: () => undefined }))) : parser);
		const viewOptions: IChatWidgetViewOptions = {};
		const configurationService = new TestConfigurationService();
		const inputPartDisposable = store.add(new MutableDisposable<ChatInputPart>());
		const widget = Object.create(ChatWidget.prototype) as ChatWidget;
		Object.defineProperties(widget, {
			_store: { value: widgetStore },
			_viewModel: { value: original.viewModel, writable: true },
			_location: { value: { location: ChatAgentLocation.Chat } },
			_onDidAcceptInput: { value: store.add(new Emitter<void>()) },
			_onDidAcceptRequest: { value: onDidAcceptRequest },
			_onDidSubmitAgent: { value: store.add(new Emitter<void>()) },
			onDidChangeViewModel: { value: onDidChangeViewModel.event },
			onDidHide: { value: Event.None },
			visible: { value: true, configurable: true },
			input: { value: input, configurable: true },
			inputPartDisposable: { value: inputPartDisposable },
			contribs: { value: contribs },
			parsedChatRequest: { value: parsedInput },
			requestParser: { value: parser },
			viewOptions: { value: viewOptions },
			configurationService: { value: configurationService },
			editorService: { value: editorService },
			chatService: { value: chatService },
			chatWidgetService: { value: chatWidgetService },
			chatSessionsService: { value: chatSessionsService },
			contextKeyService: { value: contextKeyService },
			policyRequiresAgentHost: { value: policyRequiresAgentHost },
			viewContext: { value: { viewId: 'workbench.panel.chat.view.copilot' }, configurable: true },
			chatSubmitRequestHandlerService: { value: chatSubmitRequestHandlerService },
			chatAttachmentResolveService: { value: chatAttachmentResolveService },
			customizationHarnessService: { value: customizationHarnessService },
			toolsService: { value: { toToolReferences: () => [] } },
			dialogService: { value: mockObject<IDialogService>()() },
			instantiationService: { value: instantiationService },
			chatTipService: { value: mockObject<IChatTipService>()() },
			chatPetService: { value: { unlockAchievement: () => { } } },
			chatAccessibilityService: { value: { acceptRequest: () => { }, acceptResponse: () => { } } },
			logService: { value: { debug: () => { } } },
			telemetryService: { value: NullTelemetryService },
			listWidget: { value: { domNode: dom.$('div'), setScrollLock: () => { }, updateRendererOptions: () => { }, rerender: () => { }, getTemplateDataForRequestId: () => undefined } },
			updateChatViewVisibility: { value: () => { } },
			_maybeStartGoalSummary: { value: () => { } },
		});
		const options: IChatAcceptInputOptions = { preserveInput: true };
		return { widget, widgetStore, viewOptions, options, original, input, inputPartDisposable, configurationService, editorService, chatService, chatWidgetService, chatSessionsService, chatSubmitRequestHandlerService, customizationHarnessService, parser, parts, parsedInput, pasteController, policyRequiresAgentHost, contextKeyService, attachments, contribs, response, sent, acceptedRequests };
	}

	for (const customHandler of [false, true]) {
		test(`waits for pasted text and attachments before ${customHandler ? 'calling a custom submit handler' : 'sending the draft'}`, async () => {
			const fixture = createSubmissionWidget(undefined, 'Explain ');
			const paste = new DeferredPromise<boolean>();
			fixture.pasteController.finishedPaste.returns(paste.p);
			const submissions: { text: string; attachments: readonly string[] }[] = [];
			if (customHandler) {
				fixture.viewOptions.submitHandler = async (text, _mode, attachments) => {
					submissions.push({ text, attachments: attachments?.map(entry => entry.id) ?? [] });
					return true;
				};
			}

			const sending = fixture.widget.acceptInput();
			await timeout(0);
			const pending = {
				waitingForPaste: fixture.pasteController.finishedPaste.calledOnce,
				requests: fixture.chatService.sendRequest.callCount,
				accepted: fixture.input.acceptInput.callCount,
				handled: submissions.length,
			};
			fixture.parsedInput.text = 'Explain pasted text';
			fixture.attachments.add({ kind: 'file', id: 'pasted-file', name: 'file.ts', value: URI.file('/workspace/file.ts') });
			await paste.complete(true);
			await sending;
			for (const call of fixture.chatService.sendRequest.getCalls()) {
				const options: IChatSendRequestOptions = call.args[2];
				submissions.push({ text: call.args[1], attachments: options.attachedContext?.map(entry => entry.id) ?? [] });
			}

			assert.deepStrictEqual({ pending, submissions }, {
				pending: { waitingForPaste: true, requests: 0, accepted: 0, handled: 0 },
				submissions: [{ text: 'Explain pasted text', attachments: ['pasted-file'] }],
			});
		});
	}

	test('preserved-input submissions do not wait for a paste into the unrelated draft', async () => {
		const fixture = createSubmissionWidget();
		const paste = new DeferredPromise<boolean>();
		fixture.pasteController.finishedPaste.returns(paste.p);
		try {
			await fixture.widget.acceptInput('Background continuation', fixture.options);
			assert.deepStrictEqual({
				waited: fixture.pasteController.finishedPaste.called,
				message: fixture.chatService.sendRequest.firstCall.args[1],
			}, { waited: false, message: 'Background continuation' });
		} finally {
			await paste.complete(true);
		}
	});

	test('an optimistic submission is acknowledged once sent, while a queued one keeps its draft until it settles', async () => {
		// A queued submission may run where it reports no outcome, such as in an agent host.
		const events: string[] = [];
		const run = async (name: string, queuedOutcome?: (fixture: ReturnType<typeof createSubmissionWidget>) => ChatSendResult) => {
			const fixture = createSubmissionWidget(undefined, '/fork prompt');
			const queued = new DeferredPromise<ChatSendResult>();
			fixture.chatService.sendRequest.resolves(queuedOutcome ? { kind: 'queued', deferred: queued.p } : fixture.sent);
			Object.defineProperties(fixture.widget, {
				_captureOptimisticInput: { value: () => ({ sessionResource: fixture.original.model.sessionResource, progressLabel: 'Forking', acknowledge: () => { }, complete: () => { }, dispose: () => events.push(`${name}: release draft`) }) },
				_trackOptimisticInput: { value: () => { events.push(`${name}: acknowledge`); return toDisposable(() => events.push(`${name}: end progress`)); } },
			});
			const sending = fixture.widget.acceptInput();
			if (queuedOutcome) {
				await timeout(0);
				events.push(`${name}: dispatched`);
				await queued.complete(queuedOutcome(fixture));
			}
			await sending;
			await timeout(0);
		};

		await run('sent');
		await run('queued, then dropped', () => ({ kind: 'rejected', reason: 'removed from the queue' }));
		await run('queued, then sent', fixture => fixture.sent);

		assert.deepStrictEqual(events, [
			'sent: acknowledge', 'sent: release draft', 'sent: end progress',
			'queued, then dropped: dispatched', 'queued, then dropped: release draft',
			'queued, then sent: dispatched', 'queued, then sent: release draft',
		]);
	});

	for (const phase of ['save', 'attachments'] as const) {
		test(`validates the captured user input immediately before dispatch after ${phase}`, async () => {
			const fixture = createSubmissionWidget(undefined, 'Original input');
			const entered = new DeferredPromise<void>();
			const released = new DeferredPromise<void>();
			const wait = async () => { entered.complete(); await released.p; };
			if (phase === 'save') {
				fixture.editorService.saveAll.callsFake(async () => {
					await wait();
					return { success: true, editors: [] };
				});
			} else {
				Object.defineProperty(fixture.widget, '_resolveDirectoryImageAttachments', { value: async () => { await wait(); return []; } });
			}
			const validated: string[] = [];
			let scheduling = false;
			fixture.viewOptions.validateInput = query => {
				validated.push(query);
				if (scheduling) {
					throw new Error('Scheduling handoff is pending');
				}
			};
			const sending = fixture.widget.acceptInput();
			const rejected = assert.rejects(sending, /Scheduling handoff is pending/);
			await entered.p;
			scheduling = true;
			fixture.parsedInput.text = 'Scheduled input';
			released.complete();
			await rejected;
			assert.deepStrictEqual({
				validated, sent: fixture.chatService.sendRequest.callCount,
				accepted: fixture.input.acceptInput.callCount, input: fixture.parsedInput.text,
			}, { validated: ['Original input'], sent: 0, accepted: 0, input: 'Scheduled input' });
		});
	}

	test('does not send an incomplete draft when paste fails', async () => {
		const fixture = createSubmissionWidget();
		fixture.pasteController.finishedPaste.rejects(new Error('Paste failed'));

		await assert.rejects(fixture.widget.acceptInput(), /Paste failed/);
		assert.deepStrictEqual({
			requests: fixture.chatService.sendRequest.callCount,
			accepted: fixture.input.acceptInput.callCount,
		}, { requests: 0, accepted: 0 });
	});

	for (const phase of ['provide', 'resolve'] as const) {
		test(`does not send when editing the same composer cancels paste during ${phase}`, async () => {
			const fixture = createSubmissionWidget();
			await withAsyncTestCodeEditor('Explain ', {}, async (editor, _viewModel, instantiationService) => {
				instantiationService.stub(createDecorator<{ add(): () => void }>('IEditorCancelService'), { add: () => () => { } });
				instantiationService.stub(IActionWidgetService, {});
				instantiationService.stub(IQuickInputService, {});
				instantiationService.stub(IProgressService, {});
				const bulkEditService = mockObject<IBulkEditService>()();
				bulkEditService.apply.resolves({ isApplied: true, ariaSummary: '' });
				instantiationService.stub(IBulkEditService, { apply: bulkEditService.apply });
				const controller = store.add(editor.registerAndInstantiateContribution(CopyPasteController.ID, CopyPasteController));
				Object.defineProperty(fixture.input, 'inputEditor', { value: editor });
				fixture.input.getPromptText = () => editor.getValue();

				const entered = new DeferredPromise<void>();
				const finish = new DeferredPromise<void>();
				const kind = new HierarchicalKind('chat.attach.image');
				const provider: DocumentPasteEditProvider = {
					copyMimeTypes: [],
					pasteMimeTypes: ['image/png'],
					providedPasteEditKinds: [kind],
					async provideDocumentPasteEdits(_model, _ranges, _dataTransfer, _context, token) {
						if (phase === 'provide') {
							entered.complete();
							await finish.p;
						}
						if (token.isCancellationRequested) {
							return undefined;
						}
						return { edits: [{ title: 'Image', insertText: '', kind }], dispose: () => { } };
					},
					async resolveDocumentPasteEdit(edit) {
						entered.complete();
						await finish.p;
						return edit;
					},
				};
				const dataTransfer = new VSDataTransfer();
				dataTransfer.append('image/png', createStringDataTransferItem('image'));
				// The test editor has no clipboard view, so start the inline paste directly.
				// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers
				controller['doPasteInline']([provider], editor.getSelections(), dataTransfer, undefined, undefined);
				await entered.p;
				const sending = assert.rejects(fixture.widget.acceptInput(), CancellationError);
				editor.getModel().setValue('Changed draft');
				await finish.complete();
				await sending;

				assert.deepStrictEqual({
					draft: editor.getValue(),
					requests: fixture.chatService.sendRequest.callCount,
					accepted: fixture.input.acceptInput.callCount,
					applied: bulkEditService.apply.callCount,
				}, { draft: 'Changed draft', requests: 0, accepted: 0, applied: 0 });
			});
		});
	}

	for (const change of ['session', 'input', 'blocked', 'dispose'] as const) {
		test(`does not submit after ${change} changes while waiting for paste`, async () => {
			const fixture = createSubmissionWidget();
			const paste = new DeferredPromise<boolean>();
			fixture.pasteController.finishedPaste.returns(paste.p);
			const sending = fixture.widget.acceptInput();
			const settled = change === 'blocked'
				? sending
				: assert.rejects(sending, CancellationError);
			switch (change) {
				case 'session':
					Object.defineProperty(fixture.widget, '_viewModel', { value: createSession(URI.parse('test:/other-session')).viewModel });
					break;
				case 'input':
					Object.defineProperty(fixture.widget, 'input', { value: upcastPartial<ChatInputPart>({}) });
					break;
				case 'blocked':
					fixture.original.isInputBlocked.set(true, undefined);
					break;
				case 'dispose':
					fixture.widgetStore.dispose();
					break;
			}
			await paste.complete(true);
			await settled;

			assert.deepStrictEqual({
				requests: fixture.chatService.sendRequest.callCount,
				accepted: fixture.input.acceptInput.callCount,
			}, { requests: 0, accepted: 0 });
		});
	}

	for (const change of ['session', 'dispose', 'hide', 'input', 'text', 'attachments'] as const) {
		for (const handled of [false, true]) {
			test(`a submission a submit handler holds is neither sent nor cleared after its ${change} changes (${handled ? 'handled' : 'not handled'})`, async () => {
				const fixture = createSubmissionWidget();
				const held = new DeferredPromise<IChatSubmitRequestResult>();
				fixture.chatSubmitRequestHandlerService.tryHandle.returns(held.p);
				const sending = fixture.widget.acceptInput();
				await timeout(0);
				const asked = fixture.chatSubmitRequestHandlerService.tryHandle.callCount;
				switch (change) {
					case 'session':
						Object.defineProperty(fixture.widget, '_viewModel', { value: createSession(URI.parse('agent-host-copilot:/other-session')).viewModel });
						break;
					case 'dispose':
						fixture.widgetStore.dispose();
						break;
					case 'hide':
						Object.defineProperty(fixture.widget, 'visible', { value: false });
						break;
					case 'input':
						Object.defineProperty(fixture.widget, 'input', { value: upcastPartial<ChatInputPart>({}) });
						break;
					case 'text':
						fixture.parsedInput.text = 'Edited while held';
						break;
					case 'attachments':
						fixture.attachments.add({ kind: 'file', id: 'added-while-held', name: 'file.ts', value: URI.file('/workspace/file.ts') });
						break;
				}
				await held.complete({ outcome: handled ? ChatSubmitRequestOutcome.Handled : ChatSubmitRequestOutcome.Continue, held: true });
				await sending;

				assert.deepStrictEqual({
					asked,
					requests: fixture.chatService.sendRequest.callCount,
					accepted: fixture.input.acceptInput.callCount,
					inputCleared: fixture.input.setValue.callCount,
				}, { asked: 1, requests: 0, accepted: 0, inputCleared: 0 });
			});
		}
	}

	test('a submission while a submit handler holds another is not sent, and the held one is sent once', async () => {
		const fixture = createSubmissionWidget();
		const held = new DeferredPromise<IChatSubmitRequestResult>();
		fixture.chatSubmitRequestHandlerService.tryHandle.returns(held.p);
		const first = fixture.widget.acceptInput();
		await timeout(0);
		await fixture.widget.acceptInput();
		const whileHeld = { asked: fixture.chatSubmitRequestHandlerService.tryHandle.callCount, requests: fixture.chatService.sendRequest.callCount, inputCleared: fixture.input.setValue.callCount };
		await held.complete({ outcome: ChatSubmitRequestOutcome.Continue, held: true });
		await first;

		assert.deepStrictEqual({ whileHeld, requests: fixture.chatService.sendRequest.callCount }, { whileHeld: { asked: 1, requests: 0, inputCleared: 0 }, requests: 1 });
	});

	test('text edited and submitted again while a submit handler holds the draft is kept, and sent once when submitted after', async () => {
		const fixture = createSubmissionWidget();
		const held = new DeferredPromise<IChatSubmitRequestResult>();
		fixture.chatSubmitRequestHandlerService.tryHandle.returns(held.p);
		const first = fixture.widget.acceptInput();
		await timeout(0);
		fixture.parsedInput.text = 'Edited while held';
		await fixture.widget.acceptInput();
		await held.complete({ outcome: ChatSubmitRequestOutcome.Continue, held: true });
		await first;
		const afterHold = { requests: fixture.chatService.sendRequest.callCount, inputCleared: fixture.input.setValue.callCount };
		fixture.chatSubmitRequestHandlerService.tryHandle.resolves({ outcome: ChatSubmitRequestOutcome.Continue });
		await fixture.widget.acceptInput();

		assert.deepStrictEqual({ afterHold, sent: fixture.chatService.sendRequest.getCalls().map(call => call.args[1]) }, { afterHold: { requests: 0, inputCleared: 0 }, sent: ['Edited while held'] });
	});

	test('a submission a submit handler cancels is neither sent nor cleared', async () => {
		const fixture = createSubmissionWidget();
		fixture.chatSubmitRequestHandlerService.tryHandle.resolves({ outcome: ChatSubmitRequestOutcome.Cancelled });
		await fixture.widget.acceptInput();

		assert.deepStrictEqual({ requests: fixture.chatService.sendRequest.callCount, inputCleared: fixture.input.setValue.callCount }, { requests: 0, inputCleared: 0 });
	});

	test('a submission a submit handler answers without holding it is sent as it answers, without checking what changed meanwhile', async () => {
		const fixture = createSubmissionWidget();
		const answer = new DeferredPromise<IChatSubmitRequestResult>();
		fixture.chatSubmitRequestHandlerService.tryHandle.returns(answer.p);
		const sending = fixture.widget.acceptInput();
		await timeout(0);
		fixture.attachments.add({ kind: 'file', id: 'added-meanwhile', name: 'file.ts', value: URI.file('/workspace/file.ts') });
		await answer.complete({ outcome: ChatSubmitRequestOutcome.Continue });
		await sending;

		assert.deepStrictEqual({ requests: fixture.chatService.sendRequest.callCount }, { requests: 1 });
	});

	for (const scenario of ['latest', 'unchanged', 'fallback', 'older', 'queued', 'rejected', 'composer configuration changed', 'composer model switched back'] as const) {
		test(`inline edit model selection on resubmit (${scenario})`, async () => {
			const fixture = createSubmissionWidget();
			await fixture.configurationService.setUserConfiguration('chat.editRequests', 'inline');
			const mainModelId = 'agent-host-copilot:gpt-5.6-sol-fast';
			const editedModelId = 'agent-host-copilot:claude-haiku-5.5';
			const mainConfiguration = { thinkingLevel: 'medium', contextSize: 272000 };
			const editedConfiguration = { thinkingLevel: 'high', contextSize: 1000000 };
			const keepsEditedModel = scenario === 'latest' || scenario === 'older';
			const expectedComposerConfiguration = scenario === 'composer configuration changed' ? { ...mainConfiguration, thinkingLevel: 'low' } : mainConfiguration;
			const mainModeInfo: ChatInputPart['currentModeInfo'] = {
				kind: ChatModeKind.Ask,
				isBuiltin: true,
				modeInstructions: undefined,
				telemetryModeId: 'ask',
				applyCodeBlockSuggestionId: undefined,
			};
			const editedModeInfo: ChatInputPart['currentModeInfo'] = {
				kind: ChatModeKind.Agent,
				isBuiltin: false,
				modeInstructions: { uri: URI.file('/agents/edited.agent.md'), name: 'Edited Agent', content: 'Edited instructions', toolReferences: [] },
				telemetryModeId: 'custom',
				applyCodeBlockSuggestionId: undefined,
				permissionLevel: ChatPermissionLevel.Assisted,
			};
			const mainMode = constObservable(upcastPartial<IChatMode>({ id: 'ask' }));
			const editedMode = constObservable(upcastPartial<IChatMode>({ id: 'edited-agent', agents: constObservable(['edited-subagent']) }));
			const editedTools = { editedTool: true, otherTool: false };
			let composerModelId = mainModelId;
			let composerModelSelectionRevision = 0;
			const intendedModel = (): IIntendedModelSelection => ({ modelId: composerModelId, reason: ModelSelectionReason.UserSelection });
			Object.defineProperties(fixture.input, {
				currentLanguageModel: { get: () => composerModelId },
				currentModeInfo: { value: mainModeInfo },
				currentModeObs: { value: mainMode },
			});
			fixture.input.getModelConfiguration.returns(mainConfiguration);
			fixture.input.switchModelByIdentifier.callsFake((id, _storeSelection, _userAction, configuration) => {
				composerModelId = id;
				fixture.input.getModelConfiguration.withArgs(id).returns(configuration);
				return true;
			});
			fixture.inputPartDisposable.value = upcastPartial<ChatInputPart>({
				get currentLanguageModel() { return composerModelId; },
				get modelSelectionRevision() { return composerModelSelectionRevision; },
				dnd: upcastPartial<ChatInputPart['dnd']>({ setDisabledOverlay: () => { } }),
				clearToolConfirmationCarousel: fixture.input.clearToolConfirmationCarousel,
				toggleChatInputOverlay: fixture.input.toggleChatInputOverlay,
				setEditing: fixture.input.setEditing,
				switchModelByIdentifier: fixture.input.switchModelByIdentifier,
				setCurrentLanguageModel: fixture.input.setCurrentLanguageModel,
				requestModelByIdentifier: fixture.input.requestModelByIdentifier,
				setChatMode: fixture.input.setChatMode,
				setPermissionLevel: fixture.input.setPermissionLevel,
				focus: fixture.input.focus,
				dispose: () => { },
			});
			Object.defineProperty(fixture.original.model.inputModel, 'intendedModel', { get: intendedModel });
			Object.defineProperty(fixture.original.model, 'setCheckpoint', { value: () => { } });
			if (scenario === 'older') {
				Object.defineProperty(fixture.original.model, 'getRequests', {
					value: () => [
						upcastPartial<IChatRequestModel>({ id: 'existing-request' }),
						upcastPartial<IChatRequestModel>({ id: 'latest-request' }),
					]
				});
			}
			if (scenario === 'rejected') {
				fixture.chatService.sendRequest.onFirstCall().resolves({ kind: 'rejected', reason: 'test rejection' });
			}

			const inlineInput = store.add(new MutableDisposable<ChatInputPart>());
			inlineInput.value = upcastPartial<ChatInputPart>({
				inputEditor: fixture.input.inputEditor,
				getAttachedContext: fixture.input.getAttachedContext,
				getAttachedAndImplicitContext: fixture.input.getAttachedAndImplicitContext,
				currentLanguageModel: editedModelId,
				hasUserSelectedModel: scenario !== 'fallback',
				getModelConfiguration: () => editedConfiguration,
				currentModeKind: ChatModeKind.Agent,
				currentModeInfo: editedModeInfo,
				currentModeObs: editedMode,
				selectedToolsModel: upcastPartial<ChatInputPart['selectedToolsModel']>({
					userSelectedTools: constObservable(editedTools),
				}),
				getPromptText: () => 'Edited request',
				dispose: () => { },
			});
			let editing: IChatRequestViewModel | undefined = upcastPartial<IChatRequestViewModel>({
				id: scenario === 'queued' ? 'queued-request' : 'existing-request',
				modelId: scenario === 'unchanged' ? editedModelId : mainModelId,
				pendingKind: scenario === 'queued' ? ChatRequestQueueKind.Queued : undefined,
			});
			Object.defineProperties(fixture.original.viewModel, {
				editing: { get: () => editing },
				setEditing: { value: (request: IChatRequestViewModel | undefined) => { editing = request; } },
			});
			Object.defineProperties(fixture.widget, {
				input: { get: () => editing ? inlineInput.value! : fixture.input },
				inputContainer: { value: dom.$('div'), writable: true },
				inlineInputPartDisposable: { value: inlineInput },
				inlinePasteTargetRegistration: { value: store.add(new MutableDisposable()) },
				_editingAutoScrollHold: { value: store.add(new MutableDisposable()) },
				_editingDisposables: { value: store.add(new MutableDisposable()) },
				_onDidChangeActiveInputEditor: { value: store.add(new Emitter<void>()) },
				onDidChangeItems: { value: () => { } },
				_lockedAgent: { value: { id: 'agent-host-copilot', agentHostProviderId: 'copilot' } },
				_attachmentCapabilities: { value: {} },
				_viewModelObs: { value: constObservable(fixture.original.viewModel) },
				_requestToolsWidget: { value: constObservable(fixture.widget) },
				_requestToolsSources: { value: new WeakMap() },
			});

			if (scenario === 'composer configuration changed' || scenario === 'composer model switched back') {
				const sendStarted = new DeferredPromise<void>();
				const sendResult = new DeferredPromise<ChatSendResult>();
				fixture.chatService.sendRequest.onFirstCall().callsFake(() => {
					void sendStarted.complete();
					return sendResult.p;
				});
				const resubmitting = fixture.widget.acceptInput();
				await sendStarted.p;
				if (scenario === 'composer configuration changed') {
					fixture.input.getModelConfiguration.withArgs(mainModelId).returns(expectedComposerConfiguration);
					composerModelSelectionRevision++;
				} else {
					for (const modelId of [editedModelId, mainModelId]) {
						composerModelId = modelId;
						composerModelSelectionRevision++;
					}
				}
				await sendResult.complete(fixture.sent);
				await resubmitting;
			} else {
				await fixture.widget.acceptInput();
			}
			await fixture.widget.acceptInput('Follow up', { preserveInput: true });

			const requests = fixture.chatService.sendRequest.getCalls().map(call => {
				const options: IChatSendRequestOptions = call.args[2];
				return {
					input: call.args[1],
					model: options.userSelectedModelId,
					configuration: options.userSelectedModelConfiguration,
					mode: options.parserContext?.mode,
					modeInfo: options.modeInfo,
					tools: options.userSelectedTools?.get(),
					instructions: options.instructionContext,
				};
			});
			assert.deepStrictEqual({
				requests,
				mainSelection: fixture.widget.getSelectedModelRequestOptions(),
				mainMode: fixture.widget.input.currentModeInfo,
				intendedModel: fixture.original.model.inputModel.intendedModel,
				modelSwitches: fixture.input.switchModelByIdentifier.getCalls().map(call => call.args),
				otherPickerWrites: [
					fixture.input.setCurrentLanguageModel.callCount,
					fixture.input.requestModelByIdentifier.callCount,
					fixture.input.setChatMode.callCount,
					fixture.input.setPermissionLevel.callCount,
				],
			}, {
				requests: [{
					input: 'Edited request',
					model: editedModelId,
					configuration: editedConfiguration,
					mode: ChatModeKind.Agent,
					modeInfo: editedModeInfo,
					tools: editedTools,
					instructions: { modeKind: ChatModeKind.Agent, enabledTools: editedTools, enabledSubAgents: ['edited-subagent'] },
				}, {
					input: 'Follow up',
					model: keepsEditedModel ? editedModelId : mainModelId,
					configuration: keepsEditedModel ? editedConfiguration : expectedComposerConfiguration,
					mode: ChatModeKind.Ask,
					modeInfo: mainModeInfo,
					tools: {},
					instructions: { modeKind: ChatModeKind.Ask, enabledTools: undefined, enabledSubAgents: undefined },
				}],
				mainSelection: {
					userSelectedModelId: keepsEditedModel ? editedModelId : mainModelId,
					userSelectedModelConfiguration: keepsEditedModel ? editedConfiguration : expectedComposerConfiguration,
				},
				mainMode: mainModeInfo,
				intendedModel: { modelId: keepsEditedModel ? editedModelId : mainModelId, reason: ModelSelectionReason.UserSelection },
				modelSwitches: keepsEditedModel ? [[editedModelId, false, true, editedConfiguration]] : [],
				otherPickerWrites: [0, 0, 0, 0],
			});
		});
	}

	test('a slash command VS Code runs itself is not the input\'s submit, so its takes wait for the next one', async () => {
		const fixture = createSubmissionWidget(undefined, '/models');
		const drafts = store.add(new ChatSuggestedRequestService());
		const draft = { id: 'd1', session: fixture.original.model.sessionResource, text: 'Run tests', label: 'Suggested', createdAt: 0, requestMetadata: { source: 'suggestion' } };
		drafts.setSuggestedRequest(draft);
		drafts.takeForEditing(draft.id);
		Object.defineProperty(fixture.widget, 'suggestedRequests', { value: drafts });
		fixture.parts.push(new ChatRequestSlashCommandPart(new OffsetRange(0, 7), new Range(1, 1, 1, 8), { command: 'models', detail: 'Open models', locations: [ChatAgentLocation.Chat] }));
		await fixture.widget.acceptInput();
		fixture.parts.length = 0;
		fixture.parsedInput.text = 'Run the tests';
		await fixture.widget.acceptInput();
		assert.deepStrictEqual(fixture.chatService.sendRequest.getCalls().map(({ args: [, text, options] }) => [text, options?.fromInput, options?.metadata]), [['/models', false, undefined], ['Run the tests', true, draft.requestMetadata]]);
	});

	test('a steer the input no longer holds by the time it sends drops out of the send, not the send', async () => {
		const fixture = createSubmissionWidget(undefined, 'Run tests now');
		const drafts = store.add(new ChatSuggestedRequestService());
		const draft = { id: 'd1', session: fixture.original.model.sessionResource, text: 'Run tests', label: 'Suggested', createdAt: 0, requestMetadata: { source: 'suggestion' } };
		drafts.setSuggestedRequest(draft);
		drafts.takeForEditing(draft.id);
		Object.defineProperty(fixture.widget, 'suggestedRequests', { value: drafts });
		// Next Action Prediction turns off while a handler holds the submission.
		fixture.chatSubmitRequestHandlerService.tryHandle.callsFake(async () => {
			drafts.resolveSuggestedRequest(draft.id, 'expired', { reason: 'withdrawn' });
			return { outcome: ChatSubmitRequestOutcome.Continue };
		});
		await fixture.widget.acceptInput();
		assert.deepStrictEqual(fixture.chatService.sendRequest.getCalls().map(({ args: [, text, options] }) => [text, options?.metadata]), [['Run tests now', undefined]]);
	});

	test('invoking a Unicode prompt attaches its original file URI', async () => {
		// allow-any-unicode-next-line
		const name = '龩胤𬭳獫㰜〒６0D狛龫龨截茎疄盷㓝㏄ΩFe佨勵)エ㈱㑺惊龬㈨γ8傐𬨎';
		const input = `/${name}`;
		const uri = URI.file(`/workspace/.github/prompts/${name}.prompt.md`);
		const fixture = createSubmissionWidget(undefined, input);
		fixture.parts.push(new ChatRequestSlashPromptPart(new OffsetRange(0, input.length), new Range(1, 1, 1, input.length + 1), name));
		fixture.customizationHarnessService.resolvePromptSlashCommand.resolves({
			name,
			uri,
			type: PromptsType.prompt,
			storage: PromptsStorage.local,
			userInvocable: true,
			parsedPromptFile: new PromptFileParser().parse(uri, 'Unicode prompt content'),
		});

		await fixture.widget.acceptInput();

		const requestOptions: IChatSendRequestOptions | undefined = fixture.chatService.sendRequest.firstCall.args[2];
		assert.deepStrictEqual({
			resolvedName: fixture.customizationHarnessService.resolvePromptSlashCommand.firstCall.args[0],
			attachments: requestOptions?.attachedContext?.map(attachment => ({
				kind: attachment.kind,
				uri: URI.isUri(attachment.value) ? attachment.value.toString() : undefined,
			})),
		}, {
			resolvedName: name,
			attachments: [{ kind: 'promptFile', uri: uri.toString() }],
		});
	});

	for (const kind of ['sent', 'queued', 'rejected'] as const) {
		test(`reports ${kind} acceptance from the originating widget chat even if its model changes`, async () => {
			const fixture = createSubmissionWidget();
			const sendResult = new DeferredPromise<ChatSendResult>();
			const queued = new DeferredPromise<ChatSendResult>();
			fixture.chatService.sendRequest.returns(sendResult.p);
			const submitting = fixture.widget.acceptInput('Follow up');
			await timeout(0);
			Object.defineProperty(fixture.widget, '_viewModel', { value: createSession(URI.parse('agent-host-copilot:/other')).viewModel });
			await sendResult.complete(kind === 'sent' ? fixture.sent
				: kind === 'queued' ? { kind, deferred: queued.p } : { kind, reason: 'Rejected' });
			await timeout(0);
			assert.deepStrictEqual(fixture.acceptedRequests, kind === 'rejected' ? [] : [fixture.original.model.sessionResource]);
			if (kind === 'queued') {
				await queued.complete(fixture.sent);
			}
			await submitting;
		});
	}

	test('does not report preserved-input background requests as user submissions', async () => {
		const fixture = createSubmissionWidget();
		await fixture.widget.acceptInput('Background continuation', { preserveInput: true });
		assert.deepStrictEqual(fixture.acceptedRequests, []);
	});

	test('a suggested row cannot overwrite the composer and its provenance is confined to the accepted request', async () => {
		const fixture = createSubmissionWidget(undefined, 'My unsent message');
		const drafts = store.add(new ChatSuggestedRequestService());
		const draft = { id: 'd1', session: fixture.original.model.sessionResource, text: 'Run tests', label: 'Suggested', createdAt: 0, requestMetadata: { source: 'suggestion' } };
		drafts.setSuggestedRequest(draft);
		const resolved: string[] = [];
		store.add(drafts.onDidResolveSuggestedRequest(r => resolved.push(`${r.draft.id}:${r.outcome}`)));
		Object.defineProperty(fixture.widget, 'suggestedRequests', { value: drafts });
		fixture.widget.takeSuggestedRequestIntoInput(draft.id);
		const options = { suggestedRequestId: draft.id, queue: ChatRequestQueueKind.Queued, preserveInput: true };
		fixture.original.isInputBlocked.set(true, undefined);
		await fixture.widget.acceptInput(draft.text, options);
		fixture.original.isInputBlocked.set(false, undefined);
		fixture.chatService.sendRequest.onFirstCall().resolves({ kind: 'rejected', reason: 'Busy' });
		await fixture.widget.acceptInput(draft.text, options);
		await fixture.widget.acceptInput('Unrelated', { preserveInput: true });
		await fixture.widget.acceptInput(draft.text, options);
		assert.deepStrictEqual({
			edits: fixture.input.setValue.callCount,
			pending: drafts.getSuggestedRequest(draft.id)?.id,
			resolved,
			requests: fixture.chatService.sendRequest.getCalls().map(({ args: [, text, send] }) => [text, send.metadata]),
			acceptedInputs: fixture.input.acceptInput.getCalls().map(call => call.args),
		}, {
			edits: 0,
			// The rejected send keeps the draft; the accepted one resolves it as what it was sent as.
			pending: undefined,
			resolved: [`${draft.id}:queued`],
			requests: [[draft.text, draft.requestMetadata], ['Unrelated', undefined], [draft.text, draft.requestMetadata]],
			acceptedInputs: [[false, undefined, true], [false, undefined, true]],
		});
	});

	test('a rejected edit keeps its draft, and so does replacing the composer, until the next send', async () => {
		const fixture = createSubmissionWidget(undefined, '');
		const drafts = store.add(new ChatSuggestedRequestService());
		const draft = { id: 'd1', session: fixture.original.model.sessionResource, text: 'Run tests', label: 'Suggested', createdAt: 0, requestMetadata: { source: 'suggestion' } };
		drafts.setSuggestedRequest(draft);
		Object.defineProperties(fixture.widget, {
			suggestedRequests: { value: drafts },
			refreshParsedInput: { value: () => { } },
			focusInput: { value: () => { } },
		});
		fixture.input.setValue.callsFake((text: string) => { fixture.parsedInput.text = text; });
		fixture.widget.takeSuggestedRequestIntoInput(draft.id);
		fixture.parsedInput.text += ' now';
		await fixture.widget.acceptInput('Background', { preserveInput: true });
		fixture.chatService.sendRequest.onSecondCall().resolves({ kind: 'rejected', reason: 'Busy' });
		await fixture.widget.acceptInput();
		const retained = drafts.editingSuggestedRequest(draft.session);
		fixture.widget.setInput('Something else');
		await fixture.widget.acceptInput();
		assert.deepStrictEqual({
			retained, editing: drafts.editingSuggestedRequest(draft.session),
			sends: fixture.chatService.sendRequest.getCalls().map(({ args: [, text, options] }) => [text, options.metadata, options.fromInput]),
		}, { retained: draft, editing: undefined, sends: [['Background', undefined, false], ['Run tests now', draft.requestMetadata, true], ['Something else', draft.requestMetadata, true]] });
	});

	test('a suggested request goes out once when sent again while it goes out, not at all when discarded meanwhile, and stays out of the input while sent', async () => {
		const fixture = createSubmissionWidget(undefined, '');
		const drafts = store.add(new ChatSuggestedRequestService());
		Object.defineProperties(fixture.widget, {
			suggestedRequests: { value: drafts },
			refreshParsedInput: { value: () => { } },
			focusInput: { value: () => { } },
		});
		const offer = (id: string) => {
			const draft = { id, session: fixture.original.model.sessionResource, text: 'Run tests', label: 'Suggested', createdAt: 0, requestMetadata: { id } };
			drafts.setSuggestedRequest(draft);
			return { suggestedRequestId: id, queue: ChatRequestQueueKind.Steering, preserveInput: true };
		};
		// The first send waits for the editors to save, as a slow save would.
		const save = (saved: DeferredPromise<void>) => fixture.editorService.saveAll.onCall(fixture.editorService.saveAll.callCount).callsFake(() => saved.p.then(() => ({ success: true, editors: [] })));
		const twice = offer('twice');
		const saving = new DeferredPromise<void>();
		save(saving);
		const first = fixture.widget.acceptInput('Run tests', twice);
		await timeout(0);
		await fixture.widget.acceptInput('Run tests', twice);
		await saving.complete();
		await first;
		const discarded = offer('discarded');
		const discarding = new DeferredPromise<void>();
		save(discarding);
		const sending = fixture.widget.acceptInput('Run tests', discarded);
		await timeout(0);
		drafts.resolveSuggestedRequest('discarded', 'discarded', { reason: 'escape' });
		await discarding.complete();
		await sending;
		const taken = offer('taken');
		const sent = new DeferredPromise<ChatSendResult>();
		fixture.chatService.sendRequest.onCall(fixture.chatService.sendRequest.callCount).returns(sent.p);
		const steering = fixture.widget.acceptInput('Run tests', taken);
		await timeout(0);
		fixture.widget.takeSuggestedRequestIntoInput('taken');
		const editing = drafts.editingSuggestedRequest(fixture.original.model.sessionResource)?.id;
		await sent.complete(fixture.sent);
		await steering;
		assert.deepStrictEqual({ sends: fixture.chatService.sendRequest.getCalls().map(({ args: [, , send] }) => send.metadata), editing }, { sends: [{ id: 'twice' }, { id: 'taken' }], editing: undefined });
	});

	test('a new suggested request is announced with its words, and its warning when it has one', () => {
		const fixture = createSubmissionWidget();
		const drafts = store.add(new ChatSuggestedRequestService());
		const domNode = mainWindow.document.body.appendChild(dom.$('div'));
		domNode.appendChild(dom.$('input')).focus();
		const aria = dom.$('.aria-container');
		setARIAContainer(aria);
		Object.defineProperties(fixture.widget, {
			suggestedRequestService: { value: drafts },
			scopedContextKeyService: { value: store.add(new MockContextKeyService()) },
			viewModelDisposables: { value: store.add(new DisposableStore()) },
			_visible: { value: observableValue('visible', true) },
			domNode: { value: domNode },
			onDidFocus: { value: Event.None },
		});
		const session = fixture.original.model.sessionResource;
		(fixture.widget as unknown as { bindSuggestedRequests(viewModel: unknown, session: URI): void }).bindSuggestedRequests({ setSuggestedRequestSource: () => { }, model: { hasRequests: true } }, session);
		const heard: string[] = [];
		for (const draft of [{ id: 's1', text: 'Run only the parser tests' }, { id: 's2', text: 'Reply to Ana', warning: 'Relays someone else\'s instruction: check it before sending' }]) {
			drafts.setSuggestedRequest({ ...draft, session, label: 'Suggested', createdAt: 0 });
			heard.push(aria.textContent ?? '');
		}
		domNode.remove();
		assert.deepStrictEqual(heard, ['Suggested draft available: Run only the parser tests', 'Suggested draft available: Reply to Ana. Relays someone else\'s instruction: check it before sending']);
	});

	test('a failed send does not report an accepted request', async () => {
		const fixture = createSubmissionWidget();
		fixture.chatService.sendRequest.rejects(new Error('Send failed'));
		await assert.rejects(fixture.widget.acceptInput('Follow up'), /Send failed/);
		assert.deepStrictEqual(fixture.acceptedRequests, []);
	});

	for (const waitingForApproval of [false, true]) {
		test(`cancelCurrentRequest waits before a preserved-input continuation when waitingForApproval=${waitingForApproval}`, async () => {
			const fixture = createSubmissionWidget();
			fixture.original.hasActiveRequest.set(true, undefined);
			fixture.original.requestInProgress.set(!waitingForApproval, undefined);
			fixture.original.requestNeedsInput.set(waitingForApproval ? { title: 'Approval', detail: 'Allow this command?' } : undefined, undefined);
			const cancellation = new DeferredPromise<void>();
			const operations: string[] = [];
			fixture.chatService.cancelCurrentRequestForSession.callsFake(async () => {
				operations.push('cancel');
				await cancellation.p;
				fixture.original.hasActiveRequest.set(false, undefined);
				fixture.original.requestInProgress.set(false, undefined);
				fixture.original.requestNeedsInput.set(undefined, undefined);
				operations.push('cancelled');
			});
			fixture.chatService.sendRequest.callsFake(async () => {
				operations.push('send');
				return fixture.sent;
			});
			const message = 'Continue (I changed permissions from Default Permissions to Full Access)';
			const sending = fixture.widget.acceptInput(message, { preserveInput: true, cancelCurrentRequest: true });
			await timeout(0);
			const beforeCancellation = operations.slice();
			await cancellation.complete();
			await sending;
			assert.deepStrictEqual({ beforeCancellation, operations, message: fixture.chatService.sendRequest.lastCall.args[1], queue: fixture.chatService.sendRequest.lastCall.args[2]?.queue }, {
				beforeCancellation: ['cancel'], operations: ['cancel', 'cancelled', 'send'], message, queue: undefined,
			});
		});
	}

	for (const { name, queue, cancels } of [
		{ name: 'cancels the request by default', queue: undefined, cancels: true },
		{ name: 'keeps the request open when explicitly queued', queue: ChatRequestQueueKind.Queued, cancels: false },
	]) {
		test(`a message sent while the request needs input ${name}`, async () => {
			const fixture = createSubmissionWidget();
			fixture.original.hasActiveRequest.set(true, undefined);
			fixture.original.requestNeedsInput.set({ title: 'Chat', detail: 'Answer questions to continue...' }, undefined);
			await fixture.widget.acceptInput('Also run the tests', queue !== undefined ? { queue } : undefined);
			assert.deepStrictEqual({
				cancellations: fixture.chatService.cancelCurrentRequestForSession.callCount,
				queue: fixture.chatService.sendRequest.lastCall.args[2]?.queue,
			}, {
				cancellations: cancels ? 1 : 0,
				queue: ChatRequestQueueKind.Queued,
			});
		});
	}

	function createSessionBindingFixture() {
		const fixture = createSubmissionWidget();
		const availabilityChanged = store.add(new Emitter<void>());
		const contributions = new Map<string, ResolvedChatSessionsExtensionPoint>();
		fixture.chatSessionsService.onDidChangeAvailability.callsFake(listener => availabilityChanged.event(listener));
		fixture.chatSessionsService.getChatSessionContribution.callsFake(sessionType => contributions.get(sessionType));
		Object.defineProperties(fixture.widget, {
			_lockedToCodingAgentContextKey: { value: ChatContextKeys.lockedToCodingAgent.bindTo(fixture.contextKeyService) },
			_lockedCodingAgentIdContextKey: { value: ChatContextKeys.lockedCodingAgentId.bindTo(fixture.contextKeyService) },
			_chatIsAgentHostSessionContextKey: { value: ChatContextKeys.chatIsAgentHostSession.bindTo(fixture.contextKeyService) },
			_chatAgentHostProviderIdContextKey: { value: ChatContextKeys.chatAgentHostProviderId.bindTo(fixture.contextKeyService) },
			_agentSupportsAttachmentsContextKey: { value: fixture.contextKeyService.createKey('test.agentSupportsAttachments', false) },
			_chatSessionSupportsForkContextKey: { value: fixture.contextKeyService.createKey('test.sessionSupportsFork', false) },
			_chatSessionSupportsSideChatContextKey: { value: ChatContextKeys.chatSessionSupportsSideChat.bindTo(fixture.contextKeyService) },
			_chatSessionSupportsRenameContextKey: { value: fixture.contextKeyService.createKey('test.sessionSupportsRename', false) },
			chatAgentService: { value: mockObject<IChatAgentService>()() },
			_updateAgentHostWorkingDirectoryContextKeys: { value: () => { } },
			_updateFolderPickerDecision: { value: () => { } },
			renderWelcomeViewContentIfNeeded: { value: () => { } },
		});
		const registerContribution = (sessionType: string) => {
			contributions.set(sessionType, {
				type: sessionType, name: sessionType, displayName: 'Remote Agent', description: '', icon: undefined, agentHostProviderId: 'copilot',
			});
			availabilityChanged.fire();
		};
		const bindSession = (model: IChatModel) => {
			// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Exercise the private binding without exposing a test-only API.
			return store.add(fixture.widget['bindSessionCapabilities'](model));
		};
		return { ...fixture, availabilityChanged, contributions, registerContribution, bindSession };
	}

	test('updates side-chat visibility from the loaded session capability', () => {
		const fixture = createSessionBindingFixture();
		fixture.chatSessionsService.sessionSupportsSideChat.returns(true);
		fixture.bindSession(fixture.original.model);
		const supported = fixture.contextKeyService.getContextKeyValue(ChatContextKeys.chatSessionSupportsSideChat.key);
		fixture.chatSessionsService.sessionSupportsSideChat.returns(false);
		fixture.availabilityChanged.fire();
		assert.deepStrictEqual({
			supported,
			unsupported: fixture.contextKeyService.getContextKeyValue(ChatContextKeys.chatSessionSupportsSideChat.key),
		}, { supported: true, unsupported: false });
	});

	test('uses the host side-chat capability and disposes its observation when unbound', () => {
		const fixture = createSessionBindingFixture();
		const supportsSideChat = observableValue('supportsSideChat', true);
		fixture.viewOptions.supportsSideChat = supportsSideChat;
		const binding = fixture.bindSession(fixture.original.model);
		const values = [fixture.contextKeyService.getContextKeyValue(ChatContextKeys.chatSessionSupportsSideChat.key)];
		supportsSideChat.set(false, undefined);
		values.push(fixture.contextKeyService.getContextKeyValue(ChatContextKeys.chatSessionSupportsSideChat.key));
		fixture.chatSessionsService.sessionSupportsSideChat.returns(true);
		fixture.availabilityChanged.fire();
		values.push(fixture.contextKeyService.getContextKeyValue(ChatContextKeys.chatSessionSupportsSideChat.key));
		binding.dispose();
		supportsSideChat.set(true, undefined);
		values.push(fixture.contextKeyService.getContextKeyValue(ChatContextKeys.chatSessionSupportsSideChat.key));
		assert.deepStrictEqual(values, [true, false, false, false]);
	});

	for (const pickerMatchesSession of [true, false]) {
		test(`binds a history session to its late live contribution with ${pickerMatchesSession ? 'matching' : 'stale'} model selection`, async () => {
			const fixture = createSessionBindingFixture();
			const sessionType = getChatSessionType(fixture.original.model.sessionResource);
			const selectedModel = `${sessionType}:${pickerMatchesSession ? 'auto' : 'other-model'}`;
			const intendedModel: IIntendedModelSelection = {
				modelId: `${sessionType}:auto`, reason: ModelSelectionReason.RestoredChoice, configuration: { reasoningEffort: 'high' },
			};
			Object.defineProperty(fixture.original.model.inputModel, 'intendedModel', { value: intendedModel });
			Object.defineProperty(fixture.input, 'currentLanguageModel', { value: selectedModel });
			fixture.input.getModelConfiguration.returns(intendedModel.configuration);
			fixture.original.isInputBlocked.set(true, undefined);
			fixture.bindSession(fixture.original.model);
			const initialAgent = fixture.widget.lockedAgentId;

			fixture.registerContribution(sessionType);
			const boundBeforeLive = fixture.widget.lockedAgentId;
			await fixture.widget.acceptInput('follow up', fixture.options);
			const sendsBeforeLive = fixture.chatService.sendRequest.callCount;
			fixture.original.isInputBlocked.set(false, undefined);
			await fixture.widget.acceptInput('follow up', fixture.options);
			const [resource, message, options] = fixture.chatService.sendRequest.firstCall.args;

			assert.deepStrictEqual({
				initialAgent, boundBeforeLive, sendsBeforeLive,
				sameModel: fixture.widget.viewModel === fixture.original.viewModel,
				sameSelection: fixture.original.model.inputModel.intendedModel === intendedModel,
				resource: resource.toString(), message,
				agent: options.agentIdSilent, model: options.userSelectedModelId, configuration: options.userSelectedModelConfiguration,
			}, {
				initialAgent: undefined, boundBeforeLive: sessionType, sendsBeforeLive: 0,
				sameModel: true, sameSelection: true,
				resource: fixture.original.model.sessionResource.toString(), message: 'follow up',
				agent: sessionType, model: pickerMatchesSession ? selectedModel : undefined, configuration: pickerMatchesSession ? intendedModel.configuration : undefined,
			});
		});
	}

	test('binds an already available session contribution and retains its routing while unavailable', () => {
		const fixture = createSessionBindingFixture();
		const sessionType = getChatSessionType(fixture.original.model.sessionResource);
		fixture.registerContribution(sessionType);
		fixture.bindSession(fixture.original.model);
		const initialAgent = fixture.widget.lockedAgentId;

		fixture.contributions.delete(sessionType);
		fixture.availabilityChanged.fire();
		const disconnectedAgent = fixture.widget.lockedAgentId;
		fixture.registerContribution(sessionType);

		assert.deepStrictEqual({ initialAgent, disconnectedAgent, reconnectedAgent: fixture.widget.lockedAgentId }, {
			initialAgent: sessionType, disconnectedAgent: sessionType, reconnectedAgent: sessionType,
		});
	});

	test('disposes the old session binding before following another conversation', () => {
		const fixture = createSessionBindingFixture();
		const oldBinding = fixture.bindSession(fixture.original.model);
		oldBinding.dispose();
		const next = createSession(URI.parse('another-agent:/existing-b'));
		Object.defineProperty(fixture.widget, '_viewModel', { value: next.viewModel });
		const nextBinding = fixture.bindSession(next.model);
		fixture.registerContribution(getChatSessionType(fixture.original.model.sessionResource));
		const agentAfterOldRegistration = fixture.widget.lockedAgentId;
		fixture.registerContribution(getChatSessionType(next.model.sessionResource));
		const currentAgent = fixture.widget.lockedAgentId;
		nextBinding.dispose();

		assert.deepStrictEqual({ agentAfterOldRegistration, currentAgent, listening: fixture.availabilityChanged.hasListeners() }, {
			agentAfterOldRegistration: undefined, currentAgent: 'another-agent', listening: false,
		});
	});

	test('late contributions do not lock local conversations or replace an explicit agent', () => {
		const local = createSessionBindingFixture();
		const localSession = createSession(LocalChatSessionUri.getNewSessionUri());
		Object.defineProperty(local.widget, '_viewModel', { value: localSession.viewModel });
		local.bindSession(localSession.model);
		local.registerContribution(getChatSessionType(localSession.model.sessionResource));

		const explicit = createSessionBindingFixture();
		explicit.widget.lockToCodingAgent('explicit', 'Explicit Agent', 'explicit');
		explicit.bindSession(explicit.original.model);
		explicit.registerContribution(getChatSessionType(explicit.original.model.sessionResource));

		assert.deepStrictEqual({ local: local.widget.lockedAgentId, explicit: explicit.widget.lockedAgentId }, {
			local: undefined, explicit: 'explicit',
		});
	});

	function addParticipant(fixture: ReturnType<typeof createSubmissionWidget>, isCore = false) {
		const participant = upcastPartial<IChatAgentData>({ id: 'test.participant', name: 'participant', modes: [ChatModeKind.Ask], isCore });
		fixture.parts.push(new ChatRequestAgentPart(new OffsetRange(0, 12), new Range(1, 1, 1, 13), participant));
		return participant;
	}

	function createParticipantDestination(viewModel: ChatViewModel, response: IChatResponseModel) {
		const input = mockObject<ChatInputPart>()();
		const attachmentModel = mockObject<IChatWidget['attachmentModel']>()();
		const methods = mockObject<IChatWidget>()();
		const widget = {
			input: upcastPartial<ChatInputPart>({ setChatMode: input.setChatMode }),
			viewModel,
			attachmentModel: upcastPartial<IChatWidget['attachmentModel']>({ addContext: attachmentModel.addContext }),
			lastSelectedAgent: undefined as IChatAgentData | undefined,
			setInput: methods.setInput,
			acceptInput: methods.acceptInput,
		};
		widget.acceptInput.resolves(response);
		return { widget, input, attachmentModel };
	}

	test('waits for paste before routing an extension participant to a Local chat', async () => {
		const fixture = createSubmissionWidget(undefined, 'Explain ');
		const paste = new DeferredPromise<boolean>();
		fixture.pasteController.finishedPaste.returns(paste.p);
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
		const destination = createParticipantDestination(local.viewModel, fixture.response);
		fixture.chatWidgetService.openSession.resolves(destination.widget);

		const sending = fixture.widget.acceptInput();
		await timeout(0);
		const beforePaste = {
			created: fixture.chatService.startNewLocalSession.callCount,
			sent: fixture.chatService.sendRequest.callCount,
		};
		fixture.parsedInput.text = '@participant Explain pasted text';
		const participant = addParticipant(fixture);
		await paste.complete(true);
		await sending;

		assert.deepStrictEqual({
			beforePaste,
			participant: destination.widget.lastSelectedAgent,
			draft: local.inputModel.setState.firstCall.args[0].inputText,
			sent: fixture.chatService.sendRequest.callCount,
			redirected: destination.widget.acceptInput.callCount,
		}, {
			beforePaste: { created: 0, sent: 0 },
			participant,
			draft: '@participant Explain pasted text',
			sent: 0,
			redirected: 1,
		});
	});

	for (const inEditor of [false, true]) {
		test(`submits an extension participant in a new Local chat without changing the agent-host request (${inEditor ? 'editor' : 'sidebar'})`, async () => {
			const fixture = createSubmissionWidget(undefined, '@participant Test request');
			const participant = addParticipant(fixture);
			const local = createSession(LocalChatSessionUri.getNewSessionUri());
			let released = false;
			const reference = store.add(toDisposable(() => released = true));
			fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => reference.dispose() });
			const { widget: destination, input: localInput } = createParticipantDestination(local.viewModel, fixture.response);
			fixture.chatWidgetService.openSession.resolves(destination);
			fixture.attachments.add({ kind: 'file', id: 'file', name: 'file.ts', value: URI.file('/workspace/file.ts') });
			if (inEditor) {
				Object.defineProperty(fixture.widget, 'viewContext', { value: {} });
				fixture.editorService.findEditors.returns([upcastPartial<ReturnType<IEditorService['findEditors']>[number]>({ groupId: 7 })]);
			}

			const response = await fixture.widget.acceptInput(inEditor ? '@participant Test request' : undefined, { queue: ChatRequestQueueKind.Steering, cancelCurrentRequest: true, enableImplicitContext: false });

			assert.deepStrictEqual({
				response,
				opened: fixture.chatWidgetService.openSession.firstCall.args,
				participant: destination.lastSelectedAgent,
				mode: localInput.setChatMode.firstCall.args,
				draft: local.inputModel.setState.firstCall.args,
				submission: destination.acceptInput.firstCall.args,
				originalSends: fixture.chatService.sendRequest.callCount,
				originalCancellations: fixture.chatService.cancelCurrentRequestForSession.callCount,
				released,
			}, {
				response: fixture.response,
				opened: [local.model.sessionResource, inEditor ? 7 : ChatViewPaneTarget, { pinned: true, preserveFocus: undefined, explicitSessionType: 'local' }],
				participant,
				mode: [ChatModeKind.Ask],
				draft: [{ inputText: '@participant Test request', attachments: fixture.attachments.asArray(), contrib: { [ChatDynamicVariableModel.ID]: [] } }],
				submission: [undefined, { queue: undefined, cancelCurrentRequest: false, enableImplicitContext: false, storeToHistory: !inEditor }],
				originalSends: 0,
				originalCancellations: 0,
				released: true,
			});
		});
	}

	test('participant redirection does not attach an unrelated preserved draft', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
		const { widget: destination, attachmentModel } = createParticipantDestination(local.viewModel, fixture.response);
		fixture.chatWidgetService.openSession.resolves(destination);
		fixture.attachments.add({ kind: 'file', id: 'draft', name: 'draft.ts', value: URI.file('/workspace/draft.ts') });

		await fixture.widget.acceptInput('@participant Test request', fixture.options);

		assert.deepStrictEqual({
			attachments: attachmentModel.addContext.callCount,
			inputChanges: destination.setInput.callCount,
			submission: destination.acceptInput.firstCall.args,
			draft: local.inputModel.setState.firstCall.args,
		}, { attachments: 0, inputChanges: 0, submission: ['@participant Test request', { preserveInput: true, queue: undefined, cancelCurrentRequest: false, storeToHistory: false }], draft: [{ inputText: '', attachments: [], contrib: { [ChatDynamicVariableModel.ID]: [] } }] });
	});

	test('managed policy prevents participant redirection to Local', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);
		fixture.policyRequiresAgentHost.set(true, undefined);

		await assert.rejects(fixture.widget.acceptInput('@participant Test request', fixture.options), /Your organization requires the new Copilot experience/);
		assert.deepStrictEqual({ created: fixture.chatService.startNewLocalSession.callCount, opened: fixture.chatWidgetService.openSession.callCount, sent: fixture.chatService.sendRequest.callCount }, { created: 0, opened: 0, sent: 0 });
	});

	test('releases the new Local session if opening it fails without sending to the agent host', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		let released = false;
		const reference = store.add(toDisposable(() => released = true));
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => reference.dispose() });
		fixture.chatWidgetService.openSession.resolves(undefined);

		await assert.rejects(fixture.widget.acceptInput('@participant Test request', fixture.options), /Could not start a Local chat/);
		assert.deepStrictEqual({ released, sent: fixture.chatService.sendRequest.callCount }, { released: true, sent: 0 });
	});

	test('does not submit into a different Local chat if navigation wins the open', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		const otherLocal = createSession(LocalChatSessionUri.getNewSessionUri());
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
		const { widget: destination, input } = createParticipantDestination(otherLocal.viewModel, fixture.response);
		fixture.chatWidgetService.openSession.resolves(destination);

		await assert.rejects(fixture.widget.acceptInput('@participant Test request', fixture.options), /Could not start a Local chat/);

		assert.deepStrictEqual({ modeChanges: input.setChatMode.callCount, sent: destination.acceptInput.callCount }, { modeChanges: 0, sent: 0 });
	});

	test('a second submit during the redirect cannot create another Local chat', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		const { widget: destination } = createParticipantDestination(local.viewModel, fixture.response);
		const opening = new DeferredPromise<IChatWidget>();
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
		fixture.chatWidgetService.openSession.returns(opening.p);

		const first = fixture.widget.acceptInput('@participant First request', fixture.options);
		const second = await fixture.widget.acceptInput('@participant Second request', fixture.options);
		await opening.complete(upcastPartial<IChatWidget>(destination));
		await first;

		assert.deepStrictEqual({ second, created: fixture.chatService.startNewLocalSession.callCount, sent: destination.acceptInput.callCount }, { second: undefined, created: 1, sent: 1 });
	});

	test('can submit when the sidebar reuses the source widget for the Local chat', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
		Object.defineProperty(fixture.widget, 'lastSelectedAgent', { value: undefined, writable: true });
		fixture.chatWidgetService.openSession.callsFake(async () => {
			Object.defineProperty(fixture.widget, '_viewModel', { value: local.viewModel });
			return fixture.widget;
		});

		await fixture.widget.acceptInput('@participant Test request', fixture.options);

		assert.deepStrictEqual({
			created: fixture.chatService.startNewLocalSession.callCount,
			requests: fixture.chatService.sendRequest.getCalls().map(call => call.args[0]),
		}, { created: 1, requests: [local.model.sessionResource] });
	});

	test('cancels the redirect if the source session changes during dictation finalization', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture);

		const submission = fixture.widget.acceptInput('@participant Test request');
		Object.defineProperty(fixture.widget, '_viewModel', { value: createSession(URI.parse('agent-host-copilot:/other-session')).viewModel });

		await assert.rejects(submission, CancellationError);
		assert.deepStrictEqual({ created: fixture.chatService.startNewLocalSession.callCount, opened: fixture.chatWidgetService.openSession.callCount }, { created: 0, opened: 0 });
	});

	test('transfers inline file references with the Local draft', async () => {
		const fixture = createSubmissionWidget(undefined, '@participant Explain #file.ts');
		addParticipant(fixture);
		const references: IDynamicVariable[] = [{ id: 'file', range: new Range(1, 22, 1, 30), data: URI.file('/workspace/file.ts'), isFile: true }];
		fixture.viewOptions.supportsFileReferences = true;
		fixture.contribs.push(upcastPartial<ChatDynamicVariableModel>({ id: ChatDynamicVariableModel.ID, variables: references }));
		const local = createSession(LocalChatSessionUri.getNewSessionUri());
		const { widget: destination } = createParticipantDestination(local.viewModel, fixture.response);
		fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
		fixture.chatWidgetService.openSession.resolves(destination);

		await fixture.widget.acceptInput();

		assert.deepStrictEqual(local.inputModel.setState.firstCall.args, [{
			inputText: '@participant Explain #file.ts', attachments: [], contrib: { [ChatDynamicVariableModel.ID]: references },
		}]);
	});

	for (const input of ['@unknown Explain', 'Explain @participant', 'Contact someone@example.com', '@participant.md Explain', '  @participant Explain', '@participant Explain']) {
		test(`real parser only redirects an explicit registered participant: ${input}`, async () => {
			const fixture = createSubmissionWidget(undefined, input);
			const participant = upcastPartial<IChatAgentData>({ id: 'test.participant', name: 'participant', modes: [ChatModeKind.Ask], locations: [ChatAgentLocation.Chat] });
			const parser = new ChatRequestParser(
				upcastPartial<IChatAgentService>({ getAgentsByName: name => name === participant.name ? [participant] : [], getAgentByFullyQualifiedId: () => undefined }),
				upcastPartial<IChatVariablesService>({ getDynamicVariables: () => [], getSelectedToolAndToolSets: () => ToolAndToolSetEnablementMap.fromEntries([]) }),
				upcastPartial<IChatSlashCommandService>({}),
				upcastPartial<IPromptsService>({}),
			);
			fixture.parser.parseChatRequest = (...args) => parser.parseChatRequest(...args);
			const local = createSession(LocalChatSessionUri.getNewSessionUri());
			const { widget: destination } = createParticipantDestination(local.viewModel, fixture.response);
			fixture.chatService.startNewLocalSession.returns({ object: local.model, dispose: () => { } });
			fixture.chatWidgetService.openSession.resolves(destination);

			await fixture.widget.acceptInput(undefined, fixture.options);

			assert.strictEqual(fixture.chatService.startNewLocalSession.callCount, input.trimStart().startsWith('@participant ') ? 1 : 0);
		});
	}

	test('a host file reference named after an extension participant is not a participant invocation', async () => {
		const fixture = createSubmissionWidget(undefined, '@participant Explain');
		addParticipant(fixture);
		fixture.viewOptions.supportsFileReferences = true;
		fixture.contribs.push(upcastPartial<ChatDynamicVariableModel>({
			id: ChatDynamicVariableModel.ID,
			variables: [{ id: 'file', range: new Range(1, 1, 1, 13), data: URI.file('/workspace/participant'), isFile: true }],
		}));

		await fixture.widget.acceptInput(undefined, fixture.options);

		assert.deepStrictEqual({ created: fixture.chatService.startNewLocalSession.callCount, sent: fixture.chatService.sendRequest.callCount }, { created: 0, sent: 1 });
	});

	test('core participants keep using the agent-host session', async () => {
		const fixture = createSubmissionWidget();
		addParticipant(fixture, true);

		await fixture.widget.acceptInput('@participant Test request', fixture.options);

		assert.deepStrictEqual({ created: fixture.chatService.startNewLocalSession.callCount, sent: fixture.chatService.sendRequest.callCount }, { created: 0, sent: 1 });
	});

	for (const excluded of ['contributed session', 'Agents window'] as const) {
		test(`does not redirect a participant for a ${excluded}`, async () => {
			const fixture = createSubmissionWidget();
			addParticipant(fixture);
			if (excluded === 'contributed session') {
				fixture.chatSessionsService.getChatSessionContribution.returns({ type: 'test.participant' });
			} else {
				IsSessionsWindowContext.bindTo(fixture.contextKeyService).set(true);
			}

			await fixture.widget.acceptInput('@participant Test request', fixture.options);

			assert.deepStrictEqual({ created: fixture.chatService.startNewLocalSession.callCount, sent: fixture.chatService.sendRequest.callCount }, { created: 0, sent: 1 });
		});
	}

	test('blocks submission without accepting input and allows sending after the lock clears', async () => {
		const fixture = createSubmissionWidget();
		fixture.original.isInputBlocked.set(true, undefined);

		const blocked = await fixture.widget.acceptInput('Test request', fixture.options);
		assert.deepStrictEqual({
			response: blocked,
			saves: fixture.editorService.saveAll.callCount,
			requests: fixture.chatService.sendRequest.callCount,
			inputAccepted: fixture.input.acceptInput.callCount,
		}, { response: undefined, saves: 0, requests: 0, inputAccepted: 0 });

		fixture.original.isInputBlocked.set(false, undefined);
		const response = await fixture.widget.acceptInput('Test request', fixture.options);
		assert.deepStrictEqual({ response, requests: fixture.chatService.sendRequest.callCount }, { response: fixture.response, requests: 1 });
	});

	test('blocks submissions during managed settings refresh without touching the draft', async () => {
		const fixture = createSubmissionWidget();
		Object.defineProperty(fixture.input, 'isManagedSettingsRefreshBlocked', { value: true });
		const result = await fixture.widget.acceptInput('Test request', fixture.options);
		assert.deepStrictEqual({
			result,
			requests: fixture.chatService.sendRequest.callCount,
			accepted: fixture.input.acceptInput.callCount,
			saves: fixture.editorService.saveAll.callCount,
			modeChanges: fixture.input.setChatMode.callCount,
		}, { result: undefined, requests: 0, accepted: 0, saves: 0, modeChanges: 0 });
	});

	for (const stage of ['save', 'attachments', 'submit handler'] as const) {
		test(`blocks in-flight custom-agent submission when refresh begins during ${stage}`, async () => {
			const fixture = createSubmissionWidget();
			let blocked = false;
			Object.defineProperty(fixture.input, 'isManagedSettingsRefreshBlocked', { get: () => blocked });
			Object.defineProperty(fixture.input, 'currentModeKind', { get: () => blocked ? ChatModeKind.Edit : ChatModeKind.Agent });
			Object.defineProperty(fixture.input, 'currentModeObs', {
				value: observableValue('selectedAgent', upcastPartial<IChatMode>({ id: 'custom-agent', kind: ChatModeKind.Agent, isBuiltin: false })),
			});
			Object.defineProperty(fixture.input, 'currentModeInfo', {
				get: () => ({ kind: blocked ? ChatModeKind.Edit : ChatModeKind.Agent, isBuiltin: false, modeInstructions: { name: 'Custom', content: 'custom instructions', toolReferences: [] } }),
			});
			const entered = new DeferredPromise<void>();
			const released = new DeferredPromise<void>();
			if (stage === 'attachments') {
				Object.defineProperty(fixture.widget, '_resolveDirectoryImageAttachments', {
					value: async () => {
						entered.complete();
						await released.p;
						return [];
					},
				});
			} else {
				fixture.editorService.saveAll.callsFake(async () => {
					entered.complete();
					await released.p;
					return { success: true, editors: [] };
				});
			}
			let handled = 0;
			if (stage === 'submit handler') {
				fixture.viewOptions.submitHandler = async () => {
					handled++;
					return true;
				};
			}
			const sending = fixture.widget.acceptInput('Test request', fixture.options);
			await entered.p;
			blocked = true;
			released.complete();
			const result = await sending;
			assert.deepStrictEqual({
				result,
				requests: fixture.chatService.sendRequest.callCount,
				accepted: fixture.input.acceptInput.callCount,
				modeChanges: fixture.input.setChatMode.callCount,
				handled,
			}, { result: undefined, requests: 0, accepted: 0, modeChanges: 0, handled: 0 });

			blocked = false;
			if (stage !== 'submit handler') {
				const response = await fixture.widget.acceptInput('Test request', fixture.options);
				assert.deepStrictEqual({ response, requests: fixture.chatService.sendRequest.callCount }, { response: fixture.response, requests: 1 });
			}
		});
	}

	test('a host that sends the input takes part in its submit from before the files save, which can take a while, until its submit handler ends', async () => {
		const fixture = createSubmissionWidget();
		const events: string[] = [];
		const saving = new DeferredPromise<void>();
		fixture.editorService.saveAll.callsFake(async () => {
			events.push('save');
			await saving.p;
			return { success: true, editors: [] };
		});
		fixture.viewOptions.hostSubmit = { canSubmit: constObservable(true), beginSubmit: () => { events.push('begin'); return toDisposable(() => events.push('end')); } };
		fixture.viewOptions.submitHandler = async () => {
			events.push('handler');
			return true;
		};

		const sending = fixture.widget.acceptInput('Test request', fixture.options);
		await timeout(0);
		const whileSaving = [...events];
		saving.complete();
		await sending;

		assert.deepStrictEqual({ whileSaving, events }, { whileSaving: ['begin', 'save'], events: ['begin', 'save', 'handler', 'end'] });
	});

	for (const explicit of [false, true]) {
		test(`excludes ${explicit ? 'explicitly' : 'implicitly'} queued submissions without cancelling the request`, async () => {
			const h = createChatUserInteractionTestHarness(store);
			const fixture = createSubmissionWidget(options => h.createInteraction(options));
			const queued = new DeferredPromise<ChatSendResult>();
			const entered = new DeferredPromise<void>();
			fixture.chatService.sendRequest.callsFake(async (_resource: URI, _message: string, options: IChatSendRequestOptions) => {
				options.onDidCreateResponse?.(undefined, 'queued');
				entered.complete();
				return { kind: 'queued', deferred: queued.p };
			});
			const sending = fixture.widget.acceptInput('Test request', { ...fixture.options, queue: explicit ? ChatRequestQueueKind.Queued : undefined });
			await entered.p;
			h.assertFinished('queued');
			assert.deepStrictEqual([queued.isSettled, h.events[0].data.timeToFirstProgress, h.events[0].data.firstProgressKind], [false, undefined, undefined]);
			assert.deepStrictEqual(h.otelRoutes.map(route => route.resource), [fixture.original.model.sessionResource]);
			await queued.complete(fixture.sent);
			assert.strictEqual(await sending, fixture.response);
			h.assertFinished('queued');
		});
	}
});

suite('ChatWidget - first visible progress lifecycle', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class CountingDisposableStore extends DisposableStore {
		readonly entries = new Set<IDisposable>();

		override add<T extends IDisposable>(item: T): T {
			this.entries.add(item);
			return super.add(item);
		}

		override delete<T extends IDisposable>(item: T): void {
			this.entries.delete(item);
			super.delete(item);
		}

		override clear(): void {
			super.clear();
			this.entries.clear();
		}
	}

	function createWidget() {
		const h = createChatUserInteractionTestHarness(disposables);
		const widgetStore = disposables.add(new CountingDisposableStore());
		const response = h.createResponse();
		const view = h.createWidget(response.response);
		let submit: () => Promise<IChatResponseModel | undefined> = async () => response.response;
		const widget = Object.create(ChatWidget.prototype) as ChatWidget;
		Object.defineProperties(widget, {
			...Object.getOwnPropertyDescriptors(view.widget),
			_store: { value: widgetStore },
			_location: { value: { location: ChatAgentLocation.Chat } },
			container: { value: h.element },
			input: { value: { currentModeInfo: { kind: ChatModeKind.Agent } } },
			instantiationService: { value: h.instantiationService },
			_acceptInput: { value: () => submit() },
		});
		disposables.add(toDisposable(() => clearChatMarks(response.response.session.sessionResource)));
		return {
			...h, ...view, widgetStore, response,
			accept: () => widget.acceptInput('Test request', { preserveInput: true }),
			submitWith: (callback: typeof submit) => { submit = callback; },
			assertFinished: (...results: ChatUserInteractionTimingResult[]) => {
				h.assertFinished(...results);
				assert.strictEqual(widgetStore.entries.size, 0);
			},
		};
	}

	test('removes per-interaction stores and listeners after every completed turn', async () => {
		const fixture = createWidget();
		for (let i = 0; i < 10; i++) {
			fixture.response.progress([]);
			await fixture.accept();
			fixture.response.progress();
			fixture.frame(2);
			fixture.assertFinished(...Array<ChatUserInteractionTimingResult>(i + 1).fill('success'));
		}
		assert.strictEqual(new Set(fixture.starts).size, 10);
	});

	test('navigation cancels even after the first render callback has been scheduled', async () => {
		const fixture = createWidget();
		fixture.response.progress();
		await fixture.accept();
		fixture.bind(fixture.createResponse(URI.parse('agent-host-copilotcli:/other')).response);
		fixture.frame(2);
		fixture.assertFinished('navigated');
	});

	for (const stage of ['initially hidden', 'preparation', 'before progress', 'during render', 'disposed'] as const) {
		test(`${stage} ends measurement without stopping submission or installing late listeners`, async () => {
			const fixture = createWidget();
			const pending = new DeferredPromise<IChatResponseModel>();
			fixture.submitWith(() => pending.p);
			if (stage === 'initially hidden') {
				fixture.hide();
			}
			const accepting = fixture.accept();
			if (stage === 'preparation') {
				fixture.hide();
			}
			if (stage === 'disposed') {
				fixture.widgetStore.dispose();
			}
			await pending.complete(fixture.response.response);
			assert.strictEqual(await accepting, fixture.response.response);
			if (stage === 'before progress') {
				fixture.hide();
			}
			fixture.response.progress();
			if (stage === 'during render') {
				fixture.frame();
				fixture.hide();
			}
			fixture.show();
			fixture.frame(2);
			fixture.assertFinished(stage === 'disposed' ? 'disposed' : 'hidden');
		});
	}

	test('uses the committed response session for attribution after preparation', async () => {
		const fixture = createWidget();
		const committed = fixture.createResponse(URI.parse('agent-host-copilotcli:/committed'));
		fixture.submitWith(async () => {
			fixture.bind(committed.response);
			return committed.response;
		});
		await fixture.accept();
		committed.complete();
		assert.strictEqual(fixture.events[0].data.chatSessionId, 'agent-host-copilotcli:/committed');
		assert.strictEqual(committed.hasListeners(), false);
		fixture.assertFinished('completedWithoutProgress');
	});

	for (const error of [undefined, new CancellationError(), new Error('Submission failed')]) {
		test(`cleans up when submission ${error ? `throws ${error.name}` : 'is not dispatched'}`, async () => {
			const fixture = createWidget();
			fixture.submitWith(async () => {
				if (error) {
					throw error;
				}
				return undefined;
			});
			if (error) {
				await assert.rejects(fixture.accept(), error);
			} else {
				await fixture.accept();
			}
			fixture.assertFinished(error instanceof CancellationError ? 'cancelled' : error ? 'error' : 'notDispatched');
		});
	}
});

suite('ChatWidget - acceptAndAwaitSentRequest', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function sentResult(): ChatSendResultSent {
		return { kind: 'sent', data: {} as IChatSendRequestData };
	}

	test('an immediately sent request is accepted and returned', async () => {
		let accepted = 0;
		const result = sentResult();

		const sent = await acceptAndAwaitSentRequest(result, () => accepted++);

		assert.deepStrictEqual({ accepted, sent }, { accepted: 1, sent: result });
	});

	test('a queued request is accepted before the queued request settles', async () => {
		const deferred = new DeferredPromise<ChatSendResult>();
		let accepted = 0;

		const pending = acceptAndAwaitSentRequest({ kind: 'queued', deferred: deferred.p }, () => accepted++);
		// The queued request has not run yet, so `pending` is still unresolved here.
		const acceptedWhileQueued = accepted === 1;

		const result = sentResult();
		await deferred.complete(result);

		assert.deepStrictEqual({ acceptedWhileQueued, accepted, sent: await pending }, {
			acceptedWhileQueued: true,
			accepted: 1,
			sent: result,
		});
	});

	test('a rejected request is never accepted', async () => {
		let accepted = 0;

		const sent = await acceptAndAwaitSentRequest({ kind: 'rejected', reason: 'Empty message' }, () => accepted++);

		assert.deepStrictEqual({ accepted, sent }, { accepted: 0, sent: undefined });
	});

	test('a queued request that is rejected when it runs stays accepted but is not sent', async () => {
		const deferred = new DeferredPromise<ChatSendResult>();
		let accepted = 0;

		const pending = acceptAndAwaitSentRequest({ kind: 'queued', deferred: deferred.p }, () => accepted++);
		await deferred.complete({ kind: 'rejected', reason: 'Session is read-only' });

		assert.deepStrictEqual({ accepted, sent: await pending }, { accepted: 1, sent: undefined });
	});

	test('accepting is optional', async () => {
		const result = sentResult();

		assert.strictEqual(await acceptAndAwaitSentRequest(result), result);
	});
});
