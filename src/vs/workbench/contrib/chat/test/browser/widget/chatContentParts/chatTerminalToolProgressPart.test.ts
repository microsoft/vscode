/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import type { Terminal } from '@xterm/xterm';
import { importAMDNodeModule } from '../../../../../../../amdX.js';
import { scheduleAtNextAnimationFrame } from '../../../../../../../base/browser/dom.js';
import { renderAsPlaintext } from '../../../../../../../base/browser/markdownRenderer.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { toAction, type IAction } from '../../../../../../../base/common/actions.js';
import { DeferredPromise, retry, timeout } from '../../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { hash } from '../../../../../../../base/common/hash.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { DisposableStore, IReference, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../../base/test/common/timeTravelScheduler.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import type { IResourceEditorInput } from '../../../../../../../platform/editor/common/editor.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { TestTelemetryService } from '../../../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { IAccessibleViewService } from '../../../../../../../platform/accessibility/browser/accessibleView.js';
import type { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import type { IAgentSubscription } from '../../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { TerminalClaimKind, TerminalLifecycleStatus, type TerminalState } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { AGENT_HOST_TERMINAL_MAX_CONTENT_LENGTH } from '../../../../../../../platform/agentHost/common/terminalConstants.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { TerminalCapabilityStore } from '../../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import type { ITerminalCommand } from '../../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { IThemeService } from '../../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../../platform/theme/test/common/testThemeService.js';
import { isResourceEditorInput } from '../../../../../../common/editor.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { IAiEditTelemetryService } from '../../../../../editTelemetry/browser/telemetry/aiEditTelemetry/aiEditTelemetryService.js';
import { IChatOutputRendererService } from '../../../../browser/chatOutputItemRenderer.js';
import { IChatMarkdownAnchorService } from '../../../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { IChatContentPartRenderContext, InlineTextModelCollection } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { DiffEditorPool, EditorPool } from '../../../../browser/widget/chatContentParts/chatContentCodePools.js';
import { ChatTerminalThinkingCollapsibleWrapper, ChatTerminalToolOutputSection, ChatTerminalToolProgressPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatTerminalToolProgressPart.js';
import { ChatContextKeys } from '../../../../common/actions/chatContextKeys.js';
import { IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { IChatTerminalToolInvocationData, IChatToolInvocationSerialized, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ChatConfiguration, ChatProgressVerbosity, ThinkingDisplayMode } from '../../../../common/constants.js';
import { getChatProgressPresentationPolicy } from '../../../../browser/widget/chatContentParts/chatProgressPresentation.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import { TerminalToolAutoExpand, TerminalToolAutoExpandTimeout } from '../../../../browser/widget/chatContentParts/toolInvocationParts/terminalToolAutoExpand.js';
import { IChatTerminalToolProgressPart, ITerminalChatService, ITerminalConfigurationService, ITerminalInstance, ITerminalService, type IChatTerminalOutputSource, type IDetachedXTermOptions } from '../../../../../terminal/browser/terminal.js';
import { AgentHostOutputChannel } from '../../../../../terminal/browser/agentHostOutputChannel.js';
import type { ITerminalFont } from '../../../../../terminal/common/terminal.js';
import type { XtermTerminal } from '../../../../../terminal/browser/xterm/xtermTerminal.js';
import { createFakeDetachedTerminal } from '../../../../../terminal/test/browser/chatTerminalMirrorTestUtils.js';
import { ChatTerminalOutputResource, IChatTerminalOutputTextModelService } from '../../../../browser/agentSessions/agentHost/chatTerminalOutputTextModelContentProvider.js';
import '../../../../../../browser/media/style.css';

function listenerCount<T>(emitter: Emitter<T>): number {
	return (emitter as unknown as { _size: number })._size ?? 0;
}

function terminalOutputLabel(toolCallId: string): string {
	const runId = (hash(toolCallId) >>> 0).toString(36).padStart(5, '0').slice(-5);
	return `Terminal Output · ${runId}`;
}

function terminalOutputName(toolCallId: string): string {
	const runId = (hash(toolCallId) >>> 0).toString(36).padStart(5, '0').slice(-5);
	return `terminal-output-${runId}.txt`;
}

const fullOutputPreviewGuidance = 'Output truncated. View Full Output';
const viewFullOutputLinkSelector = '.chat-terminal-output-truncation .monaco-link';

class TestTerminalChatService extends mock<ITerminalChatService>() {
	override readonly onDidRegisterTerminalInstanceWithToolSession = Event.None;
	override readonly onDidContinueInBackground: Event<string>;

	private readonly progressParts = new Set<IChatTerminalToolProgressPart>();

	constructor(
		private readonly continueInBackgroundEmitter: Emitter<string>,
		private readonly terminalInstance: ITerminalInstance,
		private readonly outputSource?: IChatTerminalOutputSource,
	) {
		super();
		this.onDidContinueInBackground = continueInBackgroundEmitter.event;
	}

	override async getTerminalInstanceByToolSessionId(_terminalToolSessionId: string): Promise<ITerminalInstance | undefined> {
		return this.terminalInstance;
	}

	override registerProgressPart(part: IChatTerminalToolProgressPart) {
		this.progressParts.add(part);
		return toDisposable(() => this.progressParts.delete(part));
	}

	override continueInBackground(terminalToolSessionId: string): void {
		this.continueInBackgroundEmitter.fire(terminalToolSessionId);
		for (const part of this.progressParts) {
			if (part.terminalToolSessionId === terminalToolSessionId) {
				part.markContinuedInBackground();
			}
		}
	}

	override isBackgroundTerminal(): boolean {
		return false;
	}

	override getOutputSource() {
		return this.outputSource;
	}

	override getAhpCommandSource() {
		return undefined;
	}

	override setFocusedProgressPart(): void { }
	override clearFocusedProgressPart(): void { }
}

suite('ChatTerminalToolProgressPart listener ownership', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('rendered parts do not accumulate continue listeners and duplicate rows update', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const continueInBackgroundEmitter = store.add(new Emitter<string>());
		const capabilities = store.add(new TerminalCapabilityStore());
		const terminalInstance = new class extends mock<ITerminalInstance>() {
			override readonly isDisposed = false;
			override readonly onDisposed = Event.None;
			override readonly onWillData = Event.None;
			override readonly capabilities = capabilities;
		}();
		const terminalChatService = new TestTerminalChatService(continueInBackgroundEmitter, terminalInstance);
		instantiationService.stub(ITerminalChatService, terminalChatService);
		instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
			override readonly whenConnected = Promise.resolve();
		}());
		instantiationService.stub(IAccessibleViewService, new class extends mock<IAccessibleViewService>() { }());
		instantiationService.stub(IChatMarkdownAnchorService, {
			_serviceBrand: undefined,
			register: () => toDisposable(() => { }),
			lastFocusedAnchor: undefined,
		});
		instantiationService.stub(IAiEditTelemetryService, new class extends mock<IAiEditTelemetryService>() { }());
		instantiationService.stub(IChatOutputRendererService, new class extends mock<IChatOutputRendererService>() {
			override hasCodeBlockRenderer(): boolean {
				return false;
			}
		}());
		instantiationService.stub(IChatSessionsService, new class extends mock<IChatSessionsService>() { }());

		const markdownRenderer: IMarkdownRenderer = {
			render: (markdown, _options, outElement) => {
				const element = outElement ?? mainWindow.document.createElement('div');
				element.textContent = renderAsPlaintext(markdown);
				return { element, dispose() { } };
			}
		};
		const editorPool = Object.create(EditorPool.prototype) as EditorPool;
		const host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		const eventSessionIds: string[] = [];
		store.add(continueInBackgroundEmitter.event(sessionId => eventSessionIds.push(sessionId)));
		const listenerCountBeforeRender = listenerCount(continueInBackgroundEmitter);

		const targetSessionId = 'terminal-session-target';
		const terminalData: IChatTerminalToolInvocationData[] = [];
		const parts: ChatTerminalToolProgressPart[] = [];
		for (let index = 0; index < 50; index++) {
			const data: IChatTerminalToolInvocationData = {
				kind: 'terminal',
				commandLine: { original: `echo ${index}` },
				language: 'shellscript',
				terminalToolSessionId: index === 24 || index === 25 ? targetSessionId : `terminal-session-${index}`,
			};
			const invocation: IChatToolInvocationSerialized = {
				presentation: undefined,
				toolSpecificData: data,
				invocationMessage: 'Running command',
				originMessage: undefined,
				pastTenseMessage: 'Ran command',
				isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
				isComplete: true,
				toolCallId: `tool-call-${index}`,
				toolId: 'run_in_terminal',
				source: undefined,
				kind: 'toolInvocationSerialized',
			};
			const element = Object.assign(Object.create(null) as IChatResponseViewModel, {
				id: `response-${index}`,
				isComplete: true,
				sessionResource: URI.parse('chat-session://test/session'),
				setVote() { },
				get model() { return {} as IChatResponseViewModel['model']; },
			});
			const context: IChatContentPartRenderContext = {
				element,
				elementIndex: index,
				container: host,
				content: [invocation],
				contentIndex: 0,
				inlineTextModels: Object.create(InlineTextModelCollection.prototype) as InlineTextModelCollection,
				editorPool,
				codeBlockStartIndex: 0,
				treeStartIndex: 0,
				diffEditorPool: Object.create(DiffEditorPool.prototype) as DiffEditorPool,
				currentWidth: observableValue('testWidth', 500),
				onDidChangeVisibility: Event.None,
			};
			const part = store.add(instantiationService.createInstance(
				ChatTerminalToolProgressPart,
				invocation,
				data,
				context,
				markdownRenderer,
				editorPool,
				() => 500,
				0,
			));
			host.appendChild(part.domNode);
			terminalData.push(data);
			parts.push(part);
		}
		await timeout(0);

		const listenerCountAfterRender = listenerCount(continueInBackgroundEmitter);
		const actionCountsBefore = parts.map(part => part.domNode.querySelectorAll('.action-item').length);
		parts[24].continueInBackground();
		const actionCountsAfter = parts.map(part => part.domNode.querySelectorAll('.action-item').length);

		assert.deepStrictEqual({
			renderedRows: parts.filter(part => part.domNode.isConnected).length,
			listenerCounts: [listenerCountBeforeRender, listenerCountAfterRender],
			actionCountsBefore: [...new Set(actionCountsBefore)],
			continuedRows: terminalData.flatMap((data, index) => data.didContinueInBackground ? [index] : []),
			matchingActionCountsAfter: [actionCountsAfter[24], actionCountsAfter[25]],
			unmatchedActionCountAfter: actionCountsAfter[0],
			eventSessionIds,
		}, {
			renderedRows: 50,
			listenerCounts: [1, 1],
			actionCountsBefore: [2],
			continuedRows: [24, 25],
			matchingActionCountsAfter: [1, 1],
			unmatchedActionCountAfter: 2,
			eventSessionIds: [targetSessionId],
		});
	});
});

type TerminalFullOutputRenderingMode = 'thinking' | 'simple' | 'plain';

interface ITerminalFullOutputPartOptions {
	readonly mode: TerminalFullOutputRenderingMode;
	readonly sessionResource?: URI;
	readonly toolCallId?: string;
	readonly terminalUri?: URI;
	readonly command?: string;
	readonly intention?: string;
	readonly preview?: string;
	readonly fallback?: string;
	readonly hasPreview?: boolean;
	readonly hasReference?: boolean;
	readonly truncated?: boolean;
	readonly artifactAvailable?: boolean;
	readonly availability?: Promise<void>;
	readonly invocation?: IChatToolInvocationSerialized;
	readonly exitCode?: number;
	readonly runningInBackground?: boolean;
	readonly isFoldedProgress?: boolean;
	readonly isTerminalCommand?: boolean;
}

async function createTerminalFullOutputHarness(store: Pick<DisposableStore, 'add'>, outputSource?: IChatTerminalOutputSource) {
	const instantiationService = workbenchInstantiationService(undefined, store);
	const configurationService = instantiationService.get(IConfigurationService);
	if (!(configurationService instanceof TestConfigurationService)) {
		throw new Error('Expected TestConfigurationService');
	}
	const testConfigurationService = configurationService;

	const XTermBaseCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
	const terminalFont: ITerminalFont = { fontFamily: 'monospace', fontSize: 12, letterSpacing: 0, lineHeight: 1, charWidth: 8, charHeight: 16 };
	let terminalActivationCount = 0;
	let terminalCreationCount = 0;
	const outputTerminals = new Map<HTMLElement, ReturnType<typeof createFakeDetachedTerminal>>();
	const terminalService = new class extends mock<ITerminalService>() {
		override readonly whenConnected = Promise.resolve();
		override async createDetachedTerminal(options: IDetachedXTermOptions) {
			terminalCreationCount++;
			const fake = createFakeDetachedTerminal(XTermBaseCtor, options, terminalFont);
			return { ...fake.instance, attachToElement: (container: HTMLElement) => { outputTerminals.set(container, fake); } };
		}
		override setActiveInstance(): void {
			terminalActivationCount++;
		}
	}();
	instantiationService.stub(ITerminalService, terminalService);
	instantiationService.stub(ITerminalConfigurationService, {
		getFont: () => terminalFont,
	} as Partial<ITerminalConfigurationService>);

	const capabilities = store.add(new TerminalCapabilityStore());
	const terminalInstance = new class extends mock<ITerminalInstance>() {
		override readonly isDisposed = false;
		override readonly onDisposed = Event.None;
		override readonly onWillData = Event.None;
		override readonly capabilities = capabilities;
	}();
	const continueInBackgroundEmitter = store.add(new Emitter<string>());
	instantiationService.stub(ITerminalChatService, new TestTerminalChatService(continueInBackgroundEmitter, terminalInstance, outputSource));
	instantiationService.stub(IAccessibleViewService, new class extends mock<IAccessibleViewService>() {
		override getOpenAriaHint(): null {
			return null;
		}
	}());
	instantiationService.stub(IChatMarkdownAnchorService, {
		_serviceBrand: undefined,
		register: () => toDisposable(() => { }),
		lastFocusedAnchor: undefined,
	});
	instantiationService.stub(IAiEditTelemetryService, new class extends mock<IAiEditTelemetryService>() { }());
	instantiationService.stub(IChatOutputRendererService, new class extends mock<IChatOutputRendererService>() {
		override hasCodeBlockRenderer(): boolean {
			return false;
		}
	}());
	instantiationService.stub(IChatSessionsService, new class extends mock<IChatSessionsService>() { }());

	const availabilityByResource = new Map<string, { readonly ready: Promise<void>; readonly available: boolean }>();
	const probes: URI[] = [];
	instantiationService.stub(IChatTerminalOutputTextModelService, new class extends mock<IChatTerminalOutputTextModelService>() {
		override async canResolve(resource: URI): Promise<boolean> {
			probes.push(resource);
			const availability = availabilityByResource.get(resource.toString());
			if (!availability) {
				return false;
			}
			try {
				await availability.ready;
				return availability.available;
			} catch {
				return false;
			}
		}
	}());

	const openedEditors: IResourceEditorInput[] = [];
	instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
		override async openEditor(...args: unknown[]): Promise<undefined> {
			const input = args[0];
			if (!isResourceEditorInput(input)) {
				throw new Error('Expected a resource editor input');
			}
			openedEditors.push(input);
			return undefined;
		}
	}());

	const markdownRenderer: IMarkdownRenderer = {
		render: (markdown, _options, outElement) => {
			const element = outElement ?? mainWindow.document.createElement('div');
			element.textContent = renderAsPlaintext(markdown);
			return { element, dispose() { } };
		}
	};
	const editorPool = Object.create(EditorPool.prototype) as EditorPool;
	const host = mainWindow.document.createElement('div');
	host.style.width = '800px';
	mainWindow.document.body.appendChild(host);
	store.add(toDisposable(() => host.remove()));

	function createPart(options: ITerminalFullOutputPartOptions): {
		readonly part: ChatTerminalToolProgressPart;
		readonly mode: TerminalFullOutputRenderingMode;
		readonly sessionResource: URI;
		readonly toolCallId: string;
		readonly terminal: URI | undefined;
		readonly invocation: IChatToolInvocationSerialized;
	} {
		testConfigurationService.setUserConfiguration(ChatConfiguration.TerminalToolsInThinking, options.mode === 'thinking');
		testConfigurationService.setUserConfiguration(ChatConfiguration.SimpleTerminalCollapsible, options.mode === 'simple');

		const sessionResource = options.sessionResource ?? URI.parse('chat-session://test/full-output');
		const toolCallId = options.toolCallId ?? 'terminal-tool-call';
		const terminal = options.hasReference === false ? undefined : options.terminalUri ?? URI.parse('agenthost-terminal://shell/session/full-output');
		const data: IChatTerminalToolInvocationData = options.invocation?.toolSpecificData?.kind === 'terminal' ? options.invocation.toolSpecificData : {
			kind: 'terminal',
			commandLine: { original: options.command ?? 'printf output' },
			intention: options.intention,
			language: 'shellscript',
			isPty: false,
			terminalToolSessionId: outputSource ? `full-output-${toolCallId}` : undefined,
			terminalCommandUri: terminal,
			terminalCommandState: options.exitCode === undefined ? undefined : { exitCode: options.exitCode },
			didContinueInBackground: options.runningInBackground,
			terminalCommandOutput: {
				text: options.fallback ?? 'Saved to: /artifact/terminal-output.txt',
				truncated: options.truncated ?? !!terminal,
				...(options.hasPreview === false ? {} : { fullOutputPreview: options.preview ?? 'preview output' }),
			},
		};
		const invocation: IChatToolInvocationSerialized = options.invocation ?? {
			presentation: undefined,
			toolSpecificData: data,
			invocationMessage: 'Running command',
			originMessage: undefined,
			pastTenseMessage: 'Ran command',
			isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
			isComplete: true,
			toolCallId,
			toolId: 'run_in_terminal',
			source: undefined,
			kind: 'toolInvocationSerialized',
		};
		const element = Object.assign(Object.create(null) as IChatResponseViewModel, {
			id: `response-${toolCallId}`,
			isComplete: true,
			isTerminalCommand: options.isTerminalCommand ?? false,
			sessionResource,
			setVote() { },
			get model() { return {} as IChatResponseViewModel['model']; },
		});
		const context: IChatContentPartRenderContext = {
			element,
			elementIndex: 0,
			container: host,
			content: [invocation],
			contentIndex: 0,
			suppressProgressShimmer: options.isFoldedProgress,
			progressPolicy: options.isFoldedProgress
				? getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Folded, ThinkingDisplayMode.Collapsed)
				: undefined,
			inlineTextModels: Object.create(InlineTextModelCollection.prototype) as InlineTextModelCollection,
			editorPool,
			codeBlockStartIndex: 0,
			treeStartIndex: 0,
			diffEditorPool: Object.create(DiffEditorPool.prototype) as DiffEditorPool,
			currentWidth: observableValue('terminalFullOutputWidth', 800),
			onDidChangeVisibility: Event.None,
		};
		if (terminal && data.terminalCommandOutput?.truncated) {
			const resource = ChatTerminalOutputResource.create(sessionResource, toolCallId, terminal, terminalOutputName(toolCallId));
			availabilityByResource.set(resource.toString(), {
				ready: options.availability ?? Promise.resolve(),
				available: options.artifactAvailable !== false,
			});
		}
		const part = store.add(instantiationService.createInstance(
			ChatTerminalToolProgressPart,
			invocation,
			data,
			context,
			markdownRenderer,
			editorPool,
			() => 800,
			0,
		));
		host.appendChild(part.domNode);
		return { part, mode: options.mode, sessionResource, toolCallId, terminal, invocation };
	}

	async function expand(part: ChatTerminalToolProgressPart, mode: TerminalFullOutputRenderingMode): Promise<void> {
		await timeout(0);
		if (mode !== 'plain') {
			part.expandCollapsibleWrapper();
		}
		const output = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-container');
		assert.ok(output, `Expected output for ${mode} rendering`);
		if (!output.classList.contains('expanded')) {
			if (mode === 'plain') {
				await part.toggleOutputFromAction();
			} else {
				await new Promise<void>(resolve => {
					const observer = new mainWindow.MutationObserver(() => {
						if (output.classList.contains('expanded')) {
							observer.disconnect();
							resolve();
						}
					});
					store.add(toDisposable(() => observer.disconnect()));
					observer.observe(output, { attributes: true, attributeFilter: ['class'] });
				});
			}
		}
	}

	async function collapse(part: ChatTerminalToolProgressPart, mode: TerminalFullOutputRenderingMode): Promise<void> {
		if (mode === 'plain') {
			const output = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-container');
			assert.ok(output);
			if (output.classList.contains('expanded')) {
				await part.toggleOutputFromAction();
			}
			return;
		}
		const collapseButton = part.domNode.querySelector<HTMLElement>('.chat-terminal-thinking-collapsible > .chat-used-context-label .monaco-button');
		assert.ok(collapseButton);
		collapseButton.click();
		await timeout(0);
	}

	return {
		createPart,
		expand,
		collapse,
		openedEditors,
		container: host,
		terminal: (part: ChatTerminalToolProgressPart) => {
			const container = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-terminal');
			const terminal = container && outputTerminals.get(container);
			assert.ok(terminal);
			return terminal;
		},
		raw: (part: ChatTerminalToolProgressPart) => {
			const container = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-terminal');
			const terminal = container && outputTerminals.get(container);
			assert.ok(terminal);
			return terminal.raw;
		},
		probes,
		get terminalActivationCount() { return terminalActivationCount; },
		get terminalCreationCount() { return terminalCreationCount; },
		configurationService: testConfigurationService,
	};
}

function snapshotText(raw: Terminal): string {
	let text = '';
	for (let y = 0; y < raw.buffer.active.length; y++) {
		const line = raw.buffer.active.getLine(y);
		if (y && !line?.isWrapped) {
			text += '\n';
		}
		text += line?.translateToString(true) ?? '';
	}
	return text.trimEnd();
}

function showFullOutputElement(part: ChatTerminalToolProgressPart): HTMLElement {
	const commandHeader = part.domNode.querySelector<HTMLElement>('.chat-terminal-content-title');
	const element = Array.from(commandHeader?.querySelectorAll<HTMLElement>('.action-label') ?? []).find(element => element.getAttribute('aria-label') === 'Open Full Output (Read-Only)');
	assert.ok(element);
	assert.ok(commandHeader?.contains(element));
	assert.ok(element.classList.contains('codicon-open-in-product'));
	return element;
}

function viewFullOutputLink(part: { readonly domNode: HTMLElement }): HTMLElement {
	const link = part.domNode.querySelector<HTMLElement>(viewFullOutputLinkSelector);
	assert.ok(link);
	assert.strictEqual(link.textContent, 'View Full Output');
	return link;
}

suite('ChatTerminalToolProgressPart full output', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function observeIntersection(element: HTMLElement): Promise<boolean> {
		return new Promise(resolve => {
			const observer = new mainWindow.IntersectionObserver(entries => {
				observer.disconnect();
				resolve(entries.at(-1)!.isIntersecting);
			});
			store.add(toDisposable(() => observer.disconnect()));
			observer.observe(element);
		});
	}

	test('restored collapsed terminals create no mirrors until expanded', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const entries = Array.from({ length: 100 }, (_, index) => harness.createPart({
			mode: 'thinking', toolCallId: `restored-${index}`, hasReference: false, fallback: 'Recorded command output',
		}));
		await timeout(0);
		const before = harness.terminalCreationCount;
		await harness.expand(entries[0].part, 'thinking');
		assert.deepStrictEqual({
			before,
			after: harness.terminalCreationCount,
			output: snapshotText(harness.raw(entries[0].part)),
			remainingCollapsed: entries.slice(1).every(entry => entry.part.domNode.classList.contains('chat-used-context-collapsed')),
		}, { before: 0, after: 1, output: 'Recorded command output', remainingCollapsed: true });
	});

	test('restored collapsed output preserves an explicit collapse across row recycling', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const original = harness.createPart({ mode: 'thinking', hasReference: false });
		await harness.expand(original.part, 'thinking');
		await harness.collapse(original.part, 'thinking');
		original.part.domNode.remove();
		original.part.dispose();
		const restored = harness.createPart({ mode: 'thinking', hasReference: false, invocation: original.invocation });
		await timeout(0);
		const before = harness.terminalCreationCount;
		const expanded = restored.part.domNode.querySelector('.monaco-button')?.getAttribute('aria-expanded');
		await harness.expand(restored.part, 'thinking');
		assert.deepStrictEqual({ before, expanded, after: harness.terminalCreationCount }, { before: 1, expanded: 'false', after: 2 });
	});

	test('restored expanded output waits until its row enters the viewport', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		harness.container.style.cssText = 'position: fixed; top: 0; left: 0; width: 800px;';
		const original = harness.createPart({ mode: 'thinking', hasReference: false, fallback: 'Saved expanded output' });
		await original.part.toggleOutputFromAction();
		original.part.expandCollapsibleWrapper();
		original.part.domNode.remove();
		original.part.dispose();
		harness.container.style.top = '20000px';
		const restored = harness.createPart({ mode: 'thinking', hasReference: false, invocation: original.invocation });
		const offscreen = await observeIntersection(restored.part.domNode);
		const before = harness.terminalCreationCount;
		const expanded = restored.part.domNode.querySelector('.monaco-button')?.getAttribute('aria-expanded');
		harness.container.style.top = '0px';
		await retry(async () => {
			assert.ok(restored.part.domNode.querySelector('.chat-terminal-output-container.expanded'));
		}, 10, 100);
		assert.deepStrictEqual({ offscreen, before, expanded, after: harness.terminalCreationCount, output: snapshotText(harness.raw(restored.part)) }, {
			offscreen: false, before: 1, expanded: 'true', after: 2, output: 'Saved expanded output',
		});
	});

	for (const disposed of [false, true]) {
		test(`restored offscreen failure output preserves its header and accessible text (disposed=${disposed})`, async () => {
			const harness = await createTerminalFullOutputHarness(store);
			harness.configurationService.setUserConfiguration(ChatConfiguration.AutoExpandToolFailures, true);
			harness.container.style.cssText = 'position: fixed; top: 20000px; left: 0; width: 800px;';
			const { part } = harness.createPart({ mode: 'thinking', hasReference: false, exitCode: 1, fallback: 'Command failed with diagnostic output' });
			assert.strictEqual(await observeIntersection(part.domNode), false);
			const before = harness.terminalCreationCount;
			const expanded = part.domNode.querySelector('.monaco-button')?.getAttribute('aria-expanded');
			const accessibleText = part.getCommandAndOutputAsText()?.includes('Command failed with diagnostic output');
			if (disposed) {
				part.dispose();
				part.domNode.remove();
			}
			harness.container.style.top = '0px';
			if (disposed) {
				await observeIntersection(harness.container);
			} else {
				await retry(async () => assert.strictEqual(harness.terminalCreationCount, 1), 10, 100);
			}
			assert.deepStrictEqual({ before, expanded, accessibleText, after: harness.terminalCreationCount }, {
				before: 0, expanded: 'true', accessibleText: true, after: disposed ? 0 : 1,
			});
		});
	}

	test('offscreen running output is not deferred', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		harness.container.style.cssText = 'position: fixed; top: 20000px; left: 0; width: 800px;';
		const { part } = harness.createPart({ mode: 'thinking', hasReference: false, runningInBackground: true, fallback: 'Live command output' });
		await retry(async () => assert.ok(part.domNode.querySelector('.chat-terminal-output-container.expanded')), 10, 100);
		assert.deepStrictEqual({ mirrors: harness.terminalCreationCount, output: snapshotText(harness.raw(part)) }, { mirrors: 1, output: 'Live command output' });
	});

	for (const exitCode of [0, undefined]) {
		test(`retained exited background output starts completed without creating an offscreen mirror (exitCode=${exitCode})`, async () => {
			const source: IChatTerminalOutputSource = {
				onDidChange: Event.None,
				output: 'Finished command output',
				outputPosition: { generation: 1, start: 0 },
				hasExited: true,
				exitCode,
			};
			const harness = await createTerminalFullOutputHarness(store, source);
			harness.container.style.cssText = 'position: fixed; top: 20000px; left: 0; width: 800px;';
			const { part } = harness.createPart({ mode: 'thinking', hasReference: false, runningInBackground: true });
			await observeIntersection(part.domNode);
			const button = part.domNode.querySelector<HTMLElement>('.chat-terminal-thinking-collapsible > .chat-used-context-label .monaco-button');
			assert.deepStrictEqual({
				completed: button?.textContent?.startsWith('Ran '),
				expanded: button?.ariaExpanded,
				mirrors: harness.terminalCreationCount,
			}, { completed: true, expanded: 'false', mirrors: 0 });
		});
	}

	for (const [key, keyCode] of [['Enter', 13], [' ', 32]] as const) {
		test(`keyboard expansion loads restored terminal output immediately (${keyCode})`, async () => {
			const harness = await createTerminalFullOutputHarness(store);
			harness.container.style.cssText = 'position: fixed; top: 20000px; left: 0; width: 800px;';
			const { part } = harness.createPart({ mode: 'thinking', hasReference: false, fallback: 'Keyboard output' });
			const button = part.domNode.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
			assert.ok(button);
			button.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
			await retry(async () => assert.ok(part.domNode.querySelector('.chat-terminal-output-container.expanded')), 10, 100);
			assert.deepStrictEqual({ mirrors: harness.terminalCreationCount, expanded: button.ariaExpanded, output: snapshotText(harness.raw(part)) }, {
				mirrors: 1, expanded: 'true', output: 'Keyboard output',
			});
		});
	}

	test('collapsing deferred output cancels restoration and preserves the choice on recycling', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		harness.configurationService.setUserConfiguration(ChatConfiguration.AutoExpandToolFailures, true);
		harness.container.style.cssText = 'position: fixed; top: 20000px; left: 0; width: 800px;';
		const original = harness.createPart({ mode: 'thinking', hasReference: false, exitCode: 1 });
		await observeIntersection(original.part.domNode);
		await harness.collapse(original.part, 'thinking');
		original.part.domNode.remove();
		original.part.dispose();
		const restored = harness.createPart({ mode: 'thinking', hasReference: false, invocation: original.invocation });
		harness.container.style.top = '0px';
		await observeIntersection(restored.part.domNode);
		assert.deepStrictEqual({ mirrors: harness.terminalCreationCount, collapsed: restored.part.domNode.classList.contains('chat-used-context-collapsed') }, {
			mirrors: 0, collapsed: true,
		});
	});

	test('offscreen plain failure output is deferred without hiding its error state', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		harness.configurationService.setUserConfiguration(ChatConfiguration.AutoExpandToolFailures, true);
		harness.container.style.cssText = 'position: fixed; top: 20000px; left: 0; width: 800px;';
		const { part } = harness.createPart({ mode: 'plain', hasReference: false, exitCode: 1, fallback: 'Plain failure output' });
		assert.strictEqual(await observeIntersection(part.domNode), false);
		const before = harness.terminalCreationCount;
		harness.container.style.top = '0px';
		await retry(async () => assert.ok(part.domNode.querySelector('.chat-terminal-output-container.expanded')), 10, 100);
		assert.deepStrictEqual({ before, after: harness.terminalCreationCount, output: snapshotText(harness.raw(part)) }, {
			before: 0, after: 1, output: 'Plain failure output',
		});
	});

	test('Folded mode suppresses plain failure auto-expand unless isTerminalCommand is true', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		harness.configurationService.setUserConfiguration(ChatConfiguration.AutoExpandToolFailures, true);

		const folded = harness.createPart({ mode: 'plain', hasReference: false, exitCode: 1, fallback: 'Folded failure output', isFoldedProgress: true, toolCallId: 'folded-plain-fail' });
		await timeout(0);
		assert.strictEqual(folded.part.domNode.querySelector('.chat-terminal-output-container.expanded'), null, 'Folded plain failure should stay collapsed without isTerminalCommand');
		assert.strictEqual(folded.part.isUserExpanded, false, 'Auto-suppressed Folded failure should not mark isUserExpanded');

		const forced = harness.createPart({ mode: 'plain', hasReference: false, exitCode: 1, fallback: 'Explicit command output', isFoldedProgress: true, isTerminalCommand: true, toolCallId: 'folded-plain-forced' });
		await retry(async () => assert.ok(forced.part.domNode.querySelector('.chat-terminal-output-container.expanded')), 10, 100);
	});

	for (const mode of ['thinking', 'simple', 'plain'] as const) {
		test(`renders a View Full Output link below the preview in ${mode} mode`, async () => {
			const harness = await createTerminalFullOutputHarness(store);
			harness.container.classList.add('monaco-workbench');
			const { part } = harness.createPart({ mode, preview: 'Open Full Output\r\npreview output' });
			await harness.expand(part, mode);
			const link = viewFullOutputLink(part);
			const output = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-container');
			assert.ok(output);
			const decorationWith = (...classes: string[]) => {
				harness.container.classList.add(...classes);
				const decoration = mainWindow.getComputedStyle(link).textDecorationLine;
				harness.container.classList.remove(...classes);
				return decoration;
			};

			assert.deepStrictEqual({
				guidance: part.domNode.querySelector('.chat-terminal-output-truncation')?.textContent,
				link: {
					role: link.getAttribute('role'),
					tabIndex: link.tabIndex,
					decoration: decorationWith(),
					underlineLinksDecoration: decorationWith('underline-links'),
					highContrastDecorations: [decorationWith('hc-black'), decorationWith('hc-light')],
				},
				previewCursor: mainWindow.getComputedStyle(output).cursor,
				opens: harness.openedEditors.length,
				preview: snapshotText(harness.raw(part)),
			}, {
				guidance: fullOutputPreviewGuidance,
				link: { role: 'button', tabIndex: 0, decoration: 'none', underlineLinksDecoration: 'underline', highContrastDecorations: ['underline', 'underline'] },
				previewCursor: 'auto',
				opens: 0,
				preview: 'Open Full Output\npreview output',
			});
		});

		test(`opens full output only from the View Full Output link in ${mode} mode`, async () => {
			const harness = await createTerminalFullOutputHarness(store);
			const { part } = harness.createPart({ mode });
			await harness.expand(part, mode);
			const previewTargets = ['.chat-terminal-output-container', '.chat-terminal-output-body', '.chat-terminal-output-terminal', '.chat-terminal-output-truncation'].map(selector => {
				const target = part.domNode.querySelector<HTMLElement>(selector);
				assert.ok(target, selector);
				return target;
			});
			const previewClicksPrevented = previewTargets.map(target => {
				const event = new mainWindow.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
				target.dispatchEvent(event);
				return event.defaultPrevented;
			});
			await timeout(0);
			const opensFromPreview = harness.openedEditors.length;

			viewFullOutputLink(part).click();
			await timeout(0);

			assert.deepStrictEqual({ previewClicksPrevented, opensFromPreview, opensFromLink: harness.openedEditors.length }, {
				previewClicksPrevented: [false, false, false, false],
				opensFromPreview: 0,
				opensFromLink: 1,
			});
		});
	}

	test('does not show full-output guidance for complete output', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const { part } = harness.createPart({
			mode: 'plain',
			fallback: 'short output',
			hasPreview: false,
			truncated: false,
		});
		await harness.expand(part, 'plain');

		assert.deepStrictEqual({
			action: part.fullOutputAction,
			link: part.domNode.querySelector(viewFullOutputLinkSelector),
			guidance: part.domNode.querySelector('.chat-terminal-output-truncation')?.textContent,
			output: snapshotText(harness.raw(part)),
		}, {
			action: undefined,
			link: null,
			guidance: '',
			output: 'short output',
		});
	});

	test('View Full Output opens retained output by mouse or keyboard without activating terminal chrome', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const entries = (['simple', 'thinking', 'plain'] as const).map(mode => harness.createPart({
			mode,
			sessionResource: URI.parse(`chat-session://test/link-${mode}`),
			toolCallId: `link-${mode}`,
			terminalUri: URI.parse(`agenthost-terminal://shell/link-${mode}/output`),
		}));
		for (const entry of entries) {
			await harness.expand(entry.part, entry.mode);
		}
		const wrapperStates = () => entries.slice(0, 2).map(entry => entry.part.domNode.querySelector<HTMLElement>('.chat-terminal-thinking-collapsible > .chat-used-context-label .monaco-button')?.getAttribute('aria-expanded'));
		const wrapperStatesBefore = wrapperStates();

		viewFullOutputLink(entries[0].part).click();
		const activationKeys: readonly (readonly [string, number])[] = [['Enter', 13], [' ', 32]];
		for (const [index, [key, keyCode]] of activationKeys.entries()) {
			const link = viewFullOutputLink(entries[index + 1].part);
			link.focus();
			assert.strictEqual(mainWindow.document.activeElement, link);
			link.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
		}
		await timeout(0);

		assert.deepStrictEqual({
			resources: harness.openedEditors.map(input => input.resource.toString()),
			labels: harness.openedEditors.map(input => input.label),
			readonlyDescriptions: harness.openedEditors.map(input => input.description),
			revealIfOpened: harness.openedEditors.map(input => input.options?.revealIfOpened),
			terminalActivationCount: harness.terminalActivationCount,
			wrapperStatesBefore,
			wrapperStatesAfter: wrapperStates(),
		}, {
			resources: entries.map(entry => {
				assert.ok(entry.terminal);
				return ChatTerminalOutputResource.create(entry.sessionResource, entry.toolCallId, entry.terminal, terminalOutputName(entry.toolCallId)).toString();
			}),
			labels: entries.map(entry => terminalOutputLabel(entry.toolCallId)),
			readonlyDescriptions: ['Read-only', 'Read-only', 'Read-only'],
			revealIfOpened: [true, true, true],
			terminalActivationCount: 0,
			wrapperStatesBefore: ['true', 'true'],
			wrapperStatesAfter: ['true', 'true'],
		});
	});

	test('keeps completion text and hides actions when metadata says the artifact is unavailable', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const { part } = harness.createPart({ mode: 'plain', artifactAvailable: false, fallback: 'Saved to: /artifact/output.txt', preview: 'preview' });
		await harness.expand(part, 'plain');
		await timeout(0);

		assert.deepStrictEqual({
			action: part.fullOutputAction,
			inlineLink: part.domNode.querySelector(viewFullOutputLinkSelector),
			rendered: snapshotText(harness.raw(part)),
			accessible: part.getCommandAndOutputAsText(),
			probes: harness.probes.length,
		}, {
			action: undefined,
			inlineLink: null,
			rendered: 'Saved to: /artifact/output.txt',
			accessible: 'Command: printf output\nSaved to: /artifact/output.txt\nOutput truncated.',
			probes: 1,
		});
	});

	test('does not publish an action after disposal during a pending availability probe', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const availability = new DeferredPromise<void>();
		const { part } = harness.createPart({ mode: 'plain', availability: availability.p });
		assert.strictEqual(part.fullOutputAction, undefined);
		part.dispose();
		availability.complete();
		await timeout(0);
		assert.deepStrictEqual({ action: part.fullOutputAction, probes: harness.probes.length }, { action: undefined, probes: 1 });
	});

	test('publishes the header action and preview guidance before the asynchronous output refresh completes', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const availability = new DeferredPromise<void>();
		const refresh = new DeferredPromise<void>();
		const { part } = harness.createPart({ mode: 'plain', availability: availability.p });
		const outputView = (part as unknown as { _outputView: { refresh(): Promise<void> } })._outputView;
		// Publishing the action starts the output refresh right after it.
		const refreshStarted = new DeferredPromise<void>();
		const refreshStub = sinon.stub(outputView, 'refresh').callsFake(() => {
			refreshStarted.complete();
			return refresh.p;
		});

		availability.complete();
		await refreshStarted.p;

		assert.deepStrictEqual({
			action: part.fullOutputAction?.label,
			guidance: part.domNode.querySelector('.chat-terminal-output-truncation')?.textContent,
			refreshStarted: refreshStub.called,
			refreshComplete: refresh.isSettled,
		}, {
			action: 'Open Full Output (Read-Only)',
			guidance: fullOutputPreviewGuidance,
			refreshStarted: true,
			refreshComplete: false,
		});

		refresh.complete();
		await timeout(0);
	});

	test('does not publish a stale action after terminal identity replacement', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const availability = new DeferredPromise<void>();
		const { part, invocation } = harness.createPart({ mode: 'plain', availability: availability.p });
		assert.ok(invocation.toolSpecificData?.kind === 'terminal');
		invocation.toolSpecificData.terminalCommandUri = URI.parse('agenthost-terminal://shell/replacement/output');
		availability.complete();
		await timeout(0);
		assert.strictEqual(part.fullOutputAction, undefined);
	});

	test('opens from Enter on the output region without taking keyboard input from nested controls', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const { part } = harness.createPart({ mode: 'plain' });
		await harness.expand(part, 'plain');
		const region = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-container > .monaco-scrollable-element');
		assert.ok(region);
		const input = mainWindow.document.createElement('input');
		region.appendChild(input);
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		region.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true }));
		await timeout(0);
		const opensFromOtherKeys = harness.openedEditors.length;
		region.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		await timeout(0);

		assert.deepStrictEqual({
			opensFromOtherKeys,
			opensFromEnter: harness.openedEditors.length,
			ariaHint: region.getAttribute('aria-label')?.includes('Press Enter to open the full output in a read-only editor.'),
		}, {
			opensFromOtherKeys: 0,
			opensFromEnter: 1,
			ariaHint: true,
		});
	});

	test('Open Full Output (Read-Only) fits the command header at narrow widths', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		harness.container.style.width = '280px';
		for (const mode of ['thinking', 'simple', 'plain'] as const) {
			const { part } = harness.createPart({ mode });
			await harness.expand(part, mode);
			const action = showFullOutputElement(part);
			const bounds = part.domNode.getBoundingClientRect();
			const actionBounds = action.getBoundingClientRect();
			assert.ok(actionBounds.width > 0 && actionBounds.left >= bounds.left && actionBounds.right <= bounds.right, mode);
		}
	});

	test('renders preview guidance and a header action in every rendering mode', async () => {
		const harness = await createTerminalFullOutputHarness(store);

		for (const mode of ['thinking', 'simple', 'plain'] as const) {
			const { part } = harness.createPart({ mode, toolCallId: `reference-${mode}`, truncated: true });
			await harness.expand(part, mode);
			const showFullOutput = showFullOutputElement(part);
			assert.strictEqual(showFullOutput.getAttribute('aria-label'), 'Open Full Output (Read-Only)');
			assert.strictEqual(part.domNode.querySelector('.chat-terminal-thinking-collapsible > .chat-used-context-label .chat-terminal-show-link'), null);
			const text = snapshotText(harness.raw(part));
			assert.strictEqual(text, 'preview output');
			assert.strictEqual(part.domNode.querySelector('.chat-terminal-output-truncation')?.textContent, fullOutputPreviewGuidance);
			viewFullOutputLink(part);
			assert.strictEqual(part.domNode.querySelector('.chat-terminal-full-output-footer'), null);

			await harness.collapse(part, mode);
			const collapsedOutput = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-container');
			const animationContent = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation-inner');
			assert.ok(collapsedOutput);
			assert.strictEqual(mode === 'plain' ? collapsedOutput.classList.contains('collapsed') : animationContent?.inert, true);

			const noReference = harness.createPart({ mode, toolCallId: `no-reference-${mode}`, hasReference: false, truncated: true });
			await harness.expand(noReference.part, mode);
			assert.strictEqual(noReference.part.fullOutputAction, undefined);
			assert.strictEqual(noReference.part.domNode.querySelector(viewFullOutputLinkSelector), null);
			assert.strictEqual(noReference.part.domNode.querySelector('.chat-terminal-full-output-footer'), null);
			assert.strictEqual(noReference.part.domNode.querySelector('.chat-terminal-full-output-note'), null);
			assert.strictEqual(snapshotText(harness.raw(noReference.part)), 'Saved to: /artifact/terminal-output.txt');
		}

		assert.strictEqual(harness.openedEditors.length, 0);
	});

	test('keeps an empty preview actionable without claiming the command produced no output', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const { part } = harness.createPart({ mode: 'plain', preview: '', terminalUri: URI.parse('agenthost-terminal://shell/empty-preview/output') });
		await harness.expand(part, 'plain');

		const emptyMessage = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-empty')?.textContent;
		const accessibleText = part.getCommandAndOutputAsText();
		assert.deepStrictEqual({
			hasAction: !!part.fullOutputAction,
			emptyMessage,
			accessibleText,
			claimsNoOutput: `${emptyMessage}\n${accessibleText}`.includes('No output was produced'),
		}, {
			hasAction: true,
			emptyMessage: 'A preview is not available.',
			accessibleText: 'Command: printf output\nA preview is not available.\nUse Open Full Output (Read-Only) to view the captured output.',
			claimsNoOutput: false,
		});
	});

	test('keeps completion text when retained output has no preview', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const { part } = harness.createPart({
			mode: 'plain',
			hasPreview: false,
			fallback: 'Output was saved to /artifact/output.txt',
		});
		await harness.expand(part, 'plain');

		assert.deepStrictEqual({
			hasAction: !!part.fullOutputAction,
			rendered: snapshotText(harness.raw(part)),
			accessible: part.getCommandAndOutputAsText(),
		}, {
			hasAction: true,
			rendered: 'Output was saved to /artifact/output.txt',
			accessible: 'Command: printf output\nOutput was saved to /artifact/output.txt\nUse Open Full Output (Read-Only) to view the captured output.',
		});
	});

	for (const { name, uri } of [
		{ name: 'standard URI', uri: URI.parse('agenthost-terminal://shell/session/output') },
		{ name: 'URI with reserved characters', uri: URI.parse('agenthost-terminal://shell/session/output%20one?version=1#result') },
	]) {
		test(`offers retained output from a ${name} without exposing its location`, async () => {
			const harness = await createTerminalFullOutputHarness(store);
			const { part } = harness.createPart({ mode: 'plain', truncated: true, terminalUri: uri });
			await harness.expand(part, 'plain');
			const message = 'Showing a preview. Use Open Full Output (Read-Only) to view the captured output.';
			assert.deepStrictEqual({
				rendered: snapshotText(harness.raw(part)),
				truncation: part.domNode.querySelector('.chat-terminal-output-truncation')?.textContent,
				accessible: part.getCommandAndOutputAsText(),
				opens: harness.openedEditors.length,
			}, {
				rendered: 'preview output',
				truncation: fullOutputPreviewGuidance,
				accessible: `Command: printf output\npreview output\n${message}`,
				opens: 0,
			});
		});
	}

	test('uses a concise run-specific editor title instead of repeating the command in every rendering mode', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const message = 'Showing a preview. Use Open Full Output (Read-Only) to view the captured output.';

		for (const mode of ['thinking', 'simple', 'plain'] as const) {
			const { part } = harness.createPart({ mode, command: 'node large-output.cjs', intention: `Different model description for ${mode}` });
			await harness.expand(part, mode);
			showFullOutputElement(part).click();

			assert.deepStrictEqual({
				rendered: snapshotText(harness.raw(part)),
				accessible: part.getCommandAndOutputAsText(),
				editorLabel: harness.openedEditors.at(-1)?.label,
			}, {
				rendered: 'preview output',
				accessible: `Command: node large-output.cjs\npreview output\n${message}`,
				editorLabel: terminalOutputLabel('terminal-tool-call'),
			});
		}
	});

	for (const command of [
		'node large-output.cjs',
		'  \x1b[31mnode\x1b[0m\n\tlarge-output.cjs  ',
		'Get-Content "C:\\Temp\\output.log"',
		'printf "<output>"',
		' ',
		`node /${'x'.repeat(80)}/large-output.cjs`,
	]) {
		test(`keeps the output label concise for ${JSON.stringify(command)}`, async () => {
			const harness = await createTerminalFullOutputHarness(store);
			const { part } = harness.createPart({ mode: 'plain', command });
			await harness.expand(part, 'plain');
			showFullOutputElement(part).click();

			assert.deepStrictEqual({
				editorLabel: harness.openedEditors[0].label,
				rendered: snapshotText(harness.raw(part)),
				truncation: part.domNode.querySelector('.chat-terminal-output-truncation')?.textContent,
			}, {
				editorLabel: terminalOutputLabel('terminal-tool-call'),
				rendered: 'preview output',
				truncation: fullOutputPreviewGuidance,
			});
		});
	}

	test('Open Full Output opens the originating editor by mouse or keyboard without activating terminal chrome', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const entries = [
			harness.createPart({
				mode: 'simple',
				sessionResource: URI.parse('chat-session://test/session-one'),
				toolCallId: 'tool-one',
				terminalUri: URI.parse('agenthost-terminal://shell/session-one/output'),
			}),
			harness.createPart({
				mode: 'thinking',
				sessionResource: URI.parse('chat-session://test/session-two'),
				toolCallId: 'tool-two',
				terminalUri: URI.parse('agenthost-terminal://shell/session-two/output'),
			}),
			harness.createPart({
				mode: 'plain',
				sessionResource: URI.parse('chat-session://test/session-three'),
				toolCallId: 'tool-three',
				terminalUri: URI.parse('agenthost-terminal://shell/session-three/output'),
			}),
		];
		for (const entry of entries) {
			await harness.expand(entry.part, entry.mode);
		}

		const firstBody = entries[0].part.domNode.querySelector<HTMLElement>('.chat-terminal-output-body');
		const firstScrollable = entries[0].part.domNode.querySelector<HTMLElement>('.monaco-scrollable-element');
		assert.ok(firstBody);
		assert.ok(firstScrollable);
		firstScrollable.dispatchEvent(new mainWindow.WheelEvent('wheel', { bubbles: true, deltaY: 20 }));
		const selectableText = mainWindow.document.createElement('span');
		selectableText.textContent = 'selectable preview';
		firstBody.appendChild(selectableText);
		const range = mainWindow.document.createRange();
		range.selectNodeContents(selectableText);
		const selection = mainWindow.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		selectableText.click();
		const nestedControl = mainWindow.document.createElement('button');
		nestedControl.textContent = 'Nested control';
		firstBody.appendChild(nestedControl);
		nestedControl.click();
		selection?.removeAllRanges();
		await timeout(0);
		assert.strictEqual(harness.openedEditors.length, 0);

		const wrapperStates = entries.slice(0, 2).map(entry => entry.part.domNode.querySelector<HTMLElement>('.chat-terminal-thinking-collapsible > .chat-used-context-label .monaco-button')?.getAttribute('aria-expanded'));

		showFullOutputElement(entries[0].part).click();
		const activationKeys: readonly (readonly [string, number])[] = [['Enter', 13], [' ', 32]];
		for (const [index, [key, keyCode]] of activationKeys.entries()) {
			const element = showFullOutputElement(entries[index + 1].part);
			element.focus();
			assert.strictEqual(mainWindow.document.activeElement, element);
			element.dispatchEvent(new mainWindow.KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
			element.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
			element.dispatchEvent(new mainWindow.KeyboardEvent('keyup', { key, keyCode, bubbles: true, cancelable: true }));
		}
		await timeout(0);

		const expectedResources = entries.map(entry => {
			const terminal = entry.terminal;
			assert.ok(terminal);
			return ChatTerminalOutputResource.create(entry.sessionResource, entry.toolCallId, terminal, terminalOutputName(entry.toolCallId)).toString();
		});
		assert.deepStrictEqual({
			resources: harness.openedEditors.map(input => input.resource.toString()),
			distinctRunLabels: new Set(harness.openedEditors.map(input => input.label)).size,
			conciseRunLabels: harness.openedEditors.every(input => /^Terminal Output · [a-z0-9]{5}$/.test(input.label ?? '')),
			readonlyDescriptions: harness.openedEditors.map(input => input.description),
			revealIfOpened: harness.openedEditors.map(input => input.options?.revealIfOpened),
			terminalActivationCount: harness.terminalActivationCount,
			wrapperStatesBefore: wrapperStates,
			wrapperStatesAfter: entries.slice(0, 2).map(entry => entry.part.domNode.querySelector<HTMLElement>('.chat-terminal-thinking-collapsible > .chat-used-context-label .monaco-button')?.getAttribute('aria-expanded')),
		}, {
			resources: expectedResources,
			distinctRunLabels: 3,
			conciseRunLabels: true,
			readonlyDescriptions: ['Read-only', 'Read-only', 'Read-only'],
			revealIfOpened: [true, true, true],
			terminalActivationCount: 0,
			wrapperStatesBefore: ['true', 'true'],
			wrapperStatesAfter: ['true', 'true'],
		});
	});

	test('the header action opens the subscription-backed readonly resource', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const terminalResource = URI.parse('agenthost-terminal://shell/provider-backed/output');
		const sessionResource = URI.parse('chat-session://test/provider-backed-output');
		const entry = harness.createPart({
			mode: 'plain',
			sessionResource,
			toolCallId: 'provider-backed-tool',
			terminalUri: terminalResource,
			preview: 'preview only',
		});
		await harness.expand(entry.part, entry.mode);
		assert.strictEqual(harness.openedEditors.length, 0);

		showFullOutputElement(entry.part).click();
		await timeout(0);
		const expectedResource = ChatTerminalOutputResource.create(sessionResource, 'provider-backed-tool', terminalResource, terminalOutputName('provider-backed-tool'));

		assert.deepStrictEqual({
			openedResources: harness.openedEditors.map(input => input.resource.toString()),
			expectedResource: expectedResource.toString(),
			editorName: harness.openedEditors[0].resource.path.split('/').at(-1),
			editorLabels: harness.openedEditors.map(input => input.label),
			fallback: entry.invocation.toolSpecificData?.kind === 'terminal' ? entry.invocation.toolSpecificData.terminalCommandOutput?.text : undefined,
			preview: entry.invocation.toolSpecificData?.kind === 'terminal' ? entry.invocation.toolSpecificData.terminalCommandOutput?.fullOutputPreview : undefined,
		}, {
			openedResources: [expectedResource.toString()],
			expectedResource: expectedResource.toString(),
			editorName: terminalOutputName('provider-backed-tool'),
			editorLabels: [terminalOutputLabel('provider-backed-tool')],
			fallback: 'Saved to: /artifact/terminal-output.txt',
			preview: 'preview only',
		});
	});
});

suite('ChatTerminalToolProgressPart output scrollback', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps all the output an Agent Host output terminal retains scrollable', async () => {
		const harness = await createTerminalFullOutputHarness(store);
		const { part } = harness.createPart({ mode: 'plain' });
		await harness.expand(part, 'plain');

		assert.strictEqual(harness.raw(part).options.scrollback, AGENT_HOST_TERMINAL_MAX_CONTENT_LENGTH);
	});
});

suite('ChatTerminalToolProgressPart completion', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type Harness = Awaited<ReturnType<typeof createTerminalFullOutputHarness>>;

	/** A non-PTY command that is still running and already produced output. */
	function createRunningSource() {
		const onDidChange = store.add(new Emitter<void>());
		let exit: { readonly exitCode: number } | undefined;
		const source: IChatTerminalOutputSource = {
			onDidChange: onDidChange.event,
			output: 'Live command output',
			outputPosition: { generation: 1, start: 0 },
			get hasExited() { return !!exit; },
			get exitCode() { return exit?.exitCode; },
		};
		return {
			source,
			emitOutput: () => onDidChange.fire(),
			exit: (exitCode: number) => {
				exit = { exitCode };
				onDidChange.fire();
			},
		};
	}

	async function waitForExpandedOutput(part: ChatTerminalToolProgressPart): Promise<void> {
		await retry(async () => assert.ok(part.domNode.querySelector('.chat-terminal-output-container.expanded')), 10, 100);
	}

	async function createAutoExpandedPart(harness: Harness, running: ReturnType<typeof createRunningSource>, mode: TerminalFullOutputRenderingMode) {
		const entry = harness.createPart({ mode, hasReference: false, runningInBackground: true });
		running.emitOutput();
		await waitForExpandedOutput(entry.part);
		return entry;
	}

	function expansion(part: ChatTerminalToolProgressPart, mode: TerminalFullOutputRenderingMode) {
		return {
			output: !!part.domNode.querySelector('.chat-terminal-output-container.expanded'),
			wrapper: mode === 'plain' ? undefined : !part.domNode.classList.contains('chat-used-context-collapsed'),
		};
	}

	for (const mode of ['plain', 'thinking'] as const) {
		const collapsed = { output: false, wrapper: mode === 'plain' ? undefined : false };

		test(`collapses automatically expanded output once the command exits in ${mode} mode`, async () => {
			const running = createRunningSource();
			const harness = await createTerminalFullOutputHarness(store, running.source);
			const { part } = await createAutoExpandedPart(harness, running, mode);
			const whileRunning = expansion(part, mode);
			running.exit(0);
			await timeout(0);
			assert.deepStrictEqual({ whileRunning, afterExit: expansion(part, mode) }, {
				whileRunning: { output: true, wrapper: mode === 'plain' ? undefined : true },
				afterExit: collapsed,
			});
		});

		test(`waits for focus to leave the card before collapsing a finished command in ${mode} mode`, async () => {
			const running = createRunningSource();
			const harness = await createTerminalFullOutputHarness(store, running.source);
			const { part } = await createAutoExpandedPart(harness, running, mode);
			const output = part.domNode.querySelector<HTMLElement>('.chat-terminal-output-container [tabindex="0"]');
			assert.ok(output);
			output.focus();
			running.exit(0);
			await timeout(0);
			const whileFocused = { ...expansion(part, mode), focused: mainWindow.document.activeElement === output };
			// The window becoming inactive blurs the output without moving focus elsewhere
			output.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
			await timeout(0);
			const whileWindowInactive = expansion(part, mode);
			output.blur();
			output.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
			await timeout(0);
			const expanded = { output: true, wrapper: mode === 'plain' ? undefined : true };
			assert.deepStrictEqual({ whileFocused, whileWindowInactive, afterLeaving: expansion(part, mode) }, {
				whileFocused: { ...expanded, focused: true },
				whileWindowInactive: expanded,
				afterLeaving: collapsed,
			});
		});

		test(`starts collapsed when rebuilt for a completed tool call that expanded automatically in ${mode} mode`, async () => {
			const running = createRunningSource();
			const harness = await createTerminalFullOutputHarness(store, running.source);
			const original = await createAutoExpandedPart(harness, running, mode);
			original.part.domNode.remove();
			original.part.dispose();
			// The tool call completes before its still attached output reports the exit
			const data = original.invocation.toolSpecificData;
			assert.ok(data?.kind === 'terminal');
			data.terminalCommandState = { exitCode: 0 };
			const rebuilt = harness.createPart({ mode, hasReference: false, invocation: original.invocation });
			running.emitOutput();
			await timeout(TerminalToolAutoExpandTimeout.DataEvent * 2);
			assert.deepStrictEqual(expansion(rebuilt.part, mode), collapsed);
		});
	}

	test('keeps a command the user expanded from its header once the command exits', async () => {
		const running = createRunningSource();
		const harness = await createTerminalFullOutputHarness(store, running.source);
		const { part } = await createAutoExpandedPart(harness, running, 'thinking');
		await harness.collapse(part, 'thinking');
		part.domNode.querySelector<HTMLElement>('.chat-used-context-label .monaco-button')?.click();
		await waitForExpandedOutput(part);
		running.exit(0);
		await timeout(0);
		assert.deepStrictEqual(expansion(part, 'thinking'), { output: true, wrapper: true });
	});

	test('keeps a failed command expanded when failures expand automatically', async () => {
		const running = createRunningSource();
		const harness = await createTerminalFullOutputHarness(store, running.source);
		harness.configurationService.setUserConfiguration(ChatConfiguration.AutoExpandToolFailures, true);
		const { part } = await createAutoExpandedPart(harness, running, 'thinking');
		running.exit(1);
		await timeout(0);
		assert.deepStrictEqual(expansion(part, 'thinking'), { output: true, wrapper: true });
	});
});

suite('ChatTerminalToolProgressPart Auto-Expand Logic', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	// Mocked events
	let onCommandExecuted: Emitter<unknown>;
	let onCommandFinished: Emitter<unknown>;
	let onWillData: Emitter<string>;

	// State tracking
	let isExpanded: boolean;
	let userToggledOutput: boolean;
	let hasRealOutputValue: boolean;

	function shouldAutoExpand(): boolean {
		return !isExpanded && !userToggledOutput;
	}

	function hasRealOutput(): boolean {
		return hasRealOutputValue;
	}

	function setupAutoExpandLogic(): void {
		// Use the real TerminalToolAutoExpand class with event-based interface
		const autoExpand = store.add(new TerminalToolAutoExpand({
			onCommandExecuted: onCommandExecuted.event,
			onCommandFinished: onCommandFinished.event,
			onWillData: onWillData.event,
			shouldAutoExpand,
			hasRealOutput,
		}));
		store.add(autoExpand.onDidRequestExpand(() => {
			isExpanded = true;
		}));
	}

	setup(() => {
		onCommandExecuted = store.add(new Emitter<unknown>());
		onCommandFinished = store.add(new Emitter<unknown>());
		onWillData = store.add(new Emitter<string>());

		isExpanded = false;
		userToggledOutput = false;
		hasRealOutputValue = false;
	});

	suite('ChatTerminalThinkingCollapsibleWrapper', () => {
		test('keeps Show targeting the live terminal for local background commands', () => {
			const context = new class extends mock<IChatContentPartRenderContext>() {
				override readonly element = new class extends mock<IChatResponseViewModel>() { }();
				override readonly content = [];
				override readonly contentIndex = 0;
			}();
			let focusedTerminal = 0;
			const instantiationService = workbenchInstantiationService(undefined, store);
			const part = store.add(instantiationService.createInstance(
				ChatTerminalThinkingCollapsibleWrapper,
				'echo test', undefined, false, mainWindow.document.createElement('div'), context,
				false, false, false, true, () => focusedTerminal++, true,
			));
			const show = part.domNode.querySelector<HTMLElement>('.chat-terminal-show-link');
			assert.ok(show);
			const label = show.textContent;
			show.click();
			part.markComplete();
			assert.deepStrictEqual({
				label, focusedTerminal, remainingAction: part.domNode.querySelector('.chat-terminal-show-link'),
			}, { label: 'Show', focusedTerminal: 1, remainingAction: null });
		});

		test('animates terminal content and keeps collapsed content inert', () => {
			const context: IChatContentPartRenderContext = {
				element: Object.assign(Object.create(null) as IChatResponseViewModel, {
					id: 'response',
					sessionResource: URI.parse('chat-session://test/session'),
				}),
				elementIndex: 0,
				container: mainWindow.document.createElement('div'),
				content: [],
				contentIndex: 0,
				inlineTextModels: Object.create(InlineTextModelCollection.prototype) as InlineTextModelCollection,
				editorPool: Object.create(EditorPool.prototype) as EditorPool,
				codeBlockStartIndex: 0,
				treeStartIndex: 0,
				diffEditorPool: Object.create(DiffEditorPool.prototype) as DiffEditorPool,
				currentWidth: observableValue('testWidth', 500),
				onDidChangeVisibility: Event.None,
			};
			const terminalContent = mainWindow.document.createElement('div');
			terminalContent.textContent = 'terminal output';
			const instantiationService = workbenchInstantiationService(undefined, store);
			const part = store.add(instantiationService.createInstance(
				ChatTerminalThinkingCollapsibleWrapper,
				'echo test',
				undefined,
				false,
				terminalContent,
				context,
				false,
				false,
				false,
				true,
				undefined,
				true,
			));
			mainWindow.document.body.appendChild(part.domNode);
			store.add(toDisposable(() => part.domNode.remove()));

			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			const animationContainer = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation');
			const animationContent = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation-inner');
			assert.ok(button);
			assert.ok(animationContainer);
			assert.ok(animationContent);
			const initiallyInert = animationContent.inert;
			button.click();

			assert.deepStrictEqual({
				hasAnimationClass: part.domNode.classList.contains('chat-collapsible-content-animated'),
				animationDisplay: mainWindow.getComputedStyle(animationContainer).display,
				initiallyInert,
				expandedInert: animationContent.inert,
				containsTerminal: animationContent.contains(terminalContent),
				hasShowLink: !!part.domNode.querySelector('.chat-terminal-show-link'),
			}, {
				hasAnimationClass: true,
				animationDisplay: 'grid',
				initiallyInert: true,
				expandedInert: false,
				containsTerminal: true,
				hasShowLink: false,
			});
		});

		test('logs telemetry when the user toggles the header', () => {
			const context: IChatContentPartRenderContext = {
				element: Object.assign(Object.create(null) as IChatResponseViewModel, {
					id: 'response',
					sessionResource: URI.parse('chat-session://test/session'),
				}),
				elementIndex: 0,
				container: mainWindow.document.createElement('div'),
				content: [],
				contentIndex: 0,
				inlineTextModels: Object.create(InlineTextModelCollection.prototype) as InlineTextModelCollection,
				editorPool: Object.create(EditorPool.prototype) as EditorPool,
				codeBlockStartIndex: 0,
				treeStartIndex: 0,
				diffEditorPool: Object.create(DiffEditorPool.prototype) as DiffEditorPool,
				currentWidth: observableValue('testWidth', 500),
				onDidChangeVisibility: Event.None,
			};
			const telemetryService = new TestTelemetryService();
			const instantiationService = workbenchInstantiationService(undefined, store);
			instantiationService.stub(ITelemetryService, telemetryService);
			const part = store.add(instantiationService.createInstance(
				ChatTerminalThinkingCollapsibleWrapper,
				'echo test',
				undefined,
				false,
				mainWindow.document.createElement('div'),
				context,
				false,
				false,
				false,
				false,
				undefined,
				true,
			));
			mainWindow.document.body.appendChild(part.domNode);
			store.add(toDisposable(() => part.domNode.remove()));

			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok(button);
			part.expand();
			button.click();
			button.click();

			assert.deepStrictEqual(telemetryService.events, [
				{ name: 'chat.collapsibleToggle', data: { kind: 'terminal', previousExpanded: true, inThinking: true } },
				{ name: 'terminal/chatThinkingBlockToggle', data: { previousExpanded: true, inThinking: true } },
				{ name: 'chat.collapsibleToggle', data: { kind: 'terminal', previousExpanded: false, inThinking: true } },
				{ name: 'terminal/chatThinkingBlockToggle', data: { previousExpanded: false, inThinking: true } },
			]);
		});
	});

	test('data arriving cancels no-data timeout', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		hasRealOutputValue = true; // Would have expanded if no-data timeout fired
		setupAutoExpandLogic();

		// Command executes
		onCommandExecuted.fire(undefined);

		// Data arrives (cancels no-data timeout)
		onWillData.fire('output');

		// Command finishes immediately after data (before data timeout would fire)
		onCommandFinished.fire(undefined);

		// Wait past all timeouts (faked timers advance instantly)
		await timeout(TerminalToolAutoExpandTimeout.NoData + 100);

		assert.strictEqual(isExpanded, false, 'No-data timeout should be cancelled when data arrives');
	}));
});

suite('ChatTerminalToolOutputSection layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	// Mounts the real section with the real snapshot mirror over a faked detached terminal,
	// so the asserted heights are what actually reaches the DOM. Regression coverage for the
	// sliced-last-row symptom of #328299: the box height must derive from the mirror's
	// painted cell height, not the configuration-font estimate.
	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let XTermBaseCtor: typeof Terminal;
	let fakes: ReturnType<typeof createFakeDetachedTerminal>[];
	let mirrorFont: ITerminalFont;
	let container: HTMLElement;
	let themeService: TestThemeService;

	setup(async () => {
		configurationService = new TestConfigurationService();
		instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		themeService = new TestThemeService();
		instantiationService.stub(IThemeService, themeService);
		XTermBaseCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		fakes = [];
		// Mirror metrics deliberately differ from the config estimate below so the tests can
		// tell which source the layout used
		mirrorFont = { fontFamily: 'monospace', fontSize: 12, letterSpacing: 0, lineHeight: 1, charWidth: 10, charHeight: 20 };
		instantiationService.stub(ITerminalService, {
			createDetachedTerminal: async (options: IDetachedXTermOptions) => {
				const fake = createFakeDetachedTerminal(XTermBaseCtor, options, mirrorFont);
				fakes.push(fake);
				return fake.instance;
			}
		} as Partial<ITerminalService>);
		instantiationService.stub(ITerminalConfigurationService, {
			getFont: () => ({ fontFamily: 'monospace', fontSize: 10, letterSpacing: 0, lineHeight: 1, charWidth: 6, charHeight: 10 })
		} as Partial<ITerminalConfigurationService>);
		instantiationService.stub(IAccessibleViewService, {
			getOpenAriaHint: () => null
		} as Partial<IAccessibleViewService>);
		container = mainWindow.document.createElement('div');
		container.style.width = '800px';
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
	});

	function createSection(output: IChatTerminalToolInvocationData['terminalCommandOutput'], fullOutputAction?: IAction, options?: { command?: ITerminalCommand; source?: IChatTerminalOutputSource; isRunning?: () => boolean; terminal?: ITerminalInstance }): ChatTerminalToolOutputSection {
		const section = store.add(instantiationService.createInstance(
			ChatTerminalToolOutputSection,
			async () => options?.terminal,
			() => options?.command,
			() => options?.source,
			() => output,
			() => 'echo test',
			() => undefined,
			() => undefined,
			() => options?.isRunning?.() ?? false,
			() => fullOutputAction,
			false,
		));
		container.appendChild(section.domNode);
		return section;
	}

	for (const alreadyReady of [false, true]) {
		test(`concurrent expansions share one live terminal mirror when xterm is ${alreadyReady ? 'ready' : 'pending'}`, async () => {
			const raw = store.add(new XTermBaseCtor({ cols: 80, rows: 10 }));
			const marker = raw.registerMarker(0);
			assert.ok(marker);
			store.add(marker);
			const xterm = new class extends mock<XtermTerminal>() {
				override readonly raw = raw;
				override async getRangeAsVT(): Promise<string> {
					return 'test output\r\n';
				}
			}();
			const command = new class extends mock<ITerminalCommand>() {
				override readonly command = 'echo test';
				override readonly executedMarker = marker;
				override readonly endMarker = marker;
			}();
			const ready = new DeferredPromise<XtermTerminal | undefined>();
			const readyRequested = new DeferredPromise<void>();
			const terminal = new class extends mock<ITerminalInstance>() {
				override readonly isDisposed = false;
				override readonly xterm = xterm;
				override get xtermReadyPromise(): Promise<XtermTerminal | undefined> {
					void readyRequested.complete();
					return ready.p;
				}
			}();
			if (alreadyReady) {
				await ready.complete(xterm);
			}
			const section = createSection(undefined, undefined, { command, terminal });
			const expansions = Array.from({ length: 50 }, () => section.toggle(true));
			await readyRequested.p;
			if (!alreadyReady) {
				await ready.complete(xterm);
			}
			await Promise.all(expansions);
			await section.refresh();
			const firstLine = fakes[0]?.raw.buffer.active.getLine(0)?.translateToString(true);
			const disposeSpies = fakes.map(fake => sinon.spy(fake.instance, 'dispose'));
			section.dispose();
			assert.deepStrictEqual({
				mirrors: fakes.length,
				firstLine,
				disposeCalls: disposeSpies.map(spy => spy.callCount),
			}, {
				mirrors: 1,
				firstLine: 'test output',
				disposeCalls: [1],
			});
		});
	}

	test('a collapse requested while the output loads is not undone by the pending expansion', async () => {
		const section = createSection({ text: 'output' });
		const expansion = section.toggle(true);
		await section.toggle(false);
		await expansion;
		assert.strictEqual(section.isExpanded, false);
	});

	test('only enables Enter and View Full Output activation for completed output with an enabled action', async () => {
		let running = true;
		let opens = 0;
		const action = toAction({ id: 'test.openFullOutput', label: 'Open Full Output', run: () => { opens++; } });
		const section = createSection({ text: 'preview', truncated: true }, action, { isRunning: () => running });
		await section.toggle(true);
		const region = section.domNode.querySelector<HTMLElement>('.monaco-scrollable-element');
		assert.ok(region);
		const pressEnter = () => region.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const state = () => ({ opens, guidance: section.domNode.querySelector('.chat-terminal-output-truncation')?.textContent });
		pressEnter();
		await timeout(0);
		const runningState = state();

		running = false;
		await section.refresh();
		pressEnter();
		await timeout(0);
		viewFullOutputLink(section).click();
		await timeout(0);
		const completedState = state();

		action.enabled = false;
		await section.refresh();
		pressEnter();
		await timeout(0);
		const disabledState = state();

		assert.deepStrictEqual({ runningState, completedState, disabledState }, {
			runningState: { opens: 0, guidance: 'Output truncated.' },
			completedState: { opens: 2, guidance: fullOutputPreviewGuidance },
			disabledState: { opens: 2, guidance: 'Output truncated.' },
		});
	});

	for (const hasReference of [false, true]) {
		for (const rawOutput of [undefined, '', 'live output']) {
			test(`accessible full output guidance for a command with ${hasReference ? 'a reference' : 'no reference'} and ${JSON.stringify(rawOutput)} output`, () => {
				const command = new class extends mock<ITerminalCommand>() {
					override readonly command = 'echo test';
					override getOutput(): string | undefined {
						return rawOutput;
					}
				}();
				const action = hasReference ? toAction({ id: 'test.openFullOutput', label: 'Open Full Output', run: () => { } }) : undefined;
				const section = createSection({
					text: 'stored preview',
					truncated: hasReference,
				}, action, { command });
				const outputText = rawOutput || (hasReference ? 'A preview is not available.' : 'No output was produced by the command.');
				const hint = hasReference
					? '\nUse Open Full Output (Read-Only) to view the captured output.'
					: '';
				assert.strictEqual(section.getCommandAndOutputAsText(), `Command: echo test\n${outputText}${hint}`);
			});
		}
	}

	test('accessible full output guidance preserves nonempty truncated snapshots', () => {
		const section = createSection({
			text: 'line one\nline two\n',
			truncated: true,
		}, toAction({ id: 'test.openFullOutput', label: 'Open Full Output', run: () => { } }));
		assert.strictEqual(section.getCommandAndOutputAsText(), 'Command: echo test\nline one\nline two\nUse Open Full Output (Read-Only) to view the captured output.');
	});

	for (const text of ['', 'streamed output']) {
		test(`full output remains available with ${text ? 'a populated' : 'an empty'} non-PTY source`, async () => {
			const source: IChatTerminalOutputSource = {
				onDidChange: Event.None,
				output: text,
				outputPosition: { generation: 0, start: 0 },
				hasExited: true,
				exitCode: 0,
			};
			const section = createSection(
				{ text: '', truncated: true },
				toAction({ id: 'test.openFullOutput', label: 'Open Full Output', run: () => { } }),
				{ source },
			);
			await section.toggle(true);
			assert.deepStrictEqual({
				accessible: section.getCommandAndOutputAsText(),
				emptyMessage: text ? undefined : section.domNode.querySelector('.chat-terminal-output-empty')?.textContent,
			}, {
				accessible: `Command: echo test\n${text || 'A preview is not available.'}\nUse Open Full Output (Read-Only) to view the captured output.`,
				emptyMessage: text ? undefined : 'A preview is not available.',
			});
		});
	}

	test('rewrites the output when a replacement source takes over at the same position', async () => {
		const createOutputChannel = (value: string) => {
			const state: TerminalState = { title: 'Output', content: [{ type: 'unclassified', value }], claim: { kind: TerminalClaimKind.Client, clientId: 'test-client' }, lifecycle: { status: TerminalLifecycleStatus.Running }, isPty: false };
			const subscription: IAgentSubscription<TerminalState> = { value: state, verifiedValue: state, onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None };
			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T>(): IReference<IAgentSubscription<T>> {
					return { object: subscription as IAgentSubscription<T>, dispose: () => { } };
				}
			}();
			return store.add(new AgentHostOutputChannel(connection, URI.parse('agenthost-terminal:///replaced/output')));
		};
		let source: IChatTerminalOutputSource = createOutputChannel('first run\n');
		const section = createSection(undefined, undefined, { get source() { return source; } });
		await section.toggle(true);

		// Both channels start at the same position, so only their generations tell the two outputs apart.
		source = createOutputChannel('other run\n');
		await section.refresh();
		const sameLength = snapshotText(fakes[0].raw);
		source = createOutputChannel('another, longer run\n');
		await section.refresh();

		assert.deepStrictEqual({ mirrors: fakes.length, sameLength, longer: snapshotText(fakes[0].raw) }, { mirrors: 1, sameLength: 'other run', longer: 'another, longer run' });
	});

	test('accessible output keeps the scrollback of output that a stream has dropped', async () => {
		// Spaces fall where rows soft-wrap whatever the column count, and must survive joining the rows
		const wrapped = `${'a '.repeat(100)}end`;
		let output = `one\r\n${wrapped}\r\n`;
		let outputPosition = { generation: 1, start: 0 };
		const source: IChatTerminalOutputSource = { onDidChange: Event.None, get output() { return output; }, get outputPosition() { return outputPosition; }, hasExited: false, exitCode: undefined };
		const section = createSection(undefined, undefined, { source });
		await section.toggle(true);

		// The stream drops "one\r\n" as it appends "three\r\n", then appends "four\r\n" before the mirror renders again
		output = `${wrapped}\r\nthree\r\n`;
		outputPosition = { generation: 1, start: 5 };
		await section.refresh();
		output += 'four\r\n';
		const afterTrim = section.getCommandAndOutputAsText();

		// Once the stream drops output the mirror never showed, the mirror rewrites on its next render, so only the retained output remains
		output = 'six\r\n';
		outputPosition = { generation: 1, start: 1000 };
		const afterGap = section.getCommandAndOutputAsText();

		assert.deepStrictEqual({ firstRenderedLine: fakes[0].raw.buffer.active.getLine(0)?.translateToString(true), afterTrim, afterGap }, {
			firstRenderedLine: 'one',
			afterTrim: `Command: echo test\none\n${wrapped}\nthree\nfour`,
			afterGap: 'Command: echo test\nsix',
		});
	});

	test('keeps a collapsed mirror current, so expanding it again shows the stream without a gap', async () => {
		let output = '';
		let start = 0;
		const source: IChatTerminalOutputSource = { onDidChange: Event.None, get output() { return output; }, get outputPosition() { return { generation: 1, start }; }, hasExited: false, exitCode: undefined };
		const section = createSection(undefined, undefined, { source });
		// Streams numbered lines and, like a real source, keeps only its newest output
		const stream = async (from: number, to: number) => {
			for (let index = from; index < to; index++) {
				output += `line ${index}\r\n`;
				if (output.length > 60) {
					const dropped = output.length - 40;
					output = output.slice(dropped);
					start += dropped;
				}
				await section.refresh();
			}
		};

		await stream(0, 3);
		await section.toggle(true);
		await section.toggle(false);
		await stream(3, 40);
		await section.toggle(true);

		assert.deepStrictEqual({ mirrors: fakes.length, rendered: snapshotText(fakes[0].raw) }, {
			mirrors: 1,
			rendered: Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n'),
		});
	});

	function boxHeight(section: ChatTerminalToolOutputSection): string {
		const scrollable = section.domNode.querySelector('.monaco-scrollable-element') as HTMLElement | null;
		return scrollable?.style.height ?? '';
	}

	/** The expected box height for `rows` rows: rows × rowHeight plus the body's real padding. */
	function expectedHeight(section: ChatTerminalToolOutputSection, rows: number, rowHeight: number): string {
		const body = section.domNode.querySelector('.chat-terminal-output-body') as HTMLElement;
		const style = mainWindow.getComputedStyle(body);
		const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
		return `${rows * rowHeight + padding}px`;
	}

	test('uses theme variables without per-section theme listeners', () => {
		container.style.setProperty('--vscode-panel-background', '#010203');
		container.style.setProperty('--vscode-editor-background', '#040506');
		const listenerCountBefore = listenerCount(themeService._onThemeChange);
		const panelSection = createSection(undefined);
		const inChatEditor = ChatContextKeys.inChatEditor.bindTo(instantiationService.get(IContextKeyService));
		inChatEditor.set(true);
		const editorSection = createSection(undefined);
		for (let index = 2; index < 50; index++) {
			createSection(undefined);
		}
		inChatEditor.reset();
		const initialResolvedBackgrounds = [
			mainWindow.getComputedStyle(panelSection.domNode).backgroundColor,
			mainWindow.getComputedStyle(editorSection.domNode).backgroundColor,
		];
		container.style.setProperty('--vscode-panel-background', '#070809');
		container.style.setProperty('--vscode-editor-background', '#0a0b0c');

		assert.deepStrictEqual({
			listenerCounts: [listenerCountBefore, listenerCount(themeService._onThemeChange)],
			panelBackground: panelSection.domNode.style.backgroundColor,
			editorBackground: editorSection.domNode.style.backgroundColor,
			initialResolvedBackgrounds,
			updatedResolvedBackgrounds: [
				mainWindow.getComputedStyle(panelSection.domNode).backgroundColor,
				mainWindow.getComputedStyle(editorSection.domNode).backgroundColor,
			],
		}, {
			listenerCounts: [0, 0],
			panelBackground: 'var(--vscode-panel-background)',
			editorBackground: 'var(--vscode-editor-background)',
			initialResolvedBackgrounds: ['rgb(1, 2, 3)', 'rgb(4, 5, 6)'],
			updatedResolvedBackgrounds: ['rgb(7, 8, 9)', 'rgb(10, 11, 12)'],
		});
	});

	test('box height uses the mirror row height, not the config estimate', async () => {
		const section = createSection({ text: 'l1\r\nl2\r\nl3' });
		await section.toggle(true);
		assert.strictEqual(boxHeight(section), expectedHeight(section, 3, 20));
	});

	test('keeps full-output guidance inside the output box and outside terminal scrolling', async () => {
		container.style.width = '280px';
		const section = createSection(
			{
				text: Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\r\n'),
				truncated: true,
			},
			toAction({ id: 'test.openFullOutput', label: 'Open Full Output', run: () => { } }),
		);
		await section.toggle(true);
		const scrollable = section.domNode.querySelector<HTMLElement>(':scope > .monaco-scrollable-element');
		const guidance = section.domNode.querySelector<HTMLElement>(':scope > .chat-terminal-output-truncation');
		assert.ok(scrollable);
		assert.ok(guidance);
		const maxHeight = Number.parseFloat(mainWindow.getComputedStyle(section.domNode).maxHeight);

		assert.deepStrictEqual({
			footer: section.domNode.querySelector('.chat-terminal-full-output-footer'),
			totalHeight: section.domNode.offsetHeight <= maxHeight,
			guidanceInsideScroller: scrollable.contains(guidance),
			truncation: guidance.textContent,
		}, {
			footer: null,
			totalHeight: true,
			guidanceInsideScroller: false,
			truncation: fullOutputPreviewGuidance,
		});
	});

	test('falls back to the config-font estimate while mirror metrics are unavailable', async () => {
		mirrorFont = { ...mirrorFont, charHeight: 0 };
		const section = createSection({ text: 'l1\r\nl2\r\nl3' });
		await section.toggle(true);
		assert.strictEqual(boxHeight(section), expectedHeight(section, 3, 10));
	});

	/* eslint-disable local/code-no-bracket-notation-for-identifiers -- Keep private layout access type-checked without exposing test-only APIs. */
	for (const reflow of [undefined, true, false]) {
		for (const streamed of [false, true]) {
			test(`respects ${reflow === undefined ? 'default' : reflow ? 'enabled' : 'disabled'} reflow for ${streamed ? 'streamed' : 'snapshot'} output`, async () => {
				await configurationService.setUserConfiguration(ChatConfiguration.TerminalOutputReflow, reflow);
				container.style.width = '220px';
				const text = 'x'.repeat(100);
				const section = createSection(streamed ? undefined : { text }, undefined, streamed ? {
					source: { output: text, outputPosition: { generation: 0, start: 0 }, onDidChange: Event.None, hasExited: false, exitCode: undefined },
				} : undefined);
				await section.toggle(true);
				const fake = fakes[0];
				const initialColumns = fake.raw.cols;
				const initialWriteCalls = fake.counters.writeCalls;
				container.style.width = '800px';
				await section['_handleResize']();

				assert.deepStrictEqual({
					initiallyFixed: initialColumns === 80,
					resized: fake.raw.cols !== initialColumns,
					heightMatchesRows: boxHeight(section) === expectedHeight(section, Math.ceil(text.length / fake.raw.cols), 20),
					rewrites: fake.counters.writeCalls - initialWriteCalls,
				}, {
					initiallyFixed: reflow === false,
					resized: reflow !== false,
					heightMatchesRows: true,
					rewrites: 0,
				});
			});
		}
	}

	for (const collapsed of [false, true]) {
		test(`applies reflow setting changes to ${collapsed ? 'collapsed' : 'expanded'} output`, async () => {
			container.style.width = '220px';
			const section = createSection({ text: 'x'.repeat(100) });
			await section.toggle(true);
			const fake = fakes[0];
			const reflowColumns = fake.raw.cols;
			const results = [];
			for (const reflow of [false, true]) {
				if (collapsed) {
					await section.toggle(false);
				}
				await configurationService.setUserConfiguration(ChatConfiguration.TerminalOutputReflow, reflow);
				configurationService.onDidChangeConfigurationEmitter.fire({
					affectsConfiguration: key => key === ChatConfiguration.TerminalOutputReflow,
					affectedKeys: new Set([ChatConfiguration.TerminalOutputReflow]),
					source: ConfigurationTarget.USER,
					change: { keys: [ChatConfiguration.TerminalOutputReflow], overrides: [] },
				});
				if (collapsed) {
					await section.toggle(true);
				} else {
					await timeout(0);
				}
				results.push({
					cols: fake.raw.cols,
					heightMatchesRows: boxHeight(section) === expectedHeight(section, Math.ceil(100 / fake.raw.cols), 20),
					writeCalls: fake.counters.writeCalls,
				});
			}
			assert.deepStrictEqual(results, [
				{ cols: 80, heightMatchesRows: true, writeCalls: 1 },
				{ cols: reflowColumns, heightMatchesRows: true, writeCalls: 1 },
			]);
		});
	}

	test('scans output once after resizing and preserves native reflow', async () => {
		const text = 'x'.repeat(100);
		const section = createSection({ text });
		await section.toggle(true);
		const scrollable = section['_scrollableContainer'];
		assert.ok(scrollable);
		const scan = sinon.spy(scrollable, 'scanDomNode');
		const fake = fakes[0];
		const initialColumns = fake.raw.cols;
		const initialWriteCalls = fake.counters.writeCalls;
		const results = [];

		for (const width of [220, 800, 800]) {
			scan.resetHistory();
			container.style.width = `${width}px`;
			await section['_handleResize']();
			const rows = Math.min(10, Math.ceil(text.length / fake.raw.cols));
			results.push({
				scans: scan.callCount,
				narrower: fake.raw.cols < initialColumns,
				heightMatchesReflow: boxHeight(section) === expectedHeight(section, rows, 20),
				rewrites: fake.counters.writeCalls - initialWriteCalls,
			});
		}

		assert.deepStrictEqual(results, [
			{ scans: 1, narrower: true, heightMatchesReflow: true, rewrites: 0 },
			{ scans: 1, narrower: false, heightMatchesReflow: true, rewrites: 0 },
			{ scans: 1, narrower: false, heightMatchesReflow: true, rewrites: 0 },
		]);
	});

	test('scans output once without a mirror and while collapsed', async () => {
		const section = createSection(undefined);
		await section.toggle(true);
		const scrollable = section['_scrollableContainer'];
		assert.ok(scrollable);
		const scan = sinon.spy(scrollable, 'scanDomNode');

		await section['_handleResize']();
		const expandedScans = scan.callCount;
		await section.toggle(false);
		scan.resetHistory();
		await section['_handleResize']();

		assert.deepStrictEqual({ expandedScans, collapsedScans: scan.callCount }, { expandedScans: 1, collapsedScans: 1 });
	});

	test('keeps the output row cap when reflow does not change the columns', async () => {
		const section = createSection({ text: 'line\r\n'.repeat(20) });
		await section.toggle(true);
		const columns = fakes[0].raw.cols;
		section.domNode.style.maxHeight = expectedHeight(section, 2, 20);

		await section['_handleResize']();

		assert.deepStrictEqual({
			columns: fakes[0].raw.cols,
			height: boxHeight(section),
		}, {
			columns,
			height: expectedHeight(section, 2, 20),
		});
	});

	test('does not lay out or scroll after disposal during reflow', async () => {
		const section = createSection(undefined);
		await section.toggle(true);
		const reflow = new DeferredPromise<{ lineCount: number }>();
		let layouts = 0;
		let scrolls = 0;
		section['_layoutMirrorWidth'] = () => reflow.p;
		section['_layoutOutput'] = () => layouts++;
		section['_scrollOutputToBottom'] = () => scrolls++;

		const resize = section['_handleResize']();
		section.dispose();
		await reflow.complete({ lineCount: 3 });
		await resize;

		assert.deepStrictEqual({ layouts, scrolls }, { layouts: 0, scrolls: 0 });
	});

	test('defers and coalesces mirror reflow with output layout', async () => {
		const section = createSection(undefined);
		await section.toggle(true);
		section['_outputRelayout'].clear();
		const laidOut = new DeferredPromise<void>();
		let reflows = 0;
		let layouts = 0;
		let scrolls = 0;
		section['_layoutMirrorWidth'] = async () => {
			reflows++;
			return { lineCount: 3 };
		};
		section['_layoutOutput'] = () => {
			layouts++;
			void laidOut.complete();
		};
		section['_scrollOutputToBottom'] = () => scrolls++;

		section['_scheduleOutputRelayout']();
		section['_scheduleOutputRelayout']();
		const beforeFrame = { reflows, layouts, scrolls };
		await laidOut.p;

		assert.deepStrictEqual({ beforeFrame, afterFrame: { reflows, layouts, scrolls } }, {
			beforeFrame: { reflows: 0, layouts: 0, scrolls: 0 },
			afterFrame: { reflows: 1, layouts: 1, scrolls: 1 },
		});
	});

	test('cancels scheduled output layout on disposal', async () => {
		const section = createSection(undefined);
		await section.toggle(true);
		section['_outputRelayout'].clear();
		let reflows = 0;
		let layouts = 0;
		let scrolls = 0;
		section['_layoutMirrorWidth'] = async () => {
			reflows++;
			return { lineCount: 3 };
		};
		section['_layoutOutput'] = () => layouts++;
		section['_scrollOutputToBottom'] = () => scrolls++;

		section['_scheduleOutputRelayout']();
		section.dispose();
		await new Promise<void>(resolve => store.add(scheduleAtNextAnimationFrame(mainWindow, resolve)));

		assert.deepStrictEqual({ reflows, layouts, scrolls }, { reflows: 0, layouts: 0, scrolls: 0 });
	});
	/* eslint-enable local/code-no-bracket-notation-for-identifiers */

	test('relayouts when the mirror announces changed cell metrics', async () => {
		const section = createSection({ text: 'l1\r\nl2\r\nl3' });
		await section.toggle(true);
		assert.strictEqual(boxHeight(section), expectedHeight(section, 3, 20));

		// Simulate the renderer reporting different metrics (first render replacing the
		// estimate, or a DPR change): mutate the font the fake reports, then open the raw
		// terminal so xterm fires a real render event
		mirrorFont.charHeight = 30;
		const fake = fakes[0];
		const renderFired = new Promise<void>(resolve => {
			const listener = fake.raw.onRender(() => {
				listener.dispose();
				resolve();
			});
		});
		const host = mainWindow.document.createElement('div');
		container.appendChild(host);
		fake.raw.open(host);
		await renderFired;
		await timeout(0);

		assert.strictEqual(boxHeight(section), expectedHeight(section, 3, 30));
	});
});
