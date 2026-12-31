/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import * as dom from '../../../../../../base/browser/dom.js';
import { OverlayLayoutElement } from '../../../../../../base/browser/overlayLayoutElement.js';
import { IPixelRatioMonitor } from '../../../../../../base/browser/pixelRatio.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { ObjectTree } from '../../../../../../base/browser/ui/tree/objectTree.js';
import { IObjectTreeElement } from '../../../../../../base/browser/ui/tree/tree.js';
import { toAction } from '../../../../../../base/common/actions.js';
import { DeferredPromise, retry, timeout } from '../../../../../../base/common/async.js';
import { decodeBase64 } from '../../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { OffsetRange } from '../../../../../../editor/common/core/ranges/offsetRange.js';
import { EditSuggestionId } from '../../../../../../editor/common/textModelEditSource.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { createCodeEditorServices } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { instantiateTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { AGENT_HOST_SCHEME, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { Action2, IMenuService, MenuId, MenuRegistry, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { WorkbenchListSupportsFind } from '../../../../../../platform/list/browser/listService.js';
import { scrollbarShadow } from '../../../../../../platform/theme/common/colorRegistry.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../../platform/userInteraction/browser/userInteractionService.js';
import { IViewDescriptorService } from '../../../../../common/views.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../../../services/editor/common/editorResolverService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { TestFileService, workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IChatAccessibilityService, IChatWidgetService, isChatContextMenuActionContext } from '../../../browser/chat.js';
import { IWebviewElement, IWebviewService } from '../../../../webview/browser/webview.js';
import { IChatOutputRendererService } from '../../../browser/chatOutputItemRenderer.js';
import { registerChatNativeComponentsRenderer } from '../../../browser/widget/chatContentParts/chatNativeComponents.js';
import { chatNativeComponentsRenderer } from '../../../browser/widget/chatContentParts/chatNativeComponentsPart.js';
import { IChatOutputPartStateCache, IOutputPartState } from '../../../browser/widget/chatContentParts/chatOutputPartStateCache.js';
import { ChatFindWidget, IChatFindHost } from '../../../browser/widget/chatFind/chatFindWidget.js';
import { IChatResponseFileChangesService } from '../../../browser/chatResponseFileChangesService.js';
import { ChatAttachmentWidgetRegistry, IChatAttachmentWidgetRegistry } from '../../../browser/attachments/chatAttachmentWidgetRegistry.js';
import { computeScrollDownState, getAnchoredScrollTop, AutoScrollHolds, UserToggleResizeState, ChatListWidget, IChatListWidgetOptions, getChatContextMenuTargetContext, isChatBackgroundContextMenuTarget, shouldShowChatLinkOpenWith } from '../../../browser/widget/chatListWidget.js';
import { ChatEditorOptions } from '../../../browser/widget/chatOptions.js';
import { ChatListItemRenderer, IChatListItemTemplate } from '../../../browser/widget/chatListRenderer.js';
import { registerPersistentChatResponseFooterCommand } from '../../../browser/widget/chatResponseFooterActions.js';
import { ChatWidget } from '../../../browser/widget/chatWidget.js';
import { ChatRequestQueueKind, IChatService } from '../../../common/chatService/chatService.js';
import { IChatSessionsService, SessionType } from '../../../common/chatSessionsService.js';
import { IChatSideChatService } from '../../../common/chatSideChatService.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatProgressAnimation, ChatProgressVerbosity } from '../../../common/constants.js';
import { ChatModel, ChatRequestModel } from '../../../common/model/chatModel.js';
import { ChatToolInvocation } from '../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ChatViewModel, IChatScheduledRequestEditing, IChatScheduledRequestViewModel, isRequestVM, isResponseVM, isScheduledRequestVM } from '../../../common/model/chatViewModel.js';
import { ChatAgentService, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ChatRequestTextPart } from '../../../common/requestParser/chatParserTypes.js';
import { ILanguageModelToolsService, ToolDataSource, ToolInvocationPresentation } from '../../../common/tools/languageModelToolsService.js';
import { MockChatService } from '../../common/chatService/mockChatService.js';
import { MockChatSessionsService } from '../../common/mockChatSessionsService.js';
import { MockLanguageModelToolsService } from '../../common/tools/mockLanguageModelToolsService.js';
import { IChatModelFeedbackSurveyService } from '../../../browser/feedbackSurvey/chatModelFeedbackSurveyService.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatLayoutService } from '../../../common/widget/chatLayoutService.js';
import { ChatLayoutService } from '../../../browser/widget/chatLayoutService.js';
import { MockChatModelFeedbackSurveyService } from '../feedbackSurvey/mockChatModelFeedbackSurveyService.js';
import { IChatRequestVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { PROMPT_TIMELINE_STICKY_SCROLL_SETTING } from '../../../common/promptTimeline.js';
import { katexContainerClassName } from '../../../../markdown/common/markedKatexExtension.js';
import { REVEAL_IN_EXPLORER_COMMAND_ID } from '../../../../files/browser/fileConstants.js';
import { IAiEditTelemetryService } from '../../../../editTelemetry/browser/telemetry/aiEditTelemetry/aiEditTelemetryService.js';
import '../../../../files/browser/fileActions.contribution.js';
import '../../../browser/promptTimeline/media/promptTimeline.css';
import '../../../browser/widget/media/chat.css';

class TestChatListWidget extends ChatListWidget {
	override getOverlayClippingContainer(): HTMLElement {
		return super.getOverlayClippingContainer();
	}
}

function nextFrame(): Promise<void> {
	return new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
}

// Rows measure themselves asynchronously and the list re-layouts across animation frames. Waiting
// for the measured content height to settle keeps the test independent of a fixed frame count,
// which otherwise overshoots the mocha timeout when animation frames are throttled in headless CI.
async function waitForStableLayout(widget: ChatListWidget, maxFrames = 120): Promise<void> {
	let previousHeight = -1;
	let stableFrames = 0;
	for (let frame = 0; frame < maxFrames && stableFrames < 3; frame++) {
		await nextFrame();
		const height = widget.contentHeight;
		if (height === previousHeight) {
			stableFrames++;
		} else {
			previousHeight = height;
			stableFrames = 0;
		}
	}
}

suite('ChatListWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('identifies transcript background context menu targets', () => {
		const row = mainWindow.document.createElement('div');
		row.className = 'monaco-list-row';
		const rowGutter = mainWindow.document.createElement('div');
		rowGutter.className = 'monaco-tl-row';
		row.appendChild(rowGutter);
		const content = mainWindow.document.createElement('div');
		content.className = 'interactive-item-container';
		row.appendChild(content);
		const contentChild = mainWindow.document.createElement('div');
		content.appendChild(contentChild);
		const link = mainWindow.document.createElement('a');
		link.href = 'https://fallback.example.com';
		link.dataset.href = 'https://example.com/docs';
		const linkChild = mainWindow.document.createElement('span');
		link.appendChild(linkChild);
		content.appendChild(link);
		const katexContainer = mainWindow.document.createElement('span');
		katexContainer.className = katexContainerClassName;
		content.appendChild(katexContainer);
		const svg = mainWindow.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		katexContainer.appendChild(svg);
		const svgPath = mainWindow.document.createElementNS('http://www.w3.org/2000/svg', 'path');
		svg.appendChild(svgPath);
		const scrollbar = mainWindow.document.createElement('div');
		scrollbar.className = 'scrollbar';

		assert.deepStrictEqual({
			row: isChatBackgroundContextMenuTarget(row),
			rowGutter: isChatBackgroundContextMenuTarget(rowGutter),
			content: isChatBackgroundContextMenuTarget(content),
			contentChild: isChatBackgroundContextMenuTarget(contentChild),
			linkChild: getChatContextMenuTargetContext(linkChild),
			svgPath: getChatContextMenuTargetContext(svgPath),
			scrollbar: isChatBackgroundContextMenuTarget(scrollbar),
			missing: isChatBackgroundContextMenuTarget(undefined),
		}, {
			row: true,
			rowGutter: true,
			content: false,
			contentChild: false,
			linkChild: {
				isKatexElement: false,
				isBackground: false,
				linkTarget: 'https://example.com/docs',
			},
			svgPath: {
				isKatexElement: true,
				isBackground: false,
			},
			scrollbar: false,
			missing: false,
		});
	});

	for (const persistent of [undefined, 'command', 'submenu'] as const) {
		test(`names the last complete response that shows its toolbar, and keeps that toolbar visible while it has a persistent action (persistent=${persistent})`, async () => {
			// The footer's menu needs to evaluate the context of each row.
			const { model, viewModel, container, widget, contextKeyService } = createWidget({}, (_configurationService, instantiationService) => {
				instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
				instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
			});
			// Like the setting that turns Continue on on and off.
			const enabled = contextKeyService.createKey<boolean>('test.persistentFooterActionEnabled', true);
			// Like Continue on, offered only on the last complete response.
			const when = ContextKeyExpr.and(ContextKeyExpr.has('test.persistentFooterActionEnabled'), ContextKeyExpr.in(ChatContextKeys.itemId.key, ChatContextKeys.lastCompleteResponseId.key));
			if (persistent === 'command') {
				store.add(registerAction2(class extends Action2 {
					constructor() {
						super({ id: 'test.persistentFooterAction', title: 'Persistent', icon: Codicon.globe, menu: { id: MenuId.ChatMessageFooter, group: 'navigation', when } });
					}
					run() { }
				}));
				store.add(registerPersistentChatResponseFooterCommand('test.persistentFooterAction'));
			} else if (persistent === 'submenu') {
				// Like Continue on Web in the Share menu, which shows as a dropdown with Continue on Mobile.
				const submenu = new MenuId('test.persistentFooterSubmenu');
				for (const id of ['test.persistentFooterAction', 'test.persistentFooterOther']) {
					store.add(registerAction2(class extends Action2 {
						constructor() {
							super({ id, title: id, menu: { id: submenu, group: 'navigation' } });
						}
						run() { }
					}));
				}
				store.add(MenuRegistry.appendMenuItem(MenuId.ChatMessageFooter, { submenu, title: 'Share', icon: Codicon.share, group: 'navigation', when }));
				store.add(registerPersistentChatResponseFooterCommand('test.persistentFooterAction'));
			}
			const addRequest = (text: string) => model.addRequest({ text, parts: [] }, { variables: [] }, 0);
			const responseOf = (request: ChatRequestModel) => viewModel.getItems().filter(isResponseVM).find(response => response.requestId === request.id)!;
			const requestOf = (responseId: string | undefined) => {
				const response = viewModel.getItems().filter(isResponseVM).find(response => response.id === responseId);
				return model.getRequests().find(request => request.id === response?.requestId)?.message.text;
			};
			const state = async () => {
				// The toolbars update their menus after a delay.
				await timeout(100);
				const [id] = contextKeyService.getContextKeyValue<string[]>(ChatContextKeys.lastCompleteResponseId.key) ?? [];
				// The responses whose toolbar shows without hover or focus, see chat.css.
				const visible = Array.from(container.querySelectorAll<HTMLElement>('.interactive-response:is(.chat-most-recent-response, .chat-persistent-footer):not(.chat-response-loading):not(.chat-system-notification-response)'))
					.map(row => row.textContent?.includes('Working') ? 'Running' : row.textContent?.includes('Done') ? 'Answer' : row.textContent);
				return { key: requestOf(id), visible };
			};
			const states: { key: string | undefined; visible: (string | null | undefined)[] }[] = [];
			widget.layout(500, 500);

			const answer = addRequest('Answer');
			model.acceptResponseProgress(answer, { kind: 'markdownContent', content: new MarkdownString('Done') });
			answer.response!.complete();
			widget.refresh();
			states.push(await state());

			const running = addRequest('Running');
			model.acceptResponseProgress(running, { kind: 'markdownContent', content: new MarkdownString('Working') });
			widget.refresh();
			states.push(await state());

			// Completing a response changes only that response.
			running.response!.complete();
			widget.refresh([{ kind: 'changeResponse', response: responseOf(running) }]);
			states.push(await state());

			const notification = addRequest('Notification');
			model.acceptResponseProgress(notification, { kind: 'systemNotification', content: new MarkdownString('Agent Merge started'), icon: Codicon.gitMerge, renderInlineTiming: true });
			notification.response!.complete();
			viewModel.setScheduledRequests([{ id: 'later', text: 'Scheduled', description: 'Tomorrow', attachments: [], actions: [] }]);
			widget.refresh();
			states.push(await state());

			// The rendered response follows its toolbar's menu, without a refresh of the list.
			enabled.set(false);
			states.push(await state());
			enabled.set(true);
			states.push(await state());

			// Without a persistent action, only the last row's toolbar shows.
			assert.deepStrictEqual(states, [
				{ key: 'Answer', visible: ['Answer'] },
				{ key: 'Answer', visible: persistent ? ['Answer'] : [] },
				{ key: 'Running', visible: ['Running'] },
				{ key: 'Running', visible: persistent ? ['Running'] : [] },
				{ key: 'Running', visible: [] },
				{ key: 'Running', visible: persistent ? ['Running'] : [] },
			]);
		});
	}
	test('scheduled messages expose their inline actions in the context menu', async () => {
		let contextMenuDelegate: IContextMenuDelegate | IContextMenuMenuDelegate | undefined;
		const contextMenuService: IContextMenuService = {
			_serviceBrand: undefined,
			onDidShowContextMenu: Event.None,
			onDidHideContextMenu: Event.None,
			showContextMenu: delegate => contextMenuDelegate = delegate,
		};
		const { viewModel, container, widget } = createWidget({}, undefined, false, contextMenuService);
		let edits = 0;
		let timeAnchor: HTMLElement | undefined;
		const edit = toAction({ id: 'edit', label: 'Edit', run: async () => { edits++; } });
		const reschedule = toAction({ id: 'reschedule', label: 'Reschedule', run: async (anchor?: HTMLElement) => { timeAnchor = anchor; } });
		viewModel.setScheduledRequests([{ id: 'later', text: 'Scheduled', description: 'Tomorrow', attachments: [], actions: [edit, reschedule], editAction: edit }]);
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		const content = container.querySelector('.scheduled-request-text');
		assert.ok(content);
		content.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
		const actions = contextMenuDelegate?.getActions?.();
		await actions?.[0].run();
		await actions?.[1].run(contextMenuDelegate?.getActionsContext?.());
		assert.deepStrictEqual({
			ids: actions?.map(action => action.id), edits, anchored: timeAnchor === content.closest('.rendered-markdown'),
		}, { ids: ['edit', 'reschedule'], edits: 1, anchored: true });
	});

	test('scheduled message toolbar buttons remain fully hittable above the session tree row', async () => {
		const { disposables, viewModel, container, widget } = createWidget({}, undefined, true);
		container.classList.add('interactive-list');
		const host = dom.append(mainWindow.document.body, dom.$('.part.sessionspart', undefined,
			dom.$('.sessions-chat', undefined, container.parentElement!)));
		disposables.add(toDisposable(() => host.remove()));
		const clicked: string[] = [];
		const anchored: boolean[] = [];
		const actions = [
			{ id: 'edit', label: 'Edit', icon: Codicon.edit },
			{ id: 'sendNow', label: 'Send Now', icon: Codicon.newLine },
			{ id: 'reschedule', label: 'Reschedule', icon: Codicon.clock },
			{ id: 'cancel', label: 'Cancel Schedule', icon: Codicon.closeSmall },
		].map(({ id, label, icon }) => toAction({
			id, label, class: ThemeIcon.asClassName(icon), run: async (anchor?: HTMLElement) => {
				clicked.push(id);
				if (id === 'reschedule') {
					anchored.push(anchor === container.querySelector('.scheduled-request .rendered-markdown'));
				}
			},
		}));
		viewModel.setScheduledRequests([{ id: 'later', text: 'Scheduled message', description: 'Tomorrow', attachments: [], actions }]);
		widget.refresh();
		for (const width of [300, 700, 300]) {
			container.style.width = `${width}px`;
			widget.layout(300, width);
			await waitForStableLayout(widget);
			container.querySelector<HTMLElement>('.scheduled-request .rendered-markdown')!.focus();
			const buttons = container.querySelectorAll<HTMLElement>('.scheduled-request-actions .action-label');
			const requestRow = container.querySelector('.scheduled-request')?.closest('.monaco-list-row')?.classList.contains('request');
			const hittable = Array.from(buttons, button => {
				const bounds = button.getBoundingClientRect();
				const hit = mainWindow.document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 2);
				const visible = !!hit && button.contains(hit);
				hit?.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true, cancelable: true }));
				return visible;
			});
			assert.deepStrictEqual({ width, requestRow, hittable, clicked: clicked.splice(0), anchored: anchored.splice(0) }, {
				width, requestRow: true, hittable: [true, true, true, true], clicked: actions.map(action => action.id), anchored: [true],
			});
		}
	});

	test('scheduled hover toolbars only receive pointer input while visible', async () => {
		const { disposables, viewModel, container, widget } = createWidget({}, undefined, true);
		container.classList.add('interactive-list');
		const host = dom.append(mainWindow.document.body, dom.$('.part.sessionspart', undefined,
			dom.$('.sessions-chat', undefined, container.parentElement!)));
		disposables.add(toDisposable(() => host.remove()));
		viewModel.setScheduledRequests([
			{
				id: 'editing', text: 'Editing', description: 'Tomorrow', attachments: [], actions: [],
				editing: {
					text: 'Editing', runAt: '2099-01-15T10:00:00Z', description: 'Tomorrow',
					selectTime: toAction({ id: 'time', label: 'Time', run: () => { } }),
					save: async () => { }, cancel: () => { },
				},
			},
			{
				id: 'following', text: 'Next message', description: 'Tomorrow', attachments: [],
				actions: [toAction({ id: 'edit', label: 'Edit', class: ThemeIcon.asClassName(Codicon.edit), run: () => { } })],
			},
		]);
		widget.refresh();
		for (const width of [300, 700]) {
			container.style.width = `${width}px`;
			widget.layout(300, width);
			await waitForStableLayout(widget);
			const time = container.querySelector<HTMLElement>('.scheduled-request-edit-time')!;
			const toolbar = container.querySelector<HTMLElement>('.scheduled-request-actions')!;
			const receivesPointer = () => {
				const bounds = toolbar.getBoundingClientRect();
				return toolbar.contains(mainWindow.document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
			};
			time.focus();
			const resting = receivesPointer();
			toolbar.querySelector<HTMLElement>('.action-label')!.focus();
			assert.deepStrictEqual({ width, resting, focused: receivesPointer() }, { width, resting: false, focused: true });
		}
	});

	test('scheduled message editing retains the edit state across time changes and cancellation', async () => {
		const { viewModel, container, widget } = createWidget({}, undefined, true);
		const request = { id: 'later', text: 'Original', description: 'Tomorrow', attachments: [], actions: [] };
		const finish = () => {
			viewModel.setScheduledRequests([request]);
			widget.refresh();
		};
		const editing = {
			text: request.text, runAt: '2099-01-15T10:00:00Z', description: request.description,
			selectTime: toAction({
				id: 'time', label: 'Time', run: async () => {
					editing.description = 'Next week';
					viewModel.setScheduledRequests([{ ...request, editing }]);
					widget.refresh();
				}
			}),
			save: async () => finish(),
			cancel: finish,
		};
		viewModel.setScheduledRequests([{ ...request, editing }]);
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		editing.text = 'Unsaved change';
		const time = container.querySelector<HTMLElement>('.scheduled-request-edit-time')!;
		time.focus();
		time.click();
		await waitForStableLayout(widget);
		const retained = viewModel.getItems().find(isScheduledRequestVM)?.editing === editing;
		[...container.querySelectorAll<HTMLElement>('.scheduled-request-editing .monaco-button')].find(button => button.textContent === 'Cancel')!.click();
		await waitForStableLayout(widget);
		assert.deepStrictEqual({
			retained, text: editing.text, description: editing.description, editing: !!container.querySelector('.scheduled-request-editing'),
		}, { retained: true, text: 'Unsaved change', description: 'Next week', editing: false });
	});

	test('revealing a virtualized scheduled edit focuses its inline editor and preserves the main composer draft', async () => {
		const { disposables, model, viewModel, container, widget } = createWidget({}, undefined, true);
		container.style.position = 'fixed';
		for (let index = 0; index < 12; index++) {
			const text = `Earlier question ${index}`;
			const request = model.addRequest({
				text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Earlier response') });
			request.response!.complete();
		}
		const request = { id: 'later', text: 'Scheduled message', description: 'Tomorrow', attachments: [], actions: [] };
		const following = { ...request, id: 'following', text: 'A different scheduled message' };
		viewModel.setScheduledRequests([request, following]);
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.scrollTop = 0;
		await waitForStableLayout(widget);
		assert.strictEqual(container.querySelector('.scheduled-request'), null, 'The scheduled rows must start outside the virtualized viewport');

		const editorServices = createCodeEditorServices(disposables);
		const createEditor = (element: HTMLElement, text: string) => {
			const editor = disposables.add(editorServices.createInstance(CodeEditorWidget, element, { dimension: { width: 450, height: 80 } }, { isSimpleWidget: true, contributions: [] }));
			editor.setModel(disposables.add(instantiateTextModel(editorServices, text)));
			return editor;
		};
		const composerElement = dom.append(mainWindow.document.body, dom.$('div', { style: 'position:fixed;top:320px;width:450px;height:80px' }));
		disposables.add(toDisposable(() => composerElement.remove()));
		const composer = createEditor(composerElement, 'Unrelated composer draft');
		const inputContainer = dom.$('.chat-edit-input-container');
		const editor = createEditor(dom.append(inputContainer, dom.$('div')), '');
		const attachments: IChatRequestVariableEntry[] = [];
		const input = {
			inputEditor: editor, onDidChangeDraft: Event.None,
			attachmentModel: { attachments, onDidChange: Event.None, addContext: (...entries: IChatRequestVariableEntry[]) => attachments.push(...entries) },
			setValue: (text: string) => editor.setValue(text),
			focus: () => editor.focus(),
		};
		const chatWidget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), {
			_viewModel: viewModel, listWidget: widget, inputContainer,
			_editingDisposables: disposables.add(new MutableDisposable<DisposableStore>()),
			_editingAutoScrollHold: disposables.add(new MutableDisposable<IDisposable>()),
			getContrib: () => undefined,
			createInlineInput: (item: IChatListItemTemplate) => item.requestTimestampContainer.before(inputContainer),
		});
		Object.defineProperties(chatWidget, {
			inlineInputPart: { value: input },
			inputPart: {
				value: {
					inputEditor: composer, focus: () => composer.focus(), setValue: (text: string) => composer.setValue(text),
					toggleChatInputOverlay: () => { }, dnd: { setDisabledOverlay: () => { } }, onDidClickOverlay: Event.None,
				}
			},
		});
		const render = Reflect.get(ChatWidget.prototype, 'renderScheduledRequestInput') as (this: ChatWidget, item: IChatListItemTemplate, request: IChatScheduledRequestViewModel) => void;
		disposables.add(widget.onDidRerender(item => {
			if (isScheduledRequestVM(item.currentElement) && item.currentElement.editing) {
				render.call(chatWidget, item, item.currentElement);
			}
		}));
		const editing: IChatScheduledRequestEditing = {
			text: request.text, runAt: '2099-01-15T10:00:00Z', description: request.description,
			selectTime: toAction({ id: 'time', label: 'Time', run: () => { } }),
			save: async () => { }, cancel: () => { },
		};
		// Do not refresh here: ChatWidget must flush the batched model change before revealing.
		viewModel.setScheduledRequests([{ ...request, editing }, following]);
		chatWidget.revealScheduledRequest(request.id);
		await waitForStableLayout(widget);
		const row = widget.getTemplateDataForRequestId('scheduled:later');
		assert.ok(row?.rowContainer.contains(editor.getDomNode()!) && editor.hasTextFocus());
		editor.setValue('Unsaved scheduled edit');
		composer.focus();
		chatWidget.revealScheduledRequest(request.id);
		await waitForStableLayout(widget);
		assert.deepStrictEqual({
			scrolled: widget.scrollTop > 0, inlineFocused: editor.hasTextFocus(),
			inline: editor.getValue(), editing: editing.text, composer: composer.getValue(),
		}, {
			scrolled: true, inlineFocused: true,
			inline: 'Unsaved scheduled edit', editing: 'Unsaved scheduled edit', composer: 'Unrelated composer draft',
		});
	});

	test('provides registered menu commands with the link context', async () => {
		let contextMenuDelegate: IContextMenuDelegate | IContextMenuMenuDelegate | undefined;
		const contextMenuService: IContextMenuService = {
			_serviceBrand: undefined,
			onDidShowContextMenu: Event.None,
			onDidHideContextMenu: Event.None,
			showContextMenu: delegate => contextMenuDelegate = delegate,
		};
		const editorResolverService = upcastPartial<IEditorResolverService>({
			getEditors: () => [{
				id: 'test.editor',
				label: 'Test Editor',
				priority: {
					editor: RegisteredEditorPriority.option,
					diff: RegisteredEditorPriority.option,
					merge: RegisteredEditorPriority.option,
				},
			}],
		});
		const { model, container, widget, contextKeyService } = createWidget({}, undefined, false, contextMenuService, editorResolverService);
		const createOverlay = sinon.spy(contextKeyService, 'createOverlay');
		const requestText = 'Show documentation';
		const request = model.addRequest({
			text: requestText,
			parts: [new ChatRequestTextPart(new OffsetRange(0, requestText.length), new Range(1, 1, 1, requestText.length + 1), requestText)]
		}, { variables: [] }, 0);
		model.acceptResponseProgress(request, {
			kind: 'markdownContent',
			content: new MarkdownString('[Documentation](file:///workspace/README.md)'),
		});
		request.response?.complete();
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);

		const link = container.querySelector('a[data-href="file:///workspace/README.md"]');
		assert.ok(link);
		link.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));

		const menuDelegate = contextMenuDelegate as IContextMenuMenuDelegate | undefined;
		const withoutSelection = new Map(createOverlay.lastCall.args[0]).get(ChatContextKeys.contextMenuHasResponseSelection.key);
		const actionContext = menuDelegate?.getActionsContext?.();
		if (!isChatContextMenuActionContext(actionContext)) {
			assert.fail('Expected a chat context menu action context.');
		}
		assert.deepStrictEqual({
			linkTarget: actionContext.linkTarget,
			itemKind: isResponseVM(actionContext.item) ? 'response' : 'other',
		}, {
			linkTarget: 'file:///workspace/README.md',
			itemKind: 'response',
		});

		const selection = mainWindow.getSelection();
		assert.ok(selection);
		store.add(toDisposable(() => selection.removeAllRanges()));
		const range = mainWindow.document.createRange();
		range.selectNodeContents(link);
		selection.removeAllRanges();
		selection.addRange(range);
		link.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
		const selectionDelegate = contextMenuDelegate as IContextMenuMenuDelegate | undefined;
		const selectionContext = selectionDelegate?.getActionsContext?.();
		if (!isChatContextMenuActionContext(selectionContext)) {
			assert.fail('Expected a chat context menu action context.');
		}
		selection.removeAllRanges();
		assert.deepStrictEqual({
			text: selectionContext.responseSelection?.text,
			response: selectionContext.responseSelection?.response === selectionContext.item,
			hasSelection: new Map(createOverlay.lastCall.args[0]).get(ChatContextKeys.contextMenuHasResponseSelection.key),
			withoutSelection,
		}, { text: 'Documentation', response: true, hasSelection: true, withoutSelection: false });
	});

	test('shows Open With only for resources backed by a file system provider', () => {
		const editorResolverService = upcastPartial<IEditorResolverService>({
			getEditors: () => [{
				id: 'test.editor',
				label: 'Test Editor',
				priority: {
					editor: RegisteredEditorPriority.option,
					diff: RegisteredEditorPriority.option,
					merge: RegisteredEditorPriority.option,
				},
			}],
		});
		const fileService = upcastPartial<IFileService>({
			hasProvider: () => true,
		});
		assert.deepStrictEqual({
			file: shouldShowChatLinkOpenWith(URI.file('/workspace/README.md'), fileService, editorResolverService),
			https: shouldShowChatLinkOpenWith(URI.parse('https://google.com'), fileService, editorResolverService),
			http: shouldShowChatLinkOpenWith(URI.parse('http://example.com'), fileService, editorResolverService),
		}, {
			file: true,
			https: false,
			http: false,
		});
	});

	for (const isSessionsWindow of [false, true]) {
		for (const gesture of isMacintosh ? ['contextmenu', 'Shift+F10'] : ['contextmenu', 'ContextMenu', 'Shift+F10']) {
			for (const { resource, linkType } of [
				{ resource: URI.file('/workspace/my file.ts').with({ query: 'provider=value' }), linkType: undefined },
				{ resource: URI.parse('vscode-remote://host/workspace/my%20file.ts?provider=value'), linkType: 'file' },
				{ resource: toAgentHostUri(URI.file('/workspace/my file.ts').with({ query: 'provider=value' }), 'remote-host'), linkType: 'skill' },
			]) {
				test(`composes ${resource.scheme} file and transcript actions via ${gesture} (sessions=${isSessionsWindow})`, async () => {
					let menuDelegate: IContextMenuDelegate | IContextMenuMenuDelegate | undefined;
					const contextMenuService = upcastPartial<IContextMenuService>({
						showContextMenu: delegate => { menuDelegate = delegate; },
					});
					const editorResolverService = upcastPartial<IEditorResolverService>({
						getEditors: () => [{ id: 'test.editor', label: 'Test Editor', priority: { editor: RegisteredEditorPriority.option, diff: RegisteredEditorPriority.option, merge: RegisteredEditorPriority.option } }],
					});
					const { instantiationService, model, widget, container } = createWidget({}, undefined, isSessionsWindow, contextMenuService, editorResolverService);
					sinon.stub(instantiationService.get(IFileService), 'hasProvider').callsFake(uri => uri.scheme === resource.scheme);
					const invocations: { id: string; resource?: string; linkTarget?: string }[] = [];
					instantiationService.stub(ICommandService, {
						executeCommand: async (id, arg) => {
							invocations.push(URI.isUri(arg) ? { id, resource: arg.toString() } : isChatContextMenuActionContext(arg) ? { id, linkTarget: arg.linkTarget } : { id });
						},
					});
					const menuService = store.add(instantiationService.createInstance(MenuService));
					sinon.stub(instantiationService.get(IMenuService), 'getMenuActions').callsFake((...args) => menuService.getMenuActions(...args));
					const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
					sinon.stub(instantiationService.get(IContextKeyService), 'createOverlay').callsFake(overlay => contextKeyService.createOverlay(overlay));
					const target = resource.with({ query: linkType ? `${resource.query}&vscodeLinkType=${linkType}` : resource.query, fragment: 'L42,7' }).toString();
					const request = model.addRequest({
						text: 'Show source',
						parts: [new ChatRequestTextPart(new OffsetRange(0, 11), new Range(1, 1, 1, 12), 'Show source')],
					}, { variables: [] }, 0);
					model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`[Source](<${target}>)`) });
					request.response?.complete();
					widget.refresh();
					widget.layout(300, 500);
					await waitForStableLayout(widget);
					const link = Array.from(container.querySelectorAll('a')).find(anchor => anchor.getAttribute('data-href') === target)!;
					if (gesture === 'contextmenu') {
						link.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
					} else {
						widget.focusLastItem();
						link.focus();
						for (const type of ['keydown', 'keyup']) {
							link.dispatchEvent(new mainWindow.KeyboardEvent(type, { key: gesture === 'ContextMenu' ? 'ContextMenu' : 'F10', keyCode: gesture === 'ContextMenu' ? 93 : 121, shiftKey: gesture === 'Shift+F10', bubbles: true, cancelable: true }));
						}
					}
					const menu = menuDelegate as IContextMenuMenuDelegate | undefined;
					assert.ok(menu);
					const actionContext = menu.getActionsContext?.();
					const actions = menu.getActions?.() ?? [];
					const reveal = actions.find(action => action.id === REVEAL_IN_EXPLORER_COMMAND_ID);
					const copy = actions.find(action => action.id === 'workbench.action.chat.copyLink');
					assert.ok(reveal && copy);
					await reveal.run(actionContext);
					await copy.run(actionContext);
					assert.deepStrictEqual({
						actions: actions.filter(action => action === reveal || action === copy).map(action => action.id),
						invocations,
						openWith: menu.contextKeyService?.getContextKeyValue(ChatContextKeys.contextMenuHasAvailableEditors.key),
						text: link.textContent,
						href: link.getAttribute('data-href'),
					}, {
						actions: [REVEAL_IN_EXPLORER_COMMAND_ID, 'workbench.action.chat.copyLink'],
						invocations: [{ id: REVEAL_IN_EXPLORER_COMMAND_ID, resource: resource.toString() }, { id: 'workbench.action.chat.copyLink', linkTarget: target }],
						openWith: true,
						text: 'Source',
						href: target,
					});
				});
			}
		}
	}

	for (const target of ['https://example.com', 'https:////example.com', `${AGENT_HOST_SCHEME}://unavailable/file.ts`]) {
		test(`keeps the transcript menu without filesystem actions for ${target}`, async () => {
			let menuDelegate: IContextMenuDelegate | IContextMenuMenuDelegate | undefined;
			const contextMenuService = upcastPartial<IContextMenuService>({
				showContextMenu: delegate => { menuDelegate = delegate; },
			});
			const { instantiationService, model, widget, container } = createWidget({}, undefined, false, contextMenuService);
			const getMenuActions = sinon.spy(instantiationService.get(IMenuService), 'getMenuActions');
			const request = model.addRequest({
				text: 'Show link',
				parts: [new ChatRequestTextPart(new OffsetRange(0, 9), new Range(1, 1, 1, 10), 'Show link')],
			}, { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`[Link](<${target}>)`) });
			request.response?.complete();
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const link = Array.from(container.querySelectorAll('a')).find(anchor => anchor.getAttribute('data-href') === target)!;
			link.dispatchEvent(new mainWindow.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
			menuDelegate?.getActions?.();
			const context = menuDelegate?.getActionsContext?.();
			assert.deepStrictEqual({
				menus: getMenuActions.args.map(([id]) => id),
				linkTarget: isChatContextMenuActionContext(context) ? context.linkTarget : undefined,
			}, { menus: [MenuId.ChatContext], linkTarget: target });
		});
	}

	function createWidget(options: IChatListWidgetOptions = {}, configure?: (configurationService: TestConfigurationService, instantiationService: TestInstantiationService) => void, isSessionsWindow = false, contextMenuService?: IContextMenuService, editorResolverService?: IEditorResolverService, sessionResource?: URI) {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const configurationService = new TestConfigurationService();
		configurationService.setUserConfiguration('editor', { fontFamily: 'monospace', fontLigatures: false, accessibilitySupport: 'off' });
		configurationService.setUserConfiguration('chat', {
			editor: { fontSize: 13, fontFamily: 'default', fontWeight: 'normal', lineHeight: 0, wordWrap: 'on' },
		});
		configurationService.setUserConfiguration(ChatConfiguration.IncrementalRendering, false);
		configurationService.setUserConfiguration(ChatConfiguration.HtmlPreviewEnabled, true);
		configurationService.setUserConfiguration(ChatConfiguration.CollapseCompletedResponses, true);
		configurationService.setUserConfiguration('chat.checkpoints.enabled', false);
		configurationService.setUserConfiguration('chat.checkpoints.showFileChanges', false);
		configurationService.setUserConfiguration(ChatConfiguration.Verbose, false);
		instantiationService.stub(IConfigurationService, configurationService);
		configure?.(configurationService, instantiationService);
		instantiationService.stub(IChatService, new MockChatService());
		instantiationService.stub(ILanguageModelToolsService, disposables.add(new MockLanguageModelToolsService()));
		instantiationService.stub(IChatSessionsService, new MockChatSessionsService());
		if (contextMenuService) {
			instantiationService.stub(IContextMenuService, contextMenuService);
		}
		if (editorResolverService) {
			instantiationService.stub(IEditorResolverService, editorResolverService);
		}
		instantiationService.stub(IChatModelFeedbackSurveyService, new MockChatModelFeedbackSurveyService());
		instantiationService.stub(IChatAgentService, disposables.add(instantiationService.createInstance(ChatAgentService)));
		instantiationService.stub(IChatAttachmentWidgetRegistry, new ChatAttachmentWidgetRegistry());
		instantiationService.stub(IAiEditTelemetryService, { createSuggestionId: () => EditSuggestionId.newId() });
		instantiationService.stub(IChatOutputRendererService, {
			_serviceBrand: undefined,
			registerRenderer: () => toDisposable(() => { }),
			hasCodeBlockRenderer: () => false,
			renderOutputPart: async () => { throw new Error('Unexpected output render'); },
			renderCodeBlock: async () => { throw new Error('Unexpected code block render'); },
		});
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		instantiationService.stub(IViewDescriptorService, {
			onDidChangeLocation: Event.None,
			onDidChangeContainer: Event.None,
			getViewLocationById: () => null,
		});
		instantiationService.stub(IAccessibleViewService, { getOpenAriaHint: () => '' });
		instantiationService.stub(IChatAccessibilityService, {
			acceptRequest: () => { },
			disposeRequest: () => { },
			acceptResponse: () => { },
			acceptElicitation: () => { },
		});
		if (isSessionsWindow) {
			instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true } as Partial<IWorkbenchEnvironmentService>);
			instantiationService.stub(IChatSideChatService, {
				observeSideChatOrigin: () => constObservable(undefined),
				revealSideChatSource: async () => { },
			} as Partial<IChatSideChatService>);
		}

		const model = disposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true, resource: sessionResource }));
		const viewModel = disposables.add(instantiationService.createInstance(ChatViewModel, model, undefined));
		const container = mainWindow.document.createElement('div');
		container.style.position = 'absolute';
		container.style.insetBlockStart = '0px';
		container.style.insetInlineStart = '0px';
		container.style.width = '500px';
		container.style.height = '300px';
		container.classList.add('monaco-reduce-motion');
		if (isSessionsWindow) {
			const sessionContainer = mainWindow.document.createElement('div');
			sessionContainer.classList.add('interactive-session');
			sessionContainer.appendChild(container);
			mainWindow.document.body.appendChild(sessionContainer);
			disposables.add(toDisposable(() => sessionContainer.remove()));
		} else {
			mainWindow.document.body.appendChild(container);
		}
		disposables.add(toDisposable(() => container.remove()));

		const editorOptions = disposables.add(instantiationService.createInstance(ChatEditorOptions, undefined, 'foreground', 'chat.requestEditor.background', 'chat.responseEditor.background'));
		const widget = disposables.add(instantiationService.createInstance(TestChatListWidget, container, {
			currentChatMode: () => ChatModeKind.Agent,
			location: ChatAgentLocation.Chat,
			editorOptions,
			...options,
		}));
		widget.setViewModel(viewModel);
		widget.setVisible(true);
		return { disposables, instantiationService, configurationService, model, viewModel, container, widget, contextKeyService: instantiationService.get(IContextKeyService) };
	}

	test('code blocks of queued messages stay inside their bubble beside the prompt timeline gutter', async () => {
		const { model, container, widget, disposables } = createWidget();
		const session = dom.append(mainWindow.document.body, dom.$('.interactive-session'));
		disposables.add(toDisposable(() => session.remove()));
		for (const size of [6, 16, 24]) {
			session.style.setProperty(`--vscode-spacing-size${size * 10}`, `${size}px`);
		}
		session.appendChild(container);
		container.classList.add('interactive-list');
		const layout = (width: number) => {
			container.style.width = `${width}px`;
			widget.layout(300, width);
		};
		const setGutter = (enabled: boolean) => {
			session.classList.toggle('prompt-timeline-host', enabled);
			session.classList.toggle('prompt-timeline-with-gutter', enabled);
			session.classList.toggle('prompt-timeline-with-gutter-handle', enabled);
			widget.updateRendererOptions({ pendingRequestExtraHorizontalPadding: enabled ? 12 : 0 });
		};
		const text = `\`\`\`ts\n${'const value = 1; '.repeat(20)}\n\`\`\``;
		model.addPendingRequest(new ChatRequestModel({
			session: model,
			message: { text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 3, 4), text)] },
			variableData: { variables: [] },
			timestamp: 0,
		}), ChatRequestQueueKind.Queued, {});
		const measure = async () => {
			await waitForStableLayout(widget);
			const codeBlock = container.querySelector<HTMLElement>('.pending-request .interactive-result-code-block');
			const editor = codeBlock?.querySelector<HTMLElement>('.monaco-editor');
			const bubble = codeBlock?.closest<HTMLElement>('.rendered-markdown');
			assert.ok(codeBlock && editor && bubble);
			const bubbleRight = bubble.getBoundingClientRect().right - parseFloat(dom.getWindow(bubble).getComputedStyle(bubble).paddingRight);
			return { width: editor.clientWidth, overflow: Math.round(editor.getBoundingClientRect().right - bubbleRight) };
		};

		setGutter(true);
		widget.refresh();
		layout(500);
		const initial = await measure();
		layout(400);
		const resized = await measure();
		setGutter(false);
		const withoutGutter = await measure();
		setGutter(true);
		const withGutter = await measure();

		assert.deepStrictEqual({ initial, resized, withoutGutter, withGutter }, {
			initial: { width: 422, overflow: 0 },
			resized: { width: 322, overflow: 0 },
			withoutGutter: { width: 334, overflow: 0 },
			withGutter: { width: 322, overflow: 0 },
		});
	});

	test('renders a suggested request as a row of its own, not a pending request, and updates it when its contents change', async () => {
		const { model, viewModel, container, widget, disposables } = createWidget();
		const changed = disposables.add(new Emitter<URI>());
		let drafts = [{ id: 'd', session: model.sessionResource, text: 'Before text', label: 'Before label', warning: 'Before warning', createdAt: 0 }];
		viewModel.setSuggestedRequestSource({ getSuggestedRequests: () => drafts, onDidChangeSuggestedRequests: changed.event });
		widget.layout(300, 500);
		widget.refresh();
		await waitForStableLayout(widget);
		const row = () => container.querySelector('.interactive-item-container.suggested-request');
		assert.deepStrictEqual({
			text: row()?.querySelector('.suggested-request-text')?.textContent, label: row()?.querySelector('.suggested-request-label')?.textContent,
			pending: row()?.classList.contains('pending-request'), dividers: container.querySelectorAll('.pending-divider').length,
			actionsInRow: !!row()?.querySelector('.suggested-request-header .suggested-request-actions'),
		}, { text: 'Before text', label: 'Before label', pending: false, dividers: 0, actionsInRow: true });

		drafts = [{ ...drafts[0], text: 'After text', label: 'After label', warning: 'After warning' }];
		changed.fire(model.sessionResource);
		widget.refresh();
		await waitForStableLayout(widget);
		assert.deepStrictEqual([row()?.querySelector('.suggested-request-text')?.textContent, row()?.querySelector('.suggested-request-label')?.textContent, row()?.querySelector('.suggested-request-warning')?.getAttribute('aria-label')],
			['After text', 'After label', 'After warning']);
	});

	for (const complete of [false, true]) {
		test(`renders a newly opened large response once when measured preceding rows push it out of the initial viewport (complete=${complete})`, async () => {
			const { instantiationService, model, viewModel, widget, container } = createWidget({ defaultElementHeight: 40 }, configuration => {
				configuration.setUserConfiguration(ChatConfiguration.CollapseCompletedResponses, false);
			}, true, undefined, undefined, URI.from({ scheme: SessionType.AgentHostCopilot, path: '/large-response' }));
			instantiationService.stub(IChatResponseFileChangesService, {
				getChangesForRequest: () => constObservable([]),
				getFileEditsForRequest: () => constObservable([]),
			});
			const addRequest = (text: string) => model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			const earlier = addRequest('Earlier request');
			model.acceptResponseProgress(earlier, { kind: 'markdownContent', content: new MarkdownString(Array.from({ length: 60 }, (_, index) => `- Earlier result ${index}`).join('\n')) });
			earlier.response!.complete();
			const latest = addRequest('Latest request');
			model.acceptResponseProgress(latest, { kind: 'markdownContent', content: new MarkdownString(Array.from({ length: 100 }, (_, index) => `- Latest result ${index}`).join('\n')) });
			if (complete) {
				latest.response!.complete();
			}
			const response = viewModel.getItems().find(item => isResponseVM(item) && item.requestId === latest.id);
			assert.ok(response);
			const rendered = sinon.spy(ChatListItemRenderer.prototype, 'renderElement');
			widget.layout(300, 500);
			widget.refresh();
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				renders: rendered.getCalls().filter(call => call.args[0].element === response).length,
				finalVisible: container.textContent?.includes('Latest result 99'),
				atBottom: widget.isScrolledToBottom,
			}, { renders: 1, finalVisible: true, atBottom: true });
		});
	}

	test('consumed steering messages have no empty response or checkpoint spacer between them', async () => {
		const { model, viewModel, container, widget } = createWidget({}, configuration => {
			configuration.setUserConfiguration(ChatConfiguration.CheckpointsEnabled, true);
			configuration.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
		}, true);
		container.style.setProperty('--vscode-chat-font-size-body-m', '13px');
		container.style.setProperty('--vscode-spacing-size160', '16px');
		container.style.setProperty('--vscode-spacing-size60', '6px');
		const message = (text: string) => ({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		});
		for (const text of ['say bar', 'say baz']) {
			model.addPendingRequest(new ChatRequestModel({
				session: model, message: message(text), variableData: { variables: [] }, timestamp: 0,
			}), ChatRequestQueueKind.Steering, {});
		}
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		const gap = () => {
			const bubbles = container.querySelectorAll('.monaco-list-row .interactive-request .rendered-markdown');
			assert.strictEqual(bubbles.length, 2);
			return bubbles[1].getBoundingClientRect().top - bubbles[0].getBoundingClientRect().bottom;
		};
		const pendingGap = gap();
		model.replacePendingRequests([]);
		const first = model.addRequest(message('say bar'), { variables: [] }, 0);
		first.response!.complete();
		const second = model.addRequest(message('say baz'), { variables: [] }, 0);
		model.acceptResponseProgress(second, { kind: 'markdownContent', content: new MarkdownString('bar and baz') });
		second.response!.complete();
		widget.refresh();
		await waitForStableLayout(widget);
		const timestampHeight = container.querySelector('.monaco-list-row .interactive-request .chat-request-timestamp-container')!.getBoundingClientRect().height;
		assert.deepStrictEqual({
			messages: viewModel.getItems().filter(isRequestVM).map(request => request.messageText),
			responseCount: viewModel.getItems().filter(isResponseVM).length,
			compact: Math.abs(gap() - pendingGap - timestampHeight) <= 1,
		}, { messages: ['say bar', 'say baz'], responseCount: 1, compact: true }, `Bubble gap: pending=${pendingGap}, timestamp=${timestampHeight}, consumed=${gap()}`);
	});

	for (const { kind, isSystemInitiated } of [
		{ kind: ChatRequestQueueKind.Queued, isSystemInitiated: false },
		{ kind: ChatRequestQueueKind.Steering, isSystemInitiated: false },
		{ kind: ChatRequestQueueKind.Steering, isSystemInitiated: true },
	]) {
		test(`pending messages retain their existing fractional row measurements (${kind}, system=${isSystemInitiated})`, async () => {
			const { model, container, widget } = createWidget({}, undefined, true);
			const message = (text: string) => ({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			});
			const request = model.addRequest(message('Review the changes'), { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Reviewing the changes.') });
			model.addPendingRequest(new ChatRequestModel({
				session: model,
				message: message('Summarize the findings'),
				variableData: { variables: [] },
				isSystemInitiated,
			}), kind, { isSystemInitiated });
			widget.refresh();
			widget.layout(600, 500);
			await waitForStableLayout(widget);
			const rows = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')];
			assert.strictEqual(rows.length, 4);
			const content = rows.map(row => row.querySelector<HTMLElement>('.interactive-item-container')!);
			for (const element of content) {
				element.style.height = `${Math.ceil(element.getBoundingClientRect().height) + 0.25}px`;
			}
			widget.layout(600, 501);
			assert.deepStrictEqual({
				fractions: content.map(element => element.getBoundingClientRect().height % 1),
				allocatedHeights: rows.map(row => row.getBoundingClientRect().height),
			}, {
				fractions: content.map(() => 0.25),
				allocatedHeights: content.map(element => element.offsetHeight),
			});
		});
	}

	test('empty intermediate responses retain errors, cancellation, and streaming state', () => {
		const { model, viewModel } = createWidget();
		const addRequest = () => model.addRequest({
			text: 'test', parts: [new ChatRequestTextPart(new OffsetRange(0, 4), new Range(1, 1, 1, 5), 'test')],
		}, { variables: [] }, 0);
		const empty = addRequest();
		empty.response!.complete();
		const failed = addRequest();
		failed.response!.setResult({ errorDetails: { message: 'Request failed' } });
		failed.response!.complete();
		const cancelled = addRequest();
		cancelled.response!.cancel();
		const streaming = addRequest();
		const final = addRequest();
		final.response!.complete();
		assert.deepStrictEqual(viewModel.getItems().filter(isResponseVM).map(response => response.requestId), [
			failed.id, cancelled.id, streaming.id, final.id,
		]);
	});

	function stubHtmlPreviewWebviews(instantiationService: ReturnType<typeof workbenchInstantiationService>) {
		const webviews: { marker: HTMLElement; disposed: boolean }[] = [];
		instantiationService.stub(IChatLayoutService, store.add(instantiationService.createInstance(ChatLayoutService)));
		const states = new Map<string, IOutputPartState>();
		instantiationService.stub(IChatOutputPartStateCache, {
			get: key => states.get(key),
			set: (key, state) => states.set(key, state),
		});
		instantiationService.stub(IChatWidgetService, { getWidgetBySessionResource: () => undefined });
		instantiationService.stub(IWebviewService, {
			createWebviewElement: () => {
				const state = { marker: dom.$('div'), disposed: false };
				webviews.push(state);
				return new class extends mock<IWebviewElement>() {
					override readonly onFatalError = Event.None;
					override readonly onDidWheel = Event.None;
					override readonly intrinsicContentSize = constObservable({ width: 500, height: 180 });
					override setHtml(): void { }
					override setContextKeyService(): void { }
					override mountTo(parent: HTMLElement): void {
						parent.appendChild(state.marker);
					}
					override reinitializeAfterDismount(): void { }
					override dispose(): void {
						state.disposed = true;
						state.marker.remove();
					}
				}();
			},
		});
		return webviews;
	}

	test('HTML preview Find reveals matching source and ignores preview controls', async () => {
		const { disposables, instantiationService, model, viewModel, container, widget } = createWidget({ rendererOptions: { renderHtmlPreviews: true } }, undefined, true);
		stubHtmlPreviewWebviews(instantiationService);
		const text = 'Report';
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		}, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('```html-preview\n<p>FindNeedle</p>\n```\n\nShow Source refers to the artifact.') });
		request.response?.complete();
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		const host: IChatFindHost = {
			transcriptDomNode: widget.domNode,
			getItems: () => viewModel.getItems(),
			onDidChangeContent: Event.None,
			reveal: (item, relativeTop) => widget.reveal(item, relativeTop),
			getTemplateDataForRequestId: id => widget.getTemplateDataForRequestId(id),
			onDidRerenderRow: widget.onDidRerender,
			editorsInUse: () => widget.editorsInUse(),
			getCodeBlockInfoForEditor: uri => widget.getCodeBlockInfoForEditor(uri),
			getScrollTop: () => widget.scrollTop,
			setScrollTop: top => { widget.scrollTop = top; },
			getRenderHeight: () => widget.renderHeight,
			getViewportAnchorItemId: () => widget.lastVisibleItem?.id,
		};
		const find = disposables.add(instantiationService.createInstance(ChatFindWidget, host));
		find.show('Show Source');
		await retry(async () => {
			const current = mainWindow.CSS.highlights.get('chat-find-current-match');
			assert.ok(current && current.size > 0);
		}, 10, 50);
		const ranges = [...mainWindow.CSS.highlights.get('chat-find-current-match')!];
		const sourceStillHidden = container.querySelector<HTMLElement>('.chat-html-preview-source')?.hidden;
		find.show('FindNeedle');
		await retry(async () => {
			assert.strictEqual(container.querySelector<HTMLElement>('.chat-html-preview-source')?.hidden, false);
		}, 10, 50);
		await waitForStableLayout(widget);
		const findKeepsFocus = mainWindow.document.activeElement === find.getDomNode().querySelector('input');
		const sourceVisible = container.querySelector<HTMLElement>('.chat-html-preview-source')!.getBoundingClientRect().height > 0;
		assert.deepStrictEqual({
			sourceStillHidden,
			findKeepsFocus,
			sourceVisible,
			matchParents: ranges.map(range => range.startContainer.parentElement?.tagName),
		}, { sourceStillHidden: true, findKeepsFocus: true, sourceVisible: true, matchParents: ['P'] });
		find.hide();
	});

	for (const supportsHtmlPreviews of [false, true]) {
		test(`updates existing responses when HTML previews are enabled or disabled (supported: ${supportsHtmlPreviews})`, async () => {
			const { instantiationService, configurationService, model, container, widget } = createWidget(
				{ rendererOptions: { renderHtmlPreviews: supportsHtmlPreviews } },
				configuration => configuration.setUserConfiguration(ChatConfiguration.HtmlPreviewEnabled, false),
				true,
			);
			const webviews = stubHtmlPreviewWebviews(instantiationService);
			const text = 'Show a report';
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('```html-preview\n<h1>Report</h1>\n```') });
			request.response?.complete();
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const state = () => ({
				preview: !!container.querySelector('.chat-html-preview'),
				source: [...container.querySelectorAll('.view-line')].some(line => !line.closest('[hidden]') && line.textContent?.includes('<h1>Report</h1>')),
				activeWebviews: webviews.filter(webview => !webview.disposed && webview.marker.isConnected).length,
			});
			const states = [state()];
			for (const enabled of [true, false, true]) {
				await configurationService.setUserConfiguration(ChatConfiguration.HtmlPreviewEnabled, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
					affectedKeys: new Set([ChatConfiguration.HtmlPreviewEnabled]),
					affectsConfiguration: key => key === ChatConfiguration.HtmlPreviewEnabled,
				}));
				await waitForStableLayout(widget);
				states.push(state());
			}
			assert.deepStrictEqual(states, [false, true, false, true].map(enabled => ({
				preview: supportsHtmlPreviews && enabled,
				source: !supportsHtmlPreviews || !enabled,
				activeWebviews: supportsHtmlPreviews && enabled ? 1 : 0,
			})));
		});
	}

	test('recreates detached HTML webviews when scrolling a response back into view', async () => {
		const { instantiationService, model, viewModel, container, widget } = createWidget({ rendererOptions: { renderHtmlPreviews: true } }, undefined, true);
		const webviews = stubHtmlPreviewWebviews(instantiationService);
		const addRequest = (text: string) => model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		}, { variables: [] }, 0);
		const request = addRequest('Show an HTML report');
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('```html-preview\n<h1>Report</h1>\n```') });
		request.response?.complete();
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		const initialWebview = webviews.find(webview => webview.marker.isConnected)!;
		const parent = container.parentElement!;
		widget.setVisible(false);
		const disposedWhenHidden = initialWebview.disposed;
		container.remove();
		parent.appendChild(container);
		widget.setVisible(true);
		await waitForStableLayout(widget);
		const retainedViewReplaced = initialWebview.disposed && webviews.find(webview => webview.marker.isConnected) !== initialWebview;
		const response = viewModel.getItems().find(isResponseVM)!;
		for (let index = 0; index < 8; index++) {
			const followup = addRequest(`Follow-up ${index}`);
			model.acceptResponseProgress(followup, { kind: 'markdownContent', content: new MarkdownString(`Response ${index}.\n\n`.repeat(20)) });
			followup.response?.complete();
		}
		widget.refresh();
		widget.reveal(response, 0);
		await waitForStableLayout(widget);

		const returnedPreviews: { replaced: boolean; oldDisposed: boolean; disposedWhileOffscreen: boolean }[] = [];
		for (let pass = 0; pass < 3; pass++) {
			const previous = webviews.find(webview => webview.marker.isConnected)!;
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			assert.strictEqual(container.querySelector('.chat-html-preview'), null, 'The preview must actually leave the rendered viewport');
			const disposedWhileOffscreen = previous.disposed;
			const width = pass % 2 === 0 ? 360 : 500;
			container.style.width = `${width}px`;
			widget.layout(300, width);
			await waitForStableLayout(widget);
			widget.reveal(response, 0);
			await waitForStableLayout(widget);
			const visible = webviews.find(webview => webview.marker.isConnected);
			assert.ok(visible);
			returnedPreviews.push({ replaced: visible !== previous, oldDisposed: previous.disposed, disposedWhileOffscreen });
		}
		const originalPreview = container.querySelector<HTMLElement>('.chat-html-preview')!;
		let previewMenu: Parameters<IContextMenuService['showContextMenu']>[0] | undefined;
		const contextMenu = sinon.stub(instantiationService.get(IContextMenuService), 'showContextMenu').callsFake(delegate => { previewMenu = delegate; });
		originalPreview.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		await previewMenu!.getActions!().find(action => action.id === 'chat.htmlPreview.source')!.run();
		contextMenu.restore();
		for (let index = 0; index < 12; index++) {
			const followup = addRequest(`Short follow-up ${index}`);
			model.acceptResponseProgress(followup, { kind: 'markdownContent', content: new MarkdownString('Short response.') });
			followup.response?.complete();
		}
		widget.refresh();
		widget.scrollToEnd();
		await waitForStableLayout(widget);
		assert.strictEqual(container.querySelector('.chat-html-preview'), null);
		widget.reveal(response, 0);
		await waitForStableLayout(widget);
		const restoredPreview = container.querySelector<HTMLElement>('.chat-html-preview')!;
		assert.deepStrictEqual({
			disposedWhenHidden,
			retainedViewReplaced,
			returnedPreviews,
			recycled: restoredPreview !== originalPreview,
			sourceHidden: restoredPreview.querySelector<HTMLElement>('.chat-html-preview-source')?.hidden,
			reservedHeight: restoredPreview.querySelector<HTMLElement>('.chat-html-preview-content')?.style.height,
		}, {
			disposedWhenHidden: true,
			retainedViewReplaced: true,
			returnedPreviews: Array.from({ length: 3 }, () => ({ replaced: true, oldDisposed: true, disposedWhileOffscreen: true })),
			recycled: true, sourceHidden: false, reservedHeight: '180px',
		});
	});

	suite('native components', () => {
		const metrics = '<Metric label="Passing" value="128" tone="positive" />';

		function createNativeComponentsWidget(supported: boolean, markdown: string) {
			const result = createWidget({ rendererOptions: { renderNativeComponents: supported } }, configuration => {
				configuration.setUserConfiguration(ChatConfiguration.NativeComponentsEnabled, true);
			}, true);
			store.add(registerChatNativeComponentsRenderer(chatNativeComponentsRenderer));
			const states = new Map<string, IOutputPartState>();
			result.instantiationService.stub(IChatOutputPartStateCache, {
				get: key => states.get(key),
				set: (key, state) => states.set(key, state),
			});
			const addRequest = (text: string) => result.model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			const request = addRequest('Show the results');
			result.model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(markdown) });
			request.response?.complete();
			return { ...result, addRequest };
		}

		/** Whether the block shows its visual, and whether its markup is readable as source. */
		function shown(container: HTMLElement) {
			return {
				visual: !!container.querySelector('.chat-native-components-visual:not([hidden]) .chat-native-metric'),
				source: Array.from(container.querySelectorAll('.view-line')).some(line => !line.closest('[hidden]') && line.textContent?.includes('Passing')),
			};
		}

		for (const supported of [false, true]) {
			test(`updates existing responses when native components or AI features are turned on or off (supported: ${supported})`, async () => {
				const { configurationService, container, widget } = createNativeComponentsWidget(supported, `\`\`\`vscode-ui\n${metrics}\n\`\`\``);
				widget.refresh();
				widget.layout(300, 500);
				await waitForStableLayout(widget);
				const states = [shown(container)];
				for (const [setting, value] of [
					[ChatConfiguration.NativeComponentsEnabled, false],
					[ChatConfiguration.NativeComponentsEnabled, true],
					[ChatConfiguration.HtmlPreviewEnabled, false],
					[ChatAIDisabledSettingId, true],
					[ChatAIDisabledSettingId, false],
				] as const) {
					await configurationService.setUserConfiguration(setting, value);
					configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
						affectedKeys: new Set([setting]),
						affectsConfiguration: key => key === setting,
					}));
					await waitForStableLayout(widget);
					states.push(shown(container));
				}
				assert.deepStrictEqual(states, [true, false, true, true, false, true].map(enabled => ({ visual: supported && enabled, source: !supported || !enabled })));
			});
		}

		test('shows a visual again with its expanded details each time its row scrolls out of view and back', async () => {
			const { viewModel, container, widget, addRequest, model } = createNativeComponentsWidget(true, `\`\`\`vscode-ui\n${metrics}\n<Disclosure summary="Method"><Text>Median of five runs.</Text></Disclosure>\n\`\`\``);
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const response = viewModel.getItems().find(isResponseVM)!;
			const original = container.querySelector<HTMLElement>('.chat-native-components')!;
			const details = original.querySelector('details')!;
			details.open = true;
			details.dispatchEvent(new mainWindow.Event('toggle'));
			for (let index = 0; index < 12; index++) {
				const followup = addRequest(`Follow-up ${index}`);
				model.acceptResponseProgress(followup, { kind: 'markdownContent', content: new MarkdownString(`Response ${index}.\n\n`.repeat(20)) });
				followup.response?.complete();
			}
			widget.refresh();

			// The list may keep the row and attach it again, or dispose it and render it anew.
			const returns: object[] = [];
			for (const width of [500, 360, 500]) {
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				const offscreen = container.querySelectorAll('.chat-native-components').length;
				container.style.width = `${width}px`;
				widget.layout(300, width);
				await waitForStableLayout(widget);
				widget.reveal(response, 0);
				await waitForStableLayout(widget);
				const visuals = Array.from(container.querySelectorAll<HTMLElement>('.chat-native-components'));
				returns.push({
					offscreen,
					visuals: visuals.length,
					previousLeftBehind: visuals[0] !== original && original.isConnected,
					shown: shown(container),
					expanded: Array.from(visuals[0].querySelectorAll('details'), element => element.open),
				});
			}
			assert.deepStrictEqual(returns, Array.from({ length: 3 }, () => ({
				offscreen: 0,
				visuals: 1,
				previousLeftBehind: false,
				shown: { visual: true, source: false },
				expanded: [true],
			})));
		});

		test('Find searches the markup of a visual and reveals it on a match, never matching the rendered text as well', async () => {
			const { disposables, instantiationService, viewModel, container, widget } = createNativeComponentsWidget(true, `\`\`\`vscode-ui\n${metrics}\n\`\`\`\n\nPassing refers to the test run.`);
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const host: IChatFindHost = {
				transcriptDomNode: widget.domNode,
				getItems: () => viewModel.getItems(),
				onDidChangeContent: Event.None,
				reveal: (item, relativeTop) => widget.reveal(item, relativeTop),
				getTemplateDataForRequestId: id => widget.getTemplateDataForRequestId(id),
				onDidRerenderRow: widget.onDidRerender,
				editorsInUse: () => widget.editorsInUse(),
				getCodeBlockInfoForEditor: uri => widget.getCodeBlockInfoForEditor(uri),
				getScrollTop: () => widget.scrollTop,
				setScrollTop: top => { widget.scrollTop = top; },
				getRenderHeight: () => widget.renderHeight,
				getViewportAnchorItemId: () => widget.lastVisibleItem?.id,
			};
			const find = disposables.add(instantiationService.createInstance(ChatFindWidget, host));
			find.show('refers to');
			await retry(async () => {
				const current = mainWindow.CSS.highlights.get('chat-find-current-match');
				assert.ok(current && current.size > 0);
			}, 10, 50);
			const highlighted = () => ['chat-find-current-match', 'chat-find-other-match']
				.flatMap(name => [...mainWindow.CSS.highlights.get(name) ?? []])
				.map(range => range.startContainer.parentElement?.closest('.chat-native-components') ? 'inside the visual' : range.startContainer.parentElement?.tagName);
			const proseOnly = { ...shown(container), highlighted: highlighted() };
			// The word is in the markup, in the rendered metric and in the prose. Find starts at the prose.
			find.show('Passing');
			await retry(async () => assert.deepStrictEqual(highlighted(), ['P']), 10, 50);
			const proseSelected = shown(container);
			find.find(true);
			await retry(async () => assert.strictEqual(shown(container).source, true), 10, 50);
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				proseOnly,
				proseSelected,
				markupSelected: { ...shown(container), highlighted: highlighted() },
				findKeepsFocus: mainWindow.document.activeElement === find.getDomNode().querySelector('input'),
			}, {
				proseOnly: { visual: true, source: false, highlighted: ['P'] },
				proseSelected: { visual: true, source: false },
				markupSelected: { visual: false, source: true, highlighted: ['P'] },
				findKeepsFocus: true,
			});
			find.hide();
		});
	});

	suite('generated image preview retention', () => {
		for (const { imageCount, fraction } of [1, 3].flatMap(imageCount => [undefined, 0.25, 0.75].map(fraction => ({ imageCount, fraction })))) {
			test(`image generation preserves scroll position on every frame before expansion (${imageCount} calls, fraction=${fraction ?? 'natural'})`, async () => {
				const { disposables, instantiationService, model, viewModel, container, widget } = createWidget({}, configuration => {
					configuration.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
					configuration.setUserConfiguration(ChatConfiguration.ThinkingPhrases, { mode: 'replace', phrases: ['Working'] });
				}, true);
				container.classList.remove('monaco-reduce-motion');
				container.classList.add('interactive-list', 'monaco-enable-motion');
				container.style.fontSize = '13px';
				for (const [token, value] of [
					['--vscode-chat-font-size-body-m', '13px'],
					['--vscode-chat-font-size-body-s', '0.923em'],
					['--vscode-chat-font-size-body-xs', '0.846em'],
					['--vscode-spacing-size40', '4px'],
					['--vscode-spacing-size80', '8px'],
					['--vscode-spacing-size120', '12px'],
					['--vscode-spacing-size160', '16px'],
					['--vscode-spacing-size240', '24px'],
					['--vscode-codiconFontSize-compact', '12px'],
					['--vscode-strokeThickness', '1px'],
				]) {
					container.style.setProperty(token, value);
				}
				instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
					override isMotionReduced() { return false; }
				}());
				const canvas = mainWindow.document.createElement('canvas');
				canvas.width = 600;
				canvas.height = 400;
				const context = canvas.getContext('2d')!;
				context.fillStyle = '#4682b4';
				context.fillRect(0, 0, canvas.width, canvas.height);
				const imageData = decodeBase64(canvas.toDataURL('image/png').split(',')[1]);
				const imageBytes = new DeferredPromise<typeof imageData>();
				disposables.add(toDisposable(() => {
					if (!imageBytes.isSettled) {
						void imageBytes.complete(imageData);
					}
				}));
				instantiationService.stub(IFileService, disposables.add(new class extends TestFileService {
					override async readFile(resource: URI) {
						return { ...await super.readFile(resource), value: await imageBytes.p };
					}
				}()));
				const text = 'Generate a landscape.';
				const request = model.addRequest({
					text,
					parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
				}, { variables: [] }, 0);
				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('I will generate the requested landscape.') });
				const tools = Array.from({ length: imageCount }, (_, index) => new ChatToolInvocation({
					invocationMessage: 'Generating image', pastTenseMessage: 'Generated image',
				}, {
					id: 'image_generation', displayName: 'Generate Image', modelDescription: 'Generate Image', source: ToolDataSource.Internal,
				}, `image-${index}`, undefined, {}, {}, request.id));
				for (const tool of tools) {
					model.acceptResponseProgress(request, tool);
				}
				widget.refresh();
				widget.layout(300, 500);
				await waitForStableLayout(widget);
				if (fraction !== undefined) {
					const row = container.querySelector<HTMLElement>('.interactive-response')!;
					const markdown = row.querySelector<HTMLElement>('.chat-markdown-part')!;
					const height = row.getBoundingClientRect().height;
					markdown.style.height = `${markdown.getBoundingClientRect().height + Math.ceil(height) - height + fraction}px`;
					await waitForStableLayout(widget);
					assert.strictEqual(row.getBoundingClientRect().height % 1, fraction);
				}
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				assert.ok(widget.scrollTop > 0);
				const response = viewModel.getItems().filter(isResponseVM)[0];
				const surface = container.querySelector<HTMLCanvasElement>('.chat-image-loading-glyphs')!;
				const capture = () => {
					const bounds = container.querySelector('.chat-image-generation-line')!.getBoundingClientRect();
					return { scrollTop: widget.scrollTop, scrollHeight: widget.scrollHeight, rowHeight: response.currentRenderedHeight, top: bounds.top, height: bounds.height };
				};
				const running = capture();
				const scrollHeights: number[] = [];
				const heightListener = disposables.add(widget.onDidChangeContentHeight(() => scrollHeights.push(widget.scrollHeight)));
				await tools[0].didExecuteTool({
					content: [],
					toolSpecificData: { kind: 'generatedImage' },
					toolResultDetails: { input: '{}', output: [{ type: 'ref', uri: URI.parse('generated-images:/handoff.png'), mimeType: 'image/png' }] },
				});
				widget.refresh();
				const frames = [capture()];
				for (let frame = 0; frame < 6; frame++) {
					await nextFrame();
					frames.push(capture());
				}
				const sameSurface = container.querySelector('.chat-image-loading-glyphs') === surface;
				heightListener.dispose();
				await imageBytes.complete(imageData);
				await retry(async () => assert.ok(container.querySelector('.chat-image-reveal.revealing')), 10, 50);
				disposables.dispose();
				assert.deepStrictEqual({
					frames: frames.map(({ scrollTop, scrollHeight, rowHeight }) => ({ scrollTop, scrollHeight, rowHeight })),
					boundsUnchanged: frames.every(frame => Math.abs(frame.top - running.top) <= 1 / 64 && Math.abs(frame.height - running.height) <= 1 / 64),
					sameSurface,
					maxScrollHeightChange: Math.max(0, ...scrollHeights.map(height => Math.abs(height - running.scrollHeight))),
					disposedSurface: !surface.isConnected && surface.width === 0 && surface.height === 0,
				}, {
					frames: Array.from({ length: 7 }, () => ({ scrollTop: running.scrollTop, scrollHeight: running.scrollHeight, rowHeight: running.rowHeight })),
					boundsUnchanged: true,
					sameSurface: true,
					maxScrollHeightChange: 0,
					disposedSurface: true,
				});
			});
		}

		for (const width of [280, 500]) {
			test(`virtualized images retain their row and scroll height while reloading (${width}px)`, async () => {
				const { disposables, instantiationService, model, viewModel, container, widget } = createWidget({}, undefined, true);
				container.style.width = `${width}px`;
				container.classList.add('interactive-list');
				const canvas = mainWindow.document.createElement('canvas');
				canvas.width = 800;
				canvas.height = 1600;
				const imageData = decodeBase64(canvas.toDataURL('image/png').split(',')[1]);
				const imageResource = URI.parse('generated-images:/virtualized/image.png');
				const reloadedImage = new DeferredPromise<typeof imageData>();
				let delayReads = false;
				disposables.add(toDisposable(() => {
					if (!reloadedImage.isSettled) {
						void reloadedImage.complete(imageData);
					}
				}));
				instantiationService.stub(IFileService, disposables.add(new class extends TestFileService {
					override async readFile(resource: URI) {
						const file = await super.readFile(resource);
						return isEqual(resource, imageResource)
							? { ...file, value: delayReads ? await reloadedImage.p : imageData }
							: file;
					}
				}()));
				const addRequest = (text: string) => model.addRequest({
					text,
					parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
				}, { variables: [] }, 0);
				const request = addRequest('Generate a portrait image.');
				const tool = new ChatToolInvocation({
					invocationMessage: 'Generating image',
					pastTenseMessage: 'Generated image',
				}, {
					id: 'image_generation',
					displayName: 'Generate Image',
					modelDescription: 'Generate Image',
					source: ToolDataSource.Internal,
				}, 'virtualized-image', undefined, {}, {}, request.id);
				await tool.didExecuteTool({
					content: [],
					toolSpecificData: { kind: 'generatedImage' },
					toolResultDetails: { input: '{}', output: [{ type: 'ref', uri: imageResource, mimeType: 'image/png' }] },
				});
				model.acceptResponseProgress(request, tool);
				request.response?.complete();
				widget.refresh();
				widget.layout(300, width);
				const selector = '.chat-generated-image-result img';
				const firstImage = container.querySelector<HTMLImageElement>(selector);
				assert.ok(firstImage);
				await retry(async () => assert.ok(firstImage.complete && firstImage.naturalWidth > 0), 20, 50);
				await waitForStableLayout(widget);
				const response = viewModel.getItems().filter(isResponseVM)[0];
				const measuredHeight = response.currentRenderedHeight;
				const loadedHeight = firstImage.getBoundingClientRect().height;
				for (let index = 0; index < 8; index++) {
					const followup = addRequest(`Follow-up ${index}`);
					model.acceptResponseProgress(followup, { kind: 'markdownContent', content: new MarkdownString(`Response ${index}.\n\n`.repeat(20)) });
					followup.response?.complete();
				}
				widget.refresh();
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				const wasVirtualized = !firstImage.isConnected;
				const scrollHeight = widget.scrollHeight;
				const scrollHeights: number[] = [];
				disposables.add(widget.onDidChangeContentHeight(() => scrollHeights.push(widget.scrollHeight)));
				delayReads = true;
				widget.reveal(response, 0);
				const readerScrollTop = widget.scrollTop;
				const nextImage = container.querySelector<HTMLImageElement>(selector);
				assert.ok(nextImage);
				const pendingHeight = nextImage.getBoundingClientRect().height;
				await waitForStableLayout(widget);
				const beforeLoad = { rowHeight: response.currentRenderedHeight, scrollTop: widget.scrollTop, busy: nextImage.closest('.image-attachment')?.getAttribute('aria-busy') };
				await reloadedImage.complete(imageData);
				await retry(async () => assert.ok(nextImage.complete && nextImage.naturalWidth > 0), 20, 50);
				await waitForStableLayout(widget);

				assert.deepStrictEqual({
					wasVirtualized,
					remounted: nextImage !== firstImage,
					reservedImageHeight: Math.abs(pendingHeight - loadedHeight) <= 1,
					beforeLoad,
					finalRowHeight: response.currentRenderedHeight,
					finalScrollTop: widget.scrollTop,
					maxScrollHeightChange: Math.max(0, ...scrollHeights.map(height => Math.abs(height - scrollHeight))),
				}, {
					wasVirtualized: true,
					remounted: true,
					reservedImageHeight: true,
					beforeLoad: { rowHeight: measuredHeight, scrollTop: readerScrollTop, busy: 'true' },
					finalRowHeight: measuredHeight,
					finalScrollTop: readerScrollTop,
					maxScrollHeightChange: 0,
				});
			});
		}

		for (const toolId of ['image_generation', 'image_gen.imagegen']) {
			for (const height of [300, 650]) {
				test(`${toolId} preserves a loaded image while a follow-up starts and streams (height=${height})`, async () => {
					const { model, container, widget } = createWidget({}, configuration => {
						configuration.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
					}, true);
					container.style.height = `${height}px`;
					container.classList.add('interactive-list');
					const text = 'Generate a portrait image.';
					const request = model.addRequest({
						text,
						parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
					}, { variables: [] }, 0);
					model.acceptResponseProgress(request, { kind: 'thinking', value: 'Evaluating image generation skills', id: 'thinking' });
					const tool = new ChatToolInvocation({
						invocationMessage: 'Generating image',
						pastTenseMessage: 'Generated image',
					}, {
						id: toolId,
						displayName: 'Generate Image',
						modelDescription: 'Generate Image',
						source: ToolDataSource.Internal,
					}, 'image', undefined, {}, {}, request.id);
					const canvas = mainWindow.document.createElement('canvas');
					canvas.width = 800;
					canvas.height = 1200;
					const imageData = canvas.toDataURL('image/png').split(',')[1];
					model.acceptResponseProgress(request, tool);
					await tool.didExecuteTool({
						content: [],
						toolSpecificData: { kind: 'generatedImage' },
						toolResultDetails: { input: '{}', output: [{ type: 'embed', value: imageData, mimeType: 'image/png' }] },
					});
					model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Task completed: Generated the requested image.') });
					request.response?.complete();
					widget.refresh();
					widget.layout(height, 500);
					const imageSelector = '.chat-generated-image-result img';
					const image = container.querySelector<HTMLImageElement>(imageSelector);
					assert.ok(image);
					await image.decode();
					await waitForStableLayout(widget);
					widget.scrollToEnd();
					await waitForStableLayout(widget);
					const source = image.src;
					const capture = () => ({
						sameImage: container.querySelector(imageSelector) === image,
						connected: image.isConnected,
						sameSource: image.src === source,
						loaded: image.complete && image.naturalWidth === 800,
						busy: image.closest('.image-attachment')?.getAttribute('aria-busy'),
					});
					const states = [capture()];

					const followupText = 'Thanks';
					const followup = model.addRequest({
						text: followupText,
						parts: [new ChatRequestTextPart(new OffsetRange(0, followupText.length), new Range(1, 1, 1, followupText.length + 1), followupText)],
					}, { variables: [] }, 0);
					widget.refresh();
					widget.scrollToEnd();
					states.push(capture());
					await waitForStableLayout(widget);
					states.push(capture());
					model.acceptResponseProgress(followup, { kind: 'markdownContent', content: new MarkdownString('You are welcome.') });
					widget.refresh();
					await waitForStableLayout(widget);
					states.push(capture());
					followup.response?.complete();
					widget.refresh();
					await waitForStableLayout(widget);
					states.push(capture());

					assert.deepStrictEqual(states, Array.from({ length: 5 }, () => ({
						sameImage: true,
						connected: true,
						sameSource: true,
						loaded: true,
						busy: 'false',
					})));
				});
			}
		}
	});

	test('updates a request summary after rendering without changing the request or resetting user expansion', async () => {
		const { model, container, widget } = createWidget();
		const text = 'Call #readAttemptComparison and review the complete implementation instructions.';
		const request = model.addRequest({
			text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		}, { variables: [] }, 0);
		request.response?.complete();
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.updateRendererOptions({ firstRequestSummary: 'Judge Instructions' });
		const details = container.querySelector('details.chat-request-disclosure');
		assert.ok(details instanceof HTMLDetailsElement);
		const collapsed = !details.open;
		details.querySelector('summary')?.click();
		const expanded = details.open;
		widget.updateRendererOptions({ firstRequestSummary: 'Updated Instructions' });
		const rerendered = container.querySelector('details.chat-request-disclosure');
		const restored = rerendered instanceof HTMLDetailsElement && rerendered.open;
		const label = rerendered?.querySelector('summary')?.textContent;
		widget.updateRendererOptions({ firstRequestSummary: undefined });
		assert.deepStrictEqual({
			collapsed, expanded, restored, label,
			removed: !container.querySelector('details.chat-request-disclosure'),
			fullTextVisible: container.textContent?.includes(text), message: request.message.text,
		}, {
			collapsed: true, expanded: true, restored: true, label: 'Updated Instructions',
			removed: true, fullTextVisible: true, message: text,
		});
	});

	test('updates the most recent response when the tail changes without changing response data IDs', async () => {
		const { model, viewModel, container, widget } = createWidget();
		const addTurn = (text: string, attempt: number) => {
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, attempt);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`${text} response`) });
			request.response?.complete();
			return request;
		};
		const getMostRecentStates = () => Array.from(container.querySelectorAll<HTMLElement>('.interactive-response'))
			.map(row => row.classList.contains('chat-most-recent-response'));

		const firstRequest = addTurn('First request', 0);
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		const firstResponse = viewModel.getItems().filter(isResponseVM)[0];
		const firstDataId = firstResponse.dataId;
		const initialMostRecent = getMostRecentStates();

		const secondRequest = addTurn('Second request', 1);
		widget.refresh();
		await waitForStableLayout(widget);
		const afterAppendMostRecent = getMostRecentStates();
		const dataIdAfterAppend = firstResponse.dataId;

		model.removeRequest(secondRequest.id);
		widget.refresh();
		await waitForStableLayout(widget);

		assert.deepStrictEqual({
			initialMostRecent,
			afterAppendMostRecent,
			afterRemoveMostRecent: getMostRecentStates(),
			firstDataId,
			dataIdAfterAppend,
			dataIdAfterRemove: firstResponse.dataId,
			remainingRequestId: viewModel.getItems().filter(isRequestVM)[0].id,
		}, {
			initialMostRecent: [true],
			afterAppendMostRecent: [false, true],
			afterRemoveMostRecent: [true],
			firstDataId,
			dataIdAfterAppend: firstDataId,
			dataIdAfterRemove: firstDataId,
			remainingRequestId: firstRequest.id,
		});
	});

	test('loads older history from the focused short list, coalescing gestures and discarding stale navigation', async () => {
		const { model, viewModel, container, widget } = createWidget();
		const page = new DeferredPromise<void>();
		let loads = 0;
		model.loadOlderHistory = () => { loads++; return page.p; };
		model.addRequest({ text: 'Recent', parts: [] }, { variables: [] }, 0).response!.complete();
		widget.layout(300, 500);
		widget.refresh();
		widget.focusItem(viewModel.getItems()[0]);
		const tree = container.querySelector<HTMLElement>('.monaco-list')!;
		const wheel = (deltaY: number) => tree.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }));
		wheel(10);
		await nextFrame();
		const before = { loads, scrollable: widget.scrollHeight > widget.renderHeight };
		const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true });
		Object.defineProperty(event, 'keyCode', { get: () => 38 });
		tree.dispatchEvent(event);
		await nextFrame();
		const keyboardLoads = loads;
		wheel(-10);
		await nextFrame();
		const whileLoading = loads;
		await page.complete();
		await nextFrame();
		wheel(-10);
		widget.setViewModel(undefined);
		await nextFrame();
		assert.deepStrictEqual({ before, keyboardLoads, whileLoading, final: loads }, {
			before: { loads: 0, scrollable: false }, keyboardLoads: 1, whileLoading: 1, final: 1,
		});
	});

	test('loads older history by wheel without losing the reading row or tree focus', async () => {
		const { model, viewModel, widget, container } = createWidget();
		const question = model.addRequest({ text: 'Recent', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(question, { kind: 'markdownContent', content: new MarkdownString('Recent paragraph\n\n'.repeat(30)) });
		question.response!.complete();
		widget.layout(300, 500);
		widget.refresh();
		const focused = viewModel.getItems()[1];
		widget.focusItem(focused);
		const page = new DeferredPromise<void>();
		let loads = 0;
		model.loadOlderHistory = () => { loads++; return page.p; };
		const tree = container.querySelector<HTMLElement>('.monaco-list')!;
		widget.scrollToEnd();
		tree.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
		await nextFrame();
		const awayFromTop = loads;
		widget.scrollTop = widget.getElementTop(focused)! + 12;
		tree.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
		await nextFrame();
		// The user continues reading while the request is in flight.
		widget.scrollTop = widget.getElementTop(focused)! + 32;
		const anchor = widget.getScrollAnchor();
		const insertion: Parameters<ChatModel['addRequest']> = [{ text: 'Older', parts: [] }, { variables: [] }, 0];
		insertion[24] = { index: 0 };
		const older = model.addRequest(...insertion);
		model.acceptResponseProgress(older, { kind: 'markdownContent', content: new MarkdownString('Older paragraph\n\n'.repeat(30)) });
		older.response!.complete();
		widget.refresh();
		await page.complete();
		await waitForStableLayout(widget);
		assert.deepStrictEqual({
			awayFromTop, loads, anchor: widget.getScrollAnchor(), focused: widget.getFocus()[0] === focused && widget.isDOMFocused(),
		}, { awayFromTop: 0, loads: 1, anchor, focused: true });
	});

	test('restores the row at the top of the viewport after switching to another chat and back', async () => {
		const { disposables, instantiationService, model, viewModel, widget } = createWidget();
		const other = disposables.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		for (const target of [model, other]) {
			for (let index = 0; index < 6; index++) {
				const text = `question ${index}`;
				const request = target.addRequest({
					text,
					parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
				}, { variables: [] }, 0);
				target.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(Array.from({ length: 30 }, (_, line) => `answer ${index} line ${line}`).join('\n\n')) });
				request.response!.complete();
			}
		}
		// Agent host sessions come back with the same request IDs, but new response IDs.
		const data = model.toJSON();
		const restoredModel = disposables.add(instantiationService.createInstance(ChatModel, { value: { ...data, requests: data.requests.map(request => ({ ...request, responseId: undefined })) }, serializer: undefined! }, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		// Hosts save and restore the view state through ChatWidget, around binding a new view model for each chat.
		const chatWidget: ChatWidget = Object.assign(Object.create(ChatWidget.prototype), { listWidget: widget });
		let bound: ChatViewModel = viewModel;
		// Like ChatWidget.setModel: the outgoing view model is disposed, which empties the list, then a new one is bound.
		const switchTo = (target: ChatModel) => {
			bound.dispose();
			widget.refresh();
			bound = disposables.add(instantiationService.createInstance(ChatViewModel, target, undefined));
			widget.setViewModel(bound);
			widget.refresh();
			return bound;
		};
		const topOfViewport = (viewModel: ChatViewModel) => {
			const items = viewModel.getItems();
			const row = items.findLastIndex(item => widget.getElementTop(item)! <= widget.scrollTop);
			return { row, offset: widget.scrollTop - widget.getElementTop(items[row])! };
		};

		widget.layout(300, 500);
		const first = switchTo(model);
		await waitForStableLayout(widget);
		// Read down to the fourth response, which renders and measures every row above it.
		const items = first.getItems();
		for (const item of items.slice(0, 8)) {
			widget.reveal(item, 0);
			await waitForStableLayout(widget);
		}
		widget.scrollTop = widget.getElementTop(items[7])! + 150;
		const saved = topOfViewport(first);
		const viewState = chatWidget.getViewState();

		switchTo(other);
		chatWidget.restoreViewState({ scrollTop: 0, isAtBottom: true });
		await waitForStableLayout(widget);
		const restored = switchTo(restoredModel);
		chatWidget.restoreViewState(viewState);
		await waitForStableLayout(widget);

		assert.deepStrictEqual({
			saved,
			restored: topOfViewport(restored),
			responseIdsChanged: restored.getItems().filter(isResponseVM).every(response => !items.some(item => item.id === response.id)),
		}, {
			saved: { row: 7, offset: 150 },
			restored: { row: 7, offset: 150 },
			responseIdsChanged: true,
		});
		disposables.dispose();
	});

	suite('streaming into a long transcript', () => {
		const message = (text: string) => ({
			text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		});
		const countElements = (elements: Iterable<IObjectTreeElement<unknown>> | undefined): number => {
			let count = 0;
			for (const element of elements ?? []) {
				count += 1 + countElements(element.children);
			}
			return count;
		};

		// Wires the widget the way ChatWidget does: one refresh per batch of view model changes.
		async function createTranscript(priorTurns: number) {
			const created = createWidget();
			const { disposables, model, viewModel, widget } = created;
			disposables.add(Event.runAndSubscribe(Event.accumulate(viewModel.onDidChange), events => widget.refresh(events)));
			for (let index = 0; index < priorTurns; index++) {
				const request = model.addRequest(message(`Turn ${index}`), { variables: [] }, 0);
				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`Answer ${index}`) });
				request.response!.complete();
			}
			const request = model.addRequest(message('Stream a reply'), { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Streamed reply.') });
			widget.layout(300, 500);
			await timeout(0);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			return { ...created, request, setChildren: sinon.spy(ObjectTree.prototype, 'setChildren') };
		}

		async function streamParagraphs(priorTurns: number) {
			const { disposables, model, container, widget, request, setChildren } = await createTranscript(priorTurns);
			for (let index = 0; index < 5; index++) {
				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`\n\nStreamed paragraph ${index}.`) });
				await timeout(0);
			}
			// Streamed words render progressively, so wait for the last paragraph before checking the scroll position.
			const lastParagraphVisible = await retry(async () => assert.ok(container.textContent?.includes('Streamed paragraph 4.')), 100, 30).then(() => true, () => false);
			await waitForStableLayout(widget);
			const result = {
				fullRefreshes: setChildren.getCalls().filter(call => call.args[0] === null).length,
				diffedElements: setChildren.getCalls().reduce((sum, call) => sum + countElements(call.args[1]), 0),
				lastParagraphVisible,
				atBottom: widget.isScrolledToBottom,
			};
			setChildren.restore();
			disposables.dispose();
			return result;
		}

		test('diffs only the streaming response, however many turns precede it', async () => {
			const short = await streamParagraphs(5);
			const long = await streamParagraphs(100);
			assert.deepStrictEqual({ short, long }, {
				short: { fullRefreshes: 0, diffedElements: 5, lastParagraphVisible: true, atBottom: true },
				long: { fullRefreshes: 0, diffedElements: 5, lastParagraphVisible: true, atBottom: true },
			});
		});

		test('falls back to a full refresh when the request or the transcript changes', async () => {
			const { model, viewModel, container, widget, request, setChildren } = await createTranscript(3);
			const fullRefreshes = () => setChildren.getCalls().filter(call => call.args[0] === null).length;
			const states: { fullRefreshes: number; requests: string[]; text: boolean }[] = [];
			const record = async (text: string) => {
				await timeout(0);
				await waitForStableLayout(widget);
				states.push({
					fullRefreshes: fullRefreshes(),
					requests: viewModel.getItems().filter(isRequestVM).map(item => item.messageText),
					text: !!container.textContent?.includes(text),
				});
			};

			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(' More text.') });
			await record('More text.');
			// Completing the response changes its request's identity.
			request.response!.complete();
			await record('More text.');
			const next = model.addRequest(message('Follow-up'), { variables: [] }, 0);
			await record('Follow-up');
			model.acceptResponseProgress(next, { kind: 'markdownContent', content: new MarkdownString('Follow-up reply.') });
			await record('Follow-up reply.');
			// Undo removes the request while its reply streams.
			model.removeRequest(next.id);
			await record('More text.');

			assert.deepStrictEqual(states, [
				{ fullRefreshes: 0, requests: ['Turn 0', 'Turn 1', 'Turn 2', 'Stream a reply'], text: true },
				{ fullRefreshes: 1, requests: ['Turn 0', 'Turn 1', 'Turn 2', 'Stream a reply'], text: true },
				{ fullRefreshes: 2, requests: ['Turn 0', 'Turn 1', 'Turn 2', 'Stream a reply', 'Follow-up'], text: true },
				{ fullRefreshes: 2, requests: ['Turn 0', 'Turn 1', 'Turn 2', 'Stream a reply', 'Follow-up'], text: true },
				{ fullRefreshes: 3, requests: ['Turn 0', 'Turn 1', 'Turn 2', 'Stream a reply'], text: true },
			]);
		});
	});

	async function measureFirstRequestPushOut(firstText: string) {
		const { disposables, model, viewModel, container, widget } = createWidget({}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
		}, true);
		container.classList.add('interactive-list');
		container.style.setProperty('--vscode-spacing-size80', '8px');
		const firstRequest = model.addRequest({
			text: firstText,
			parts: [new ChatRequestTextPart(new OffsetRange(0, firstText.length), new Range(1, 1, 1, firstText.length + 1), firstText)]
		}, { variables: [] }, 0);
		const firstResponse = Array.from({ length: 40 }, (_, index) => `first response line ${index}`).join('\n\n');
		model.acceptResponseProgress(firstRequest, { kind: 'markdownContent', content: new MarkdownString(firstResponse) });
		firstRequest.response?.complete();

		const secondText = 'second question';
		const secondRequest = model.addRequest({
			text: secondText,
			parts: [new ChatRequestTextPart(new OffsetRange(0, secondText.length), new Range(1, 1, 1, secondText.length + 1), secondText)]
		}, { variables: [] }, 1);
		const secondResponse = Array.from({ length: 40 }, (_, index) => `second response line ${index}`).join('\n\n');
		model.acceptResponseProgress(secondRequest, { kind: 'markdownContent', content: new MarkdownString(secondResponse) });
		secondRequest.response?.complete();

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		// Rows only measure once they render, so render the first exchange before reading the second request's position.
		widget.scrollTop = 0;
		await waitForStableLayout(widget);
		const secondRequestItem = viewModel.getItems().filter(isRequestVM)[1];
		const secondRequestTop = widget.getElementTop(secondRequestItem);
		assert.notStrictEqual(secondRequestTop, undefined);
		widget.scrollTop = secondRequestTop! - widget.renderHeight / 2;
		await nextFrame();
		await nextFrame();
		const initialStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		const initialStickyBubble = initialStickyRow?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		const firstBlock = initialStickyBubble?.firstElementChild as HTMLElement | null;
		assert.ok(initialStickyRow && initialStickyBubble && firstBlock);
		const lineHeight = Number.parseFloat(mainWindow.getComputedStyle(firstBlock).lineHeight);
		const stickyLineCount = Math.round(firstBlock.getBoundingClientRect().height / lineHeight);
		const rowHeight = initialStickyRow.getBoundingClientRect().height;

		const rerenderedRowHeights: number[] = [];
		for (let rerender = 0; rerender < 3; rerender++) {
			widget.rerender();
			const stickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
			if (stickyRow) {
				rerenderedRowHeights.push(stickyRow.getBoundingClientRect().height);
			}
		}
		await nextFrame();
		await nextFrame();
		const settledStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		if (settledStickyRow) {
			rerenderedRowHeights.push(settledStickyRow.getBoundingClientRect().height);
		}

		const offsets = [rowHeight, rowHeight - 1, rowHeight / 2, 1, 0];
		const samples: { offset: number; actualHeight: number; expectedHeight: number; hasVisibleBubble: boolean }[] = [];
		for (const offset of offsets) {
			widget.scrollTop = secondRequestTop! - offset;
			const stickyContainer = container.querySelector<HTMLElement>('.monaco-tree-sticky-container:not(.empty)');
			const stickyRow = stickyContainer?.querySelector<HTMLElement>('.monaco-tree-sticky-row');
			const stickyBubble = stickyRow?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
			const containerBounds = stickyContainer?.getBoundingClientRect();
			const bubbleBounds = stickyBubble?.getBoundingClientRect();
			const actualHeight = containerBounds?.height ?? 0;
			const expectedHeight = Math.min(rowHeight, Math.max(0, offset));
			const hasVisibleBubble = actualHeight === 0 || !!bubbleBounds && !!containerBounds && bubbleBounds.bottom > containerBounds.top && bubbleBounds.top < containerBounds.bottom;
			samples.push({ offset, actualHeight, expectedHeight, hasVisibleBubble });
		}

		disposables.dispose();
		return { stickyLineCount, rowHeight, rerenderedRowHeights, samples };
	}

	test('auto-scroll holds compose and survive a double release', () => {
		const holds = new AutoScrollHolds();
		const states = [holds.isHeld];

		// Two unrelated features suppress concurrently (e.g. a request edit and
		// an open text selection).
		const first = holds.acquire();
		const second = holds.acquire();
		states.push(holds.isHeld);

		first.dispose();
		states.push(holds.isHeld);

		// A redundant dispose must not decrement past the remaining hold and
		// silently resume auto-scroll for the other caller.
		first.dispose();
		states.push(holds.isHeld);

		second.dispose();
		states.push(holds.isHeld);

		assert.deepStrictEqual(states, [false, true, true, true, false]);
	});

	test('disables the generic tree Find widget', () => {
		const { disposables, contextKeyService } = createWidget();

		assert.strictEqual(contextKeyService.getContextKeyValue(WorkbenchListSupportsFind.key), false);

		disposables.dispose();
	});

	test('keeps user toggle tracking active until resizing settles', () => {
		const state = new UserToggleResizeState(2);
		const states = [state.isActive];

		state.start();
		states.push(state.isActive);
		state.advanceFrame();
		states.push(state.isActive);
		state.startTransition();
		state.advanceFrame();
		state.advanceFrame();
		states.push(state.isActive);
		state.markResized();
		state.advanceFrame();
		states.push(state.isActive);
		state.endTransition();
		state.advanceFrame();
		states.push(state.isActive);
		state.advanceFrame();
		states.push(state.isActive);

		assert.deepStrictEqual(states, [false, true, true, true, true, true, false]);
	});

	test('adjusts scroll position to keep the toggled title anchored', () => {
		assert.deepStrictEqual({
			titleMovedUp: getAnchoredScrollTop(300, 180, 220),
			titleMovedDown: getAnchoredScrollTop(300, 260, 220),
			titleUnchanged: getAnchoredScrollTop(300, 220, 220),
		}, {
			titleMovedUp: 260,
			titleMovedDown: 340,
			titleUnchanged: 300,
		});
	});

	// Regression test for https://github.com/microsoft/vscode/issues/326952: the scroll-down
	// button must reflect the actual scroll position (shown whenever not at the bottom) even while
	// the scroll lock is engaged during an agent turn, while the `chat-list-at-bottom` padding
	// state stays coupled to the scroll lock.
	test('scroll-down button is decoupled from the at-bottom padding state', () => {
		assert.deepStrictEqual([
			computeScrollDownState(/*isScrolledToBottom*/ true, /*scrollLock*/ true),
			computeScrollDownState(/*isScrolledToBottom*/ true, /*scrollLock*/ false),
			computeScrollDownState(/*isScrolledToBottom*/ false, /*scrollLock*/ true),
			computeScrollDownState(/*isScrolledToBottom*/ false, /*scrollLock*/ false),
		], [
			{ showButton: false, atBottom: true },
			{ showButton: false, atBottom: true },
			{ showButton: true, atBottom: true },
			{ showButton: true, atBottom: false },
		]);
	});

	for (const isSessionsWindow of [false, true]) {
		for (const activation of ['click', 'Enter', ' '] as const) {
			test(`scroll arrow returns to the bottom with ${activation === ' ' ? 'Space' : activation} in ${isSessionsWindow ? 'sessions' : 'workbench'} chat`, async () => {
				const { model, container, widget } = createWidget({}, undefined, isSessionsWindow);
				container.classList.add('interactive-session');
				container.style.setProperty('--vscode-editorWidget-border', 'rgb(40, 50, 60)');
				container.style.setProperty('--vscode-editorWidget-background', 'rgb(10, 20, 30)');
				container.style.setProperty('--vscode-icon-foreground', 'rgb(70, 80, 90)');
				const button = container.querySelector<HTMLElement>('.chat-scroll-down');
				assert.ok(button);
				const buttonStyle = mainWindow.getComputedStyle(button);
				assert.deepStrictEqual({
					label: button.textContent?.trim(),
					ariaLabel: button.getAttribute('aria-label'),
					role: button.getAttribute('role'),
					tabIndex: button.tabIndex,
					iconHidden: button.querySelector('.codicon')?.getAttribute('aria-hidden'),
					display: button.style.display,
					borderColor: buttonStyle.borderColor,
					borderWidth: buttonStyle.borderWidth,
					borderStyle: buttonStyle.borderStyle,
					background: buttonStyle.backgroundColor,
					foreground: buttonStyle.color,
				}, {
					label: '',
					ariaLabel: 'Scroll to Latest',
					role: 'button',
					tabIndex: 0,
					iconHidden: 'true',
					display: 'none',
					borderColor: 'rgb(40, 50, 60)',
					borderWidth: '1px',
					borderStyle: 'solid',
					background: 'rgb(10, 20, 30)',
					foreground: 'rgb(70, 80, 90)',
				});

				for (let i = 0; i < 10; i++) {
					const text = `question ${i}`;
					const request = model.addRequest({
						text,
						parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
					}, { variables: [] }, 0);
					model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`response ${i}`) });
				}
				widget.refresh();
				widget.layout(300, 500);
				await waitForStableLayout(widget);
				widget.setScrollLock(false);
				widget.scrollTop = 0;
				await waitForStableLayout(widget);

				assert.deepStrictEqual({
					overflows: widget.scrollHeight > widget.renderHeight,
					atBottom: widget.isScrolledToBottom,
					display: button.style.display,
				}, { overflows: true, atBottom: false, display: 'flex' });

				if (activation === 'click') {
					button.click();
				} else {
					button.focus();
					const event = new KeyboardEvent('keydown', {
						key: activation,
						code: activation === 'Enter' ? 'Enter' : 'Space',
						bubbles: true,
					});
					// StandardKeyboardEvent reads keyCode; mirror its tests without relying on KeyboardEventInit support.
					Object.defineProperty(event, 'keyCode', { get: () => activation === 'Enter' ? 13 : 32 });
					button.dispatchEvent(event);
				}
				await waitForStableLayout(widget);

				assert.deepStrictEqual({
					atBottom: widget.isScrolledToBottom,
					scrollLock: widget.scrollLock,
					display: button.style.display,
				}, { atBottom: true, scrollLock: true, display: 'none' });
			});
		}
	}

	// The bottom padding counts towards the scroll height, so `scrollToEnd` has to
	// scroll through it or the list never reports being at the bottom - which both
	// streaming auto-scroll and the scroll-down button depend on.
	test('updates bottom padding while keeping the list at the end', async () => {
		const { disposables, model, widget } = createWidget();
		for (let i = 0; i < 10; i++) {
			const text = `question ${i}`;
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
			}, { variables: [] }, 0);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`response ${i}`) });
		}

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.scrollToEnd();
		await waitForStableLayout(widget);
		const scrollHeightWithoutPadding = widget.scrollHeight;

		widget.setPaddingBottom(30);
		await waitForStableLayout(widget);

		assert.deepStrictEqual({
			// Guards the test from passing vacuously on a list that cannot scroll.
			overflows: widget.scrollHeight > widget.renderHeight,
			paddingAdded: widget.scrollHeight - scrollHeightWithoutPadding,
			atBottom: widget.isScrolledToBottom,
		}, {
			overflows: true,
			paddingAdded: 30,
			atBottom: true,
		});

		disposables.dispose();
	});

	test('keeps request content tabbable when the transcript root is removed from the tab order', async () => {
		const { disposables, model, container, widget } = createWidget({ tabIndex: -1 });
		const text = 'question';
		model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
		}, { variables: [] }, 0);

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);

		const transcriptRoot = container.querySelector<HTMLElement>('.monaco-list');
		const requestContent = container.querySelector<HTMLElement>('.interactive-request .chat-markdown-part');
		assert.ok(transcriptRoot);
		assert.ok(requestContent);
		widget.focus();

		assert.deepStrictEqual({
			transcriptTabIndex: transcriptRoot.tabIndex,
			requestTabIndex: requestContent.tabIndex,
			programmaticallyFocused: mainWindow.document.activeElement === transcriptRoot,
		}, {
			transcriptTabIndex: -1,
			requestTabIndex: 0,
			programmaticallyFocused: true,
		});

		disposables.dispose();
	});

	test('keeps responses visible when a filter excludes their requests', async () => {
		const { disposables, model, viewModel, widget } = createWidget({
			filter: { filter: item => isResponseVM(item) },
		});
		const text = 'question';
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
		}, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('response') });

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);

		const requestItem = viewModel.getItems().find(isRequestVM)!;
		const responseItem = viewModel.getItems().find(isResponseVM)!;
		assert.deepStrictEqual({
			requestVisible: widget.getElementTop(requestItem) !== undefined,
			responseVisible: widget.getElementTop(responseItem) !== undefined,
		}, {
			requestVisible: false,
			responseVisible: true,
		});

		disposables.dispose();
	});

	test('keeps tree sticky scroll disabled when the legacy prompt header is selected', () => {
		const { disposables, container } = createWidget({}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, false);
			configurationService.setUserConfiguration('workbench.tree.enableStickyScroll', true);
		});

		assert.strictEqual(container.querySelector('.monaco-tree-sticky-container'), null);

		disposables.dispose();
	});

	test('shows sticky requests that have never entered the render window', async () => {
		const { disposables, model, viewModel, container, widget } = createWidget({}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
		});
		const response = Array.from({ length: 80 }, (_, index) => `response paragraph ${index}`).join('\n\n');
		for (let index = 0; index < 4; index++) {
			const text = `question ${index}`;
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
			}, { variables: [] }, index);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(response) });
			request.response?.complete();
		}

		const requestItems = viewModel.getItems().filter(isRequestVM);
		const responseItems = viewModel.getItems().filter(isResponseVM);
		for (const item of responseItems) {
			item.currentRenderedHeight = 2200;
		}
		const targetRequest = requestItems[2];
		const targetResponse = responseItems[2];

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		const targetResponseTop = widget.getElementTop(targetResponse);
		assert.notStrictEqual(targetResponseTop, undefined);
		const targetWasRenderedBeforeJump = Array.from(container.querySelectorAll<HTMLElement>('.monaco-list-rows > .monaco-list-row.request'))
			.some(row => row.textContent?.includes(targetRequest.messageText));

		widget.scrollTop = targetResponseTop! + 800;
		await nextFrame();
		await nextFrame();
		const stickyRequest = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');

		assert.deepStrictEqual({
			targetWasRenderedBeforeJump,
			stickyRequestVisible: stickyRequest?.textContent?.includes(targetRequest.messageText),
		}, {
			targetWasRenderedBeforeJump: false,
			stickyRequestVisible: true,
		});

		disposables.dispose();
	});

	test('uses the request bubble as the sticky source and content', async () => {
		const { disposables, model, container, widget } = createWidget({
			styles: { listShadow: scrollbarShadow },
			rendererOptions: { editable: true },
		}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
			configurationService.setUserConfiguration(ChatConfiguration.CheckpointsEnabled, true);
			configurationService.setUserConfiguration('chat.editRequests', 'inline');
			configurationService.setUserConfiguration('workbench.tree.enableStickyScroll', false);
			configurationService.setUserConfiguration('workbench.tree.stickyScrollMaxItemCount', 1);
		}, true);
		container.classList.add('interactive-list');
		container.style.width = '500.5px';
		container.style.height = '600px';
		container.style.setProperty('--vscode-spacing-size60', '6px');
		container.style.setProperty('--vscode-spacing-size80', '8px');
		container.style.setProperty('--vscode-spacing-size120', '12px');
		container.style.setProperty('--vscode-spacing-size160', '16px');
		container.style.setProperty('--vscode-spacing-size200', '20px');
		container.style.setProperty('--vscode-cornerRadius-medium', '6px');
		container.style.setProperty('--vscode-chat-requestBubbleBackground', 'rgb(1, 2, 3)');
		container.style.setProperty('--vscode-chat-requestBubbleHoverBackground', 'rgb(4, 5, 6)');
		// The hover checks dispatch synthetic mouse events. Keep a real pointer that happens to rest over the
		// test window (Linux Electron) from also matching `:hover` and leaving a bubble in its hover color.
		container.style.pointerEvents = 'none';
		const hasStickyShadowRule = Array.from(container.querySelectorAll('style')).some(style =>
			style.textContent?.includes('.monaco-tree-sticky-container-shadow') && style.textContent.includes('box-shadow'));
		const firstParagraph = 'question with an attachment '.repeat(20).trim();
		const text = [firstParagraph, ...Array.from({ length: 7 }, (_, index) => `question with an attachment, paragraph ${index + 1}`)].join('\n\n');
		const attachment: IChatRequestVariableEntry = {
			kind: 'file',
			id: 'attachment',
			name: 'attachment.ts',
			value: URI.file('/test/attachment.ts'),
		};
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
		}, { variables: [attachment] }, 0);
		const response = Array.from({ length: 40 }, (_, index) => `response line ${index}`).join('\n\n');
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(response) });
		request.response?.complete();

		widget.refresh();
		widget.layout(600, 500.5);
		await waitForStableLayout(widget);
		widget.layout(600, 500.5);
		widget.scrollTop = 0;
		await nextFrame();

		const requestRow = container.querySelector<HTMLElement>('.monaco-list-rows > .monaco-list-row.request');
		const sourceRequestContainer = requestRow?.querySelector<HTMLElement>('.interactive-item-container.interactive-request');
		const sourceRequestBubble = requestRow?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		assert.ok(requestRow && sourceRequestContainer && sourceRequestBubble);
		const rowBounds = requestRow.getBoundingClientRect();
		const sourceBounds = sourceRequestBubble.getBoundingClientRect();
		const sourceStart = sourceBounds.top - rowBounds.top;
		const sourceEnd = sourceBounds.bottom - rowBounds.top;
		const stickyTopPadding = parseFloat(mainWindow.getComputedStyle(container).getPropertyValue('--vscode-spacing-size80'));
		const stickySourceStart = Math.max(0, sourceStart - stickyTopPadding);
		assert.ok(sourceStart > stickyTopPadding);
		const sourcePaddingTop = mainWindow.getComputedStyle(sourceRequestContainer).paddingTop;

		widget.scrollTop = stickySourceStart;
		await nextFrame();
		const stickyBeforeSourceLeaves = container.querySelector('.monaco-tree-sticky-row');
		const sourceBubbleTopBeforeSticky = sourceRequestBubble.getBoundingClientRect().top;

		sourceRequestBubble.dispatchEvent(new mainWindow.MouseEvent('mouseenter'));
		widget.scrollTop = stickySourceStart + 1;
		await nextFrame();
		const partiallyVisibleStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		const stickyContainer = container.querySelector<HTMLElement>('.monaco-tree-sticky-container');
		const partialRequestContainer = partiallyVisibleStickyRow?.querySelector<HTMLElement>('.interactive-item-container.interactive-request');
		const partialRequestValue = partialRequestContainer?.querySelector<HTMLElement>(':scope > .value');
		const partialRequestBubble = partiallyVisibleStickyRow?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		const partialFirstParagraph = partialRequestBubble?.querySelector<HTMLElement>('p:first-child');
		const stickyShadow = stickyContainer?.querySelector<HTMLElement>('.monaco-tree-sticky-container-shadow');
		assert.ok(partiallyVisibleStickyRow && stickyContainer && partialRequestContainer && partialRequestValue && partialRequestBubble && partialFirstParagraph && stickyShadow);
		const partialRequestStyle = mainWindow.getComputedStyle(partialRequestContainer);
		const partialBubbleStyle = mainWindow.getComputedStyle(partialRequestBubble);
		const partialFirstParagraphStyle = mainWindow.getComputedStyle(partialFirstParagraph);
		const partialInlineContinuationStyle = mainWindow.getComputedStyle(partialFirstParagraph, '::after');
		const partialLineHeight = Number.parseFloat(partialFirstParagraphStyle.lineHeight);
		const partialLineCount = partialFirstParagraph.getBoundingClientRect().height / partialLineHeight;
		const partialBubbleVerticalChrome = Number.parseFloat(partialBubbleStyle.paddingTop)
			+ Number.parseFloat(partialBubbleStyle.paddingBottom)
			+ Number.parseFloat(partialBubbleStyle.borderTopWidth)
			+ Number.parseFloat(partialBubbleStyle.borderBottomWidth);
		const partialState = {
			row: partiallyVisibleStickyRow.classList.contains('source-node-partially-visible'),
			container: stickyContainer.classList.contains('source-node-partially-visible'),
			sourceExtendsBelowSticky: sourceRequestBubble.getBoundingClientRect().bottom > partialRequestBubble.getBoundingClientRect().bottom,
			activationJump: Math.round(partialRequestBubble.getBoundingClientRect().top - sourceBubbleTopBeforeSticky),
			widthDifference: Math.abs(sourceBounds.width - partialRequestBubble.getBoundingClientRect().width),
			paddingTop: partialRequestStyle.paddingTop,
			paddingBottom: partialRequestStyle.paddingBottom,
			bubbleMarginBottom: partialBubbleStyle.marginBottom,
			bubbleBottomRadius: [partialBubbleStyle.borderBottomLeftRadius, partialBubbleStyle.borderBottomRightRadius],
			shadowDisplay: mainWindow.getComputedStyle(stickyShadow).display,
			shadowTransform: mainWindow.getComputedStyle(stickyShadow).transform,
			hasMore: partialRequestBubble.classList.contains('chat-request-has-more'),
			inlineContinuationContent: partialInlineContinuationStyle.content,
			lineCountAtMostTwo: partialLineCount <= 2.01,
			firstParagraphMarginBottom: partialFirstParagraphStyle.marginBottom,
			bubbleHasNoExtraLineSpace: Math.abs(partialRequestBubble.getBoundingClientRect().height - partialFirstParagraph.getBoundingClientRect().height - partialBubbleVerticalChrome) < 0.01,
			lineClamp: partialFirstParagraphStyle.getPropertyValue('-webkit-line-clamp'),
			requestVisible: partiallyVisibleStickyRow.textContent?.includes('question with an attachment'),
			valueContainsOnlyBubble: partialRequestValue.childElementCount === 1 && partialRequestValue.firstElementChild === partialRequestBubble,
			originCount: partiallyVisibleStickyRow.querySelectorAll('.chat-request-origin').length,
			attachmentCount: partiallyVisibleStickyRow.querySelectorAll('.chat-request-attachment-cards').length,
			timestampCount: partiallyVisibleStickyRow.querySelectorAll('.chat-request-timestamp').length,
			checkpointHidden: partiallyVisibleStickyRow.querySelector('.checkpoint-container')?.classList.contains('hidden'),
		};
		const stickyCreationHoverState = {
			stickyInheritedHover: partialRequestContainer.classList.contains('request-bubble-hovered'),
			stickyBackground: mainWindow.getComputedStyle(partialRequestBubble).backgroundColor,
		};
		sourceRequestBubble.dispatchEvent(new mainWindow.MouseEvent('mouseleave'));
		sourceRequestBubble.dispatchEvent(new mainWindow.MouseEvent('mouseenter'));
		const sourceHoverState = {
			stickySynchronized: partialRequestContainer.classList.contains('request-bubble-hovered'),
			stickyBackground: mainWindow.getComputedStyle(partialRequestBubble).backgroundColor,
		};
		sourceRequestBubble.dispatchEvent(new mainWindow.MouseEvent('mouseleave'));
		partialRequestBubble.dispatchEvent(new mainWindow.MouseEvent('mouseenter'));
		const stickyHoverState = {
			sourceSynchronized: sourceRequestContainer.classList.contains('request-bubble-hovered'),
			sourceBackground: mainWindow.getComputedStyle(sourceRequestBubble).backgroundColor,
		};
		partialRequestBubble.dispatchEvent(new mainWindow.MouseEvent('mouseleave'));
		const hoverRestoredState = {
			sourceSynchronized: sourceRequestContainer.classList.contains('request-bubble-hovered'),
			stickySynchronized: partialRequestContainer.classList.contains('request-bubble-hovered'),
			sourceBackground: mainWindow.getComputedStyle(sourceRequestBubble).backgroundColor,
			stickyBackground: mainWindow.getComputedStyle(partialRequestBubble).backgroundColor,
		};

		const coveredSourceScrollTop = widget.scrollTop
			+ Math.ceil(sourceRequestBubble.getBoundingClientRect().bottom - partialRequestBubble.getBoundingClientRect().bottom)
			+ 1;
		widget.scrollTop = coveredSourceScrollTop;
		await nextFrame();
		const coveredSourceStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		const coveredSourceStickyBubble = coveredSourceStickyRow?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		assert.ok(coveredSourceStickyRow && coveredSourceStickyBubble);
		const coveredSourceState = {
			row: coveredSourceStickyRow.classList.contains('source-node-partially-visible'),
			container: stickyContainer.classList.contains('source-node-partially-visible'),
			sourceStillVisible: sourceRequestBubble.getBoundingClientRect().bottom > stickyContainer.getBoundingClientRect().top,
			sourceExtendsBelowSticky: sourceRequestBubble.getBoundingClientRect().bottom > coveredSourceStickyBubble.getBoundingClientRect().bottom,
			bubbleBottomRadius: [
				mainWindow.getComputedStyle(coveredSourceStickyBubble).borderBottomLeftRadius,
				mainWindow.getComputedStyle(coveredSourceStickyBubble).borderBottomRightRadius,
			],
		};

		widget.scrollTop = sourceEnd + 1;
		await nextFrame();
		const fullyHiddenStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		const fullRequestContainer = fullyHiddenStickyRow?.querySelector<HTMLElement>('.interactive-item-container.interactive-request');
		const fullRequestValue = fullRequestContainer?.querySelector<HTMLElement>(':scope > .value');
		const fullRequestBubble = fullyHiddenStickyRow?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		const fullFirstParagraph = fullRequestBubble?.querySelector<HTMLElement>('p:first-child');
		assert.ok(fullyHiddenStickyRow && fullRequestContainer && fullRequestValue && fullRequestBubble && fullFirstParagraph);
		const fullRequestStyle = mainWindow.getComputedStyle(fullRequestContainer);
		const fullBubbleStyle = mainWindow.getComputedStyle(fullRequestBubble);
		const fullState = {
			row: fullyHiddenStickyRow.classList.contains('source-node-partially-visible'),
			container: stickyContainer.classList.contains('source-node-partially-visible'),
			paddingTop: fullRequestStyle.paddingTop,
			paddingBottom: fullRequestStyle.paddingBottom,
			bubbleMarginBottom: fullBubbleStyle.marginBottom,
			bubbleBottomRadius: [fullBubbleStyle.borderBottomLeftRadius, fullBubbleStyle.borderBottomRightRadius],
			shadowDisplay: mainWindow.getComputedStyle(stickyShadow).display,
			shadowGap: stickyShadow.getBoundingClientRect().top - stickyContainer.getBoundingClientRect().bottom,
			shadowSpacerHeight: mainWindow.getComputedStyle(stickyShadow, '::before').height,
			inlineContinuationContent: mainWindow.getComputedStyle(fullFirstParagraph, '::after').content,
			continuationContent: mainWindow.getComputedStyle(fullRequestBubble, '::after').content,
			lineClamp: mainWindow.getComputedStyle(fullFirstParagraph).getPropertyValue('-webkit-line-clamp'),
			valueContainsOnlyBubble: fullRequestValue.childElementCount === 1 && fullRequestValue.firstElementChild === fullRequestBubble,
			originCount: fullyHiddenStickyRow.querySelectorAll('.chat-request-origin').length,
			timestampCount: fullyHiddenStickyRow.querySelectorAll('.chat-request-timestamp').length,
		};

		widget.scrollTop = stickySourceStart + 1;
		await nextFrame();
		const returnedPartialStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		const returnedPartialRequestContainer = returnedPartialStickyRow?.querySelector<HTMLElement>('.interactive-item-container.interactive-request');
		assert.ok(returnedPartialStickyRow && returnedPartialRequestContainer);
		const returnedPartialState = {
			row: returnedPartialStickyRow.classList.contains('source-node-partially-visible'),
			container: stickyContainer.classList.contains('source-node-partially-visible'),
			paddingBottom: mainWindow.getComputedStyle(returnedPartialRequestContainer).paddingBottom,
			shadowDisplay: mainWindow.getComputedStyle(stickyShadow).display,
		};

		container.style.width = '503.25px';
		widget.layout(600, 503.25);
		await nextFrame();
		await nextFrame();
		const resizedSourceBubble = requestRow.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		const resizedStickyBubble = container.querySelector<HTMLElement>('.monaco-tree-sticky-row .chat-markdown-part.rendered-markdown');
		const resizedStickyParagraph = resizedStickyBubble?.querySelector<HTMLElement>('p:first-child');
		assert.ok(resizedSourceBubble && resizedStickyBubble && resizedStickyParagraph);
		const resizedParagraphStyle = mainWindow.getComputedStyle(resizedStickyParagraph);
		const resizedState = {
			widthDifference: Math.abs(resizedSourceBubble.getBoundingClientRect().width - resizedStickyBubble.getBoundingClientRect().width),
			lineCountAtMostTwo: resizedStickyParagraph.getBoundingClientRect().height / Number.parseFloat(resizedParagraphStyle.lineHeight) <= 2.01,
			firstParagraphMarginBottom: resizedParagraphStyle.marginBottom,
		};
		container.style.width = '500.5px';
		widget.layout(600, 500.5);
		await nextFrame();
		await nextFrame();

		widget.scrollTop = sourceEnd + 1;
		await nextFrame();
		const returnedFullStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
		const returnedFullRequestContainer = returnedFullStickyRow?.querySelector<HTMLElement>('.interactive-item-container.interactive-request');
		assert.ok(returnedFullStickyRow && returnedFullRequestContainer);
		const returnedFullState = {
			row: returnedFullStickyRow.classList.contains('source-node-partially-visible'),
			container: stickyContainer.classList.contains('source-node-partially-visible'),
			paddingBottom: mainWindow.getComputedStyle(returnedFullRequestContainer).paddingBottom,
			shadowDisplay: mainWindow.getComputedStyle(stickyShadow).display,
			shadowGap: stickyShadow.getBoundingClientRect().top - stickyContainer.getBoundingClientRect().bottom,
		};

		widget.scrollTop = sourceEnd + widget.renderHeight * 2;
		await nextFrame();
		await nextFrame();
		const sourceWasVirtualized = !container.querySelector('.monaco-list-rows > .monaco-list-row.request');
		const stickyOnlyBubble = container.querySelector<HTMLElement>('.monaco-tree-sticky-row .chat-markdown-part.rendered-markdown');
		assert.ok(stickyOnlyBubble);
		stickyOnlyBubble.dispatchEvent(new mainWindow.MouseEvent('mouseenter'));
		widget.scrollTop = sourceEnd + 1;
		await nextFrame();
		await nextFrame();
		const remountedSourceContainer = container.querySelector<HTMLElement>('.monaco-list-rows > .monaco-list-row.request .interactive-item-container.interactive-request');
		const remountedSourceBubble = remountedSourceContainer?.querySelector<HTMLElement>('.chat-markdown-part.rendered-markdown');
		assert.ok(remountedSourceContainer && remountedSourceBubble);
		const sourceRemountHoverState = {
			sourceWasVirtualized,
			sourceInheritedHover: remountedSourceContainer.classList.contains('request-bubble-hovered'),
			sourceBackground: mainWindow.getComputedStyle(remountedSourceBubble).backgroundColor,
		};
		stickyOnlyBubble.dispatchEvent(new mainWindow.MouseEvent('mouseleave'));

		assert.deepStrictEqual({
			hasStickyShadowRule,
			sourceOriginCount: requestRow.querySelectorAll('.chat-request-origin').length,
			sourceAttachmentCount: requestRow.querySelectorAll('.chat-request-attachment-cards').length,
			sourceCheckpointHidden: requestRow.querySelector('.checkpoint-container')?.classList.contains('hidden'),
			sourcePaddingTop,
			stickyBeforeSourceLeaves: !!stickyBeforeSourceLeaves,
			partialState,
			stickyCreationHoverState,
			sourceHoverState,
			stickyHoverState,
			hoverRestoredState,
			coveredSourceState,
			fullState,
			returnedPartialState,
			resizedState,
			returnedFullState,
			sourceRemountHoverState,
		}, {
			hasStickyShadowRule: true,
			sourceOriginCount: 1,
			sourceAttachmentCount: 1,
			sourceCheckpointHidden: false,
			sourcePaddingTop: '20px',
			stickyBeforeSourceLeaves: false,
			partialState: {
				row: true,
				container: true,
				sourceExtendsBelowSticky: true,
				activationJump: 0,
				widthDifference: 0,
				paddingTop: '8px',
				paddingBottom: '0px',
				bubbleMarginBottom: '0px',
				bubbleBottomRadius: ['0px', '0px'],
				shadowDisplay: 'none',
				shadowTransform: 'none',
				hasMore: true,
				inlineContinuationContent: '"…"',
				lineCountAtMostTwo: true,
				firstParagraphMarginBottom: '0px',
				bubbleHasNoExtraLineSpace: true,
				lineClamp: '2',
				requestVisible: true,
				valueContainsOnlyBubble: true,
				originCount: 0,
				attachmentCount: 0,
				timestampCount: 0,
				checkpointHidden: true,
			},
			stickyCreationHoverState: {
				stickyInheritedHover: true,
				stickyBackground: 'rgb(4, 5, 6)',
			},
			sourceHoverState: {
				stickySynchronized: true,
				stickyBackground: 'rgb(4, 5, 6)',
			},
			stickyHoverState: {
				sourceSynchronized: true,
				sourceBackground: 'rgb(4, 5, 6)',
			},
			hoverRestoredState: {
				sourceSynchronized: false,
				stickySynchronized: false,
				sourceBackground: 'rgb(1, 2, 3)',
				stickyBackground: 'rgb(1, 2, 3)',
			},
			coveredSourceState: {
				row: false,
				container: false,
				sourceStillVisible: true,
				sourceExtendsBelowSticky: false,
				bubbleBottomRadius: ['6px', '6px'],
			},
			fullState: {
				row: false,
				container: false,
				paddingTop: '8px',
				paddingBottom: '0px',
				bubbleMarginBottom: '0px',
				bubbleBottomRadius: ['6px', '6px'],
				shadowDisplay: 'block',
				shadowGap: 8,
				shadowSpacerHeight: '8px',
				inlineContinuationContent: '"…"',
				continuationContent: 'none',
				lineClamp: '2',
				valueContainsOnlyBubble: true,
				originCount: 0,
				timestampCount: 0,
			},
			returnedPartialState: {
				row: true,
				container: true,
				paddingBottom: '0px',
				shadowDisplay: 'none',
			},
			resizedState: {
				widthDifference: 0,
				lineCountAtMostTwo: true,
				firstParagraphMarginBottom: '0px',
			},
			returnedFullState: {
				row: false,
				container: false,
				paddingBottom: '0px',
				shadowDisplay: 'block',
				shadowGap: 8,
			},
			sourceRemountHoverState: {
				sourceWasVirtualized: true,
				sourceInheritedHover: true,
				sourceBackground: 'rgb(4, 5, 6)',
			},
		});

		disposables.dispose();
	});

	test('keeps one-line and two-line sticky requests stable through push-out', async () => {
		const [oneLine, twoLines] = await Promise.all([
			measureFirstRequestPushOut('short first question'),
			measureFirstRequestPushOut('long first question '.repeat(20)),
		]);

		const summarize = (result: typeof oneLine) => ({
			stableRerenders: result.rerenderedRowHeights.length === 4
				&& result.rerenderedRowHeights.every(height => Math.abs(height - result.rowHeight) <= 1),
			smoothPushOut: result.samples.every(sample => Math.abs(sample.actualHeight - sample.expectedHeight) <= 2),
			visibleContent: result.samples.every(sample => sample.hasVisibleBubble),
		});

		assert.deepStrictEqual({
			oneLine: { lineCount: oneLine.stickyLineCount, ...summarize(oneLine) },
			twoLines: { lineCount: twoLines.stickyLineCount, tallerThanOneLine: twoLines.rowHeight > oneLine.rowHeight, ...summarize(twoLines) },
		}, {
			oneLine: { lineCount: 1, stableRerenders: true, smoothPushOut: true, visibleContent: true },
			twoLines: { lineCount: 2, tallerThanOneLine: true, stableRerenders: true, smoothPushOut: true, visibleContent: true },
		});
	});

	suite('sticky content retention', () => {
		async function createTranscript(text = 'Keep this request visible while its response changes and the transcript is resized. '.repeat(3), completeResponse = true) {
			const context = createWidget({}, configurationService => {
				configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
				configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
				configurationService.setUserConfiguration(ChatConfiguration.CollapseCompletedResponses, false);
			}, true);
			const { model, container, widget, viewModel } = context;
			container.classList.add('interactive-list');
			// Pin the workbench font size so prompt wrapping doesn't depend on the body font, which the full suite changes to 11px.
			container.style.fontSize = '13px';
			container.style.setProperty('--vscode-spacing-size80', '8px');
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			model.acceptResponseProgress(request, {
				kind: 'markdownContent',
				content: new MarkdownString('```typescript\nconst answer = 42;\n```\n\n' + Array.from({ length: 40 }, (_, index) => `Response paragraph ${index}.`).join('\n\n')),
			});
			if (completeResponse) {
				request.response?.complete();
			}
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const response = viewModel.getItems().find(isResponseVM);
			assert.ok(response);
			const responseTop = widget.getElementTop(response);
			assert.notStrictEqual(responseTop, undefined);
			widget.scrollTop = responseTop! + 200;
			await waitForStableLayout(widget);
			await nextFrame();
			const row = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
			const bubble = row?.querySelector<HTMLElement>('.chat-markdown-part');
			assert.ok(row && bubble);
			return { ...context, request, row, bubble };
		}

		function getOverlayClipBounds(container: HTMLElement) {
			const list = container.querySelector<HTMLElement>('.monaco-list');
			const clip = container.querySelector<HTMLElement>('.chat-list-overlay-clip');
			assert.ok(list && clip && clip.parentElement === list);
			const listBounds = list.getBoundingClientRect();
			const clipBounds = clip.getBoundingClientRect();
			return {
				top: Math.round(clipBounds.top - listBounds.top),
				right: Math.round(listBounds.right - clipBounds.right),
				bottom: Math.round(listBounds.bottom - clipBounds.bottom),
				left: Math.round(clipBounds.left - listBounds.left),
			};
		}

		test('does not attach an MCP clipping anchor for a transcript without apps', async () => {
			const { container, widget } = await createTranscript();
			const pinned = container.querySelector('.chat-list-overlay-clip');
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				pinned,
				unpinned: container.querySelector('.chat-list-overlay-clip'),
			}, { pinned: null, unpinned: null });
		});

		test('lazily attaches one clipping anchor without hiding or collapsing the overlay', async () => {
			const { container, widget } = await createTranscript();
			const clip = widget.getOverlayClippingContainer();
			const overlay = store.add(new OverlayLayoutElement());
			mainWindow.document.body.appendChild(overlay.root);
			overlay.setAnchorElement(container, { clippingContainer: clip });
			await nextFrame();

			const clipBounds = clip.getBoundingClientRect();
			const overlayBounds = overlay.root.getBoundingClientRect();
			const hitX = clipBounds.left + clipBounds.width / 2;
			const hitY = clipBounds.top + clipBounds.height / 2;
			const hitTarget = mainWindow.document.elementFromPoint(hitX, hitY);
			assert.deepStrictEqual({
				sameClip: widget.getOverlayClippingContainer() === clip,
				clipCount: container.querySelectorAll('.chat-list-overlay-clip').length,
				clipVisibility: mainWindow.getComputedStyle(clip).visibility,
				overlayVisibility: mainWindow.getComputedStyle(overlay.content).visibility,
				overlayHitTestable: hitTarget === overlay.content,
				hasGeometry: clipBounds.width > 0 && clipBounds.height > 0,
				inset: {
					top: Math.round(overlayBounds.top - clipBounds.top),
					right: Math.round(clipBounds.right - overlayBounds.right),
					bottom: Math.round(clipBounds.bottom - overlayBounds.bottom),
					left: Math.round(overlayBounds.left - clipBounds.left),
				},
				clipPath: mainWindow.getComputedStyle(overlay.root).clipPath,
				stickyInset: getOverlayClipBounds(container).top,
			}, {
				sameClip: true,
				clipCount: 1,
				clipVisibility: 'visible',
				overlayVisibility: 'visible',
				overlayHitTestable: true,
				hasGeometry: true,
				inset: { top: 0, right: 0, bottom: 0, left: 0 },
				clipPath: 'content-box',
				stickyInset: widget.stickyScrollDomNode!.offsetHeight,
			});
		});

		test('clips MCP app overlays below appearing, resized and hidden sticky prompts', async () => {
			const { container, widget } = await createTranscript('Keep the MCP app visible while scrolling the transcript.');
			widget.getOverlayClippingContainer();
			const stickyNode = widget.stickyScrollDomNode;
			assert.ok(stickyNode);
			const pinnedScrollTop = widget.scrollTop;
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const initial = getOverlayClipBounds(container);
			const initialStickyHeight = stickyNode.offsetHeight;

			widget.scrollTop = pinnedScrollTop;
			await waitForStableLayout(widget);
			const pinned = getOverlayClipBounds(container);
			const pinnedStickyHeight = stickyNode.offsetHeight;

			container.style.width = '150px';
			widget.layout(300, 150);
			await waitForStableLayout(widget);
			const narrowed = getOverlayClipBounds(container);
			const narrowedStickyHeight = stickyNode.offsetHeight;

			container.style.width = '500px';
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const restored = getOverlayClipBounds(container);
			const restoredStickyHeight = stickyNode.offsetHeight;

			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				initial,
				initialStickyHeight,
				pinned,
				promptAppeared: pinnedStickyHeight > 0,
				narrowed,
				promptGrew: narrowedStickyHeight > pinnedStickyHeight,
				restored,
				promptHeightRestored: restoredStickyHeight === pinnedStickyHeight,
				sameStickyNode: widget.stickyScrollDomNode === stickyNode,
				hidden: getOverlayClipBounds(container),
				hiddenStickyHeight: stickyNode.offsetHeight,
			}, {
				initial: { top: 0, right: 0, bottom: 0, left: 0 },
				initialStickyHeight: 0,
				pinned: { top: pinnedStickyHeight, right: 0, bottom: 0, left: 0 },
				promptAppeared: true,
				narrowed: { top: narrowedStickyHeight, right: 0, bottom: 0, left: 0 },
				promptGrew: true,
				restored: { top: pinnedStickyHeight, right: 0, bottom: 0, left: 0 },
				promptHeightRestored: true,
				sameStickyNode: true,
				hidden: { top: 0, right: 0, bottom: 0, left: 0 },
				hiddenStickyHeight: 0,
			});
		});

		test('rebinds MCP app overlay clipping after sticky scroll toggles and preserves scrolling to the first prompt', async () => {
			const { container, widget, viewModel, instantiationService } = await createTranscript();
			widget.getOverlayClippingContainer();
			const configurationService = instantiationService.get(IConfigurationService);
			assert.ok(configurationService instanceof TestConfigurationService);
			const originalStickyNode = widget.stickyScrollDomNode;
			const originalClip = container.querySelector('.chat-list-overlay-clip');
			assert.ok(originalStickyNode && originalClip);
			const pinnedScrollTop = widget.scrollTop;
			const snapshotTranscript = () => ({
				scrollHeight: widget.scrollHeight,
				contentHeight: widget.contentHeight,
				items: viewModel.getItems().map(item => ({
					id: item.id,
					text: isRequestVM(item) ? item.messageText : isResponseVM(item) ? item.response.toString() : '',
				})),
				firstPromptTop: container.querySelector('.monaco-list-rows .interactive-request .chat-markdown-part')?.getBoundingClientRect().top,
			});
			const setStickyScrollEnabled = async (enabled: boolean) => {
				await configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
					affectedKeys: new Set([ChatConfiguration.ExperimentalStickyScrollEnabled]),
					affectsConfiguration: key => key === ChatConfiguration.ExperimentalStickyScrollEnabled,
				}));
				await waitForStableLayout(widget);
			};

			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const initialTranscript = snapshotTranscript();
			assert.notStrictEqual(initialTranscript.firstPromptTop, undefined);
			widget.scrollTop = pinnedScrollTop;
			await waitForStableLayout(widget);
			const scrollHeights = [widget.scrollHeight];

			await setStickyScrollEnabled(false);
			const disabled = {
				bounds: getOverlayClipBounds(container),
				nodeRemoved: widget.stickyScrollDomNode === undefined && !originalStickyNode.isConnected,
			};
			scrollHeights.push(widget.scrollHeight);

			await setStickyScrollEnabled(true);
			const replacementStickyNode = widget.stickyScrollDomNode;
			assert.ok(replacementStickyNode);
			const enabled = {
				bounds: getOverlayClipBounds(container),
				nodeReplaced: replacementStickyNode !== originalStickyNode,
				promptVisible: replacementStickyNode.offsetHeight > 0,
			};
			const replacementStickyHeight = replacementStickyNode.offsetHeight;
			scrollHeights.push(widget.scrollHeight);

			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				disabled,
				enabled,
				sameClip: container.querySelector('.chat-list-overlay-clip') === originalClip,
				scrollHeights,
				returnedScrollTop: widget.scrollTop,
				returnedBounds: getOverlayClipBounds(container),
				returnedTranscript: snapshotTranscript(),
			}, {
				disabled: { bounds: { top: 0, right: 0, bottom: 0, left: 0 }, nodeRemoved: true },
				enabled: { bounds: { top: replacementStickyHeight, right: 0, bottom: 0, left: 0 }, nodeReplaced: true, promptVisible: true },
				sameClip: true,
				scrollHeights: [initialTranscript.scrollHeight, initialTranscript.scrollHeight, initialTranscript.scrollHeight],
				returnedScrollTop: 0,
				returnedBounds: { top: 0, right: 0, bottom: 0, left: 0 },
				returnedTranscript: initialTranscript,
			});
		});

		for (const partiallyVisible of [false, true]) {
			test(`multi-paragraph sticky requests retain their width when rendered (source partially visible: ${partiallyVisible})`, async () => {
				const { container, widget } = await createTranscript('Short introduction.\n\n' + 'A longer continuation determines the width of the request bubble. '.repeat(12));
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				const source = container.querySelector<HTMLElement>('.monaco-list-rows .interactive-request .chat-markdown-part');
				assert.ok(source);
				const sourceBounds = source.getBoundingClientRect();
				const scrollTop = partiallyVisible
					? Math.max(0, sourceBounds.top - container.getBoundingClientRect().top - 8) + 1
					: sourceBounds.bottom + 200;
				const measure = () => {
					const row = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');
					const bubble = row?.querySelector<HTMLElement>('.chat-markdown-part');
					assert.ok(row && bubble);
					const bounds = bubble.getBoundingClientRect();
					return {
						matchesSourceWidth: Math.abs(bounds.width - sourceBounds.width) < 1,
						matchesSourceLeft: Math.abs(bounds.left - sourceBounds.left) < 1,
						partiallyVisible: row.classList.contains('source-node-partially-visible'),
					};
				};

				widget.scrollTop = scrollTop;
				const samples = [measure()];
				await waitForStableLayout(widget);
				samples.push(measure());
				for (let render = 0; render < 3; render++) {
					widget.rerender();
					samples.push(measure());
					await nextFrame();
					samples.push(measure());
				}

				assert.deepStrictEqual(samples, samples.map(() => ({
					matchesSourceWidth: true,
					matchesSourceLeft: true,
					partiallyVisible,
				})));
			});
		}

		test('streaming and completion preserve the width of an offscreen sticky request', async () => {
			const { container, widget, model, request } = await createTranscript('Short introduction.\n\n' + 'A longer continuation determines the width of the request bubble. '.repeat(12), false);
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const source = container.querySelector<HTMLElement>('.monaco-list-rows .interactive-request .chat-markdown-part');
			assert.ok(source);
			const sourceWidth = source.getBoundingClientRect().width;
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			assert.strictEqual(container.querySelector('.monaco-list-rows .interactive-request'), null);
			const initialBubble = container.querySelector('.monaco-tree-sticky-row .chat-markdown-part');
			assert.ok(initialBubble);
			const widths: number[] = [];
			const measure = () => {
				const stickyBubble = container.querySelector<HTMLElement>('.monaco-tree-sticky-row .chat-markdown-part');
				assert.ok(stickyBubble);
				widths.push(stickyBubble.getBoundingClientRect().width);
			};
			measure();

			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('\n\nNew response content.') });
			widget.refresh();
			measure();
			for (let frame = 0; frame < 3; frame++) {
				await nextFrame();
				measure();
			}
			request.response?.complete();
			widget.refresh();
			measure();
			for (let frame = 0; frame < 3; frame++) {
				await nextFrame();
				measure();
			}

			assert.deepStrictEqual({
				replaced: container.querySelector('.monaco-tree-sticky-row .chat-markdown-part') !== initialBubble,
				widths,
			}, {
				replaced: true,
				widths: widths.map(() => sourceWidth),
			});
		});

		test('unchanged and height-only layouts preserve sticky DOM, focus and reading position without measuring', async () => {
			const { container, widget, model, row, bubble } = await createTranscript();
			const boundsReads = sinon.spy(bubble, 'getBoundingClientRect');
			const heightReads = sinon.spy(row, 'offsetHeight', ['get']).get;
			const scrollTop = widget.scrollTop;
			const editors = [...widget.editorsInUse()];
			widget.stickyScrollDomNode?.focus();
			for (const height of [300, 300, 320, 280, 300]) {
				widget.layout(height, 500);
				await nextFrame();
			}
			assert.deepStrictEqual({
				sameRow: container.querySelector('.monaco-tree-sticky-row') === row,
				sameBubble: row.querySelector('.chat-markdown-part') === bubble,
				focused: mainWindow.document.activeElement === widget.stickyScrollDomNode,
				anchored: widget.scrollTop === scrollTop,
				sameEditors: editors.every((editor, index) => [...widget.editorsInUse()][index] === editor),
				requests: model.getRequests().length,
				boundsReads: boundsReads.callCount, heightReads: heightReads.callCount,
			}, {
				sameRow: true, sameBubble: true, focused: true, anchored: true, sameEditors: true,
				requests: 1, boundsReads: 0, heightReads: 0,
			});
		});

		test('width changes keep sticky templates and code editors while updating measured geometry', async () => {
			const { container, widget, row, bubble } = await createTranscript();
			const beforeBounds = bubble.getBoundingClientRect();
			const editors = [...widget.editorsInUse()];
			const boundsReads = sinon.spy(bubble, 'getBoundingClientRect');
			container.style.width = '320px';
			widget.layout(300, 320);
			await waitForStableLayout(widget);
			const measured = boundsReads.callCount > 0;
			const afterBounds = bubble.getBoundingClientRect();
			assert.deepStrictEqual({
				sameRow: container.querySelector('.monaco-tree-sticky-row') === row,
				sameBubble: row.querySelector('.chat-markdown-part') === bubble,
				measured,
				narrower: afterBounds.width < beforeBounds.width,
				sameHeight: afterBounds.height === beforeBounds.height,
				visible: row.getBoundingClientRect().height > 0,
				sameEditors: editors.length > 0 && editors.every((editor, index) => [...widget.editorsInUse()][index] === editor),
			}, { sameRow: true, sameBubble: true, measured: true, narrower: true, sameHeight: true, visible: true, sameEditors: true });
		});

		test('streaming and hidden content updates do not replace an unchanged pinned request', async () => {
			const { container, widget, model, row, bubble } = await createTranscript();
			const scrollTop = widget.scrollTop;
			const text = 'A later streaming request';
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			for (let index = 0; index < 3; index++) {
				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(Array.from({ length: 10 }, (_, paragraph) => `Streaming chunk ${index}, paragraph ${paragraph}.`).join('\n\n') + '\n\n') });
				widget.refresh();
				await nextFrame();
			}
			widget.setVisible(false);
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Updated while hidden.') });
			request.response?.complete();
			widget.refresh();
			widget.setVisible(true);
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			const retained = container.querySelector('.monaco-tree-sticky-row') === row && row.querySelector('.chat-markdown-part') === bubble;
			const anchored = widget.scrollTop === scrollTop;
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				retained, anchored, requests: model.getRequests().length,
				updated: container.textContent?.includes('Updated while hidden.'),
				newStickyRequest: container.querySelector('.monaco-tree-sticky-row')?.textContent?.includes(text),
			}, { retained: true, anchored: true, requests: 2, updated: true, newStickyRequest: true });
		});

		test('clamps a pinned request that starts with a Markdown block like plain text', async () => {
			const text = 'Keep this request visible while its response changes and the transcript is resized. '.repeat(3).trim();
			const code = Array.from({ length: 8 }, (_, index) => `const value${index} = ${index};`);
			const pin = async (request: string) => {
				const { container, bubble } = await createTranscript(request);
				container.style.setProperty('--vscode-spacing-size40', '4px');
				return bubble;
			};
			const plainHeight = (await pin(text)).getBoundingClientRect().height;
			// How much taller the pinned request is than one with plain text, which is clamped to two lines.
			const extraHeight = async (request: string) => Math.round((await pin(request)).getBoundingClientRect().height - plainHeight) || 0;
			const blockHeight = async (request: string) => (await pin(request)).firstElementChild!.getBoundingClientRect().height;
			const continuedList = await pin('- first\n- second\n\nand more');

			assert.deepStrictEqual({
				list: await extraHeight(`- ${text}\n- ${text}`),
				quote: await extraHeight(`> ${text}`),
				codeBlock: await extraHeight(['```', ...code, '```', text].join('\n')),
				table: await extraHeight(['| first | second |', '| --- | --- |', '| 1 | 2 |', '| 3 | 4 |', '| 5 | 6 |'].join('\n')),
				listWithCodeBlock: await extraHeight(['- first', '  ```', ...code.map(line => `  ${line}`), '  ```', '- second'].join('\n')),
				headingLines: Math.round(await blockHeight(`# ${text}`) / await blockHeight('# short')),
				continuation: mainWindow.getComputedStyle(continuedList.querySelector('li:last-child')!, '::after').content,
			}, {
				// A list keeps the margins of its items: 4px above and below its two lines.
				list: 8,
				quote: 0,
				codeBlock: 0,
				table: 0,
				// The code block is hidden, which leaves two items with another 4px between them.
				listWithCodeBlock: 12,
				headingLines: 2,
				continuation: '"…"',
			});
		});
	});

	test('does not create an empty sticky row for an attachment-only request', async () => {
		const { disposables, model, container, widget } = createWidget({}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
			configurationService.setUserConfiguration('workbench.tree.enableStickyScroll', false);
		});
		const attachment: IChatRequestVariableEntry = {
			kind: 'file',
			id: 'attachment-only',
			name: 'attachment.ts',
			value: URI.file('/test/attachment.ts'),
		};
		const request = model.addRequest({ text: '', parts: [] }, { variables: [attachment] }, 0);
		const response = Array.from({ length: 40 }, (_, index) => `response line ${index}`).join('\n\n');
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(response) });
		request.response?.complete();

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.layout(300, 500);
		widget.scrollTop = 0;
		await nextFrame();

		const requestRow = container.querySelector<HTMLElement>('.monaco-list-rows > .monaco-list-row.request');
		assert.ok(requestRow);
		const sourceState = {
			attachments: requestRow.querySelectorAll('.chat-request-attachment-cards').length,
			requestBubbles: requestRow.querySelectorAll('.chat-markdown-part.rendered-markdown').length,
		};

		widget.scrollTop = requestRow.offsetHeight + 1;
		await nextFrame();
		const stickyContainer = container.querySelector<HTMLElement>('.monaco-tree-sticky-container');

		assert.deepStrictEqual({
			sourceState,
			stickyRows: container.querySelectorAll('.monaco-tree-sticky-row').length,
			stickyContainerEmpty: stickyContainer?.classList.contains('empty'),
		}, {
			sourceState: {
				attachments: 1,
				requestBubbles: 0,
			},
			stickyRows: 0,
			stickyContainerEmpty: true,
		});

		disposables.dispose();
	});

	test('renders transcript context above the request message', async () => {
		const { disposables, model, container, widget } = createWidget();
		const text = 'Tell me about this pull request';
		const attachment: IChatRequestVariableEntry = {
			kind: 'transcriptContext',
			id: 'pull-request-context',
			name: '#42 Fix the issue',
			value: '{}',
			uri: URI.parse('https://github.com/owner/repo/pull/42'),
		};
		model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
		}, { variables: [attachment] }, 0);

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);

		const requestValue = container.querySelector<HTMLElement>('.monaco-list-rows > .monaco-list-row.request .interactive-item-container > .value');
		assert.ok(requestValue);
		const children = Array.from(requestValue.children).filter(child => child.checkVisibility());
		assert.deepStrictEqual({
			attachmentIndex: children.findIndex(child => child.classList.contains('chat-attached-context')),
			messageIndex: children.findIndex(child => child.classList.contains('rendered-markdown')),
		}, {
			attachmentIndex: 0,
			messageIndex: 1,
		});

		disposables.dispose();
	});

	test('does not create an empty sticky row when request text has no renderable parts', async () => {
		const { disposables, model, container, widget } = createWidget({}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
		});
		const request = model.addRequest({ text: 'hidden request text', parts: [] }, { variables: [] }, 0);
		const response = Array.from({ length: 40 }, (_, index) => `response line ${index}`).join('\n\n');
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(response) });
		request.response?.complete();

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.scrollTop = 200;
		await nextFrame();

		const stickyContainer = container.querySelector<HTMLElement>('.monaco-tree-sticky-container');
		assert.deepStrictEqual({
			stickyRows: container.querySelectorAll('.monaco-tree-sticky-row').length,
			stickyContainerEmpty: stickyContainer?.classList.contains('empty'),
		}, {
			stickyRows: 0,
			stickyContainerEmpty: true,
		});

		disposables.dispose();
	});

	test('removes a sticky row whose connected source has no visible geometry', async () => {
		const { disposables, model, container, widget } = createWidget({}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
		});
		const text = 'visible request text';
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
		}, { variables: [] }, 0);
		const response = Array.from({ length: 40 }, (_, index) => `response line ${index}`).join('\n\n');
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(response) });
		request.response?.complete();

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.scrollTop = 0;
		await nextFrame();

		const style = mainWindow.document.createElement('style');
		style.textContent = '.hide-connected-sticky-source .monaco-tree-sticky-row .chat-markdown-part.rendered-markdown { display: none; }';
		container.appendChild(style);
		container.classList.add('hide-connected-sticky-source');
		widget.scrollTop = 200;
		const stickyRowBeforeConnectedValidation = container.querySelectorAll('.monaco-tree-sticky-row').length;
		await nextFrame();
		await nextFrame();
		await nextFrame();
		const stickyContainer = container.querySelector<HTMLElement>('.monaco-tree-sticky-container');
		const hiddenSourceState = {
			stickyRows: container.querySelectorAll('.monaco-tree-sticky-row').length,
			stickyContainerEmpty: stickyContainer?.classList.contains('empty'),
		};

		container.classList.remove('hide-connected-sticky-source');
		widget.rerender();
		await nextFrame();
		await nextFrame();
		const restoredStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');

		assert.deepStrictEqual({
			stickyRowBeforeConnectedValidation,
			hiddenSourceState,
			restoredStickyVisible: restoredStickyRow?.textContent?.includes(text),
		}, {
			stickyRowBeforeConnectedValidation: 1,
			hiddenSourceState: {
				stickyRows: 0,
				stickyContainerEmpty: true,
			},
			restoredStickyVisible: true,
		});

		disposables.dispose();
	});

	test('does not create an empty sticky row while editing a request to an empty value', async () => {
		let editingValue = 'visible request text';
		const { disposables, model, viewModel, container, widget } = createWidget({
			getEditingValue: () => editingValue,
		}, configurationService => {
			configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, true);
			configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, true);
		}, true);
		container.classList.add('interactive-list');
		container.style.setProperty('--vscode-spacing-size80', '8px');
		const text = editingValue;
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
		}, { variables: [] }, 0);
		const response = Array.from({ length: 40 }, (_, index) => `response line ${index}`).join('\n\n');
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(response) });
		request.response?.complete();

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		widget.scrollTop = 200;
		await nextFrame();
		const stickyBeforeEdit = container.querySelector('.monaco-tree-sticky-row')?.textContent?.includes(text);

		editingValue = '';
		viewModel.setEditing(viewModel.getItems().find(isRequestVM)!);
		widget.rerender();
		await nextFrame();
		await nextFrame();

		const stickyContainer = container.querySelector<HTMLElement>('.monaco-tree-sticky-container');
		const emptyEditState = {
			stickyRows: container.querySelectorAll('.monaco-tree-sticky-row').length,
			stickyContainerEmpty: stickyContainer?.classList.contains('empty'),
		};

		editingValue = 'edited request text';
		widget.rerender();
		await nextFrame();
		await nextFrame();
		const restoredStickyRow = container.querySelector<HTMLElement>('.monaco-tree-sticky-row');

		assert.deepStrictEqual({
			stickyBeforeEdit,
			emptyEditState,
			restoredStickyVisible: restoredStickyRow?.textContent?.includes(editingValue),
		}, {
			stickyBeforeEdit: true,
			emptyEditState: {
				stickyRows: 0,
				stickyContainerEmpty: true,
			},
			restoredStickyVisible: true,
		});

		disposables.dispose();
	});

	/** A transcript scrolled to the bottom, whose last response ends in a collapsed completed-response disclosure. */
	async function createCompletedDisclosureAtBottom(options: IChatListWidgetOptions = {}) {
		const { disposables, model, container, widget } = createWidget(options, configurationService => {
			configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
			configurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, ChatProgressVerbosity.Verbose);
		});

		// Enough completed turns for the transcript to overflow the viewport, each with enough
		// steps for the renderer to fold them into a completed-response disclosure.
		for (let turn = 0; turn < 3; turn++) {
			const text = `question ${turn}`;
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
			}, { variables: [] }, 0);

			for (const callId of ['a', 'b', 'c']) {
				const toolInvocation = new ChatToolInvocation({
					invocationMessage: `Running tool ${callId}...`,
					pastTenseMessage: `Ran a tool that did a fairly long thing named ${callId}`,
				}, {
					id: 'my-tool',
					displayName: 'My Tool',
					modelDescription: 'Test tool',
					source: ToolDataSource.Internal,
				}, `${turn}-${callId}`, undefined, {}, {}, request.id);
				model.acceptResponseProgress(request, toolInvocation);
				await toolInvocation.didExecuteTool(undefined);
			}
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`Final response ${turn}\n\nsome more text so the row is taller than a single line.`) });
			request.response?.complete();
		}

		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);
		// Re-layout so the scrollable dimensions match the measured content, then scroll to the end.
		widget.layout(300, 500);
		widget.scrollToEnd();
		await waitForStableLayout(widget);

		const disclosure = Array.from(container.querySelectorAll<HTMLDetailsElement>('.completed-response-disclosure')).at(-1);
		assert.ok(disclosure, 'expected the last response to render a completed-response disclosure');
		const summary = disclosure.querySelector<HTMLElement>('.completed-response-summary');
		assert.ok(summary);
		return { disposables, container, widget, disclosure, summary };
	}

	// Regression test for the completed-response disclosure ("Completed N steps in ..."): expanding
	// a collapsible while the transcript is scrolled to the very bottom used to auto-scroll to the
	// new end, so the revealed content grew *upwards* and pushed the summary off the top of the
	// viewport. The summary must stay put and the content must grow downwards instead.
	test('expanding a collapsible at the bottom of the transcript keeps its header anchored', async () => {
		const { disposables, widget, disclosure, summary } = await createCompletedDisclosureAtBottom();

		const wasAtBottom = widget.isScrolledToBottom;
		const summaryTopBefore = summary.getBoundingClientRect().top;
		summary.click();
		await waitForStableLayout(widget);
		const summaryMovedBy = summary.getBoundingClientRect().top - summaryTopBefore;

		assert.deepStrictEqual({
			wasAtBottom,
			expanded: disclosure.open,
			summaryStayedAnchored: Math.abs(summaryMovedBy) <= 2,
		}, {
			wasAtBottom: true,
			expanded: true,
			summaryStayedAnchored: true,
		}, `summary moved by ${summaryMovedBy}px`);

		disposables.dispose();
	});

	test('expanding a collapsible at the bottom keeps its header anchored at a fractional device pixel ratio', async () => {
		const pixelRatio = 1.5;
		const { disposables, container, widget, disclosure, summary } = await createCompletedDisclosureAtBottom({ pixelRatio: { value: pixelRatio, onDidChange: Event.None } });
		container.classList.add('interactive-list');
		const rows = container.querySelector<HTMLElement>('.monaco-list-rows');
		assert.ok(rows);
		const scrollToEnd = async (height: number) => {
			container.style.height = `${height}px`;
			widget.layout(height, 500);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
		};
		await scrollToEnd(300);
		// At this ratio the list only moves its rows at an odd scroll position, as an even one is a
		// whole number of device pixels. A viewport that is a pixel taller ends on the other.
		if (widget.scrollTop % 2 === 0) {
			await scrollToEnd(301);
		}

		const wasAtBottom = widget.isScrolledToBottom;
		const rowsAlignment = Number.parseFloat(mainWindow.getComputedStyle(rows).marginTop);
		const scrollTopBefore = widget.scrollTop;
		const summaryTopBefore = summary.getBoundingClientRect().top;
		summary.click();
		await waitForStableLayout(widget);
		const summaryMovedBy = summary.getBoundingClientRect().top - summaryTopBefore;

		assert.deepStrictEqual({
			wasAtBottom,
			rowsWereMoved: rowsAlignment !== 0,
			expanded: disclosure.open,
			// The rows are only moved while the list is at the bottom, so the summary shifts by as much
			// when the expansion takes it off the bottom. That is under a device pixel.
			summaryStayedAnchored: Math.abs(summaryMovedBy) < 1 / pixelRatio,
		}, {
			wasAtBottom: true,
			rowsWereMoved: true,
			expanded: true,
			summaryStayedAnchored: true,
		}, `summary moved by ${summaryMovedBy}px, scrolled by ${widget.scrollTop - scrollTopBefore}px, rows were moved by ${rowsAlignment}px`);

		disposables.dispose();
	});

	test('completed compact responses stay idle after request editing is canceled', async () => {
		const text = 'Search the repository';
		const { disposables, model, viewModel, container, widget } = createWidget({ getEditingValue: () => text }, configurationService => {
			configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
			configurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, ChatProgressVerbosity.Compact);
			configurationService.setUserConfiguration('chat.editRequests', 'input');
		}, true);
		container.classList.add('interactive-list');
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		}, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Searching the repository.') });
		widget.refresh();
		widget.layout(300, 500);
		await waitForStableLayout(widget);

		for (const id of ['read_file', 'search_files', 'task_complete']) {
			const tool = new ChatToolInvocation(
				{ invocationMessage: id, pastTenseMessage: id },
				{ id, displayName: id, modelDescription: id, source: ToolDataSource.Internal },
				id, undefined, {},
			);
			if (id === 'task_complete') {
				tool.presentation = ToolInvocationPresentation.Hidden;
			}
			model.acceptResponseProgress(request, tool);
			await tool.didExecuteTool(undefined);
		}
		const finalText = 'Task completed: No instances found. All tracked files were searched.';
		model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(finalText) });
		request.response?.complete();
		widget.refresh();
		const response = viewModel.getItems().find(isResponseVM)!;
		await retry(async () => assert.ok(!response.renderData, 'Completed responses must finish progressive rendering'), 20, 50);

		viewModel.setEditing(viewModel.getItems().find(isRequestVM));
		widget.refresh();
		viewModel.setEditing(undefined);
		widget.refresh();
		await waitForStableLayout(widget);
		const responseContainer = container.querySelector<HTMLElement>('.interactive-response')!;
		let mutations = 0;
		const observer = new mainWindow.MutationObserver(records => mutations += records.length);
		disposables.add(toDisposable(() => observer.disconnect()));
		observer.observe(responseContainer, { childList: true, subtree: true });
		await timeout(250);
		assert.deepStrictEqual({
			rendering: response.renderData !== undefined,
			loading: responseContainer.classList.contains('chat-response-loading'),
			finalText: responseContainer.querySelector('.value > .chat-markdown-part')?.textContent?.trim(),
			idleDOMMutations: mutations,
		}, {
			rendering: false,
			loading: false,
			finalText,
			idleDOMMutations: 0,
		});
	});

	suite('sticky progress', () => {
		async function createTranscript({ pills = false, floating = true, incremental = false, stickyScroll = false, gutter = false, options = {} }: { pills?: boolean; floating?: boolean; incremental?: boolean; stickyScroll?: boolean; gutter?: boolean; options?: IChatListWidgetOptions } = {}) {
			const result = createWidget({ stickyProgress: true, paddingBottom: 32, ...options }, configuration => {
				configuration.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
				configuration.setUserConfiguration(ChatConfiguration.IncrementalRendering, incremental);
				configuration.setUserConfiguration(ChatConfiguration.ThinkingPhrases, { mode: 'replace', phrases: ['Working'] });
				configuration.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, stickyScroll);
				configuration.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, stickyScroll);
			}, true);
			const { disposables, model, viewModel, container, widget } = result;
			const session = container.parentElement!;
			session.style.cssText = 'position: absolute; top: 0; left: 0; width: 500px; height: 400px;';
			session.style.setProperty('--vscode-chat-font-size-body-m', '13px');
			session.style.setProperty('--vscode-chat-font-size-body-s', '12px');
			session.style.setProperty('--vscode-codiconFontSize-compact', '12px');
			session.style.setProperty('--vscode-strokeThickness', '1px');
			session.style.setProperty('--vscode-chat-list-background', '#202020');
			for (const size of [2, 4, 6, 8, 12, 16, 24, 32, 40]) {
				session.style.setProperty(`--vscode-spacing-size${size * 10}`, `${size}px`);
			}
			session.classList.toggle('chat-floating-persistent-content', floating);
			// The prompt timeline marks its host this way while its gutter rail is mounted.
			session.classList.toggle('prompt-timeline-host', gutter);
			session.classList.toggle('prompt-timeline-with-gutter', gutter);
			container.classList.add('interactive-list');
			const inputPart = dom.append(session, dom.$('.interactive-input-part'));
			inputPart.style.cssText = 'position: absolute; top: 300px; width: 500px; margin: 0;';
			const persistentContent = dom.append(inputPart, dom.$('.chat-input-persistent-content'));
			const pillRow = dom.append(persistentContent, dom.$('.chat-pills'));
			pillRow.style.height = '32px';
			const input = dom.append(inputPart, dom.$('.chat-input-container'));
			input.style.height = '80px';
			const setPillsVisible = (visible: boolean) => {
				pillRow.style.display = visible ? '' : 'none';
				pillRow.classList.toggle('hidden', !visible);
				persistentContent.classList.toggle('chat-persistent-content-visible', visible);
			};
			setPillsVisible(pills);
			widget.setStickyProgressContainer(persistentContent);
			disposables.add(Event.runAndSubscribe(Event.accumulate(viewModel.onDidChange), () => widget.refresh()));
			const addRequest = () => model.addRequest({
				text: 'test',
				parts: [new ChatRequestTextPart(new OffsetRange(0, 4), new Range(1, 1, 1, 5), 'test')],
			}, { variables: [] }, 0);
			const previous = addRequest();
			model.acceptResponseProgress(previous, {
				kind: 'markdownContent',
				content: new MarkdownString(Array.from({ length: 20 }, (_, index) => `Earlier paragraph ${index}.`).join('\n\n')),
			});
			previous.response?.complete();
			const request = addRequest();
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Starting response.') });
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			const progress = session.querySelector<HTMLElement>('.chat-working-progress');
			const sticky = persistentContent.querySelector<HTMLElement>('.chat-sticky-progress');
			const anchor = container.querySelector<HTMLElement>('.chat-working-progress-anchor');
			assert.ok(progress && sticky && anchor && widget.scrollTop > 0);
			return { ...result, session, inputPart, persistentContent, pillRow, input, request, progress, sticky, anchor, setPillsVisible };
		}

		function addPendingRequests(model: ChatModel, kind = ChatRequestQueueKind.Queued): void {
			for (let index = 0; index < 10; index++) {
				const text = `Queued instruction ${index}`;
				model.addPendingRequest(new ChatRequestModel({
					session: model,
					message: {
						text,
						parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
					},
					variableData: { variables: [] },
					timestamp: 0,
				}), kind, {});
			}
		}

		for (const incremental of [false, true]) {
			for (const paddingBottom of [0, 32]) {
				test(`one scroll arrow click reaches the bottom after an offscreen response grows (incremental=${incremental}, padding=${paddingBottom})`, async () => {
					const { model, request, container, widget, progress, sticky } = await createTranscript({ pills: paddingBottom > 0, incremental, options: { paddingBottom } });
					widget.setScrollLock(false);
					widget.scrollTop = 0;
					await waitForStableLayout(widget);
					assert.strictEqual(progress.parentElement, sticky);
					model.acceptResponseProgress(request, {
						kind: 'markdownContent',
						content: new MarkdownString('\n\n' + Array.from({ length: 20 }, (_, index) => `New response paragraph ${index}.`).join('\n\n') + '\n\n'),
					});
					widget.refresh();
					await waitForStableLayout(widget);
					const beforeClick = widget.scrollTop;

					widget.scrollDownButtonDomNode.click();
					await retry(async () => assert.ok(container.textContent?.includes('New response paragraph 19.')), 10, 500);
					await waitForStableLayout(widget);
					assert.deepStrictEqual({
						beforeClick,
						distanceFromBottom: widget.scrollHeight - widget.renderHeight - widget.scrollTop,
						arrowVisible: widget.scrollDownButtonDomNode.style.display,
						progressInline: !!progress.closest('.chat-working-progress-anchor'),
					}, { beforeClick: 0, distanceFromBottom: 0, arrowVisible: 'none', progressInline: true });
				});
			}

			for (const layout of ['pills', 'no pills', 'regular input'] as const) {
				test(`hands off at the composer edge and returns the same component (${layout}, incremental=${incremental})`, async () => {
					const { session, container, widget, progress, sticky, anchor } = await createTranscript({
						pills: layout === 'pills', floating: layout !== 'regular input', incremental,
					});
					assert.ok(anchor.contains(progress));
					const initialBottom = progress.getBoundingClientRect().bottom;
					const boundary = sticky.getBoundingClientRect().bottom;
					const scrollHeight = widget.scrollHeight;
					widget.scrollTop -= boundary - initialBottom - 1;
					await nextFrame();
					const beforeEdge = anchor.contains(progress);
					widget.scrollTop -= 2;
					await nextFrame();
					const atEdge = {
						pinned: progress.parentElement === sticky,
						bottom: progress.getBoundingClientRect().bottom,
						placeholderHeight: anchor.getBoundingClientRect().height,
						height: progress.getBoundingClientRect().height,
						scrollHeight: widget.scrollHeight,
					};
					widget.scrollTop = 0;
					await waitForStableLayout(widget);
					const offscreen = { anchorMounted: anchor.isConnected, progressMounted: progress.isConnected, pinned: progress.parentElement === sticky };
					widget.scrollToEnd();
					await waitForStableLayout(widget);
					assert.deepStrictEqual({
						beforeEdge,
						atEdge,
						offscreen,
						restored: !!progress.closest('.chat-working-progress-anchor'),
						initialPositionRestored: Math.abs(progress.getBoundingClientRect().bottom - initialBottom) < 1,
						copies: session.querySelectorAll('.chat-working-progress').length,
						inlineCopies: container.querySelectorAll('.chat-working-progress').length,
					}, {
						beforeEdge: true,
						atEdge: { pinned: true, bottom: boundary - 2, placeholderHeight: atEdge.height, height: atEdge.height, scrollHeight },
						offscreen: { anchorMounted: false, progressMounted: true, pinned: true },
						restored: true,
						initialPositionRestored: true,
						copies: 1,
						inlineCopies: 1,
					});
				});
			}
		}

		for (const floating of [false, true]) {
			test(`pinned progress lines up with its inline position beside the prompt timeline gutter (floating=${floating})`, async () => {
				const { session, inputPart, widget, progress, sticky } = await createTranscript({ floating, gutter: true });
				// The pinned progress is inset from the input part, which keeps its margin here.
				inputPart.style.cssText = 'position: absolute; top: 300px; left: 0; right: 0;';
				await waitForStableLayout(widget);
				const left = () => progress.getBoundingClientRect().left - session.getBoundingClientRect().left;
				const inline = { left: left(), inline: !!progress.closest('.chat-working-progress-anchor') };
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				assert.deepStrictEqual({ inline, pinned: { left: left(), pinned: progress.parentElement === sticky } }, {
					inline: { left: 24, inline: true },
					pinned: { left: 24, pinned: true },
				});
			});
		}

		for (const layout of ['pills', 'no pills', 'regular input'] as const) {
			test(`centers the scroll arrow on the padded sticky progress row (${layout})`, async () => {
				const { model, request, session, inputPart, container, widget, progress, sticky, setPillsVisible } = await createTranscript({
					pills: layout === 'pills', floating: layout !== 'regular input',
				});
				const button = widget.scrollDownButtonDomNode;
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				const isCentered = () => {
					const row = sticky.getBoundingClientRect();
					const arrow = button.getBoundingClientRect();
					return Math.abs((row.top + row.bottom) / 2 - (arrow.top + arrow.bottom) / 2) < 0.5;
				};
				const arrowBounds = button.getBoundingClientRect();
				const pointerTarget = dom.getWindow(button).document.elementFromPoint(arrowBounds.left + arrowBounds.width / 2, arrowBounds.top + arrowBounds.height / 2);
				const pinned = {
					centered: isCentered(),
					topPadding: progress.getBoundingClientRect().top - sticky.getBoundingClientRect().top,
					bottomPadding: sticky.getBoundingClientRect().bottom - progress.getBoundingClientRect().bottom,
					clickable: !!pointerTarget && button.contains(pointerTarget),
				};

				setPillsVisible(layout !== 'pills');
				await waitForStableLayout(widget);
				const pillsChanged = isCentered();
				inputPart.style.top = container.style.height = '260px';
				widget.layout(260, 500);
				await waitForStableLayout(widget);
				const resizedInput = isCentered();

				model.acceptResponseProgress(request, { kind: 'progressMessage', content: new MarkdownString('Waiting for the remaining workspace operations and their verification to finish.') });
				session.style.width = inputPart.style.width = container.style.width = '240px';
				widget.layout(260, 240);
				await waitForStableLayout(widget);
				const label = progress.querySelector<HTMLElement>('.progress-step');
				const wrapped = {
					centered: isCentered(),
					multipleLines: progress.getBoundingClientRect().height > 22,
					textClearOfArrow: !!label && label.getBoundingClientRect().right < button.getBoundingClientRect().left,
				};
				request.response?.complete();
				await waitForStableLayout(widget);
				assert.deepStrictEqual({
					pinned,
					pillsChanged,
					resizedInput,
					wrapped,
					completed: isCentered(),
				}, {
					pinned: { centered: true, topPadding: 2, bottomPadding: 2, clickable: true },
					pillsChanged: true,
					resizedInput: true,
					wrapped: { centered: true, multipleLines: true, textClearOfArrow: true },
					completed: true,
				});
			});
		}

		for (const layout of ['pills', 'no pills', 'regular input'] as const) {
			test(`keeps the scroll arrow in the progress row after progress ends (${layout})`, async () => {
				const { request, inputPart, container, pillRow, widget, sticky } = await createTranscript({
					pills: layout === 'pills', floating: layout !== 'regular input',
				});
				const button = widget.scrollDownButtonDomNode;
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				const pinnedArrowTop = button.getBoundingClientRect().top;
				request.response?.complete();
				await waitForStableLayout(widget);
				const row = sticky.getBoundingClientRect();
				const arrow = button.getBoundingClientRect();
				const target = dom.getWindow(sticky).document.elementFromPoint(row.left + 20, (row.top + row.bottom) / 2);
				assert.deepStrictEqual({
					hidden: sticky.classList.contains('hidden'),
					rowBottom: row.bottom,
					rowHeight: row.height,
					centered: Math.abs((row.top + row.bottom) / 2 - (arrow.top + arrow.bottom) / 2) < 0.5,
					arrowTop: arrow.top,
					clickThrough: !!target && container.contains(target),
				}, {
					hidden: true,
					rowBottom: (layout === 'pills' ? pillRow : inputPart).getBoundingClientRect().top,
					rowHeight: 26,
					centered: true,
					arrowTop: pinnedArrowTop,
					clickThrough: true,
				});
			});
		}

		test('clamps the scroll arrow to a short transcript when sticky progress wraps', async () => {
			const { model, request, session, inputPart, container, widget, progress } = await createTranscript();
			widget.scrollTop = 0;
			model.acceptResponseProgress(request, { kind: 'progressMessage', content: new MarkdownString('Waiting for background operations and their verification. '.repeat(8)) });
			session.style.width = inputPart.style.width = container.style.width = '240px';
			inputPart.style.top = container.style.height = '40px';
			widget.layout(40, 240);
			await waitForStableLayout(widget);
			const button = widget.scrollDownButtonDomNode;
			const aboveViewport = {
				wrappedBeyondViewport: progress.getBoundingClientRect().height > widget.renderHeight,
				arrowTop: button.getBoundingClientRect().top,
				bottom: Number.parseFloat(button.style.bottom),
			};

			inputPart.style.top = '400px';
			widget.layout(40, 240);
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				aboveViewport,
				belowViewportBottom: button.getBoundingClientRect().bottom,
				belowViewportOffset: button.style.bottom,
			}, {
				aboveViewport: { wrappedBeyondViewport: true, arrowTop: container.getBoundingClientRect().top, bottom: 40 - button.offsetHeight },
				belowViewportBottom: container.getBoundingClientRect().bottom,
				belowViewportOffset: '0px',
			});
		});

		test('positions the scroll arrow once per frame while scrolling toggles it', async () => {
			const { container, widget, sticky } = await createTranscript();
			const button = widget.scrollDownButtonDomNode;
			const bottom = widget.scrollTop;
			// Render and measure the rows at the top first, so that only the toggles below measure.
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			widget.scrollTop = bottom;
			await waitForStableLayout(widget);
			const measure = sinon.spy(container, 'getBoundingClientRect');
			let synchronous: number;
			try {
				for (let index = 0; index < 5; index++) {
					widget.scrollTop = 0;
					widget.scrollTop = bottom;
				}
				widget.scrollTop = 0;
				synchronous = measure.callCount;
				await nextFrame();
			} finally {
				measure.restore();
			}
			await waitForStableLayout(widget);
			const row = sticky.getBoundingClientRect();
			const arrow = button.getBoundingClientRect();
			assert.deepStrictEqual({
				synchronous,
				afterFrame: measure.callCount,
				shown: button.style.display,
				centered: Math.abs((row.top + row.bottom) / 2 - (arrow.top + arrow.bottom) / 2) < 0.5,
			}, {
				synchronous: 0,
				afterFrame: 1,
				shown: 'flex',
				centered: true,
			});
		});

		test('follows pills appearing and disappearing without moving the pills or input', async () => {
			const { widget, progress, sticky, pillRow, input, setPillsVisible } = await createTranscript();
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const inputTop = input.getBoundingClientRect().top;
			const withoutPills = progress.getBoundingClientRect().bottom;
			setPillsVisible(true);
			await waitForStableLayout(widget);
			const withPills = { bottom: progress.getBoundingClientRect().bottom, pillTop: pillRow.getBoundingClientRect().top };
			setPillsVisible(false);
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				withPills,
				restored: progress.getBoundingClientRect().bottom,
				inputTop: input.getBoundingClientRect().top,
				pinned: progress.parentElement === sticky,
			}, {
				withPills: { bottom: withPills.pillTop - 2, pillTop: withPills.pillTop },
				restored: withoutPills,
				inputTop,
				pinned: true,
			});
		});

		test('restores the inline footprint after opening a running conversation above its latest response', async () => {
			const { viewModel, session, widget, container } = await createTranscript({ pills: true });
			widget.setViewModel(undefined);
			widget.refresh();
			widget.setViewModel(viewModel);
			widget.refresh();
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const progress = session.querySelector<HTMLElement>('.chat-working-progress');
			assert.ok(progress && progress.parentElement?.classList.contains('chat-sticky-progress'));
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			const anchor = container.querySelector<HTMLElement>('.chat-working-progress-anchor');
			assert.deepStrictEqual({
				restored: anchor?.contains(progress),
				reservedHeight: anchor?.getBoundingClientRect().height,
				progressHeight: progress.getBoundingClientRect().height,
				atBottom: widget.isScrolledToBottom,
			}, {
				restored: true,
				reservedHeight: progress.getBoundingClientRect().height,
				progressHeight: progress.getBoundingClientRect().height,
				atBottom: true,
			});
		});

		test('retains its action and keyboard focus through virtualization and return', async () => {
			let calls = 0;
			const { widget, progress, sticky } = await createTranscript({
				options: { rendererOptions: { progressMessageAction: constObservable({ label: 'Show Log', run: () => { calls++; } }) } },
			});
			const action = progress.querySelector<HTMLElement>('.chat-progress-action a');
			assert.ok(action);
			action.focus();
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const pinned = { focused: dom.getActiveElement() === action, scrollTop: widget.scrollTop, hosted: progress.parentElement === sticky };
			action.click();
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				pinned,
				focused: dom.getActiveElement() === action,
				inline: !!progress.closest('.chat-working-progress-anchor'),
				calls,
			}, {
				pinned: { focused: true, scrollTop: 0, hosted: true },
				focused: true,
				inline: true,
				calls: 1,
			});
		});

		test('updates provider progress while its response is virtualized and survives a narrower composer', async () => {
			const { model, request, session, inputPart, container, widget, progress, sticky } = await createTranscript({ pills: true });
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const message = 'Checking the workspace and waiting for the remaining background operations to finish.';
			model.acceptResponseProgress(request, { kind: 'progressMessage', content: new MarkdownString(message) });
			session.style.width = inputPart.style.width = container.style.width = '240px';
			widget.layout(300, 240);
			await waitForStableLayout(widget);
			const bounds = progress.getBoundingClientRect();
			const backgroundStyle = dom.getWindow(sticky).getComputedStyle(sticky, '::before');
			assert.deepStrictEqual({
				text: progress.querySelector('.progress-step')?.textContent,
				pinned: progress.parentElement === sticky,
				visible: bounds.height > 0 && bounds.top >= container.getBoundingClientRect().top && bounds.bottom + 2 === sticky.getBoundingClientRect().bottom,
				contained: bounds.left >= container.getBoundingClientRect().left && bounds.right <= container.getBoundingClientRect().right,
				background: backgroundStyle.backgroundColor,
				backgroundVisible: backgroundStyle.content !== 'none' && parseFloat(backgroundStyle.width) > 0 && parseFloat(backgroundStyle.height) > 0,
				copies: session.querySelectorAll('.chat-working-progress').length,
			}, {
				text: message,
				pinned: true,
				visible: true,
				contained: true,
				background: 'rgb(32, 32, 32)',
				backgroundVisible: true,
				copies: 1,
			});
		});

		test('switches between sticky progress and the progress border without duplicate indicators', async () => {
			const { configurationService, session, container, widget, sticky } = await createTranscript();
			const setProgressBorder = async (enabled: boolean) => {
				await configurationService.setUserConfiguration(ChatConfiguration.ProgressBorder, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
					affectsConfiguration: section => section === ChatConfiguration.ProgressBorder,
				}));
				await waitForStableLayout(widget);
			};
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const initialSticky = sticky.querySelectorAll('.chat-working-progress').length;
			await setProgressBorder(true);
			const borderEnabled = sticky.childElementCount;
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			const normalInline = container.querySelectorAll('.chat-working-progress').length;
			const normalAnchors = container.querySelectorAll('.chat-working-progress-anchor').length;
			await setProgressBorder(false);
			const restoredInline = container.querySelectorAll('.chat-working-progress-anchor > .chat-working-progress').length;
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				initialSticky, borderEnabled, normalInline, normalAnchors, restoredInline,
				restoredSticky: sticky.querySelectorAll('.chat-working-progress').length,
				copies: session.querySelectorAll('.chat-working-progress').length,
			}, {
				initialSticky: 1, borderEnabled: 0, normalInline: 1, normalAnchors: 0, restoredInline: 1,
				restoredSticky: 1, copies: 1,
			});
		});

		for (const pills of [false, true]) {
			test(`keeps editor progress horizontally aligned during the sticky handoff (pills=${pills})`, async () => {
				const { inputPart, widget, progress, sticky } = await createTranscript({ pills });
				inputPart.style.margin = '';
				inputPart.style.width = 'calc(100% - 24px)';
				widget.layout(300, 500);
				await waitForStableLayout(widget);
				const positions = () => [
					progress.getBoundingClientRect().left,
					progress.querySelector('.chat-progress-icon')?.getBoundingClientRect().left,
					progress.querySelector('.progress-step')?.getBoundingClientRect().left,
				];
				const inline = positions();
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				assert.strictEqual(progress.parentElement, sticky);
				const pinned = positions();
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				assert.deepStrictEqual({ pinned, restored: positions() }, { pinned: inline, restored: inline });
			});
		}

		test('can be disabled and re-enabled without a duplicate inline indicator', async () => {
			const { configurationService, session, widget, progress, sticky } = await createTranscript();
			const setAnimation = async (animation: ChatProgressAnimation) => {
				await configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, animation);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
					affectsConfiguration: section => section === ChatConfiguration.PersistentProgress,
				}));
				await waitForStableLayout(widget);
			};
			await setAnimation(ChatProgressAnimation.Off);
			const disabled = { originalConnected: progress.isConnected, copies: session.querySelectorAll('.chat-working-progress').length };
			await setAnimation(ChatProgressAnimation.Draw);
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				disabled,
				copies: session.querySelectorAll('.chat-working-progress').length,
				stickyCopies: sticky.querySelectorAll('.chat-working-progress').length,
			}, {
				disabled: { originalConnected: false, copies: 0 },
				copies: 1,
				stickyCopies: 1,
			});
		});

		test('keeps progress visible while preparation makes the transcript read-only', async () => {
			const { widget, progress, sticky } = await createTranscript();
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			widget.updateRendererOptions({ readOnly: true });
			widget.refresh();
			await waitForStableLayout(widget);
			assert.strictEqual(progress.parentElement, sticky);
		});

		test('stays visible when queued messages push the active response above the viewport', async () => {
			const { model, viewModel, widget, progress, sticky } = await createTranscript();
			addPendingRequests(model);
			widget.refresh();
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			const response = viewModel.getItems().findLast(isResponseVM);
			assert.ok(response);
			const top = widget.getElementTop(response);
			assert.deepStrictEqual({
				responseAboveViewport: top !== undefined && top + (response.currentRenderedHeight ?? 0) <= widget.scrollTop,
				pinned: progress.parentElement === sticky,
			}, { responseAboveViewport: true, pinned: true });
		});

		for (const kind of [ChatRequestQueueKind.Queued, ChatRequestQueueKind.Steering]) {
			test(`pins progress while its inline anchor is covered by the sticky prompt (${kind})`, async () => {
				const { model, viewModel, container, widget, progress, sticky } = await createTranscript({ stickyScroll: true });
				addPendingRequests(model, kind);
				widget.refresh();
				await waitForStableLayout(widget);
				const response = viewModel.getItems().findLast(isResponseVM);
				assert.ok(response);
				widget.reveal(response, 0);
				await waitForStableLayout(widget);
				const anchor = container.querySelector<HTMLElement>('.chat-working-progress-anchor');
				assert.ok(anchor);
				const viewport = container.getBoundingClientRect();
				widget.scrollTop += anchor.getBoundingClientRect().top - viewport.top - 1;
				await waitForStableLayout(widget);
				const bounds = anchor.getBoundingClientRect();
				const header = widget.stickyScrollDomNode?.getBoundingClientRect();
				assert.deepStrictEqual({
					anchorInViewport: bounds.top >= viewport.top && bounds.bottom <= viewport.bottom,
					anchorUnderHeader: !!header && header.height > 0 && bounds.top < header.bottom,
					progressPinned: progress.parentElement === sticky,
				}, { anchorInViewport: true, anchorUnderHeader: true, progressPinned: true });
			});
		}

		test('hides with the view and restores the same progress when shown', async () => {
			const { widget, progress, sticky } = await createTranscript();
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			widget.setVisible(false);
			const hidden = progress.isConnected;
			widget.setVisible(true);
			assert.deepStrictEqual({ hidden, restored: progress.parentElement === sticky }, { hidden: false, restored: true });
		});

		test('does not keep a hidden composer in the layout after progress finishes', async () => {
			const { inputPart, request, widget, sticky } = await createTranscript({ floating: false });
			inputPart.classList.add('chat-input-hidden');
			request.response?.complete();
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				empty: sticky.childElementCount,
				hidden: sticky.classList.contains('hidden'),
				inputDisplay: dom.getWindow(inputPart).getComputedStyle(inputPart).display,
			}, { empty: 0, hidden: true, inputDisplay: 'none' });
		});

		test('remounts above a rebuilt composer without losing its action focus', async () => {
			const { inputPart, persistentContent, widget, progress, sticky } = await createTranscript({
				options: { rendererOptions: { progressMessageAction: constObservable({ label: 'Show Log', run: () => { } }) } },
			});
			widget.scrollTop = 0;
			await waitForStableLayout(widget);
			const action = progress.querySelector<HTMLElement>('.chat-progress-action a');
			assert.ok(action);
			action.focus();
			const replacement = dom.prepend(inputPart, dom.$('.chat-input-persistent-content'));
			widget.setStickyProgressContainer(replacement);
			persistentContent.remove();
			await waitForStableLayout(widget);
			assert.deepStrictEqual({
				hosted: replacement.firstChild === sticky && sticky.contains(progress),
				focused: dom.getActiveElement() === action,
			}, { hosted: true, focused: true });
		});

		for (const stop of ['complete', 'cancel', 'clear', 'minimal', 'dispose'] as const) {
			test(`removes sticky progress on ${stop}`, async () => {
				const { disposables, request, widget, sticky, progress } = await createTranscript();
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				assert.strictEqual(progress.parentElement, sticky);
				switch (stop) {
					case 'complete': request.response?.complete(); break;
					case 'cancel': request.response?.cancel(); break;
					case 'clear': widget.setViewModel(undefined); break;
					case 'minimal': widget.updateRendererOptions({ renderStyle: 'minimal' }); break;
					case 'dispose': disposables.dispose(); break;
				}
				await timeout(0);
				assert.deepStrictEqual({ stickyChildren: sticky.childElementCount, oldProgressConnected: progress.isConnected }, { stickyChildren: 0, oldProgressConnected: false });
			});
		}
	});

	suite('persistent progress streaming', () => {
		async function createStreamingProgress(fontSize: number, incrementalRendering: boolean, pendingKind?: ChatRequestQueueKind, pixelRatio?: IPixelRatioMonitor) {
			const { disposables, model, viewModel, container, widget } = createWidget({ paddingBottom: 32, pixelRatio }, configurationService => {
				configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
				configurationService.setUserConfiguration(ChatConfiguration.IncrementalRendering, incrementalRendering);
				configurationService.setUserConfiguration(ChatConfiguration.IncrementalRenderingBuffering, 'paragraph');
				configurationService.setUserConfiguration(ChatConfiguration.ThinkingPhrases, { mode: 'replace', phrases: ['Evaluating'] });
			}, true);
			disposables.add(Event.runAndSubscribe(Event.accumulate(viewModel.onDidChange), () => widget.refresh()));
			container.classList.add('interactive-list');
			container.style.fontSize = `${fontSize}px`;
			container.style.setProperty('--vscode-chat-font-size-body-m', `${fontSize}px`);
			container.style.setProperty('--vscode-chat-font-size-body-s', `${fontSize - 1}px`);
			container.style.setProperty('--vscode-spacing-size160', '16px');
			container.style.setProperty('--vscode-spacing-size60', '6px');
			const addRequest = () => model.addRequest({
				text: 'test',
				parts: [new ChatRequestTextPart(new OffsetRange(0, 4), new Range(1, 1, 1, 5), 'test')],
			}, { variables: [] }, 0);
			const previousRequest = addRequest();
			model.acceptResponseProgress(previousRequest, {
				kind: 'markdownContent',
				content: new MarkdownString(Array.from({ length: 16 }, (_, index) => `Earlier paragraph ${index}.`).join('\n\n')),
			});
			previousRequest.response?.complete();
			const request = addRequest();
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('Starting response.') });
			widget.refresh();
			widget.layout(300, 500);
			await retry(async () => assert.ok(container.textContent?.includes('Starting response.')), 10, 100);
			if (pendingKind !== undefined) {
				const text = 'Pending request';
				model.addPendingRequest(new ChatRequestModel({
					session: model,
					message: {
						text,
						parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
					},
					variableData: { variables: [] },
					timestamp: Date.now(),
				}), pendingKind, {});
				widget.refresh();
			}
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			const response = viewModel.getItems().findLast(isResponseVM);
			const progress = container.querySelector<HTMLElement>('.chat-working-progress');
			const label = progress?.querySelector<HTMLElement>('.progress-step');
			const icon = progress?.querySelector<HTMLElement>('.chat-progress-icon');
			assert.ok(response && progress && label && icon && widget.scrollTop > 0 && widget.isScrolledToBottom);
			assert.ok(progress.getBoundingClientRect().height > 0 && label.textContent === 'Evaluating');
			const measure = () => ({
				progress: progress.getBoundingClientRect().top,
				label: label.getBoundingClientRect().top,
				icon: icon.getBoundingClientRect().top,
			});
			return { disposables, model, viewModel, container, widget, request, response, progress, measure };
		}

		for (const incrementalRendering of [false, true]) {
			test(`progress alignment avoids a synchronous row measurement on refresh (incremental: ${incrementalRendering})`, async () => {
				const { disposables, model, widget, request, progress } = await createStreamingProgress(13, incrementalRendering);
				const row = progress.closest<HTMLElement>('.interactive-response');
				assert.ok(row);
				const measurement = sinon.spy(row, 'getBoundingClientRect');
				disposables.add(toDisposable(() => measurement.restore()));

				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(' ') });
				widget.refresh();

				assert.deepStrictEqual({
					synchronousMeasurements: measurement.callCount,
					rowRounding: row.style.getPropertyValue('--chat-response-height-rounding'),
					progressHasRounding: progress.style.getPropertyValue('--chat-response-height-rounding') !== '',
				}, {
					synchronousMeasurements: 0,
					rowRounding: '',
					progressHasRounding: true,
				});
			});

			test(`restores cached alignment when progress is replaced without resizing the row (incremental: ${incrementalRendering})`, async () => {
				const { disposables, model, container, widget, request, progress } = await createStreamingProgress(13, incrementalRendering);
				const row = progress.closest<HTMLElement>('.interactive-response');
				assert.ok(row);
				const height = row.getBoundingClientRect().height;
				widget.updateRendererOptions({ readOnly: true });
				const measurement = sinon.spy(row, 'getBoundingClientRect');
				disposables.add(toDisposable(() => measurement.restore()));

				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(' ') });
				widget.refresh();

				const synchronousMeasurements = measurement.callCount;
				const replacement = container.querySelector<HTMLElement>('.chat-working-progress');
				assert.deepStrictEqual({
					replaced: !!replacement && replacement !== progress,
					sameRow: replacement?.closest('.interactive-response') === row,
					height: row.getBoundingClientRect().height,
					synchronousMeasurements,
					rounding: replacement?.style.getPropertyValue('--chat-response-height-rounding'),
				}, {
					replaced: true,
					sameRow: true,
					height,
					synchronousMeasurements: 0,
					rounding: `${Math.ceil(height) - height}px`,
				});
			});

			test(`restores progress alignment in the first frame after virtualization (incremental: ${incrementalRendering})`, async () => {
				const { container, widget, progress, measure } = await createStreamingProgress(13, incrementalRendering);
				const before = measure();
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				assert.ok(!progress.isConnected, 'The streaming progress must actually leave the DOM');

				widget.scrollToEnd();
				const reconnected = container.querySelector<HTMLElement>('.chat-working-progress');
				const reconnectedRow = reconnected?.closest<HTMLElement>('.interactive-response');
				const reconnectedMarkdown = reconnectedRow?.querySelector<HTMLElement>('.chat-markdown-part');
				assert.ok(reconnected && reconnectedRow && reconnectedMarkdown);
				const reconnectedHeight = reconnectedRow.getBoundingClientRect().height;
				const staleRounding = reconnected.style.getPropertyValue('--chat-response-height-rounding');
				const expectedHeight = Math.ceil(reconnectedHeight) - (staleRounding === '0px' ? 0.5 : 0);
				const expectedRounding = `${Math.ceil(expectedHeight) - expectedHeight}px`;
				// Settle to a different fractional height before the first paint, without changing the rounded scroll height.
				reconnectedMarkdown.style.height = `${reconnectedMarkdown.getBoundingClientRect().height + expectedHeight - reconnectedHeight}px`;
				assert.notStrictEqual(reconnected.style.getPropertyValue('--chat-response-height-rounding'), expectedRounding);

				const positions = [];
				for (let frame = 0; frame < 4; frame++) {
					await nextFrame();
					await timeout(0);
					const current = container.querySelector<HTMLElement>('.chat-working-progress');
					const row = current?.closest<HTMLElement>('.interactive-response');
					const label = current?.querySelector<HTMLElement>('.progress-step');
					const icon = current?.querySelector<HTMLElement>('.chat-progress-icon');
					assert.ok(current && row && label && icon);
					const height = row.getBoundingClientRect().height;
					positions.push({
						progress: current.getBoundingClientRect().top,
						label: label.getBoundingClientRect().top,
						icon: icon.getBoundingClientRect().top,
						height,
						rounding: current.style.getPropertyValue('--chat-response-height-rounding'),
						corrected: current.style.getPropertyValue('--chat-response-height-rounding') === `${Math.ceil(height) - height}px`,
						atBottom: widget.isScrolledToBottom,
					});
				}
				assert.deepStrictEqual(positions, Array.from({ length: 4 }, () => ({ ...before, height: expectedHeight, rounding: expectedRounding, corrected: true, atBottom: true })));
			});
		}

		for (const { fontSize, pendingKind } of [13, 14].flatMap(fontSize => [undefined, ChatRequestQueueKind.Queued, ChatRequestQueueKind.Steering].map(pendingKind => ({ fontSize, pendingKind })))) {
			for (const incrementalRendering of [false, true]) {
				test(`keeps the bottom progress position while paragraphs stream (font size: ${fontSize}, incremental: ${incrementalRendering}, pending: ${pendingKind ?? 'none'})`, async () => {
					const { model, viewModel, container, widget, request, progress, measure } = await createStreamingProgress(fontSize, incrementalRendering, pendingKind);
					const before = measure();
					const positions = [before];
					for (let index = 0; index < 6; index++) {
						const text = `Streamed paragraph ${index}.`;
						model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`\n\n${text}\n\n`) });
						widget.refresh();
						for (let frame = 0; frame < 4; frame++) {
							await nextFrame();
							await timeout(0);
							positions.push(measure());
						}
						await retry(async () => assert.ok(container.textContent?.includes(text)), 10, 100);
						await waitForStableLayout(widget);
						positions.push(measure());
					}
					widget.scrollTop -= 80;
					await waitForStableLayout(widget);
					const away = { scrollTop: widget.scrollTop, top: progress.getBoundingClientRect().top, height: progress.parentElement!.getBoundingClientRect().height };
					model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('\n\nStreamed while scrolled away.\n\n') });
					widget.refresh();
					await retry(async () => assert.ok(container.textContent?.includes('Streamed while scrolled away.')), 10, 100);
					await waitForStableLayout(widget);
					const scrolledAway = {
						scrollTop: pendingKind === undefined ? widget.scrollTop : undefined,
						atBottom: widget.isScrolledToBottom,
						movedWithContent: Math.abs(progress.getBoundingClientRect().top - away.top + widget.scrollTop - away.scrollTop - (progress.parentElement!.getBoundingClientRect().height - away.height)) < 0.01,
					};
					widget.scrollToEnd();
					await waitForStableLayout(widget);
					const returnedToBottom = measure();
					const toolPositions = [];
					for (const toolId of ['search', 'read_file']) {
						const tool = new ChatToolInvocation(
							{ invocationMessage: `Running ${toolId}` },
							{ id: toolId, displayName: toolId, modelDescription: toolId, source: ToolDataSource.Internal },
							toolId, undefined, {},
						);
						model.acceptResponseProgress(request, tool);
						widget.refresh();
						await waitForStableLayout(widget);
						toolPositions.push(measure());
					}
					assert.deepStrictEqual({
						positions,
						scrolledAway,
						returnedToBottom,
						toolPositions,
						pendingKinds: viewModel.getItems().filter(isRequestVM).flatMap(item => item.pendingKind === undefined ? [] : [item.pendingKind]),
						atBottom: widget.isScrolledToBottom,
						sameProgress: container.querySelector('.chat-working-progress') === progress,
					}, {
						positions: Array.from({ length: 31 }, () => ({ ...before })),
						scrolledAway: { scrollTop: pendingKind === undefined ? away.scrollTop : undefined, atBottom: false, movedWithContent: true },
						returnedToBottom: before,
						toolPositions: [{ ...before }, { ...before }],
						pendingKinds: pendingKind === undefined ? [] : [pendingKind],
						atBottom: true,
						sameProgress: true,
					});
				});
			}
		}

		test('keeps retained progress aligned while completed buffered content drains', async () => {
			const { disposables, model, container, widget, request, response, progress, measure } = await createStreamingProgress(13, false);
			const before = measure();
			const text = Array.from({ length: 30 }, (_, index) => `Buffered paragraph ${index}.`).join('\n\n');
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`\n\n${text}\n\n`) });
			const timings = response.contentUpdateTimings;
			assert.ok(timings);
			const streamTimings = sinon.stub(response, 'contentUpdateTimings').get(() => ({ ...timings, impliedWordLoadRate: 80 }));
			disposables.add(toDisposable(() => streamTimings.restore()));
			response.renderData = { lastRenderTime: Date.now(), renderedWordCount: 2, renderedParts: [] };
			request.response?.complete();
			widget.refresh();
			assert.ok(response.isComplete && response.renderData && progress.isConnected);

			const samples: ReturnType<typeof measure>[] = [];
			const heights = new Set<number>();
			const fractions = new Set<number>();
			const row = progress.closest<HTMLElement>('.interactive-response');
			assert.ok(row);
			await retry(async () => {
				await nextFrame();
				await timeout(0);
				// Only sample sizes already reconciled with the list, not pending resize notifications.
				if (progress.isConnected && Math.ceil(row.getBoundingClientRect().height) === response.currentRenderedHeight) {
					samples.push(measure());
					const height = progress.parentElement!.getBoundingClientRect().height;
					heights.add(height);
					fractions.add(height % 1);
				}
				assert.strictEqual(progress.isConnected, false);
			}, 10, 200);
			assert.deepStrictEqual({
				renderedSeveralHeights: heights.size > 1,
				fractions: [...fractions].sort(),
				progressPositions: [...new Set(samples.map(sample => sample.progress))],
				labelPositions: [...new Set(samples.map(sample => sample.label))],
				iconPositions: [...new Set(samples.map(sample => sample.icon))],
				progressRemoved: !progress.isConnected,
				renderingFinished: response.renderData === undefined,
				finalText: container.textContent?.includes('Buffered paragraph 29.'),
			}, {
				renderedSeveralHeights: true,
				fractions: [0, 0.5],
				progressPositions: [before.progress],
				labelPositions: [before.label],
				iconPositions: [before.icon],
				progressRemoved: true,
				renderingFinished: true,
				finalText: true,
			});
		});

		test('keeps the bottom progress on whole device pixels at a fractional device pixel ratio', async () => {
			const pixelRatio = 1.5;
			const { model, container, widget, request, progress, measure } = await createStreamingProgress(13, false, undefined, { value: pixelRatio, onDidChange: Event.None });
			const rows = container.querySelector<HTMLElement>('.monaco-list-rows');
			assert.ok(rows);
			// Layout places an offset on a grid of 1/64 of a pixel.
			const isWhole = (value: number) => Math.abs(value - Math.round(value)) < 1 / 32;
			const before = measure();
			const samples = [];
			for (let index = 0; index < 6; index++) {
				const text = `Streamed paragraph ${index}.`;
				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString(`\n\n${text}\n\n`) });
				widget.refresh();
				await retry(async () => assert.ok(container.textContent?.includes(text)), 10, 100);
				await waitForStableLayout(widget);
				const style = dom.getWindow(progress).getComputedStyle(progress);
				samples.push({
					scrolledToWholeDevicePixels: isWhole(widget.scrollTop * pixelRatio),
					rowsOnWholeDevicePixels: isWhole((rows.getBoundingClientRect().top - container.getBoundingClientRect().top) * pixelRatio),
					progressMoved: Math.abs(measure().progress - before.progress) >= 1 / 32,
					// A transform is snapped to device pixels apart from the position it corrects.
					progressTransformed: style.translate !== 'none' || style.transform !== 'none',
				});
			}
			assert.deepStrictEqual({
				scrolledBetweenDevicePixels: samples.some(sample => !sample.scrolledToWholeDevicePixels),
				rowsOnWholeDevicePixels: samples.every(sample => sample.rowsOnWholeDevicePixels),
				progressMoved: samples.some(sample => sample.progressMoved),
				progressTransformed: samples.some(sample => sample.progressTransformed),
				atBottom: widget.isScrolledToBottom,
			}, {
				scrolledBetweenDevicePixels: true,
				rowsOnWholeDevicePixels: true,
				progressMoved: false,
				progressTransformed: false,
				atBottom: true,
			});
		});
	});

	suite('persistent progress completion', () => {
		for (const incrementalRendering of [false, true]) {
			for (const atBottom of [false, true]) {
				test(`replaces progress without moving the list (incremental: ${incrementalRendering}, at bottom: ${atBottom})`, async () => {
					const { instantiationService, model, container, widget } = createWidget({ paddingBottom: 32 }, configurationService => {
						configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
						configurationService.setUserConfiguration(ChatConfiguration.IncrementalRendering, incrementalRendering);
					}, true, undefined, undefined, URI.from({ scheme: SessionType.AgentHostCopilot, path: '/footer-layout' }));
					instantiationService.stub(IChatResponseFileChangesService, {
						getChangesForRequest: () => undefined,
						getChangeStatsForRequest: () => constObservable({ files: 0, insertions: 0, deletions: 0 }),
					});
					container.classList.add('interactive-list');
					container.style.fontSize = '13px';
					container.style.setProperty('--vscode-chat-font-size-body-m', '13px');
					container.style.setProperty('--vscode-chat-font-size-body-s', '12px');
					container.style.setProperty('--vscode-spacing-size160', '16px');
					container.style.setProperty('--vscode-spacing-size60', '6px');
					const addRequest = () => model.addRequest({
						text: 'test',
						parts: [new ChatRequestTextPart(new OffsetRange(0, 4), new Range(1, 1, 1, 5), 'test')],
					}, { variables: [] }, 0);
					const previousRequest = addRequest();
					model.acceptResponseProgress(previousRequest, {
						kind: 'markdownContent',
						content: new MarkdownString(Array.from({ length: 30 }, (_, index) => `Earlier paragraph ${index}.`).join('\n\n')),
					});
					previousRequest.response?.complete();
					const request = addRequest();
					model.acceptResponseProgress(request, {
						kind: 'markdownContent',
						content: new MarkdownString('**Task completed:**\n\nMessage received.'),
					});
					widget.refresh();
					widget.layout(300, 500);
					await retry(async () => {
						assert.strictEqual(container.querySelectorAll('.interactive-response .chat-markdown-part p:last-child').item(1)?.textContent, 'Message received.');
					}, 10, 100);
					await waitForStableLayout(widget);
					widget.scrollToEnd();
					await waitForStableLayout(widget);
					if (!atBottom) {
						widget.setScrollLock(false);
						widget.scrollTop -= 32;
						await waitForStableLayout(widget);
					}
					const response = container.querySelectorAll<HTMLElement>('.interactive-response').item(1);
					const paragraph = response?.querySelector<HTMLElement>('.chat-markdown-part p:last-child');
					assert.ok(response && paragraph && response.querySelector('.chat-working-progress'));
					assert.ok(widget.scrollTop > 0);
					const measure = () => ({
						scrollTop: widget.scrollTop,
						height: widget.contentHeight,
						paragraphTop: paragraph.getBoundingClientRect().top,
					});
					const before = measure();
					const samples = [before];
					request.response?.complete();
					samples.push(measure());
					widget.refresh();
					for (let frame = 0; frame < 8; frame++) {
						await nextFrame();
						samples.push(measure());
					}
					await waitForStableLayout(widget);
					samples.push(measure());

					assert.deepStrictEqual({
						scrollPositions: [...new Set(samples.map(sample => sample.scrollTop))],
						heights: [...new Set(samples.map(sample => sample.height))],
						paragraphPositions: [...new Set(samples.map(sample => sample.paragraphTop))],
						progressRows: response.querySelectorAll('.chat-working-progress').length,
						toolbarVisible: response.querySelector<HTMLElement>('.chat-footer-toolbar')!.getBoundingClientRect().height > 0,
						turnSummaryHidden: response.querySelector<HTMLElement>('.chat-turn-pills-part')?.getBoundingClientRect().height === 0,
					}, {
						scrollPositions: [before.scrollTop],
						heights: [before.height],
						paragraphPositions: [before.paragraphTop],
						progressRows: 0,
						toolbarVisible: true,
						turnSummaryHidden: true,
					});
				});
			}
		}
	});

	suite('persistent progress collapse anchoring', () => {
		async function createPreview(kind: 'thinking' | 'tools', incrementalRendering = false, paddingBottom = 0, toolCount = 3, stickyScroll = false, text = 'Keep the earlier content in place') {
			const context = createWidget({ paddingBottom }, configurationService => {
				configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
				configurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, ChatProgressVerbosity.Compact);
				configurationService.setUserConfiguration(ChatConfiguration.CollapseCompletedResponses, false);
				configurationService.setUserConfiguration(ChatConfiguration.IncrementalRendering, incrementalRendering);
				configurationService.setUserConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled, stickyScroll);
				configurationService.setUserConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING, stickyScroll);
			}, true);
			const { model, container, widget } = context;
			container.classList.add('interactive-list');
			const request = model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
			}, { variables: [] }, 0);
			model.acceptResponseProgress(request, {
				kind: 'markdownContent',
				content: new MarkdownString(Array.from({ length: 16 }, (_, index) => `Earlier paragraph ${index}.`).join('\n\n')),
			});
			if (kind === 'thinking') {
				model.acceptResponseProgress(request, {
					kind: 'thinking',
					id: 'thinking',
					value: '**Reviewing the transition**\n\nKeep the preceding paragraph still while this preview folds upward.\n\nCheck the following response after the collapse.',
				});
			} else {
				for (let index = 0; index < toolCount; index++) {
					const toolCallId = `tool-${index}`;
					const tool = new ChatToolInvocation({
						invocationMessage: `Running ${toolCallId}`,
						pastTenseMessage: `Completed ${toolCallId}`,
					}, {
						id: toolCallId,
						displayName: toolCallId,
						modelDescription: 'Test tool',
						source: ToolDataSource.Internal,
					}, toolCallId, undefined, {}, {}, request.id);
					model.acceptResponseProgress(request, tool);
					await tool.didExecuteTool(undefined);
				}
			}

			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);

			const precedingParagraph = container.querySelector<HTMLElement>('.interactive-response .value > .chat-markdown-part p:last-child');
			const preview = container.querySelector<HTMLElement>('.chat-thinking-box');
			assert.ok(precedingParagraph && preview);
			return { ...context, request, precedingParagraph, preview };
		}

		async function collapsePreview({ model, request, widget }: Awaited<ReturnType<typeof createPreview>>) {
			model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('The next response.') });
			widget.refresh();
			await waitForStableLayout(widget);
		}

		async function appendResponse({ model, request, widget }: Awaited<ReturnType<typeof createPreview>>) {
			model.acceptResponseProgress(request, {
				kind: 'markdownContent',
				content: new MarkdownString('\n\n' + Array.from({ length: 12 }, (_, index) => `Following paragraph ${index}.`).join('\n\n')),
			});
			request.response?.complete();
			widget.refresh();
			await waitForStableLayout(widget);
		}

		for (const incrementalRendering of [false, true]) {
			test(`streaming tool collapse retains the sticky bubble and its source width (incremental: ${incrementalRendering})`, async () => {
				const { model, request, container, widget } = await createPreview('tools', incrementalRendering, 0, 3, true,
					'Short introduction.\n\n' + 'A longer continuation determines the width of the request bubble. '.repeat(12));
				widget.scrollTop = 0;
				await waitForStableLayout(widget);
				const source = container.querySelector<HTMLElement>('.monaco-list-rows .interactive-request .chat-markdown-part');
				assert.ok(source);
				const sourceWidth = source.getBoundingClientRect().width;
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				const initialBubble = container.querySelector('.monaco-tree-sticky-row .chat-markdown-part');
				const preview = container.querySelector<HTMLElement>('.chat-thinking-box');
				assert.ok(initialBubble && preview);
				const measure = () => {
					const bubble = container.querySelector<HTMLElement>('.monaco-tree-sticky-row .chat-markdown-part');
					assert.ok(bubble);
					return {
						sameBubble: bubble === initialBubble,
						width: bubble.getBoundingClientRect().width,
					};
				};
				const samples = [measure()];
				const previewHeight = preview.getBoundingClientRect().height;
				model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('The next response.') });
				widget.refresh();
				samples.push(measure());
				for (let frame = 0; frame < 6; frame++) {
					await nextFrame();
					samples.push(measure());
				}
				await waitForStableLayout(widget);
				samples.push(measure());

				assert.deepStrictEqual({
					collapsed: preview.classList.contains('chat-used-context-collapsed'),
					shrank: preview.getBoundingClientRect().height < previewHeight,
					samples,
				}, {
					collapsed: true,
					shrank: true,
					samples: samples.map(() => ({ sameBubble: true, width: sourceWidth })),
				});
			});
		}

		for (const kind of ['thinking', 'tools'] as const) {
			for (const incrementalRendering of [false, true]) {
				test(`${kind} collapses upward without moving preceding content (incremental: ${incrementalRendering})`, async () => {
					const context = await createPreview(kind, incrementalRendering);
					const { container, widget, precedingParagraph, preview } = context;
					const before = {
						scrollTop: widget.scrollTop,
						paragraphTop: precedingParagraph.getBoundingClientRect().top,
						previewTop: preview.getBoundingClientRect().top,
						previewHeight: preview.getBoundingClientRect().height,
						atBottom: widget.isScrolledToBottom,
					};

					await collapsePreview(context);

					assert.deepStrictEqual({
						startedAtBottom: before.atBottom && before.scrollTop > 0,
						anchorWasVisible: before.paragraphTop >= 0,
						collapsed: preview.classList.contains('chat-used-context-collapsed'),
						shrank: preview.getBoundingClientRect().height < before.previewHeight,
						paragraphStayedAnchored: Math.abs(precedingParagraph.getBoundingClientRect().top - before.paragraphTop) <= 1,
						previewStayedAnchored: Math.abs(preview.getBoundingClientRect().top - before.previewTop) <= 1,
						hasWorkingIndicator: !!container.querySelector('.chat-working-progress'),
					}, {
						startedAtBottom: true,
						anchorWasVisible: true,
						collapsed: true,
						shrank: true,
						paragraphStayedAnchored: true,
						previewStayedAnchored: true,
						hasWorkingIndicator: true,
					}, `preceding content moved by ${precedingParagraph.getBoundingClientRect().top - before.paragraphTop}px`);
				});
			}

			test(`manually collapsing ${kind} does not reserve scroll space`, async () => {
				const context = await createPreview(kind, false, 32);
				await collapsePreview(context);
				const { preview, widget } = context;
				const button = preview.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
				assert.ok(button);
				button.click();
				await waitForStableLayout(widget);
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				button.click();
				await waitForStableLayout(widget);

				assert.deepStrictEqual({
					collapsed: preview.classList.contains('chat-used-context-collapsed'),
					padding: widget.scrollHeight - widget.contentHeight,
					atBottom: widget.isScrolledToBottom,
				}, { collapsed: true, padding: 32, atBottom: true });
			});

			test(`manually collapsing an active ${kind} preview does not reserve scroll space`, async () => {
				const { preview, widget } = await createPreview(kind, false, 32);
				const button = preview.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
				assert.ok(button);
				button.click();
				await waitForStableLayout(widget);

				assert.deepStrictEqual({
					collapsed: preview.classList.contains('chat-used-context-collapsed'),
					padding: widget.scrollHeight - widget.contentHeight,
				}, { collapsed: true, padding: 32 });
			});

			test(`manually toggling ${kind} releases its automatic collapse reservation`, async () => {
				const context = await createPreview(kind, false, 32);
				await collapsePreview(context);
				const { preview, widget } = context;
				const reservedSpace = widget.scrollHeight - widget.contentHeight > 32;
				const button = preview.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
				assert.ok(button);
				button.click();
				await waitForStableLayout(widget);
				button.click();
				await waitForStableLayout(widget);

				assert.deepStrictEqual({
					reservedSpace,
					collapsed: preview.classList.contains('chat-used-context-collapsed'),
					padding: widget.scrollHeight - widget.contentHeight,
				}, { reservedSpace: true, collapsed: true, padding: 32 });
			});

			for (const animated of [false, true]) {
				test(`opening ${kind} consumes automatic space without moving its header during any frame (animated: ${animated})`, async () => {
					const context = await createPreview(kind, true, 32);
					await collapsePreview(context);
					const { preview, widget, container } = context;
					if (animated) {
						container.classList.remove('monaco-reduce-motion');
						container.classList.add('monaco-enable-motion');
					}
					const button = preview.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
					assert.ok(button);
					const reservedPadding = widget.scrollHeight - widget.contentHeight;
					const headerTop = button.getBoundingClientRect().top;
					const samples: { headerTop: number; padding: number }[] = [];
					const measure = () => samples.push({ headerTop: button.getBoundingClientRect().top, padding: widget.scrollHeight - widget.contentHeight });

					button.click();
					measure();
					for (let frame = 0; frame < 20; frame++) {
						await nextFrame();
						measure();
					}

					assert.deepStrictEqual({
						hadReservedSpace: reservedPadding > 32,
						expanded: button.ariaExpanded,
						maximumHeaderMovement: Math.max(...samples.map(sample => Math.abs(sample.headerTop - headerTop))),
						addedPadding: samples.some(sample => sample.padding > reservedPadding),
						remainingPadding: widget.scrollHeight - widget.contentHeight,
					}, {
						hadReservedSpace: true,
						expanded: 'true',
						maximumHeaderMovement: 0,
						addedPadding: false,
						remainingPadding: 32,
					});
				});
			}
		}

		test('new response content consumes reserved space before following the bottom again', async () => {
			const context = await createPreview('thinking', true, 32);
			const { widget } = context;
			const scrollTop = widget.scrollTop;
			await collapsePreview(context);
			const reservedPadding = widget.scrollHeight - widget.contentHeight;
			const collapsedScrollTop = widget.scrollTop;

			await appendResponse(context);

			assert.deepStrictEqual({
				reservedSpace: reservedPadding > 32,
				collapsePreservedScrollTop: collapsedScrollTop === scrollTop,
				remainingPadding: widget.scrollHeight - widget.contentHeight,
				followedNewContent: widget.scrollTop > scrollTop,
				atBottom: widget.isScrolledToBottom,
			}, {
				reservedSpace: true,
				collapsePreservedScrollTop: true,
				remainingPadding: 32,
				followedNewContent: true,
				atBottom: true,
			});
		});

		for (const incrementalRendering of [false, true]) {
			for (const canceled of [false, true]) {
				test(`releases reserved space when the response ends (canceled: ${canceled}, incremental: ${incrementalRendering})`, async () => {
					const context = await createPreview('thinking', incrementalRendering, 32);
					const { request, widget } = context;
					await collapsePreview(context);
					const reservedSpace = widget.scrollHeight - widget.contentHeight > 32;

					if (canceled) {
						request.response?.cancel();
					} else {
						request.response?.complete();
					}
					widget.refresh();
					await waitForStableLayout(widget);

					assert.deepStrictEqual({
						reservedSpace,
						remainingPadding: widget.scrollHeight - widget.contentHeight,
						atBottom: widget.isScrolledToBottom,
					}, { reservedSpace: true, remainingPadding: 32, atBottom: true });
				});

				for (const hold of [false, true]) {
					test(`completion during collapse preserves reading position (canceled: ${canceled}, incremental: ${incrementalRendering}, hold: ${hold})`, async () => {
						const { container, model, request, widget, precedingParagraph, preview } = await createPreview('thinking', incrementalRendering, 32);
						container.classList.remove('monaco-reduce-motion');
						container.classList.add('monaco-enable-motion');
						if (hold) {
							store.add(widget.acquireAutoScrollHold());
						} else {
							widget.scrollTop -= 16;
						}
						const before = { scrollTop: widget.scrollTop, paragraphTop: precedingParagraph.getBoundingClientRect().top };
						model.acceptResponseProgress(request, {
							kind: 'markdownContent',
							content: new MarkdownString(Array.from({ length: 20 }, (_, index) => `Following paragraph ${index}.`).join('\n\n')),
						});
						widget.refresh();
						// Hold the 180ms collapse 40ms in. A real 40ms timer can fire after the transition
						// has already ended on a loaded machine, and then the response no longer completes mid-collapse.
						const animations = preview.getAnimations({ subtree: true });
						for (const animation of animations) {
							animation.pause();
							animation.currentTime = 40;
						}
						await nextFrame();
						await nextFrame();
						const runningTransition = animations.some(animation => Number(animation.currentTime) < Number(animation.effect?.getTiming().duration));
						if (canceled) {
							request.response?.cancel();
						} else {
							request.response?.complete();
						}
						widget.refresh();
						for (const animation of animations) {
							animation.play();
						}
						await Promise.all(animations.map(animation => animation.finished));
						await waitForStableLayout(widget);

						assert.deepStrictEqual({
							runningTransition,
							scrollTop: widget.scrollTop,
							paragraphStayedAnchored: Math.abs(precedingParagraph.getBoundingClientRect().top - before.paragraphTop) <= 1,
							padding: widget.scrollHeight - widget.contentHeight,
						}, {
							runningTransition: true,
							scrollTop: before.scrollTop,
							paragraphStayedAnchored: true,
							padding: 32,
						});
					});
				}
			}

			test(`offscreen collapse reveals its header below the pinned prompt (incremental: ${incrementalRendering})`, async () => {
				const context = await createPreview('tools', incrementalRendering, 32, 48, true);
				const { container, widget, preview } = context;
				widget.scrollTop += preview.getBoundingClientRect().top - container.getBoundingClientRect().top + 600;
				await waitForStableLayout(widget);
				await collapsePreview(context);

				const sticky = container.querySelector<HTMLElement>('.monaco-tree-sticky-container:not(.empty)');
				const header = preview.querySelector<HTMLElement>('.chat-used-context-label');
				assert.ok(sticky && header);
				const headerBounds = header.getBoundingClientRect();
				const stickyBounds = sticky.getBoundingClientRect();
				const stickyBottom = Math.max(stickyBounds.bottom, sticky.querySelector('.monaco-tree-sticky-container-shadow')?.getBoundingClientRect().bottom ?? stickyBounds.bottom);
				assert.deepStrictEqual({
					promptVisible: stickyBounds.height > 0,
					headerBelowPrompt: headerBounds.top >= stickyBottom,
					headerNearPrompt: headerBounds.top <= stickyBounds.bottom + 17,
					headerVisible: headerBounds.bottom <= container.getBoundingClientRect().bottom,
					paddingBounded: widget.scrollHeight - widget.contentHeight <= widget.renderHeight,
				}, { promptVisible: true, headerBelowPrompt: true, headerNearPrompt: true, headerVisible: true, paddingBounded: true });
			});

			for (const headerVisible of [true, false]) {
				test(`bounds a long tool chain collapse to the viewport (header visible: ${headerVisible}, incremental: ${incrementalRendering})`, async () => {
					const context = await createPreview('tools', incrementalRendering, 32, 48);
					const { container, widget, preview } = context;
					// Keep the offscreen target within the preview's measured scroll range.
					const headerOffset = headerVisible ? 16 : -Math.floor((preview.getBoundingClientRect().height - widget.renderHeight) / 2);
					widget.scrollTop += preview.getBoundingClientRect().top - container.getBoundingClientRect().top - headerOffset;
					await waitForStableLayout(widget);
					const before = {
						headerTop: Math.round(preview.getBoundingClientRect().top - container.getBoundingClientRect().top),
						height: preview.getBoundingClientRect().height,
					};

					await collapsePreview(context);
					const following = Array.from(container.querySelectorAll<HTMLElement>('.interactive-response .value > .chat-markdown-part')).at(-1);
					assert.ok(following);
					const viewport = container.getBoundingClientRect();
					const headerTop = preview.getBoundingClientRect().top - viewport.top;

					assert.deepStrictEqual({
						initialHeaderTop: before.headerTop,
						headerInitiallyVisible: before.headerTop >= 0 && before.headerTop < widget.renderHeight,
						wasLongerThanViewport: before.height > widget.renderHeight,
						collapsed: preview.classList.contains('chat-used-context-collapsed'),
						paddingBounded: widget.scrollHeight - widget.contentHeight <= widget.renderHeight,
						headerAnchored: Math.abs(headerTop - Math.max(0, headerOffset)) <= 2,
						followingVisible: following.getBoundingClientRect().top >= viewport.top && following.getBoundingClientRect().bottom <= viewport.bottom,
					}, {
						initialHeaderTop: headerOffset,
						headerInitiallyVisible: headerVisible,
						wasLongerThanViewport: true,
						collapsed: true,
						paddingBounded: true,
						headerAnchored: true,
						followingVisible: true,
					});
				});
			}
		}

		for (const hold of [false, true]) {
			test(`preserves user scroll intent while collapsing and streaming (hold: ${hold})`, async () => {
				const context = await createPreview('thinking', true);
				const { widget, precedingParagraph } = context;
				if (hold) {
					store.add(widget.acquireAutoScrollHold());
				} else {
					widget.scrollTop -= 16;
				}
				const before = { scrollTop: widget.scrollTop, paragraphTop: precedingParagraph.getBoundingClientRect().top };

				await collapsePreview(context);
				const atBottomAfterCollapse = widget.isScrolledToBottom;
				await appendResponse(context);

				assert.deepStrictEqual({
					scrollTop: widget.scrollTop,
					paragraphStayedAnchored: Math.abs(precedingParagraph.getBoundingClientRect().top - before.paragraphTop) <= 1,
					atBottomAfterCollapse,
					atBottom: widget.isScrolledToBottom,
				}, { scrollTop: before.scrollTop, paragraphStayedAnchored: true, atBottomAfterCollapse: hold, atBottom: false });
			});
		}

		test('clears reserved collapse space when the view model changes', async () => {
			const context = await createPreview('thinking', true, 32);
			const { widget } = context;
			await collapsePreview(context);
			const reservedSpace = widget.scrollHeight - widget.contentHeight > 32;

			widget.setViewModel(undefined);
			widget.refresh();
			await waitForStableLayout(widget);

			assert.deepStrictEqual({
				reservedSpace,
				remainingPadding: widget.scrollHeight - widget.contentHeight,
			}, { reservedSpace: true, remainingPadding: 32 });
		});

		test('keeps reserved collapse space bounded when the viewport shrinks', async () => {
			const context = await createPreview('tools', false, 32, 48);
			const { container, widget, preview } = context;
			widget.scrollTop += preview.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
			await collapsePreview(context);
			const reservedSpace = widget.scrollHeight - widget.contentHeight > 32;

			container.style.height = '150px';
			widget.layout(150, 500);
			await waitForStableLayout(widget);

			assert.deepStrictEqual({
				reservedSpace,
				renderHeight: widget.renderHeight,
				paddingBounded: widget.scrollHeight - widget.contentHeight <= widget.renderHeight,
			}, { reservedSpace: true, renderHeight: 150, paddingBounded: true });
		});

		for (const newRequest of [false, true]) {
			test(`scrolling to the end reveals content after a tall progress collapse (newRequest=${newRequest})`, async () => {
				const context = await createPreview('thinking', false, 32);
				const { model, request, widget, container, preview } = context;
				model.acceptResponseProgress(request, {
					kind: 'thinking', id: 'thinking',
					value: '\n\n' + Array.from({ length: 40 }, (_, index) => `Additional reasoning paragraph ${index}.`).join('\n\n'),
				});
				await collapsePreview(context);
				request.response?.complete();
				widget.refresh();
				await waitForStableLayout(widget);
				const button = preview.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
				assert.ok(button);
				button.click();
				await waitForStableLayout(widget);
				widget.scrollTop += preview.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
				await waitForStableLayout(widget);
				button.click();
				await waitForStableLayout(widget);
				const paddingAfterCollapse = widget.scrollHeight - widget.contentHeight;
				if (newRequest) {
					const text = 'The latest request';
					model.addRequest({
						text,
						parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
					}, { variables: [] }, 0);
					widget.refresh();
				}
				widget.scrollToEnd();
				await waitForStableLayout(widget);
				const latest = Array.from(container.querySelectorAll<HTMLElement>(newRequest ? '.interactive-request' : '.interactive-response .value > .chat-markdown-part')).at(-1);
				assert.ok(latest);
				const viewport = container.getBoundingClientRect();
				const bounds = latest.getBoundingClientRect();
				assert.deepStrictEqual({
					paddingAfterCollapse,
					remainingPadding: widget.scrollHeight - widget.contentHeight,
					latestIsVisible: bounds.bottom > viewport.top && bounds.top < viewport.bottom,
					atBottom: widget.isScrolledToBottom,
				}, { paddingAfterCollapse: 32, remainingPadding: 32, latestIsVisible: true, atBottom: true });
			});
		}

		test('collapsing a completed response during a later turn does not reserve space', async () => {
			const context = await createPreview('tools', false, 32);
			const { model, request, widget, container } = context;
			await collapsePreview(context);
			request.response?.complete();
			const text = 'The next request is still running';
			model.addRequest({
				text,
				parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
			}, { variables: [] }, 0);
			widget.refresh();
			await waitForStableLayout(widget);
			const preview = container.querySelector<HTMLElement>('.chat-tool-chain-collapsible');
			const button = preview?.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
			assert.ok(preview && button);
			button.click();
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			button.click();
			await waitForStableLayout(widget);

			assert.deepStrictEqual({
				collapsed: preview.classList.contains('chat-used-context-collapsed'),
				remainingPadding: widget.scrollHeight - widget.contentHeight,
			}, { collapsed: true, remainingPadding: 32 });
		});

		test('completed progress summaries do not reserve space during automatic or manual collapse', async () => {
			const { model, container, widget } = createWidget({ paddingBottom: 32 }, configurationService => {
				configurationService.setUserConfiguration(ChatConfiguration.PersistentProgress, ChatProgressAnimation.Draw);
				configurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, ChatProgressVerbosity.Verbose);
			}, true);
			container.classList.add('interactive-list');
			for (let turn = 0; turn < 2; turn++) {
				const text = `question ${turn}`;
				const request = model.addRequest({
					text,
					parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)]
				}, { variables: [] }, 0);
				if (turn === 0) {
					model.acceptResponseProgress(request, {
						kind: 'markdownContent',
						content: new MarkdownString(Array.from({ length: 16 }, (_, index) => `Earlier paragraph ${index}.`).join('\n\n')),
					});
					request.response?.complete();
				} else {
					for (const toolCallId of ['read', 'search', 'check']) {
						const tool = new ChatToolInvocation({
							invocationMessage: `Running ${toolCallId}`,
							pastTenseMessage: `Completed ${toolCallId}`,
						}, {
							id: toolCallId, displayName: toolCallId, modelDescription: 'Test tool', source: ToolDataSource.Internal,
						}, toolCallId, undefined, {}, {}, request.id);
						model.acceptResponseProgress(request, tool);
						await tool.didExecuteTool(undefined);
					}
					model.acceptResponseProgress(request, { kind: 'markdownContent', content: new MarkdownString('The final response.') });
				}
			}
			widget.refresh();
			widget.layout(300, 500);
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);

			const request = model.getRequests().at(-1);
			assert.ok(request);
			const startedAtBottom = widget.isScrolledToBottom && widget.scrollTop > 0;
			request.response?.complete();
			widget.refresh();
			await waitForStableLayout(widget);
			const automaticCollapsePadding = widget.scrollHeight - widget.contentHeight;

			const disclosure = container.querySelector<HTMLDetailsElement>('.completed-response-disclosure');
			const summary = disclosure?.querySelector<HTMLElement>('.completed-response-summary');
			assert.ok(disclosure && summary);
			const automaticallyCollapsed = !disclosure.open;
			summary.click();
			await waitForStableLayout(widget);
			widget.scrollToEnd();
			await waitForStableLayout(widget);
			summary.click();
			await waitForStableLayout(widget);

			assert.deepStrictEqual({
				startedAtBottom,
				automaticallyCollapsed,
				automaticCollapsePadding,
				manuallyCollapsed: !disclosure.open,
				manualCollapsePadding: widget.scrollHeight - widget.contentHeight,
				atBottom: widget.isScrolledToBottom,
			}, {
				startedAtBottom: true,
				automaticallyCollapsed: true,
				automaticCollapsePadding: 32,
				manuallyCollapsed: true,
				manualCollapsePadding: 32,
				atBottom: true,
			});
		});
	});
});
