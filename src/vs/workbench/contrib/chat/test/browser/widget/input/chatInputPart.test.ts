/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import * as dom from '../../../../../../../base/browser/dom.js';
import '../../../../../../../base/browser/ui/codicons/codiconStyles.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { DeferredPromise, retry, timeout } from '../../../../../../../base/common/async.js';
import { Action } from '../../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { Lazy } from '../../../../../../../base/common/lazy.js';
import { DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { CodeEditorWidget } from '../../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption } from '../../../../../../../editor/common/config/editorOptions.js';
import { createCodeEditorServices } from '../../../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../../../editor/test/common/testTextModel.js';
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IAccessibilitySignalService } from '../../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IMenuService, MenuId, MenuItemAction, MenuRegistry } from '../../../../../../../platform/actions/common/actions.js';
import { IActionWidgetService } from '../../../../../../../platform/actionWidget/browser/actionWidget.js';
import { NullLogService } from '../../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { MenuService } from '../../../../../../../platform/actions/common/menuService.js';
import { MenuEntryActionViewItem } from '../../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { CommandsRegistry, ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../../../platform/userInteraction/browser/userInteractionService.js';
import { ITextDiffEditorPane, IUntypedEditorInput, isResourceDiffEditorInput, isResourceEditorInput } from '../../../../../../common/editor.js';
import { EditorInput } from '../../../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../../../services/environment/common/environmentService.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { getSimpleEditorOptions } from '../../../../../codeEditor/browser/simpleEditorOptions.js';
import { ChatLayoutService } from '../../../../browser/widget/chatLayoutService.js';
import { ChatInputPart, getChatInputEditorMetrics, IChatInputPartOptions } from '../../../../browser/widget/input/chatInputPart.js';
import { ChatQueuePickerActionItem } from '../../../../browser/widget/input/chatQueuePickerActionItem.js';
import { ChatQueueMessageAction } from '../../../../browser/actions/chatQueueActions.js';
import { IChatWidget, IChatWidgetService } from '../../../../browser/chat.js';
import { ChatSessionWorkingSetKeptChanges } from '../../../../browser/widget/input/chatSessionWorkingSet.js';
import { ChatSessionReviewPreferencesService, IChatSessionReviewPreferencesService } from '../../../../common/editing/chatSessionReviewPreferences.js';
import { CollapsibleListPool } from '../../../../browser/widget/chatContentParts/chatReferencesContentPart.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind } from '../../../../common/constants.js';
import { storeSelectedModel } from '../../../../common/chatSelectedModel.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../../../common/languageModels.js';
import { IChatSessionsService, SessionType } from '../../../../common/chatSessionsService.js';
import { ChatContextKeys } from '../../../../common/actions/chatContextKeys.js';
import { ChatMode, IChatMode } from '../../../../common/chatModes.js';
import { IChatModel, IChatModelInputState, IChatPendingRequest, IChatRequestModel } from '../../../../common/model/chatModel.js';
import { IChatRequestViewModel, IChatViewModel } from '../../../../common/model/chatViewModel.js';
import { emptySessionEntryDiff, hasUndecidedChatEditingResourceContextKey, IChatEditingSession, IEditSessionEntryDiff, IModifiedFileEntry, IModifiedFileEntryEditorIntegration, ModifiedFileEntryState } from '../../../../common/editing/chatEditingService.js';
import { LocalChatSessionUri } from '../../../../common/model/chatUri.js';
import { ChatAttachmentWidgetRegistry, IChatAttachmentWidgetInstance, IChatAttachmentWidgetRegistry, IChatImageAttachmentEditor } from '../../../../browser/attachments/chatAttachmentWidgetRegistry.js';
import { ChatAttachmentModel } from '../../../../browser/attachments/chatAttachmentModel.js';
import { ImageAttachmentWidget } from '../../../../browser/attachments/chatAttachmentWidgets.js';
import { createChatReferenceVariableEntry, IImageVariableEntry } from '../../../../common/attachments/chatVariableEntries.js';
import { MockChatModel } from '../../../common/model/mockChatModel.js';
import { ChatQuestionCarouselData } from '../../../../common/model/chatProgressTypes/chatQuestionCarouselData.js';
import { ChatPlanReviewData } from '../../../../common/model/chatProgressTypes/chatPlanReviewData.js';
import { ChatToolInvocation } from '../../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ChatRequestQueueKind, IChatToolInvocation } from '../../../../common/chatService/chatService.js';
import { ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatToolInvocationPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolInvocationPart.js';
import { Target } from '../../../../common/promptSyntax/promptTypes.js';
import '../../../../../../browser/media/style.css';
import '../../../../browser/widget/media/chat.css';
import { IChatSessionFileChange2 } from '../../../../../../common/chatSessionFileChange.js';

suite('ChatInputPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const { busy, extra, hasText = true } of [{ busy: false, extra: false }, { busy: true, extra: false }, { busy: false, extra: true }, { busy: false, extra: false, hasText: false }]) {
		test(`send dropdown shares the queue control and routes actions with busy=${busy}, extra=${extra}, hasText=${hasText}`, async () => {
			const instantiationService = workbenchInstantiationService(undefined, store);
			const config = new TestConfigurationService({ [ChatConfiguration.RequestQueueingDefaultAction]: 'queue' });
			const contextKeyService = store.add(new ContextKeyService(config));
			ChatContextKeys.inputHasText.bindTo(contextKeyService).set(hasText);
			instantiationService.stub(IConfigurationService, config);
			instantiationService.stub(IContextKeyService, contextKeyService);
			instantiationService.stub(IChatWidgetService, { lastFocusedWidget: undefined });
			const calls: { id: string; args: unknown[] }[] = [];
			instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
				override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
					calls.push({ id, args });
					return undefined;
				}
			});
			instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
			let labels: (string | undefined)[] = [];
			let enabled: boolean[] = [];
			let sendLaterIcon: { id: string | undefined; hidden: boolean | undefined } | undefined;
			let selectLast: (() => void) | undefined;
			instantiationService.stub(IActionWidgetService, {
				hide() { },
				show: (_user, _preview, items, delegate) => {
					labels = items.map(item => item.label);
					enabled = items.map(item => !item.disabled);
					sendLaterIcon = { id: items.at(-1)?.group?.icon?.id, hidden: items.at(-1)?.hideIcon };
					const last = items.at(-1)?.item;
					selectLast = () => {
						if (last) {
							delegate.onSelect(last);
							delegate.onHide?.();
						}
					};
				},
			});
			store.add(MenuRegistry.appendMenuItem(MenuId.ChatExecuteSecondary, { command: { id: 'test.sendLater', title: 'Send Later...', icon: Codicon.clock, precondition: ChatContextKeys.inputHasText } }));
			if (extra) {
				store.add(MenuRegistry.appendMenuItem(MenuId.ChatExecuteSecondary, { command: { id: 'test.other', title: 'Other' } }));
			}
			const send = instantiationService.createInstance(MenuItemAction, { id: 'test.send', title: 'Send', icon: Codicon.arrowUpCompact, precondition: ChatContextKeys.inputHasText }, undefined, { shouldForwardArgs: true }, undefined, undefined);
			const queue = store.add(new Action('test.queue', 'Queue'));
			const item = store.add(instantiationService.createInstance(ChatQueuePickerActionItem, busy ? queue : send, busy ? {} : { primaryAction: instantiationService.createInstance(MenuEntryActionViewItem, send, {}) }));
			const context = { widget: upcastPartial<IChatWidget>({}) };
			item.setActionContext(context);
			const root = dom.append(mainWindow.document.body, dom.$('.monaco-workbench'));
			store.add(toDisposable(() => root.remove()));
			root.style.setProperty('--vscode-codiconFontSize-compact', '12px');
			root.style.setProperty('--vscode-button-background', 'rgb(0, 122, 204)');
			root.style.setProperty('--vscode-button-foreground', 'rgb(255, 255, 255)');
			root.style.setProperty('--vscode-button-hoverBackground', 'rgb(0, 98, 163)');
			root.style.setProperty('--vscode-button-separator', 'rgb(200, 200, 200)');
			root.style.setProperty('--vscode-strokeThickness', '1px');
			root.style.setProperty('--vscode-icon-foreground', 'rgb(128, 128, 128)');
			const session = dom.append(root, dom.$('.interactive-session'));
			const toolbars = dom.append(session, dom.$('.chat-input-toolbars'));
			const toolbar = dom.append(toolbars, dom.$('.chat-execute-toolbar'));
			const actionBar = dom.append(toolbar, dom.$('.monaco-action-bar'));
			const container = dom.append(actionBar, dom.$('.action-item'));
			item.render(container);
			const primary = container.querySelector<HTMLElement>('.action-container .action-label')!;
			const primaryContainer = primary.closest<HTMLElement>('.action-container')!;
			const primaryStyle = mainWindow.getComputedStyle(primary);
			const primaryIcon = { fontSize: primaryStyle.fontSize, fontWeight: primaryStyle.fontWeight };
			const background = mainWindow.getComputedStyle(container).backgroundColor;
			const foreground = primaryStyle.color;
			item.focus();
			primary.click();
			primary.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true }));
			const dropdown = container.querySelector<HTMLElement>('.dropdown-action-container .action-label')!;
			const dropdownContainer = dropdown.closest<HTMLElement>('.dropdown-action-container')!;
			const separator = mainWindow.getComputedStyle(dropdownContainer).borderLeftWidth;
			const primaryBounds = primary.getBoundingClientRect();
			const primaryContainerBounds = primaryContainer.getBoundingClientRect();
			const dropdownBounds = dropdownContainer.getBoundingClientRect();
			const labelBounds = dropdown.getBoundingClientRect();
			const primaryEdge = mainWindow.document.elementFromPoint(primaryBounds.right - 1, primaryBounds.top + primaryBounds.height / 2);
			const dropdownEdge = mainWindow.document.elementFromPoint(dropdownBounds.left + parseFloat(separator) + 1, dropdownBounds.top + dropdownBounds.height / 2);
			const dropdownGeometry = {
				primarySize: [primaryBounds.width, primaryBounds.height],
				dropdownSize: [dropdownBounds.width, dropdownBounds.height],
				labelFillsDropdown: labelBounds.left === dropdownBounds.left + parseFloat(separator) && labelBounds.right === dropdownBounds.right && labelBounds.top === dropdownBounds.top && labelBounds.bottom === dropdownBounds.bottom,
				...(hasText ? { edgeTargets: [!!primaryEdge && primary.contains(primaryEdge), !!dropdownEdge && dropdown.contains(dropdownEdge)] } : {}),
			};
			const primaryGeometry = {
				labelFillsButton: primaryBounds.left === primaryContainerBounds.left && primaryBounds.right === primaryContainerBounds.right && primaryBounds.top === primaryContainerBounds.top && primaryBounds.bottom === primaryContainerBounds.bottom,
				centered: primaryStyle.display === 'flex' && primaryStyle.justifyContent === 'center' && primaryStyle.alignItems === 'center' && primaryStyle.padding === '0px',
			};
			const dropdownFocused = mainWindow.document.activeElement === dropdown;
			dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', keyCode: 37, bubbles: true }));
			const primaryFocused = mainWindow.document.activeElement === primary;
			dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			if (!hasText) {
				dropdown.click();
				dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true }));
			}
			const callsBeforeSelection = calls.length;
			selectLast?.();
			await timeout(0);
			assert.deepStrictEqual({
				sharedControl: container.classList.contains('monaco-dropdown-with-default'),
				background,
				...(busy || !hasText ? {} : { foreground, dropdownForeground: mainWindow.getComputedStyle(dropdown).color }),
				...(busy ? {} : { separator, dropdownGeometry }),
				...(busy ? {} : { primaryGeometry }),
				circularSend: !!container.querySelector('.chat-submit-button'),
				nestedButtons: container.querySelectorAll('[role="button"] [role="button"]').length,
				dropdownFocused, primaryFocused, labels, calls, callsBeforeSelection, sendLaterIcon, primaryIcon,
				primaryOpacity: primaryStyle.opacity,
				dropdownOpacity: mainWindow.getComputedStyle(dropdown).opacity,
				dropdownPointerEvents: mainWindow.getComputedStyle(dropdown).pointerEvents,
				dropdownDisabled: dropdown.getAttribute('aria-disabled') === 'true',
			}, {
				sharedControl: true, circularSend: false, nestedButtons: 0,
				background: !busy && hasText ? 'rgb(0, 122, 204)' : 'rgba(0, 0, 0, 0)',
				...(busy || !hasText ? {} : { foreground: 'rgb(255, 255, 255)', dropdownForeground: 'rgb(255, 255, 255)' }),
				...(busy ? {} : { separator: hasText ? '1px' : '0px', dropdownGeometry: { primarySize: [22, 22], dropdownSize: [22, 22], labelFillsDropdown: true, ...(hasText ? { edgeTargets: [true, true] } : {}) }, primaryGeometry: { labelFillsButton: true, centered: true } }),
				dropdownFocused: true, primaryFocused: true,
				labels: busy ? ['Stop and Send', 'Add to Queue', 'Steer with Message', 'Send Later...'] : !hasText ? [] : extra ? ['Other', 'Send Later...'] : ['Send Later...'],
				sendLaterIcon: hasText ? { id: Codicon.clock.id, hidden: false } : undefined,
				primaryIcon: { fontSize: busy ? '16px' : '12px', fontWeight: '400' },
				calls: hasText ? [{ id: busy ? ChatQueueMessageAction.ID : 'test.send', args: busy ? [] : [context] }, { id: 'test.sendLater', args: [context] }] : [],
				callsBeforeSelection: hasText ? 1 : 0,
				primaryOpacity: hasText ? '1' : '0.4',
				dropdownOpacity: hasText ? '1' : '0.4',
				dropdownPointerEvents: hasText ? 'auto' : 'none',
				dropdownDisabled: !hasText,
			});
			if (busy) {
				ChatContextKeys.inputHasText.bindTo(contextKeyService).set(false);
				dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
				assert.deepStrictEqual(enabled, [true, false, false, false]);
			}
		});
	}

	test('busy dropdown removes the edited queued request of its own widget and ignores stale selections', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const config = new TestConfigurationService({ [ChatConfiguration.RequestQueueingDefaultAction]: 'queue' });
		const contextKeyService = store.add(new ContextKeyService(config));
		ChatContextKeys.inputHasText.bindTo(contextKeyService).set(true);
		instantiationService.stub(IConfigurationService, config);
		instantiationService.stub(IContextKeyService, contextKeyService);
		// Another widget has focus and edits another queued request: it must never be the target.
		instantiationService.stub(IChatWidgetService, { lastFocusedWidget: upcastPartial<IChatWidget>({ viewModel: upcastPartial<IChatViewModel>({ model: upcastPartial<IChatModel>({ sessionResource: URI.parse('test:///other') }), editing: upcastPartial<IChatRequestViewModel>({ id: 'other', pendingKind: ChatRequestQueueKind.Queued }) }) }) });
		const calls: unknown[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				calls.push([id, ...args]);
				return undefined;
			}
		});
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		let labels: (string | undefined)[] = [];
		let enabled: boolean[] = [];
		let selectLast: (() => void) | undefined;
		instantiationService.stub(IActionWidgetService, {
			hide() { },
			show: (_user, _preview, items, delegate) => {
				labels = items.map(item => item.label);
				enabled = items.map(item => !item.disabled);
				const last = items.at(-1)?.item;
				selectLast = () => last && delegate.onSelect(last);
				delegate.onHide?.();
			},
		});
		const sessionResource = URI.parse('test:///chat');
		let editing: Partial<IChatRequestViewModel> | undefined;
		let pending = ['q1', 'q2'];
		const widget = upcastPartial<IChatWidget>({
			get viewModel() {
				return upcastPartial<IChatViewModel>({
					sessionResource,
					editing: editing && upcastPartial<IChatRequestViewModel>(editing),
					model: upcastPartial<IChatModel>({ getPendingRequests: () => pending.map(id => upcastPartial<IChatPendingRequest>({ request: upcastPartial<IChatRequestModel>({ id }) })) }),
				});
			},
			finishedEditing: () => { calls.push('finishedEditing'); },
		});
		const item = store.add(instantiationService.createInstance(ChatQueuePickerActionItem, store.add(new Action('test.queue', 'Queue')), {}));
		item.setActionContext({ widget });
		const container = dom.append(mainWindow.document.body, dom.$('.action-item'));
		store.add(toDisposable(() => container.remove()));
		item.render(container);
		const dropdown = container.querySelector<HTMLElement>('.dropdown-action-container .action-label')!;
		const open = (state: Partial<IChatRequestViewModel> | undefined) => {
			editing = state;
			dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			return labels.at(-1);
		};
		const queued = { id: 'q1', pendingKind: ChatRequestQueueKind.Queued };
		const offered = [open(undefined), open({ id: 'sent' }), open({ id: 's1', pendingKind: ChatRequestQueueKind.Steering }), open(queued)];

		// Opened while editing q1, selected after the edit moved on or q1 left the queue.
		editing = { id: 'q2', pendingKind: ChatRequestQueueKind.Queued };
		selectLast?.();
		editing = queued;
		pending = ['q2'];
		selectLast?.();
		await timeout(0);
		const staleCalls = [...calls];

		pending = ['q1', 'q2'];
		selectLast?.();
		await timeout(0);

		// With its content cleared, the edited message can still be removed but nothing can be sent.
		ChatContextKeys.inputHasText.bindTo(contextKeyService).set(false);
		open(queued);
		const enabledWithoutContent = enabled;
		open(undefined);
		assert.deepStrictEqual({ offered, staleCalls, calls, enabledWithoutContent, enabledWithoutContentOrEdit: enabled }, {
			enabledWithoutContent: [false, false, false, true],
			enabledWithoutContentOrEdit: [true, false, false],
			offered: ['Steer with Message', 'Steer with Message', 'Remove from Queue', 'Remove from Queue'],
			staleCalls: [],
			calls: ['finishedEditing', ['workbench.action.chat.removePendingRequest', { sessionResource, pendingRequestId: 'q1' }]],
		});
	});

	test('component metrics override the configured chat font size', () => {
		assert.deepStrictEqual([
			getChatInputEditorMetrics(undefined, 13),
			getChatInputEditorMetrics(undefined, 24),
			getChatInputEditorMetrics({ fontSize: 16, lineHeight: 24 }, 24),
			getChatInputEditorMetrics({ fontSize: 16 }, 24),
			getChatInputEditorMetrics({ lineHeight: 32 }, 24),
		], [
			{ fontSize: 13, lineHeight: 20 },
			{ fontSize: 24, lineHeight: 36 },
			{ fontSize: 16, lineHeight: 24 },
			{ fontSize: 16, lineHeight: 24 },
			{ fontSize: 24, lineHeight: 32 },
		]);
	});

	test('refreshes session toolbars synchronously before scheduling layout', () => {
		const updates: string[] = [];
		const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			inputActionsToolbar: { refresh: () => updates.push('input'), getElement: () => dom.$('div') },
			executeToolbar: { refresh: () => updates.push('execute') },
			secondaryToolbar: { refresh: () => updates.push('secondary'), getElement: () => dom.$('div') },
			_toolbarRelayoutScheduler: { schedule: () => updates.push('layout') },
		});
		input.refreshToolbars();
		assert.deepStrictEqual(updates, ['input', 'execute', 'secondary', 'layout']);
	});

	test('preserves the saved Agent Host mode when flushing a draft that displays default Agent', () => {
		const savedMode = { id: 'file:///reviewer.agent.md', kind: ChatModeKind.Agent };
		const draft = observableValue('draft', upcastPartial<IChatModelInputState>({ mode: savedMode }));
		const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			_inputModelSessionResource: URI.parse('agent-host-copilotcli:/existing'),
			_inputModel: { state: draft, setState: (state: IChatModelInputState) => draft.set(state, undefined) },
			_currentModeObservable: observableValue<IChatMode>('mode', ChatMode.Agent),
			_currentChatModesObservable: constObservable({ findModeById: () => ChatMode.Agent }),
			_currentLanguageModel: constObservable(undefined),
			_onDidChangeCurrentChatMode: store.add(new Emitter()),
			accountPolicyGateService: { gateInfo: {} },
			configurationService: new TestConfigurationService({ [ChatConfiguration.AgentEnabled]: true }),
			environmentService: { isSessionsWindow: true },
			options: { supportsChangingModes: true },
			logService: new NullLogService(),
			getCurrentInputState: () => upcastPartial<IChatModelInputState>({ inputText: 'draft', mode: ChatMode.Agent }),
		});
		input.flushInputStateToModel();
		const before = draft.get();
		input.setChatMode(ChatMode.Agent.id, true, true);
		assert.deepStrictEqual([before.inputText, before.mode.id, draft.get().mode.id], ['draft', savedMode.id, ChatMode.Agent.id]);
	});

	test('announces a model once across metadata refreshes and transient loading states', () => {
		const announcements: string[] = [];
		const labels: string[] = [];
		const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			chatModelIdKey: { set: () => { } },
			accessibilityService: { alert: (message: string) => announcements.push(message) },
			_inputEditor: { updateOptions: ({ ariaLabel }: { ariaLabel: string }) => labels.push(ariaLabel) },
			_getAriaLabel: () => 'Chat input',
		});
		const model = (identifier: string) => upcastPartial<ILanguageModelChatMetadataAndIdentifier>({
			identifier, metadata: upcastPartial<ILanguageModelChatMetadata>({ id: identifier, name: identifier }),
		});
		const update = Reflect.get(ChatInputPart.prototype, '_updateSelectedModel') as (this: ChatInputPart, model: ILanguageModelChatMetadataAndIdentifier | undefined) => void;
		for (const selected of [undefined, model('first'), model('first'), undefined, model('first'), model('second'), model('second')]) {
			update.call(input, selected);
		}
		assert.deepStrictEqual({ announcements, labelUpdates: labels.length }, {
			announcements: ['first', 'second'], labelUpdates: 7,
		});
	});

	for (const placement of ['primary', 'secondary'] as const) {
		test(`keeps dependent session options in the attached ${placement} toolbar after synchronous refresh`, () => {
			const root = dom.append(mainWindow.document.body, dom.$('div'));
			store.add(toDisposable(() => root.remove()));
			const primary = dom.append(root, dom.$('div'));
			const secondary = dom.append(root, dom.$('div'));
			const toolbar = placement === 'primary' ? primary : secondary;
			const oldContainer = dom.append(toolbar, dom.$('.chat-sessionPicker-container'));
			const groups = [{ id: 'initial' }];
			const selected: string[] = [];
			const refresh = (element: HTMLElement) => {
				dom.clearNode(element);
				if (element === toolbar) {
					dom.append(element, dom.$('.chat-sessionPicker-container'));
				}
			};
			const input: { refreshToolbars(): void; refreshChatSessionPickers(): void } = Object.assign(Object.create(ChatInputPart.prototype), {
				inputActionsToolbar: { refresh: () => refresh(primary), getElement: () => primary },
				executeToolbar: { refresh: () => { } },
				secondaryToolbar: { refresh: () => refresh(secondary), getElement: () => secondary },
				_toolbarRelayoutScheduler: { schedule: () => { } },
				chatSessionPickerContainer: oldContainer,
				chatSessionPickerWidgets: new Map([['initial', {}]]),
				_lastSessionPickerAction: {},
				getCurrentSessionResource: () => undefined,
				getAllOptionsGroups: () => groups,
				getVisibleOptionGroupsModeAndUpdateContextKeys: () => groups,
				createChatSessionPickerWidgets: () => groups.map(group => ({
					render: (container: HTMLElement) => {
						const button = dom.append(container, dom.$('button', undefined, group.id));
						store.add(dom.addDisposableListener(button, dom.EventType.CLICK, () => selected.push(group.id)));
					},
				})),
			});
			input.refreshToolbars();
			groups.push({ id: 'dependent' });
			input.refreshChatSessionPickers();
			const buttons = [...toolbar.querySelectorAll('button')];
			buttons.at(-1)?.click();
			assert.deepStrictEqual({ detachedOldContainer: !oldContainer.isConnected, labels: buttons.map(button => button.textContent), selected }, {
				detachedOldContainer: true, labels: ['initial', 'dependent'], selected: ['dependent'],
			});
		});
	}

	for (const { preserveFocus, moveFocus } of [
		{ preserveFocus: undefined, moveFocus: false },
		{ preserveFocus: true, moveFocus: false },
		{ preserveFocus: true, moveFocus: true },
	]) {
		test(`disabling input retains editor focus only when opted in and never steals it back (${preserveFocus}, ${moveFocus})`, () => {
			const root = dom.append(mainWindow.document.body, dom.$('div'));
			store.add(toDisposable(() => root.remove()));
			const editorElement = dom.append(root, dom.$('div'));
			const textInput = dom.append(editorElement, dom.$('textarea'));
			const toolbarButton = dom.append(root, dom.$('button'));
			const attachments = dom.append(root, dom.$('div'));
			const inputActions = dom.append(root, dom.$('div'));
			const secondaryToolbar = dom.append(root, dom.$('div'));
			let readOnly = false;
			let disabledOverlay = false;
			const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
				inputEnabled: true,
				_inputEditor: {
					hasWidgetFocus: () => mainWindow.document.activeElement === textInput,
					updateOptions: (options: { readOnly: boolean }) => { readOnly = options.readOnly; },
					focus: () => textInput.focus(),
				},
				_inputEditorElement: editorElement,
				attachmentsContainer: attachments,
				inputActionsToolbar: { getElement: () => inputActions },
				secondaryToolbarContainer: secondaryToolbar,
				executeToolbar: { focus: () => toolbarButton.focus() },
				dnd: { setDisabledOverlay: (disabled: boolean) => { disabledOverlay = disabled; } },
			});
			textInput.focus();
			input.setInputEnabled(false, preserveFocus);
			const disabled = {
				readOnly, disabledOverlay, editorInert: editorElement.inert,
				attachmentsInert: attachments.inert, actionsInert: inputActions.inert, secondaryInert: secondaryToolbar.inert,
				editorFocused: mainWindow.document.activeElement === textInput,
				toolbarFocused: mainWindow.document.activeElement === toolbarButton,
			};
			if (moveFocus) {
				toolbarButton.focus();
			}
			input.setInputEnabled(true);
			assert.deepStrictEqual({
				disabled, readOnly, disabledOverlay, editorInert: editorElement.inert,
				focused: mainWindow.document.activeElement === (preserveFocus && !moveFocus ? textInput : toolbarButton),
			}, {
				disabled: {
					readOnly: true, disabledOverlay: true, editorInert: !preserveFocus,
					attachmentsInert: true, actionsInert: true, secondaryInert: true,
					editorFocused: !!preserveFocus, toolbarFocused: !preserveFocus,
				},
				readOnly: false, disabledOverlay: false, editorInert: false, focused: true,
			});
		});
	}

	function createRequestInput() {
		const root = dom.append(mainWindow.document.body, dom.$('.interactive-session'));
		store.add(toDisposable(() => root.remove()));
		const container = dom.append(root, dom.$('.interactive-input-part'));
		const requests = dom.append(container, dom.$('.chat-question-carousel-widget-container.chat-tool-confirmation-carousel-container'));
		const editor = dom.append(container, dom.$('textarea'));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			options: {},
			instantiationService,
			_widget: { viewModel: { model: { sessionResource: LocalChatSessionUri.forSession('pending') } } },
			_chatQuestionCarouselWidgets: store.add(new DisposableMap()),
			_questionCarouselResponseIds: new Map(),
			_questionCarouselSessionResources: new Map(),
			_requestCarousels: store.add(new DisposableMap()),
			_onDidChangeActiveConfirmationSubagent: store.add(new Emitter<string | undefined>()),
			requestCarouselContainer: requests,
			focus: () => editor.focus(),
		});
		return { input, requests, editor, instantiationService };
	}

	for (const screenReader of [false, true]) {
		test(`a queued form preserves focus when Enter advances to the next question (screen reader: ${screenReader})`, async () => {
			const { input, requests, instantiationService } = createRequestInput();
			instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
				override isScreenReaderOptimized() { return screenReader; }
			}());
			const onSubmit = () => assert.fail('Unexpected submission');
			input.renderQuestionCarousel(new ChatQuestionCarouselData([
				{ id: 'name', type: 'text', title: 'Name' },
			], true, 'first'), undefined, { shouldAutoFocus: false, onSubmit });
			const queued = input.renderQuestionCarousel(new ChatQuestionCarouselData([
				{ id: 'file', type: 'text', title: 'Which file?' },
				{ id: 'reason', type: 'text', title: 'Why?' },
			], true, 'queued'), undefined, { shouldAutoFocus: true, onSubmit })!;

			const next = requests.querySelector<HTMLElement>('[aria-label="Next Request"]')!;
			next.focus();
			next.click();
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			const navigationFocused = mainWindow.document.activeElement === next;
			const answer = () => queued.domNode.querySelector<HTMLElement>('.native-edit-context, textarea')!;
			answer().focus();
			answer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			assert.deepStrictEqual({
				navigationFocused,
				title: queued.domNode.querySelector('.chat-question-title')?.textContent?.trim(),
				focusTransferred: mainWindow.document.activeElement === (screenReader ? queued.domNode : answer()),
			}, { navigationFocused: true, title: 'Why?', focusTransferred: true });
		});
	}

	test('independent access forms and a tool confirmation share one navigable input card', () => {
		const { input, requests, editor } = createRequestInput();
		const submitted: string[] = [];
		const ask = (id: string) => input.renderQuestionCarousel(new ChatQuestionCarouselData([{
			id: 'access', type: 'singleSelect', title: 'Allow access', allowFreeformInput: false,
			options: [{ id: 'allow', label: 'Allow', value: 'allow' }],
		}], true, id), undefined, {
			shouldAutoFocus: false,
			onSubmit: answers => {
				submitted.push(`${id}:${answers ? 'answered' : 'skipped'}`);
				input.clearQuestionCarousel(undefined, id);
			},
		});
		const first = ask('first');
		ask('second');
		ask('third');
		const duplicate = ask('first');
		const tool = new ChatToolInvocation(
			{ invocationMessage: 'Fetch', confirmationMessages: { title: 'Fetch URL?', message: 'Allow fetching?' } },
			{ id: 'fetch', displayName: 'Fetch', modelDescription: 'Fetch', source: ToolDataSource.Internal },
			'fetch', undefined, {},
		);
		input.addToolToConfirmationCarousel(tool, () => upcastPartial<ChatToolInvocationPart>({ domNode: dom.$('div'), dispose() { } }));

		const page = () => ({
			cards: requests.querySelectorAll('.chat-card-large').length,
			step: requests.querySelector('.chat-tool-carousel-step-indicator')?.textContent,
			active: input.questionCarousel?.carousel.resolveId ?? input.activeToolConfirmation?.toolCallId,
		});
		const initial = page();
		const next = requests.querySelector<HTMLElement>('[aria-label="Next Request"]')!;
		next.focus();
		next.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true }));
		const second = page();
		input.clearQuestionCarousel(undefined, 'first');
		const afterRemoval = { ...page(), focused: mainWindow.document.activeElement === next };
		requests.querySelector<HTMLElement>('.chat-question-list-item')!.click();
		const afterAnswer = page();
		next.click();
		const confirmation = page();
		input.clearToolConfirmationCarousel();
		const remaining = { ...page(), navigationHidden: requests.querySelector<HTMLElement>('.chat-request-navigation')?.offsetHeight === 0 };
		input.clearQuestionCarousel();
		assert.deepStrictEqual({
			reused: duplicate === first, initial, second, afterRemoval, afterAnswer, confirmation, remaining,
			submitted, pending: tool.state.get().type, empty: !requests.childElementCount, inputFocused: editor === mainWindow.document.activeElement,
		}, {
			reused: true,
			initial: { cards: 1, step: '1/4', active: 'first' },
			second: { cards: 1, step: '2/4', active: 'second' },
			afterRemoval: { cards: 1, step: '1/3', active: 'second', focused: true },
			afterAnswer: { cards: 1, step: '1/2', active: 'third' },
			confirmation: { cards: 1, step: '2/2', active: 'fetch' },
			remaining: { cards: 1, step: '1/1', active: 'third', navigationHidden: true },
			submitted: ['second:answered'], pending: IChatToolInvocation.StateKind.WaitingForConfirmation, empty: true, inputFocused: true,
		});
	});

	test('a suppressed input rejects requests routed by other renderers without resolving them', () => {
		const input: ChatInputPart = Object.assign(Object.create(ChatInputPart.prototype), { options: { renderInputRequests: false } });
		const question = new ChatQuestionCarouselData([{ id: 'question', type: 'text', title: 'Choose a direction' }], true);
		const review = new ChatPlanReviewData('Review plan', 'Approve this plan.', [{ label: 'Implement' }], false);
		const tool = new ChatToolInvocation(
			{ invocationMessage: 'Run a check', confirmationMessages: { title: 'Allow check?', message: 'Run this check?' } },
			{ id: 'test_tool', displayName: 'Test Tool', modelDescription: 'Test tool', source: ToolDataSource.Internal },
			'check', undefined, {},
		);
		const factory = () => { throw new Error('Suppressed confirmations must not be constructed'); };
		input.addToolToConfirmationCarousel(tool, factory);
		assert.deepStrictEqual({
			question: input.renderQuestionCarousel(question, undefined, { onSubmit: () => assert.fail('Question submitted') }),
			review: input.renderPlanReview(review, upcastPartial<IChatContentPartRenderContext>({}), { onSubmit: () => assert.fail('Plan submitted') }),
			confirmation: input.renderToolConfirmationCarousel(tool, factory),
			questionUsed: !!question.isUsed,
			reviewUsed: !!review.isUsed,
			toolState: tool.state.get().type,
		}, {
			question: undefined, review: undefined, confirmation: undefined,
			questionUsed: false, reviewUsed: false, toolState: IChatToolInvocation.StateKind.WaitingForConfirmation,
		});
	});

	for (const theme of [
		{ name: 'Dark 2026', className: 'vs-dark', background: 'rgb(41, 122, 160)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(43, 125, 163)', separator: 'rgba(255, 255, 255, 0.4)', icon: 'rgb(140, 140, 140)' },
		{ name: 'Light 2026', className: 'vs', background: 'rgb(0, 105, 204)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(0, 99, 193)', separator: 'rgba(255, 255, 255, 0.4)', icon: 'rgb(96, 96, 96)' },
		{ name: 'Dark High Contrast', className: 'hc-black', background: 'rgb(0, 0, 0)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(0, 0, 0)', separator: 'rgb(111, 195, 223)', icon: 'rgb(255, 255, 255)' },
		{ name: 'Light High Contrast', className: 'hc-light', background: 'rgb(15, 74, 133)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(15, 74, 133)', separator: 'rgb(15, 74, 133)', icon: 'rgb(41, 41, 41)' },
	]) {
		test(`send split button matches standalone Send in ${theme.name}`, () => {
			const root = dom.append(mainWindow.document.body, dom.$(`.monaco-workbench.${theme.className}`));
			store.add(toDisposable(() => root.remove()));
			root.style.setProperty('--vscode-button-background', theme.background);
			root.style.setProperty('--vscode-button-foreground', theme.foreground);
			root.style.setProperty('--vscode-button-hoverBackground', theme.hover);
			root.style.setProperty('--vscode-button-separator', theme.separator);
			root.style.setProperty('--vscode-icon-foreground', theme.icon);
			root.style.setProperty('--vscode-disabledForeground', 'rgb(80, 80, 80)');
			root.style.setProperty('--vscode-strokeThickness', '1px');
			const session = dom.append(root, dom.$('.interactive-session'));
			const toolbars = dom.append(session, dom.$('.chat-input-toolbars'));
			const toolbar = dom.append(toolbars, dom.$('.chat-execute-toolbar'));
			const actionBar = dom.append(toolbar, dom.$('.monaco-action-bar'));
			const standalone = dom.append(dom.append(actionBar, dom.$('.action-item.chat-submit-button')), dom.$('a.action-label.codicon.codicon-arrow-up-compact'));
			standalone.style.transition = 'none';
			const button = dom.append(actionBar, dom.$('.action-item.monaco-dropdown-with-default.chat-send-button'));
			const primary = dom.append(dom.append(button, dom.$('.action-container')), dom.$('a.action-label.codicon.codicon-arrow-up-compact'));
			primary.tabIndex = 0;
			const primaryIcon = dom.append(primary, dom.$('span.codicon'));
			const dropdownContainer = dom.append(button, dom.$('.dropdown-action-container'));
			const dropdown = dom.append(dom.append(dom.append(dropdownContainer, dom.$('.monaco-dropdown')), dom.$('.dropdown-label')), dom.$('a.action-label.codicon.codicon-chevron-down'));
			const dropdownIcon = dom.append(dropdown, dom.$('span.codicon'));
			const other = dom.append(dom.append(actionBar, dom.$('.action-item')), dom.$('a.action-label.codicon'));
			const otherIcon = dom.append(other, dom.$('span.codicon'));
			const appearance = () => ({
				background: mainWindow.getComputedStyle(button).backgroundColor,
				foregrounds: [primary, primaryIcon, dropdown, dropdownIcon].map(element => mainWindow.getComputedStyle(element).color),
				separator: [mainWindow.getComputedStyle(dropdownContainer).borderLeftWidth, mainWindow.getComputedStyle(dropdownContainer).borderLeftStyle, mainWindow.getComputedStyle(dropdownContainer).borderLeftColor],
			});
			const resting = appearance();
			const standaloneColors = [mainWindow.getComputedStyle(standalone).backgroundColor, mainWindow.getComputedStyle(standalone).color];
			button.classList.add('hovered');
			const hovered = appearance();
			button.classList.remove('hovered');
			primary.focus();
			const focused = appearance();
			root.style.setProperty('--vscode-icon-foreground', 'rgb(128, 128, 128)');
			const customized = { split: appearance().foregrounds, other: [other, otherIcon].map(element => mainWindow.getComputedStyle(element).color) };
			button.classList.add('disabled');
			const disabledAppearance = appearance();
			const disabled = { ...disabledAppearance, separator: disabledAppearance.separator.slice(0, 2) };
			const foregrounds = [theme.foreground, theme.foreground, theme.foreground, theme.foreground];
			const separator = ['1px', 'solid', theme.separator];
			assert.deepStrictEqual({ resting, standaloneColors, hovered, focused, customized, disabled }, {
				resting: { background: theme.background, foregrounds, separator },
				standaloneColors: [theme.background, theme.foreground],
				hovered: { background: theme.hover, foregrounds, separator },
				focused: { background: theme.hover, foregrounds, separator },
				customized: { split: foregrounds, other: ['rgb(128, 128, 128)', 'rgb(128, 128, 128)'] },
				disabled: { background: 'rgba(0, 0, 0, 0)', foregrounds: ['rgb(80, 80, 80)', 'rgb(80, 80, 80)', 'rgb(80, 80, 80)', 'rgb(80, 80, 80)'], separator: ['0px', 'none'] },
			});
		});
	}

	for (const theme of [
		{ name: 'dark', background: 'rgb(14, 99, 156)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(17, 119, 187)' },
		{ name: 'light', background: 'rgb(0, 122, 204)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(0, 98, 163)' },
		{ name: 'high contrast dark', background: 'rgb(0, 0, 0)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(15, 74, 133)' },
		{ name: 'high contrast light', background: 'rgb(15, 74, 133)', foreground: 'rgb(255, 255, 255)', hover: 'rgb(0, 98, 163)' },
	]) {
		test(`labeled submit shares a primary button background across its label and arrow in ${theme.name}`, () => {
			const root = dom.append(mainWindow.document.body, dom.$('.interactive-session'));
			store.add(toDisposable(() => root.remove()));
			root.style.setProperty('--vscode-button-background', theme.background);
			root.style.setProperty('--vscode-button-foreground', theme.foreground);
			root.style.setProperty('--vscode-button-hoverBackground', theme.hover);
			root.style.setProperty('--vscode-descriptionForeground', 'rgb(128, 128, 128)');
			const toolbars = dom.append(root, dom.$('.chat-input-toolbars'));
			const toolbar = dom.append(toolbars, dom.$('.chat-execute-toolbar'));
			const actionBar = dom.append(toolbar, dom.$('.monaco-action-bar'));
			const button = dom.append(actionBar, dom.$('.action-item.chat-submit-button.labeled'));
			const arrow = dom.append(button, dom.$('a.action-label'));
			arrow.style.transition = 'none';
			const label = dom.append(button, dom.$('span.chat-submit-button-label'));
			label.textContent = 'Run 2 Attempts';
			const appearance = () => ({
				background: mainWindow.getComputedStyle(button).backgroundColor,
				label: mainWindow.getComputedStyle(label).color,
				arrowBackground: mainWindow.getComputedStyle(arrow).backgroundColor,
			});
			const resting = appearance();
			button.classList.add('hovered');
			const hovered = appearance();
			button.classList.remove('hovered');
			button.classList.add('disabled');
			const disabled = appearance();
			button.classList.remove('disabled', 'labeled');
			const unlabeled = appearance();

			assert.deepStrictEqual({ resting, hovered, disabled, unlabeled }, {
				resting: { background: theme.background, label: theme.foreground, arrowBackground: 'rgba(0, 0, 0, 0)' },
				hovered: { background: theme.hover, label: theme.foreground, arrowBackground: 'rgba(0, 0, 0, 0)' },
				disabled: { background: 'rgba(0, 0, 0, 0)', label: 'rgb(128, 128, 128)', arrowBackground: 'rgba(0, 0, 0, 0)' },
				unlabeled: { background: 'rgba(0, 0, 0, 0)', label: 'rgb(128, 128, 128)', arrowBackground: theme.background },
			});
		});
	}

	test('send split button fits labels without overlapping the dropdown', () => {
		const root = dom.append(mainWindow.document.body, dom.$('.monaco-workbench'));
		store.add(toDisposable(() => root.remove()));
		root.style.setProperty('--chat-input-control-height', '22px');
		root.style.setProperty('--vscode-spacing-size40', '4px');
		root.style.setProperty('--vscode-spacing-size80', '8px');
		root.style.setProperty('--vscode-fontSize-label1', '11px');
		root.style.setProperty('--vscode-strokeThickness', '1px');
		root.style.setProperty('--vscode-button-separator', 'rgb(200, 200, 200)');
		const session = dom.append(root, dom.$('.interactive-session'));
		const toolbars = dom.append(session, dom.$('.chat-input-toolbars'));
		const toolbar = dom.append(toolbars, dom.$('.chat-execute-toolbar'));
		const actionBar = dom.append(toolbar, dom.$('.monaco-action-bar'));
		const button = dom.append(actionBar, dom.$('.action-item.monaco-dropdown-with-default.chat-send-button.chat-submit-button-label-only'));
		const primary = dom.append(button, dom.$('.action-container.menu-entry.chat-submit-button.labeled.label-only'));
		const arrow = dom.append(primary, dom.$('a.action-label.codicon.codicon-arrow-up-compact'));
		const label = dom.append(primary, dom.$('span.chat-submit-button-label'));
		arrow.textContent = label.textContent = 'Send in 3 hours';
		const dropdown = dom.append(button, dom.$('.dropdown-action-container'));
		dom.append(dom.append(dom.append(dropdown, dom.$('.monaco-dropdown')), dom.$('.dropdown-label')), dom.$('a.action-label.codicon.codicon-chevron-down'));
		const geometry = (visibleLabel: HTMLElement) => {
			const primaryBounds = primary.getBoundingClientRect();
			const dropdownBounds = dropdown.getBoundingClientRect();
			const range = mainWindow.document.createRange();
			range.selectNodeContents(visibleLabel);
			const textBounds = range.getBoundingClientRect();
			return {
				textFits: textBounds.left >= primaryBounds.left && textBounds.right <= primaryBounds.right,
				actionsDoNotOverlap: primaryBounds.right <= dropdownBounds.left,
				dropdownWidth: dropdownBounds.width,
			};
		};
		const textOnly = geometry(arrow);
		primary.classList.remove('label-only');
		button.classList.remove('chat-submit-button-label-only');
		arrow.textContent = '';
		const textAndArrow = geometry(label);
		assert.deepStrictEqual({ textOnly, textAndArrow }, {
			textOnly: { textFits: true, actionsDoNotOverlap: true, dropdownWidth: 22 },
			textAndArrow: { textFits: true, actionsDoNotOverlap: true, dropdownWidth: 22 },
		});
	});

	test('uses only visible platform bounds beneath the pet', () => {
		const root = dom.append(mainWindow.document.body, dom.$('div'));
		root.style.cssText = 'position:fixed;left:40px;top:80px;width:400px;height:240px';
		store.add(toDisposable(() => root.remove()));
		const platforms = dom.append(root, dom.$('div'));
		const heading = dom.append(platforms, dom.$('div'));
		heading.style.cssText = 'position:absolute;left:120px;top:20px;width:160px;height:36px';
		const base = dom.append(platforms, dom.$('div'));
		base.style.cssText = 'position:absolute;left:0;top:100px;width:240px;height:36px';
		const trigger = dom.append(base, dom.$('button'));
		trigger.style.cssText = 'position:absolute;left:8px;top:7px;width:80px;height:24px';
		const inputPartContainer = dom.append(root, dom.$('div'));
		inputPartContainer.style.cssText = 'position:absolute;left:0;top:136px;width:400px;height:80px';
		const input = dom.append(inputPartContainer, dom.$('div'));
		input.style.cssText = 'height:80px';
		const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			_chatPetHorizontalPlatformProviders: new Set([{
				onDidChange: Event.None,
				getElements: () => [heading, trigger],
				getBaseElement: () => base,
				getJumpGameElement: () => heading,
			}]),
			container: inputPartContainer,
			inputContainer: input,
			persistentContentContainer: undefined,
		}) as ChatInputPart;
		const headingBounds = heading.getBoundingClientRect();
		const baseBounds = base.getBoundingClientRect();
		const inputBounds = input.getBoundingClientRect();
		const insideBase = baseBounds.left + 8;
		const outsideBase = Math.max(baseBounds.right, headingBounds.right) + 8;
		const visible = {
			heading: inputPart.getChatPetPlatformTop(headingBounds.left + headingBounds.width / 2),
			insideBase: inputPart.getChatPetPlatformTop(insideBase),
			overInsetControl: inputPart.getChatPetPlatformTop(baseBounds.left + 40),
			outsideBase: inputPart.getChatPetPlatformTop(outsideBase),
			withoutHorizontalPosition: inputPart.getChatPetPlatformTop(),
		};
		const visibleColliders = inputPart.getChatPetPlatforms().map(platform => platform.element === heading ? 'heading'
			: platform.element === base ? 'container' : platform.element === input ? 'input' : 'control');
		const jumpGamePlatforms = inputPart.getChatPetPlatforms().filter(platform => platform.supportsJumpGame).map(platform => platform.element === heading);
		base.style.visibility = 'hidden';
		const invisibleBase = inputPart.getChatPetPlatformTop(insideBase);
		base.style.visibility = '';
		base.hidden = true;

		assert.deepStrictEqual({
			visible,
			visibleColliders,
			jumpGamePlatforms,
			invisibleBase,
			hiddenBase: inputPart.getChatPetPlatformTop(insideBase),
		}, {
			visible: {
				heading: headingBounds.top,
				insideBase: baseBounds.top,
				overInsetControl: baseBounds.top,
				outsideBase: inputBounds.top,
				withoutHorizontalPosition: inputBounds.top,
			},
			visibleColliders: ['input', 'heading', 'container'],
			jumpGamePlatforms: [true],
			invisibleBase: inputBounds.top,
			hiddenBase: inputBounds.top,
		});
	});

	test('refreshes model picker visibility when a live contribution arrives after history', () => {
		const inputStore = store.add(new DisposableStore());
		const availabilityChanged = store.add(new Emitter<void>());
		const instantiationService = workbenchInstantiationService(undefined, store);
		const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
		const targetedModels = ChatContextKeys.chatSessionHasTargetedModels.bindTo(contextKeyService);
		let requiresCustomModels = false;
		const inputPart: { registerChatSessionPickerListeners(): void } = Object.assign(Object.create(ChatInputPart.prototype), {
			_store: inputStore,
			options: {},
			_widget: { viewModel: { model: { sessionResource: URI.parse('remote-example-agent:/history') } } },
			localSandboxToggleAvailable: observableValue('localSandboxToggleAvailable', false),
			chatSessionHasTargetedModels: targetedModels,
			chatSessionHasCustomAgentTarget: ChatContextKeys.chatSessionHasCustomAgentTarget.bindTo(contextKeyService),
			chatSessionHasOptions: ChatContextKeys.chatSessionHasModels.bindTo(contextKeyService),
			chatSessionOptionsValid: ChatContextKeys.chatSessionOptionsValid.bindTo(contextKeyService),
			_updateInputContentContextKeys: () => { },
			chatSessionsService: upcastPartial<IChatSessionsService>({
				onDidChangeAvailability: availabilityChanged.event,
				onDidChangeSessionOptions: Event.None,
				onDidChangeOptionGroups: Event.None,
				requiresCustomModelsForSessionType: () => requiresCustomModels,
				getCustomAgentTargetForSessionType: () => Target.Undefined,
				getOptionGroupsForSessionType: () => [],
			}),
		});
		inputPart.registerChatSessionPickerListeners();
		const states = [targetedModels.get()];
		requiresCustomModels = true;
		availabilityChanged.fire();
		states.push(targetedModels.get());
		requiresCustomModels = false;
		availabilityChanged.fire();
		states.push(targetedModels.get());
		inputStore.dispose();
		requiresCustomModels = true;
		availabilityChanged.fire();
		states.push(targetedModels.get());
		assert.deepStrictEqual(states, [false, true, false, false]);
	});

	function createModelPoolInput(models: readonly ILanguageModelChatMetadataAndIdentifier[]) {
		const sessionResource = URI.from({ scheme: 'agent-host-copilotcli', path: '/session', fragment: 'peer' });
		const revalidations: (string | undefined)[] = [];
		const inputPart: ChatInputPart = Object.create(ChatInputPart.prototype);
		Object.defineProperty(inputPart, 'currentModeKind', { value: ChatModeKind.Agent });
		Object.assign(inputPart, {
			location: ChatAgentLocation.Chat,
			_inputModelSessionResource: sessionResource,
			_widget: { viewModel: { model: { sessionResource } } },
			_currentSessionTypeObservable: observableValue<string | undefined>('currentSessionType', 'agent-host-copilotcli'),
			_currentModeObservable: observableValue('currentMode', ChatMode.Agent),
			_modelSessionTypeOverride: observableValue<{ readonly resource: URI; readonly sessionType: string } | undefined>('override', undefined),
			_modelSelectionController: { revalidateForSessionType: () => revalidations.push(inputPart.modelTargetSessionType) },
			getAllMergedModels: () => [...models],
			chatSessionsService: upcastPartial<IChatSessionsService>({ requiresCustomModelsForSessionType: () => true, getChatSessionContribution: () => undefined }),
			languageModelsService: upcastPartial<ILanguageModelsService>({ isModelHidden: () => false }),
		});
		return { inputPart, revalidations };
	}

	function targetedModel(sessionType: string, id: string): ILanguageModelChatMetadataAndIdentifier {
		return { identifier: `${sessionType}:${id}`, metadata: upcastPartial<ILanguageModelChatMetadata>({ id, name: id, targetChatSessionType: sessionType, isUserSelectable: true }) };
	}

	test('required agents filter the model pool and reject stale manual choices before persisting them', () => {
		const required = targetedModel('agent-host-copilotcli', 'sonnet');
		const other = targetedModel('agent-host-copilotcli', 'other');
		const { inputPart } = createModelPoolInput([required, other]);
		Object.assign(inputPart, {
			_currentModeObservable: constObservable({
				...ChatMode.Agent, model: constObservable(['sonnet']), modelPolicy: constObservable('required'),
			}),
			logService: new NullLogService(),
		});
		assert.throws(() => inputPart.setCurrentLanguageModel(other, true), /Select one of the models required/);
		assert.strictEqual(inputPart.switchModelByIdentifier(other.identifier), false);
	});

	test('agent preferences resolve IDs and ordered aliases and apply effort only to this input', () => {
		const base = targetedModel('agent-host-copilotcli', 'sonnet');
		const model: ILanguageModelChatMetadataAndIdentifier = {
			...base, metadata: { ...base.metadata, name: 'Sonnet', configurationSchema: { type: 'object', properties: { reasoningEffort: { type: 'string', enum: ['low', 'medium'] } } } },
		};
		const { inputPart } = createModelPoolInput([model]);
		const applied: string[] = [];
		const configurations: object[] = [];
		const warnings: string[] = [];
		Object.assign(inputPart, {
			options: {},
			_modelSelectionController: { applyProgrammaticSelection: (selected: ILanguageModelChatMetadataAndIdentifier) => applied.push(selected.identifier) },
			_modelConfigStore: {
				getModelConfiguration: () => ({ contextSize: 200000 }),
				restoreModelConfiguration: (id: string, configuration: object, persist: boolean) => configurations.push({ id, configuration, persist }),
			},
			logService: { warn: (message: string) => warnings.push(message) },
		});
		const selected = [
			inputPart.switchModelByQualifiedName(['missing', 'Sonnet (copilot)'], 'low'),
			inputPart.switchModelByQualifiedName(['sonnet'], 'unsupported'),
			inputPart.switchModelByQualifiedName(['missing']),
		];
		assert.deepStrictEqual({ selected, applied, configurations, warningCount: warnings.length }, {
			selected: [true, true, false],
			applied: [model.identifier, model.identifier],
			configurations: [{ id: model.identifier, configuration: { reasoningEffort: 'low' }, persist: false }],
			warningCount: 1,
		});
	});

	test('agent aliases do not select BYOK models, but explicit IDs and vendor-qualified names do', () => {
		const base = targetedModel('agent-host-copilotcli', 'byok');
		const byok = { ...base, metadata: { ...base.metadata, name: 'Sonnet', vendor: 'copilot', isBYOK: true } };
		const custom = { ...base, identifier: 'custom:model', metadata: { ...base.metadata, id: 'custom-model', name: 'Custom Model', vendor: 'custom', isBYOK: true } };
		const { inputPart } = createModelPoolInput([byok, custom]);
		const applied: string[] = [];
		const warnings: string[] = [];
		Object.assign(inputPart, {
			options: {},
			_modelSelectionController: { applyProgrammaticSelection: (model: ILanguageModelChatMetadataAndIdentifier) => applied.push(model.identifier) },
			logService: { warn: (message: string) => warnings.push(message) },
		});
		const selected = [
			inputPart.switchModelByQualifiedName(['Sonnet (copilot)']),
			inputPart.switchModelByQualifiedName(['byok']),
			inputPart.switchModelByQualifiedName(['Custom Model (custom)']),
		];
		assert.deepStrictEqual({ selected, applied, warningCount: warnings.length }, {
			selected: [false, true, true],
			applied: [byok.identifier, custom.identifier],
			warningCount: 1,
		});
	});

	test('selects a chat\'s models from the session type it is answered by, never another one\'s', () => {
		const copilot = targetedModel('agent-host-copilotcli', 'gpt');
		const claude = targetedModel('agent-host-claude', 'claude-haiku');
		const read = (input: ChatInputPart) => ({ target: input.modelTargetSessionType, models: (input as unknown as { getModels(): ILanguageModelChatMetadataAndIdentifier[] }).getModels().map(model => model.identifier) });

		const withClaude = createModelPoolInput([copilot, claude]);
		const sessionDefault = read(withClaude.inputPart);
		withClaude.inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-claude' });
		const overridden = read(withClaude.inputPart);
		withClaude.inputPart.setModelSessionTypeOverride(undefined);
		const restored = read(withClaude.inputPart);

		const emptyVendor = createModelPoolInput([copilot]);
		emptyVendor.inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-claude' });
		const unresolved = createModelPoolInput([copilot, claude]);
		unresolved.inputPart.setModelSessionTypeOverride({ sessionType: undefined });
		const whileUnresolved = read(unresolved.inputPart);
		unresolved.inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-claude' });
		const onceResolved = read(unresolved.inputPart);
		const otherChat = createModelPoolInput([copilot, claude]);
		otherChat.inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-claude' }, URI.parse('agent-host-copilotcli:/session#incoming'));

		assert.deepStrictEqual({ sessionDefault, overridden, restored, revalidations: withClaude.revalidations, emptyVendor: read(emptyVendor.inputPart), whileUnresolved, onceResolved, otherChat: { ...read(otherChat.inputPart), revalidations: otherChat.revalidations } }, {
			sessionDefault: { target: 'agent-host-copilotcli', models: [copilot.identifier] },
			overridden: { target: 'agent-host-claude', models: [claude.identifier] },
			restored: { target: 'agent-host-copilotcli', models: [copilot.identifier] },
			revalidations: ['agent-host-claude', 'agent-host-copilotcli'],
			emptyVendor: { target: 'agent-host-claude', models: [] },
			whileUnresolved: { target: 'agent-host-copilotcli', models: [] },
			onceResolved: { target: 'agent-host-claude', models: [claude.identifier] },
			// Set ahead for a chat that is not bound yet: the bound chat is not revalidated against it.
			otherChat: { target: 'agent-host-copilotcli', models: [copilot.identifier], revalidations: [] },
		});
	});

	test('reads the remembered model of the session type the input validates against before a chat is bound', () => {
		const sessionType = 'agent-host-copilotcli';
		const storageService = store.add(new InMemoryStorageService());
		storeSelectedModel(storageService, ChatAgentLocation.Chat, undefined, 'copilot/gpt-6.1-sol');
		storeSelectedModel(storageService, ChatAgentLocation.Chat, sessionType, `${sessionType}:claude-sonnet-5.5`);
		const initialized: (string | undefined)[] = [];
		const inputPart: { initSelectedModel(): void } = Object.assign(Object.create(ChatInputPart.prototype), {
			location: ChatAgentLocation.Chat,
			options: { sessionTypePickerDelegate: { getActiveSessionProvider: () => sessionType } },
			storageService,
			_currentSessionTypeObservable: observableValue<string | undefined>('currentSessionType', undefined),
			_modelSessionTypeOverride: observableValue<undefined>('override', undefined),
			_modelConfigStore: { clear: () => { } },
			_modelSelectionController: { initialize: (modelId: string | undefined) => initialized.push(modelId) },
			chatSessionsService: upcastPartial<IChatSessionsService>({ requiresCustomModelsForSessionType: type => type === sessionType, getChatSessionContribution: () => undefined }),
		});

		inputPart.initSelectedModel();

		assert.deepStrictEqual(initialized, [`${sessionType}:claude-sonnet-5.5`]);
	});

	test('catalog conversations select only their acquired environment model pool', () => {
		const first = targetedModel('remote-first-copilot', 'first-model');
		const second = targetedModel('remote-second-copilot', 'second-model');
		const { inputPart } = createModelPoolInput([first, second]);
		const resource = URI.parse('cloud-sandbox-task:/first');
		const targets = observableValue<ReadonlyMap<string, string>>('targets', new Map());
		Object.assign(inputPart, {
			_inputModelSessionResource: resource,
			_currentSessionTypeObservable: observableValue('type', resource.scheme),
			_currentSessionResourceObservable: observableValue('resource', resource),
			_widget: { viewModel: { model: { sessionResource: resource } } },
			chatSessionsService: upcastPartial<IChatSessionsService>({
				requiresCustomModelsForSessionType: () => true,
				getChatSessionContribution: type => type === resource.scheme ? {
					type,
					name: 'Cloud',
					displayName: 'Cloud',
					description: '',
					icon: undefined,
					modelSessionType: (resource, reader) => targets.read(reader).get(resource.path),
				} : undefined,
			}),
		});
		const read = () => ({
			target: inputPart.modelTargetSessionType,
			models: (inputPart as unknown as { getModels(): ILanguageModelChatMetadataAndIdentifier[] }).getModels().map(model => model.identifier),
		});
		const unresolved = read();
		targets.set(new Map([['/first', 'remote-first-copilot'], ['/second', 'remote-second-copilot']]), undefined);
		const acquired = read();
		const nextResource = resource.with({ path: '/second' });
		Object.assign(inputPart, {
			_inputModelSessionResource: nextResource,
			_widget: { viewModel: { model: { sessionResource: nextResource } } },
		});
		const switched = read();
		inputPart.setModelSessionTypeOverride({ sessionType: 'remote-first-copilot' });
		const respondent = read();
		inputPart.setModelSessionTypeOverride(undefined);
		assert.deepStrictEqual({ unresolved, acquired, switched, respondent, restored: read() }, {
			unresolved: { target: resource.scheme, models: [] },
			acquired: { target: 'remote-first-copilot', models: [first.identifier] },
			switched: { target: 'remote-second-copilot', models: [second.identifier] },
			respondent: { target: 'remote-first-copilot', models: [first.identifier] },
			restored: { target: 'remote-second-copilot', models: [second.identifier] },
		});
	});

	test('catalog model-pool revalidation preserves valid conversation choices instead of restoring profile defaults', () => {
		const conversation = targetedModel('remote-first-copilot', 'conversation');
		const profile = targetedModel('remote-first-copilot', 'profile');
		const other = targetedModel('remote-second-copilot', 'other');
		const selected = observableValue<ILanguageModelChatMetadataAndIdentifier | undefined>('selected', conversation);
		let models = [conversation, profile];
		let revalidations = 0;
		const input: { revalidateContributedModelPool(): void } = Object.assign(Object.create(ChatInputPart.prototype), {
			_currentLanguageModel: selected,
			getModels: () => models,
			initSelectedModel: () => selected.set(profile, undefined),
			_modelSelectionController: {
				revalidateForSessionType: (initialize: () => void) => {
					revalidations++;
					initialize();
				},
			},
		});
		input.revalidateContributedModelPool();
		const preserved = { selected: selected.get()?.identifier, revalidations };
		models = [other];
		input.revalidateContributedModelPool();
		selected.set(undefined, undefined);
		input.revalidateContributedModelPool();
		assert.deepStrictEqual({ preserved, revalidations }, {
			preserved: { selected: conversation.identifier, revalidations: 0 },
			revalidations: 2,
		});
	});

	test('replacing or dropping the bound chat\'s pool while switching away never revalidates it against another pool', () => {
		const claude = targetedModel('agent-host-claude', 'claude-haiku');
		const { inputPart, revalidations } = createModelPoolInput([targetedModel('agent-host-copilotcli', 'gpt'), claude]);
		inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-claude' });
		const bound = revalidations.length;
		inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-codex' }, URI.parse('agent-host-copilotcli:/session#incoming'), { revalidate: false });
		inputPart.setModelSessionTypeOverride(undefined, undefined, { revalidate: false });
		Object.assign(inputPart, { _widget: { viewModel: undefined } });
		inputPart.setModelSessionTypeOverride({ sessionType: 'agent-host-claude' });
		inputPart.setModelSessionTypeOverride(undefined);

		assert.deepStrictEqual({ bound, revalidations }, { bound: 1, revalidations: ['agent-host-claude'] });
	});

	test('lets a host that submits for itself decide whether its session options are valid', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
		const optionsValid = ChatContextKeys.chatSessionOptionsValid.bindTo(contextKeyService);
		const isValid = (options: object) => {
			const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
				options,
				chatSessionHasTargetedModels: ChatContextKeys.chatSessionHasTargetedModels.bindTo(contextKeyService),
				chatSessionHasCustomAgentTarget: ChatContextKeys.chatSessionHasCustomAgentTarget.bindTo(contextKeyService),
				chatSessionHasOptions: ChatContextKeys.chatSessionHasModels.bindTo(contextKeyService),
				localSandboxToggleAvailable: observableValue('localSandboxToggleAvailable', false),
				chatSessionOptionsValid: optionsValid,
				_updateInputContentContextKeys: () => { },
				chatSessionsService: upcastPartial<IChatSessionsService>({
					requiresCustomModelsForSessionType: () => false,
					getCustomAgentTargetForSessionType: () => Target.Undefined,
					getOptionGroupsForSessionType: () => [{ id: 'repositories', name: 'Repository', items: [{ id: 'owner/repository', name: 'owner/repository' }] }],
					// The session's content provider seeded a placeholder that is not one of the items.
					getSessionOption: () => '___vscode_repository_default___',
				}),
			});
			Reflect.get(ChatInputPart.prototype, 'getVisibleOptionGroupsModeAndUpdateContextKeys').call(inputPart, URI.parse('copilot-cloud-agent:/untitled-draft'));
			return optionsValid.get();
		};

		assert.deepStrictEqual({
			input: isValid({}),
			hostSubmit: isValid({ hostSubmit: { canSubmit: constObservable(true) } }),
		}, { input: false, hostSubmit: true });
	});

	function createWorkingSetInput(isSessionsWindow = false, sessionResource = URI.from({ scheme: SessionType.AgentHostCopilot, path: '/session' }), inAgentsWindow = isSessionsWindow, sessionWorkingSet?: boolean) {
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IChatSessionReviewPreferencesService, store.add(instantiationService.createInstance(ChatSessionReviewPreferencesService)));
		const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, contextKeyService);
		// Runs the commands of the session working set's rows.
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
			executeCommand: async <R>(id: string, ...args: unknown[]) => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)?.handler(accessor, ...args)) as R,
		}));
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		const signals: string[] = [];
		instantiationService.stub(IAccessibilitySignalService, upcastPartial<IAccessibilitySignalService>({
			playSignal: async signal => { signals.push(signal.name); },
		}));
		hasUndecidedChatEditingResourceContextKey.bindTo(contextKeyService).set(true);
		const opened: (EditorInput | IUntypedEditorInput)[] = [];
		instantiationService.stub(IEditorService, {
			openEditor: async (input: EditorInput | IUntypedEditorInput) => {
				opened.push(input);
				return upcastPartial<ITextDiffEditorPane>({});
			},
		});
		const container = dom.$('.chat-editing-session');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		let sessionChanges: readonly IChatSessionFileChange2[] | undefined;
		const sessionsChanged = store.add(new Emitter<void>());
		const model: { sessionResource: URI; editingSession?: IChatEditingSession } = { sessionResource };
		const legacyCollapsed = observableValue('legacyCollapsed', true);
		const keptChanges = new Lazy(() => store.add(instantiationService.createInstance(ChatSessionWorkingSetKeptChanges)));
		let inputFocusCalls = 0;
		const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			// A session's chat asks for the working set without rendering the editing session's
			options: { renderWorkingSet: !sessionWorkingSet, isSessionsWindow, sessionWorkingSet, menus: { telemetrySource: 'test' } },
			configurationService,
			environmentService: upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: inAgentsWindow }),
			instantiationService,
			contextKeyService,
			editorService: instantiationService.get(IEditorService),
			inputUri: URI.parse('vscode-chat-input:/test'),
			chatEditingSessionWidgetContainer: container,
			_widget: { viewModel: { get sessionResource() { return model.sessionResource; }, model } },
			_sessionFileChanges: observableValue('providerChanges', undefined),
			_sessionWorkingSetView: store.add(new MutableDisposable()),
			_sessionWorkingSetDiffs: observableValue<readonly IEditSessionEntryDiff[]>('sessionDiffs', []),
			_workingSetCollapsed: legacyCollapsed,
			_sessionWorkingSetCollapsed: observableValue('sessionCollapsed', true),
			_sessionWorkingSetKeptChanges: keptChanges,
			_workingSetLinesAddedSpan: new Lazy(() => dom.$('.working-set-lines-added')),
			_workingSetLinesRemovedSpan: new Lazy(() => dom.$('.working-set-lines-removed')),
			_chatEditsListPool: store.add(instantiationService.createInstance(CollapsibleListPool, Event.None, MenuId.ChatEditingWidgetModifiedFilesToolbar, undefined)),
			_chatEditsActionsDisposables: store.add(new DisposableStore()),
			_chatEditsDisposables: store.add(new DisposableStore()),
			_renderingChatEdits: store.add(new MutableDisposable()),
			_onDidFocus: store.add(new Emitter<void>()),
			agentSessionsService: { model: { onDidChangeSessions: sessionsChanged.event }, getSession: () => ({ changes: sessionChanges }) },
			focus: () => { inputFocusCalls++; },
			hasFocus: () => false,
		}) as ChatInputPart;
		return {
			inputPart,
			container,
			configurationService,
			sessionResource,
			model,
			legacyCollapsed,
			opened,
			signals,
			get inputFocusCalls() { return inputFocusCalls; },
			/** Whether the input created the store of kept changes, which only the session working set uses. */
			get keptChangesCreated() { return keptChanges.hasValue; },
			setSessionChanges(changes: readonly IChatSessionFileChange2[]) {
				sessionChanges = changes;
				sessionsChanged.fire();
			},
			async setEnabled(enabled: boolean) {
				await configurationService.setUserConfiguration(ChatConfiguration.EditorWorkingSetEnabled, enabled);
				configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
					affectedKeys: new Set([ChatConfiguration.EditorWorkingSetEnabled]),
					affectsConfiguration: key => key === ChatConfiguration.EditorWorkingSetEnabled,
				}));
			},
		};
	}

	test('switches the session working set on and off without reloading the chat', async () => {
		const { inputPart, container, setEnabled } = createWorkingSetInput();
		store.add(inputPart.registerSessionFileChanges(constObservable([
			emptySessionEntryDiff(URI.file('/before/first.ts'), URI.file('/first.ts')),
			emptySessionEntryDiff(URI.file('/before/second.ts'), URI.file('/second.ts')),
		])));
		inputPart.renderChatEditingSessionState(null);
		const state = () => ({ visible: container.style.display !== 'none', rows: container.querySelectorAll('.monaco-list-row').length });
		const states = [state()];
		await setEnabled(true);
		states.push(state());
		await setEnabled(false);
		states.push(state());
		assert.deepStrictEqual(states, [
			{ visible: false, rows: 0 },
			{ visible: true, rows: 2 },
			{ visible: false, rows: 0 },
		]);
	});

	test('hides an empty working set and updates when session changes arrive or disappear', async () => {
		const { inputPart, container, setEnabled } = createWorkingSetInput();
		const diffs = observableValue<readonly IEditSessionEntryDiff[]>('diffs', []);
		store.add(inputPart.registerSessionFileChanges(diffs));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const states = [container.style.display !== 'none'];
		diffs.set([emptySessionEntryDiff(URI.file('/before.ts'), URI.file('/after.ts'))], undefined);
		states.push(container.style.display !== 'none');
		diffs.set([], undefined);
		states.push(container.style.display !== 'none');
		assert.deepStrictEqual(states, [false, true, false]);
	});

	test('reports whether the session working set offers Undo', async () => {
		const offered = [];
		for (const undo of [undefined, constObservable({ enabled: constObservable(true), undo: async () => false })]) {
			const { inputPart, setEnabled } = createWorkingSetInput();
			store.add(inputPart.registerSessionFileChanges(constObservable([emptySessionEntryDiff(URI.file('/before.ts'), URI.file('/after.ts'))]), undo));
			await setEnabled(true);
			inputPart.renderChatEditingSessionState(null);
			offered.push({ workingSet: inputPart.hasSessionWorkingSet, undo: inputPart.hasSessionWorkingSetUndo });
		}
		assert.deepStrictEqual(offered, [{ workingSet: true, undo: false }, { workingSet: true, undo: true }]);
	});

	test('leaves Local controls, pending files, and live-editor opening unchanged when enabled', async () => {
		const harness = createWorkingSetInput(false, LocalChatSessionUri.forSession('local'));
		const { inputPart, container, sessionResource, opened, setEnabled } = harness;
		const resource = URI.file('/repo/pending.ts');
		const revealed: boolean[] = [];
		const pending = new class extends mock<IModifiedFileEntry>() {
			override readonly modifiedURI = resource;
			override readonly originalURI = URI.parse('snapshot:/before/pending.ts');
			override readonly state = constObservable(ModifiedFileEntryState.Modified);
			override getEditorIntegration() {
				return upcastPartial<IModifiedFileEntryEditorIntegration>({ reveal: first => { revealed.push(first); } });
			}
		}();
		const accepted = new class extends mock<IModifiedFileEntry>() {
			override readonly state = constObservable(ModifiedFileEntryState.Accepted);
		}();
		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly chatSessionResource = sessionResource;
			override readonly entries = constObservable([pending, accepted]);
			override getEntry() { return pending; }
			override getDiffsForFilesInSession(): IObservable<readonly IEditSessionEntryDiff[]> {
				throw new Error('Local must not request cumulative diffs for the new working set');
			}
		}();
		inputPart.renderChatEditingSessionState(editingSession);
		inputPart.setWorkingSetCollapsed(false);
		const list = container.querySelector<HTMLElement>('.monaco-list');
		const readState = () => ({
			newWorkingSet: inputPart.hasSessionWorkingSet,
			files: [...container.querySelectorAll('.monaco-list-row')].map(row => row.getAttribute('aria-label')),
			keep: container.querySelector('.chat-editing-session-actions')?.textContent?.includes('Keep'),
			undo: container.querySelector('.chat-editing-session-actions')?.textContent?.includes('Undo'),
		});
		const states = [readState()];
		await setEnabled(true);
		states.push(readState());
		container.querySelector('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await Promise.resolve();
		await setEnabled(false);
		states.push(readState());
		assert.deepStrictEqual({
			states,
			sameList: list === container.querySelector('.monaco-list'),
			filesOpened: opened.map(input => isResourceEditorInput(input) ? input.resource.toString() : undefined),
			diffsOpened: opened.filter(isResourceDiffEditorInput).length,
			revealed,
			keptChangesCreated: harness.keptChangesCreated,
		}, {
			states: Array.from({ length: 3 }, () => ({ newWorkingSet: false, files: ['pending.ts'], keep: true, undo: true })),
			sameList: true,
			filesOpened: [resource.toString()],
			diffsOpened: 0,
			revealed: [true],
			keptChangesCreated: false,
		});
	});

	test('opens a diff editor for modified working set entries when reviewInDiffEditor is enabled', async () => {
		const { inputPart, container, configurationService, sessionResource, opened } = createWorkingSetInput(false, LocalChatSessionUri.forSession('local'));
		await configurationService.setUserConfiguration(ChatConfiguration.ReviewInDiffEditor, true);
		const original = URI.parse('snapshot:/before/pending.ts');
		const modified = URI.file('/repo/pending.ts');
		const revealed: boolean[] = [];
		const pending = new class extends mock<IModifiedFileEntry>() {
			override readonly modifiedURI = modified;
			override readonly originalURI = original;
			override readonly state = constObservable(ModifiedFileEntryState.Modified);
			override getEditorIntegration() {
				return upcastPartial<IModifiedFileEntryEditorIntegration>({ reveal: first => { revealed.push(first); } });
			}
		}();
		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly chatSessionResource = sessionResource;
			override readonly entries = constObservable([pending]);
			override getEntry() { return pending; }
		}();
		inputPart.renderChatEditingSessionState(editingSession);
		inputPart.setWorkingSetCollapsed(false);
		container.querySelector('.monaco-list-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await Promise.resolve();
		assert.deepStrictEqual({
			opened: opened.map(input => isResourceDiffEditorInput(input)
				? { original: input.original.resource?.toString(), modified: input.modified.resource?.toString() }
				: undefined),
			revealed,
		}, {
			opened: [{ original: original.toString(), modified: modified.toString() }],
			revealed: [true],
		});
	});

	for (const [host, isSessionsWindow] of [['its chat', true], ['a chat editor', false]] as const) {
		test(`does not enable the editor working set in the Agents window (${host})`, async () => {
			const harness = createWorkingSetInput(isSessionsWindow, undefined, true);
			store.add(harness.inputPart.registerSessionFileChanges(constObservable([emptySessionEntryDiff(URI.file('/before.ts'), URI.file('/after.ts'))])));
			await harness.setEnabled(true);
			harness.inputPart.renderChatEditingSessionState(null);
			assert.deepStrictEqual({
				supported: harness.inputPart.supportsSessionWorkingSet,
				visible: harness.container.style.display !== 'none',
				workingSet: !!harness.container.querySelector('.chat-session-working-set'),
				keptChangesCreated: harness.keptChangesCreated,
			}, { supported: false, visible: false, workingSet: false, keptChangesCreated: false });
		});
	}

	test('its sessionWorkingSet option decides whether it shows the working set, also against where it renders the working set and whether it is a sessions window\'s chat; unset, as it renders it outside one', () => {
		const supported = (isSessionsWindow: boolean, sessionWorkingSet: boolean | undefined) => createWorkingSetInput(isSessionsWindow, undefined, false, sessionWorkingSet).inputPart.supportsSessionWorkingSet;

		assert.deepStrictEqual({
			declined: supported(false, false),
			asked: supported(true, true),
			editorWindowDefault: supported(false, undefined),
			sessionsWindowChatDefault: supported(true, undefined),
		}, { declined: false, asked: true, editorWindowDefault: true, sessionsWindowChatDefault: false });
	});

	test('shows the working set of a session\'s chat that asks for it outside the Agents window, and never in it', async () => {
		const shown = async (inAgentsWindow: boolean) => {
			const harness = createWorkingSetInput(true, undefined, inAgentsWindow, true);
			store.add(harness.inputPart.registerSessionFileChanges(constObservable([emptySessionEntryDiff(URI.file('/before.ts'), URI.file('/after.ts'))])));
			await harness.setEnabled(true);
			harness.inputPart.renderChatEditingSessionState(null);
			return {
				supported: harness.inputPart.supportsSessionWorkingSet,
				workingSet: !!harness.container.querySelector('.chat-session-working-set') && harness.container.style.display !== 'none',
			};
		};

		assert.deepStrictEqual({ editorWindow: await shown(false), agentsWindow: await shown(true) }, {
			editorWindow: { supported: true, workingSet: true },
			agentsWindow: { supported: false, workingSet: false },
		});
	});

	test('leaves metadata-backed providers on their existing working-set presentation', async () => {
		const { inputPart, container, sessionResource, setEnabled, setSessionChanges } = createWorkingSetInput(false, URI.parse('copilot-cloud-agent:/session'));
		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly chatSessionResource = sessionResource;
			override readonly entries = constObservable([]);
			override getDiffsForFilesInSession() { return constObservable([]); }
		}();
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(editingSession);
		const initiallyVisible = container.style.display !== 'none';
		setSessionChanges([{
			uri: URI.file('/repo/cloud.ts'),
			originalUri: URI.parse('snapshot:/before/cloud.ts'),
			modifiedUri: URI.parse('snapshot:/after/cloud.ts'),
			insertions: 5,
			deletions: 2,
		}]);
		const files = [...container.querySelectorAll('.monaco-list-row')].map(row => row.getAttribute('aria-label'));
		setSessionChanges([]);
		assert.deepStrictEqual({ initiallyVisible, files, visibleAfterRemoval: container.style.display !== 'none', newWorkingSet: inputPart.hasSessionWorkingSet }, {
			initiallyVisible: false,
			files: ['cloud.ts'],
			visibleAfterRemoval: false,
			newWorkingSet: false,
		});
	});

	test('does not replace authoritative empty provider changes with session metadata', async () => {
		const { inputPart, container, setEnabled, setSessionChanges } = createWorkingSetInput();
		setSessionChanges([{ uri: URI.file('/stale.ts'), modifiedUri: URI.file('/stale.ts'), insertions: 1, deletions: 0 }]);
		store.add(inputPart.registerSessionFileChanges(constObservable([])));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		assert.deepStrictEqual({ visible: container.style.display !== 'none', rows: container.querySelectorAll('.monaco-list-row').length }, { visible: false, rows: 0 });
	});

	test('keeps the file list and focus while editing-session state is refreshed', async () => {
		const harness = createWorkingSetInput();
		const diffs = observableValue<readonly IEditSessionEntryDiff[]>('diffs', [
			emptySessionEntryDiff(URI.file('/before/first.ts'), URI.file('/first.ts')),
		]);
		const editingSession = new class extends mock<IChatEditingSession>() {
			override readonly chatSessionResource = harness.sessionResource;
			override readonly entries = constObservable([]);
			override getDiffsForFilesInSession() { return diffs; }
		}();
		store.add(harness.inputPart.registerSessionFileChanges(diffs));
		harness.model.editingSession = editingSession;
		await harness.setEnabled(true);
		harness.inputPart.renderChatEditingSessionState(editingSession);
		const list = harness.container.querySelector<HTMLElement>('.monaco-list')!;
		list.focus();
		harness.inputPart.renderChatEditingSessionState(null);
		harness.inputPart.renderChatEditingSessionState(editingSession);
		diffs.set([...diffs.get(), emptySessionEntryDiff(URI.file('/before/second.ts'), URI.file('/second.ts'))], undefined);
		assert.deepStrictEqual({
			sameList: harness.container.querySelector('.monaco-list') === list,
			focused: dom.getActiveElement() === list,
			inputFocusCalls: harness.inputFocusCalls,
			rows: list.querySelectorAll('.monaco-list-row').length,
		}, { sameList: true, focused: true, inputFocusCalls: 0, rows: 2 });
	});

	test('preserves regular-editor opening for other providers without original metadata', async () => {
		const { inputPart, container, opened, setEnabled, setSessionChanges } = createWorkingSetInput(false, URI.parse('copilot-cloud-agent:/session'));
		setSessionChanges([{
			uri: URI.file('/repo/existing.ts'),
			modifiedUri: URI.parse('snapshot:/after/existing.ts'),
			insertions: 5,
			deletions: 2,
		}]);
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const row = container.querySelector<HTMLElement>('.monaco-list-row')!;
		row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		assert.deepStrictEqual({
			label: row.getAttribute('aria-label'),
			editors: opened.map(input => isResourceEditorInput(input) ? input.resource.toString() : undefined),
			newWorkingSet: inputPart.hasSessionWorkingSet,
		}, {
			label: 'existing.ts',
			editors: ['snapshot:/after/existing.ts'],
			newWorkingSet: false,
		});
	});

	test('leaves the new presentation when the registered source becomes ineligible', async () => {
		const { inputPart, container, setEnabled } = createWorkingSetInput();
		const changes = observableValue<readonly IEditSessionEntryDiff[] | undefined>('changes', [
			emptySessionEntryDiff(URI.file('/before.ts'), URI.file('/after.ts')),
		]);
		store.add(inputPart.registerSessionFileChanges(changes));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const states = [inputPart.hasSessionWorkingSet];
		changes.set(undefined, undefined);
		states.push(inputPart.hasSessionWorkingSet);
		assert.deepStrictEqual({ states, rows: container.querySelectorAll('.monaco-list-row').length }, { states: [true, false], rows: 0 });
	});

	test('hides files kept in the current session until they change again, and offers the registered Undo', async () => {
		const { inputPart, container, model, sessionResource, setEnabled } = createWorkingSetInput();
		const first = emptySessionEntryDiff(URI.file('/before/first.ts'), URI.file('/first.ts'));
		const second = emptySessionEntryDiff(URI.file('/before/second.ts'), URI.file('/second.ts'));
		const diffs = observableValue<readonly IEditSessionEntryDiff[]>('diffs', [first, second]);
		store.add(inputPart.registerSessionFileChanges(diffs, constObservable({ enabled: constObservable(true), undo: async () => true })));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const readRows = () => [...container.querySelectorAll('.monaco-list-row')].map(row => ({
			file: row.getAttribute('aria-label')?.split(',')[0],
			actions: [...row.querySelectorAll('.action-label')].map(action => action.getAttribute('aria-label')),
		}));
		const states = [readRows()];
		container.querySelector<HTMLElement>('.monaco-list-row .action-label[aria-label="Keep"]')!.click();
		states.push(readRows());
		model.sessionResource = URI.from({ scheme: sessionResource.scheme, path: '/other-session' });
		inputPart.renderChatEditingSessionState(null);
		states.push(readRows());
		model.sessionResource = sessionResource;
		inputPart.renderChatEditingSessionState(null);
		states.push(readRows());
		diffs.set([{ ...first, added: 2 }, second], undefined);
		states.push(readRows());

		const both = [{ file: '/first.ts', actions: ['Keep', 'Undo', 'Open Changes in Diff Editor'] }, { file: '/second.ts', actions: ['Keep', 'Undo', 'Open Changes in Diff Editor'] }];
		const secondOnly = [{ file: '/second.ts', actions: ['Keep', 'Undo', 'Open Changes in Diff Editor'] }];
		assert.deepStrictEqual(states, [both, secondOnly, both, secondOnly, both]);
	});

	test('keeps files with the session\'s Keep when it registers one, instead of hiding them in the workbench', async () => {
		const { inputPart, container, setEnabled } = createWorkingSetInput();
		const first = emptySessionEntryDiff(URI.file('/before/first.ts'), URI.file('/first.ts'));
		const second = emptySessionEntryDiff(URI.file('/before/second.ts'), URI.file('/second.ts'));
		const kept: string[] = [];
		const keepEnabled = observableValue('keepEnabled', true);
		store.add(inputPart.registerSessionFileChanges(constObservable([first, second]), undefined, constObservable({
			enabled: keepEnabled,
			keep: async diffs => {
				kept.push(...diffs.map(diff => diff.modifiedURI.path));
				return true;
			},
		})));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const readRows = () => [...container.querySelectorAll('.monaco-list-row')].map(row => ({
			file: row.getAttribute('aria-label')?.split(',')[0],
			keep: row.querySelector('.action-label[aria-label="Keep"]')?.getAttribute('aria-disabled') !== 'true',
		}));
		container.querySelector<HTMLElement>('.monaco-list-row .action-label[aria-label="Keep"]')!.click();
		// The session leaves kept files out of its changes, so the workbench doesn't hide them.
		const afterKeep = readRows();
		keepEnabled.set(false, undefined);
		// The rows show their menu's actions once it reports the change.
		await timeout(0);

		assert.deepStrictEqual({ kept, afterKeep, whileDisabled: readRows() }, {
			kept: ['/first.ts'],
			afterKeep: [{ file: '/first.ts', keep: true }, { file: '/second.ts', keep: true }],
			whileDisabled: [{ file: '/first.ts', keep: false }, { file: '/second.ts', keep: false }],
		});
	});

	for (const success of [false, true]) {
		test(`waits for the session's Keep result before announcing it (success: ${success})`, async () => {
			const { inputPart, container, setEnabled, signals } = createWorkingSetInput();
			const completion = new DeferredPromise<boolean>();
			store.add(inputPart.registerSessionFileChanges(constObservable([
				emptySessionEntryDiff(URI.file('/before/first.ts'), URI.file('/first.ts')),
			]), undefined, constObservable({
				enabled: constObservable(true),
				keep: () => completion.p,
			})));
			await setEnabled(true);
			inputPart.renderChatEditingSessionState(null);
			container.querySelector<HTMLElement>('.action-label[aria-label="Keep"]')!.click();
			const pending = [...signals];

			await completion.complete(success);
			await timeout(0);

			assert.deepStrictEqual({ pending, completed: signals }, {
				pending: [],
				completed: success ? ['Edits Kept'] : [],
			});
		});
	}

	for (const isSessionsWindow of [false, true]) {
		test(`preserves legacy disclosure state without an editing session (Agents window: ${isSessionsWindow})`, () => {
			const { inputPart, model, legacyCollapsed } = createWorkingSetInput(isSessionsWindow);
			inputPart.setWorkingSetCollapsed(false);
			inputPart.renderChatEditingSessionState(null);
			model.sessionResource = URI.parse('copilot-cloud-agent:/other');
			inputPart.renderChatEditingSessionState(null);
			assert.strictEqual(legacyCollapsed.get(), false);
		});
	}

	test('starts each session\'s working set collapsed, like the editing session\'s', async () => {
		const { inputPart, container, model, setEnabled } = createWorkingSetInput();
		store.add(inputPart.registerSessionFileChanges(constObservable([emptySessionEntryDiff(URI.file('/before.ts'), URI.file('/after.ts'))])));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const heading = () => container.querySelector<HTMLElement>('.chat-session-working-set .monaco-button')!;
		const states = [heading().getAttribute('aria-expanded')];
		heading().click();
		states.push(heading().getAttribute('aria-expanded'));
		inputPart.renderChatEditingSessionState(null);
		states.push(heading().getAttribute('aria-expanded'));
		model.sessionResource = URI.parse('copilot-cloud-agent:/other');
		inputPart.renderChatEditingSessionState(null);
		states.push(heading().getAttribute('aria-expanded'));
		// Expanded while the session stays the same, collapsed again in another session.
		assert.deepStrictEqual(states, ['false', 'true', 'true', 'false']);
	});

	test('disposing an old source does not remove the current session changes', async () => {
		const { inputPart, container, setEnabled } = createWorkingSetInput();
		const oldSource = store.add(inputPart.registerSessionFileChanges(constObservable([emptySessionEntryDiff(URI.file('/old-before.ts'), URI.file('/old.ts'))])));
		await setEnabled(true);
		inputPart.renderChatEditingSessionState(null);
		const currentSource = store.add(inputPart.registerSessionFileChanges(constObservable([emptySessionEntryDiff(URI.file('/new-before.ts'), URI.file('/new.ts'))])));
		oldSource.dispose();
		const currentFile = container.querySelector('.monaco-list-row')?.getAttribute('aria-label');
		currentSource.dispose();
		assert.deepStrictEqual({ currentFile, visibleAfterDispose: container.style.display !== 'none' }, { currentFile: '/new.ts, 0 lines added, 0 lines removed', visibleAfterDispose: false });
	});

	test('session-cost listener updates the usage widget without another turn and detaches on chat switches', () => {
		const first = store.add(new MockChatModel(URI.parse('test:/first')));
		const peer = store.add(new MockChatModel(URI.parse('test:/peer')));
		const widget = { viewModel: { model: first } };
		const costs: number[] = [];
		const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			_contextUsageDisposables: store.add(new MutableDisposable()),
			_widget: widget,
			contextUsageWidget: {
				update: () => { },
				updateSessionCost: (credits: number) => costs.push(credits),
			},
			languageModelsService: { onDidChangeLanguageModels: Event.None },
		}) as { updateContextUsageWidget(): void };

		inputPart.updateContextUsageWidget();
		first.setSessionCost({ credits: 0.6, status: 'complete' });
		widget.viewModel.model = peer;
		inputPart.updateContextUsageWidget();
		first.setSessionCost({ credits: 1.2, status: 'complete' });
		peer.setSessionCost({ credits: 0.25, status: 'partial' });
		assert.deepStrictEqual(costs, [0.6, 0.25]);
	});

	test('renders contributed attachment widgets for the session of the input model that holds the attachments, else the widget session', () => {
		const restoredSession = URI.parse('remote-remote.example__1-copilotcli:/restored');
		const chip = createChatReferenceVariableEntry(URI.parse('ahp-chat://default/c2Vzc2lvbg'), undefined, 'Chat');
		const createdFor: (string | undefined)[] = [];
		// While setInputModel restores the incoming session's attachments, the
		// widget's view model is still absent (first load) or the outgoing session.
		const render = (inputModelSession: URI | undefined, viewModelSession: URI | undefined) => {
			const attachedContextDisposables = store.add(new MutableDisposable());
			const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
				attachedContextContainer: dom.$('div'),
				attachmentsContainer: dom.$('div'),
				attachedContextDisposables,
				attachedContextElements: new Map(),
				_attachmentModel: { attachments: [chip] },
				configurationService: { getValue: () => false },
				options: {},
				_currentLanguageModel: observableValue('model', undefined),
				_indexOfLastAttachedContextDeletedWithKeyboard: -1,
				_indexOfLastOpenedContext: -1,
				_inputModelSessionResource: inputModelSession,
				_widget: viewModelSession && { viewModel: { sessionResource: viewModelSession } },
				_chatAttachmentWidgetRegistry: {
					createWidget: (_attachment, _options, _container, sessionResource): IChatAttachmentWidgetInstance => {
						createdFor.push(sessionResource?.toString());
						return { element: dom.$('div'), onDidDelete: Event.None, onDidOpen: Event.None, dispose: () => { } };
					},
				} satisfies Pick<IChatAttachmentWidgetRegistry, 'createWidget'>,
			}) as ChatInputPart;
			inputPart.renderAttachedContext();
			attachedContextDisposables.dispose();
		};

		const editedRequestSession = URI.parse('agent-host-copilotcli:/edited');
		render(restoredSession, undefined);
		render(restoredSession, URI.parse('agent-host-copilotcli:/outgoing'));
		// The inline request-edit input part never binds an input model.
		render(undefined, editedRequestSession);

		assert.deepStrictEqual(createdFor, [restoredSession.toString(), restoredSession.toString(), editedRequestSession.toString()]);
	});

	test('image actions use the entry-owned editor without requiring a screenshot service', async () => {
		const results: { hasMarkUp: boolean; edited: boolean }[] = [];
		for (const editing of [false, true]) {
			const attachment: IImageVariableEntry = { id: 'image', name: 'image.png', kind: 'image', value: new Uint8Array() };
			const attachmentModel = upcastPartial<ChatAttachmentModel>({ attachments: [attachment] });
			let edited = false;
			const imageEditor: IChatImageAttachmentEditor | undefined = editing ? {
				edit: async (model, entry) => { edited = model === attachmentModel && entry === attachment; },
				createMarkUp: () => assert.fail('The input action must not open carousel markup'),
			} : undefined;
			const instantiationService = store.add(new TestInstantiationService());
			const createInstance = sinon.stub(instantiationService, 'createInstance').returns(upcastPartial<ImageAttachmentWidget>({}));
			store.add(toDisposable(() => createInstance.restore()));
			const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
				_currentLanguageModel: constObservable(undefined),
				_attachmentModel: attachmentModel,
				_chatAttachmentWidgetRegistry: Object.assign(new ChatAttachmentWidgetRegistry(), { imageEditor }),
				instantiationService,
			}) as ChatInputPart;
			inputPart.createAttachmentWidget(attachment, dom.$('div'), { shouldFocusClearButton: false, supportsDeletion: true });
			const options = createInstance.firstCall.args[4] as ConstructorParameters<typeof ImageAttachmentWidget>[3];
			await options.markUp?.();
			results.push({ hasMarkUp: !!options.markUp, edited });
		}
		assert.deepStrictEqual(results, [{ hasMarkUp: false, edited: false }, { hasMarkUp: true, edited: true }]);
	});

	for (const { name, options, padding, minimumLines } of [
		{ name: 'default', options: {}, padding: { top: 12, bottom: 12 }, minimumLines: 1 },
		{ name: 'compact', options: { renderStyle: 'compact' }, padding: { top: 2, bottom: 2 }, minimumLines: 1 },
		{ name: 'Sessions', options: { isSessionsWindow: true, inputEditorMinLines: 2, inputEditorPadding: { top: 4, bottom: 4 } }, padding: { top: 4, bottom: 4 }, minimumLines: 2 },
		{ name: 'mobile overrides', options: { isSessionsWindow: true, inputEditorOptions: { fontSize: 16, lineHeight: 24 }, inputEditorMinLines: 2, inputEditorPadding: { top: 4, bottom: 4 } }, padding: { top: 4, bottom: 4 }, minimumLines: 2 },
	] satisfies { name: string; options: Partial<IChatInputPartOptions>; padding: { top: number; bottom: number }; minimumLines: number }[]) {
		for (const maxHeight of [undefined, 1]) {
			test(`respects chat or presentation metrics and preserves usable input height (${name}, max height ${maxHeight})`, async () => {
				const configurationService = new TestConfigurationService({ 'chat.fontSize': 24 });
				store.add(configurationService.onDidChangeConfigurationEmitter);
				const chatLayoutService = store.add(new ChatLayoutService(configurationService));
				const container = dom.append(mainWindow.document.body, dom.$('div'));
				store.add(toDisposable(() => container.remove()));
				const instantiationService = createCodeEditorServices(store);
				const editor = store.add(instantiationService.createInstance(CodeEditorWidget, container, {
					...getSimpleEditorOptions(configurationService),
					padding,
				}, { contributions: [], isSimpleWidget: true }));
				editor.setModel(store.add(createTextModel('')));

				const inputPart: Pick<ChatInputPart, 'layout'> & { bindInputEditorFontSize(): IDisposable } = Object.assign(Object.create(ChatInputPart.prototype), {
					options,
					chatLayoutService,
					_inputEditor: editor,
					followupsContainer: dom.$('div'),
					inputEditorMaxHeight: options.renderStyle === 'compact' ? 250 / 3 : 250,
					inputEditorTrailingSpace: 0,
					_maxHeight: maxHeight,
					height: constObservable(0),
					getLayoutData: () => ({
						inputPartHorizontalPadding: 0, inputPartHorizontalPaddingInside: 0,
						editorBorder: 0, toolbarsWidth: 0, sideToolbarWidth: 0,
					}),
				});
				const binding = store.add(inputPart.bindInputEditorFontSize());
				const setConfiguration = async (key: string, value: number | undefined) => {
					await configurationService.setUserConfiguration(key, value);
					configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
						affectsConfiguration: setting => setting === key,
					}));
				};
				const getState = () => {
					inputPart.layout(400);
					return {
						fontSize: editor.getOption(EditorOption.fontSize),
						lineHeight: editor.getOption(EditorOption.lineHeight),
						height: editor.getLayoutInfo().height,
					};
				};

				const states = [getState()];
				for (const fontSize of [18, 100, 10, 6, undefined]) {
					await setConfiguration('chat.fontSize', fontSize);
					states.push(getState());
				}
				await setConfiguration('chat.editor.fontSize', 40);
				await setConfiguration('editor.fontSize', 30);
				states.push(getState());
				binding.dispose();
				await setConfiguration('chat.fontSize', 24);
				states.push(getState());

				assert.deepStrictEqual(states, [
					{ fontSize: 24, lineHeight: 36 },
					{ fontSize: 18, lineHeight: 27 },
					{ fontSize: 100, lineHeight: 150 },
					{ fontSize: 10, lineHeight: 20 },
					{ fontSize: 6, lineHeight: 20 },
					{ fontSize: 13, lineHeight: 20 },
					{ fontSize: 13, lineHeight: 20 },
					{ fontSize: 13, lineHeight: 20 },
				].map(state => options.inputEditorOptions ?? state).map(state => ({ ...state, height: state.lineHeight * minimumLines + padding.top + padding.bottom })));
			});
		}
	}

	test('uses the Sessions content gutter for composer layout', () => {
		const followupsContainer = dom.$('div');
		const editorLayouts: { width: number; height: number }[] = [];
		const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			options: { isSessionsWindow: true },
			inputContainer: dom.$('div'),
			followupsContainer,
			_inputEditor: {
				getScrollWidth: () => 100,
				getContentHeight: () => 20,
				getOption: () => 20,
				layout: (dimension: { width: number; height: number }) => editorLayouts.push(dimension),
			},
			inputEditorMaxHeight: 250,
			inputEditorTrailingSpace: 0,
			ignoreInputEditorContentSizeChanges: false,
		}) as ChatInputPart;

		inputPart.layout(800);

		assert.deepStrictEqual({
			followupsWidth: followupsContainer.style.width,
			editorLayouts,
		}, {
			followupsWidth: '752px',
			editorLayouts: [{ width: 740, height: 20 }],
		});
	});

	test('lays the input editor out one line tall while single-line, whatever its content and minimum lines', () => {
		const editorLayouts: number[] = [];
		let contentHeight = 120;
		const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			options: { isSessionsWindow: true },
			inputContainer: dom.$('div'),
			followupsContainer: dom.$('div'),
			_inputEditor: {
				getScrollWidth: () => 100,
				getContentHeight: () => contentHeight,
				layout: (dimension: { width: number; height: number }) => editorLayouts.push(dimension.height),
			},
			inputEditorMaxHeight: 250,
			inputEditorTrailingSpace: 0,
			ignoreInputEditorContentSizeChanges: false,
			height: observableValue('height', 0),
		}) as ChatInputPart;
		// Getters on the part, computed from the input font size
		Object.defineProperty(inputPart, 'inputEditorMinHeight', { value: 52 });
		Object.defineProperty(inputPart, 'singleLineInputEditorHeight', { value: 32 });

		inputPart.layout(800);
		inputPart.setSingleLine(true);
		contentHeight = 400;
		inputPart.layout(800);
		inputPart.setSingleLine(false);

		assert.deepStrictEqual(editorLayouts, [120, 32, 250]);
	});

	test('working borders rotate fixed gradients inside masks at any input aspect ratio', async () => {
		const host = mainWindow.document.body.appendChild(dom.$('.monaco-workbench'));
		host.style.cssText = '--vscode-strokeThickness: 1px; --vscode-cornerRadius-large: 8px;';
		store.add(toDisposable(() => host.remove()));
		const session = dom.append(host, dom.$('.interactive-session'));
		const inputPart = dom.append(session, dom.$('.interactive-input-part'));
		const input = dom.append(inputPart, dom.$('.chat-input-container.working'));
		const beam = dom.append(input, dom.$('.chat-input-working-border'));
		const glow = dom.append(input, dom.$('.chat-input-working-border.chat-input-working-border-glow'));
		await retry(async () => assert.strictEqual(mainWindow.getComputedStyle(beam).position, 'absolute'), 10, 100);
		const geometry = [];
		for (const [width, height] of [[400, 80], [200, 300], [333.33, 97.25]]) {
			input.style.width = `${width}px`;
			input.style.height = `${height}px`;
			geometry.push(...[beam, glow].map(border => {
				const bounds = border.getBoundingClientRect();
				const style = mainWindow.getComputedStyle(border, '::before');
				// Allow 1/64px layout rounding plus computed-style serialization.
				return {
					coversCorners: Math.abs(parseFloat(style.width) - Math.hypot(bounds.width, bounds.height)) < 0.02,
					animation: style.animationName,
					timing: style.animationTimingFunction,
				};
			}));
		}
		const animations = input.getAnimations({ subtree: true }).filter(animation => animation instanceof mainWindow.CSSAnimation);
		const keyframes = animations.map(animation => animation.effect instanceof mainWindow.KeyframeEffect
			? animation.effect.getKeyframes().map(frame => frame.transform)
			: []);
		const reduced = mainWindow.matchMedia('(prefers-reduced-motion: reduce)').matches;
		input.classList.remove('working');

		assert.deepStrictEqual({
			geometry,
			keyframes,
			idleAnimations: input.getAnimations({ subtree: true }).filter(animation => animation instanceof mainWindow.CSSAnimation).length,
		}, {
			geometry: Array.from({ length: 6 }, () => ({
				coversCorners: true, animation: reduced ? 'none' : 'chat-input-working-border-spin', timing: reduced ? 'ease' : 'linear',
			})),
			keyframes: reduced ? [] : Array.from({ length: 2 }, () => ['translate(-50%, -50%) rotate(0deg)', 'translate(-50%, -50%) rotate(360deg)']),
			idleAnimations: 0,
		});
	});

	test('decorative input borders do not increase ancestor scroll overflow', async () => {
		const snapshots = [];
		for (const compact of [false, true]) {
			for (const working of [false, true]) {
				const host = mainWindow.document.body.appendChild(dom.$('.monaco-workbench'));
				host.style.cssText = 'position: relative; width: 500px; height: 100px; overflow: hidden; --vscode-strokeThickness: 1px;';
				store.add(toDisposable(() => host.remove()));
				const session = dom.append(host, dom.$('.interactive-session'));
				const inputPart = dom.append(session, dom.$('.interactive-input-part'));
				inputPart.classList.toggle('compact', compact);
				const input = dom.append(inputPart, dom.$('.chat-input-container'));
				input.classList.toggle('working', working);
				input.style.cssText = 'width: 400px; height: 40px;';
				await retry(async () => assert.strictEqual(mainWindow.getComputedStyle(input).position, 'relative'), 10, 100);
				const before = { width: host.scrollWidth, height: host.scrollHeight };
				dom.append(input, dom.$('.chat-input-working-border'));
				dom.append(input, dom.$('.chat-input-working-border.chat-input-working-border-glow'));
				snapshots.push({
					compact,
					working,
					widthIncrease: host.scrollWidth - before.width,
					heightIncrease: host.scrollHeight - before.height,
				});
			}
		}
		assert.deepStrictEqual(snapshots, [
			{ compact: false, working: false, widthIncrease: 0, heightIncrease: 0 },
			{ compact: false, working: true, widthIncrease: 0, heightIncrease: 0 },
			{ compact: true, working: false, widthIncrease: 0, heightIncrease: 0 },
			{ compact: true, working: true, widthIncrease: 0, heightIncrease: 0 },
		]);
	});

	test('routes model commands to a host-owned model selection and lets the host gate and add sendable content', () => {
		const calls: string[] = [];
		const canSubmit = observableValue('canSubmit', true);
		const hasContent = observableValue('hasContent', false);
		let text = 'Build it';
		const instantiationService = workbenchInstantiationService(undefined, store);
		const contextKeyService = store.add(instantiationService.createInstance(ContextKeyService));
		const sendableKey = ChatContextKeys.inputHasSendableContent.bindTo(contextKeyService);
		const inputPart = Object.assign(Object.create(ChatInputPart.prototype), {
			options: {
				hostSubmit: { canSubmit, hasContent },
				hostModelSelection: {
					state: constObservable({ models: [], currentModel: undefined }),
					openPicker: () => calls.push('open'),
					selectModel: () => true,
					switchToNextModel: () => calls.push('next'),
					switchToNextPinnedModel: () => calls.push('nextPinned'),
					switchModel: (model: { id: string }) => calls.push(`switch:${model.id}`),
				},
			},
			_inputEditor: { getModel: () => ({ getValue: () => text }) },
			_attachmentModel: { attachments: [] },
			inputEditorHasText: ChatContextKeys.inputHasText.bindTo(contextKeyService),
			inputEditorHasSendableContent: sendableKey,
			// The input's own pool is empty; with a host selection it must not block sending.
			hasNoAvailableModel: () => true,
		}) as ChatInputPart;
		const sendable = () => {
			Reflect.get(ChatInputPart.prototype, '_updateInputContentContextKeys').call(inputPart);
			return sendableKey.get();
		};

		inputPart.openModelPicker();
		inputPart.switchToNextModel();
		inputPart.switchToNextPinnedModel();
		inputPart.switchModel({ vendor: 'copilot', id: 'gpt', family: 'gpt' });
		const withText = sendable();
		text = '';
		const empty = sendable();
		hasContent.set(true, undefined);
		const onlyHostContent = sendable();
		canSubmit.set(false, undefined);
		const blockedByHost = sendable();

		assert.deepStrictEqual({ calls, withText, empty, onlyHostContent, blockedByHost }, {
			calls: ['open', 'next', 'nextPinned', 'switch:gpt'],
			withText: true,
			empty: false,
			onlyHostContent: true,
			blockedByHost: false,
		});
	});
});
