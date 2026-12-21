/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, EventType, isHTMLElement } from '../../../../../../../base/browser/dom.js';
import { Action } from '../../../../../../../base/common/actions.js';
import { timeout } from '../../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../../../base/common/observable.js';
// eslint-disable-next-line local/code-no-deep-import-of-internal
import { BaseObservable } from '../../../../../../../base/common/observableInternal/observables/baseObservable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../../base/test/common/virtualScheduling/index.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { TestMenuService, workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { IChatWidget, IChatWidgetService } from '../../../../browser/chat.js';
import { ChatSubagentContentPart } from '../../../../browser/widget/chatContentParts/chatSubagentContentPart.js';
import { IChatHookPart, IChatMarkdownContent, IChatSubagentToolInvocationData, IChatToolInvocation, IChatToolInvocationSerialized, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { IChatContentPartRenderContext, InlineTextModelCollection } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { IChatResponseViewModel, IChatViewModel } from '../../../../common/model/chatViewModel.js';
import { ChatRequestModel, ChatResponseModelChangeReason } from '../../../../common/model/chatModel.js';
import { ChatToolInvocation } from '../../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { IChatMarkdownAnchorService } from '../../../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { IMarkdownRenderer, IMarkdownRendererService, MarkdownRendererService } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IRenderedMarkdown, MarkdownRenderOptions } from '../../../../../../../base/browser/markdownRenderer.js';
import { IMarkdownString, isMarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { EditorPool, DiffEditorPool } from '../../../../browser/widget/chatContentParts/chatContentCodePools.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AccessibilityWorkbenchSettingId } from '../../../../../accessibility/browser/accessibilityConfiguration.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { RunSubagentTool } from '../../../../common/tools/builtinTools/runSubagentTool.js';
import { CollapsibleListPool } from '../../../../browser/widget/chatContentParts/chatReferencesContentPart.js';
import { ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../../common/languageModels.js';
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IActionViewItemFactory, IActionViewItemService } from '../../../../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuActionOptions, IMenuService, MenuId, MenuItemAction } from '../../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { CommandsRegistry, ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, CHAT_SUBAGENT_RESOURCE_QUERY_PARAM, ChatConfiguration, ChatProgressAnimation, ChatProgressVerbosity, ThinkingDisplayMode } from '../../../../common/constants.js';
import { getChatProgressPresentationPolicy } from '../../../../browser/widget/chatContentParts/chatProgressPresentation.js';
import { formatCompactSubagentDuration, getSubagentEditorResource, IOpenSubagentChatContext, OpenSubagentChatActionViewItem, shouldAnimateSubagentToolTransition } from '../../../../browser/widget/chatContentParts/chatSubagentOpenChat.js';
import { FusionPhasePillActionViewItem, ISubagentPhaseContext } from '../../../../browser/widget/chatContentParts/fusionPhasePillActionViewItem.js';
import { ACTIVE_GROUP, SIDE_GROUP } from '../../../../../../services/editor/common/editorService.js';
import { ActionBar } from '../../../../../../../base/browser/ui/actionbar/actionbar.js';
import { IOpenerService, OpenOptions } from '../../../../../../../platform/opener/common/opener.js';
import { IChatPetService } from '../../../../browser/chatPetService.js';
import { ITextEditorOptions } from '../../../../../../../platform/editor/common/editor.js';

function getPillButton(container: Element): HTMLElement {
	const button = container.querySelector<HTMLElement>('.chat-subagent-pill-content');
	assert.ok(button);
	return button;
}

class TestOpenSubagentChatActionViewItem extends OpenSubagentChatActionViewItem {
	get tooltip(): string | undefined {
		return this.getTooltip();
	}
}

class TestFusionPhasePillActionViewItem extends FusionPhasePillActionViewItem {
	get tooltip(): string {
		return this.getTooltip();
	}
}

class TestActionViewItemService implements IActionViewItemService {
	declare _serviceBrand: undefined;
	private readonly _onDidChange = new Emitter<MenuId>();
	readonly onDidChange = this._onDidChange.event;
	private _providerAvailable = true;
	actionViewItemFactory: IActionViewItemFactory | undefined;

	get hasChangeListeners(): boolean {
		return this._onDidChange.hasListeners();
	}

	setProviderAvailable(available: boolean): void {
		this._providerAvailable = available;
	}

	fireDidChange(menuId: MenuId): void {
		this._onDidChange.fire(menuId);
	}

	register(_menu: MenuId, _commandId: string | MenuId, _provider: IActionViewItemFactory): { dispose(): void } {
		return { dispose: () => { } };
	}

	lookUp(menu: MenuId, commandId: string | MenuId): IActionViewItemFactory | undefined {
		if (!this._providerAvailable || menu !== MenuId.ChatSubagentContent || commandId !== CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID) {
			return undefined;
		}
		return this.actionViewItemFactory ?? ((action, options, service) => service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, false));
	}
}

class TestSubagentMenuService extends TestMenuService {
	createMenuCalls = 0;
	getMenuActionsCalls = 0;

	constructor(private readonly openChatAction: MenuItemAction) {
		super();
	}

	override createMenu(id: MenuId, contextKeyService: IContextKeyService) {
		this.createMenuCalls++;
		return super.createMenu(id, contextKeyService);
	}

	override getMenuActions(id: MenuId, contextKeyService: IContextKeyService, options?: IMenuActionOptions): ReturnType<IMenuService['getMenuActions']> {
		this.getMenuActionsCalls++;
		if (id === MenuId.ChatSubagentContent) {
			return [['navigation', [this.openChatAction]]];
		}
		return super.getMenuActions(id, contextKeyService, options);
	}
}

suite('ChatSubagentContentPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type ToolInvocationParameters = IChatToolInvocation.State extends { parameters: infer P } ? P : never;

	let disposables: DisposableStore;
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;
	let mockMarkdownRenderer: IMarkdownRenderer;
	let mockAnchorService: IChatMarkdownAnchorService;
	let mockHoverService: IHoverService;
	let mockListPool: CollapsibleListPool;
	let mockEditorPool: EditorPool;
	let announcedToolProgressKeys: Set<string>;
	let actionViewItemService: TestActionViewItemService;
	let menuService: TestSubagentMenuService;
	let markdownRenderCount: number;

	function createMockRenderContext(isComplete: boolean = false, sessionResource: URI = URI.parse('chat-session://test/session1')): IChatContentPartRenderContext {
		const mockElement: Partial<IChatResponseViewModel> = {
			isComplete,
			id: 'test-response-id',
			sessionResource,
			get model() { return {} as IChatResponseViewModel['model']; }
		};

		return {
			element: mockElement as IChatResponseViewModel,
			inlineTextModels: {} as InlineTextModelCollection,
			elementIndex: 0,
			container: mainWindow.document.createElement('div'),
			content: [],
			contentIndex: 0,
			editorPool: mockEditorPool,
			codeBlockStartIndex: 0,
			treeStartIndex: 0,
			diffEditorPool: {} as DiffEditorPool,
			currentWidth: observableValue('currentWidth', 500),
			onDidChangeVisibility: Event.None
		};
	}

	function createState(stateType: IChatToolInvocation.StateKind, parameters?: ToolInvocationParameters): IChatToolInvocation.State {
		switch (stateType) {
			case IChatToolInvocation.StateKind.Streaming:
				return {
					type: IChatToolInvocation.StateKind.Streaming,
					partialInput: observableValue('partialInput', {}),
					streamingMessage: observableValue('streamingMessage', undefined)
				};
			case IChatToolInvocation.StateKind.Completed:
				return {
					type: IChatToolInvocation.StateKind.Completed,
					parameters,
					confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
					resultDetails: undefined,
					postConfirmed: undefined,
					contentForModel: [{ kind: 'text', value: 'test result' }]
				};
			case IChatToolInvocation.StateKind.Executing:
				return {
					type: IChatToolInvocation.StateKind.Executing,
					parameters,
					confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
					progress: observableValue('progress', { message: undefined, progress: undefined })
				};
			case IChatToolInvocation.StateKind.WaitingForAuthentication:
				return {
					type: IChatToolInvocation.StateKind.WaitingForAuthentication,
					parameters,
					confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
					server: {
						id: 'server',
						name: 'MCP server',
						resource: 'https://mcp.example.com',
					},
					cancel: () => { },
				};
			case IChatToolInvocation.StateKind.WaitingForConfirmation:
				return {
					type: IChatToolInvocation.StateKind.WaitingForConfirmation,
					parameters,
					confirmationMessages: {
						title: 'Confirm action',
						message: 'Are you sure you want to proceed?'
					},
					confirm: () => { }
				};
			case IChatToolInvocation.StateKind.WaitingForPostApproval:
				return {
					type: IChatToolInvocation.StateKind.WaitingForPostApproval,
					parameters,
					confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
					resultDetails: undefined,
					contentForModel: [{ kind: 'text', value: 'test result' }],
					confirm: () => { }
				};
			case IChatToolInvocation.StateKind.Cancelled:
				return {
					type: IChatToolInvocation.StateKind.Cancelled,
					parameters,
					reason: ToolConfirmKind.Denied
				};
		}
	}

	function createMockToolInvocation(options: {
		toolId?: string;
		toolCallId?: string;
		subAgentInvocationId?: string;
		toolSpecificData?: IChatSubagentToolInvocationData;
		stateType?: IChatToolInvocation.StateKind;
		parameters?: ToolInvocationParameters;
		invocationMessage?: string;
	} = {}): IChatToolInvocation {
		const stateType = options.stateType ?? IChatToolInvocation.StateKind.Streaming;
		const stateValue = createState(stateType, options.parameters);
		const toolCallId = options.toolCallId ?? 'tool-call-' + Math.random().toString(36).substring(7);
		const toolSpecificData = options.toolSpecificData ?? (!options.toolId || options.toolId === RunSubagentTool.Id ? {
			kind: 'subagent',
			description: 'Test subagent description',
			agentName: 'TestAgent',
			prompt: 'Test prompt',
		} satisfies IChatSubagentToolInvocationData : undefined);

		const toolInvocation: IChatToolInvocation = {
			presentation: undefined,
			toolSpecificData,
			originMessage: undefined,
			invocationMessage: options.invocationMessage ?? 'Running subagent',
			pastTenseMessage: undefined,
			source: ToolDataSource.Internal,
			toolId: options.toolId ?? RunSubagentTool.Id,
			toolCallId: toolCallId,
			subAgentInvocationId: options.subAgentInvocationId,
			state: observableValue('state', stateValue),
			toolSpecificDataKind: observableValue('test', toolSpecificData?.kind),
			isAttachedToThinking: false,
			kind: 'toolInvocation',
			toJSON: () => createMockSerializedToolInvocation({
				toolId: options.toolId ?? RunSubagentTool.Id,
				subAgentInvocationId: options.subAgentInvocationId,
				toolSpecificData: options.toolSpecificData,
				isComplete: stateType === IChatToolInvocation.StateKind.Completed
			})
		};

		return toolInvocation;
	}

	function createMockSerializedToolInvocation(options: {
		toolId?: string;
		subAgentInvocationId?: string;
		toolSpecificData?: IChatSubagentToolInvocationData;
		isComplete?: boolean;
	} = {}): IChatToolInvocationSerialized {
		return {
			presentation: undefined,
			toolSpecificData: options.toolSpecificData ?? (!options.toolId || options.toolId === RunSubagentTool.Id ? {
				kind: 'subagent',
				description: 'Test subagent description',
				agentName: 'TestAgent',
				prompt: 'Test prompt',
				result: 'Test result text'
			} : undefined),
			originMessage: undefined,
			invocationMessage: 'Running subagent',
			pastTenseMessage: undefined,
			resultDetails: undefined,
			isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
			isComplete: options.isComplete ?? true,
			toolCallId: options.subAgentInvocationId ?? 'test-tool-call-id',
			toolId: options.toolId ?? RunSubagentTool.Id,
			source: ToolDataSource.Internal,
			subAgentInvocationId: options.subAgentInvocationId,
			kind: 'toolInvocationSerialized'
		};
	}

	setup(() => {
		disposables = store.add(new DisposableStore());
		instantiationService = workbenchInstantiationService(undefined, store);
		markdownRenderCount = 0;

		// Create a mock markdown renderer
		mockMarkdownRenderer = {
			render: (_markdown: IMarkdownString, _options?: MarkdownRenderOptions, outElement?: HTMLElement): IRenderedMarkdown => {
				markdownRenderCount++;
				const element = outElement ?? mainWindow.document.createElement('div');
				const content = typeof _markdown === 'string' ? _markdown : (_markdown.value ?? '');
				element.textContent = content;
				return {
					element,
					dispose: () => { }
				};
			}
		};

		// Mock the anchor service
		mockAnchorService = {
			_serviceBrand: undefined,
			register: () => ({ dispose: () => { } }),
			lastFocusedAnchor: undefined
		};
		instantiationService.stub(IChatMarkdownAnchorService, mockAnchorService);

		// Mock hover service
		mockHoverService = {
			_serviceBrand: undefined,
			getStickyHover: () => undefined,
			showDelayedHover: () => undefined,
			setupDelayedHover: () => ({ dispose: () => { } }),
			setupDelayedHoverAtMouse: () => ({ dispose: () => { } }),
			showInstantHover: () => undefined,
			hideHover: () => { },
			showAndFocusLastHover: () => { },
			setupManagedHover: () => ({ dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } }),
			showManagedHover: () => { }
		};
		instantiationService.stub(IHoverService, mockHoverService);
		instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
			override isMotionReduced(): boolean { return false; }
		}());
		actionViewItemService = new TestActionViewItemService();
		instantiationService.stub(IActionViewItemService, actionViewItemService);
		instantiationService.stub(ILanguageModelsService, {
			lookupLanguageModel: () => undefined,
			getLanguageModelIds: () => [],
			onDidChangeLanguageModels: Event.None,
			onDidChangeLanguageModelVendors: Event.None,
		});
		menuService = new TestSubagentMenuService(new MenuItemAction(
			{ id: CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, title: 'Open Subagent' },
			undefined,
			{ shouldForwardArgs: true },
			undefined,
			undefined,
			instantiationService.get(IContextKeyService),
			instantiationService.get(ICommandService),
		));
		instantiationService.stub(IMenuService, menuService);
		(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(ChatConfiguration.SubagentsShowCreditUsage, true);

		// Mock list pool and editor pool
		mockListPool = {} as CollapsibleListPool;
		mockEditorPool = {} as EditorPool;
		announcedToolProgressKeys = new Set();
	});

	teardown(() => {
		disposables.dispose();
	});

	function createPart(
		toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		context: IChatContentPartRenderContext,
		idOverride?: string
	): ChatSubagentContentPart {
		const part = store.add(instantiationService.createInstance(
			ChatSubagentContentPart,
			idOverride ?? toolInvocation.subAgentInvocationId ?? toolInvocation.toolCallId,
			toolInvocation,
			context,
			mockMarkdownRenderer,
			mockListPool,
			mockEditorPool,
			() => 500,
			announcedToolProgressKeys
		));

		mainWindow.document.body.appendChild(part.domNode);
		disposables.add({ dispose: () => part.domNode.remove() });

		return part;
	}

	function getSubagentPill(part: ChatSubagentContentPart): HTMLElement | undefined {
		const button = part.domNode.querySelector('.chat-subagent-pill-widget');
		return isHTMLElement(button) ? button : undefined;
	}

	function getWrapperElement(part: ChatSubagentContentPart): HTMLElement | undefined {
		const wrapper = part.domNode.querySelector('.chat-thinking-collapsible');
		return isHTMLElement(wrapper) ? wrapper : undefined;
	}

	function getOpenChatContext(part: ChatSubagentContentPart): IOpenSubagentChatContext | undefined {
		return (part as unknown as { _openChatToolbar?: { toolbar?: { actionBar?: { context?: IOpenSubagentChatContext } } } })._openChatToolbar?.toolbar?.actionBar?.context;
	}

	suite('Basic rendering', () => {
		for (const restored of [false, true]) {
			test(`shows a failed subagent without putting its diagnostics in the pill (restored=${restored})`, async () => {
				const invocation = new ChatToolInvocation({
					toolSpecificData: { kind: 'subagent', description: 'Design review', chatResource: 'ahp-chat:/review', isActive: false },
				}, { id: 'task', displayName: 'Task', modelDescription: 'Review', source: ToolDataSource.Internal }, 'failed-review', undefined, {});
				await invocation.didExecuteTool({ content: [], toolResultError: 'Full provider diagnostics belong in the child chat' });
				const part = createPart(restored ? invocation.toJSON() : invocation, createMockRenderContext());
				const pill = getSubagentPill(part);
				assert.ok(pill);

				assert.deepStrictEqual({
					failed: pill.classList.contains('chat-subagent-failed'),
					label: pill.querySelector('.chat-subagent-pill-failure:not(.hidden)')?.textContent,
					errorIcon: !!pill.querySelector('.codicon-error'),
					accessibleFailure: getPillButton(pill).getAttribute('aria-label')?.includes('Subagent failed'),
					exposedDiagnostics: pill.textContent?.includes('Full provider diagnostics'),
				}, {
					failed: true, label: 'Failed', errorIcon: true, accessibleFailure: true, exposedDiagnostics: false,
				});
			});
		}

		test('child recovery clears the failure indicator despite the original task error', async () => {
			const invocation = new ChatToolInvocation({
				toolSpecificData: { kind: 'subagent', description: 'Design review', chatResource: 'ahp-chat:/review', isActive: false, isError: true },
			}, { id: 'task', displayName: 'Task', modelDescription: 'Review', source: ToolDataSource.Internal }, 'failed-review', undefined, {});
			await invocation.didExecuteTool({ content: [], toolResultError: 'The original task failed' });
			const part = createPart(invocation, createMockRenderContext());
			const pill = getSubagentPill(part);
			assert.ok(pill);
			const snapshot = () => ({
				failed: pill.classList.contains('chat-subagent-failed'),
				running: pill.classList.contains('chat-subagent-running'),
				failureHidden: pill.querySelector('.chat-subagent-pill-failure')?.classList.contains('hidden'),
				accessibleFailure: getPillButton(pill).getAttribute('aria-label')?.includes('Subagent failed'),
			});
			const failed = snapshot();
			invocation.toolSpecificData = { kind: 'subagent', description: 'Design review', chatResource: 'ahp-chat:/review', isActive: true, isError: false };
			invocation.notifyToolSpecificDataChanged();
			const retrying = snapshot();
			invocation.toolSpecificData.isActive = false;
			invocation.notifyToolSpecificDataChanged();
			assert.deepStrictEqual({ failed, retrying, recovered: snapshot() }, {
				failed: { failed: true, running: false, failureHidden: false, accessibleFailure: true },
				retrying: { failed: false, running: true, failureHidden: true, accessibleFailure: false },
				recovered: { failed: false, running: false, failureHidden: true, accessibleFailure: false },
			});
		});

		test('expanded subagents omit their working row when the parent owns progress', () => {
			const snapshots = [false, true].map(suppressProgressShimmer => {
				const part = createPart(createMockToolInvocation(), { ...createMockRenderContext(), suppressProgressShimmer });
				getSubagentPill(part)?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
				return {
					workingRows: part.domNode.querySelectorAll('.chat-thinking-spinner-item').length,
					hasPrompt: part.domNode.textContent?.includes('Test prompt'),
				};
			});
			assert.deepStrictEqual(snapshots, [
				{ workingRows: 1, hasPrompt: true },
				{ workingRows: 0, hasPrompt: true },
			]);
		});

		test('renders a replayed Fusion phase in the compact pill without a chat link or action provider', () => {
			actionViewItemService.setProviderAvailable(false);
			const part = createPart(createMockSerializedToolInvocation({
				toolId: 'hydrafusion_phase',
				toolSpecificData: {
					kind: 'subagent', presentation: 'phase', phaseStatus: 'succeeded', hasStarted: true, isActive: false,
					description: 'Review pass', agentDisplayName: 'HydraFusion',
					modelId: 'model-b', modelName: 'model-b', startedAt: 1000, duration: 2000,
					isChatAvailable: false, result: 'Review requested changes.',
				},
			}), createMockRenderContext(true));
			const pill = part.domNode.querySelector('.chat-subagent-pill-widget');
			assert.deepStrictEqual({
				compact: part.domNode.classList.contains('chat-subagent-open-chat-only'),
				hasDropdown: !!part.domNode.querySelector('.chat-used-context-label > .monaco-button'),
				title: pill?.querySelector('.chat-subagent-pill-label')?.textContent,
				model: pill?.querySelector('.chat-subagent-pill-model')?.textContent,
				duration: pill?.querySelector('.chat-subagent-pill-duration')?.textContent,
				hidden: pill?.classList.contains('hidden'),
				role: pill && getPillButton(pill).getAttribute('role'),
				chatResource: getOpenChatContext(part)?.chatResource,
			}, { compact: true, hasDropdown: false, title: 'Review pass', model: 'model-b', duration: '2s', hidden: false, role: 'group', chatResource: undefined });
		});

		test('updates the same compact Fusion pill when its model and execution state change', () => {
			const data: IChatSubagentToolInvocationData = {
				kind: 'subagent', presentation: 'phase', phaseStatus: 'running', hasStarted: true, isActive: true,
				description: 'Main pass', modelId: 'model-a', modelName: 'model-a', startedAt: Date.now(),
				activityDescription: 'Generating output',
			};
			const state = observableValue('phaseState', createState(IChatToolInvocation.StateKind.Executing));
			const invocation = { ...createMockToolInvocation({ toolId: 'hydrafusion_phase', toolSpecificData: data }), state };
			const part = createPart(invocation, createMockRenderContext());
			const pill = part.domNode.querySelector('.chat-subagent-pill-widget');
			assert.ok(pill);
			const snapshot = () => ({
				title: pill.querySelector('.chat-subagent-pill-label')?.textContent,
				model: pill.querySelector('.chat-subagent-pill-model')?.textContent,
				running: pill.classList.contains('chat-subagent-running'),
			});
			const initial = snapshot();
			const activity = pill.querySelector('.chat-subagent-pill-active-tool-label')?.textContent?.replace(/\u00a0/g, ' ');
			data.modelId = data.modelName = 'model-b';
			state.set({ ...state.get() }, undefined);
			const switched = snapshot();
			data.phaseStatus = 'failed';
			data.duration = 2000;
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			assert.deepStrictEqual({
				initial, switched, completed: snapshot(), activity,
				samePill: part.domNode.querySelector('.chat-subagent-pill-widget') === pill,
				failed: getPillButton(pill).getAttribute('aria-label')?.includes('Phase failed'),
				duration: pill.querySelector('.chat-subagent-pill-duration')?.textContent,
				activityHidden: pill.querySelector('.chat-subagent-pill-active-tool')?.classList.contains('hidden'),
			}, {
				initial: { title: 'Main pass', model: 'model-a', running: true },
				switched: { title: 'Main pass', model: 'model-b', running: true },
				completed: { title: 'Main pass', model: 'model-b', running: false },
				activity: 'Generating output', samePill: true, failed: true, duration: '2s', activityHidden: true,
			});
		});

		test('phase pills never open or drag a child chat and describe phases accessibly', async () => {
			let opened = 0;
			let tracked = 0;
			let dragged = 0;
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: () => undefined,
				openSession: async () => { opened++; return undefined; },
			}));
			const context: ISubagentPhaseContext = {
				presentation: 'phase', phaseStatus: 'running', title: 'Main pass',
				isActive: true, modelName: 'model-a',
			};
			const action = store.add(new Action('phase', 'Phase'));
			const item = store.add(instantiationService.createInstance(TestFusionPhasePillActionViewItem, context, action, { draggable: true }, true));
			const container = mainWindow.document.createElement('div');
			item.render(container);
			item.setFocusable(true);
			item.focus();
			item.trackEnabled(() => { tracked++; return { dispose() { } }; });
			item.setDragDataProvider(() => { dragged++; return true; });
			const content = container.querySelector<HTMLElement>('.chat-subagent-pill-content');
			assert.ok(content);
			content.click();
			content.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true, cancelable: true }));
			for (const key of ['Enter', ' ']) {
				content.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'Enter' ? 13 : 32, bubbles: true, cancelable: true }));
				content.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode: key === 'Enter' ? 13 : 32, bubbles: true, cancelable: true }));
			}
			content.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, altKey: true, bubbles: true, cancelable: true }));
			const drag = new DragEvent('dragstart', { bubbles: true, cancelable: true });
			content.dispatchEvent(drag);
			await item.actionRunner.run(item.action, context);
			const cancelled = { ...context, phaseStatus: 'cancelled', isActive: false, startedAt: 1000, duration: 2000 } satisfies ISubagentPhaseContext;
			item.setActionContext(cancelled);
			assert.deepStrictEqual({
				opened, tracked, dragged, dragPrevented: drag.defaultPrevented,
				enabled: item.action.enabled, draggable: content.draggable,
				tabIndex: content.tabIndex, focusable: content.hasAttribute('tabindex'), focused: item.isFocused(),
				role: content.getAttribute('role'), ariaDisabled: content.getAttribute('aria-disabled'),
				phaseTooltip: item.tooltip, model: container.querySelector('.chat-subagent-pill-model')?.textContent,
				cancelled: content.getAttribute('aria-label')?.includes('Phase cancelled'),
				cancelledIcon: !!container.querySelector('.codicon-circle-slash'),
			}, {
				opened: 0, tracked: 0, dragged: 0, dragPrevented: true,
				enabled: false, draggable: false, role: 'group', ariaDisabled: null,
				tabIndex: -1, focusable: false, focused: false,
				phaseTooltip: 'Copilot Fusion phase: Main pass\nPhase cancelled\nModel: model-a', model: 'model-a',
				cancelled: true, cancelledIcon: true,
			});
		});

		test('a phase pill becomes a focusable button once its phase chat appears', () => {
			const context: ISubagentPhaseContext = { presentation: 'phase', phaseStatus: 'succeeded', title: 'Critique pass' };
			const action = store.add(new Action('phase', 'Phase'));
			const item = store.add(instantiationService.createInstance(TestFusionPhasePillActionViewItem, context, action, {}, true));
			const container = mainWindow.document.createElement('div');
			item.render(container);
			item.setFocusable(true);
			const button = getPillButton(container);
			const before = { role: button.getAttribute('role'), focusable: button.hasAttribute('tabindex') };
			item.setActionContext({ ...context, chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/fusion%3Aphase', isChatAvailable: true } satisfies ISubagentPhaseContext);
			assert.deepStrictEqual({ before, after: { role: button.getAttribute('role'), tabIndex: button.tabIndex } }, {
				before: { role: 'group', focusable: false },
				after: { role: 'button', tabIndex: 0 },
			});
		});

		test('resolves phase model ids within their session provider and updates friendly names live', () => {
			const sessionType = 'agent-host-copilotcli';
			const models = new Map<string, ILanguageModelChatMetadata>([
				['other:model-a', upcastPartial<ILanguageModelChatMetadata>({ id: 'model-a', name: 'Wrong provider', targetChatSessionType: 'other' })],
				['registered-main-model', upcastPartial<ILanguageModelChatMetadata>({ id: 'model-a', name: 'Main Model', targetChatSessionType: sessionType })],
				['registered-byok-model', upcastPartial<ILanguageModelChatMetadata>({
					id: 'openrouter/model-b', name: 'Review Model', targetChatSessionType: sessionType,
					byokModelIdentifier: 'openrouter/model-b', modelGroup: { id: 'openrouter' },
				})],
			]);
			const changed = store.add(new Emitter<string>());
			const vendorsChanged = store.add(new Emitter<readonly string[]>());
			let vendorName = 'OpenRouter';
			instantiationService.stub(ILanguageModelsService, {
				getLanguageModelIds: () => [...models.keys()],
				lookupLanguageModel: (identifier: string) => models.get(identifier),
				getVendors: () => [{ vendor: 'openrouter', displayName: vendorName, isDefault: false, when: undefined, configuration: undefined, managementCommand: undefined }],
				getLanguageModelGroups: () => [],
				onDidChangeLanguageModels: changed.event,
				onDidChangeLanguageModelVendors: vendorsChanged.event,
			});
			const context: ISubagentPhaseContext = {
				presentation: 'phase', phaseStatus: 'running', title: 'Main pass',
				modelId: 'model-a', modelName: 'model-a', parentSessionResource: `${sessionType}:/session`,
			};
			const action = store.add(new Action('phase', 'Phase'));
			const item = store.add(instantiationService.createInstance(TestFusionPhasePillActionViewItem, context, action, {}, false));
			const container = $('div');
			item.render(container);
			const snapshot = () => ({
				model: container.querySelector('.chat-subagent-pill-model')?.textContent,
				tooltip: item.tooltip,
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			});
			const known = snapshot();
			item.setActionContext({ ...context, modelId: 'openrouter/model-b', modelName: 'openrouter/model-b' });
			const byok = snapshot();
			vendorName = 'Renamed Router';
			vendorsChanged.fire(['openrouter']);
			const renamedVendor = snapshot();
			item.setActionContext({ ...context, modelId: 'unregistered-model', modelName: 'unregistered-model' });
			const unknown = snapshot();
			models.set('newly-registered-model', upcastPartial<ILanguageModelChatMetadata>({ id: 'unregistered-model', name: 'New Model', targetChatSessionType: sessionType }));
			changed.fire('newly-registered-model');
			const expected = (model: string) => ({
				model,
				tooltip: `Copilot Fusion phase: Main pass\nPhase is running\nModel: ${model}`,
				ariaLabel: `Copilot Fusion phase: Main pass. Phase is running. Model: ${model}. Working on it...`,
			});
			assert.deepStrictEqual({ known, byok, renamedVendor, unknown, registered: snapshot() }, {
				known: expected('Main Model'), byok: expected('OpenRouter/Review Model'),
				renamedVendor: expected('Renamed Router/Review Model'),
				unknown: expected('unregistered-model'), registered: expected('New Model'),
			});
		});

		test('a phase pill shows the logo of a model whose provider only its registration names', () => {
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(ChatConfiguration.ModelLogos, true);
			const sessionType = 'agent-host-copilotcli';
			const models = new Map<string, ILanguageModelChatMetadata>();
			const changed = store.add(new Emitter<string>());
			instantiationService.stub(ILanguageModelsService, {
				getLanguageModelIds: () => [...models.keys()],
				lookupLanguageModel: (identifier: string) => models.get(identifier),
				getVendors: () => [],
				getLanguageModelGroups: () => [],
				onDidChangeLanguageModels: changed.event,
				onDidChangeLanguageModelVendors: Event.None,
			});
			// A phase reports the id the host uses, which is not the id the model is registered under.
			const context: ISubagentPhaseContext = {
				presentation: 'phase', phaseStatus: 'running', title: 'Main pass',
				modelId: 'preview-1', modelName: 'preview-1', parentSessionResource: `${sessionType}:/session`,
			};
			const action = store.add(new Action('phase', 'Phase'));
			const item = store.add(instantiationService.createInstance(TestFusionPhasePillActionViewItem, context, action, {}, false));
			const container = $('div');
			item.render(container);
			const snapshot = () => ({
				logo: container.querySelector('.chat-subagent-pill-model > .chat-model-provider-logo')?.className,
				label: container.querySelector('.chat-subagent-pill-model')?.textContent,
			});
			const unregistered = snapshot();
			models.set(`${sessionType}:preview-1`, upcastPartial<ILanguageModelChatMetadata>({ id: 'preview-1', name: 'Preview 1', vendor: sessionType, family: 'claude', targetChatSessionType: sessionType }));
			changed.fire(`${sessionType}:preview-1`);

			assert.deepStrictEqual({ unregistered, registered: snapshot() }, {
				unregistered: { logo: 'chat-model-provider-logo hidden', label: 'preview-1' },
				registered: { logo: 'chat-model-provider-logo codicon codicon-chat-model-provider-claude', label: 'Preview 1' },
			});
		});

		test('caches phase model lookups across context updates, hover and duration ticks', () => runWithFakedTimers({ startTime: 10000 }, async () => {
			const sessionType = 'agent-host-copilotcli';
			const otherSessionType = 'agent-host-codex';
			const models = new Map<string, ILanguageModelChatMetadata>([
				['main-a', upcastPartial<ILanguageModelChatMetadata>({ id: 'model-a', name: 'Model A', targetChatSessionType: sessionType })],
				['main-b', upcastPartial<ILanguageModelChatMetadata>({ id: 'model-b', name: 'Model B', targetChatSessionType: sessionType })],
				['other-b', upcastPartial<ILanguageModelChatMetadata>({ id: 'model-b', name: 'Other Model B', targetChatSessionType: otherSessionType })],
			]);
			const changed = store.add(new Emitter<string>());
			let registryScans = 0;
			instantiationService.stub(ILanguageModelsService, {
				getLanguageModelIds: () => { registryScans++; return [...models.keys()]; },
				lookupLanguageModel: identifier => models.get(identifier),
				onDidChangeLanguageModels: changed.event,
				onDidChangeLanguageModelVendors: Event.None,
			});
			const context: ISubagentPhaseContext = {
				presentation: 'phase', phaseStatus: 'running', title: 'Main pass', startedAt: 8000,
				modelId: 'model-a', modelName: 'Fallback A', parentSessionResource: `${sessionType}:/session`,
			};
			const action = store.add(new Action('phase', 'Phase'));
			const item = store.add(instantiationService.createInstance(TestFusionPhasePillActionViewItem, context, action, {}, false));
			const container = $('div');
			item.render(container);
			const snapshot = () => {
				void item.tooltip;
				return { registryScans, model: container.querySelector('.chat-subagent-pill-model')?.textContent };
			};
			const snapshots = [snapshot()];
			for (let i = 0; i < 20; i++) {
				item.setActionContext({ ...context, title: `Main pass ${i}` });
				void item.tooltip;
			}
			await timeout(2100);
			snapshots.push(snapshot());
			item.setActionContext({ ...context, modelId: 'model-b' });
			snapshots.push(snapshot());
			item.setActionContext({ ...context, modelId: 'model-b', parentSessionResource: `${otherSessionType}:/session` });
			snapshots.push(snapshot());
			const unknown = { ...context, modelId: 'unknown', modelName: 'First fallback' };
			item.setActionContext(unknown);
			snapshots.push(snapshot());
			item.setActionContext({ ...unknown, modelName: 'Updated fallback' });
			snapshots.push(snapshot());
			models.set('new-model', upcastPartial<ILanguageModelChatMetadata>({ id: 'unknown', name: 'Registered Model', targetChatSessionType: sessionType }));
			changed.fire('new-model');
			snapshots.push(snapshot());
			models.delete('new-model');
			changed.fire('new-model');
			snapshots.push(snapshot());
			item.dispose();

			assert.deepStrictEqual(snapshots, [
				{ registryScans: 1, model: 'Model A' },
				{ registryScans: 1, model: 'Model A' },
				{ registryScans: 2, model: 'Model B' },
				{ registryScans: 3, model: 'Other Model B' },
				{ registryScans: 4, model: 'First fallback' },
				{ registryScans: 4, model: 'Updated fallback' },
				{ registryScans: 5, model: 'Registered Model' },
				{ registryScans: 6, model: 'Updated fallback' },
			]);
		}));

		for (const phase of [false, true]) {
			for (const reducedMotion of [false, true]) {
				test(`does not rerender unchanged ${phase ? 'phase' : 'subagent'} activity (reduced motion: ${reducedMotion})`, () => {
					instantiationService.stub(IMarkdownRendererService, {
						render: (markdown, options, outElement) => mockMarkdownRenderer.render(markdown, options, outElement),
					});
					instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
						override isMotionReduced(): boolean { return reducedMotion; }
					}());
					const context: ISubagentPhaseContext | IOpenSubagentChatContext = phase
						? { presentation: 'phase', phaseStatus: 'running', title: 'Main pass', activityLabel: 'Reading files' }
						: {
							chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
							parentSessionResource: 'agent-host-copilotcli:/session', title: 'Review code', isActive: true,
							activeToolCallId: 'read-1', activeToolLabel: 'Reading files',
						};
					const action = store.add(new Action('activity', 'Activity'));
					const item = store.add(phase
						? instantiationService.createInstance(FusionPhasePillActionViewItem, context, action, {}, false)
						: instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, false));
					const container = $('div');
					item.render(container);
					const label = container.querySelector('.chat-subagent-pill-active-tool-label');
					const initialNode = label?.firstChild;
					const counts = [markdownRenderCount];
					for (let i = 0; i < 20; i++) {
						item.setActionContext({ ...context, title: `Updated title ${i}` });
					}
					const retainedNode = label?.firstChild === initialNode;
					counts.push(markdownRenderCount);
					const changed = { ...context, ...(phase ? { activityLabel: 'Reading more files' } : { activeToolLabel: 'Reading more files' }) };
					item.setActionContext(changed);
					counts.push(markdownRenderCount);
					item.setActionContext({ ...changed, activeToolIcon: Codicon.check });
					counts.push(markdownRenderCount);
					item.setActionContext({ ...context, ...(phase ? { phaseStatus: 'succeeded' } : { isActive: false }) });
					counts.push(markdownRenderCount);
					item.setActionContext(context);
					counts.push(markdownRenderCount);

					assert.deepStrictEqual({ counts, retainedNode, label: label?.textContent }, {
						counts: [1, 1, 2, 3, 3, 4], retainedNode: true, label: 'Reading files',
					});
				});
			}
		}

		test('rerenders identical activity text when tool identity or activity kind changes', () => {
			instantiationService.stub(IMarkdownRendererService, {
				render: (markdown, options, outElement) => mockMarkdownRenderer.render(markdown, options, outElement),
			});
			instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return true; }
			}());
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session', title: 'Review code', isActive: true,
				activeToolCallId: 'tool-1', activeToolLabel: 'Working on it...', activeToolIcon: Codicon.comment,
			};
			const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, store.add(new Action('activity', 'Activity')), {}, false));
			const container = $('div');
			item.render(container);
			const counts = [markdownRenderCount];
			const nextTool = { ...context, activeToolCallId: 'tool-2' };
			item.setActionContext(nextTool);
			counts.push(markdownRenderCount);
			const toolAria = getPillButton(container).getAttribute('aria-label');
			item.setActionContext({ ...nextTool, activeToolLabel: undefined });
			counts.push(markdownRenderCount);

			assert.deepStrictEqual({
				counts,
				toolAnnounced: toolAria?.includes('Active tool Working on it...'),
				activityAnnouncedAsTool: getPillButton(container).getAttribute('aria-label')?.includes('Active tool Working on it...'),
			}, { counts: [1, 2, 3], toolAnnounced: true, activityAnnouncedAsTool: false });
		});

		test('preserves persisted interruption duration across recreated phase pills while running timers advance', () => runWithFakedTimers({ startTime: 10000 }, async () => {
			const context: ISubagentPhaseContext = {
				presentation: 'phase', phaseStatus: 'running', isActive: true, startedAt: 8000, title: 'Main pass',
			};
			const action = store.add(new Action('phase', 'Phase'));
			const item = store.add(instantiationService.createInstance(FusionPhasePillActionViewItem, context, action, {}, true));
			const container = mainWindow.document.createElement('div');
			item.render(container);
			const duration = () => container.querySelector('.chat-subagent-pill-duration')?.textContent;
			const runningBefore = duration();
			await timeout(1000);
			const runningAfter = duration();
			const cancelled = { ...context, phaseStatus: 'cancelled', duration: 3000 } satisfies ISubagentPhaseContext;
			item.setActionContext(cancelled);
			const before = duration();
			await timeout(3000);
			item.dispose();
			const restoredItem = store.add(instantiationService.createInstance(FusionPhasePillActionViewItem, cancelled, action, {}, true));
			const restoredContainer = mainWindow.document.createElement('div');
			restoredItem.render(restoredContainer);
			const restoredDuration = () => restoredContainer.querySelector('.chat-subagent-pill-duration')?.textContent;
			const restored = restoredDuration();
			await timeout(3000);
			restoredItem.setActionContext({ ...cancelled });
			assert.deepStrictEqual({
				runningBefore, runningAfter, before, restored, after: restoredDuration(),
				ariaDuration: getPillButton(restoredContainer).getAttribute('aria-label')?.includes('3s'),
			}, { runningBefore: '2s', runningAfter: '3s', before: '3s', restored: '3s', after: '3s', ariaDuration: true });
		}));

		for (const phaseStatus of ['succeeded', 'failed', 'cancelled'] as const) {
			test(`hides unknown ${phaseStatus} phase durations after a transition and recreation`, () => runWithFakedTimers({ startTime: 10000 }, async () => {
				const context: ISubagentPhaseContext = {
					presentation: 'phase', phaseStatus: 'running', startedAt: 8000, title: 'Main pass',
				};
				const action = store.add(new Action('phase', 'Phase'));
				const item = store.add(instantiationService.createInstance(FusionPhasePillActionViewItem, context, action, {}, true));
				const container = mainWindow.document.createElement('div');
				item.render(container);
				const terminal = { ...context, phaseStatus };
				item.setActionContext(terminal);
				const snapshot = (element: HTMLElement) => ({
					hidden: element.querySelector('.chat-subagent-pill-duration')?.classList.contains('hidden'),
					text: element.querySelector('.chat-subagent-pill-duration')?.textContent,
					ariaLabel: getPillButton(element).getAttribute('aria-label'),
				});
				const before = snapshot(container);
				await timeout(3000);
				item.dispose();
				const restoredItem = store.add(instantiationService.createInstance(FusionPhasePillActionViewItem, terminal, action, {}, true));
				const restoredContainer = mainWindow.document.createElement('div');
				restoredItem.render(restoredContainer);
				const statusLabel = phaseStatus === 'succeeded' ? 'completed' : phaseStatus;
				const expected = { hidden: true, text: '', ariaLabel: `Copilot Fusion phase: Main pass. Phase ${statusLabel}` };
				assert.deepStrictEqual({ before, restored: snapshot(restoredContainer) }, { before: expected, restored: expected });
			}));
		}

		test('hides invalid terminal durations but displays a persisted zero', () => {
			const durations = [NaN, Infinity, -1, 0];
			assert.deepStrictEqual(durations.map(duration => {
				const context: ISubagentPhaseContext = {
					presentation: 'phase', phaseStatus: 'cancelled', startedAt: 8000, duration, title: 'Main pass',
				};
				const action = store.add(new Action('phase', 'Phase'));
				const item = store.add(instantiationService.createInstance(FusionPhasePillActionViewItem, context, action, {}, true));
				const container = mainWindow.document.createElement('div');
				item.render(container);
				return {
					hidden: container.querySelector('.chat-subagent-pill-duration')?.classList.contains('hidden'),
					text: container.querySelector('.chat-subagent-pill-duration')?.textContent,
				};
			}), [
				{ hidden: true, text: '' }, { hidden: true, text: '' }, { hidden: true, text: '' }, { hidden: false, text: '0s' },
			]);
		});

		test('ordinary subagent pills retain navigation, focus, drag and model presentation', () => {
			const opened: unknown[] = [];
			let dragged = false;
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, context => { opened.push(context); }));
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				title: 'Review code', modelId: 'child-model', modelName: 'Child Model',
				isActive: true,
			};
			const item = store.add(instantiationService.createInstance(TestOpenSubagentChatActionViewItem, context, action, { draggable: true }, false));
			item.setDragDataProvider(() => { dragged = true; return true; });
			const container = $('div');
			item.render(container);
			item.setFocusable(true);
			const pill = container.querySelector<HTMLElement>('.chat-subagent-pill-content')!;
			pill.click();
			pill.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true, cancelable: true }));
			const drag = new DragEvent('dragstart', { bubbles: true, cancelable: true });
			pill.dispatchEvent(drag);
			assert.deepStrictEqual({
				opened, dragged, dragPrevented: drag.defaultPrevented, enabled: item.action.enabled,
				role: pill.getAttribute('role'), tabIndex: pill.tabIndex, draggable: pill.draggable,
				model: container.querySelector('.chat-subagent-pill-model')?.textContent,
				tooltip: item.tooltip, ariaLabel: pill.getAttribute('aria-label'),
			}, {
				opened: [context, { ...context, toSide: true }], dragged: true, dragPrevented: false, enabled: true,
				role: 'button', tabIndex: 0, draggable: true, model: 'Child Model',
				tooltip: 'Open subagent chat: Review code\nModel: Child Model',
				ariaLabel: 'Open subagent chat: Review code. Subagent is working. Model Child Model',
			});
		});

		test('should create subagent part with correct classes', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			assert.ok(part.domNode.classList.contains('chat-thinking-box'), 'Should have chat-thinking-box class');
			assert.ok(part.domNode.classList.contains('chat-subagent-part'), 'Should have chat-subagent-part class');
			assert.ok(part.domNode.classList.contains('chat-thinking-fixed-mode'), 'Should have chat-thinking-fixed-mode class');
			assert.ok(part.domNode.classList.contains('chat-collapsible-content-animatable'), 'Should prepare expandable content for animation');
			assert.strictEqual(part.domNode.classList.contains('chat-collapsible-content-animated'), true, 'Inline details should use the standard collapse animation');
		});

		test('should render the open-chat pill instead of a dropdown header', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const header = part.domNode.querySelector('.chat-used-context-label');
			const toolbar = header?.querySelector('.chat-subagent-open-chat-toolbar');
			assert.deepStrictEqual({
				hasChatClass: part.domNode.classList.contains('chat-subagent-has-chat'),
				toolbarParentIsHeader: toolbar?.parentElement === header,
				hasPill: !!getSubagentPill(part),
				hasDropdown: !!header?.querySelector('.monaco-button'),
			}, {
				hasChatClass: true,
				toolbarParentIsHeader: true,
				hasPill: true,
				hasDropdown: false,
			});
		});

		test('should publish only specialized subagent types to the rich pill', () => {
			const specialized = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Audit narrative against captures',
					agentDisplayName: 'Code Reviewer',
					agentName: 'code-reviewer',
					chatResource: 'ahp-chat://subagent/test/explore',
				}
			}), createMockRenderContext(false));
			const generic = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Install npm dependencies',
					agentDisplayName: 'Task',
					agentName: 'task',
					chatResource: 'ahp-chat://subagent/test/task',
				}
			}), createMockRenderContext(false), 'generic-subagent');

			assert.deepStrictEqual({
				specialized: getOpenChatContext(specialized)?.agentType,
				generic: getOpenChatContext(generic)?.agentType,
			}, {
				specialized: 'Code Reviewer',
				generic: undefined,
			});
		});

		test('should use pills for every harness even with the obsolete dropdown preference', () => {
			const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
			configService.setUserConfiguration('chat.subagents.useRichRendering', false);
			const snapshots = ['chat-session://test/session1', 'agent-host-copilotcli:/session', 'agent-host-claude:/session', 'agent-host-codex:/session'].map(resource => {
				const part = createPart(createMockToolInvocation(), createMockRenderContext(false, URI.parse(resource)));
				return {
					pills: part.domNode.querySelectorAll('.chat-subagent-pill-widget').length,
					dropdowns: part.domNode.querySelectorAll('.chat-used-context-label > .monaco-button').length,
					expanded: getSubagentPill(part)?.querySelector('.chat-subagent-pill-content')?.getAttribute('aria-expanded'),
				};
			});
			assert.deepStrictEqual(snapshots, Array.from({ length: 4 }, () => ({ pills: 1, dropdowns: 0, expanded: 'false' })));
		});

		test('preserves opaque subagent identities and parent query parameters in editor resources', () => {
			const chatResources = [
				{ chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call', fragment: 'subagent/tool-call' },
				{ chatResource: 'vendor-chat:/workers/Waiting?revision=1#result', fragment: 'vendor-chat:/workers/Waiting?revision=1#result' },
			];
			assert.deepStrictEqual(chatResources.map(({ chatResource }) => {
				const resource = getSubagentEditorResource({
					chatResource,
					parentSessionResource: 'agent-host-copilotcli:/session?parent=value#peer',
				});
				return resource && {
					scheme: resource.scheme,
					path: resource.path,
					fragment: resource.fragment,
					chatResource: new URLSearchParams(resource.query).get(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM),
					parent: new URLSearchParams(resource.query).get('parent'),
				};
			}), chatResources.map(({ chatResource, fragment }) => ({
				scheme: 'agent-host-copilotcli', path: '/session', fragment, chatResource, parent: 'value',
			})));
		});

		test('rejects malformed subagent editor resources', () => {
			assert.deepStrictEqual([
				getSubagentEditorResource({ chatResource: '', parentSessionResource: 'agent-host-copilotcli:/session' }),
				getSubagentEditorResource({ chatResource: 'vendor-chat:/worker', parentSessionResource: 'invalid' }),
				getSubagentEditorResource({ chatResource: 'vendor-chat:/worker' }),
			], [undefined, undefined, undefined]);
		});

		test('should show compact elapsed time without worked-for copy', () => {
			assert.deepStrictEqual({
				running: formatCompactSubagentDuration(1_000, undefined, 66_000),
				completed: formatCompactSubagentDuration(1_000, 65_000),
			}, {
				running: '1m 5s',
				completed: '1m 5s',
			});
		});

		test('should preserve displayed and accessible credit usage across setting changes and view recreation', () => {
			const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
			const setShowCreditUsage = (value: boolean) => {
				configService.setUserConfiguration(ChatConfiguration.SubagentsShowCreditUsage, value);
				configService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectedKeys: new Set([ChatConfiguration.SubagentsShowCreditUsage]),
					change: { keys: [ChatConfiguration.SubagentsShowCreditUsage], overrides: [] },
					affectsConfiguration: key => key === ChatConfiguration.SubagentsShowCreditUsage,
				} satisfies IConfigurationChangeEvent);
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				startedAt: 1_000,
				duration: 65_000,
				credits: 2.5,
			};
			const viewItem = store.add(instantiationService.createInstance(
				TestOpenSubagentChatActionViewItem,
				context,
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const credits = container.querySelector('.chat-subagent-pill-credits');
			const before = {
				text: credits?.textContent,
				hidden: credits?.classList.contains('hidden'),
				tooltip: viewItem.tooltip,
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			};

			setShowCreditUsage(false);
			const hidden = {
				text: credits?.textContent,
				hidden: credits?.classList.contains('hidden'),
				tooltip: viewItem.tooltip,
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			};

			setShowCreditUsage(true);
			const restored = {
				text: credits?.textContent,
				hidden: credits?.classList.contains('hidden'),
				tooltip: viewItem.tooltip,
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			};
			viewItem.dispose();
			const recreatedItem = store.add(instantiationService.createInstance(TestOpenSubagentChatActionViewItem, context, action, {}, false));
			const recreatedContainer = mainWindow.document.createElement('div');
			recreatedItem.render(recreatedContainer);
			const recreatedCredits = recreatedContainer.querySelector('.chat-subagent-pill-credits');
			const recreated = {
				text: recreatedCredits?.textContent,
				hidden: recreatedCredits?.classList.contains('hidden'),
				tooltip: recreatedItem.tooltip,
				ariaLabel: getPillButton(recreatedContainer).getAttribute('aria-label'),
			};

			assert.deepStrictEqual({ before, hidden, restored, recreated }, {
				before: {
					text: '2.5 credits',
					hidden: false,
					tooltip: 'Open Subagent\n2.5 credits',
					ariaLabel: 'Open Subagent. Worked for 1m 5s. 2.5 credits',
				},
				hidden: {
					text: '',
					hidden: true,
					tooltip: 'Open Subagent',
					ariaLabel: 'Open Subagent. Worked for 1m 5s',
				},
				restored: {
					text: '2.5 credits',
					hidden: false,
					tooltip: 'Open Subagent\n2.5 credits',
					ariaLabel: 'Open Subagent. Worked for 1m 5s. 2.5 credits',
				},
				recreated: {
					text: '2.5 credits',
					hidden: false,
					tooltip: 'Open Subagent\n2.5 credits',
					ariaLabel: 'Open Subagent. Worked for 1m 5s. 2.5 credits',
				},
			});
		});

		test('should render the specialized subagent type before the title', () => {
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				{
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					parentSessionResource: 'agent-host-copilotcli:/session',
					title: 'Audit narrative against captures',
					agentType: 'Explore',
				},
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const pill = container.querySelector('.chat-subagent-pill-content');
			const agentType = pill?.querySelector('.chat-subagent-pill-agent-type');
			const title = pill?.querySelector('.chat-subagent-pill-label');

			assert.deepStrictEqual({
				agentType: agentType?.textContent,
				agentTypePrecedesTitle: agentType?.nextElementSibling === title,
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			}, {
				agentType: 'Explore',
				agentTypePrecedesTitle: true,
				ariaLabel: 'Open subagent chat: Audit narrative against captures. Subagent type Explore',
			});
		});

		test('should animate only when the active tool call changes', () => {
			assert.deepStrictEqual({
				workingToWorking: shouldAnimateSubagentToolTransition(undefined, false, undefined, false),
				workingToTool: shouldAnimateSubagentToolTransition(undefined, false, 'tool-1', true),
				sameTool: shouldAnimateSubagentToolTransition('tool-1', true, 'tool-1', true),
				differentTool: shouldAnimateSubagentToolTransition('tool-1', true, 'tool-2', true),
				toolToWorking: shouldAnimateSubagentToolTransition('tool-1', true, undefined, false),
			}, {
				workingToWorking: false,
				workingToTool: true,
				sameTool: false,
				differentTool: true,
				toolToWorking: true,
			});
		});

		test('should settle a queued same-tool label update without starting another transition', () => {
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				undefined,
				action,
				{},
				false,
			));
			viewItem.render(mainWindow.document.createElement('div'));
			const internals = viewItem as unknown as {
				_displayedToolCallId: string;
				_displayedToolLabel: string;
				_targetToolCallId: string;
				_targetToolLabel: string;
				_toolTransition: { update(): void; readonly phase: 'idle' | 'out' | 'in' };
			};
			internals._displayedToolCallId = 'tool-1';
			internals._displayedToolLabel = 'Read';
			internals._targetToolCallId = 'tool-1';
			internals._targetToolLabel = 'Reading package.json';

			internals._toolTransition.update();

			assert.deepStrictEqual({
				displayedLabel: internals._displayedToolLabel,
				transitionPhase: internals._toolTransition.phase,
			}, {
				displayedLabel: 'Reading package.json',
				transitionPhase: 'idle',
			});
		});

		test('should reserve an activity row before the first tool call', () => {
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				{
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					parentSessionResource: 'agent-host-copilotcli:/session',
					isActive: true,
				},
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const activity = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool');

			assert.deepStrictEqual({
				hidden: activity?.classList.contains('hidden'),
				label: activity?.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
				hasWorkingIcon: activity?.querySelector('.chat-subagent-pill-active-tool-icon')?.classList.contains('codicon-comment-compact'),
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			}, {
				hidden: false,
				label: 'Working on it...',
				hasWorkingIcon: true,
				ariaLabel: 'Open Subagent. Subagent is working',
			});
		});

		test('persistent progress leaves rich subagent pill activity unchanged', () => {
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				isActive: true,
			};
			const snapshots = [false, true].map(enabled => {
				(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(ChatConfiguration.PersistentProgress, enabled ? ChatProgressAnimation.Draw : ChatProgressAnimation.Off);
				const action = store.add(new Action('openSubagent', 'Open Subagent'));
				const viewItem = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, false));
				const container = mainWindow.document.createElement('div');
				viewItem.render(container);
				return {
					spinners: container.querySelectorAll('.monaco-pixel-spinner').length,
					genericWorkingVisible: !container.querySelector('.chat-subagent-pill-active-tool')?.classList.contains('hidden')
						&& container.querySelector('.chat-subagent-pill-active-tool-label')?.textContent === 'Working on it...',
					ariaWorking: getPillButton(container).getAttribute('aria-label')?.includes('Subagent is working'),
				};
			});
			assert.deepStrictEqual(snapshots, [false, true].map(() => ({ spinners: 1, genericWorkingVisible: true, ariaWorking: true })));
		});

		test('should clear the busy affordances when the background subagent completes', () => {
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				title: 'Review picker',
				isChatAvailable: true,
				isActive: true,
				startedAt: 1000,
				activeToolCallId: 'search-call',
				activeToolLabel: 'Search the codebase',
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const wasRunning = container.classList.contains('chat-subagent-running');

			viewItem.setActionContext({ ...context, isActive: false, duration: 3000 });

			assert.deepStrictEqual({
				wasRunning,
				isRunning: container.classList.contains('chat-subagent-running'),
				hasSpinner: !!container.querySelector('.monaco-pixel-spinner'),
				activityHidden: container.querySelector('.chat-subagent-pill-active-tool')?.classList.contains('hidden'),
				ariaCompleted: getPillButton(container).getAttribute('aria-label')?.includes('Subagent completed'),
				duration: container.querySelector('.chat-subagent-pill-duration')?.textContent,
				canOpen: viewItem.action.enabled,
			}, {
				wasRunning: true,
				isRunning: false,
				hasSpinner: false,
				activityHidden: true,
				ariaCompleted: true,
				duration: '3s',
				canOpen: true,
			});
		});

		test('keeps Worked for 40s visible after completion, elapsed time, and pill recreation', () => runWithFakedTimers({ startTime: 41000 }, async () => {
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/review',
				parentSessionResource: 'agent-host-copilot:/session',
				title: 'Review tests',
				isChatAvailable: true,
				isActive: true,
				startedAt: 1000,
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, false));
			const container = mainWindow.document.createElement('div');
			item.render(container);
			const duration = (element: HTMLElement) => ({
				label: element.querySelector('.chat-subagent-pill-duration')?.textContent,
				hidden: element.querySelector('.chat-subagent-pill-duration')?.classList.contains('hidden'),
				announced: getPillButton(element).getAttribute('aria-label')?.includes('Worked for 40s'),
			});
			const completed = { ...context, isActive: false, duration: 40000 };
			item.setActionContext(completed);
			const before = duration(container);
			await timeout(3000);
			item.setActionContext({ ...completed });
			const after = duration(container);
			item.dispose();
			const recreated = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, completed, action, {}, false));
			const restoredContainer = mainWindow.document.createElement('div');
			recreated.render(restoredContainer);
			await timeout(3000);
			const expected = { label: 'Worked for 40s', hidden: false, announced: true };
			assert.deepStrictEqual({ before, after, recreated: duration(restoredContainer) }, { before: expected, after: expected, recreated: expected });
		}));

		test('shows a concrete model as soon as it is known while the agent is running', () => {
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				title: 'Review changes',
				isChatAvailable: true,
				isActive: true,
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const model = container.querySelector<HTMLElement>('.chat-subagent-pill-model');
			assert.ok(model);
			const snapshot = () => ({
				running: container.classList.contains('chat-subagent-running'),
				hidden: model.classList.contains('hidden'),
				label: model.textContent,
			});
			const unknown = snapshot();

			viewItem.setActionContext({ ...context, modelName: 'Auto' });
			const auto = snapshot();
			viewItem.setActionContext({ ...context, modelName: 'Claude Sonnet 4.6' });
			const accessibleModel = getPillButton(container).getAttribute('aria-label')?.includes('Model Claude Sonnet 4.6');

			assert.deepStrictEqual({ unknown, auto, concrete: snapshot(), accessibleModel }, {
				unknown: { running: true, hidden: true, label: '' },
				auto: { running: true, hidden: true, label: '' },
				concrete: { running: true, hidden: false, label: 'Claude Sonnet 4.6' },
				accessibleModel: true,
			});
		});

		test('shows the logo of the model provider beside the model name once the provider is known, while model logos are shown', () => {
			const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
			const showModelLogos = (value: boolean) => {
				configService.setUserConfiguration(ChatConfiguration.ModelLogos, value);
				configService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectedKeys: new Set([ChatConfiguration.ModelLogos]),
					change: { keys: [ChatConfiguration.ModelLogos], overrides: [] },
					affectsConfiguration: key => key === ChatConfiguration.ModelLogos,
				} satisfies IConfigurationChangeEvent);
			};
			showModelLogos(true);
			const models = new Map<string, ILanguageModelChatMetadata>();
			const changed = store.add(new Emitter<string>());
			instantiationService.stub(ILanguageModelsService, {
				lookupLanguageModel: (identifier: string) => models.get(identifier),
				onDidChangeLanguageModels: changed.event,
			});
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				isActive: true,
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const snapshot = () => ({
				logo: container.querySelector('.chat-subagent-pill-model > .chat-model-provider-logo')?.className,
				label: container.querySelector('.chat-subagent-pill-model')?.textContent,
			});
			const noModel = snapshot();
			viewItem.setActionContext({ ...context, modelName: 'Gemini 4 Neon' });
			const namedProvider = snapshot();
			viewItem.setActionContext({ ...context, modelId: 'agent-host-copilotcli:preview-1', modelName: 'Preview 1' });
			const unknownProvider = snapshot();
			models.set('agent-host-copilotcli:preview-1', upcastPartial<ILanguageModelChatMetadata>({ id: 'preview-1', name: 'Preview 1', vendor: 'agent-host-copilotcli', family: 'claude' }));
			changed.fire('agent-host-copilotcli:preview-1');
			const registered = snapshot();
			showModelLogos(false);

			assert.deepStrictEqual({ noModel, namedProvider, unknownProvider, registered, withoutModelLogos: snapshot() }, {
				noModel: { logo: 'chat-model-provider-logo hidden', label: '' },
				namedProvider: { logo: 'chat-model-provider-logo codicon codicon-chat-model-provider-gemini', label: 'Gemini 4 Neon' },
				unknownProvider: { logo: 'chat-model-provider-logo hidden', label: 'Preview 1' },
				registered: { logo: 'chat-model-provider-logo codicon codicon-chat-model-provider-claude', label: 'Preview 1' },
				withoutModelLogos: { logo: 'chat-model-provider-logo hidden', label: 'Preview 1' },
			});
		});

		test('should retain the named activity row through confirmation transitions', () => {
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				isActive: true,
				activeToolCallId: 'tool-1',
				activeToolLabel: 'Run npm i in VS Code repository',
				activeToolIcon: Codicon.terminal,
			};
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				context,
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const activity = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool');

			const snapshots = [0, 1, 2, 0].map(confirmationCount => {
				viewItem.setActionContext({ ...context, confirmationCount });
				return {
					sameRow: container.querySelector('.chat-subagent-pill-active-tool') === activity,
					hidden: activity?.classList.contains('hidden'),
					label: activity?.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
					waiting: getPillButton(container).getAttribute('aria-label')?.includes('waiting for input'),
					accessibleTool: getPillButton(container).getAttribute('aria-label')?.includes(context.activeToolLabel!),
				};
			});
			assert.deepStrictEqual(snapshots, [false, true, true, false].map(waiting => ({
				sameRow: true, hidden: false, label: context.activeToolLabel, waiting, accessibleTool: true,
			})));
		});

		test('should sanitize agent-provided markdown in active tool labels', () => {
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				{
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					parentSessionResource: 'agent-host-copilotcli:/session',
					isActive: true,
					activeToolCallId: 'tool-1',
					activeToolLabel: '![remote](https://example.com/image.png)',
					activeToolIcon: Codicon.search,
				},
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);

			assert.strictEqual(container.querySelectorAll('.chat-subagent-pill-active-tool-label img').length, 0);
		});

		test('should transition between generic and tool activity semantics', () => {
			const baseContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				isActive: true,
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				baseContext,
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const internals = viewItem as unknown as { _toolTransition: { finish(): void } };

			viewItem.setActionContext({
				...baseContext,
				activeToolCallId: 'tool-1',
				activeToolLabel: 'Search Tools',
				activeToolIcon: Codicon.search,
			});
			internals._toolTransition.finish();
			const toolState = {
				label: container.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
				ariaLabel: getPillButton(container).getAttribute('aria-label'),
			};
			viewItem.setActionContext(baseContext);
			internals._toolTransition.finish();

			assert.deepStrictEqual({
				toolState,
				workingLabel: container.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
				workingAriaLabel: getPillButton(container).getAttribute('aria-label'),
			}, {
				toolState: {
					label: 'Search Tools',
					ariaLabel: 'Open Subagent. Subagent is working. Active tool Search Tools',
				},
				workingLabel: 'Working on it...',
				workingAriaLabel: 'Open Subagent. Subagent is working',
			});
		});

		for (const [mode, parentComplete] of [['sync', false], ['background', false], ['background', true]] as const) {
			test(`shows changing progress and opens the same child before and after completion (${mode}, parentComplete=${parentComplete})`, async () => {
				actionViewItemService.actionViewItemFactory = (action, options, service) =>
					service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
				const openedResources: URI[] = [];
				instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
					getWidgetBySessionResource: () => undefined,
					openSession: async resource => {
						openedResources.push(resource);
						return undefined;
					},
				}));
				const chatResource = 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call';
				const data: IChatSubagentToolInvocationData = {
					kind: 'subagent', description: 'Review fixture behavior',
					chatResource, hasStarted: true, isChatAvailable: true, isActive: true,
				};
				const invocation = new ChatToolInvocation(
					{ invocationMessage: 'Delegating review', toolSpecificData: data },
					{ id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal },
					'tool-call', undefined, { mode },
				);
				if (mode === 'background') {
					await invocation.didExecuteTool({ content: [{ kind: 'text', value: 'Agent started in background.' }] });
				}
				const part = createPart(invocation, createMockRenderContext(parentComplete, URI.parse('agent-host-copilotcli:/session')));
				const pill = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-widget');
				const button = pill?.querySelector<HTMLElement>('.chat-subagent-pill-content');
				assert.ok(pill && button);
				const tool = (id: string, label: string) => new ChatToolInvocation(
					{ invocationMessage: label, icon: Codicon.search },
					{ id: 'review_step', displayName: 'Review Step', modelDescription: 'Review fixture behavior', source: ToolDataSource.Internal },
					id, invocation.toolCallId, {},
				);
				const snapshot = () => ({
					running: pill.classList.contains('chat-subagent-running'),
					progress: pill.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
					clickable: getPillButton(pill).getAttribute('aria-disabled') !== 'true',
				});
				const first = tool('first-step', 'Read the fixture code');
				part.trackToolState(first);
				const initial = snapshot();
				const launchCompleteWhileChildRuns = IChatToolInvocation.isComplete(invocation);

				await first.didExecuteTool(undefined);
				const second = tool('second-step', 'Run the regression tests');
				part.trackToolState(second);
				const progressed = snapshot();
				button.click();

				await second.didExecuteTool(undefined);
				if (mode === 'sync') {
					await invocation.didExecuteTool(undefined);
				}
				data.isActive = false;
				invocation.notifyToolSpecificDataChanged();
				const completed = snapshot();
				button.click();

				const expectedOpened = { scheme: 'agent-host-copilotcli', path: '/session', fragment: 'subagent/tool-call', chatResource };
				assert.deepStrictEqual({
					launchCompleteWhileChildRuns,
					initial,
					progressed,
					completed,
					opened: openedResources.map(resource => ({
						scheme: resource.scheme,
						path: resource.path,
						fragment: resource.fragment,
						chatResource: new URLSearchParams(resource.query).get(CHAT_SUBAGENT_RESOURCE_QUERY_PARAM),
					})),
				}, {
					launchCompleteWhileChildRuns: mode === 'background',
					initial: { running: true, progress: 'Read the fixture code', clickable: true },
					progressed: { running: true, progress: 'Run the regression tests', clickable: true },
					completed: { running: false, progress: '', clickable: true },
					opened: [expectedOpened, expectedOpened],
				});
			});
		}

		for (const completedLaunch of [false, true]) {
			test(`keeps the model name and logo through completion even when the parent uses the same model (completedLaunch=${completedLaunch})`, async () => {
				(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(ChatConfiguration.ModelLogos, true);
				actionViewItemService.actionViewItemFactory = (action, options, service) =>
					service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
				const parentModelId = 'agent-host-copilotcli:openai/model';
				const otherModelId = 'agent-host-copilotcli:google/model';
				const data: IChatSubagentToolInvocationData = {
					kind: 'subagent', description: 'Review changes',
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					hasStarted: true, isActive: true, isChatAvailable: true,
					modelId: parentModelId, modelName: 'Shared display name',
				};
				const invocation = new ChatToolInvocation(
					{ invocationMessage: 'Delegating review', toolSpecificData: data },
					{ id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal },
					'tool-call', undefined, {},
				);
				if (completedLaunch) {
					await invocation.didExecuteTool(undefined);
				}
				const context = createMockRenderContext(false, URI.parse('agent-host-copilotcli:/session'));
				const part = createPart(invocation, {
					...context,
					element: upcastPartial<IChatResponseViewModel>({
						...context.element,
						setVote: () => { },
						model: upcastPartial<IChatResponseViewModel['model']>({
							onDidChange: Event.None,
							request: upcastPartial<ChatRequestModel>({ modelId: parentModelId }),
						}),
					}),
				});
				const pill = part.domNode.querySelector('.chat-subagent-pill-widget');
				assert.ok(pill);
				const snapshot = () => {
					const model = pill.querySelector('.chat-subagent-pill-model:not(.hidden)');
					return {
						running: pill.classList.contains('chat-subagent-running'),
						label: model?.textContent,
						logo: model?.querySelector('.chat-model-provider-logo:not(.hidden)')?.className,
					};
				};
				const initial = snapshot();
				data.modelId = otherModelId;
				invocation.notifyToolSpecificDataChanged();
				const differentIdentity = snapshot();
				data.modelId = parentModelId;
				invocation.notifyToolSpecificDataChanged();
				const matchingIdentity = snapshot();
				data.isActive = false;
				if (!completedLaunch) {
					await invocation.didExecuteTool(undefined);
				}
				invocation.notifyToolSpecificDataChanged();

				const matching = { running: true, label: 'Shared display name', logo: 'chat-model-provider-logo codicon codicon-chat-model-provider-openai' };
				assert.deepStrictEqual({
					initial,
					differentIdentity,
					matchingIdentity,
					completed: snapshot(),
					samePill: part.domNode.querySelector('.chat-subagent-pill-widget') === pill,
				}, {
					initial: matching,
					differentIdentity: { running: true, label: 'Shared display name', logo: 'chat-model-provider-logo codicon codicon-chat-model-provider-gemini' },
					matchingIdentity: matching,
					completed: { ...matching, running: false },
					samePill: true,
				});
			});
		}

		for (const source of ['transcript pill', 'input pill command']) {
			test(`opens the subagent to the side from the ${source}`, async () => {
				const opened: Parameters<IChatWidgetService['openSession']>[] = [];
				instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
					getWidgetBySessionResource: () => undefined,
					openSession: async (...args) => {
						opened.push(args);
						return undefined;
					},
				}));
				const context: IOpenSubagentChatContext = {
					chatResource: 'vendor-chat:/workers/reviewer?revision=1#result',
					parentSessionResource: 'agent-host-copilotcli:/session',
					title: 'Review correctness risks',
				};
				if (source === 'transcript pill') {
					const action = store.add(new Action('openSubagent', 'Open Subagent'));
					const viewItem = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true));
					await viewItem.action.run(context);
				} else {
					const command = CommandsRegistry.getCommand(CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID);
					assert.ok(command);
					await instantiationService.invokeFunction(command.handler, context);
				}

				assert.deepStrictEqual(opened, [[getSubagentEditorResource(context), SIDE_GROUP, {
					pinned: true,
					revealIfOpened: true,
					title: { preferred: context.title },
				}]]);
			});
		}

		test('a pill of a chat in a view opens the chat in the active group, or to the side when asked, at the request the pill is about', async () => {
			const opened: Parameters<IChatWidgetService['openSession']>[] = [];
			const revealed: string[][] = [];
			const shown = URI.parse('agent-host-copilotcli:/session?subagent=shown');
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: () => upcastPartial<IChatWidget>({ viewContext: { viewId: 'workbench.panel.chat.view.copilot' } }),
				openSession: async (...args) => {
					opened.push(args);
					return upcastPartial<IChatWidget>({ viewModel: upcastPartial<IChatViewModel>({ sessionResource: shown }) });
				},
				revealRequest: (resource, requestId) => revealed.push([resource.toString(), requestId]),
			}));
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/routers/daily', parentSessionResource: 'agent-host-copilotcli:/session',
				title: 'Daily picked its quick route', keepChatTitle: true, revealRequestId: 'turn-2',
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true));
			await item.action.run(context);
			await item.action.run({ ...context, toSide: true });

			assert.deepStrictEqual({ groups: opened.map(([, group]) => group), revealed }, {
				groups: [ACTIVE_GROUP, SIDE_GROUP],
				revealed: [[shown.toString(), 'turn-2'], [shown.toString(), 'turn-2']],
			});
		});

		test('a pill whose title only labels it opens the chat under the title the chat has', async () => {
			const opened: Parameters<IChatWidgetService['openSession']>[] = [];
			instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
				getWidgetBySessionResource: () => undefined,
				openSession: async (...args) => {
					opened.push(args);
					return undefined;
				},
			}));
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/routers/daily', parentSessionResource: 'agent-host-copilotcli:/session',
				title: 'Daily picked its quick route', keepChatTitle: true,
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			await store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true)).action.run(context);
			const command = CommandsRegistry.getCommand(CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID);
			assert.ok(command);
			await instantiationService.invokeFunction(command.handler, context);

			assert.deepStrictEqual(opened.map(([, , options]) => options), [
				{ pinned: true, revealIfOpened: true, title: undefined },
				{ pinned: true, revealIfOpened: true, title: undefined },
			]);
		});

		for (const openInEditor of [false, true]) {
			test(`uses the declared default context window rather than the first choice (editor=${openInEditor})`, () => {
				const snapshots = [undefined, 128000, 256000].map(defaultWindow => {
					instantiationService.stub(ILanguageModelsService, {
						onDidChangeLanguageModels: Event.None,
						lookupLanguageModel: () => upcastPartial<ILanguageModelChatMetadata>({
							id: 'child-model',
							configurationSchema: {
								properties: {
									contextSize: { type: 'number', group: 'tokens', enum: [128000, 256000], default: defaultWindow },
								},
							},
						}),
					});
					const context: IOpenSubagentChatContext = {
						chatResource: 'vendor-chat:/reviewer', parentSessionResource: 'agent-host-copilotcli:/session',
						title: 'Review', modelId: 'child-model', modelName: 'Review Model',
						modelConfiguration: { contextSize: 128000 },
						runtimeModelConfiguration: { contextTier: 'default' },
					};
					const item = store.add(instantiationService.createInstance(TestOpenSubagentChatActionViewItem, context, store.add(new Action('openSubagent', 'Open Subagent')), {}, openInEditor));
					const container = $('div');
					item.render(container);
					return { tooltip: item.tooltip, ariaLabel: getPillButton(container).getAttribute('aria-label') };
				});
				assert.deepStrictEqual(snapshots, ['Default', '128K', '256K'].map(contextWindow => ({
					tooltip: `Open subagent chat: Review\nModel: Review Model\nContext window: ${contextWindow}`,
					ariaLabel: `Open subagent chat: Review. Model Review Model. Context window: ${contextWindow}`,
				})));
			});

			test(`shows the child's reasoning and context configuration in its hover and accessible label (editor=${openInEditor})`, () => {
				const metadata = upcastPartial<ILanguageModelChatMetadata>({
					id: 'child-model', name: 'Shared Model',
					configurationSchema: {
						properties: {
							thinkingLevel: { type: 'string', group: 'navigation', title: 'Reasoning effort', enum: ['low', 'high'], enumItemLabels: ['Low', 'High'], default: 'low' },
							contextSize: { type: 'number', group: 'tokens', title: 'Context window', enum: [200000, 1000000], default: 200000 },
						}
					},
				});
				const changed = store.add(new Emitter<string>());
				let registered = false;
				instantiationService.stub(ILanguageModelsService, {
					lookupLanguageModel: () => registered ? metadata : undefined,
					onDidChangeLanguageModels: changed.event,
					getModelConfiguration: () => ({ thinkingLevel: 'low', contextSize: 200000 }),
				});
				const context: IOpenSubagentChatContext = {
					chatResource: 'vendor-chat:/workers/reviewer',
					parentSessionResource: 'agent-host-copilotcli:/session',
					title: 'Review code',
					modelId: 'child-model', modelName: 'Shared Model',
					modelConfiguration: { thinkingLevel: 'high', contextSize: 1000000 },
				};
				const item = store.add(instantiationService.createInstance(TestOpenSubagentChatActionViewItem, context, store.add(new Action('openSubagent', 'Open Subagent')), {}, openInEditor));
				const container = $('div');
				item.render(container);
				const snapshot = () => ({
					tooltip: item.tooltip,
					ariaLabel: getPillButton(container).getAttribute('aria-label'),
					inlineModelHidden: container.querySelector('.chat-subagent-pill-model')?.classList.contains('hidden'),
				});
				const beforeMetadata = snapshot();
				registered = true;
				changed.fire('child-model');
				const configured = snapshot();
				item.setActionContext({ ...context, modelConfiguration: { thinkingLevel: 'low', contextSize: 200000 } });
				const updated = snapshot();
				item.setActionContext({ ...context, runtimeModelConfiguration: { reasoningEffort: 'xhigh', contextTier: 'long_context' } });
				const runtime = snapshot();
				registered = false;
				changed.fire('child-model');

				assert.deepStrictEqual({ beforeMetadata, configured, updated, runtime, withoutMetadata: snapshot() }, {
					beforeMetadata: {
						tooltip: 'Open subagent chat: Review code\nModel: Shared Model',
						ariaLabel: 'Open subagent chat: Review code. Model Shared Model',
						inlineModelHidden: false,
					},
					configured: {
						tooltip: 'Open subagent chat: Review code\nModel: Shared Model\nReasoning effort: High, Context window: 1M',
						ariaLabel: 'Open subagent chat: Review code. Model Shared Model. Reasoning effort: High, Context window: 1M',
						inlineModelHidden: false,
					},
					updated: {
						tooltip: 'Open subagent chat: Review code\nModel: Shared Model\nReasoning effort: Low, Context window: 200K',
						ariaLabel: 'Open subagent chat: Review code. Model Shared Model. Reasoning effort: Low, Context window: 200K',
						inlineModelHidden: false,
					},
					runtime: {
						tooltip: 'Open subagent chat: Review code\nModel: Shared Model\nReasoning effort: Extra High, Context window: 1M',
						ariaLabel: 'Open subagent chat: Review code. Model Shared Model. Reasoning effort: Extra High, Context window: 1M',
						inlineModelHidden: false,
					},
					withoutMetadata: {
						tooltip: 'Open subagent chat: Review code\nModel: Shared Model\nReasoning effort: Extra High, Context window: Long context',
						ariaLabel: 'Open subagent chat: Review code. Model Shared Model. Reasoning effort: Extra High, Context window: Long context',
						inlineModelHidden: false,
					},
				});
			});
		}

		test('opens activity file and markdown links independently of the pill and toolbar keyboard actions', async () => {
			const opened: { resource: string; override?: ITextEditorOptions['override'] }[] = [];
			instantiationService.stub(IOpenerService, {
				open: async (resource, options?: OpenOptions) => {
					opened.push({ resource: resource.toString(), override: options?.editorOptions?.override });
					return true;
				},
			});
			instantiationService.stub(IMarkdownRendererService, instantiationService.createInstance(MarkdownRendererService));
			instantiationService.stub(IChatPetService, { unlockAchievement: () => false });
			let subagentOpened = 0;
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, () => { subagentOpened++; }));
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/workers/reviewer',
				parentSessionResource: 'agent-host-copilotcli:/session',
				isActive: true,
				activeToolLabel: 'Reading [](file:///workspace/source.ts) and [Plan](file:///workspace/plan.md?vscodeLinkType=markdown-preview)',
			};
			const container = $('div');
			mainWindow.document.body.appendChild(container);
			disposables.add({ dispose: () => container.remove() });
			const toolbar = store.add(new ActionBar(container, {
				actionViewItemProvider: (action, options) => instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, options, false),
			}));
			toolbar.context = context;
			toolbar.push(action);
			toolbar.focus(0);
			const activity = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool');
			const links = activity?.querySelectorAll<HTMLElement>('a');
			assert.ok(activity && links?.length === 2);
			links[0].click();
			links[1].focus();
			links[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			links[1].dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			await timeout(0);

			assert.deepStrictEqual({
				opened,
				subagentOpened,
				inert: activity.inert,
				nestedInButton: !!activity.closest('[role="button"]'),
				linksFocusable: Array.from(links, link => link.tabIndex),
				linkFocused: mainWindow.document.activeElement === links[1],
			}, {
				opened: [
					{ resource: 'file:///workspace/source.ts', override: undefined },
					{ resource: 'file:///workspace/plan.md', override: 'vscode.markdown.preview.editor' },
				],
				subagentOpened: 0,
				inert: false,
				nestedInButton: false,
				linksFocusable: [0, 0],
				linkFocused: true,
			});
		});

		test('should trigger pointer activation only from the bordered pill', () => {
			let runCount = 0;
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, () => { runCount++; }));
			const viewItem = store.add(instantiationService.createInstance(
				OpenSubagentChatActionViewItem,
				{
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					parentSessionResource: 'agent-host-copilotcli:/session',
				},
				action,
				{},
				false,
			));
			const container = mainWindow.document.createElement('div');
			viewItem.render(container);
			const activeTool = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool');
			const pill = container.querySelector<HTMLElement>('.chat-subagent-pill-content');
			assert.ok(activeTool);
			assert.ok(pill);

			activeTool.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true }));
			const outsideRunCount = runCount;
			pill.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true }));

			assert.deepStrictEqual({
				outsideRunCount,
				pillRunCount: runCount,
			}, {
				outsideRunCount: 0,
				pillRunCount: 1,
			});
		});

		test('should keep rich activity visible while opening the subagent chat is unavailable', () => {
			let runCount = 0;
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, () => { runCount++; }));
			const viewItem = store.add(instantiationService.createInstance(
				TestOpenSubagentChatActionViewItem,
				{
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					parentSessionResource: 'agent-host-copilotcli:/session',
					title: 'Review child chat lifecycle',
					isActive: true,
					activeToolCallId: 'child-search',
					activeToolLabel: 'Search the codebase',
				},
				action,
				{},
				false,
			));
			const ready = observableValue('ready', false);
			viewItem.trackEnabled((_context, update) => autorun(reader => update(ready.read(reader))));
			const container = $('li.action-item');
			const toolbar = $('.chat-subagent-open-chat-toolbar', undefined, $('.actions-container', undefined, container));
			mainWindow.document.body.appendChild(toolbar);
			disposables.add({ dispose: () => toolbar.remove() });
			viewItem.render(container);
			const pill = container.querySelector<HTMLElement>('.chat-subagent-pill-content');
			assert.ok(pill);
			pill.click();
			const beforeReady = {
				display: mainWindow.getComputedStyle(container).display,
				enabled: viewItem.action.enabled,
				ariaHidden: getPillButton(container).getAttribute('aria-hidden'),
				ariaDisabled: getPillButton(container).getAttribute('aria-disabled'),
				label: container.querySelector('.chat-subagent-pill-label')?.textContent,
				activity: container.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
				cursor: mainWindow.getComputedStyle(pill).cursor,
				tooltip: viewItem.tooltip,
				runCount,
			};

			ready.set(true, undefined);
			pill.click();

			assert.deepStrictEqual({
				beforeReady,
				afterReady: {
					display: mainWindow.getComputedStyle(container).display,
					enabled: viewItem.action.enabled,
					ariaHidden: getPillButton(container).getAttribute('aria-hidden'),
					runCount,
				},
			}, {
				beforeReady: {
					display: 'inline-flex',
					enabled: false,
					ariaHidden: 'false',
					ariaDisabled: 'true',
					label: 'Review child chat lifecycle',
					activity: 'Search the codebase',
					cursor: 'default',
					tooltip: 'Subagent chat is not available yet.\nActive tool: Search the codebase',
					runCount: 0,
				},
				afterReady: { display: 'inline-flex', enabled: true, ariaHidden: 'false', runCount: 1 },
			});
		});

		test('should retain the rich header when the launch completes before the child chat is available', () => {
			actionViewItemService.actionViewItemFactory = (action, options, service) =>
				service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
			const data: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Review child chat lifecycle',
				agentName: 'code-review',
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				isActive: true,
				isChatAvailable: false,
			};
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const parent = { ...createMockToolInvocation({ toolSpecificData: data }), state };
			const part = createPart(parent, createMockRenderContext(false, URI.parse('agent-host-copilotcli:/session')));
			const pill = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-widget');
			assert.ok(pill);
			const snapshot = () => ({
				visible: mainWindow.getComputedStyle(pill).display !== 'none',
				enabled: getPillButton(pill).getAttribute('aria-disabled') === 'false',
				richOnly: part.domNode.classList.contains('chat-subagent-open-chat-only'),
				hasLegacyHeader: !!part.domNode.querySelector('.chat-used-context-label > .monaco-button'),
				activity: pill.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
			});
			const launching = snapshot();
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			const launched = snapshot();
			data.isActive = false;
			state.set({ ...state.get() }, undefined);
			const awaitingStart = snapshot();
			part.trackToolState(createMockToolInvocation({
				toolCallId: 'child-search',
				toolId: 'search',
				invocationMessage: 'Search the codebase',
				stateType: IChatToolInvocation.StateKind.Executing,
			}));
			data.isActive = true;
			data.isChatAvailable = true;
			state.set({ ...state.get() }, undefined);

			assert.deepStrictEqual({ launching, launched, awaitingStart, hydrated: snapshot() }, {
				launching: { visible: true, enabled: false, richOnly: true, hasLegacyHeader: false, activity: 'Working on it...' },
				launched: { visible: true, enabled: false, richOnly: true, hasLegacyHeader: false, activity: 'Working on it...' },
				awaitingStart: { visible: true, enabled: false, richOnly: true, hasLegacyHeader: false, activity: '' },
				hydrated: { visible: true, enabled: true, richOnly: true, hasLegacyHeader: false, activity: 'Search the codebase' },
			});
		});

		test('should only enable a prospective subagent resource after its chat is available', () => {
			const context: IOpenSubagentChatContext = {
				chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
				parentSessionResource: 'agent-host-copilotcli:/session',
				isChatAvailable: false,
			};
			const action = store.add(new Action('openSubagent', 'Open Subagent'));
			const viewItem = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, true));
			viewItem.render(mainWindow.document.createElement('div'));
			const beforeHydration = viewItem.action.enabled;
			viewItem.setActionContext({ ...context, isChatAvailable: true });
			const afterHydration = viewItem.action.enabled;
			viewItem.setActionContext(context);

			assert.deepStrictEqual({
				beforeHydration,
				afterHydration,
				afterUnavailable: viewItem.action.enabled,
			}, {
				beforeHydration: false,
				afterHydration: true,
				afterUnavailable: false,
			});
		});

		test('should use a menu snapshot without persistent menu or action-view listeners', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));

			assert.deepStrictEqual({
				hasToolbar: !!(part as unknown as { _openChatToolbar?: object })._openChatToolbar,
				createMenuCalls: menuService.createMenuCalls,
				getMenuActionsCalls: menuService.getMenuActionsCalls,
				hasActionViewListeners: actionViewItemService.hasChangeListeners,
			}, {
				hasToolbar: true,
				createMenuCalls: 0,
				getMenuActionsCalls: 1,
				hasActionViewListeners: false,
			});
		});

		test('should hide the complete collapsible surface when the open-chat action is available', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const collapseButton = getSubagentPill(part);
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			assert.ok(collapseButton);
			assert.ok(animationContainer);
			assert.deepStrictEqual({
				openChatOnlyClass: part.domNode.classList.contains('chat-subagent-open-chat-only'),
				pillVisible: !collapseButton.classList.contains('hidden'),
				animationDisplay: mainWindow.getComputedStyle(animationContainer).display,
			}, {
				openChatOnlyClass: true,
				pillVisible: true,
				animationDisplay: 'none',
			});
		});

		test('should hydrate open-chat-only mode when the action view registers after rendering', () => {
			actionViewItemService.setProviderAvailable(false);
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const listeningBeforeRegistration = actionViewItemService.hasChangeListeners;

			actionViewItemService.setProviderAvailable(true);
			actionViewItemService.fireDidChange(MenuId.ChatSubagentContent);

			const collapseButton = getSubagentPill(part);
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			assert.deepStrictEqual({
				listeningBeforeRegistration,
				listeningAfterRegistration: actionViewItemService.hasChangeListeners,
				openChatOnlyClass: part.domNode.classList.contains('chat-subagent-open-chat-only'),
				pillVisible: !collapseButton?.classList.contains('hidden'),
				animationDisplay: animationContainer && mainWindow.getComputedStyle(animationContainer).display,
			}, {
				listeningBeforeRegistration: true,
				listeningAfterRegistration: false,
				openChatOnlyClass: true,
				pillVisible: true,
				animationDisplay: 'none',
			});
		});

		test('should reserve the pill presentation while an Agent Host child chat hydrates', () => {
			actionViewItemService.setProviderAvailable(false);
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
				}
			}), createMockRenderContext(false, URI.parse('agent-host-copilotcli:/session')));

			const collapseButton = getSubagentPill(part);
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			assert.deepStrictEqual({
				hasToolbar: !!part.domNode.querySelector('.chat-subagent-open-chat-toolbar'),
				pillVisible: !collapseButton?.classList.contains('hidden'),
				inlineDetailsCollapsed: part.expanded.get() === false,
				hasAnimationContainer: !!animationContainer,
			}, {
				hasToolbar: true,
				pillVisible: true,
				inlineDetailsCollapsed: true,
				hasAnimationContainer: true,
			});
		});

		test('should use the shared pill while the harness renderer is unavailable', () => {
			actionViewItemService.setProviderAvailable(false);
			const part = createPart(createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.Completed,
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
					chatResource: 'ahp-chat://subagent/test/tool-call',
					isActive: false,
				}
			}), createMockRenderContext(false));
			const collapseButton = getSubagentPill(part);
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			assert.ok(collapseButton);
			assert.ok(animationContainer);
			assert.deepStrictEqual({
				openChatOnlyClass: part.domNode.classList.contains('chat-subagent-open-chat-only'),
				pillVisible: !collapseButton.classList.contains('hidden'),
				animationDisplay: mainWindow.getComputedStyle(animationContainer).display,
			}, {
				openChatOnlyClass: true,
				pillVisible: true,
				animationDisplay: 'none',
			});
		});

		for (const serialized of [false, true]) {
			test(`should hide the background launch acknowledgment in rich ${serialized ? 'serialized' : 'live'} subagents`, async () => {
				actionViewItemService.actionViewItemFactory = (action, options, service) =>
					service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
				const acknowledgment = 'Agent started in background. You will be notified when it completes.';
				const data: IChatSubagentToolInvocationData = {
					kind: 'subagent',
					description: 'Delegated review',
					chatResource: 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/tool-call',
					isChatAvailable: false,
					isActive: false,
					result: acknowledgment,
				};
				const invocation = new ChatToolInvocation(
					{ invocationMessage: 'Delegating review', toolSpecificData: data },
					{ id: 'task', displayName: 'Delegate task', modelDescription: 'Delegate a task', source: ToolDataSource.Internal },
					'tool-call', undefined, undefined,
				);
				await invocation.didExecuteTool({ content: [{ kind: 'text', value: acknowledgment }] });
				const toolInvocation = serialized ? invocation.toJSON() : invocation;
				const context = createMockRenderContext(false, URI.parse('agent-host-copilotcli:/session'));
				const part = createPart(toolInvocation, context);
				const pill = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-widget');
				const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
				assert.ok(pill && animationContainer);
				const rich = {
					pillVisible: mainWindow.getComputedStyle(pill).display !== 'none',
					navigationDisabled: getPillButton(pill).getAttribute('aria-disabled'),
					hasDropdown: !!part.domNode.querySelector('.chat-used-context-label > .monaco-button'),
					animationDisplay: mainWindow.getComputedStyle(animationContainer).display,
					acknowledgmentRendered: part.domNode.textContent?.includes(acknowledgment),
				};

				assert.deepStrictEqual(rich, {
					pillVisible: true,
					navigationDisabled: 'true',
					hasDropdown: false,
					animationDisplay: 'none',
					acknowledgmentRendered: false,
				});
			});
		}

		test('should publish the model and newest child tool intent to the open-chat pill', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Test subagent description',
					chatResource: 'ahp-chat://subagent/test/tool-call',
					modelId: 'agent-host-copilotcli:claude-sonnet-4',
					modelName: 'Claude Sonnet 4',
				}
			}), createMockRenderContext(false));

			part.trackToolState(createMockToolInvocation({
				toolCallId: 'child-tool-1',
				toolId: 'search',
				invocationMessage: '  Search\n  the codebase  ',
				stateType: IChatToolInvocation.StateKind.Executing,
			}));
			const first = getOpenChatContext(part);
			part.trackToolState(createMockToolInvocation({
				toolCallId: 'child-tool-2',
				toolId: 'read_file',
				invocationMessage: 'Read package.json',
				stateType: IChatToolInvocation.StateKind.Executing,
			}));
			const second = getOpenChatContext(part);
			part.markAsInactive();

			assert.deepStrictEqual({
				firstModelId: first?.modelId,
				firstModel: first?.modelName,
				firstToolCallId: first?.activeToolCallId,
				firstTool: first?.activeToolLabel,
				firstToolIcon: first?.activeToolIcon?.id,
				secondTool: second?.activeToolLabel,
				secondToolCallId: second?.activeToolCallId,
				secondToolIcon: second?.activeToolIcon?.id,
				completedTool: getOpenChatContext(part)?.activeToolLabel,
				completedToolIcon: getOpenChatContext(part)?.activeToolIcon,
			}, {
				firstModelId: 'agent-host-copilotcli:claude-sonnet-4',
				firstModel: 'Claude Sonnet 4',
				firstToolCallId: 'child-tool-1',
				firstTool: 'Search the codebase',
				firstToolIcon: 'search',
				secondTool: 'Read package.json',
				secondToolCallId: 'child-tool-2',
				secondToolIcon: 'book',
				completedTool: undefined,
				completedToolIcon: undefined,
			});
		});

		test('should show generic tool names while waiting for input and refresh tool icons without changing the label', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: { kind: 'subagent', chatResource: 'ahp-chat://subagent/test/tool-call', isActive: true },
			}), createMockRenderContext(false));
			const pending = createMockToolInvocation({
				toolId: 'read',
				invocationMessage: 'read',
				stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
			});
			part.trackToolState(pending);
			const waiting = getOpenChatContext(part);
			const child = new ChatToolInvocation(
				{ invocationMessage: 'Inspect the project', icon: Codicon.tools },
				{ id: 'custom_tool', displayName: 'Inspect', modelDescription: 'Inspect', source: ToolDataSource.Internal },
				'inspect', undefined, {},
			);
			part.trackToolState(child);
			const before = getOpenChatContext(part)?.activeToolIcon;
			child.toolSpecificData = { kind: 'search' };
			child.notifyToolSpecificDataChanged();
			assert.deepStrictEqual({
				pendingLabel: waiting?.activeToolLabel,
				pendingIcon: waiting?.activeToolIcon,
				before,
				after: getOpenChatContext(part)?.activeToolIcon,
				label: getOpenChatContext(part)?.activeToolLabel,
			}, {
				pendingLabel: 'read', pendingIcon: Codicon.book,
				before: Codicon.tools, after: Codicon.search, label: 'Inspect the project',
			});
		});

		for (const blockingState of [
			IChatToolInvocation.StateKind.WaitingForConfirmation,
			IChatToolInvocation.StateKind.WaitingForPostApproval,
			IChatToolInvocation.StateKind.WaitingForAuthentication,
		]) {
			test(`clears temporary generic labels after leaving blocking state ${blockingState}`, () => {
				const snapshots = [
					{ invocationMessage: 'read', pastTenseMessage: undefined },
					{ invocationMessage: '', pastTenseMessage: undefined },
					{ invocationMessage: 'read', pastTenseMessage: 'Read renderer.ts' },
					{ invocationMessage: 'Reading renderer.ts', pastTenseMessage: 'Read renderer.ts' },
				].map(({ invocationMessage, pastTenseMessage }) => {
					const part = createPart(createMockToolInvocation({
						toolSpecificData: { kind: 'subagent', chatResource: 'ahp-chat://subagent/test/tool-call', isActive: true },
					}), createMockRenderContext(false));
					const state = observableValue('state', createState(blockingState));
					part.trackToolState({
						...createMockToolInvocation({ toolId: 'read', invocationMessage }),
						pastTenseMessage,
						state,
					});
					const snapshot = () => ({
						label: getOpenChatContext(part)?.activeToolLabel,
						icon: getOpenChatContext(part)?.activeToolIcon?.id,
						confirmations: getOpenChatContext(part)?.confirmationCount,
					});
					const waiting = snapshot();
					state.set(createState(IChatToolInvocation.StateKind.Executing), undefined);
					const executing = snapshot();
					state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
					return { waiting, executing, completed: snapshot() };
				});
				assert.deepStrictEqual(snapshots, [
					{ waiting: 'read', executing: undefined, completed: undefined },
					{ waiting: 'read', executing: undefined, completed: undefined },
					{ waiting: 'read', executing: undefined, completed: 'Read renderer.ts' },
					{ waiting: 'Reading renderer.ts', executing: 'Reading renderer.ts', completed: 'Read renderer.ts' },
				].map(({ waiting, executing, completed }) => ({
					waiting: { label: waiting, icon: 'book', confirmations: 1 },
					executing: { label: executing, icon: executing ? 'book' : undefined, confirmations: 0 },
					completed: { label: completed, icon: completed ? 'book' : undefined, confirmations: 0 },
				})));
			});
		}

		test('an approved generic tool does not displace a later descriptive tool when it completes', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: { kind: 'subagent', chatResource: 'ahp-chat://subagent/test/tool-call', isActive: true },
			}), createMockRenderContext(false));
			const readState = observableValue('readState', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const searchState = observableValue('searchState', createState(IChatToolInvocation.StateKind.Executing));
			part.trackToolState({ ...createMockToolInvocation({ toolId: 'read', invocationMessage: 'read' }), state: readState });
			part.trackToolState({
				...createMockToolInvocation({ toolId: 'search', invocationMessage: 'Search the renderer' }),
				pastTenseMessage: 'Searched the renderer',
				state: searchState,
			});
			readState.set(createState(IChatToolInvocation.StateKind.Executing), undefined);
			searchState.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			const afterSearch = getOpenChatContext(part)?.activeToolLabel;
			readState.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			assert.deepStrictEqual({ afterSearch, afterRead: getOpenChatContext(part)?.activeToolLabel }, {
				afterSearch: 'Searched the renderer', afterRead: 'Searched the renderer',
			});
		});

		test('should retain the most recent child tool after it completes', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool = {
				...createMockToolInvocation({
					toolCallId: 'child-tool',
					toolId: 'search',
					invocationMessage: 'Search the codebase',
				}),
				state,
			};

			part.trackToolState(childTool);
			const executing = getOpenChatContext(part);
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			const completed = getOpenChatContext(part);

			assert.deepStrictEqual({
				executingToolCallId: executing?.activeToolCallId,
				executingToolLabel: executing?.activeToolLabel,
				completedToolCallId: completed?.activeToolCallId,
				completedToolLabel: completed?.activeToolLabel,
			}, {
				executingToolCallId: 'child-tool',
				executingToolLabel: 'Search the codebase',
				completedToolCallId: 'child-tool',
				completedToolLabel: 'Search the codebase',
			});
		});

		test('tracks nested subagent availability after its launch tool has completed', async () => {
			const part = createPart(createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.Executing,
				toolSpecificData: {
					kind: 'subagent', description: 'Parent review', isActive: true,
					chatResource: 'vendor-chat:/workers/parent',
				},
			}), createMockRenderContext(false, URI.parse('agent-host-copilotcli:/session')));
			const data: IChatSubagentToolInvocationData = {
				kind: 'subagent', description: 'Review history', hasStarted: true, isActive: true,
				isChatAvailable: false,
			};
			const child = new ChatToolInvocation(
				{ invocationMessage: 'Task', toolSpecificData: data },
				{ id: 'task', displayName: 'Task', modelDescription: 'Task', source: ToolDataSource.Internal },
				'nested-review', 'parent-review', {},
			);
			await child.didExecuteTool(undefined);
			part.trackToolState(child);
			const snapshot = () => {
				const context = getOpenChatContext(part);
				const link = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-active-tool .monaco-link');
				return {
					label: context?.activeToolLabel,
					icon: context?.activeToolIcon?.id,
					target: context?.activeToolSubagent,
					disabled: link?.getAttribute('aria-disabled'),
					tabIndex: link?.tabIndex,
				};
			};
			const pending = snapshot();
			part.trackToolState(createMockToolInvocation({
				toolId: 'search', invocationMessage: 'Search', stateType: IChatToolInvocation.StateKind.Executing,
			}));
			await timeout(0);
			data.chatResource = 'vendor-chat:/workers/history?revision=2#result';
			data.isChatAvailable = true;
			child.notifyToolSpecificDataChanged();
			const available = snapshot();
			data.isChatAvailable = false;
			child.notifyToolSpecificDataChanged();

			assert.deepStrictEqual({ pending, available, unavailableAgain: snapshot() }, {
				pending: {
					label: 'Subagent: Review history', icon: 'agent',
					target: { title: 'Review history', chatResource: undefined, isChatAvailable: false },
					disabled: 'true', tabIndex: -1,
				},
				available: {
					label: 'Subagent: Review history', icon: 'agent',
					target: { title: 'Review history', chatResource: data.chatResource, isChatAvailable: true },
					disabled: 'false', tabIndex: 0,
				},
				unavailableAgain: {
					label: 'Subagent: Review history', icon: 'agent',
					target: { title: 'Review history', chatResource: data.chatResource, isChatAvailable: false },
					disabled: 'true', tabIndex: -1,
				},
			});
		});

		test('restores a nested subagent link from serialized tool history', () => {
			const part = createPart(createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.Completed,
				toolSpecificData: { kind: 'subagent', isActive: true, chatResource: 'vendor-chat:/workers/parent' },
			}), createMockRenderContext(true, URI.parse('agent-host-copilotcli:/session')));
			part.appendToolInvocation(createMockSerializedToolInvocation({
				toolId: 'task',
				subAgentInvocationId: 'parent',
				toolSpecificData: {
					kind: 'subagent', agentDisplayName: 'History reviewer',
					chatResource: 'vendor-chat:/workers/history', isChatAvailable: true,
				},
			}), 0);
			const context = getOpenChatContext(part);
			assert.deepStrictEqual({
				parent: context?.chatResource,
				label: context?.activeToolLabel,
				icon: context?.activeToolIcon?.id,
				child: context?.activeToolSubagent,
				link: part.domNode.querySelector('.chat-subagent-pill-active-tool .monaco-link')?.textContent,
			}, {
				parent: 'vendor-chat:/workers/parent',
				label: 'Subagent: History reviewer',
				icon: 'agent',
				child: { title: 'History reviewer', chatResource: 'vendor-chat:/workers/history', isChatAvailable: true },
				link: 'Subagent: History reviewer',
			});
		});

		for (const openInEditor of [false, true]) {
			test(`opens a nested subagent independently by pointer and keyboard (editor=${openInEditor})`, async () => {
				instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
					override isMotionReduced(): boolean { return true; }
				}());
				const opened: Parameters<IChatWidgetService['openSession']>[] = [];
				const contexts: unknown[] = [];
				instantiationService.stub(IChatWidgetService, {
					getWidgetBySessionResource: () => undefined,
					openSession: async (...args) => { opened.push(args); return undefined; },
				});
				const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, context => { contexts.push(context); }));
				const context: IOpenSubagentChatContext = {
					chatResource: 'vendor-chat:/workers/parent', parentSessionResource: 'agent-host-copilotcli:/session',
					title: 'Parent review', isActive: true, isChatAvailable: true,
					activeToolCallId: 'nested-review', activeToolLabel: 'Subagent: Review [history](command:not-allowed)',
					activeToolIcon: Codicon.agent,
					activeToolSubagent: { title: 'Review [history](command:not-allowed)', chatResource: 'vendor-chat:/workers/history#result', isChatAvailable: true },
				};
				const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, openInEditor));
				const container = $('div');
				mainWindow.document.body.appendChild(container);
				disposables.add({ dispose: () => container.remove() });
				const toolbar = store.add(new ActionBar(container, { actionViewItemProvider: () => item }));
				toolbar.context = context;
				toolbar.push(action);
				const link = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool .monaco-link');
				assert.ok(link);
				for (const key of [undefined, 'Enter', ' ']) {
					const didRun = Event.toPromise(item.actionRunner.onDidRun);
					if (key) {
						link.focus();
						link.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'Enter' ? 13 : 32, bubbles: true, cancelable: true }));
						link.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode: key === 'Enter' ? 13 : 32, bubbles: true, cancelable: true }));
					} else {
						link.click();
					}
					await didRun;
				}
				const parentRun = Event.toPromise(item.actionRunner.onDidRun);
				getPillButton(container).click();
				await parentRun;
				const childContext = {
					chatResource: context.activeToolSubagent!.chatResource!,
					parentSessionResource: context.parentSessionResource,
					title: context.activeToolSubagent!.title,
				};
				const expected = [childContext, childContext, childContext, context];
				assert.deepStrictEqual({
					contexts, opened,
					linkCount: container.querySelectorAll('.chat-subagent-pill-active-tool a').length,
					text: link.textContent,
					separateTarget: !link.parentElement?.closest('[role="button"]'),
				}, {
					contexts: openInEditor ? [] : expected,
					opened: openInEditor ? expected.map(target => [
						getSubagentEditorResource(target), SIDE_GROUP,
						{ pinned: true, revealIfOpened: true, title: { preferred: target.title } },
					]) : [],
					linkCount: 1,
					text: context.activeToolLabel,
					separateTarget: true,
				});
			});
		}

		test('replaces a nested activity target when its URI changes without changing its label', async () => {
			const contexts: unknown[] = [];
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, context => { contexts.push(context); }));
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/parent', parentSessionResource: 'agent-host-copilotcli:/session', isActive: true,
				activeToolCallId: 'nested', activeToolLabel: 'Subagent: Review', activeToolIcon: Codicon.agent,
				activeToolSubagent: { title: 'Review', chatResource: 'vendor-chat:/old', isChatAvailable: true },
			};
			const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, false));
			const container = $('div');
			item.render(container);
			item.setActionContext({ ...context, activeToolSubagent: { ...context.activeToolSubagent, chatResource: 'vendor-chat:/new' } });
			const link = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool .monaco-link');
			assert.ok(link);
			const didRun = Event.toPromise(item.actionRunner.onDidRun);
			link.click();
			await didRun;
			item.setActionContext({ ...context, activeToolSubagent: undefined, activeToolLabel: 'Read source.ts', activeToolIcon: Codicon.book });
			const ordinaryToolHasLink = !!container.querySelector('.monaco-link');
			item.setActionContext({ ...context, activeToolSubagent: undefined, activeToolLabel: undefined });

			assert.deepStrictEqual({
				contexts, ordinaryToolHasLink,
				workingHasLink: !!container.querySelector('.monaco-link'),
				workingLabel: container.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
			}, {
				contexts: [{ chatResource: 'vendor-chat:/new', parentSessionResource: context.parentSessionResource, title: 'Review' }],
				ordinaryToolHasLink: false,
				workingHasLink: false,
				workingLabel: 'Working on it...',
			});
		});

		test('tracks nested chat availability independently of the parent pill', async () => {
			const contexts: unknown[] = [];
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, context => { contexts.push(context); }));
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/parent', parentSessionResource: 'agent-host-copilotcli:/session',
				isActive: true, isChatAvailable: false,
				activeToolCallId: 'nested', activeToolLabel: 'Subagent: Review',
				activeToolSubagent: { title: 'Review', chatResource: 'vendor-chat:/nested' },
			};
			const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, false));
			const available = observableValue('nestedAvailable', false);
			item.trackEnabled((target, update) => autorun(reader => update(target.chatResource === 'vendor-chat:/nested' && available.read(reader))));
			const container = $('div');
			item.render(container);
			const link = container.querySelector<HTMLElement>('.monaco-link');
			assert.ok(link);
			const before = link.getAttribute('aria-disabled');
			link.click();
			available.set(true, undefined);
			const enabled = link.getAttribute('aria-disabled');
			const didRun = Event.toPromise(item.actionRunner.onDidRun);
			link.click();
			await didRun;
			available.set(false, undefined);
			link.click();

			assert.deepStrictEqual({
				before, enabled, after: link.getAttribute('aria-disabled'),
				parentEnabled: item.action.enabled, contexts,
			}, {
				before: 'true', enabled: 'false', after: 'true',
				parentEnabled: false,
				contexts: [{ chatResource: 'vendor-chat:/nested', parentSessionResource: context.parentSessionResource, title: 'Review' }],
			});
		});

		test('keeps the displayed nested subagent target until its activity animation changes the label', async () => {
			const contexts: unknown[] = [];
			const action = store.add(new Action('openSubagent', 'Open Subagent', undefined, true, context => { contexts.push(context); }));
			const context: IOpenSubagentChatContext = {
				chatResource: 'vendor-chat:/parent', parentSessionResource: 'agent-host-copilotcli:/session', isActive: true,
				activeToolCallId: 'first', activeToolLabel: 'Subagent: First review', activeToolIcon: Codicon.agent,
				activeToolSubagent: { title: 'First review', chatResource: 'vendor-chat:/first', isChatAvailable: true },
			};
			const item = store.add(instantiationService.createInstance(OpenSubagentChatActionViewItem, context, action, {}, false));
			const container = $('.monaco-enable-motion');
			mainWindow.document.body.appendChild(container);
			disposables.add({ dispose: () => container.remove() });
			item.render(container);
			const label = container.querySelector<HTMLElement>('.chat-subagent-pill-active-tool-label');
			assert.ok(label);
			item.setActionContext({
				...context, activeToolCallId: 'second', activeToolLabel: 'Subagent: Second review',
				activeToolSubagent: { title: 'Second review', chatResource: 'vendor-chat:/second', isChatAvailable: true },
			});
			const outgoingText = label.textContent;
			const outgoingRun = Event.toPromise(item.actionRunner.onDidRun);
			label.querySelector<HTMLElement>('.monaco-link')!.click();
			await outgoingRun;
			label.dispatchEvent(new AnimationEvent(EventType.ANIMATION_END, { animationName: 'chat-activity-label-wipe-out' }));
			const incomingText = label.textContent;
			const incomingRun = Event.toPromise(item.actionRunner.onDidRun);
			label.querySelector<HTMLElement>('.monaco-link')!.click();
			await incomingRun;

			assert.deepStrictEqual({ outgoingText, incomingText, contexts }, {
				outgoingText: 'Subagent: First review',
				incomingText: 'Subagent: Second review',
				contexts: [
					{ chatResource: 'vendor-chat:/first', parentSessionResource: context.parentSessionResource, title: 'First review' },
					{ chatResource: 'vendor-chat:/second', parentSessionResource: context.parentSessionResource, title: 'Second review' },
				],
			});
		});

		test('should show the completed child tool message in the open-chat pill', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolCallId: 'child-tool',
					toolId: 'search',
					invocationMessage: 'Search the codebase',
				}),
				pastTenseMessage: 'Searched the codebase',
				state,
			};

			part.trackToolState(childTool);
			const executing = getOpenChatContext(part)?.activeToolLabel;
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			assert.deepStrictEqual({
				executing,
				completed: getOpenChatContext(part)?.activeToolLabel,
			}, {
				executing: 'Search the codebase',
				completed: 'Searched the codebase',
			});
		});

		test('should not show success messages for skipped or denied child tools', () => {
			const labels = [];
			for (const reason of [ToolConfirmKind.Skipped, ToolConfirmKind.Denied] as const) {
				const part = createPart(createMockToolInvocation({
					toolSpecificData: {
						kind: 'subagent',
						chatResource: 'ahp-chat://subagent/test/tool-call',
						isActive: true,
					},
				}), createMockRenderContext(false));
				const state = observableValue<IChatToolInvocation.State>('state', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
				const tool: IChatToolInvocation = {
					...createMockToolInvocation({ toolId: 'create_file', invocationMessage: 'Creating example.ts' }),
					pastTenseMessage: 'Created example.ts',
					state,
				};
				part.trackToolState(tool);
				state.set({ type: IChatToolInvocation.StateKind.Cancelled, reason, parameters: undefined }, undefined);
				labels.push(getOpenChatContext(part)?.activeToolLabel);
				part.trackToolState({
					...createMockSerializedToolInvocation({ toolId: 'create_file' }),
					invocationMessage: 'Creating example.ts',
					pastTenseMessage: 'Created example.ts',
					isConfirmed: { type: reason },
				});
				labels.push(getOpenChatContext(part)?.activeToolLabel);
			}
			assert.deepStrictEqual(labels, Array(4).fill('Creating example.ts'));
		});

		test('should restore the latest serialized child tool in the open-chat pill', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
					isActive: true,
					activity: 'reasoning',
				}
			}), createMockRenderContext(false));

			for (const toolCallId of ['first-child', 'latest-child']) {
				part.appendToolInvocation({
					...createMockSerializedToolInvocation({ toolId: 'search' }),
					toolCallId,
					toolSpecificData: { kind: 'search' },
					invocationMessage: `Search ${toolCallId}`,
					pastTenseMessage: `Searched ${toolCallId}`,
				}, 0);
			}

			const context = getOpenChatContext(part);
			assert.deepStrictEqual({
				toolCallId: context?.activeToolCallId,
				label: context?.activeToolLabel,
				icon: context?.activeToolIcon?.id,
			}, {
				toolCallId: 'latest-child',
				label: 'Searched latest-child',
				icon: 'search',
			});
		});

		test('should restore an older active tool when the newest tool completes first', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const firstState = observableValue('firstState', createState(IChatToolInvocation.StateKind.Executing));
			const secondState = observableValue('secondState', createState(IChatToolInvocation.StateKind.Executing));
			part.trackToolState({
				...createMockToolInvocation({
					toolCallId: 'first-tool',
					toolId: 'search',
					invocationMessage: 'Search the codebase',
				}),
				state: firstState,
			});
			part.trackToolState({
				...createMockToolInvocation({
					toolCallId: 'second-tool',
					toolId: 'read_file',
					invocationMessage: 'Read package.json',
				}),
				state: secondState,
			});

			secondState.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			assert.deepStrictEqual(getOpenChatContext(part) && {
				activeToolCallId: getOpenChatContext(part)?.activeToolCallId,
				activeToolLabel: getOpenChatContext(part)?.activeToolLabel,
			}, {
				activeToolCallId: 'first-tool',
				activeToolLabel: 'Search the codebase',
			});
		});

		test('should show working for markdown and preserve the most recent tool for reasoning', () => {
			const parentData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				chatResource: 'ahp-chat://subagent/test/tool-call',
				isActive: true,
			};
			const parentState = observableValue('parentState', createState(IChatToolInvocation.StateKind.Executing));
			const parentTool = {
				...createMockToolInvocation({ toolSpecificData: parentData }),
				state: parentState,
			};
			const part = createPart(parentTool, createMockRenderContext(false));
			const childState = observableValue('childState', createState(IChatToolInvocation.StateKind.Executing));
			part.trackToolState({
				...createMockToolInvocation({
					toolCallId: 'child-tool',
					toolId: 'search',
					invocationMessage: 'Search the codebase',
				}),
				state: childState,
			});
			childState.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			const afterTool = getOpenChatContext(part);

			parentData.activity = 'reasoning';
			parentState.set({ ...parentState.get() }, undefined);
			const duringReasoning = getOpenChatContext(part);
			parentData.activity = 'markdown';
			parentState.set({ ...parentState.get() }, undefined);
			const duringMarkdown = getOpenChatContext(part);

			assert.deepStrictEqual({
				afterTool: afterTool?.activeToolLabel,
				duringReasoning: duringReasoning?.activeToolLabel,
				duringMarkdown: duringMarkdown?.activeToolLabel,
			}, {
				afterTool: 'Search the codebase',
				duringReasoning: 'Search the codebase',
				duringMarkdown: undefined,
			});
		});

		test('should prefer terminal intention over the raw command invocation message', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));

			const terminalTool = createMockToolInvocation({
				toolCallId: 'terminal-tool',
				invocationMessage: 'Running `grep -rn activeToolLabel src/vs/sessions`',
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			(terminalTool as { toolSpecificData: IChatToolInvocation['toolSpecificData'] }).toolSpecificData = {
				kind: 'terminal',
				commandLine: {
					original: 'grep -rn activeToolLabel src/vs/sessions',
					toolEdited: undefined,
					userEdited: undefined,
				},
				intention: 'Find active tool rendering',
				language: 'bash',
			};
			part.trackToolState(terminalTool);

			assert.strictEqual(getOpenChatContext(part)?.activeToolLabel, 'Find active tool rendering');
		});

		test('should wait for a provisional tool label to gain invocation detail', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool = {
				...createMockToolInvocation({
					toolCallId: 'read-tool',
					toolId: 'read_file',
					invocationMessage: 'Read',
				}),
				state,
			};

			part.trackToolState(childTool);
			const provisional = getOpenChatContext(part)?.activeToolLabel;
			childTool.invocationMessage = 'Reading package.json';
			state.set({ ...state.get() }, undefined);

			assert.deepStrictEqual({
				provisional,
				formed: getOpenChatContext(part)?.activeToolLabel,
			}, {
				provisional: undefined,
				formed: 'Reading package.json',
			});
		});

		test('should keep the previous tool visible until the streaming tool is formed', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			part.trackToolState(createMockToolInvocation({
				toolCallId: 'previous-tool',
				toolId: 'search',
				invocationMessage: 'Searching the workspace',
				stateType: IChatToolInvocation.StateKind.Executing,
			}));
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Streaming));
			const childTool = {
				...createMockToolInvocation({
					toolCallId: 'streaming-tool',
					toolId: 'read_file',
					invocationMessage: 'Reading package.json',
				}),
				state,
			};

			part.trackToolState(childTool);
			const streaming = getOpenChatContext(part);
			state.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.deepStrictEqual({
				streamingToolCallId: streaming?.activeToolCallId,
				streamingLabel: streaming?.activeToolLabel,
				formedToolCallId: getOpenChatContext(part)?.activeToolCallId,
				formedLabel: getOpenChatContext(part)?.activeToolLabel,
			}, {
				streamingToolCallId: 'previous-tool',
				streamingLabel: 'Searching the workspace',
				formedToolCallId: 'streaming-tool',
				formedLabel: 'Reading package.json',
			});
		});

		test('should keep collapsed animated content out of keyboard navigation', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			const animationContent = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation-inner');
			const button = getSubagentPill(part);
			assert.ok(animationContainer);
			assert.ok(animationContent);
			assert.ok(button);

			const collapsedInert = animationContent.inert;
			const collapsedAriaExpanded = getPillButton(button).getAttribute('aria-expanded');
			button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();

			assert.deepStrictEqual({
				collapsedInert,
				collapsedAriaExpanded,
				expandedInert: animationContent.inert,
				expandedAriaExpanded: getPillButton(button).getAttribute('aria-expanded'),
			}, {
				collapsedInert: true,
				collapsedAriaExpanded: 'false',
				expandedInert: false,
				expandedAriaExpanded: 'true',
			});
		});

		test('should fully hide inline details after repeated toggles while streaming', () => {
			const part = createPart(createMockToolInvocation(), createMockRenderContext(false));
			part.domNode.classList.add('monaco-reduce-motion');
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			const button = getSubagentPill(part);
			assert.ok(animationContainer);
			assert.ok(button);

			const states = Array.from({ length: 4 }, () => {
				button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();
				return {
					expanded: part.expanded.get(),
					visible: mainWindow.getComputedStyle(animationContainer).visibility === 'visible',
					hasHeight: animationContainer.getBoundingClientRect().height > 0,
				};
			});
			assert.deepStrictEqual(states, [
				{ expanded: true, visible: true, hasHeight: true },
				{ expanded: false, visible: false, hasHeight: false },
				{ expanded: true, visible: true, hasHeight: true },
				{ expanded: false, visible: false, hasHeight: false },
			]);
		});

		test('should show pill activity for an in-progress subagent even when the response is complete', () => {
			const toolInvocation = createMockToolInvocation({ stateType: IChatToolInvocation.StateKind.Executing });
			const context = createMockRenderContext(true);

			const part = createPart(toolInvocation, context);

			assert.ok(part.domNode.querySelector('.chat-subagent-pill-widget.chat-subagent-running'));
		});

		test('should not shimmer for a completed subagent while the response is in progress', () => {
			const toolInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Completed task',
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			assert.deepStrictEqual({
				isActive: part.getIsActive(),
				hasShimmer: !!part.domNode.querySelector('.chat-thinking-title-shimmer'),
			}, {
				isActive: false,
				hasShimmer: false,
			});
		});

		test('should show pill activity while Agent Host reports an active child chat after tool completion', () => {
			const toolInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					isActive: true,
					description: 'Running child chat',
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			assert.deepStrictEqual({
				isActive: part.getIsActive(),
				hasActivity: !!part.domNode.querySelector('.chat-subagent-pill-widget.chat-subagent-running'),
			}, {
				isActive: true,
				hasActivity: true,
			});
		});

		test('should start collapsed', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should be collapsed by default');
		});
	});

	suite('Title extraction', () => {
		test('should extract title with agent name from toolSpecificData', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Searching the codebase',
					agentName: 'CodeSearchAgent',
					prompt: 'Search for authentication'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const labelElement = button;
			const buttonText = labelElement?.textContent ?? button.textContent ?? '';
			assert.ok(buttonText.includes('CodeSearchAgent'), 'Title should include agent name');
			assert.ok(buttonText.includes('Searching the codebase'), 'Title should include description');
		});

		test('should label the subagent without a generic agent prefix', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task'
					// no agentName
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const labelElement = button;
			const buttonText = labelElement?.textContent ?? button.textContent ?? '';
			assert.ok(buttonText.includes('Working on task'));
			assert.ok(getPillButton(button).getAttribute('aria-label')?.includes('subagent details'));
		});
	});

	suite('Late metadata updates', () => {
		// The parent subagent tool is often constructed before
		// `subagent_started` (which carries the real agentName) arrives.
		// The autorun in `watchToolCompletion` re-reads metadata when state
		// changes and updates the title if the description transitioned from
		// the default placeholder to a real value, or if the agentName
		// changed to a real value. These tests cover that branch directly.

		function getTitleText(part: ChatSubagentContentPart): string {
			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const labelElement = button;
			return labelElement?.textContent ?? button.textContent ?? '';
		}

		function getSettableState(toolInvocation: IChatToolInvocation): ReturnType<typeof observableValue<IChatToolInvocation.State>> {
			return toolInvocation.state as ReturnType<typeof observableValue<IChatToolInvocation.State>>;
		}

		function setToolSpecificData(toolInvocation: IChatToolInvocation, data: IChatSubagentToolInvocationData): void {
			(toolInvocation as { toolSpecificData: IChatSubagentToolInvocationData }).toolSpecificData = data;
		}

		test('should publish a provider display name that arrives after initial rendering', () => {
			const toolInvocation = createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
				toolSpecificData: {
					kind: 'subagent',
					description: 'Review current branch',
					agentName: 'code-reviewer',
					chatResource: 'ahp-chat://subagent/test/code-reviewer',
				}
			});
			const part = createPart(toolInvocation, createMockRenderContext(false));
			const before = getOpenChatContext(part)?.agentType;

			setToolSpecificData(toolInvocation, {
				kind: 'subagent',
				description: 'Review current branch',
				agentDisplayName: 'Code Reviewer',
				agentName: 'code-reviewer',
				chatResource: 'ahp-chat://subagent/test/code-reviewer',
			});
			getSettableState(toolInvocation).set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.deepStrictEqual({
				before,
				after: getOpenChatContext(part)?.agentType,
			}, {
				before: 'code-reviewer',
				after: 'Code Reviewer',
			});
		});

		test('default description with no agentName → real description arrives later → title updates', () => {
			const toolInvocation = createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
				toolSpecificData: { kind: 'subagent' /* no description, no agentName */ }
			});
			const context = createMockRenderContext(false);
			const part = createPart(toolInvocation, context);

			assert.ok(getTitleText(part).includes('Running subagent'));

			// Late metadata: real description arrives via ChatToolCallContentChanged
			setToolSpecificData(toolInvocation, { kind: 'subagent', description: 'Searching the codebase' });
			getSettableState(toolInvocation).set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.ok(getTitleText(part).includes('Searching the codebase'), 'Title should reflect the new description');
		});

		test('real description already set → agentName arrives later → title updates (regression)', () => {
			const toolInvocation = createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
				toolSpecificData: { kind: 'subagent', description: 'Searching the codebase' /* no agentName */ }
			});
			const context = createMockRenderContext(false);
			const part = createPart(toolInvocation, context);

			assert.ok(getTitleText(part).includes('Searching the codebase'), 'Title should start with the real description');
			assert.ok(!getTitleText(part).includes('CodeSearchAgent'), 'Title should not yet have agent name');

			// Late metadata: agentName arrives via subagent_started after the
			// description has already been set (the bug we fixed).
			setToolSpecificData(toolInvocation, { kind: 'subagent', description: 'Searching the codebase', agentName: 'CodeSearchAgent' });
			getSettableState(toolInvocation).set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.ok(getTitleText(part).includes('CodeSearchAgent'), 'Title should reflect the new agent name');
		});

		test('agentName already set → empty agentName arrives → title NOT cleared', () => {
			const toolInvocation = createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
				toolSpecificData: { kind: 'subagent', description: 'Searching the codebase', agentName: 'CodeSearchAgent' }
			});
			const context = createMockRenderContext(false);
			const part = createPart(toolInvocation, context);

			assert.ok(getTitleText(part).includes('CodeSearchAgent'), 'Title should start with the agent name');

			// A subsequent update arrives with no agentName field — the part
			// must NOT clear the previously-set name.
			setToolSpecificData(toolInvocation, { kind: 'subagent', description: 'Searching the codebase' });
			getSettableState(toolInvocation).set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.ok(getTitleText(part).includes('CodeSearchAgent'), 'Title should still have the agent name');
		});

		test('real description already set → no further changes → title preserved', () => {
			const toolInvocation = createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
				toolSpecificData: { kind: 'subagent', description: 'Searching the codebase', agentName: 'CodeSearchAgent' }
			});
			const context = createMockRenderContext(false);
			const part = createPart(toolInvocation, context);

			const before = getTitleText(part);

			// Trigger the autorun without changing toolSpecificData.
			getSettableState(toolInvocation).set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.strictEqual(getTitleText(part), before, 'Title should be unchanged when no metadata changed');
		});
	});

	suite('State management', () => {
		test('should start as active', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			assert.strictEqual(part.getIsActive(), true, 'Should start as active');
		});

		test('markAsInactive should update isActive state', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			part.markAsInactive();

			assert.deepStrictEqual({
				isActive: part.getIsActive(),
				animationEnabled: part.domNode.classList.contains('chat-collapsible-content-animated'),
			}, {
				isActive: false,
				animationEnabled: true,
			});
		});

		test('forced inactive state freezes timing for a terminal parent response', () => {
			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				isActive: true,
				description: 'Working on task',
				chatResource: 'ahp-chat://subagent/test/tool-call',
				startedAt: Date.now() - 5000,
			};
			const part = createPart(createMockToolInvocation({ toolSpecificData }), createMockRenderContext(false));

			part.markAsInactive(true);

			assert.deepStrictEqual({
				isActive: toolSpecificData.isActive,
				hasDuration: typeof toolSpecificData.duration === 'number' && toolSpecificData.duration >= 5000,
				contextDuration: getOpenChatContext(part)?.duration,
			}, {
				isActive: false,
				hasDuration: true,
				contextDuration: toolSpecificData.duration,
			});
		});

		test('forced inactive state freezes serialized subagent timing', () => {
			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				isActive: true,
				description: 'Restored task',
				chatResource: 'ahp-chat://subagent/test/restored',
				startedAt: Date.now() - 5000,
			};
			const part = createPart(createMockSerializedToolInvocation({
				toolSpecificData,
				isComplete: true,
			}), createMockRenderContext(true));

			part.markAsInactive(true);

			assert.deepStrictEqual({
				isActive: toolSpecificData.isActive,
				hasDuration: typeof toolSpecificData.duration === 'number' && toolSpecificData.duration >= 5000,
				contextDuration: getOpenChatContext(part)?.duration,
			}, {
				isActive: false,
				hasDuration: true,
				contextDuration: toolSpecificData.duration,
			});
		});

		test('a started child remains active after the parent response has completed', async () => {
			actionViewItemService.actionViewItemFactory = (action, options, service) =>
				service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
			const data: IChatSubagentToolInvocationData = {
				kind: 'subagent', hasStarted: true, isActive: true, isChatAvailable: true,
				description: 'Late child', chatResource: 'ahp-chat://subagent/test/late-child',
				startedAt: Date.now() - 5000,
			};
			const invocation = new ChatToolInvocation(
				{ toolSpecificData: data },
				{ id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal },
				'late-child', undefined, {},
			);
			await invocation.didExecuteTool(undefined);
			const context = createMockRenderContext(true);
			const part = createPart(invocation, {
				...context,
				element: { ...context.element, setVote: () => { } } as IChatResponseViewModel,
			});
			const pill = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-widget');
			assert.ok(pill);
			const presentation = () => ({
				active: part.getIsActive(),
				reportedActive: data.isActive,
				pillOnly: part.domNode.classList.contains('chat-subagent-open-chat-only'),
				running: pill.classList.contains('chat-subagent-running'),
				canOpen: getPillButton(pill).getAttribute('aria-disabled') === 'false',
				announcesCompletion: getPillButton(pill).getAttribute('aria-label')?.includes('Subagent completed'),
			});
			part.markAsInactive(true);
			const afterParent = presentation();
			data.isActive = false;
			data.duration = 5000;
			invocation.notifyToolSpecificDataChanged();
			const afterChild = presentation();
			data.isActive = true;
			data.duration = undefined;
			invocation.notifyToolSpecificDataChanged();

			const running = { active: true, reportedActive: true, pillOnly: true, running: true, canOpen: true, announcesCompletion: false };
			assert.deepStrictEqual({ afterParent, afterChild, afterFollowUp: presentation() }, {
				afterParent: running,
				afterChild: { active: false, reportedActive: false, pillOnly: true, running: false, canOpen: true, announcesCompletion: true },
				afterFollowUp: running,
			});
		});

		test('stops immediately when the parent response becomes terminal', () => {
			const onDidChange = disposables.add(new Emitter<ChatResponseModelChangeReason>());
			let isComplete = false;
			const baseContext = createMockRenderContext(false);
			const baseElement = baseContext.element as IChatResponseViewModel;
			const context: IChatContentPartRenderContext = {
				...baseContext,
				element: {
					...baseElement,
					model: {
						...baseElement.model,
						onDidChange: onDidChange.event,
					} as IChatResponseViewModel['model'],
					get isComplete() { return isComplete; },
					get isCanceled() { return false; },
					setVote: () => { },
				},
			};
			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				isActive: true,
				description: 'Working on task',
				chatResource: 'ahp-chat://subagent/test/tool-call',
				startedAt: Date.now() - 5000,
			};
			const part = createPart(createMockToolInvocation({ toolSpecificData }), context);

			isComplete = true;
			onDidChange.fire({ reason: 'completedRequest' });

			assert.deepStrictEqual({
				isActive: part.getIsActive(),
				toolIsActive: toolSpecificData.isActive,
				hasDuration: typeof toolSpecificData.duration === 'number' && toolSpecificData.duration >= 5000,
			}, {
				isActive: false,
				toolIsActive: false,
				hasDuration: true,
			});
		});

		test('markAsInactive should remove streaming class', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Expand to trigger wrapper creation
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();

			part.markAsInactive();

			const wrapper = getWrapperElement(part);
			if (wrapper) {
				assert.strictEqual(wrapper.classList.contains('chat-thinking-streaming'), false,
					'Streaming class should be removed after markAsInactive');
			}
		});

		test('markAsInactive should collapse the part', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// First expand
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();

			// Verify expanded
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false);

			part.markAsInactive();

			// Should collapse when inactive
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should be collapsed after markAsInactive');
		});

		test('markAsInactive should change default description to past tense', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					// no description — should use the default "Running subagent"
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Before marking inactive, title should show "Running subagent"
			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const labelBefore = button;
			const textBefore = labelBefore?.textContent ?? button.textContent ?? '';
			assert.ok(textBefore.includes('Running subagent'), 'Title should show "Running subagent" before completion');

			part.markAsInactive();

			// After marking inactive, title should show "Ran subagent"
			const labelAfter = button;
			const textAfter = labelAfter?.textContent ?? button.textContent ?? '';
			assert.ok(textAfter.includes('Ran subagent'), 'Title should show "Ran subagent" after completion');
			assert.ok(!textAfter.includes('Running subagent'), 'Title should no longer show "Running subagent"');
		});

		test('markAsInactive should keep custom description unchanged', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Searching the codebase',
					agentName: 'Explorer',
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			part.markAsInactive();

			// After marking inactive, title should still show the custom description
			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const label = button;
			const text = label?.textContent ?? button.textContent ?? '';
			assert.ok(text.includes('Searching the codebase'), 'Title should keep custom description after completion');
		});

		test('completed subagent pills should stop their spinner and announce completion', () => {
			// Enable the showCheckmarks setting so the check icon is visible
			const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
			configService.setUserConfiguration(AccessibilityWorkbenchSettingId.ShowChatCheckmarks, true);

			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			part.markAsInactive();

			const button = getSubagentPill(part);
			assert.deepStrictEqual({
				spinner: !!button?.querySelector('.monaco-pixel-spinner'),
				completed: button && getPillButton(button).getAttribute('aria-label')?.includes('Subagent completed'),
			}, { spinner: false, completed: true });
		});
	});

	suite('Serialized invocation', () => {
		test('should handle serialized tool invocation', () => {
			const serializedInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Completed task',
					agentName: 'FinishedAgent',
					prompt: 'Original prompt',
					result: 'Task completed successfully'
				}
			});
			const context = createMockRenderContext(true); // isComplete = true

			const part = createPart(serializedInvocation, context);

			// Should already be inactive since it's serialized
			assert.strictEqual(part.getIsActive(), false, 'Serialized invocation should be inactive');
		});
	});

	suite('hasSameContent', () => {
		test('should not reuse the visual part for a child tool invocation', () => {
			const toolInvocation = createMockToolInvocation({ subAgentInvocationId: 'subagent-123' });
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const otherInvocation = createMockToolInvocation({
				toolId: 'some-tool',
				subAgentInvocationId: 'subagent-123'
			});

			const result = part.hasSameContent(otherInvocation, [], context.element);
			assert.strictEqual(result, false);
		});

		test('should return false for tool invocation with different subAgentInvocationId', () => {
			const toolInvocation = createMockToolInvocation({ subAgentInvocationId: 'subagent-123' });
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const otherInvocation = createMockToolInvocation({
				toolId: 'some-tool',
				subAgentInvocationId: 'subagent-456'
			});

			const result = part.hasSameContent(otherInvocation, [], context.element);
			assert.strictEqual(result, false, 'Should not match tool invocation with different subAgentInvocationId');
		});

		test('should return true for runSubagent tool using toolCallId as effective ID', () => {
			const sharedToolCallId = 'shared-tool-call-id';
			const toolInvocation = createMockToolInvocation({
				toolId: RunSubagentTool.Id,
				toolCallId: sharedToolCallId,
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context, toolInvocation.toolCallId);

			const otherInvocation = createMockToolInvocation({
				toolId: RunSubagentTool.Id,
				toolCallId: sharedToolCallId,
			});

			const result = part.hasSameContent(otherInvocation, [], context.element);
			assert.strictEqual(result, true, 'Should match runSubagent tool using toolCallId as effective ID');
		});

		test('should not reuse the visual part for grouped markdown', () => {
			const toolInvocation = createMockToolInvocation({ toolCallId: 'subagent-123' });
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const markdownContent: IChatMarkdownContent = {
				kind: 'markdownContent',
				content: { value: '<vscode_codeblock_uri subAgentInvocationId="subagent-123">file:///test.txt</vscode_codeblock_uri>' }
			};

			const result = part.hasSameContent(markdownContent, [], context.element);
			assert.strictEqual(result, false);
		});
	});

	suite('Streaming behavior', () => {
		test('should show loading spinner while streaming', () => {
			const toolInvocation = createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.Streaming
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const button = getSubagentPill(part);
			assert.ok(button?.querySelector('.monaco-pixel-spinner'), 'Should show the shared pill spinner while streaming');
		});
	});

	suite('Expand/collapse', () => {
		test('inline pill details are keyboard accessible and become a child-chat link in place', () => {
			const data: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Review lifecycle',
				agentName: 'Explore',
				prompt: 'Review the lifecycle and report any problems.',
			};
			const tool = new ChatToolInvocation(
				{ invocationMessage: 'Reviewing lifecycle', toolSpecificData: data },
				{ id: RunSubagentTool.Id, displayName: 'Run subagent', modelDescription: 'Run subagent', source: ToolDataSource.Internal },
				'keyboard-subagent', undefined, {},
			);
			const part = createPart(tool, createMockRenderContext(false, URI.parse('agent-host-copilotcli:/session')));
			const pill = getSubagentPill(part);
			assert.ok(pill);
			part.focus();
			const focused = mainWindow.document.activeElement === getPillButton(pill);
			const activate = (key: string, keyCode: number) => {
				for (const type of ['keydown', 'keyup']) {
					getPillButton(pill).dispatchEvent(new mainWindow.KeyboardEvent(type, { key, keyCode, bubbles: true }));
				}
			};
			activate('Enter', 13);
			const opened = {
				expanded: getPillButton(pill).getAttribute('aria-expanded'),
				hasPrompt: part.domNode.textContent?.includes(data.prompt!),
				controlsDetails: getPillButton(pill).getAttribute('aria-controls') === part.domNode.querySelector('.chat-collapsible-content-animation')?.id,
			};
			activate(' ', 32);
			const collapsed = getPillButton(pill).getAttribute('aria-expanded');
			activate('Enter', 13);
			data.chatResource = 'ahp-chat://subagent/Y29waWxvdGNsaTovc2Vzc2lvbg/keyboard-subagent';
			tool.notifyToolSpecificDataChanged();

			assert.deepStrictEqual({
				focused,
				opened,
				collapsed,
				samePill: getSubagentPill(part) === pill,
				link: {
					expanded: getPillButton(pill).getAttribute('aria-expanded'),
					enabled: getPillButton(pill).getAttribute('aria-disabled'),
					inlineExpanded: part.expanded.get(),
					opensChat: getPillButton(pill).getAttribute('aria-label')?.startsWith('Open subagent chat: Review lifecycle'),
				},
			}, {
				focused: true,
				opened: { expanded: 'true', hasPrompt: true, controlsDetails: true },
				collapsed: 'false',
				samePill: true,
				link: { expanded: null, enabled: 'false', inlineExpanded: false, opensChat: true },
			});
		});

		test('should toggle expansion when button is clicked', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Initially collapsed
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'));

			// Click to expand
			const button = getSubagentPill(part);
			assert.ok(button, 'Should have expand button');
			button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();

			// Should be expanded
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should be expanded after clicking button');

			// Click again to collapse
			button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();

			// Should be collapsed again
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'),
				'Should be collapsed after clicking button again');
		});

		test('should have proper aria-expanded attribute', () => {
			const toolInvocation = createMockToolInvocation();
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const button = getSubagentPill(part);
			assert.ok(button, 'Button should exist');
			assert.strictEqual(getPillButton(button).getAttribute('aria-expanded'), 'false', 'Should have aria-expanded="false" when collapsed');

			// Expand
			button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();

			assert.strictEqual(getPillButton(button).getAttribute('aria-expanded'), 'true', 'Should have aria-expanded="true" when expanded');
		});
	});

	suite('Lazy rendering', () => {
		test('should defer prompt/result rendering until expanded when initially complete', () => {
			const serializedInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Completed task',
					agentName: 'FinishedAgent',
					prompt: 'Original prompt for the task',
					result: 'Task completed successfully'
				}
			});
			const context = createMockRenderContext(true); // isComplete = true

			const part = createPart(serializedInvocation, context);

			// Content should be collapsed - no wrapper content initially visible
			// Just verify that the domNode has the collapsed class
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should be collapsed initially');

			// Expand to trigger lazy rendering
			const button = getSubagentPill(part);
			assert.ok(button, 'Expand button should exist');
			button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();

			// After expanding, the content containers should be rendered
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false, 'Should be expanded');

			// Verify prompt and result sections exist in the expanded content
			const wrapperContent = part.domNode.querySelector('.chat-used-context-list');
			assert.ok(wrapperContent, 'Wrapper content should exist after expand');

			// Check that sections were inserted
			const sections = wrapperContent.querySelectorAll('.chat-subagent-section');
			assert.ok(sections.length >= 2, 'Should have prompt and result sections after expand');
		});

		test('should not render wrapper content while subagent is running (truly collapsed)', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Running task',
					agentName: 'RunningAgent',
					prompt: 'Prompt text'
				},
				stateType: IChatToolInvocation.StateKind.Streaming
			});
			const context = createMockRenderContext(false); // Not complete

			const part = createPart(toolInvocation, context);

			// Should be collapsed with just the title visible
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should be collapsed while running');

			// Wrapper content should not be initialized yet (lazy)
			const wrapperContent = part.domNode.querySelector('.chat-used-context-list');
			assert.strictEqual(wrapperContent, null, 'Wrapper content should not be rendered while running and collapsed');
		});

		test('should show prompt on expand when no tool items yet', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Starting task',
					agentName: 'RunningAgent',
					prompt: 'This is the prompt to execute'
				},
				stateType: IChatToolInvocation.StateKind.Streaming
			});
			const context = createMockRenderContext(false); // Not complete

			const part = createPart(toolInvocation, context);

			// Initially collapsed with no content
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should be collapsed initially');
			let wrapperContent = part.domNode.querySelector('.chat-used-context-list');
			assert.strictEqual(wrapperContent, null, 'Wrapper should not exist initially');

			// Expand
			const button = getSubagentPill(part);
			assert.ok(button, 'Expand button should exist');
			button.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();

			// Wrapper should now exist and be visible
			wrapperContent = part.domNode.querySelector('.chat-used-context-list');
			assert.ok(wrapperContent, 'Wrapper should exist after expand');

			// Prompt section should be rendered
			const promptSection = wrapperContent.querySelector('.chat-subagent-section');
			assert.ok(promptSection, 'Prompt section should be visible after expand');
		});
	});

	suite('Current running tool activity', () => {
		for (const initiallyComplete of [false, true]) {
			test(`retains only the most recent completed nested subagent observer (initiallyComplete=${initiallyComplete})`, async () => {
				const parent = createMockToolInvocation({ toolSpecificData: { kind: 'subagent', isActive: true } });
				const part = createPart(parent, createMockRenderContext(false));
				const children = Array.from({ length: 32 }, (_, index) => {
					const state = observableValue('nestedState', createState(initiallyComplete ? IChatToolInvocation.StateKind.Completed : IChatToolInvocation.StateKind.Executing));
					assert.ok(state instanceof BaseObservable);
					const data: IChatSubagentToolInvocationData = { kind: 'subagent', description: `Nested ${index}`, isChatAvailable: false };
					return {
						state,
						data,
						tool: {
							...createMockToolInvocation({ toolId: 'task', toolCallId: `nested-${index}`, subAgentInvocationId: parent.toolCallId, toolSpecificData: data }),
							state,
						},
						observerCount: () => state.debugGetObservers().size,
					};
				});
				const totalObservers = () => children.reduce((total, child) => total + child.observerCount(), 0);
				const retainedCounts: number[] = [];
				for (const child of children) {
					part.trackToolState(child.tool);
					if (!initiallyComplete) {
						child.state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
					}
					await Promise.resolve();
					retainedCounts.push(totalObservers());
				}
				part.trackToolState(createMockToolInvocation({
					toolId: 'search', invocationMessage: 'Search', stateType: IChatToolInvocation.StateKind.Completed,
				}));
				await Promise.resolve();
				const afterGenericTool = totalObservers();
				const latest = children[children.length - 1];
				latest.data.chatResource = 'vendor-chat:/latest';
				latest.data.isChatAvailable = true;
				latest.state.set({ ...latest.state.get() }, undefined);
				const latestTarget = getOpenChatContext(part)?.activeToolSubagent;
				part.trackToolState(createMockToolInvocation({
					toolId: 'read_file', invocationMessage: 'Read source.ts', stateType: IChatToolInvocation.StateKind.Completed,
				}));
				await Promise.resolve();

				assert.deepStrictEqual({
					retainedCounts, afterGenericTool, latestTarget, afterSuperseded: totalObservers(),
				}, {
					retainedCounts: Array(32).fill(1),
					afterGenericTool: 1,
					latestTarget: { title: 'Nested 31', chatResource: 'vendor-chat:/latest', isChatAvailable: true },
					afterSuperseded: 0,
				});
			});
		}

		test('keeps an older active nested subagent observed until it completes', async () => {
			const parent = createMockToolInvocation();
			const part = createPart(parent, createMockRenderContext(false));
			const state = observableValue('nestedState', createState(IChatToolInvocation.StateKind.Executing));
			assert.ok(state instanceof BaseObservable);
			part.trackToolState({
				...createMockToolInvocation({
					toolId: 'task', toolCallId: 'nested', subAgentInvocationId: parent.toolCallId,
					toolSpecificData: { kind: 'subagent', description: 'Nested review' },
				}),
				state,
			});
			part.trackToolState(createMockToolInvocation({
				toolId: 'read_file', invocationMessage: 'Read source.ts', stateType: IChatToolInvocation.StateKind.Completed,
			}));
			await Promise.resolve();
			const activeObservers = state.debugGetObservers().size;
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			await Promise.resolve();

			assert.deepStrictEqual({ activeObservers, completedObservers: state.debugGetObservers().size }, { activeObservers: 1, completedObservers: 0 });
		});

		test('batches presentation while reconstructing terminal tool history', () => {
			instantiationService.stub(IMarkdownRendererService, mockMarkdownRenderer);
			const parentTool = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const part = createPart(parentTool, createMockRenderContext(false));
			markdownRenderCount = 0;

			part.beginToolPresentationBatch();
			for (let index = 0; index < 128; index++) {
				const tool = createMockToolInvocation({
					toolId: 'readFile',
					toolCallId: `child-${index}`,
					subAgentInvocationId: parentTool.toolCallId,
					stateType: IChatToolInvocation.StateKind.Completed,
					invocationMessage: `Completed tool ${index}`
				});
				part.appendToolInvocation(tool, index);
			}

			const rendersDuringBatch = markdownRenderCount;
			part.endToolPresentationBatch();
			const rendersAfterBatch = markdownRenderCount;
			const button = getSubagentPill(part);
			assert.ok(button);
			const titleAfterBatch = button?.textContent ?? button.textContent ?? '';
			const toolStateTracking = (part as unknown as { _toolStateTracking: { size: number } })._toolStateTracking;
			const trackedTerminalToolCount = toolStateTracking.size;

			const liveTool = createMockToolInvocation({
				toolId: 'searchFiles',
				toolCallId: 'live-child',
				subAgentInvocationId: parentTool.toolCallId,
				stateType: IChatToolInvocation.StateKind.Executing,
				invocationMessage: 'Searching live files'
			});
			part.appendToolInvocation(liveTool, 128);
			const titleAfterLiveTool = button?.textContent ?? button.textContent ?? '';

			assert.deepStrictEqual({
				rendersDuringBatch,
				rendersAfterBatch,
				trackedTerminalToolCount,
				rendersAfterLiveTool: markdownRenderCount,
				titleAfterBatchIncludesLatestTool: titleAfterBatch.includes('Completed tool 127'),
				titleAfterLiveToolIncludesLatestTool: titleAfterLiveTool.includes('Searching live files'),
			}, {
				rendersDuringBatch: 0,
				rendersAfterBatch: 1,
				trackedTerminalToolCount: 0,
				rendersAfterLiveTool: 2,
				titleAfterBatchIncludesLatestTool: true,
				titleAfterLiveToolIncludesLatestTool: true,
			});
		});

		test('batches grouped hook presentation updates', () => {
			instantiationService.stub(IMarkdownRendererService, mockMarkdownRenderer);
			const parentTool = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const part = createPart(parentTool, createMockRenderContext(false));
			const hookPart: IChatHookPart = {
				kind: 'hook',
				hookType: 'PreToolUse',
				systemMessage: 'Warning',
				toolDisplayName: 'Search',
				subAgentInvocationId: parentTool.toolCallId,
			};
			markdownRenderCount = 0;

			part.beginToolPresentationBatch();
			for (let index = 0; index < 32; index++) {
				part.appendHookItem(() => ({ domNode: mainWindow.document.createElement('div') }), hookPart);
			}
			const rendersDuringBatch = markdownRenderCount;
			part.endToolPresentationBatch();

			assert.deepStrictEqual({
				rendersDuringBatch,
				rendersAfterBatch: markdownRenderCount,
				activity: getOpenChatContext(part)?.activeToolLabel,
			}, {
				rendersDuringBatch: 0,
				rendersAfterBatch: 1,
				activity: 'Warning for Search',
			});
		});

		test('should update title with current running tool invocation message', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Add a child tool invocation
			const childTool = createMockToolInvocation({
				toolId: 'readFile',
				subAgentInvocationId: toolInvocation.subAgentInvocationId,
				stateType: IChatToolInvocation.StateKind.Executing,
				invocationMessage: 'Reading config.ts'
			});

			part.appendToolInvocation(childTool, 0);

			// The title should include the current running tool message
			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const labelElement = button;
			const buttonText = labelElement?.textContent ?? button.textContent ?? '';
			assert.ok(buttonText.includes('Reading config.ts'), 'Title should include current running tool message');
		});

		test('updates a subagent tool row when its MCP icon arrives', () => {
			instantiationService.stub(IMarkdownRendererService, mockMarkdownRenderer);
			const parent = createMockToolInvocation({ toolSpecificData: { kind: 'subagent', description: 'Working on task' } });
			const part = createPart(parent, createMockRenderContext(false));
			const child = new ChatToolInvocation(
				{ invocationMessage: 'Search tools' },
				{ id: 'search', displayName: 'Search tools', modelDescription: 'Search tools', source: ToolDataSource.Internal },
				'child-mcp', parent.toolCallId, undefined,
			);
			part.appendToolInvocation(child, 0);
			getSubagentPill(part)!.querySelector<HTMLElement>('.chat-subagent-pill-content')!.click();
			const icon = () => part.domNode.querySelector('.chat-thinking-tool-wrapper > .chat-thinking-icon.codicon-search-compact, .chat-thinking-tool-wrapper > .chat-thinking-icon.codicon-mcp-compact')?.className;
			const before = icon();
			child.updateIcon(Codicon.mcp);
			assert.deepStrictEqual([before, icon()], [
				'chat-thinking-icon codicon codicon-search-compact',
				'chat-thinking-icon codicon codicon-mcp-compact',
			]);
		});

		test('should show latest tool when multiple tools are added', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Add first tool
			const firstTool = createMockToolInvocation({
				toolId: 'readFile',
				subAgentInvocationId: toolInvocation.subAgentInvocationId,
				stateType: IChatToolInvocation.StateKind.Executing,
				invocationMessage: 'Reading file1.ts'
			});
			part.appendToolInvocation(firstTool, 0);

			// Add second tool
			const secondTool = createMockToolInvocation({
				toolId: 'searchFiles',
				subAgentInvocationId: toolInvocation.subAgentInvocationId,
				stateType: IChatToolInvocation.StateKind.Executing,
				invocationMessage: 'Searching for patterns'
			});
			part.appendToolInvocation(secondTool, 1);

			const button = getSubagentPill(part);
			assert.ok(button, 'Should have collapse button');
			const labelElement = button;
			const buttonText = labelElement?.textContent ?? button.textContent ?? '';
			// Should show the latest tool message
			assert.ok(buttonText.includes('Searching for patterns'), 'Title should include latest tool message');
		});

		test('should keep showing running tool when another tool completes', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Add first tool (will complete)
			const firstToolState = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const firstTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'readFile',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: firstToolState,
				invocationMessage: 'Reading file1.ts'
			};
			part.trackToolState(firstTool);

			// Add second tool (will keep running)
			const secondToolState = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const secondTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'searchFiles',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: secondToolState,
				invocationMessage: 'Searching for patterns'
			};
			part.trackToolState(secondTool);

			// Verify title shows second tool
			const button = getSubagentPill(part);
			assert.ok(button, 'Button should exist');
			const labelElement = button;
			let buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Searching for patterns'), 'Title should show second tool');

			// Complete the first tool
			firstToolState.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			// Title should still show the second tool (which is still running and owns the title)
			buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Searching for patterns'), 'Title should still show second tool after first completes');
		});

		test('should keep title when tool is cancelled', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Add a tool that will be cancelled
			const toolState = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'readFile',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: toolState,
				invocationMessage: 'Reading file.ts'
			};
			part.trackToolState(childTool);

			// Verify title includes tool message
			const button = getSubagentPill(part);
			assert.ok(button, 'Button should exist');
			const labelElement = button;
			let buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Reading file.ts'), 'Title should include tool message while running');

			// Cancel the tool
			toolState.set(createState(IChatToolInvocation.StateKind.Cancelled), undefined);

			// Title should still include the tool message (persists like thinking part)
			buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Reading file.ts'),
				'Title should still include tool message after cancellation');
		});

		test('should return to the still-running tool when the newest tool completes', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// First tool starts
			const firstToolState = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const firstTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'readFile',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: firstToolState,
				invocationMessage: 'Reading file1.ts'
			};
			part.trackToolState(firstTool);

			// Verify title shows first tool
			const button = getSubagentPill(part);
			assert.ok(button, 'Button should exist');
			const labelElement = button;
			let buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Reading file1.ts'), 'Title should show first tool');

			// Second tool starts and becomes the current title
			const secondToolState = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const secondTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'searchFiles',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: secondToolState,
				invocationMessage: 'Searching for patterns'
			};
			part.trackToolState(secondTool);

			// Verify title shows second tool
			buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Searching for patterns'), 'Title should show second tool');

			// Second tool completes
			secondToolState.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Reading file1.ts'),
				'Activity should return to the tool that is still running');
		});
	});

	suite('appendEditItem', () => {
		test('should append markdown item to expanded subagent part', () => {
			const toolInvocation = createMockToolInvocation({
				subAgentInvocationId: 'test-subagent-id',
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Expand the part first
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false, 'Should be expanded');

			// Create a mock DOM node for the markdown
			const markdownDomNode = mainWindow.document.createElement('div');
			markdownDomNode.className = 'chat-codeblock-button';
			markdownDomNode.textContent = 'file.ts';

			let disposeCallCount = 0;
			const mockDisposable = { dispose: () => { disposeCallCount++; } };

			// Append markdown item
			part.appendEditItem(
				() => ({ domNode: markdownDomNode, disposable: mockDisposable }),
				'codeblock-123',
			);

			// Verify the markdown was appended
			const wrapper = getWrapperElement(part);
			assert.ok(wrapper, 'Wrapper should exist');
			const appendedElement = wrapper.querySelector('.chat-codeblock-button');
			assert.ok(appendedElement, 'Appended markdown element should exist in wrapper');
			assert.strictEqual(appendedElement.textContent, 'file.ts', 'Should have correct content');
		});

		test('should not render markdown item when part is collapsed', () => {
			const toolInvocation = createMockToolInvocation({
				subAgentInvocationId: 'test-subagent-defer',
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Part is collapsed by default
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should start collapsed');

			let factoryCalled = false;
			const markdownDomNode = mainWindow.document.createElement('div');
			markdownDomNode.className = 'deferred-edit';
			markdownDomNode.textContent = 'deferred.ts';

			const mockDisposable = { dispose: () => { } };

			// Append markdown item while collapsed - factory should not be called
			part.appendEditItem(
				() => {
					factoryCalled = true;
					return { domNode: markdownDomNode, disposable: mockDisposable };
				},
				'codeblock-deferred',
			);

			// Factory should not be called when collapsed
			assert.strictEqual(factoryCalled, false, 'Factory should not be called when collapsed');
		});

		test('should append multiple markdown items with same codeblock ID', () => {
			const toolInvocation = createMockToolInvocation({
				subAgentInvocationId: 'test-subagent-dedup',
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Expand the part
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();

			const sharedCodeblockId = 'codeblock-same-id';

			// Append first item
			const firstNode = mainWindow.document.createElement('div');
			firstNode.className = 'first-item';
			firstNode.textContent = 'first item content';
			part.appendEditItem(
				() => ({ domNode: firstNode, disposable: { dispose: () => { } } }),
				sharedCodeblockId,
			);

			// Append second item with same codeblock ID
			const secondNode = mainWindow.document.createElement('div');
			secondNode.className = 'second-item';
			secondNode.textContent = 'second item content';
			part.appendEditItem(
				() => ({ domNode: secondNode, disposable: { dispose: () => { } } }),
				sharedCodeblockId,
			);

			// Both items are added (no built-in deduplication by codeblock ID)
			const wrapper = getWrapperElement(part);
			assert.ok(wrapper, 'Wrapper should exist');
			const firstItems = wrapper.querySelectorAll('.first-item');
			const secondItems = wrapper.querySelectorAll('.second-item');
			// Implementation does not deduplicate - both items exist
			assert.strictEqual(firstItems.length, 1, 'First item should exist');
			assert.strictEqual(secondItems.length, 1, 'Second item should exist');
		});

		test('should handle multiple different codeblock IDs', () => {
			const toolInvocation = createMockToolInvocation({
				subAgentInvocationId: 'test-subagent-multi',
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Expand the part
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();

			// Append first item
			const firstNode = mainWindow.document.createElement('div');
			firstNode.className = 'item-one';
			firstNode.textContent = 'first item content';
			part.appendEditItem(
				() => ({ domNode: firstNode, disposable: { dispose: () => { } } }),
				'codeblock-1',
			);

			// Append second item with different ID
			const secondNode = mainWindow.document.createElement('div');
			secondNode.className = 'item-two';
			secondNode.textContent = 'second item content';
			part.appendEditItem(
				() => ({ domNode: secondNode, disposable: { dispose: () => { } } }),
				'codeblock-2',
			);

			// Both should exist
			const wrapper = getWrapperElement(part);
			assert.ok(wrapper, 'Wrapper should exist');
			assert.ok(wrapper.querySelector('.item-one'), 'First item should exist');
			assert.ok(wrapper.querySelector('.item-two'), 'Second item should exist');
		});
	});

	suite('Auto-expand on confirmation', () => {
		test('should auto-expand when tool state becomes WaitingForConfirmation', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});

			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Verify initially collapsed
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should start collapsed');

			// Create a tool invocation that starts in executing state, then changes to WaitingForConfirmation
			const stateObservable = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'readFile',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable,
				invocationMessage: 'Reading file'
			};

			// Track this tool's state (this registers observers)
			part.trackToolState(childTool);

			// Should still be collapsed since tool is executing, not waiting for confirmation
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should still be collapsed when tool is executing');

			// Now change state to WaitingForConfirmation
			stateObservable.set(createState(IChatToolInvocation.StateKind.WaitingForConfirmation), undefined);

			// Should auto-expand when tool needs confirmation
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should auto-expand when tool needs confirmation');
		});

		test('should publish the pending confirmation count to the open-chat pill', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool = { ...createMockToolInvocation({ toolId: 'first' }), state };
			part.enableCarouselMode(() => { }, () => { }, (_tool, currentState) => currentState.type === IChatToolInvocation.StateKind.WaitingForConfirmation);
			part.trackToolState(childTool);

			state.set(createState(IChatToolInvocation.StateKind.WaitingForConfirmation), undefined);
			const pending = getOpenChatContext(part)?.confirmationCount;
			state.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.deepStrictEqual({
				pending,
				afterConfirmation: getOpenChatContext(part)?.confirmationCount,
			}, {
				pending: 1,
				afterConfirmation: 0,
			});
		});

		test('persistent progress omits carousel placeholders but retains named activity and confirmation counts', () => {
			const snapshots = [false, true].map(suppressProgressShimmer => {
				const parent = createMockToolInvocation({
					toolSpecificData: { kind: 'subagent', description: 'Review rendering', isActive: true, hasStarted: true },
				});
				const part = createPart(parent, { ...createMockRenderContext(false), suppressProgressShimmer });
				const first = createMockToolInvocation({
					toolId: 'terminal', invocationMessage: 'Run the rendering tests',
					stateType: IChatToolInvocation.StateKind.WaitingForConfirmation,
				});
				const secondState = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
				const second = { ...createMockToolInvocation({ toolId: 'read', invocationMessage: 'Read the renderer' }), state: secondState };
				const queued: string[] = [];
				part.enableCarouselMode(() => { }, tool => queued.push(tool.toolId), (_tool, state) => state.type === IChatToolInvocation.StateKind.WaitingForConfirmation);
				part.trackToolState(first);
				part.trackToolState(second);
				const snapshot = () => ({
					placeholder: part.domNode.querySelector('.chat-subagent-confirmation-placeholder')?.textContent,
					count: getOpenChatContext(part)?.confirmationCount,
					activity: part.domNode.querySelector('.chat-subagent-pill-active-tool-label')?.textContent,
				});
				const onePending = snapshot();
				secondState.set(createState(IChatToolInvocation.StateKind.WaitingForConfirmation), undefined);
				const twoPending = snapshot();
				secondState.set(createState(IChatToolInvocation.StateKind.Executing), undefined);
				return { onePending, twoPending, oneRemaining: snapshot(), queued };
			});
			assert.deepStrictEqual(snapshots, [false, true].map(persistent => ({
				onePending: { placeholder: persistent ? undefined : '1 pending confirmation', count: 1, activity: 'Read the renderer' },
				twoPending: { placeholder: persistent ? undefined : '2 pending confirmations', count: 2, activity: 'Read the renderer' },
				oneRemaining: { placeholder: persistent ? undefined : '1 pending confirmation', count: 1, activity: 'Read the renderer' },
				queued: ['terminal', 'read'],
			})));
		});

		test('should stay collapsed when the carousel owns a rich subagent confirmation', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Install npm dependencies',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));
			const state = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool = { ...createMockToolInvocation({ toolId: 'terminal' }), state };
			part.enableCarouselMode(() => { }, () => { }, (_tool, currentState) => currentState.type === IChatToolInvocation.StateKind.WaitingForConfirmation);
			part.trackToolState(childTool);

			state.set(createState(IChatToolInvocation.StateKind.WaitingForConfirmation), undefined);

			assert.deepStrictEqual({
				collapsed: part.domNode.classList.contains('chat-used-context-collapsed'),
				confirmationCount: getOpenChatContext(part)?.confirmationCount,
			}, {
				collapsed: true,
				confirmationCount: 1,
			});
		});

		test('highlights a completed parent pill when its retained subagent needs approval', () => {
			actionViewItemService.actionViewItemFactory = (action, options, service) =>
				service.createInstance(OpenSubagentChatActionViewItem, undefined, action, options, true);
			const part = createPart(createMockToolInvocation({
				stateType: IChatToolInvocation.StateKind.Completed,
				toolSpecificData: {
					kind: 'subagent',
					description: 'Retained review',
					chatResource: 'ahp-chat://subagent/test/tool-call',
					isChatAvailable: true,
					hasStarted: true,
					isActive: true,
				},
			}), createMockRenderContext(true));
			const state = observableValue('childState', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const childTool = { ...createMockToolInvocation({ toolId: 'terminal' }), state };
			part.enableCarouselMode(() => { }, () => { }, (_tool, currentState) => currentState.type === IChatToolInvocation.StateKind.WaitingForConfirmation);
			part.trackToolState(childTool);
			const pill = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-widget');
			assert.ok(pill);
			const waiting = {
				highlighted: pill.classList.contains('chat-subagent-needs-confirmation'),
				pending: pill.classList.contains('chat-subagent-confirmation-pending'),
				shimmer: !!part.domNode.querySelector('.shimmer-progress'),
			};
			part.setConfirmationActive(true);
			const active = pill.classList.contains('chat-subagent-confirmation-active');
			state.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			assert.deepStrictEqual({
				waiting, active,
				highlightedAfterApproval: pill.classList.contains('chat-subagent-needs-confirmation'),
			}, {
				waiting: { highlighted: true, pending: true, shimmer: false },
				active: true,
				highlightedAfterApproval: false,
			});
		});

		test('should distinguish the active confirmation from pending confirmations', () => {
			const part = createPart(createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					chatResource: 'ahp-chat://subagent/test/tool-call',
				}
			}), createMockRenderContext(false));

			part.setConfirmationActive(true);
			const active = getOpenChatContext(part)?.confirmationActive;
			part.setConfirmationActive(false);

			assert.deepStrictEqual({
				active,
				inactive: getOpenChatContext(part)?.confirmationActive,
			}, {
				active: true,
				inactive: false,
			});
		});

		test('should refresh the open-chat timing when the subagent stops', () => {
			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Working on task',
				chatResource: 'ahp-chat://subagent/test/tool-call',
				isChatAvailable: true,
				isActive: true,
				startedAt: 1000,
			};
			const toolInvocation = createMockToolInvocation({
				toolSpecificData,
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const state = observableValue('state', toolInvocation.state.get());
			(toolInvocation as unknown as { state: typeof state }).state = state;
			const part = createPart(toolInvocation, createMockRenderContext(false));

			toolSpecificData.isActive = false;
			toolSpecificData.duration = 5000;
			state.set({ ...state.get() }, undefined);

			assert.deepStrictEqual(getOpenChatContext(part), {
				chatResource: 'ahp-chat://subagent/test/tool-call',
				isChatAvailable: true,
				parentSessionResource: 'chat-session://test/session1',
				title: 'Working on task',
				confirmationCount: 0,
				confirmationActive: false,
				startedAt: 1000,
				duration: 5000,
				isActive: false,
				isError: false,
			});
		});

		test('should stop tracking a tool invocation once it reaches a terminal state', async () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			const stateObservable = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'readFile',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable,
				invocationMessage: 'Reading file'
			};

			part.trackToolState(childTool);
			const observerCount = () => (stateObservable as unknown as BaseObservable<IChatToolInvocation.State>).debugGetObservers().size;
			assert.strictEqual(observerCount(), 1, 'Tracking autorun should observe the tool state');

			// Complete the tool; disposal of the tracking autorun is deferred via a microtask.
			stateObservable.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			await Promise.resolve();

			assert.strictEqual(observerCount(), 0, 'Tracking autorun should be disposed once the tool reaches a terminal state');
		});

		test('should auto-collapse when confirmation is addressed', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Create a tool invocation that is waiting for confirmation
			const stateObservable = observableValue('state', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'runInTerminal',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable,
				invocationMessage: 'Run npm install'
			};

			// Track this tool's state
			part.trackToolState(childTool);

			// Should be expanded now
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should be expanded when waiting for confirmation');

			// Now simulate confirmation being addressed (tool moves to executing)
			stateObservable.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			// Should auto-collapse after confirmation is addressed
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'),
				'Should auto-collapse after confirmation is addressed');
		});

		test('should not auto-collapse if user manually expanded', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// User manually expands
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();

			// Should be expanded
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false, 'Should be expanded after user click');

			// Create a tool that goes through confirmation cycle
			const stateObservable = observableValue('state', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'runInTerminal',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable,
				invocationMessage: 'Run npm install'
			};

			// Track this tool's state
			part.trackToolState(childTool);

			// Confirm the tool (move to executing)
			stateObservable.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			// Since user manually expanded, it should stay expanded
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should stay expanded when user manually expanded');
		});

		test('should respect manual expansion after auto-expand', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Verify initially collapsed
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should start collapsed');

			// Create a tool that needs confirmation
			const stateObservable = observableValue('state', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'runInTerminal',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable,
				invocationMessage: 'Run npm install'
			};

			part.trackToolState(childTool);

			// Should auto-expand
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should auto-expand for confirmation');

			// User manually collapses
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should collapse after user click');

			// User manually expands again
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should expand after second user click');

			// Confirm the tool (move to executing)
			stateObservable.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			// Since user manually re-expanded after auto-expand, should stay expanded
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should stay expanded when user manually re-expanded after auto-expand');
		});

		test('should resume auto-collapse after user manually expands then collapses', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// First confirmation cycle - user manually expands
			const stateObservable1 = observableValue('state1', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const childTool1: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'runInTerminal',
					toolCallId: 'tool1',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable1,
				invocationMessage: 'First tool'
			};

			part.trackToolState(childTool1);

			// Should auto-expand for first confirmation
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should auto-expand for first confirmation');

			// User manually collapses
			const button = getSubagentPill(part);
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should collapse after user click');

			// User manually expands (this sets userManuallyExpanded = true)
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should expand after user re-expands');

			// Complete first tool (should not auto-collapse since user manually expanded)
			stateObservable1.set(createState(IChatToolInvocation.StateKind.Completed), undefined);
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should stay expanded after first tool completes (user manually expanded)');

			// User manually collapses again (this resets userManuallyExpanded)
			button?.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'), 'Should collapse after user manually collapses');

			// Second confirmation cycle - should auto-collapse now since userManuallyExpanded was reset
			const stateObservable2 = observableValue('state2', createState(IChatToolInvocation.StateKind.WaitingForConfirmation));
			const childTool2: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'runInTerminal',
					toolCallId: 'tool2',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable2,
				invocationMessage: 'Second tool'
			};

			part.trackToolState(childTool2);

			// Should auto-expand for second confirmation
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false,
				'Should auto-expand for second confirmation');

			// Complete second tool - should auto-collapse since userManuallyExpanded was reset by the earlier collapse
			stateObservable2.set(createState(IChatToolInvocation.StateKind.Executing), undefined);
			assert.ok(part.domNode.classList.contains('chat-used-context-collapsed'),
				'Should auto-collapse after second confirmation is addressed (userManuallyExpanded was reset)');
		});

		test('should clear current running tool message when tool completes', () => {
			const toolInvocation = createMockToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Working on task',
					agentName: 'TestAgent'
				}
			});
			const context = createMockRenderContext(false);

			const part = createPart(toolInvocation, context);

			// Create a tool that will complete
			const stateObservable = observableValue('state', createState(IChatToolInvocation.StateKind.Executing));
			const childTool: IChatToolInvocation = {
				...createMockToolInvocation({
					toolId: 'readFile',
					subAgentInvocationId: toolInvocation.subAgentInvocationId
				}),
				state: stateObservable,
				invocationMessage: 'Reading config.ts'
			};

			part.trackToolState(childTool);

			// Verify title includes tool message
			const button = getSubagentPill(part);
			assert.ok(button, 'Button should exist');
			const labelElement = button;
			let buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Reading config.ts'), 'Title should include tool message while running');

			// Complete the tool
			stateObservable.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			// Title should still include the tool message (persists like thinking part)
			buttonText = labelElement?.textContent ?? button?.textContent ?? '';
			assert.ok(buttonText.includes('Reading config.ts'),
				'Title should still include tool message after completion');
		});
	});

	suite('Model name tooltip', () => {
		// Hover content may be a plain string or an IMarkdownString; normalize to text for assertions.
		const hoverText = (content: unknown): string => {
			if (typeof content === 'string') {
				return content;
			}
			if (isMarkdownString(content)) {
				return content.value;
			}
			return '';
		};

		function captureHovers(): { element: HTMLElement; readonly content: string }[] {
			const hovers: { element: HTMLElement; readonly content: string }[] = [];
			mockHoverService.setupDelayedHover = (element, options) => {
				hovers.push({
					element,
					get content() { return hoverText((typeof options === 'function' ? options() : options).content); },
				});
				return { dispose: () => { } };
			};
			return hovers;
		}

		test('should set up hover with model name from serialized toolSpecificData', () => {
			const setupDelayedHoverCalls = captureHovers();

			const serializedInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Completed task',
					agentName: 'TestAgent',
					prompt: 'Do the thing',
					result: 'Done',
					modelName: 'GPT-4o'
				}
			});
			const context = createMockRenderContext(true);

			createPart(serializedInvocation, context);

			// Should have set up a hover with the model name
			const modelHover = setupDelayedHoverCalls.find(c => c.content.includes('GPT-4o'));
			assert.ok(modelHover, 'Should set up hover with model name');
		});

		test('should not set up hover when no model name is available', () => {
			const setupDelayedHoverCalls = captureHovers();

			const serializedInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Completed task',
					agentName: 'TestAgent',
					prompt: 'Do the thing',
					result: 'Done',
					// no modelName
				}
			});
			const context = createMockRenderContext(true);

			createPart(serializedInvocation, context);

			// Should not have set up any hover with model info
			const modelHover = setupDelayedHoverCalls.find(c => c.content.includes('Model:'));
			assert.strictEqual(modelHover, undefined, 'Should not set up model hover when no model name');
		});

		test('should set up hover when tool completes and toolSpecificData has modelName', () => {
			const setupDelayedHoverCalls = captureHovers();

			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Working on task',
				agentName: 'TestAgent',
				prompt: 'Do stuff',
			};

			const toolInvocation = createMockToolInvocation({
				toolSpecificData,
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const context = createMockRenderContext(false);

			createPart(toolInvocation, context);

			// No model hover initially (no modelName yet)
			const initialHover = setupDelayedHoverCalls.find(c => c.content.includes('Model:'));
			assert.strictEqual(initialHover, undefined, 'Should not have model hover initially');

			// Simulate invoke() setting modelName on toolSpecificData
			toolSpecificData.modelName = 'Claude Sonnet 4';

			// Simulate tool completion
			const state = toolInvocation.state as ReturnType<typeof observableValue<IChatToolInvocation.State>>;
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			// Should now have a hover with the model name
			const modelHover = setupDelayedHoverCalls.find(c => c.content.includes('Claude Sonnet 4'));
			assert.ok(modelHover, 'Should set up hover with model name after completion');
		});

		test('should set up hover with credits from serialized toolSpecificData', () => {
			const setupDelayedHoverCalls = captureHovers();

			const serializedInvocation = createMockSerializedToolInvocation({
				toolSpecificData: {
					kind: 'subagent',
					description: 'Completed task',
					agentName: 'TestAgent',
					prompt: 'Do the thing',
					result: 'Done',
					modelName: 'GPT-4o',
					credits: 1.5,
				}
			});
			const context = createMockRenderContext(true);

			createPart(serializedInvocation, context);

			// Hover should mention both the model and the credit cost
			const hover = setupDelayedHoverCalls.find(c => c.content.includes('1.5') && c.content.includes('credits'));
			assert.ok(hover, 'Should set up hover with credits');
			assert.ok(hover!.content.includes('GPT-4o'), 'Hover should still include model name');
		});

		test('should update hover with credits when they arrive after completion', () => {
			const setupDelayedHoverCalls = captureHovers();

			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Working on task',
				agentName: 'TestAgent',
				prompt: 'Do stuff',
				modelName: 'GPT-4o',
			};

			const toolInvocation = createMockToolInvocation({
				toolSpecificData,
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const context = createMockRenderContext(false);

			createPart(toolInvocation, context);

			// No credits in the hover yet
			assert.strictEqual(setupDelayedHoverCalls.find(c => c.content.includes('credit')), undefined, 'Should not show credits before they are reported');

			// Credits accumulate and the subagent completes
			toolSpecificData.credits = 2;
			const state = toolInvocation.state as ReturnType<typeof observableValue<IChatToolInvocation.State>>;
			state.set(createState(IChatToolInvocation.StateKind.Completed), undefined);

			const creditHover = setupDelayedHoverCalls.find(c => c.content.includes('2') && c.content.includes('credits'));
			assert.ok(creditHover, 'Should set up hover with credits after completion');
		});

		test('should forward late credits to the open-chat pill context', () => {
			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Working on task',
				chatResource: 'ahp-chat://subagent/test/tool-call',
				isActive: true,
				startedAt: 1000,
			};
			const toolInvocation = createMockToolInvocation({
				toolSpecificData,
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const state = observableValue('state', toolInvocation.state.get());
			(toolInvocation as unknown as { state: typeof state }).state = state;
			const part = createPart(toolInvocation, createMockRenderContext(false));

			const before = getOpenChatContext(part)?.credits;

			// Credits accumulate while the subagent is still running.
			toolSpecificData.credits = 2.5;
			state.set({ ...state.get() }, undefined);

			assert.deepStrictEqual(
				{ before, after: getOpenChatContext(part)?.credits },
				{ before: undefined, after: 2.5 },
			);
		});

		test('should update hover with model name when it arrives after initial render', () => {
			const setupDelayedHoverCalls = captureHovers();

			// Agent host subagents start without a model name; it is reported
			// later via the child turns' usage events.
			const toolSpecificData: IChatSubagentToolInvocationData = {
				kind: 'subagent',
				description: 'Working on task',
				agentName: 'TestAgent',
			};

			const toolInvocation = createMockToolInvocation({
				toolSpecificData,
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const context = createMockRenderContext(false);

			createPart(toolInvocation, context);

			// No model in the hover yet
			assert.strictEqual(setupDelayedHoverCalls.find(c => c.content.includes('Model')), undefined, 'Should not show a model before one is reported');

			// Model name arrives while the subagent is still running
			toolSpecificData.modelName = 'Claude Sonnet 4';
			const state = toolInvocation.state as ReturnType<typeof observableValue<IChatToolInvocation.State>>;
			state.set(createState(IChatToolInvocation.StateKind.Executing), undefined);

			const modelHover = setupDelayedHoverCalls.find(c => c.content.includes('Claude Sonnet 4'));
			assert.ok(modelHover, 'Should set up hover with model name after it arrives');
		});

		test('Folded mode preserves manually opened subagent across markAsInactive while Compact collapses it', () => {
			const foldedTool = createMockToolInvocation({
				toolSpecificData: { kind: 'subagent', description: 'Working on task', agentName: 'TestAgent' },
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const foldedContext = {
				...createMockRenderContext(false),
				suppressProgressShimmer: true,
				progressPolicy: getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Folded, ThinkingDisplayMode.Collapsed),
			};
			const foldedPart = createPart(foldedTool, foldedContext);
			const foldedButton = foldedPart.domNode.querySelector<HTMLElement>('.chat-subagent-pill-content');
			foldedButton?.click();
			assert.strictEqual(foldedPart.expanded.get(), true, 'Folded subagent should expand on manual click');
			assert.strictEqual(foldedPart.isUserExpanded, true, 'Folded subagent should record manual expansion');

			foldedPart.markAsInactive(true);
			assert.strictEqual(foldedPart.expanded.get(), true, 'Folded subagent should stay expanded after completion');
			assert.strictEqual(foldedPart.isUserExpanded, true, 'Folded subagent should retain manual expansion flag');

			// Virtualized/recreated part bound to the same invocation model should remount expanded
			const rebuiltFoldedPart = createPart(foldedTool, foldedContext);
			assert.strictEqual(rebuiltFoldedPart.expanded.get(), true, 'Rebuilt Folded subagent should remount expanded');
			assert.strictEqual(rebuiltFoldedPart.isUserExpanded, true, 'Rebuilt Folded subagent should retain isUserExpanded');

			const compactTool = createMockToolInvocation({
				toolSpecificData: { kind: 'subagent', description: 'Working on task', agentName: 'TestAgent' },
				stateType: IChatToolInvocation.StateKind.Executing,
			});
			const compactContext = {
				...createMockRenderContext(false),
				suppressProgressShimmer: true,
				progressPolicy: getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Compact, ThinkingDisplayMode.CollapsedPreview),
			};
			const compactPart = createPart(compactTool, compactContext);
			compactPart.domNode.querySelector<HTMLElement>('.chat-subagent-pill-content')?.click();
			assert.strictEqual(compactPart.expanded.get(), true, 'Compact subagent should expand on manual click');

			compactPart.markAsInactive(true);
			assert.strictEqual(compactPart.expanded.get(), false, 'Compact subagent should collapse on completion');
			assert.strictEqual(compactPart.isUserExpanded, false, 'Compact subagent should clear manual expansion flag on collapse');
		});
	});
});
