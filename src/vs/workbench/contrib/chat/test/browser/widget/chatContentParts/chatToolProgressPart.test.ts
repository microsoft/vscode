/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $ } from '../../../../../../../base/browser/dom.js';
import { DeferredPromise, retry, timeout } from '../../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ISettableObservable, observableValue } from '../../../../../../../base/common/observable.js';
import { IRenderedMarkdown, MarkdownRenderOptions, renderAsPlaintext, renderMarkdown } from '../../../../../../../base/browser/markdownRenderer.js';
import { IMarkdownString, MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { ILinkPresentation, ILinkPresentationService } from '../../../../../../../platform/dataChannel/common/dataChannel.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { STREAMING_TOOL_DISPLAY_INTERVAL_MS } from '../../../../../../../platform/agentHost/common/streamingToolCallDisplay.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IWorkbenchEnvironmentService } from '../../../../../../services/environment/common/environmentService.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { createFileStat } from '../../../../../../test/common/workbenchTestServices.js';
import { ExplorerFolderContext } from '../../../../../files/common/files.js';
import { IChatMarkdownAnchorService } from '../../../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { IChatContentPartRenderContext, InlineTextModelCollection } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatProgressContentPart } from '../../../../browser/widget/chatContentParts/chatProgressContentPart.js';
import { ChatContentMarkdownRenderer } from '../../../../browser/widget/chatContentMarkdownRenderer.js';
import { rawMarkdownToString } from '../../../../browser/agentSessions/agentHost/stateToProgressAdapter.js';
import { ChatAutomationConfiguredResultSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatAutomationConfiguredResultSubPart.js';
import { ChatSessionTargetResultPillSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatSessionTargetResultPillSubPart.js';
import { ChatToolInvocationPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolInvocationPart.js';
import { ChatToolConfirmationCarouselPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolConfirmationCarouselPart.js';
import { BaseChatToolInvocationSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolInvocationSubPart.js';
import { ChatToolProgressSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolProgressPart.js';
import { ChatToolStreamingSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolStreamingSubPart.js';
import { hasToolInvocationError, isAskQuestionsToolInvocation, isMcpToolInvocation } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolPartUtilities.js';
import { DiffEditorPool, EditorPool } from '../../../../browser/widget/chatContentParts/chatContentCodePools.js';
import { IChatAutomationConfiguredData, IChatSessionTargetData, IChatTerminalToolInvocationData, IChatToolInvocation, IChatToolInvocationSerialized, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import { ChatToolInvocation } from '../../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { ILanguageModelsService } from '../../../../common/languageModels.js';
import { CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID } from '../../../../common/constants.js';
import { ToolDataSource, type ToolDataSource as ToolDataSourceType } from '../../../../common/tools/languageModelToolsService.js';
import { CollapsibleListPool } from '../../../../browser/widget/chatContentParts/chatReferencesContentPart.js';
import { IChatTodoListService } from '../../../../common/tools/chatTodoListService.js';
import { MockChatWidgetService } from '../mockChatWidget.js';
import '../../../../browser/widget/media/chat.css';

class TestChatProgressContentPart extends ChatProgressContentPart {
	setActive(active: boolean): void {
		this.setShimmerActive(active);
	}
}

class TestToolInvocationSubPart extends BaseChatToolInvocationSubPart {
	readonly domNode = mainWindow.document.createElement('div');
	codeblocks = [];

	constructor(toolInvocation: IChatToolInvocation, terminalData: IChatTerminalToolInvocationData) {
		super(toolInvocation);
		this.domNode.dataset.terminalToolSessionId = terminalData.terminalToolSessionId ?? '';
	}
}

const mockTodoListService = {
	_serviceBrand: undefined,
	onDidUpdateTodos: Event.None,
	getTodos: () => [],
	setTodos() { },
	migrateTodos() { },
} satisfies IChatTodoListService;

suite('ChatToolProgressSubPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let disposables: DisposableStore;
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;
	let mockMarkdownRenderer: IMarkdownRenderer;
	let mockAnchorService: IChatMarkdownAnchorService;
	let mockHoverService: IHoverService;
	let mockConfigurationService: TestConfigurationService;
	let mockEditorPool: EditorPool;
	let sessionLinkPresentation: ISettableObservable<ILinkPresentation | undefined>;

	function createRenderContext(isComplete: boolean = false): IChatContentPartRenderContext {
		const mockElement: Partial<IChatResponseViewModel> = {
			isComplete,
			id: 'test-response-id',
			sessionResource: URI.parse('chat-session://test/session1'),
			setVote: () => { },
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

	function createStreamingToolInvocation(streamingMessage: string, isAttachedToThinking: boolean = false): IChatToolInvocation {
		const state = observableValue<IChatToolInvocation.State>('state', {
			type: IChatToolInvocation.StateKind.Streaming,
			partialInput: observableValue('partialInput', {}),
			streamingMessage: observableValue('streamingMessage', streamingMessage)
		});
		return {
			...createToolInvocation({ invocationMessage: streamingMessage }),
			isAttachedToThinking,
			state,
		};
	}

	function createSerializedToolInvocation(options: {
		source?: ToolDataSourceType;
		toolId?: string;
		isComplete?: boolean;
		invocationMessage?: string | IMarkdownString;
		originMessage?: string | IMarkdownString;
	} = {}): IChatToolInvocationSerialized {
		return {
			presentation: undefined,
			toolSpecificData: undefined,
			originMessage: options.originMessage,
			invocationMessage: options.invocationMessage ?? 'Running tool...',
			pastTenseMessage: undefined,
			resultDetails: undefined,
			isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
			isComplete: options.isComplete ?? false,
			toolCallId: 'tool-call-id',
			toolId: options.toolId ?? 'test_tool',
			source: options.source,
			kind: 'toolInvocationSerialized'
		};
	}

	function createToolInvocation(options: {
		source?: ToolDataSourceType;
		toolId?: string;
		invocationMessage?: string | IMarkdownString;
		originMessage?: string | IMarkdownString;
		progressMessage?: string;
	} = {}): IChatToolInvocation {
		const source = options.source ?? ToolDataSource.Internal;
		const toolId = options.toolId ?? 'test_tool';
		return {
			presentation: undefined,
			toolSpecificData: undefined,
			originMessage: options.originMessage,
			invocationMessage: options.invocationMessage ?? 'Running tool...',
			pastTenseMessage: undefined,
			source,
			toolId,
			toolCallId: 'live-tool-call-id',
			state: observableValue('state', {
				type: IChatToolInvocation.StateKind.Executing,
				parameters: undefined,
				confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
				progress: observableValue('progress', { message: options.progressMessage, progress: undefined })
			}),
			toolSpecificDataKind: observableValue('test', undefined),
			isAttachedToThinking: false,
			kind: 'toolInvocation',
			toJSON: () => createSerializedToolInvocation({ source, toolId, invocationMessage: options.invocationMessage, originMessage: options.originMessage })
		};
	}

	setup(() => {
		disposables = store.add(new DisposableStore());
		instantiationService = workbenchInstantiationService(undefined, store);

		mockConfigurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, mockConfigurationService);

		mockMarkdownRenderer = {
			render: (markdown: IMarkdownString, _options?: MarkdownRenderOptions, outElement?: HTMLElement): IRenderedMarkdown => {
				const element = outElement ?? mainWindow.document.createElement('div');
				element.classList.add('rendered-markdown');
				const content = typeof markdown === 'string' ? markdown : renderAsPlaintext(markdown);
				element.textContent = content;
				return {
					element,
					dispose: () => { }
				};
			}
		};

		mockAnchorService = {
			_serviceBrand: undefined,
			register: () => ({ dispose: () => { } }),
			lastFocusedAnchor: undefined
		};
		instantiationService.stub(IChatMarkdownAnchorService, mockAnchorService);

		mockHoverService = {
			_serviceBrand: undefined,
			showHover: () => undefined,
			showDelayedHover: () => undefined,
			showAndFocusLastHover: () => { },
			hideHover: () => { },
			setupDelayedHover: () => ({ dispose: () => { } }),
			setupManagedHover: () => ({ dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } }),
			showManagedHover: () => undefined,
			isHovered: () => false,
		} as unknown as IHoverService;
		instantiationService.stub(IHoverService, mockHoverService);

		sessionLinkPresentation = observableValue<ILinkPresentation | undefined>('sessionLinkPresentation', undefined);
		instantiationService.stub(ILinkPresentationService, {
			_serviceBrand: undefined,
			onDidChangeLinkPresentationRules: Event.None,
			linkPresentationRules: [],
			registerLinkPresentationProvider: () => ({ dispose() { } }),
			registerExtensionLinkPresentationProvider: () => ({ dispose() { } }),
			getLinkPresentationRule: () => ({ id: 'test-session-links', uriPattern: /^agent-host-session:/, kind: 'session' }),
			createLinkPresentationWatcher: () => ({ presentation: sessionLinkPresentation, dispose() { } }),
		});

		mockEditorPool = {} as EditorPool;
	});

	teardown(() => {
		disposables.dispose();
		sinon.restore();
	});

	function renderToolInvocation(toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized, renderer = mockMarkdownRenderer): ChatToolInvocationPart {
		return disposables.add(new ChatToolInvocationPart(
			toolInvocation,
			createRenderContext(),
			renderer,
			{} as CollapsibleListPool,
			mockEditorPool,
			() => 500,
			undefined,
			0,
			instantiationService,
			mockTodoListService,
			mockConfigurationService,
			new MockChatWidgetService(),
		));
	}

	test('updates a standalone MCP icon without remounting its tool content', () => {
		const invocation = new ChatToolInvocation(
			{ invocationMessage: 'Search tools' },
			{ id: 'search', displayName: 'Search tools', modelDescription: 'Search tools', source: ToolDataSource.Internal },
			'call-mcp', undefined, undefined,
		);
		const part = renderToolInvocation(invocation);
		const icon = () => part.domNode.querySelector('.chat-tool-call-icon')?.className;
		const content = part.domNode.querySelector('.progress-container')?.parentElement;
		const before = icon();
		invocation.updateIcon(Codicon.mcp);
		assert.deepStrictEqual([before, icon(), !!content && part.domNode.querySelector('.progress-container')?.parentElement === content], [
			'chat-tool-call-icon codicon codicon-search-compact',
			'chat-tool-call-icon codicon codicon-mcp-compact',
			true,
		]);
	});

	test('does not retain an ordinary tool part when it becomes a parent subagent', () => {
		const invocation = createToolInvocation();
		const part = renderToolInvocation(invocation);
		(invocation as { toolSpecificData: IChatToolInvocation['toolSpecificData'] }).toolSpecificData = { kind: 'subagent' };

		assert.strictEqual(part.hasSameContent(invocation, [invocation], createRenderContext().element, 0), false);
	});

	function createPendingInvocation(toolCallId: string, title = 'Run command?'): IChatToolInvocation {
		return {
			...createToolInvocation(),
			toolCallId,
			state: observableValue<IChatToolInvocation.State>(`state-${toolCallId}`, {
				type: IChatToolInvocation.StateKind.WaitingForConfirmation,
				parameters: undefined,
				confirmationMessages: { title, message: title },
				confirm: () => { },
			}),
		};
	}

	function createExternalPart(): ChatToolInvocationPart {
		const domNode = mainWindow.document.createElement('div');
		domNode.className = 'chat-tool-invocation-part';
		return {
			domNode,
			addDisposable: (disposable: { dispose(): void }) => disposables.add(disposable),
		} as unknown as ChatToolInvocationPart;
	}

	test('confirmation carousel reports the active subagent title and invokes its reference action', () => {
		const revealed: string[] = [];
		const active: Array<string | undefined> = [];
		const carousel = disposables.add(new ChatToolConfirmationCarouselPart(() => {
			throw new Error('External tool parts should be reused');
		}, []));
		disposables.add(carousel.onDidChangeActiveSubagent(id => active.push(id)));
		carousel.addToolInvocation(createPendingInvocation('first'), 'subagent-one', 'Inspect auth flow', id => revealed.push(id), 'Open Inspect auth flow Chat', createExternalPart());
		carousel.addToolInvocation(createPendingInvocation('second'), 'subagent-two', 'Review current branch', id => revealed.push(id), 'Open Review current branch Chat', createExternalPart());

		carousel.activateFirstToolForSubagent('subagent-two');
		const agentLabel = carousel.domNode.querySelector<HTMLButtonElement>('.chat-tool-carousel-agent-label');
		agentLabel?.click();

		assert.deepStrictEqual({
			active,
			revealed,
			text: agentLabel?.textContent,
			label: agentLabel?.title,
		}, {
			active: ['subagent-one', 'subagent-two'],
			revealed: ['subagent-two'],
			text: '\u2014 Review current branch',
			label: 'Open Review current branch Chat',
		});
	});

	test('confirmation carousel moves its controls below the title when several confirmations are pending in a narrow chat', () => {
		const host = $('.interactive-session');
		// The workbench font size, which the test page does not set and the controls' width depends on.
		host.style.fontSize = '13px';
		const carouselContainer = host.appendChild($('.interactive-input-part')).appendChild($('.chat-tool-confirmation-carousel-container'));
		mainWindow.document.body.appendChild(host);
		disposables.add(toDisposable(() => host.remove()));

		const title = 'Run in terminal: Find accented title and heading characters in the documentation';
		const carousel = disposables.add(new ChatToolConfirmationCarouselPart(() => {
			throw new Error('External tool parts should be reused');
		}, []));
		const second = createPendingInvocation('second', title);
		carousel.addToolInvocation(createPendingInvocation('first', title), undefined, undefined, undefined, undefined, createExternalPart());
		carousel.addToolInvocation(second, undefined, undefined, undefined, undefined, createExternalPart());
		carouselContainer.appendChild(carousel.domNode);

		const header = carousel.domNode.querySelector<HTMLElement>('.chat-tool-carousel-overlay')!;
		const titleGroup = carousel.domNode.querySelector<HTMLElement>('.chat-tool-carousel-title-group')!;
		const controls = carousel.domNode.querySelector<HTMLElement>('.chat-tool-carousel-overlay-actions')!;
		const layoutAt = (chatWidth: number) => {
			host.style.width = `${chatWidth}px`;
			const headerBounds = header.getBoundingClientRect();
			const titleBounds = titleGroup.getBoundingClientRect();
			const controlBounds = controls.getBoundingClientRect();
			return {
				titleWiderThanControls: titleBounds.width > controlBounds.width,
				controlsBelowTitle: controlBounds.top >= titleBounds.bottom,
				controlsInsideHeader: controlBounds.left >= headerBounds.left && controlBounds.right <= headerBounds.right,
			};
		};

		const narrow = layoutAt(300);
		const wide = layoutAt(900);
		carousel.removeToolInvocation(second);
		const narrowWithOnePending = layoutAt(300);

		assert.deepStrictEqual({ narrow, wide, narrowWithOnePending }, {
			narrow: { titleWiderThanControls: true, controlsBelowTitle: true, controlsInsideHeader: true },
			wide: { titleWiderThanControls: true, controlsBelowTitle: false, controlsInsideHeader: true },
			narrowWithOnePending: { titleWiderThanControls: true, controlsBelowTitle: false, controlsInsideHeader: true },
		});
	});

	test('detects MCP tool invocations for live and serialized rows', () => {
		const mcpSource: ToolDataSourceType = {
			type: 'mcp',
			label: 'Weather MCP',
			serverLabel: 'Weather',
			instructions: undefined,
			collectionId: 'collection',
			definitionId: 'definition'
		};

		const cases = [
			isMcpToolInvocation(createToolInvocation({ source: mcpSource })),
			isMcpToolInvocation(createSerializedToolInvocation({ source: undefined, toolId: 'mcp__weather' })),
			isMcpToolInvocation(createSerializedToolInvocation({ source: ToolDataSource.Internal, toolId: 'fetch_webpage' }))
		];

		assert.deepStrictEqual(cases, [true, true, false]);
	});

	test('detects all ask-question tool names for top-level rendering', () => {
		const toolNames = ['copilot_askQuestions', 'vscode_askQuestions', 'ask_user', 'AskUserQuestion', 'request_user_input'];
		assert.deepStrictEqual(toolNames.map(toolId => isAskQuestionsToolInvocation(createToolInvocation({ toolId }))), [true, true, true, true, true]);
	});

	test('renders the automation result subpart for configured automation data', () => {
		const invocation: IChatToolInvocationSerialized = {
			...createSerializedToolInvocation({ isComplete: true }),
			toolSpecificData: {
				kind: 'automationConfigured',
				automationId: 'automation-1',
				automationName: 'Morning review',
				operation: 'created',
			},
		};
		const createInstanceStub = sinon.stub(instantiationService, 'createInstance').callsFake((_ctor, ...args) => {
			return new TestToolInvocationSubPart(args[0] as IChatToolInvocation, {
				kind: 'terminal',
				commandLine: { original: '' },
				language: 'shellscript',
			});
		});
		disposables.add(toDisposable(() => createInstanceStub.restore()));

		renderToolInvocation(invocation);

		assert.strictEqual(createInstanceStub.firstCall.args[0], ChatAutomationConfiguredResultSubPart);
	});

	test('renders a created session as a rich session link', () => {
		const updateHover = sinon.spy();
		const setupManagedHoverStub = sinon.stub(mockHoverService, 'setupManagedHover').returns({
			dispose() { },
			show() { },
			hide() { },
			update: updateHover,
		});
		disposables.add(toDisposable(() => setupManagedHoverStub.restore()));
		const runningTitle = 'Weather question session with a detailed title that is longer than sixty characters';
		sessionLinkPresentation.set({
			kind: 'session',
			title: runningTitle,
			status: { kind: 'pending', label: 'Working' },
		}, undefined);
		const part = disposables.add(instantiationService.createInstance(
			ChatSessionTargetResultPillSubPart,
			createSerializedToolInvocation({ isComplete: true }),
			{
				kind: 'sessionCreated',
				openLink: 'agent-host-session://copilot/task-a',
				label: 'Implement Task A for the current session…',
				fullTitle: 'Implement Task A for the current session and validate all of its behavior',
			} satisfies IChatSessionTargetData,
			createRenderContext(),
			mockMarkdownRenderer,
		));
		const link = part.domNode.querySelector<HTMLAnchorElement>('a.chat-rich-link');

		assert.deepStrictEqual({
			title: link?.querySelector('.chat-rich-link-title')?.textContent,
			href: link?.getAttribute('href'),
			hoverTitle: updateHover.lastCall.args[0],
			kind: link?.dataset.chatRichLinkKind,
			hasRichLink: link?.classList.contains('chat-rich-link'),
		}, {
			title: runningTitle,
			href: 'agent-host-session://copilot/task-a',
			hoverTitle: runningTitle,
			kind: 'session',
			hasRichLink: true,
		});

		sessionLinkPresentation.set({
			kind: 'session',
			title: 'Finished weather session',
			status: { kind: 'success', label: 'Completed' },
		}, undefined);
		assert.deepStrictEqual({
			title: link?.querySelector('.chat-rich-link-title')?.textContent,
			hoverTitle: updateHover.lastCall.args[0],
		}, {
			title: 'Finished weather session',
			hoverTitle: 'Finished weather session',
		});
	});

	test('owns normal and side activation for a session target result pill', () => {
		const opened: Parameters<IOpenerService['open']>[] = [];
		instantiationService.stub(IOpenerService, {
			_serviceBrand: undefined,
			open: async (...args: Parameters<IOpenerService['open']>) => {
				opened.push(args);
				return true;
			},
		});
		const part = disposables.add(instantiationService.createInstance(
			ChatSessionTargetResultPillSubPart,
			createSerializedToolInvocation({ isComplete: true }),
			{
				kind: 'sessionCreated',
				openLink: 'agent-host-session://copilot/task-a',
				label: 'Implement Task A',
			} satisfies IChatSessionTargetData,
			createRenderContext(),
			mockMarkdownRenderer,
		));
		const pill = part.domNode.querySelector<HTMLAnchorElement>('a.chat-rich-link')!;

		pill.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true, cancelable: true }));
		pill.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		pill.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true, cancelable: true }));
		pill.dispatchEvent(new mainWindow.MouseEvent('click', { altKey: true, bubbles: true, cancelable: true }));
		pill.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, altKey: true, bubbles: true, cancelable: true }));

		assert.deepStrictEqual(opened.map(([resource, options]) => [resource.toString(), options]), [
			['agent-host-session://copilot/task-a', { fromUserGesture: true, allowContributedOpeners: true, openToSide: false }],
			['agent-host-session://copilot/task-a', { fromUserGesture: true, allowContributedOpeners: true, openToSide: false }],
			['agent-host-session://copilot/task-a', { fromUserGesture: true, allowContributedOpeners: true, openToSide: false }],
			['agent-host-session://copilot/task-a', { fromUserGesture: true, allowContributedOpeners: true, openToSide: true }],
			['agent-host-session://copilot/task-a', { fromUserGesture: true, allowContributedOpeners: true, openToSide: true }],
		]);
	});

	test('renders codicon syntax in an automation name as literal text', () => {
		instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		const render = (automationName: string) => {
			const part = disposables.add(instantiationService.createInstance(
				ChatAutomationConfiguredResultSubPart,
				createSerializedToolInvocation({ isComplete: true }),
				{ kind: 'automationConfigured', automationId: 'automation-1', automationName, operation: 'created' } satisfies IChatAutomationConfiguredData,
				createRenderContext(),
				mockMarkdownRenderer,
			));
			const button = part.domNode.querySelector<HTMLElement>('.chat-open-session-button');
			return {
				text: button?.textContent,
				ariaLabel: button?.getAttribute('aria-label'),
				tabIndex: button?.tabIndex,
				calendarIconIsChild: !!button?.querySelector('.codicon-calendar'),
				// `codicon-*` on the root would restyle the label text.
				rootCarriesCodiconClass: button?.classList.contains('codicon'),
				injectedIcons: [...button?.querySelectorAll('.codicon') ?? []]
					.flatMap(el => [...el.classList]).filter(c => c.startsWith('codicon-')),
			};
		};

		assert.deepStrictEqual([render('$(error)'), render('a \\$(error) b')], [
			{
				text: 'Created an automation: $(error)',
				ariaLabel: 'Open automation $(error)',
				tabIndex: 0,
				calendarIconIsChild: true,
				rootCarriesCodiconClass: false,
				injectedIcons: ['codicon-calendar'],
			},
			{
				text: 'Created an automation: a \\$(error) b',
				ariaLabel: 'Open automation a \\$(error) b',
				tabIndex: 0,
				calendarIconIsChild: true,
				rootCarriesCodiconClass: false,
				injectedIcons: ['codicon-calendar'],
			},
		]);
	});

	test('renders configured automations as literal text without navigation in the editor window', () => {
		instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: false });
		const part = disposables.add(instantiationService.createInstance(
			ChatAutomationConfiguredResultSubPart,
			createSerializedToolInvocation({ isComplete: true }),
			{ kind: 'automationConfigured', automationId: 'automation-1', automationName: '$(error)', operation: 'updated' } satisfies IChatAutomationConfiguredData,
			createRenderContext(),
			mockMarkdownRenderer,
		));
		assert.deepStrictEqual({
			text: part.domNode.textContent,
			button: part.domNode.querySelector('.chat-open-session-button'),
			icon: part.domNode.querySelector('.codicon'),
		}, { text: 'Edited an automation: $(error)', button: null, icon: null });
	});

	test('rerenders when terminal metadata changes without changing data kind', () => {
		const state = observableValue<IChatToolInvocation.State>('state', {
			type: IChatToolInvocation.StateKind.Executing,
			parameters: undefined,
			confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
			progress: observableValue('progress', { progress: undefined }),
		});
		let terminalData: IChatTerminalToolInvocationData = {
			kind: 'terminal',
			commandLine: { original: 'echo test' },
			language: 'shellscript',
		};
		const invocation = {
			...createToolInvocation(),
			get toolSpecificData() { return terminalData; },
			state,
			toolSpecificDataKind: observableValue('kind', 'terminal'),
		} as IChatToolInvocation;
		const createInstanceStub = sinon.stub(instantiationService, 'createInstance').callsFake((_ctor, ...args) => {
			return new TestToolInvocationSubPart(args[0] as IChatToolInvocation, args[1] as IChatTerminalToolInvocationData);
		});
		disposables.add(toDisposable(() => createInstanceStub.restore()));
		const part = disposables.add(new ChatToolInvocationPart(
			invocation,
			createRenderContext(),
			mockMarkdownRenderer,
			{} as CollapsibleListPool,
			mockEditorPool,
			() => 500,
			undefined,
			0,
			instantiationService,
			mockTodoListService,
			mockConfigurationService,
			new MockChatWidgetService(),
		));
		const sessionIdBeforeUpdate = part.domNode.querySelector('[data-terminal-tool-session-id]')?.getAttribute('data-terminal-tool-session-id');

		terminalData = { ...terminalData, terminalToolSessionId: 'terminal-session' };
		state.set({ ...state.get() }, undefined);

		assert.deepStrictEqual({
			renderCount: createInstanceStub.callCount,
			sessionIdBeforeUpdate,
			sessionIdAfterUpdate: part.domNode.querySelector('[data-terminal-tool-session-id]')?.getAttribute('data-terminal-tool-session-id'),
		}, {
			renderCount: 2,
			sessionIdBeforeUpdate: '',
			sessionIdAfterUpdate: 'terminal-session',
		});
	});

	for (const persistentProgress of [false, true]) {
		for (const error of ['page.reload: net::ERR_CONNECTION_REFUSED\nCall log:\n  - waiting for navigation', true] as const) {
			test(`failure changes only the progress icon (persistent: ${persistentProgress}, error: ${error})`, () => {
				const context = { ...createRenderContext(true), suppressProgressShimmer: persistentProgress };
				const hover = sinon.spy(mockHoverService, 'setupDelayedHover');
				store.add(toDisposable(() => hover.restore()));
				const tool = createSerializedToolInvocation({ invocationMessage: 'Navigate to the local preview', originMessage: 'Browser' });
				const render = (tool: IChatToolInvocationSerialized) => disposables.add(instantiationService.createInstance(ChatToolProgressSubPart, tool, context, mockMarkdownRenderer, new Set<string>()));
				const original = render(tool);
				const failed = render({ ...tool, resultError: error });
				const label = failed.domNode.querySelector<HTMLElement>('.progress-step');
				assert.deepStrictEqual({
					card: failed.domNode.classList.contains('chat-notification-widget'),
					icon: !!failed.domNode.querySelector('.codicon-error-compact'),
					unchangedContent: label?.outerHTML === original.domNode.querySelector('.progress-step')?.outerHTML,
					label: label?.textContent,
					focusable: label?.tabIndex,
					newHover: hover.called,
				}, {
					card: false,
					icon: true,
					unchangedContent: true,
					label: 'Navigate to the local previewBrowser',
					focusable: -1,
					newHover: false,
				});
			});
		}

		test(`renders MCP attribution in running and streaming rows with persistent progress ${persistentProgress ? 'on' : 'off'}`, () => {
			const originMessage = 'GitHub (MCP Server)';
			const context = { ...createRenderContext(false), suppressProgressShimmer: persistentProgress };
			const renderer: IMarkdownRenderer = { render: (markdown, options) => renderMarkdown(markdown, options) };
			const running = disposables.add(instantiationService.createInstance(
				ChatToolProgressSubPart,
				createToolInvocation({ invocationMessage: 'Read issue', originMessage }),
				context,
				renderer,
				new Set<string>(),
			));
			const streaming = disposables.add(instantiationService.createInstance(
				ChatToolStreamingSubPart,
				{ ...createStreamingToolInvocation('Read issue'), originMessage: new MarkdownString('**GitHub** (MCP Server)') },
				context,
				renderer,
			));

			assert.deepStrictEqual([running, streaming].map(part => ({
				message: part.domNode.querySelector('.progress-step > p')?.textContent?.replaceAll('\u00a0', ' '),
				origin: part.domNode.querySelector('.chat-progress-origin')?.textContent?.replaceAll('\u00a0', ' '),
				originCount: part.domNode.querySelectorAll('.chat-progress-origin').length,
				originShimmers: !!part.domNode.querySelector('.chat-progress-origin .chat-progress-shimmer-text'),
			})), [running, streaming].map(() => ({
				message: 'Read issue',
				origin: originMessage,
				originCount: 1,
				originShimmers: false,
			})));
		});
	}

	test('recognizes tool failures from result flags and terminal exit codes', () => {
		const tool = createSerializedToolInvocation();
		assert.deepStrictEqual({
			success: hasToolInvocationError(tool),
			flag: hasToolInvocationError({ ...tool, resultError: true }),
			details: hasToolInvocationError({ ...tool, resultDetails: { input: '', output: [], isError: true } }),
			terminal: hasToolInvocationError({
				...tool, toolSpecificData: { kind: 'terminal', commandLine: { original: 'exit 2' }, language: 'sh', terminalCommandState: { exitCode: 2 } },
			}),
		}, {
			success: false,
			flag: true,
			details: true,
			terminal: true,
		});
	});

	function stubSubagentNavigation() {
		const calls: { command: string; args: unknown[] }[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(command: string, ...args: unknown[]): Promise<R | undefined> {
				calls.push({ command, args });
				return undefined;
			}
		}());
		instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		instantiationService.stub(ILanguageModelsService, {
			lookupLanguageModel: () => undefined,
			getLanguageModelIds: () => [],
			onDidChangeLanguageModels: Event.None,
		});
		return calls;
	}

	test('progress lookahead ignores earlier markdown and detects a new spinner or later markdown', () => {
		const context = createRenderContext();
		const markdown = { kind: 'markdownContent' as const, content: new MarkdownString('Earlier') };
		const progress = { kind: 'progressMessage' as const, content: new MarkdownString('Reading') };
		const next = { kind: 'progressMessage' as const, content: new MarkdownString('Searching') };
		const content = [markdown, progress, next];
		const part = disposables.add(instantiationService.createInstance(
			ChatProgressContentPart, progress, mockMarkdownRenderer, { ...context, content, contentIndex: 1 },
			undefined, undefined, undefined, undefined, undefined, undefined,
		));

		assert.deepStrictEqual({
			stillFollowedByProgress: part.hasSameContent(progress, content, context.element, 1, 0),
			nowLast: part.hasSameContent(progress, [markdown, progress], context.element, 1, 0),
			nowHidden: part.hasSameContent(progress, [...content, markdown], context.element, 1, 3),
		}, { stillFollowedByProgress: true, nowLast: false, nowHidden: false });
	});

	test('renders read and write recipients through the agent host adapter as navigable pills', async () => {
		const calls = stubSubagentNavigation();
		const context = createRenderContext();
		const renderer = instantiationService.createInstance(ChatContentMarkdownRenderer);
		const chats = ['ahp-chat:/11111111-1111-5111-8111-111111111111', 'ahp-chat:/22222222-2222-5222-8222-222222222222'];
		const part = disposables.add(instantiationService.createInstance(
			ChatProgressContentPart,
			{ content: rawMarkdownToString(`Write to agents [Renderer](${chats[0]}), [History](${chats[1]})`, 'local') },
			renderer, context, false, true, undefined, undefined, false, undefined,
		));
		const host = mainWindow.document.body.appendChild($('.interactive-item-container'));
		host.appendChild($('.value')).appendChild(part.domNode);
		disposables.add(toDisposable(() => host.remove()));
		const initialPills = part.domNode.querySelectorAll<HTMLElement>('.chat-subagent-pill-content');
		assert.deepStrictEqual(Array.from(initialPills, pill => pill.querySelector('.chat-subagent-pill-label')?.textContent), ['Renderer', 'History']);
		initialPills[0].click();
		part.updateMessage(rawMarkdownToString(`Read agent [History](${chats[1]})`, 'remote-host'));
		const updatedPills = part.domNode.querySelectorAll<HTMLElement>('.chat-subagent-pill-content');
		assert.strictEqual(updatedPills.length, 1);
		updatedPills[0].focus();
		assert.strictEqual(mainWindow.document.activeElement, updatedPills[0]);
		updatedPills[0].dispatchEvent(new mainWindow.KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
		for (const type of ['keydown', 'keyup']) {
			updatedPills[0].dispatchEvent(new mainWindow.KeyboardEvent(type, { key: 'Enter', keyCode: 13, bubbles: true }));
		}
		await timeout(0);
		assert.deepStrictEqual(calls, ['Renderer', 'History'].map((title, index) => ({
			command: CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID,
			args: [{ chatResource: chats[index], parentSessionResource: context.element.sessionResource.toString(), title }],
		})));
	});

	test('opens read and write agent links in collapsible tool titles without expanding the tool', async () => {
		const calls = stubSubagentNavigation();
		const chatResource = 'ahp-chat:/11111111-1111-5111-8111-111111111111';
		const renderer = instantiationService.createInstance(ChatContentMarkdownRenderer);
		const rendered = [];
		for (const [toolId, verb] of [['read_agent', 'Read agent'], ['write_agent', 'Write to agent']]) {
			const part = renderToolInvocation({
				...createSerializedToolInvocation({
					isComplete: true,
					toolId,
					invocationMessage: rawMarkdownToString(`${verb} [Renderer](${chatResource})`, 'local'),
				}),
				resultDetails: { input: '{}', output: [] },
			}, renderer);
			const pill = part.domNode.querySelector<HTMLElement>('.chat-query-title-part .chat-subagent-pill-content');
			assert.ok(pill, `${verb} must render its child-chat link as a pill`);
			pill.click();
			rendered.push({
				title: pill.querySelector('.chat-subagent-pill-label')?.textContent,
				expanded: part.domNode.querySelector('.chat-confirmation-widget-title')?.getAttribute('aria-expanded'),
			});
		}
		await timeout(0);
		assert.deepStrictEqual({ rendered, calls }, {
			rendered: Array(2).fill({ title: 'Renderer', expanded: 'false' }),
			calls: Array(2).fill({
				command: CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID,
				args: [{ chatResource, parentSessionResource: createRenderContext().element.sessionResource.toString(), title: 'Renderer' }],
			}),
		});
	});

	test('preserves and escapes the MCP origin when progress messages are updated', () => {
		const originMessage = 'GitHub **tools** (MCP Server)';
		const part = disposables.add(instantiationService.createInstance(
			ChatProgressContentPart,
			{ content: new MarkdownString('Read issue') },
			{ render: (markdown, options) => renderMarkdown(markdown, options) },
			createRenderContext(false),
			false,
			true,
			undefined,
			createToolInvocation({ originMessage }),
			false,
			undefined,
		));
		part.updateMessage(new MarkdownString('Reading issue details'));
		part.updateMessage(new MarkdownString('Read issue details'));

		assert.deepStrictEqual({
			message: part.domNode.querySelector('.progress-step > p')?.textContent,
			origin: part.domNode.querySelector('.chat-progress-origin')?.textContent?.replaceAll('\u00a0', ' '),
			originCount: part.domNode.querySelectorAll('.chat-progress-origin').length,
			boldCount: part.domNode.querySelectorAll('.chat-progress-origin strong').length,
		}, {
			message: 'Read issue details',
			origin: originMessage,
			originCount: 1,
			boldCount: 0,
		});
	});

	test('does not add shimmer styling for active MCP tool progress', () => {
		const mcpTool = createToolInvocation({
			source: {
				type: 'mcp',
				label: 'Weather MCP',
				serverLabel: 'Weather',
				instructions: undefined,
				collectionId: 'collection',
				definitionId: 'definition'
			},
			toolId: 'weather_lookup'
		});

		const part = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			mcpTool,
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));

		assert.strictEqual(part.domNode.querySelector('.shimmer-progress'), null);
	});

	function renderStreamingPatch() {
		const tool = ChatToolInvocation.createStreaming({
			toolCallId: 'patch',
			toolId: 'apply_patch',
			toolData: { id: 'apply_patch', source: ToolDataSource.Internal, displayName: 'Apply Patch', modelDescription: 'Apply Patch' },
		});
		const update = (path: string) => tool.updateStreamingMessage(rawMarkdownToString(`Editing [a](file:///src/a.ts), [b](file:///src/${path})`, 'remote-host'));
		update('b');
		const part = disposables.add(instantiationService.createInstance(
			ChatToolStreamingSubPart, tool, createRenderContext(), instantiationService.createInstance(ChatContentMarkdownRenderer)
		));
		return { part, update };
	}

	test('only resolves surviving agent host links when a streaming patch pauses', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const stat = sinon.spy(instantiationService.get(IFileService), 'stat');
		const { part, update } = renderStreamingPatch();
		clock.tick(STREAMING_TOOL_DISPLAY_INTERVAL_MS);
		update('b.ts');
		const labels = Array.from(part.domNode.querySelectorAll('.icon-label'), node => node.textContent);
		clock.tick(1000);
		update('c');
		clock.tick(STREAMING_TOOL_DISPLAY_INTERVAL_MS);
		update('c.ts');
		clock.tick(1000);
		update('d');
		part.dispose();
		clock.tick(1000);

		assert.deepStrictEqual({ labels, paths: stat.args.map(([uri]) => uri.path) }, {
			labels: ['a.ts', 'b.ts'],
			paths: ['/src/a.ts', '/src/b.ts', '/src/a.ts', '/src/c.ts'],
		});
	});

	test('streaming link menus open immediately and use folder metadata once available', async () => {
		const resolved = new DeferredPromise<void>();
		sinon.stub(instantiationService.get(IFileService), 'stat').callsFake(async uri => {
			if (uri.path === '/src/b') {
				resolved.complete();
			}
			return createFileStat(uri, false, false, true);
		});
		const folders: (boolean | undefined)[] = [];
		instantiationService.stub(IContextMenuService, {
			showContextMenu: (delegate: IContextMenuMenuDelegate) => folders.push(delegate.contextKeyService?.getContextKeyValue<boolean>(ExplorerFolderContext.key))
		});
		const { part } = renderStreamingPatch();
		const anchor = part.domNode.querySelectorAll('a')[1];
		const openMenu = () => anchor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		openMenu();
		const immediate = folders.length;
		await resolved.p;
		await timeout(0);
		openMenu();

		assert.deepStrictEqual({ immediate, folders, fileIcon: !!anchor.querySelector('.file-icon') }, {
			immediate: 1, folders: [false, true], fileIcon: false,
		});
	});

	test('replacing a streaming row does not swallow a menu request or update the old icon', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const reply = new DeferredPromise<ReturnType<typeof createFileStat>>();
		const stat = sinon.stub(instantiationService.get(IFileService), 'stat').returns(reply.p);
		const showContextMenu = sinon.stub(instantiationService.get(IContextMenuService), 'showContextMenu');
		const { part, update } = renderStreamingPatch();
		const anchor = part.domNode.querySelector('a')!;
		const icon = anchor.querySelector('.icon')!;
		const initialIcon = icon.className;
		clock.tick(1000);
		anchor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		update('b.ts');
		const menusBeforeReply = showContextMenu.callCount;
		part.dispose();
		clock.restore();
		await reply.complete(createFileStat(stat.firstCall.args[0], false, false, true));
		await timeout(0);

		assert.deepStrictEqual({ menusBeforeReply, menus: showContextMenu.callCount, icon: icon.className }, {
			menusBeforeReply: 1, menus: 1, icon: initialIcon,
		});
	});

	test('shimmers only the leading verb of standalone streaming progress, but not inside a thinking part', async () => {
		const patchPart = disposables.add(instantiationService.createInstance(
			ChatToolStreamingSubPart,
			createStreamingToolInvocation('Generating patch (282 lines)'),
			createRenderContext(false),
			mockMarkdownRenderer
		));
		const editPart = disposables.add(instantiationService.createInstance(
			ChatToolStreamingSubPart,
			createStreamingToolInvocation('Editing 5 lines'),
			createRenderContext(false),
			mockMarkdownRenderer
		));
		const thinkingPart = disposables.add(instantiationService.createInstance(
			ChatToolStreamingSubPart,
			createStreamingToolInvocation('Generating patch (282 lines)', /* isAttachedToThinking */ true),
			createRenderContext(false),
			mockMarkdownRenderer
		));
		const host = mainWindow.document.body.appendChild($('.interactive-item-container'));
		disposables.add(toDisposable(() => host.remove()));
		host.append(patchPart.domNode, editPart.domNode, thinkingPart.domNode);
		const shimmerTime = (part: ChatToolStreamingSubPart) => part.domNode.querySelector('.chat-progress-shimmer-text')?.getAnimations()[0]?.currentTime;
		await retry(async () => {
			const time = shimmerTime(patchPart);
			assert.ok(typeof time === 'number' && time > 0 && time === shimmerTime(editPart));
		}, 10, 100);
		const sharedTime = shimmerTime(patchPart);

		const inspect = (part: ChatToolStreamingSubPart) => {
			const shimmerText = part.domNode.querySelector<HTMLElement>('.chat-progress-shimmer-text');
			return {
				shimmer: !!part.domNode.querySelector('.shimmer-progress'),
				spinner: !!part.domNode.querySelector('.codicon-loading, .codicon-loading-compact'),
				shimmerText: shimmerText?.textContent,
				shimmerPhaseSynced: !!shimmerText?.getAnimations().some(animation => animation.currentTime === sharedTime),
				text: part.domNode.textContent,
			};
		};

		assert.deepStrictEqual({
			patch: inspect(patchPart),
			edit: inspect(editPart),
			thinking: inspect(thinkingPart),
		}, {
			patch: { shimmer: true, spinner: false, shimmerText: 'Generating patch', shimmerPhaseSynced: true, text: 'Generating patch (282 lines)' },
			edit: { shimmer: true, spinner: false, shimmerText: 'Editing', shimmerPhaseSynced: true, text: 'Editing 5 lines' },
			thinking: { shimmer: false, spinner: false, shimmerText: undefined, shimmerPhaseSynced: false, text: 'Generating patch (282 lines)' },
		});
	});

	test('pauses clipped progress shimmer and synchronizes replaced, resumed, and remounted messages', async () => {
		const host = mainWindow.document.body.appendChild($('.interactive-item-container'));
		host.style.cssText = 'position: fixed; top: 0; left: 0; width: 400px; height: 100px; overflow: hidden;';
		disposables.add(toDisposable(() => host.remove()));
		const part = disposables.add(instantiationService.createInstance(
			TestChatProgressContentPart,
			{ content: new MarkdownString('Working') },
			{
				render: (markdown, options) => {
					const rendered = renderMarkdown(markdown, options);
					rendered.element.classList.add('rendered-markdown');
					return rendered;
				}
			},
			createRenderContext(false),
			true, true, undefined, undefined, true, undefined,
		));
		part.domNode.style.marginTop = '200px';
		host.appendChild(part.domNode);
		const animationState = () => part.domNode.getAnimations({ subtree: true }).map(animation => animation.playState);
		const waitForState = async (state: string[]) => retry(async () => assert.deepStrictEqual(animationState(), state), 10, 100);
		const animationTime = () => part.domNode.getAnimations({ subtree: true })[0]?.currentTime;
		const waitForMotion = async () => {
			const before = animationTime();
			await retry(async () => {
				const time = animationTime();
				assert.ok(typeof time === 'number' && time > 0 && time !== before);
			}, 10, 100);
			assert.deepStrictEqual(animationState(), ['paused']);
		};
		const states: { step: string; paused: boolean; moving?: boolean }[] = [];
		const record = (step: string, moving?: boolean) => states.push({
			step, paused: part.domNode.classList.contains('chat-progress-shimmer-paused'), moving,
		});

		await waitForState(['paused']);
		assert.ok(part.domNode.getBoundingClientRect().top > host.getBoundingClientRect().bottom);
		record('clipped');
		part.updateMessage(new MarkdownString('Still working'));
		await waitForState(['paused']);
		record('replaced while clipped');

		part.domNode.style.marginTop = '0';
		await waitForMotion();
		record('revealed', true);
		const visibleTime = animationTime();
		await retry(async () => {
			const time = animationTime();
			assert.ok(typeof visibleTime === 'number' && typeof time === 'number' && time > visibleTime + 200);
		}, 10, 100);
		record('continuously visible', true);
		part.updateMessage(new MarkdownString('Working again'));
		await waitForMotion();
		record('replaced while visible', true);

		host.remove();
		await retry(async () => assert.ok(part.domNode.classList.contains('chat-progress-shimmer-paused')), 10, 100);
		await waitForState([]);
		record('detached');
		mainWindow.document.body.appendChild(host);
		await waitForMotion();
		record('remounted', true);

		part.setActive(false);
		await waitForState([]);
		record('inactive');
		part.setActive(true);
		await waitForMotion();
		record('reactivated', true);
		part.dispose();
		record('disposed');

		assert.deepStrictEqual(states, [
			{ step: 'clipped', paused: true, moving: undefined },
			{ step: 'replaced while clipped', paused: true, moving: undefined },
			{ step: 'revealed', paused: false, moving: true },
			{ step: 'continuously visible', paused: false, moving: true },
			{ step: 'replaced while visible', paused: false, moving: true },
			{ step: 'detached', paused: true, moving: undefined },
			{ step: 'remounted', paused: false, moving: true },
			{ step: 'inactive', paused: false, moving: undefined },
			{ step: 'reactivated', paused: false, moving: true },
			{ step: 'disposed', paused: false, moving: undefined },
		]);
	});

	test('adds shimmer styling only for active ask questions invocation progress', () => {
		const askQuestionsTool = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			createToolInvocation({
				toolId: 'vscode_askQuestions',
				invocationMessage: 'Asking a question (Target)'
			}),
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));
		const askMultipleQuestionsTool = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			createToolInvocation({
				toolId: 'vscode_askQuestions',
				invocationMessage: 'Asking 3 questions (What should we work on?, Preferred area, How hands-on?)'
			}),
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));
		const analyzingAnswersTool = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			createToolInvocation({
				toolId: 'vscode_askQuestions',
				invocationMessage: 'Asking a question (Target)',
				progressMessage: 'Analyzing your answers...'
			}),
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));
		const waitingForAnswerTool = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			createToolInvocation({
				toolId: 'ask_user',
				invocationMessage: 'Waiting for answer...'
			}),
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));

		assert.deepStrictEqual([
			!!askQuestionsTool.domNode.querySelector('.shimmer-progress'),
			askQuestionsTool.domNode.querySelector('.chat-progress-shimmer-text')?.textContent,
			askQuestionsTool.domNode.textContent,
			askMultipleQuestionsTool.domNode.querySelector('.chat-progress-shimmer-text')?.textContent,
			askMultipleQuestionsTool.domNode.textContent,
			!!analyzingAnswersTool.domNode.querySelector('.shimmer-progress'),
			analyzingAnswersTool.domNode.querySelector('.chat-progress-shimmer-text')?.textContent,
			!!waitingForAnswerTool.domNode.querySelector('.shimmer-progress')
		], [true, 'Asking a question', 'Asking a question (Target)', 'Asking 3 questions', 'Asking 3 questions (What should we work on?, Preferred area, How hands-on?)', false, undefined, true]);
	});

	test('does not render a loading icon for run playwright code progress', () => {
		const tool = createToolInvocation({
			toolId: 'run_playwright_code',
			invocationMessage: 'Running Playwright code...'
		});

		const part = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			tool,
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));

		assert.strictEqual(part.domNode.querySelector('.codicon-loading, .codicon-loading-compact'), null);
	});

	test('renders markdown file pills in regular tool messages', () => {
		const invocationMessage = new MarkdownString('Edit [](claudeAgent.ts)');
		invocationMessage.baseUri = URI.file('/workspace/');
		const tool = createToolInvocation({ toolId: 'edit', invocationMessage });
		const markdownRenderer: IMarkdownRenderer = {
			render: (markdown, options) => renderMarkdown(markdown, options),
		};

		const part = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			tool,
			createRenderContext(false),
			markdownRenderer,
			new Set<string>()
		));

		assert.strictEqual(
			part.domNode.querySelector<HTMLElement>('.chat-inline-anchor-widget .icon-label')?.textContent,
			'claudeAgent.ts'
		);
	});

	test('does not add shimmer styling for non-MCP tool progress', () => {
		const tool = createSerializedToolInvocation({
			source: ToolDataSource.Internal,
			toolId: 'fetch_webpage'
		});

		const part = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			tool,
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));

		assert.strictEqual(part.domNode.querySelector('.shimmer-progress'), null);
	});

	test('renders another client tool with an accessible inline skip action', () => {
		let cancelCount = 0;
		const state = observableValue<IChatToolInvocation.State>('state', {
			type: IChatToolInvocation.StateKind.Executing,
			parameters: undefined,
			confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
			progress: observableValue('progress', { progress: undefined }),
		});
		const invocation: IChatToolInvocation = {
			...createToolInvocation({ invocationMessage: 'Running Run Task on another client...' }),
			pastTenseMessage: 'Ran Task',
			state,
			otherClientToolCall: {
				cancel: () => {
					cancelCount++;
					state.set({
						type: IChatToolInvocation.StateKind.Completed,
						parameters: undefined,
						confirmationMessages: undefined,
						confirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
						postConfirmed: undefined,
						resultDetails: undefined,
						contentForModel: [],
					}, undefined);
				}
			},
		};
		const markdownRenderer: IMarkdownRenderer = {
			render: (markdown, options) => renderMarkdown(markdown, options),
		};
		const part = renderToolInvocation(invocation, markdownRenderer);
		const skipLink = part.domNode.querySelector<HTMLAnchorElement>('a[data-href="#skip"]');
		const progressText = part.domNode.querySelector('.progress-step')?.textContent?.replaceAll('\u00a0', ' ');
		const linkParagraphText = skipLink?.closest('p')?.textContent?.replaceAll('\u00a0', ' ');
		const linkLabel = skipLink?.textContent;
		const linkRole = skipLink?.getAttribute('role');
		const linkHref = skipLink?.getAttribute('href');
		const tabIndex = skipLink?.tabIndex;

		skipLink?.click();

		assert.deepStrictEqual({
			progressText,
			linkParagraphText,
			textAfterSkip: part.domNode.textContent?.replaceAll('\u00a0', ' '),
			linkAfterSkip: part.domNode.querySelector('a[data-href="#skip"]'),
			linkLabel,
			linkRole,
			linkHref,
			tabIndex,
			cancelCount,
		}, {
			progressText: 'Running Run Task on another client... Skip?',
			linkParagraphText: 'Running Run Task on another client... Skip?',
			textAfterSkip: 'Ran Task',
			linkAfterSkip: null,
			linkLabel: 'Skip?',
			linkRole: 'button',
			linkHref: '',
			tabIndex: 0,
			cancelCount: 1,
		});
	});

	test('does not add shimmer styling for completed MCP tool progress', () => {
		const mcpTool = createSerializedToolInvocation({
			source: {
				type: 'mcp',
				label: 'Weather MCP',
				serverLabel: 'Weather',
				instructions: undefined,
				collectionId: 'collection',
				definitionId: 'definition'
			},
			toolId: 'weather_lookup'
		});

		const part = disposables.add(instantiationService.createInstance(
			ChatToolProgressSubPart,
			mcpTool,
			createRenderContext(false),
			mockMarkdownRenderer,
			new Set<string>()
		));

		assert.strictEqual(part.domNode.querySelector('.shimmer-progress'), null);
	});
});
