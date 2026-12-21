/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { $, EventType, isHTMLElement } from '../../../../../../../base/browser/dom.js';
import { timeout } from '../../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { isResourceMultiDiffEditorInput } from '../../../../../../common/editor.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { TestTelemetryService } from '../../../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { ChatCollapsibleContentPart } from '../../../../browser/widget/chatContentParts/chatCollapsibleContentPart.js';
import { ChatThinkingContentPart, maybePickFunWorkingMessage, splitReasoningSummaryRows } from '../../../../browser/widget/chatContentParts/chatThinkingContentPart.js';
import { getToolInvocationIcon } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolPartUtilities.js';
import { IChatExternalEdit, IChatMarkdownContent, IChatTerminalToolInvocationData, IChatThinkingPart, IChatToolInvocation, IChatToolInvocationSerialized, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { IChatContentPartDiffData, IChatContentPartRenderContext, InlineTextModelCollection } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { IChatRendererContent, IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import { ChatToolInvocation } from '../../../../common/model/chatProgressTypes/chatToolInvocation.js';
import { IChatMarkdownAnchorService } from '../../../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { ChatUtilityModelService, IChatUtilityModelService } from '../../../../common/chatUtilityModelService.js';
import { IChatThinkingTitleRequest } from '../../../../common/chatThinkingTitleService.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IRenderedMarkdown, MarkdownRenderOptions, renderMarkdown } from '../../../../../../../base/browser/markdownRenderer.js';
import { IMarkdownString, MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { ChatConfiguration, ChatProgressVerbosity, ThinkingDisplayMode } from '../../../../common/constants.js';
import { getChatProgressPresentationPolicy } from '../../../../browser/widget/chatContentParts/chatProgressPresentation.js';
import { EditorPool, DiffEditorPool } from '../../../../browser/widget/chatContentParts/chatContentCodePools.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { ILanguageModelsService } from '../../../../common/languageModels.js';
import { ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { ChatToolInvocationSummary } from '../../../../common/tools/toolInvocationSummary.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { chatSessionResourceToId } from '../../../../common/model/chatUri.js';
import { mock, upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { IAgentHostService } from '../../../../../../../platform/agentHost/common/agentService.js';
import { getCompactCodicon } from '../../../../browser/chatIcons.js';
import { resolveResponseSelection } from '../../../../browser/responseSelectionResolver.js';
import '../../../../browser/widget/media/chat.css';

suite('ChatThinkingContentPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let disposables: DisposableStore;
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;
	let mockConfigurationService: TestConfigurationService;
	let mockMarkdownRenderer: IMarkdownRenderer;
	let mockAnchorService: IChatMarkdownAnchorService;
	let mockHoverService: IHoverService;
	let mockLanguageModelsService: ILanguageModelsService;

	function createMockRenderContext(isComplete: boolean = false): IChatContentPartRenderContext {
		const mockElement: Partial<IChatResponseViewModel> = {
			isComplete,
			id: 'test-response-id',
			sessionResource: URI.parse('chat-session://test/session1'),
			get model() { return {} as IChatResponseViewModel['model']; }
		};

		return {
			element: mockElement as IChatResponseViewModel,
			inlineTextModels: {} as InlineTextModelCollection,
			elementIndex: 0,
			container: mainWindow.document.createElement('div'),
			content: [],
			contentIndex: 0,
			editorPool: {} as EditorPool,
			codeBlockStartIndex: 0,
			treeStartIndex: 0,
			diffEditorPool: {} as DiffEditorPool,
			currentWidth: observableValue('currentWidth', 500),
			onDidChangeVisibility: Event.None
		};
	}

	/** Read-only chats preview thinking while it streams and collapse it afterwards, instead of using the fixed scrolling panel. */
	function createReadOnlyRenderContext(isComplete: boolean = false): IChatContentPartRenderContext {
		return { ...createMockRenderContext(isComplete), readOnly: true };
	}

	function createThinkingPart(value?: string, id?: string): IChatThinkingPart {
		return {
			kind: 'thinking',
			value: value ?? '',
			id: id ?? 'test-thinking-id'
		};
	}

	function createThinkingContentPart(
		content: IChatThinkingPart,
		context: IChatContentPartRenderContext,
		markdownRenderer: IMarkdownRenderer = mockMarkdownRenderer,
		isComplete = false
	): ChatThinkingContentPart {
		return store.add(instantiationService.createInstance(
			ChatThinkingContentPart,
			content,
			context,
			markdownRenderer,
			isComplete
		));
	}

	/** A live read-only preview that was collapsed, so its header follows the current activity and its items stay lazy. */
	function createCollapsedPreviewPart(content: IChatThinkingPart, markdownRenderer: IMarkdownRenderer = mockMarkdownRenderer): ChatThinkingContentPart {
		const part = createThinkingContentPart(content, createReadOnlyRenderContext(), markdownRenderer, false);
		part.collapseContent();
		return part;
	}

	function createDiffData(added: number, removed: number, resourceName = 'file.ts', version = '1'): IChatContentPartDiffData {
		return {
			added,
			removed,
			resources: [{
				resource: URI.file(`/workspace/${resourceName}`),
				originalURI: URI.file(`/snapshots/${version}/before/${resourceName}`),
				modifiedURI: URI.file(`/snapshots/${version}/after/${resourceName}`),
			}],
		};
	}

	setup(() => {
		disposables = store.add(new DisposableStore());
		instantiationService = workbenchInstantiationService(undefined, store);

		mockConfigurationService = new TestConfigurationService();
		instantiationService.stub(IConfigurationService, mockConfigurationService);

		// Create a mock markdown renderer
		mockMarkdownRenderer = {
			render: (_markdown: IMarkdownString, options?: MarkdownRenderOptions, outElement?: HTMLElement): IRenderedMarkdown => {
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
			register: () => toDisposable(() => { }),
			lastFocusedAnchor: undefined
		};
		instantiationService.stub(IChatMarkdownAnchorService, mockAnchorService);

		// Mock hover service
		mockHoverService = {
			_serviceBrand: undefined,
			showHover: () => undefined,
			showDelayedHover: () => undefined,
			showAndFocusLastHover: () => { },
			hideHover: () => { },
			setupDelayedHover: () => toDisposable(() => { }),
			setupManagedHover: () => ({ dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } }),
			showManagedHover: () => undefined,
			isHovered: () => false,
		} as unknown as IHoverService;
		instantiationService.stub(IHoverService, mockHoverService);

		// Mock language models service
		mockLanguageModelsService = {
			_serviceBrand: undefined,
			onDidChangeLanguageModels: Event.None,
			getLanguageModelIds: () => [],
			lookupLanguageModel: () => undefined,
			selectLanguageModels: async () => [],
			registerLanguageModelChat: () => toDisposable(() => { }),
			sendChatRequest: async () => ({ stream: (async function* () { })(), result: Promise.resolve({}) }),
			computeTokenLength: async () => 0
		} as unknown as ILanguageModelsService;
		instantiationService.stub(ILanguageModelsService, mockLanguageModelsService);
		instantiationService.stub(IAgentHostService, new class extends mock<IAgentHostService>() { }());
		instantiationService.stub(IChatUtilityModelService, store.add(instantiationService.createInstance(ChatUtilityModelService)));
	});

	teardown(() => {
		sinon.restore();
		disposables.dispose();
	});

	test('replace thinking phrases suppresses fun default phrases', () => {
		mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingPhrases, {
			mode: 'replace',
			phrases: ['Custom phrase'],
		});

		assert.strictEqual(maybePickFunWorkingMessage(mockConfigurationService, () => 0), undefined);
	});

	test('uses a search icon only when no problems were found', () => {
		assert.deepStrictEqual({
			referenceName: getToolInvocationIcon('problems', { icon: Codicon.error }, 'Checked files, no problems found'),
			internalTool: getToolInvocationIcon('get_errors', { icon: Codicon.error }, 'Checked files, no problems found'),
			contributedTool: getToolInvocationIcon('copilot_getErrors', { icon: Codicon.error }, 'Checked files, no problems found'),
			renderedMessage: getToolInvocationIcon('get_errors', { icon: Codicon.error }, 'Checked files, no\u00a0problems\u00a0found'),
			problemsFound: getToolInvocationIcon('problems', { icon: Codicon.error }, 'Checked files, 2 problems found'),
			unrelatedTool: getToolInvocationIcon('terminal', { icon: Codicon.terminal }, 'No problems found'),
		}, {
			referenceName: Codicon.search,
			internalTool: Codicon.search,
			contributedTool: Codicon.search,
			renderedMessage: Codicon.search,
			problemsFound: Codicon.error,
			unrelatedTool: Codicon.terminal,
		});
	});

	test('uses a comment icon for comment tools', () => {
		assert.deepStrictEqual({
			addComment: getToolInvocationIcon('addComment'),
			listComments: getToolInvocationIcon('listComments'),
			deleteComments: getToolInvocationIcon('deleteComments'),
			resolveComments: getToolInvocationIcon('resolveComments'),
			viewUnreviewedComments: getToolInvocationIcon('viewUnreviewedComments'),
			prefixedComment: getToolInvocationIcon('mcp__host__addComment'),
		}, {
			addComment: Codicon.comment,
			listComments: Codicon.comment,
			deleteComments: Codicon.comment,
			resolveComments: Codicon.comment,
			viewUnreviewedComments: Codicon.comment,
			prefixedComment: Codicon.mcp,
		});
	});

	test('uses the compact edit icon for file editing tools', () => {
		assert.deepStrictEqual(
			['edit_file', 'create_file', 'replace_string', 'apply_patch'].map(toolId => getCompactCodicon(getToolInvocationIcon(toolId)).id),
			Array(4).fill(Codicon.editCompact.id),
		);
	});

	for (const isToolChain of [false, true]) {
		test(`uses a compact persistent header icon (isToolChain=${isToolChain})`, () => {
			const context = { ...createMockRenderContext(), suppressProgressShimmer: true, isToolChain };
			const part = createThinkingContentPart(createThinkingPart('Reasoning'), context);
			const iconClass = () => part.domNode.querySelector('.chat-used-context-label .monaco-button > .codicon')?.className;
			const streaming = iconClass();
			part.expandContent();
			const expanded = iconClass();
			part.finalizeTitleIfDefault();

			const expected = `codicon codicon-${isToolChain ? Codicon.toolsCompact.id : Codicon.thinkingCompact.id}`;
			assert.deepStrictEqual({ streaming, expanded, completed: iconClass() }, {
				streaming: expected,
				expanded: expected,
				completed: expected,
			});
		});
	}

	test('resolves known tool icons when a provider supplies only the generic tool icon', () => {
		const tools = ['read', 'read_file', 'view', 'search', 'rg', 'glob', 'terminal', 'bash', 'powershell', 'custom_tool'];
		const icons = [Codicon.book, Codicon.book, Codicon.book, Codicon.search, Codicon.search, Codicon.search, Codicon.terminal, Codicon.terminal, Codicon.terminal, Codicon.tools];
		assert.deepStrictEqual({
			inferred: tools.map(toolId => getToolInvocationIcon(toolId)),
			generic: tools.map(toolId => getToolInvocationIcon(toolId, { icon: Codicon.tools })),
			custom: getToolInvocationIcon('read_file', { icon: Codicon.beaker }),
		}, { inferred: icons, generic: icons, custom: Codicon.beaker });
	});

	test('uses the MCP icon instead of registered or inferred tool icons', () => {
		const source: ToolDataSource = { type: 'mcp', label: 'Reference', serverLabel: 'Reference', collectionId: 'reference', definitionId: 'reference', instructions: '' };
		assert.deepStrictEqual({
			source: getToolInvocationIcon('read_file', { source }),
			registered: getToolInvocationIcon('search', { icon: Codicon.tools, source }),
			problems: getToolInvocationIcon('get_errors', { icon: Codicon.error, source }, 'No problems found'),
			agentHost: getToolInvocationIcon('mcp__reference__read', { icon: Codicon.book }),
		}, { source: Codicon.mcp, registered: Codicon.mcp, problems: Codicon.mcp, agentHost: Codicon.mcp });
	});

	suite('Persistent tool previews', () => {
		setup(() => {
			mockConfigurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, ChatProgressVerbosity.Compact);
			mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingGenerateTitles, false);
		});

		function createToolChain(complete = false) {
			const context = { ...createMockRenderContext(complete), suppressProgressShimmer: true, isToolChain: true };
			const part = createThinkingContentPart(createThinkingPart(), context, mockMarkdownRenderer, complete);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			return part;
		}

		test('updates a tool row when its MCP icon arrives during execution', () => {
			const part = createToolChain();
			const tool = new ChatToolInvocation(
				{ invocationMessage: 'Search tools' },
				{ id: 'search', displayName: 'Search tools', modelDescription: 'Search tools', source: ToolDataSource.Internal },
				'call-mcp', undefined, undefined,
			);
			part.appendItem(() => ({ domNode: $('div', undefined, 'Search tools') }), tool.toolId, tool);
			const icon = () => part.domNode.querySelector('.chat-thinking-tool-wrapper > .chat-thinking-icon')?.className;
			const before = icon();
			tool.updateIcon(Codicon.mcp);
			assert.deepStrictEqual([before, icon()], [
				'chat-thinking-icon codicon codicon-search-compact',
				'chat-thinking-icon codicon codicon-mcp-compact',
			]);
		});

		function appendVisibilityControlledTool(part: ChatThinkingContentPart, id: string, visible: boolean) {
			const tool = new ChatToolInvocation(
				{ invocationMessage: `Read ${id}` },
				{ id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal },
				id, undefined, {},
			);
			void tool.didExecuteTool(undefined);
			const isVisible = observableValue(id, visible);
			const element = $('div', undefined, `Read ${id}`);
			let materialized = 0;
			part.appendItem(() => {
				materialized++;
				return { domNode: element, isVisible };
			}, tool.toolId, tool);
			return { tool, element, isVisible, get materialized() { return materialized; } };
		}

		for (const initiallyVisible of [false, true]) {
			for (const hiddenFirst of [false, true]) {
				test(`tool-chain summary and expansion follow visible rows (initiallyVisible=${initiallyVisible}, hiddenFirst=${hiddenFirst})`, () => {
					const part = createToolChain();
					const tools = (hiddenFirst ? ['changing', 'visible'] : ['visible', 'changing']).map(id =>
						appendVisibilityControlledTool(part, id, id === 'visible' || initiallyVisible));
					const changing = tools.find(item => item.tool.toolCallId === 'changing')!;
					const visible = tools.find(item => item.tool.toolCallId === 'visible')!;
					part.finalizeTitleIfDefault();
					const button = part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button')!;
					const snapshot = () => ({
						title: part.domNode.style.display === 'none' ? undefined : button.textContent,
						rows: [...part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-tool-wrapper')].filter(row => row.style.display !== 'none').length,
						expandable: button.style.pointerEvents !== 'none',
					});
					const initial = snapshot();
					changing.isVisible.set(false, undefined);
					const mixed = snapshot();
					visible.isVisible.set(false, undefined);
					const empty = { ...snapshot(), expanded: part.expanded.get() };
					changing.isVisible.set(true, undefined);
					const revived = snapshot();
					visible.isVisible.set(true, undefined);
					const both = snapshot();
					changing.isVisible.set(false, undefined);
					changing.element.parentElement?.remove();
					part.removeMaterializedItem(changing.tool.toolCallId);
					changing.isVisible.set(true, undefined);
					const afterRemoval = snapshot();
					visible.isVisible.set(false, undefined);
					const final = snapshot();
					assert.deepStrictEqual({ initial, mixed, empty, revived, both, afterRemoval, final }, {
						initial: { title: initiallyVisible ? 'Finished with 2 steps' : 'Finished with 1 step', rows: initiallyVisible ? 2 : 1, expandable: true },
						mixed: { title: 'Finished with 1 step', rows: 1, expandable: true },
						empty: { title: undefined, rows: 0, expandable: false, expanded: false },
						revived: { title: 'Finished with 1 step', rows: 1, expandable: true },
						both: { title: 'Finished with 2 steps', rows: 2, expandable: true },
						afterRemoval: { title: 'Finished with 1 step', rows: 1, expandable: true },
						final: { title: undefined, rows: 0, expandable: false },
					});
				});
			}
		}

		test('materializing a hidden lazy tool updates the completed chain summary', () => {
			const part = createToolChain(true);
			const hidden = appendVisibilityControlledTool(part, 'hidden', false);
			const visible = appendVisibilityControlledTool(part, 'visible', true);
			part.finalizeTitleIfDefault();
			const before = [hidden.materialized, visible.materialized];
			part.expandContent();
			const button = part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button')!;
			const title = button.textContent;
			hidden.isVisible.set(true, undefined);
			const revealedTitle = button.textContent;
			hidden.isVisible.set(false, undefined);
			visible.isVisible.set(false, undefined);
			assert.deepStrictEqual({
				before,
				after: [hidden.materialized, visible.materialized],
				title,
				revealedTitle,
				expandableWhenEmpty: button.style.pointerEvents !== 'none',
				expandedWhenEmpty: part.expanded.get(),
			}, {
				before: [0, 0],
				after: [1, 1],
				title: 'Finished with 1 step',
				revealedTitle: 'Finished with 2 steps',
				expandableWhenEmpty: false,
				expandedWhenEmpty: false,
			});
		});

		test('visibility changes ignore generated chain summaries', () => {
			const part = createToolChain();
			const first = appendVisibilityControlledTool(part, 'first', true);
			appendVisibilityControlledTool(part, 'second', true);
			first.tool.generatedTitle = 'Reviewed the renderer';
			part.finalizeTitleIfDefault();
			first.isVisible.set(false, undefined);
			assert.strictEqual(part.domNode.querySelector(':scope > .chat-used-context-label .monaco-button')?.textContent, 'Finished with 1 step');
		});

		test('does not generate titles for tool chains', () => {
			mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingGenerateTitles, true);
			let modelSelections = 0;
			mockLanguageModelsService.selectLanguageModels = async () => {
				modelSelections++;
				return ['utility'];
			};
			const part = createToolChain();
			appendVisibilityControlledTool(part, 'first', true);
			appendVisibilityControlledTool(part, 'second', true);

			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				title: part.domNode.querySelector(':scope > .chat-used-context-label .monaco-button')?.textContent,
				modelSelections,
			}, {
				title: 'Finished with 2 steps',
				modelSelections: 0,
			});
		});

		for (const restored of [false, true]) {
			test(`summarizes host read facts locally and preserves their accessible title (restored=${restored})`, async () => {
				mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingGenerateTitles, true);
				const selectModel = sinon.spy(mockLanguageModelsService, 'selectLanguageModels');
				const sendRequest = sinon.spy(mockLanguageModelsService, 'sendChatRequest');
				const part = createToolChain(restored);
				for (const [startLine, endLine] of [[1, 60], [40, 100]]) {
					const tool = new ChatToolInvocation(
						{ invocationMessage: 'Read file' },
						{ id: 'copilot_readFile', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal },
						`read-${startLine}`, undefined, { filePath: '/workspace/file.ts', startLine, endLine },
					);
					tool.summary = { kind: 'read', resources: [{ uri: URI.file('/workspace/file.ts') }] };
					await tool.didExecuteTool({ content: [] });
					part.appendItem(() => ({ domNode: $('div', undefined, 'Read file') }), tool.toolId, restored ? tool.toJSON() : tool);
				}
				part.finalizeTitleIfDefault();
				part.finalizeTitleIfDefault();
				const button = part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button');
				assert.deepStrictEqual({
					title: button?.textContent,
					ariaLabel: button?.ariaLabel,
					modelSelections: selectModel.callCount,
					utilityRequests: sendRequest.callCount,
				}, { title: 'Read file.ts', ariaLabel: 'Read file.ts', modelSelections: 0, utilityRequests: 0 });
			});
		}

		test('refreshes deterministic summaries when tools finish and visibility changes', async () => {
			const part = createToolChain();
			const visible = observableValue('visible', true);
			const tools = ['first', 'second'].map(query => new ChatToolInvocation(
				{ invocationMessage: 'Search files' },
				{ id: 'grep_search', displayName: 'Search', modelDescription: 'Search', source: ToolDataSource.Internal },
				query, undefined, { query },
			));
			for (const tool of tools) {
				part.appendItem(() => ({ domNode: $('div', undefined, 'Search files'), isVisible: tool === tools[1] ? visible : undefined }), tool.toolId, tool);
			}
			part.finalizeTitleIfDefault();
			const button = part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button')!;
			const titles = [button.textContent];
			tools[0].summary = { kind: 'search', queries: ['first'], searchKind: 'text' };
			await tools[0].didExecuteTool({ content: [] });
			tools[1].acceptProgress({ message: 'Still searching' });
			titles.push(button.textContent);
			tools[1].summary = { kind: 'search', queries: ['second'], searchKind: 'text' };
			await tools[1].didExecuteTool({ content: [] });
			titles.push(button.textContent);
			visible.set(false, undefined);
			titles.push(button.textContent);
			visible.set(true, undefined);
			titles.push(button.textContent);
			assert.deepStrictEqual(titles, [
				'2 unfinished tool calls', 'Searched for 1 phrase, 1 unfinished tool call', 'Searched for 2 phrases', 'Searched for 1 phrase', 'Searched for 2 phrases',
			]);
		});

		test('summarizes edit pills and refreshes titles for late diff statistics', () => {
			const part = createToolChain();
			const firstDiff = store.add(new Emitter<IChatContentPartDiffData>());
			const secondDiff = store.add(new Emitter<IChatContentPartDiffData>());
			const first: IChatExternalEdit = { kind: 'externalEdit', uri: URI.file('/workspace/first.ts'), editKind: 'edit' };
			const second: IChatExternalEdit = { kind: 'externalEdit', uri: URI.file('/workspace/second.ts'), editKind: 'edit' };
			part.appendItem(() => ({ domNode: $('div') }), 'first', first, undefined, { onDidChangeDiff: firstDiff.event, diffData: undefined });
			part.appendItem(() => ({ domNode: $('div') }), 'second', second, undefined, { onDidChangeDiff: secondDiff.event, diffData: undefined });
			part.finalizeTitleIfDefault();
			const title = () => part.domNode.querySelector('.monaco-button-mdlabel')?.textContent;
			const titles = [title()];
			firstDiff.fire(createDiffData(10, 0, 'first.ts'));
			secondDiff.fire(createDiffData(5, 0, 'second.ts'));
			titles.push(title());
			part.removeEditPillByPartId('second');
			titles.push(title());
			assert.deepStrictEqual(titles, ['Edited 2 files', 'Edited 2 files', 'Edited first.ts']);
		});

		test('keeps partial edit statistics in the existing badge rather than the title', () => {
			const part = createToolChain();
			const firstDiff = store.add(new Emitter<IChatContentPartDiffData>());
			const secondDiff = store.add(new Emitter<IChatContentPartDiffData>());
			const edit: IChatExternalEdit = { kind: 'externalEdit', uri: URI.file('/workspace/File.ts'), editKind: 'edit' };
			part.appendItem(() => ({ domNode: $('div') }), 'first', edit, undefined, { onDidChangeDiff: firstDiff.event, diffData: undefined });
			part.appendItem(() => ({ domNode: $('div') }), 'second', edit, undefined, { onDidChangeDiff: secondDiff.event, diffData: undefined });
			part.finalizeTitleIfDefault();
			firstDiff.fire(createDiffData(10, 0, 'File.ts'));
			const title = () => part.domNode.querySelector('.monaco-button-mdlabel')?.textContent;
			const partial = title();
			secondDiff.fire(createDiffData(0, 0, 'File.ts', '2'));
			const { added, removed } = part.diffData.get();
			assert.deepStrictEqual({ partial, complete: title(), added, removed }, {
				partial: 'Edited File.ts', complete: 'Edited File.ts', added: 10, removed: 0,
			});
		});

		test('counts every edit resource in a combined markdown part', async () => {
			const part = createToolChain();
			const command = new ChatToolInvocation(
				{ invocationMessage: 'Run tests', toolSpecificData: { kind: 'terminal', commandLine: { original: 'test' }, language: 'shellscript', terminalCommandState: { exitCode: 0 } } },
				{ id: 'run_in_terminal', displayName: 'Run', modelDescription: 'Run', source: ToolDataSource.Internal }, 'command', undefined, { command: 'test' },
			);
			command.summary = { kind: 'command' };
			await command.didExecuteTool({ content: [] });
			part.appendItem(() => ({ domNode: $('div') }), command.toolId, command);
			const markdown: IChatMarkdownContent = {
				kind: 'markdownContent',
				content: new MarkdownString(['First.ts', 'Second.ts'].map(name => `<vscode_codeblock_uri isEdit>${URI.file(`/workspace/${name}`)}</vscode_codeblock_uri>\n\`\`\`ts\ncode\n\`\`\``).join('\n')),
			};
			part.appendItem(() => ({ domNode: $('div') }), 'edits', markdown);
			part.finalizeTitleIfDefault();
			assert.strictEqual(part.domNode.querySelector('.monaco-button-mdlabel')?.textContent, 'Edited 2 files, ran 1 command');
		});

		test('keeps a background command header unchanged when its process exits', async () => {
			const part = createToolChain();
			const terminalData: IChatTerminalToolInvocationData = { kind: 'terminal', commandLine: { original: 'build' }, language: 'shellscript', isBackground: true };
			const terminal = new ChatToolInvocation(
				{ invocationMessage: 'Run build', toolSpecificData: terminalData },
				{ id: 'run_in_terminal', displayName: 'Run', modelDescription: 'Run', source: ToolDataSource.Internal }, 'command', undefined, { command: 'build' },
			);
			terminal.summary = { kind: 'command' };
			const search = new ChatToolInvocation(
				{ invocationMessage: 'Search files' },
				{ id: 'grep_search', displayName: 'Search', modelDescription: 'Search', source: ToolDataSource.Internal }, 'search', undefined, { query: 'layout' },
			);
			search.summary = { kind: 'search', queries: ['layout'], searchKind: 'text' };
			for (const tool of [terminal, search]) {
				await tool.didExecuteTool({ content: [] });
				part.appendItem(() => ({ domNode: $('div') }), tool.toolId, tool);
			}
			part.finalizeTitleIfDefault();
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button')!;
			const running = button.textContent;
			terminalData.terminalCommandState = { exitCode: 1 };
			part.expandContent();
			part.finalizeTitleIfDefault();
			assert.deepStrictEqual({ running, completed: button.textContent, aria: button.ariaLabel }, {
				running: 'Ran 1 command, searched for 1 phrase', completed: 'Ran 1 command, searched for 1 phrase', aria: 'Ran 1 command, searched for 1 phrase',
			});
		});

		test('shows failed calls alongside completed activity and refreshes the accessible title', async () => {
			const part = createToolChain();
			const tools = ['pwd', 'git --version', 'node --version'].map((command, index) => new ChatToolInvocation(
				{ invocationMessage: command },
				{ id: 'bash', displayName: 'Run', modelDescription: 'Run', source: ToolDataSource.Internal },
				`command-${index}`, undefined, undefined,
			));
			for (const tool of tools) {
				part.appendItem(() => ({ domNode: $('div') }), tool.toolId, tool);
			}
			part.finalizeTitleIfDefault();
			tools[0].summary = { kind: 'command' };
			await tools[0].didExecuteTool({ content: [] });
			await tools[1].didExecuteTool({ content: [], toolResultError: true });
			await tools[2].didExecuteTool({ content: [], toolResultError: true });
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button')!;
			assert.deepStrictEqual({ title: button.textContent, aria: button.ariaLabel }, {
				title: 'Ran 1 command, 2 tool calls failed', aria: 'Ran 1 command, 2 tool calls failed',
			});
		});

		test('caps the visible and accessible title without hiding grouped calls', async () => {
			const part = createToolChain();
			const file = URI.file('/workspace/File.ts');
			const summaries: ChatToolInvocationSummary[] = [
				{ kind: 'search', queries: ['layout'], searchKind: 'text' },
				{ kind: 'read', resources: [{ uri: file }] },
				{ kind: 'diagnostics', resources: [{ uri: file }] },
				{ kind: 'edit', resources: [{ uri: file }] },
				{ kind: 'command' },
				{ kind: 'failed' },
			];
			for (const [index, summary] of summaries.entries()) {
				const tool = new ChatToolInvocation(
					{ invocationMessage: `Tool ${index}` },
					{ id: `tool-${index}`, displayName: 'Tool', modelDescription: 'Tool', source: ToolDataSource.Internal },
					`call-${index}`, undefined, undefined,
				);
				tool.summary = summary;
				await tool.didExecuteTool({ content: [] });
				part.appendItem(() => ({ domNode: $('div', undefined, `Tool ${index}`) }), tool.toolId, tool);
			}
			part.finalizeTitleIfDefault();
			part.expandContent();
			const button = part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button')!;
			assert.deepStrictEqual({
				title: button.textContent,
				aria: button.ariaLabel,
				rows: part.domNode.querySelectorAll('.chat-thinking-tool-wrapper').length,
			}, {
				title: 'Edited File.ts, ran 1 command, read File.ts, 3 other steps (1 failed)',
				aria: 'Edited File.ts, ran 1 command, read File.ts, 3 other steps (1 failed)',
				rows: 6,
			});
		});

		for (const verbosity of [undefined, ChatProgressVerbosity.Compact, ChatProgressVerbosity.Verbose]) {
			test(`renders ${verbosity ?? 'default'} tool previews while running and after completion`, async () => {
				await mockConfigurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, verbosity);
				const verbose = verbosity === ChatProgressVerbosity.Verbose;
				assert.deepStrictEqual([false, true].map(complete => {
					const part = createToolChain(complete);
					return {
						expanded: part.expanded.get(),
						summary: !!part.domNode.querySelector(':scope > .chat-used-context-label'),
						preview: part.domNode.classList.contains('chat-tool-chain-preview'),
					};
				}), [
					{ expanded: true, summary: !verbose, preview: !verbose },
					{ expanded: verbose, summary: !verbose, preview: false },
				]);
			});
		}

		test('only queries collapse animations after a preview has been expanded', () => {
			const part = createToolChain(true);
			const container = part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation')!;
			const getAnimations = sinon.stub(container, 'getAnimations').returns([]);

			part.getPendingCollapseAnimation();
			const beforeExpanding = getAnimations.callCount;
			part.expandContent();
			part.collapseContentWhenUnfocused();
			part.getPendingCollapseAnimation();

			assert.deepStrictEqual({ beforeExpanding, afterCollapsing: getAnimations.callCount }, { beforeExpanding: 0, afterCollapsing: 1 });
		});

		test('uses the step count instead of a generated summary without materializing its tools', async () => {
			const part = createToolChain(true);
			const tool = new ChatToolInvocation(
				{ invocationMessage: 'Read renderer', pastTenseMessage: 'Read renderer' },
				{ id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal },
				'read', undefined, {},
			);
			await tool.didExecuteTool(undefined);
			tool.generatedTitle = 'Reviewed the progress renderer';
			let materialized = 0;
			part.appendItem(() => {
				materialized++;
				return { domNode: $('div', undefined, 'Read renderer') };
			}, tool.toolId, tool);
			part.finalizeTitleIfDefault();
			const button = part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button');
			assert.ok(button);
			const restored = { expanded: button.ariaExpanded, title: button.textContent, materialized };
			button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			const expanded = { expanded: button.ariaExpanded, materialized };
			button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true }));
			assert.deepStrictEqual({
				restored,
				expanded,
				collapsed: { expanded: button.ariaExpanded, materialized, label: button.ariaLabel },
			}, {
				restored: { expanded: 'false', title: 'Finished with 1 step', materialized: 0 },
				expanded: { expanded: 'true', materialized: 1 },
				collapsed: { expanded: 'false', materialized: 1, label: 'Finished with 1 step' },
			});
		});

		test('waits for focus to leave the tool preview before collapsing', () => {
			const part = createToolChain();
			const tool = new ChatToolInvocation(
				{ invocationMessage: 'Inspect renderer' },
				{ id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal },
				'read', undefined, {},
			);
			const action = $('button', undefined, 'Inspect renderer');
			const secondAction = $('button', undefined, 'Inspect tests');
			part.appendItem(() => ({ domNode: $('div', undefined, action, secondAction) }), tool.toolId, tool);
			action.focus();
			part.collapseContentWhenUnfocused();
			part.finalizeTitleIfDefault();
			part.markAsInactive();
			const whileFocused = { expanded: part.expanded.get(), focused: mainWindow.document.activeElement === action };
			action.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: secondAction }));
			const movedWithin = part.expanded.get();
			action.blur();
			action.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
			assert.deepStrictEqual({
				whileFocused,
				movedWithin,
				afterLeaving: part.expanded.get(),
				inert: part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation-inner')?.inert,
			}, {
				whileFocused: { expanded: true, focused: true },
				movedWithin: true,
				afterLeaving: false,
				inert: true,
			});
		});

		test('does not turn legacy thinking groups into persistent tool previews', () => {
			const part = createThinkingContentPart(createThinkingPart('Reviewing the renderer'), createMockRenderContext(), mockMarkdownRenderer, false);
			assert.deepStrictEqual({
				toolChain: part.isToolChain,
				preview: part.domNode.classList.contains('chat-tool-chain-preview'),
				collapsibleToolChain: part.domNode.classList.contains('chat-tool-chain-collapsible'),
			}, { toolChain: false, preview: false, collapsibleToolChain: false });
		});
	});

	suite('Expand and collapse', () => {
		test('logs telemetry when the user toggles the header', () => {
			const telemetryService = new TestTelemetryService();
			instantiationService.stub(ITelemetryService, telemetryService);

			const part = createThinkingContentPart(createThinkingPart('**Analyzing code**'), createMockRenderContext(false), mockMarkdownRenderer, false);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok(button);
			button.click();
			button.click();

			assert.deepStrictEqual(telemetryService.events, [
				{ name: 'chat.collapsibleToggle', data: { kind: 'thinking', previousExpanded: false, inThinking: false } },
				{ name: 'chat.collapsibleToggle', data: { kind: 'thinking', previousExpanded: true, inThinking: false } },
			]);
		});

		test('should have chat-thinking-box class', () => {
			const content = createThinkingPart('**Processing**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			assert.ok(part.domNode.classList.contains('chat-thinking-box'), 'Should have chat-thinking-box class');
		});

		test('should extract title from bold markdown', () => {
			const content = createThinkingPart('**Reading configuration files**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const button = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.ok(button, 'Should have collapse button');
			// The title should contain the extracted text
			const labelElement = button.querySelector('.icon-label');
			assert.ok(labelElement?.textContent?.includes('Reading configuration files') || button.textContent?.includes('Reading configuration files'),
				'Title should contain extracted text');
		});

		test('lazy rendering - should render content when expanded', () => {
			const content = createThinkingPart('**Thinking content to render**');
			const part = createThinkingContentPart(content, createMockRenderContext(true), mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.ok(button, 'Should have expand button');
			const renderedBeforeExpanding = !!part.domNode.querySelector('.chat-used-context-list');
			button.click();

			assert.deepStrictEqual({
				renderedBeforeExpanding,
				renderedAfterExpanding: !!part.domNode.querySelector('.chat-used-context-list'),
			}, { renderedBeforeExpanding: false, renderedAfterExpanding: true });
		});

		test('user toggle event bubbles before expansion changes', () => {
			const content = createThinkingPart('**Thinking content to render**');
			const context = createMockRenderContext(false);
			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);
			const ancestor = mainWindow.document.createElement('div');
			ancestor.appendChild(part.domNode);
			mainWindow.document.body.appendChild(ancestor);
			disposables.add(toDisposable(() => ancestor.remove()));

			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok(button);
			let toggleCount = 0;
			let expandedDuringToggle: string | null | undefined;
			const listener = () => {
				toggleCount++;
				expandedDuringToggle = button.ariaExpanded;
			};
			ancestor.addEventListener(ChatCollapsibleContentPart.userToggleEvent, listener);
			disposables.add(toDisposable(() => ancestor.removeEventListener(ChatCollapsibleContentPart.userToggleEvent, listener)));

			button.click();

			assert.deepStrictEqual({
				toggleCount,
				expandedDuringToggle,
				expandedAfterToggle: button.ariaExpanded,
			}, {
				toggleCount: 1,
				expandedDuringToggle: 'false',
				expandedAfterToggle: 'true',
			});
		});
	});

	suite('Read-only chats', () => {
		test('previews thinking while it streams and collapses it when finished', () => {
			const states = [false, true].map(isComplete => {
				const part = createThinkingContentPart(createThinkingPart('**Reviewing changes**\nChecking the implementation'), createReadOnlyRenderContext(isComplete), mockMarkdownRenderer, isComplete);
				mainWindow.document.body.appendChild(part.domNode);
				disposables.add(toDisposable(() => part.domNode.remove()));
				return {
					collapsed: part.domNode.classList.contains('chat-used-context-collapsed'),
					fixedScrolling: part.domNode.classList.contains('chat-thinking-fixed-mode'),
					hasAnimationContainer: !!part.domNode.querySelector('.chat-collapsible-content-animation'),
					animationEnabled: part.domNode.classList.contains('chat-collapsible-content-animated'),
					contentIsInert: part.domNode.querySelector<HTMLElement>('.chat-collapsible-content-animation-inner')?.inert,
				};
			});

			assert.deepStrictEqual(states, [
				{ collapsed: false, fixedScrolling: false, hasAnimationContainer: true, animationEnabled: true, contentIsInert: false },
				{ collapsed: true, fixedScrolling: false, hasAnimationContainer: true, animationEnabled: true, contentIsInert: true },
			]);
		});

		test('should be collapsed when streamingCompleted is true even if element.isComplete is false (look-ahead completion)', () => {
			// This tests the scenario where we know the thinking part is complete
			// based on look-ahead (subsequent non-pinnable parts exist), but the
			// overall response is still in progress
			const content = createThinkingPart('**Finished analyzing**');
			const context = createReadOnlyRenderContext(false); // element.isComplete = false

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Even though element.isComplete is false, this thinking part should be
			// collapsed because streamingCompleted is true (determined by look-ahead)
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), true,
				'Should be collapsed when streamingCompleted is true, even if element.isComplete is false');
		});

		test('should use lazy rendering when streamingCompleted is true even if element.isComplete is false', () => {
			// Verify lazy rendering is triggered when streamingCompleted=true and element.isComplete=false
			const content = createThinkingPart('**Looking ahead completed**');
			const context = createReadOnlyRenderContext(false); // element.isComplete = false

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Content should not be rendered because it's collapsed (lazy rendering)
			const contentList = part.domNode.querySelector('.chat-used-context-list');
			assert.strictEqual(contentList, null, 'Content should not be rendered when streamingCompleted=true (collapsed = lazy)');
		});
	});

	suite('Fixed scrolling panel', () => {
		function mountFixedPanel(text: string) {
			const part = createThinkingContentPart(createThinkingPart(text), createMockRenderContext());
			const container = $('.interactive-session', undefined, $('.interactive-response', undefined, $('.value', undefined, part.domNode)));
			container.style.width = '400px';
			mainWindow.document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			const viewport = part.domNode.querySelector<HTMLElement>('.monaco-scrollable-element')!;
			const body = part.domNode.querySelector<HTMLElement>('.chat-thinking-collapsible')!;
			return { part, viewport, body };
		}

		const frame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));

		test('overflowing reasoning remains keyboard scrollable through completion without consuming shortcuts', async () => {
			const { part, viewport, body } = mountFixedPanel('Short');
			await frame();
			const short = viewport.tabIndex;
			part.updateThinking(createThinkingPart('Text without links. '.repeat(300)));
			await frame();
			viewport.focus();
			const scroll = (key: string, keyCode: number) => {
				viewport.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
				return body.scrollTop;
			};
			const live = { tabIndex: viewport.tabIndex, focused: mainWindow.document.activeElement === viewport, named: !!viewport.ariaLabel };
			const bottom = body.scrollTop;
			const up = scroll('PageUp', 33);
			const top = scroll('Home', 36);
			const down = scroll('ArrowDown', 40);
			const end = scroll('End', 35);
			const shortcut = new KeyboardEvent('keydown', { key: 'PageUp', keyCode: 33, ctrlKey: true, bubbles: true, cancelable: true });
			viewport.dispatchEvent(shortcut);
			const shortcutIgnored = !shortcut.defaultPrevented && body.scrollTop === end;
			part.finalizeTitleIfDefault();
			part.markAsInactive();
			await frame();
			const completed = { focused: mainWindow.document.activeElement === viewport, inert: viewport.inert, scrolled: scroll('PageUp', 33) < end && body.scrollTop > 0 };
			viewport.blur();
			viewport.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
			await timeout(0);
			assert.deepStrictEqual({
				short, live, pagedUp: up > 0 && up < bottom, top, movedDown: down > 0 && down < up, atEnd: end === bottom, shortcutIgnored,
				completed, afterBlur: { tabIndex: viewport.tabIndex, inert: viewport.inert },
			}, {
				short: -1, live: { tabIndex: 0, focused: true, named: true }, pagedUp: true, top: 0, movedDown: true, atEnd: true, shortcutIgnored: true,
				completed: { focused: true, inert: false, scrolled: true }, afterBlur: { tabIndex: -1, inert: true },
			});
		});

		test('native scroll clamping on shrink does not unpin subsequent output', async () => {
			const { part, body } = mountFixedPanel('Reading files');
			const item = $('div', undefined, 'Tool output');
			item.style.height = '700px';
			part.appendItem(() => ({ domNode: item }), 'read');
			await frame();
			await frame();
			const initial = body.scrollTop;
			item.style.height = '350px';
			const clamped = body.scrollTop;
			body.dispatchEvent(new UIEvent('scroll'));
			await frame();
			await frame();
			item.style.height = '900px';
			await frame();
			await frame();
			assert.deepStrictEqual({
				shrank: clamped > 0 && clamped < initial,
				followed: body.scrollTop > initial && Math.abs(body.scrollHeight - body.clientHeight - body.scrollTop) < 2,
			}, { shrank: true, followed: true });
		});

		test('defers single tool promotion while the scroll viewport owns focus', async () => {
			const { part, viewport } = mountFixedPanel('');
			const parent = part.domNode.parentElement!;
			const tool = new ChatToolInvocation(
				{ invocationMessage: 'Read file' },
				{ id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal },
				'read', undefined, {},
			);
			const output = $('div', undefined, 'Tool output');
			output.style.height = '500px';
			part.appendItem(() => ({ domNode: output }), tool.toolId, tool, parent);
			await frame();
			await frame();
			viewport.focus();
			part.finalizeTitleIfDefault();
			part.markAsInactive();
			const disclosure = parent.appendChild($('details', { open: true }));
			disclosure.appendChild(part.domNode);
			viewport.focus();
			await frame();
			const retained = mainWindow.document.activeElement === viewport && viewport.contains(output) && !viewport.inert;
			viewport.blur();
			viewport.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
			await timeout(0);
			assert.deepStrictEqual({ retained, promotedInPlace: output.parentElement === disclosure }, { retained: true, promotedInPlace: true });
		});

		test('keeps focused tool controls operable until focus leaves the completed panel', async () => {
			const part = createThinkingContentPart(createThinkingPart('Inspecting files'), createMockRenderContext());
			const container = mainWindow.document.body.appendChild($('div', undefined, part.domNode));
			disposables.add(toDisposable(() => container.remove()));
			const first = $('button', undefined, 'Inspect');
			const second = $('button', undefined, 'Open');
			const tool = $('div', undefined, first, second);
			tool.style.height = '400px';
			part.appendItem(() => ({ domNode: tool }), 'read');
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			const viewport = part.domNode.querySelector<HTMLElement>('.monaco-scrollable-element')!;
			first.focus();
			const pageDown = new KeyboardEvent('keydown', { key: 'PageDown', keyCode: 34, bubbles: true, cancelable: true });
			first.dispatchEvent(pageDown);
			part.finalizeTitleIfDefault();
			part.markAsInactive();
			await timeout(0);
			const completed = { expanded: part.expanded.get(), focused: mainWindow.document.activeElement === first, inert: viewport.inert };
			// The completed response disclosure moves its children and restores focus synchronously.
			const disclosure = container.appendChild($('details', { open: true }));
			disclosure.appendChild(part.domNode);
			first.focus();
			await timeout(0);
			second.focus();
			const movedWithin = mainWindow.document.activeElement === second && part.expanded.get();
			second.blur();
			second.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
			await timeout(0);
			assert.deepStrictEqual({
				consumed: pageDown.defaultPrevented, completed, movedWithin, expanded: part.expanded.get(), inert: viewport.inert,
			}, {
				consumed: false, completed: { expanded: true, focused: true, inert: false }, movedWithin: true, expanded: false, inert: true,
			});
		});

		test('should have fixed mode class', () => {
			const content = createThinkingPart('**Scrolling content**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			assert.ok(part.domNode.classList.contains('chat-thinking-fixed-mode'),
				'Should have fixed mode class');
			assert.strictEqual(part.domNode.querySelector('.chat-collapsible-content-animation'), null,
				'Fixed scrolling mode should not animate its content container');
		});

		test('should init content early (eager rendering)', () => {
			const content = createThinkingPart('**Fixed scrolling content**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Fixed mode should initialize content immediately (eager rendering)
			// The scrollable element should be present
			const scrollableContent = part.domNode.querySelector('.monaco-scrollable-element');
			assert.ok(scrollableContent, 'Should have scrollable element in fixed mode (eager rendering)');
		});

		test('should create scrollable container', () => {
			const content = createThinkingPart('**Content with scrolling**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const scrollable = part.domNode.querySelector('.monaco-scrollable-element');
			assert.ok(scrollable, 'Should have scrollable container');
		});

		test('fenced thinking content paints the code-block background only once', () => {
			const container = $('.interactive-session');
			disposables.add(toDisposable(() => container.remove()));
			container.style.setProperty('--vscode-textPreformat-background', 'rgba(0, 0, 0, 0.12)');
			container.style.setProperty('--vscode-textCodeBlock-background', '#ececec');
			const response = container.appendChild($('.interactive-item-container.interactive-response'));
			const value = response.appendChild($('.value'));
			mainWindow.document.body.appendChild(container);
			const renderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const part = createThinkingContentPart(createThinkingPart('**Inspecting code**\n\nUse `inline`.\n\n```\nblock code\n```'), createMockRenderContext(false), renderer, false);
			value.appendChild(part.domNode);
			const block = part.domNode.querySelector<HTMLElement>('[data-code]')!;
			const code = block.querySelector('code')!;
			const inline = part.domNode.querySelector('p code')!;
			assert.deepStrictEqual({
				block: mainWindow.getComputedStyle(block).backgroundColor,
				code: mainWindow.getComputedStyle(code).backgroundColor,
				inline: mainWindow.getComputedStyle(inline).backgroundColor,
			}, {
				block: 'rgb(236, 236, 236)',
				code: 'rgba(0, 0, 0, 0)',
				inline: 'rgba(0, 0, 0, 0.12)',
			});
		});

		test('splits summary headers as they stream without replacing the scroll container', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const firstSummary = '**Evaluating issue and PR status**';
			const content = createThinkingPart('**Evaluating issue and PR sta');
			const part = createThinkingContentPart(content, createMockRenderContext(false), markdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			const scrollable = part.domNode.querySelector('.monaco-scrollable-element');
			const firstRow = part.domNode.querySelector('.chat-thinking-item.markdown-content');
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			const initialTitle = button?.textContent?.trim();

			part.updateThinking(createThinkingPart(
				`${firstSummary}\n\n**Analyzing code fix and lifecycle nuances**`,
				content.id
			));
			part.updateThinking(createThinkingPart(
				`${firstSummary}\n\n**Analyzing code fix and lifecycle nuances**\n\n**Evaluating PR merge status**`,
				content.id
			));

			const rows = Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'));
			assert.deepStrictEqual({
				scrollContainerPreserved: part.domNode.querySelector('.monaco-scrollable-element') === scrollable,
				firstRowPreserved: rows[0] === firstRow,
				rowTexts: rows.map(row => row.textContent?.trim()),
				hasLiteralMarkers: part.domNode.textContent?.includes('**') ?? false,
				initialTitle,
				streamingTitle: button?.textContent?.trim(),
				streamingAriaLabel: button?.ariaLabel,
			}, {
				scrollContainerPreserved: true,
				firstRowPreserved: true,
				rowTexts: ['Evaluating issue and PR status', 'Analyzing code fix and lifecycle nuances', 'Evaluating PR merge status'],
				hasLiteralMarkers: false,
				initialTitle: 'Thinking',
				streamingTitle: 'Thinking',
				streamingAriaLabel: 'Thinking',
			});
		});

		test('splits restored summary headers when fixed scrolling is expanded', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const content = createThinkingPart([
				'**Evaluating issue and PR status**',
				'**Analyzing code fix and lifecycle nuances**',
				'**Evaluating PR merge status**',
			].join('\n\n'));
			const part = createThinkingContentPart(content, createMockRenderContext(true), markdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			const rows = Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'));
			assert.deepStrictEqual({
				hasScrollContainer: !!part.domNode.querySelector('.monaco-scrollable-element'),
				rowTexts: rows.map(row => row.textContent?.trim()),
				title: part.domNode.querySelector('.chat-used-context-label .monaco-button')?.textContent?.trim(),
			}, {
				hasScrollContainer: true,
				rowTexts: ['Evaluating issue and PR status', 'Analyzing code fix and lifecycle nuances', 'Evaluating PR merge status'],
				title: 'Finished thinking',
			});
		});

		test('should collapse without animation when streaming completes', async () => {
			const content = createThinkingPart('**Content with scrolling**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.appendItem(() => {
				const tool = $('div.test-completed-tool');
				tool.textContent = 'Completed tool';
				return { domNode: tool };
			}, 'test-tool');

			const contentList = part.domNode.querySelector<HTMLElement>('.chat-thinking-collapsible');
			assert.ok(contentList);
			Object.defineProperty(contentList, 'scrollHeight', { configurable: true, value: 400 });

			part.finalizeTitleIfDefault();
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok(button);
			const scrollable = part.domNode.querySelector<HTMLElement>('.monaco-scrollable-element');
			const completedHeight = scrollable?.style.maxHeight;
			const completionAnimationEnabled = part.domNode.classList.contains('chat-thinking-fixed-mode-animated');
			button.click();
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));

			const verticalScrollbar = part.domNode.querySelector('.scrollbar.vertical');
			assert.deepStrictEqual({
				completedHeight,
				completionAnimationEnabled,
				userAnimationEnabled: part.domNode.classList.contains('chat-thinking-fixed-mode-animated'),
				expandedHeight: scrollable?.style.maxHeight,
				scrollbarIsInvisible: verticalScrollbar?.classList.contains('invisible'),
				toolIsVisible: !!part.domNode.querySelector('.test-completed-tool'),
			}, {
				completedHeight: '0px',
				completionAnimationEnabled: false,
				userAnimationEnabled: true,
				expandedHeight: '400px',
				scrollbarIsInvisible: true,
				toolIsVisible: true,
			});
		});

		test('should animate the first expansion and subsequent collapse of restored content', async () => {
			const content = createThinkingPart('**Restored content**');
			const context = createMockRenderContext(false);
			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.appendItem(() => {
				const tool = $('div.test-restored-tool');
				tool.textContent = 'Restored tool';
				return { domNode: tool };
			}, 'restored-tool');

			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok(button);
			button.click();

			const contentList = part.domNode.querySelector<HTMLElement>('.chat-thinking-collapsible');
			const scrollable = part.domNode.querySelector<HTMLElement>('.monaco-scrollable-element');
			assert.ok(contentList);
			assert.ok(scrollable);
			Object.defineProperty(contentList, 'scrollHeight', { configurable: true, value: 400 });
			const initialExpandedHeight = scrollable.style.maxHeight;
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			const expandedHeight = scrollable.style.maxHeight;

			button.click();

			assert.deepStrictEqual({
				initialExpandedHeight,
				expandedHeight,
				collapsedHeight: scrollable.style.maxHeight,
				collapsedInert: scrollable.inert,
			}, {
				initialExpandedHeight: '0px',
				expandedHeight: '400px',
				collapsedHeight: '0px',
				collapsedInert: true,
			});
		});
	});

	suite('Thinking content updates', () => {
		test('updateThinking should update content', () => {
			const content = createThinkingPart('**Initial**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// First expand to render content
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Update the thinking content
			const updatedContent = createThinkingPart('**Updated thinking**', content.id);
			part.updateThinking(updatedContent);

			// Verify the content was updated
			const thinkingItem = part.domNode.querySelector('.chat-thinking-item');
			assert.ok(thinkingItem, 'Should have thinking item');
		});

		test('re-splits a summary into rows as later headers stream in', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const firstSummary = '**Refactoring session policy and cleanup**';
			const content = createThinkingPart(firstSummary);
			const part = createThinkingContentPart(content, createMockRenderContext(false), markdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			part.updateThinking(createThinkingPart(
				`${firstSummary}\n\n**Updating session token handling**`,
				content.id
			));

			const rows = Array.from(part.domNode.querySelectorAll('.chat-thinking-item.markdown-content'));
			assert.deepStrictEqual({
				rowTexts: rows.map(row => row.textContent?.trim()),
				hasLiteralMarkers: part.domNode.textContent?.includes('**') ?? false,
			}, {
				rowTexts: ['Refactoring session policy and cleanup', 'Updating session token handling'],
				hasLiteralMarkers: false,
			});
		});

		test('keeps content usable as reasoning headings change', () => {
			const content = createThinkingPart('**First title**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Expand first
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Update with new title
			part.updateThinking(createThinkingPart('**Second title**', content.id));
			part.updateThinking(createThinkingPart('**Third title**', content.id));

			part.finalizeTitleIfDefault();
			assert.strictEqual(button.textContent, 'Third title');
		});

		test('should restore the descriptive title after expand and collapse', () => {
			const content = createThinkingPart('**Read chatListRenderer.ts, lines 2230 to 2270**\nInspect grouping logic');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok(button);

			button.click();
			part.updateThinking(createThinkingPart('**Read**\nInspect grouping logic', content.id));
			button.click();

			assert.strictEqual(button.textContent, 'Thinking: Read chatListRenderer.ts, lines 2230 to 2270');
		});
	});

	suite('Reasoning summary rows', () => {
		function expandedSummaryRows(value: string): HTMLElement[] {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const part = createThinkingContentPart(createThinkingPart(value), createMockRenderContext(false), markdownRenderer, false);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();
			return Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'));
		}

		test('splitReasoningSummaryRows parses headers, bodies, and prose', () => {
			assert.deepStrictEqual({
				headersOnly: splitReasoningSummaryRows('**H1**\n\n**H2**\n\n**H3**'),
				headerBodies: splitReasoningSummaryRows('**H1**\n\nbody1\n\n**H2**\n\nbody2'),
				twoHeadersNoBody: splitReasoningSummaryRows('**H1**\n\n**H2**'),
				leadingProse: splitReasoningSummaryRows('intro\n\n**H1**\n\n**H2**'),
				keepLeadingHeader: splitReasoningSummaryRows('**H1**\n\n**H2**', false),
				singleHeader: splitReasoningSummaryRows('**Only header**'),
				prose: splitReasoningSummaryRows('Just thinking about the problem.'),
			}, {
				headersOnly: ['**H2**', '**H3**'],
				headerBodies: ['body1', '**H2**\n\nbody2'],
				twoHeadersNoBody: ['**H2**'],
				leadingProse: ['intro', '**H1**', '**H2**'],
				keepLeadingHeader: ['**H1**', '**H2**'],
				singleHeader: undefined,
				prose: undefined,
			});
		});

		test('keeps a later grouped block\'s leading header so no header is lost', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const part = createThinkingContentPart(createThinkingPart('**Reviewing the plan**\n\n**Weighing tradeoffs**'), createMockRenderContext(false), markdownRenderer, false);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			part.setupThinkingContainer(createThinkingPart('**Editing files**\n\n**Verifying the change**', 'block-2'));

			const rowTexts = Array.from(
				part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'),
				row => row.textContent?.trim()
			);
			assert.deepStrictEqual({
				rowTexts,
				hasLiteralMarkers: part.domNode.textContent?.includes('**') ?? false,
			}, {
				rowTexts: ['Reviewing the plan', 'Weighing tradeoffs', 'Editing files', 'Verifying the change'],
				hasLiteralMarkers: false,
			});
		});

		test('renders every summary header as its own row', () => {
			const rows = expandedSummaryRows([
				'**Analyzing bold syntax with spaces**',
				'**Examining special stripping logic**',
				'**Explaining Markdown bold whitespace nuances**',
			].join('\n\n'));

			assert.deepStrictEqual({
				rowTexts: rows.map(row => row.textContent?.trim()),
				hasLiteralMarkers: rows.some(row => row.textContent?.includes('**')),
				anyRowBold: rows.some(row => !!row.querySelector('strong')),
			}, {
				rowTexts: ['Analyzing bold syntax with spaces', 'Examining special stripping logic', 'Explaining Markdown bold whitespace nuances'],
				hasLiteralMarkers: false,
				anyRowBold: false,
			});
		});

		test('keeps a section body attached to its header row', () => {
			const rows = expandedSummaryRows('**Reviewing the plan**\n\nWeigh the tradeoffs\n\n**Applying the change**\n\nEdit the file');

			assert.deepStrictEqual(rows.map(row => ({
				strong: Array.from(row.querySelectorAll('strong'), element => element.textContent),
				text: row.textContent?.replace(/\s+/g, ' ').trim(),
			})), [
				{ strong: ['Reviewing the plan'], text: 'Reviewing the planWeigh the tradeoffs' },
				{ strong: ['Applying the change'], text: 'Applying the changeEdit the file' },
			]);
		});

		test('renders a single-header summary as one block', () => {
			const rows = expandedSummaryRows('**Working on it**');

			assert.deepStrictEqual({
				rowCount: rows.length,
				text: rows[0]?.textContent?.trim(),
				hasStrong: !!rows[0]?.querySelector('strong'),
			}, {
				rowCount: 1,
				text: 'Working on it',
				hasStrong: false,
			});
		});

		test('preserves the leading header in the body after finalizing the duration', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const content = createThinkingPart('**Reviewing the plan**');
			const part = createThinkingContentPart(content, createMockRenderContext(false), markdownRenderer, false);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			part.updateThinking(createThinkingPart('**Reviewing the plan**\n\n**Weighing tradeoffs**\n\n**Applying the change**', content.id));
			part.finalizeTitleIfDefault();

			const titleButton = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.deepStrictEqual({
				title: titleButton?.textContent?.trim(),
				rows: Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'), row => row.textContent?.trim()),
			}, {
				title: 'Finished thinking',
				rows: ['Reviewing the plan', 'Weighing tradeoffs', 'Applying the change'],
			});
		});

		test('reuses a restored generated title without changing history or hiding headings', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const content = createThinkingPart('**Reviewing the plan**\n\n**Applying the change**');
			content.generatedTitle = 'Reviewed implementation details';
			const part = createThinkingContentPart(content, createMockRenderContext(true), markdownRenderer, true);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.finalizeTitleIfDefault();
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			assert.deepStrictEqual({
				title: part.domNode.querySelector('.chat-used-context-label .monaco-button')?.textContent?.trim(),
				rows: Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'), row => row.textContent?.trim()),
				generatedTitle: content.generatedTitle,
			}, {
				title: 'Reviewed implementation details',
				rows: ['Reviewing the plan', 'Applying the change'],
				generatedTitle: 'Reviewed implementation details',
			});
		});

		test('reuses a previously titled tool when it joins the group', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const content = createThinkingPart('**Analyzing the request**');
			const part = createThinkingContentPart(content, createMockRenderContext(false), markdownRenderer, false);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			part.updateThinking(createThinkingPart('**Analyzing the request**\n\n**Planning the edits**', content.id));

			const toolInvocation = {
				kind: 'toolInvocation',
				toolId: 'edit',
				toolCallId: 'call-1',
				invocationMessage: 'Editing file.ts',
				originMessage: undefined,
				pastTenseMessage: undefined,
				presentation: undefined,
				source: ToolDataSource.Internal,
				isAttachedToThinking: false,
				generatedTitle: 'Edited implementation details',
				state: observableValue('state', {
					type: IChatToolInvocation.StateKind.Executing,
					confirmed: { type: 0 },
					progress: observableValue('progress', { progress: 0 }),
					parameters: {},
					confirmationMessages: undefined,
				}),
				toolSpecificDataKind: observableValue('tool', undefined),
				toJSON: () => ({} as IChatToolInvocationSerialized),
			} as unknown as IChatToolInvocation;
			part.appendItem(() => ({ domNode: $('div.test-tool-item') }), toolInvocation.toolId, toolInvocation);

			part.finalizeTitleIfDefault();

			const titleButton = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.deepStrictEqual({
				title: titleButton?.textContent?.trim(),
				summaryRows: Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'), row => row.textContent?.trim()),
			}, {
				title: 'Edited implementation details',
				summaryRows: ['Analyzing the request', 'Planning the edits'],
			});
		});

		test('defers persisted-cache lookup to viewport registration and retains every heading', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const context = createMockRenderContext(true);
			const thinkingId = 'restored-summary-part';
			const cacheKey = `${chatSessionResourceToId(context.element.sessionResource)}:${thinkingId}`;
			instantiationService.get(IStorageService).store(
				'chat.thinkingTitleCache',
				JSON.stringify({ [cacheKey]: { title: 'Reviewed implementation details', storedAt: Date.now() } }),
				StorageScope.PROFILE,
				StorageTarget.MACHINE
			);
			const content = createThinkingPart('**Analyzing the request**\n\n**Verifying the result**', thinkingId);
			const part = createThinkingContentPart(content, context, markdownRenderer, true);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.finalizeTitleIfDefault();
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			assert.deepStrictEqual({
				title: part.domNode.querySelector('.chat-used-context-label .monaco-button')?.textContent?.trim(),
				rows: Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'), row => row.textContent?.trim()),
				generatedTitle: content.generatedTitle,
			}, {
				title: 'Finished thinking',
				rows: ['Analyzing the request', 'Verifying the result'],
				generatedTitle: undefined,
			});
		});

		test('finalizes the fallback without expanding a collapsed section', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const content = createThinkingPart('**Analyzing the request**');
			const part = createCollapsedPreviewPart(content, markdownRenderer);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Stays collapsed (rows never lazily render) through streaming and a tool call.
			part.updateThinking(createThinkingPart('**Analyzing the request**\n\n**Planning the edits**', content.id));
			const toolInvocation = {
				kind: 'toolInvocation',
				toolId: 'edit',
				toolCallId: 'call-1',
				invocationMessage: 'Editing file.ts',
				originMessage: undefined,
				pastTenseMessage: undefined,
				presentation: undefined,
				source: ToolDataSource.Internal,
				isAttachedToThinking: false,
				generatedTitle: undefined,
				state: observableValue('state', {
					type: IChatToolInvocation.StateKind.Executing,
					confirmed: { type: 0 },
					progress: observableValue('progress', { progress: 0 }),
					parameters: {},
					confirmationMessages: undefined,
				}),
				toolSpecificDataKind: observableValue('tool', undefined),
				toJSON: () => ({} as IChatToolInvocationSerialized),
			} as unknown as IChatToolInvocation;
			part.appendItem(() => ({ domNode: $('div.test-tool-item') }), toolInvocation.toolId, toolInvocation);

			part.finalizeTitleIfDefault();

			const titleButton = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.strictEqual(titleButton?.textContent?.trim(), 'Finished thinking');
		});

		test('uses a duration header for grouped reasoning blocks', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			// The first block is a single-header block (renders as one block, drops nothing).
			const content = createThinkingPart('**Reading the file**', 'block-0');
			const part = createCollapsedPreviewPart(content, markdownRenderer);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// A later grouped block is the first multi-header summary; collapsed through completion.
			part.setupThinkingContainer(createThinkingPart('**Analyzing the request**\n\n**Planning the edits**', 'block-1'));
			part.finalizeTitleIfDefault();

			const titleButton = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.strictEqual(titleButton?.textContent?.trim(), 'Finished thinking');
		});

		test('keeps grouped block headings after expanding a completed section', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			// Two multi-header summary blocks grouped, collapsed through completion.
			const content = createThinkingPart('**Analyzing the request**\n\n**Reviewing constraints**', 'block-0');
			const part = createCollapsedPreviewPart(content, markdownRenderer);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.setupThinkingContainer(createThinkingPart('**Editing files**\n\n**Verifying output**', 'block-1'));
			part.finalizeTitleIfDefault();
			// Expand afterwards to materialize the lazy blocks.
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();

			const titleButton = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			const rows = Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-item.markdown-content'), row => row.textContent?.trim());
			assert.deepStrictEqual({
				title: titleButton?.textContent?.trim(),
				keepsLaterHeader: rows.includes('Editing files'),
			}, {
				title: 'Finished thinking',
				keepsLaterHeader: true,
			});
		});
	});

	suite('Persistent reasoning titles', () => {
		function createPersistentReasoning(content: IChatThinkingPart, complete = false, markdownRenderer: IMarkdownRenderer = {
			render: (markdown, options, target) => renderMarkdown(markdown, options, target),
		}): ChatThinkingContentPart {
			const context = { ...createMockRenderContext(complete), suppressProgressShimmer: true };
			const part = createThinkingContentPart(content, context, markdownRenderer, complete);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			return part;
		}

		function snapshot(part: ChatThinkingContentPart) {
			const button = part.domNode.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
			return {
				title: button?.textContent?.trim(),
				ariaLabel: button?.ariaLabel,
				body: Array.from(part.domNode.querySelectorAll('.chat-thinking-item p'), paragraph => paragraph.textContent?.trim()),
			};
		}

		test('uses a single extracted header after completion without changing streamed reasoning', () => {
			const part = createPersistentReasoning(createThinkingPart('**Evaluating code and'));
			const initial = snapshot(part);
			const wrapper = part.domNode.querySelector('.chat-thinking-collapsible');
			const content = createThinkingPart('**Evaluating code and build processes**\n\nRead the build documentation.');
			part.updateThinking(content);
			const streaming = snapshot(part);
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();
			const collapsedTitle = snapshot(part).title;
			part.domNode.querySelector<HTMLElement>('.monaco-button')?.click();
			part.finalizeTitleIfDefault();
			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				initialTitle: initial.title,
				streaming,
				collapsedTitle,
				completed: snapshot(part),
				generatedTitle: content.generatedTitle,
				sameWrapper: part.domNode.querySelector('.chat-thinking-collapsible') === wrapper,
			}, {
				initialTitle: 'Thinking',
				streaming: { title: 'Thinking', ariaLabel: 'Thinking', body: ['Evaluating code and build processes', 'Read the build documentation.'] },
				collapsedTitle: 'Thinking',
				completed: { title: 'Evaluating code and build processes', ariaLabel: 'Evaluating code and build processes', body: ['Evaluating code and build processes', 'Read the build documentation.'] },
				generatedTitle: 'Evaluating code and build processes',
				sameWrapper: true,
			});
		});

		test('prefers a single extracted heading over an older generated title', () => {
			const content = createThinkingPart('**Evaluating code and build processes**\n\nRead the build documentation.');
			content.generatedTitle = 'An older summary';
			const part = createPersistentReasoning(content, true);
			part.finalizeTitleIfDefault();
			part.expandContent();

			assert.deepStrictEqual(snapshot(part), {
				title: 'Evaluating code and build processes',
				ariaLabel: 'Evaluating code and build processes',
				body: ['Evaluating code and build processes', 'Read the build documentation.'],
			});
		});

		test('preserves both inline bold text and matching reasoning headings', () => {
			const part = createPersistentReasoning(createThinkingPart('**Review** appears inline.\n\n**Review**\n\nCheck the renderer.'));
			part.finalizeTitleIfDefault();
			assert.deepStrictEqual(snapshot(part), {
				title: 'Review',
				ariaLabel: 'Review',
				body: ['Review appears inline.', 'Review', 'Check the renderer.'],
			});
		});

		test('preserves bold lines inside markdown code blocks', () => {
			const part = createPersistentReasoning(createThinkingPart('Before the example.\n\n```markdown\n**Not a heading**\n```\n\nAfter the example.'));
			assert.deepStrictEqual({
				body: snapshot(part).body,
				code: part.domNode.querySelector('[data-code]')?.textContent,
			}, {
				body: ['Before the example.', 'After the example.'],
				code: '**Not a heading**',
			});
		});

		for (const restored of [false, true]) {
			for (const example of [
				{ name: 'fenced code', value: 'Before the example.\n\n```markdown\n**Not a heading**\n```', code: '**Not a heading**', title: 'Existing summary' },
				{ name: 'indented code', value: 'Before the example.\n\n    **Not a heading**', code: '**Not a heading**', title: 'Existing summary' },
				{ name: 'multiple code lines', value: '```markdown\n**First example**\n\n**Second example**\n```', code: '**First example**\n\n**Second example**', title: 'Existing summary' },
				{ name: 'matching real heading', value: '**Review**\n\n```markdown\n**Review**\n```', code: '**Review**', title: 'Review' },
				{ name: 'reference definitions before a heading', value: '[reference]: https://example.invalid\n\n**Review**\n\n```markdown\n**Review**\n```', code: '**Review**', title: 'Review' },
				{ name: 'CRLF content', value: '**Review**\r\n\r\n```markdown\r\n**Review**\r\n```', code: '**Review**', title: 'Review' },
				{ name: 'quoted lazy continuation', value: '> Quoted introduction\n**Not a heading**', code: '', title: 'Existing summary' },
			]) {
				test(`preserves ${example.name} after reasoning completes (restored=${restored})`, () => {
					const content = createThinkingPart(example.value);
					content.generatedTitle = 'Existing summary';
					const part = createPersistentReasoning(content, restored);
					part.finalizeTitleIfDefault();
					part.expandContent();

					assert.deepStrictEqual({
						title: snapshot(part).title,
						code: Array.from(part.domNode.querySelectorAll('[data-code]'), element => element.textContent).join('\n'),
						hasHeading: snapshot(part).body.includes(example.title),
					}, { title: example.title, code: example.code, hasHeading: example.title === 'Review' });
				});
			}
		}

		test('reuses the single-heading wrapper and markdown targets while reasoning streams', () => {
			const targets: Array<HTMLElement | undefined> = [];
			const part = createPersistentReasoning(createThinkingPart('**Review**\n\nCheck the renderer.'), false, {
				render: (markdown, options, target) => {
					targets.push(target);
					return renderMarkdown(markdown, options, target);
				},
			});
			const wrapper = part.domNode.querySelector('.chat-thinking-item > div');
			const sections = Array.from(wrapper?.children ?? []);
			targets.length = 0;

			part.updateThinking(createThinkingPart('**Review**\n\nCheck the renderer. Keep the wrapper stable.'));

			assert.deepStrictEqual({
				sameWrapper: part.domNode.querySelector('.chat-thinking-item > div') === wrapper,
				reusedTargets: targets.map((target, index) => target === sections[index]),
			}, { sameWrapper: true, reusedTargets: [true, true] });
		});

		test('preserves heading links and keyboard focus when reasoning completes', () => {
			const part = createPersistentReasoning(createThinkingPart('**Review `renderer.ts` and [tests](https://example.com/tests)**\n\nKeep the [build](https://example.com/build) in view.'));
			const [headingLink, bodyLink] = part.domNode.querySelectorAll<HTMLAnchorElement>('.chat-thinking-item a');
			assert.ok(headingLink && bodyLink);
			headingLink.focus();
			part.finalizeTitleIfDefault();
			const whileFocused = { focused: mainWindow.document.activeElement === headingLink, connected: headingLink.isConnected };
			bodyLink.focus();
			headingLink.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: bodyLink }));
			assert.deepStrictEqual({
				whileFocused,
				completed: snapshot(part),
				headingRemoved: !headingLink.isConnected,
				bodyFocusKept: mainWindow.document.activeElement === bodyLink,
			}, {
				whileFocused: { focused: true, connected: true },
				completed: {
					title: 'Review renderer.ts and tests',
					ariaLabel: 'Review renderer.ts and tests',
					body: ['Review renderer.ts and tests', 'Keep the build in view.'],
				},
				headingRemoved: false,
				bodyFocusKept: true,
			});
		});

		test('preserves headings and body focus with custom markdown markup', () => {
			const part = createPersistentReasoning(createThinkingPart('**Review [tests](https://example.com/tests)**\n\nKeep the [build](https://example.com/build) in view.'), false, {
				render: (markdown, options, target) => renderMarkdown(markdown, {
					...options,
					markedExtensions: [{
						renderer: {
							strong({ tokens }) {
								return `<b>${this.parser.parseInline(tokens)}</b>`;
							},
						},
					}],
				}, target),
			});
			const [headingLink, bodyLink] = part.domNode.querySelectorAll<HTMLAnchorElement>('.chat-thinking-item a');
			assert.ok(headingLink && bodyLink);
			bodyLink.focus();
			part.finalizeTitleIfDefault();
			assert.deepStrictEqual({
				completed: snapshot(part),
				headingRemoved: !headingLink.isConnected,
				bodyConnected: bodyLink.isConnected,
				bodyFocusKept: mainWindow.document.activeElement === bodyLink,
			}, {
				completed: {
					title: 'Review tests',
					ariaLabel: 'Review tests',
					body: ['Review tests', 'Keep the build in view.'],
				},
				headingRemoved: false,
				bodyConnected: true,
				bodyFocusKept: true,
			});
		});

		for (const complete of [false, true]) {
			test(`keeps all grouped reasoning under its single extracted header (restored=${complete})`, () => {
				const part = createPersistentReasoning(createThinkingPart('**Reviewing the implementation**\n\nCheck the renderer.', 'first'), complete);
				part.setupThinkingContainer(createThinkingPart('Check the tests.', 'second'));
				part.finalizeTitleIfDefault();
				part.expandContent();
				assert.deepStrictEqual(snapshot(part), {
					title: 'Reviewing the implementation',
					ariaLabel: 'Reviewing the implementation',
					body: ['Reviewing the implementation', 'Check the renderer.', 'Check the tests.'],
				});
			});
		}

		test('restores completed reasoning expanded only in Verbose progress and only with text to show', async () => {
			const isRestoredExpanded = async (verbosity: ChatProgressVerbosity, text: string) => {
				await mockConfigurationService.setUserConfiguration(ChatConfiguration.PersistentProgressVerbosity, verbosity);
				return createPersistentReasoning(createThinkingPart(text), true).expanded.get();
			};
			assert.deepStrictEqual({
				compact: await isRestoredExpanded(ChatProgressVerbosity.Compact, 'Check the renderer.'),
				verbose: await isRestoredExpanded(ChatProgressVerbosity.Verbose, 'Check the renderer.'),
				verboseWithoutText: await isRestoredExpanded(ChatProgressVerbosity.Verbose, ''),
			}, { compact: false, verbose: true, verboseWithoutText: false });
		});

		test('a heading without a body remains available through the completed disclosure', () => {
			const part = createPersistentReasoning(createThinkingPart('**Reviewed the implementation**'));
			part.finalizeTitleIfDefault();
			part.expandContent();
			assert.deepStrictEqual({
				...snapshot(part),
				expanded: part.domNode.querySelector('.monaco-button')?.getAttribute('aria-expanded'),
			}, {
				title: 'Reviewed the implementation',
				ariaLabel: 'Reviewed the implementation',
				body: ['Reviewed the implementation'],
				expanded: 'true',
			});
		});

		for (const restoredTitle of ['none', 'content', 'cache'] as const) {
			test(`reuses model titles while deferring missing titles until viewed (restored title=${restoredTitle})`, async () => {
				let modelSelections = 0;
				mockLanguageModelsService.selectLanguageModels = async () => {
					modelSelections++;
					return [];
				};
				const content = createThinkingPart('**Evaluating `code`**\n\nCheck the renderer.');
				if (restoredTitle === 'content') {
					content.generatedTitle = 'Evaluating `code`';
				}
				if (restoredTitle === 'cache') {
					const storageService = instantiationService.get(IStorageService);
					const cacheKey = `${chatSessionResourceToId(createMockRenderContext().element.sessionResource)}:${content.id}`;
					storageService.store('chat.thinkingTitleCache', JSON.stringify({
						[cacheKey]: { title: 'Evaluating `code`', storedAt: Date.now() },
					}), StorageScope.PROFILE, StorageTarget.MACHINE);
				}
				const part = createPersistentReasoning(content);
				content.value += '\n\n**Reviewing build processes**\n\nCheck the build.';
				part.updateThinking(content);
				const streaming = snapshot(part);
				part.finalizeTitleIfDefault();
				await timeout(0);

				assert.deepStrictEqual({
					streaming,
					completed: snapshot(part),
					modelSelections,
					generatedTitle: content.generatedTitle,
				}, {
					streaming: { title: 'Thinking', ariaLabel: 'Thinking', body: ['Evaluating code', 'Check the renderer.', 'Reviewing build processes', 'Check the build.'] },
					completed: { title: 'Finished thinking', ariaLabel: 'Finished thinking', body: ['Evaluating code', 'Check the renderer.', 'Reviewing build processes', 'Check the build.'] },
					modelSelections: 0,
					generatedTitle: restoredTitle === 'content' ? 'Evaluating `code`' : undefined,
				});
			});
		}

		test('reuses a generated summary across separate thinking blocks without hiding any headings', () => {
			const content = createThinkingPart('**Evaluating code**\n\nCheck the renderer.', 'first');
			content.generatedTitle = 'Reviewed code and build processes';
			const part = createPersistentReasoning(content, true);
			part.setupThinkingContainer(createThinkingPart('**Reviewing build processes**\n\nCheck the build.', 'second'));
			part.finalizeTitleIfDefault();
			part.expandContent();
			assert.deepStrictEqual(snapshot(part), {
				title: 'Reviewed code and build processes',
				ariaLabel: 'Reviewed code and build processes',
				body: ['Evaluating code', 'Check the renderer.', 'Reviewing build processes', 'Check the build.'],
			});
		});

		test('respects disabled title generation without hiding multiple headings', () => {
			mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingGenerateTitles, false);
			let modelSelections = 0;
			mockLanguageModelsService.selectLanguageModels = async () => {
				modelSelections++;
				return [];
			};
			const part = createPersistentReasoning(createThinkingPart('**Evaluating code**\n\n**Reviewing build processes**'));
			part.finalizeTitleIfDefault();
			assert.deepStrictEqual({ ...snapshot(part), modelSelections }, {
				title: 'Finished thinking',
				ariaLabel: 'Finished thinking',
				body: ['Evaluating code', 'Reviewing build processes'],
				modelSelections: 0,
			});
		});

		test('does not request titles or read and rewrite the title cache while restoring large history', async () => {
			mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingGenerateTitles, true);
			const storage = instantiationService.get(IStorageService);
			storage.store('chat.thinkingTitleCache', JSON.stringify(Object.fromEntries(
				Array.from({ length: 1000 }, (_, index) => [`old-${index}`, { title: 'Old summary', storedAt: 0 }])
			)), StorageScope.PROFILE, StorageTarget.MACHINE);
			const reads = sinon.spy(storage, 'getObject');
			const writes = sinon.spy(storage, 'store');
			const requests = sinon.spy(instantiationService.get(IChatUtilityModelService), 'sendRequest');
			const selections = sinon.spy(mockLanguageModelsService, 'selectLanguageModels');
			const titles = new Set<string | undefined>();
			for (let index = 0; index < 200; index++) {
				const part = createPersistentReasoning(createThinkingPart('**Evaluating code**\n\n**Reviewing build processes**', `thinking-${index}`), true);
				part.finalizeTitleIfDefault();
				titles.add(snapshot(part).title);
				part.dispose();
			}
			await timeout(0);
			assert.deepStrictEqual({ titles: [...titles], reads: reads.callCount, writes: writes.callCount, requests: requests.callCount, selections: selections.callCount }, {
				titles: ['Finished thinking'], reads: 0, writes: 0, requests: 0, selections: 0,
			});
		});

		test('finalizes reasoning without selecting a utility model', async () => {
			let modelSelections = 0;
			mockLanguageModelsService.selectLanguageModels = async () => {
				modelSelections++;
				return [];
			};
			const part = createPersistentReasoning(createThinkingPart('Consider how to update the progress renderer.'));

			part.finalizeTitleIfDefault();
			await timeout(0);

			assert.deepStrictEqual({ ...snapshot(part), modelSelections }, {
				title: 'Finished thinking',
				ariaLabel: 'Finished thinking',
				body: ['Consider how to update the progress renderer.'],
				modelSelections: 0,
			});
		});

		for (const { name, generatedTitle, secondDuration } of [
			{ name: 'a fallback title', generatedTitle: undefined, secondDuration: 2000 },
			{ name: 'a generated title and partial timing', generatedTitle: 'Reviewed results', secondDuration: undefined },
		]) {
			test(`never shows inline reasoning durations with ${name}`, async () => {
				const first = createThinkingPart('Consider how to update the progress renderer.', 'first');
				first.reasoningTimingSource = 'provider';
				first.reasoningDurationMs = 400;
				first.generatedTitle = generatedTitle;
				const part = createPersistentReasoning(first);
				const second = createThinkingPart('Then check the tests.', 'second');
				second.reasoningTimingSource = 'provider';
				second.reasoningDurationMs = secondDuration;
				second.generatedTitle = generatedTitle;
				part.setupThinkingContainer(second);
				const streamingDurationRows = part.domNode.querySelectorAll('.chat-thinking-run-duration').length;

				part.finalizeTitleIfDefault();
				await timeout(0);
				part.expandContent();

				assert.deepStrictEqual({
					...snapshot(part),
					streamingDurationRows,
					completedDurationRows: part.domNode.querySelectorAll('.chat-thinking-run-duration').length,
				}, {
					title: generatedTitle ?? 'Finished thinking',
					ariaLabel: generatedTitle ?? 'Finished thinking',
					body: ['Consider how to update the progress renderer.', 'Then check the tests.'],
					streamingDurationRows: 0,
					completedDurationRows: 0,
				});
			});
		}
	});

	suite('Conversation sections', () => {
		const readFile = { id: 'read_file', displayName: 'Read file', modelDescription: 'Read file', source: ToolDataSource.Internal };

		function createConversationSection(content: IChatThinkingPart, complete = false, registerThinkingTitle?: IChatContentPartRenderContext['registerThinkingTitle']): ChatThinkingContentPart {
			const context = { ...createMockRenderContext(complete), suppressProgressShimmer: true, isConversation: true, registerThinkingTitle };
			const markdownRenderer: IMarkdownRenderer = { render: (markdown, options, target) => renderMarkdown(markdown, options, target) };
			const part = createThinkingContentPart(content, context, markdownRenderer, complete);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			return part;
		}

		function getButton(part: ChatThinkingContentPart): HTMLElement {
			return part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .monaco-button')!;
		}

		function snapshot(part: ChatThinkingContentPart) {
			const button = getButton(part);
			return { title: button.textContent?.trim(), ariaLabel: button.ariaLabel, expanded: part.expanded.get() };
		}

		function getReasoningRowButtons(part: ChatThinkingContentPart): HTMLElement[] {
			return Array.from(part.domNode.querySelectorAll<HTMLElement>('.chat-thinking-reasoning > .chat-used-context-label .monaco-button'));
		}

		/** The open section's rows in order: reasoning rows by their title, everything else by its text. */
		function getRows(part: ChatThinkingContentPart): (string | undefined)[] {
			return Array.from(part.domNode.querySelectorAll('.chat-thinking-collapsible > *'), row =>
				(row.querySelector('.chat-thinking-reasoning > .chat-used-context-label .monaco-button') ?? row).textContent?.trim());
		}

		function appendTool(part: ChatThinkingContentPart, tool: IChatToolInvocation | IChatToolInvocationSerialized, label: string): void {
			part.appendItem(() => ({ domNode: $('div.test-tool', undefined, label) }), tool.toolId, tool);
		}

		function createSerializedTool(toolCallId: string, startedAt?: number, completedAt?: number): IChatToolInvocationSerialized {
			return {
				kind: 'toolInvocationSerialized', toolId: 'read_file', toolCallId, invocationMessage: `Read ${toolCallId}`, pastTenseMessage: `Read ${toolCallId}`,
				originMessage: undefined, presentation: undefined, isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded }, isComplete: true,
				source: ToolDataSource.Internal, startedAt, completedAt,
			};
		}

		test('collapses reasoning and tool calls into one section that names the current activity', async () => {
			const clock = sinon.useFakeTimers({ now: 10_000, toFake: ['Date'] });
			store.add(toDisposable(() => clock.restore()));
			const first: IChatThinkingPart = { ...createThinkingPart('**Planning the fix**\n\nCheck the renderer.', 'first'), reasoningTimingSource: 'provider' };
			const part = createConversationSection(first);
			const thinking = snapshot(part);
			first.reasoningStartedAt = 10_000;
			first.reasoningDurationMs = 1200;
			clock.tick(1200);
			const tool = new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {});
			appendTool(part, tool, 'Read renderer.ts');
			const reading = snapshot(part);
			clock.tick(800);
			await tool.didExecuteTool(undefined);
			const second: IChatThinkingPart = { ...createThinkingPart('Compare the results.', 'second'), reasoningTimingSource: 'provider' };
			part.setupThinkingContainer(second);
			const thinkingAgain = snapshot(part);
			second.reasoningStartedAt = 14_000;
			second.reasoningDurationMs = 1500;

			part.finalizeTitleIfDefault();
			const finished = snapshot(part);
			getButton(part).click();
			const rows = getRows(part);
			getReasoningRowButtons(part)[0].click();

			assert.deepStrictEqual({
				thinking,
				reading,
				thinkingAgain,
				finished,
				sectionClasses: ['chat-persistent-reasoning', 'chat-thinking-conversation'].filter(name => part.domNode.classList.contains(name)),
				headerIcons: Array.from(getButton(part).querySelectorAll('.codicon'), icon => [...icon.classList].filter(name => name !== 'codicon').join(' ')),
				rows,
				expandedReasoning: Array.from(part.domNode.querySelectorAll('.chat-thinking-reasoning p'), element => element.textContent?.trim()),
			}, {
				thinking: { title: 'Planning the fix', ariaLabel: 'Planning the fix', expanded: false },
				reading: { title: 'Reading renderer.ts', ariaLabel: 'Reading renderer.ts', expanded: false },
				thinkingAgain: { title: 'Thinking: Compare the results.', ariaLabel: 'Thinking: Compare the results.', expanded: false },
				finished: { title: 'Finished with 1 step - 4s', ariaLabel: 'Finished with 1 step - 4s', expanded: false },
				sectionClasses: ['chat-thinking-conversation'],
				headerIcons: ['codicon-chevron-right-compact'],
				rows: ['Thought for 2s', 'Read renderer.ts', 'Thought for 2s'],
				expandedReasoning: ['Planning the fix', 'Check the renderer.'],
			});
		});

		test('only the current tool call updates the title, and collapsing shows the latest activity', () => {
			const part = createConversationSection(createThinkingPart());
			const search = ChatToolInvocation.createStreaming({ toolCallId: 'search', toolId: 'search', toolData: { ...readFile, id: 'search', displayName: 'Search' } });
			appendTool(part, search, 'Search');
			search.updateStreamingMessage('Searching for the renderer');
			const searching = snapshot(part).title;
			part.setupThinkingContainer(createThinkingPart('Compare the results.', 'next'));
			search.updateStreamingMessage('Searching for the renderer tests');
			const thinking = snapshot(part).title;

			getButton(part).click();
			const expanded = snapshot(part);
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {}), 'Read renderer.ts');
			const appendedWhileExpanded = snapshot(part).title;
			getButton(part).click();

			assert.deepStrictEqual({ searching, thinking, expanded, appendedWhileExpanded, collapsed: snapshot(part) }, {
				searching: 'Searching for the renderer',
				thinking: 'Thinking: Compare the results.',
				expanded: { title: 'Working', ariaLabel: 'Working', expanded: true },
				appendedWhileExpanded: 'Working',
				collapsed: { title: 'Reading renderer.ts', ariaLabel: 'Reading renderer.ts', expanded: false },
			});
		});

		test('wipes the header to the latest activity and then its summary, but not when the user toggles it', () => {
			instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
				override isMotionReduced(): boolean { return false; }
			});
			const container = $('.monaco-enable-motion');
			mainWindow.document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			const part = createConversationSection(createThinkingPart());
			container.appendChild(part.domNode);
			const getWiping = () => part.domNode.querySelector<HTMLElement>('.chat-activity-label-wipe-out, .chat-activity-label-wipe-in');
			const state = () => ({ title: getButton(part).textContent?.trim(), wipe: getWiping()?.classList.contains('chat-activity-label-wipe-out') ? 'out' : getWiping() ? 'in' : undefined });
			const endWipe = () => {
				const wiping = getWiping()!;
				wiping.dispatchEvent(new AnimationEvent(EventType.ANIMATION_END, { animationName: wiping.classList.contains('chat-activity-label-wipe-out') ? 'chat-activity-label-wipe-out' : 'chat-activity-label-wipe-in' }));
			};

			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {}), 'Read renderer.ts');
			const first = state();
			part.setupThinkingContainer(createThinkingPart('Compare the results.', 'next'));
			const leaving = state();
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Searching the workspace' }, { ...readFile, id: 'search' }, 'search', undefined, {}), 'Search');
			endWipe();
			const arriving = state();
			endWipe();
			const settled = state();
			getButton(part).click();
			const expanded = state();
			getButton(part).click();
			const collapsed = state();
			part.finalizeTitleIfDefault();
			const finishing = state();
			endWipe();
			const summary = state();
			endWipe();

			assert.deepStrictEqual({ first, leaving, arriving, settled, expanded, collapsed, finishing, summary, finished: state() }, {
				first: { title: 'Reading renderer.ts', wipe: undefined },
				leaving: { title: 'Reading renderer.ts', wipe: 'out' },
				arriving: { title: 'Searching the workspace', wipe: 'in' },
				settled: { title: 'Searching the workspace', wipe: undefined },
				expanded: { title: 'Working', wipe: undefined },
				collapsed: { title: 'Searching the workspace', wipe: undefined },
				finishing: { title: 'Searching the workspace', wipe: 'out' },
				summary: { title: '2 unfinished tool calls', wipe: 'in' },
				finished: { title: '2 unfinished tool calls', wipe: undefined },
			});
		});

		test('places link titles beside the button only while they are shown', () => {
			const part = createConversationSection(createThinkingPart());
			const besideButton = () => part.domNode.querySelector(':scope > .chat-used-context-label')?.classList.contains('chat-thinking-title-beside-button');
			appendTool(part, new ChatToolInvocation({ invocationMessage: new MarkdownString('Read [the guide](https://example.com/guide)') }, readFile, 'read', undefined, {}), 'Read the guide');
			const linkTitle = { besideButton: besideButton(), title: part.domNode.querySelector(':scope > .chat-used-context-label > .chat-thinking-title-detail')?.textContent?.trim() };
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Searching the workspace' }, { ...readFile, id: 'search' }, 'search', undefined, {}), 'Search');
			const plainTitle = besideButton();
			appendTool(part, new ChatToolInvocation({ invocationMessage: new MarkdownString('Read [the notes](https://example.com/notes)') }, readFile, 'notes', undefined, {}), 'Read the notes');
			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({ linkTitle, plainTitle, finished: besideButton() }, {
				linkTitle: { besideButton: true, title: 'Read the guide' },
				plainTitle: false,
				finished: false,
			});
		});

		test('follows the disclosure when its title text toggles it, beside or inside the button', () => {
			const part = createConversationSection(createThinkingPart());
			const getTitleText = () => part.domNode.querySelector<HTMLElement>(':scope > .chat-used-context-label .chat-thinking-title-detail')!;
			const getPlainTitle = () => getButton(part).querySelector<HTMLElement>('.monaco-button-mdlabel > span')!;
			appendTool(part, new ChatToolInvocation({ invocationMessage: new MarkdownString('Read [the guide](https://example.com/guide)') }, readFile, 'guide', undefined, {}), 'Read the guide');
			getTitleText().click();
			const expandedFromLinkTitle = snapshot(part);
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Searching the workspace' }, { ...readFile, id: 'search' }, 'search', undefined, {}), 'Search');
			getPlainTitle().click();
			const collapsed = snapshot(part);
			getTitleText().click();

			assert.deepStrictEqual({ expandedFromLinkTitle, collapsed, expandedFromTitle: snapshot(part) }, {
				expandedFromLinkTitle: { title: 'Working', ariaLabel: 'Working', expanded: true },
				collapsed: { title: 'Searching the workspace', ariaLabel: 'Searching the workspace', expanded: false },
				expandedFromTitle: { title: 'Working', ariaLabel: 'Working', expanded: true },
			});
		});

		test('keeps reasoning queued after the only tool call when the section ends', () => {
			const response = $('div.test-response');
			mainWindow.document.body.appendChild(response);
			disposables.add(toDisposable(() => response.remove()));
			const part = createConversationSection(createThinkingPart(), true);
			part.appendItem(() => ({ domNode: $('div.test-tool', undefined, 'Read read') }), 'read_file', createSerializedTool('read'), response);
			part.setupThinkingContainer(createThinkingPart('Compare the results.', 'compare'));
			part.finalizeTitleIfDefault();
			const visible = part.domNode.style.display !== 'none';
			getButton(part).click();

			assert.deepStrictEqual({
				visible,
				title: snapshot(part).title,
				movedOut: response.querySelectorAll('.test-tool').length,
				rows: getRows(part),
			}, {
				visible: true,
				title: 'Finished with 1 step',
				movedOut: 0,
				rows: ['Read read', 'Finished thinking'],
			});
		});

		test('names reasoning once text follows a whitespace-only first chunk', () => {
			const part = createConversationSection(createThinkingPart());
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {}), 'Read renderer.ts');
			part.setupThinkingContainer(createThinkingPart('\n', 'compare'));
			const whitespace = snapshot(part).title;
			part.updateThinking(createThinkingPart('\nCompare the results.', 'compare'));

			assert.deepStrictEqual({ whitespace, text: snapshot(part).title }, {
				whitespace: 'Reading renderer.ts',
				text: 'Thinking: Compare the results.',
			});
		});

		test('previews the whole first line of reasoning without a summary heading, on a single row', () => {
			let hoverContent: HTMLElement | undefined;
			mockHoverService.setupDelayedHover = (_target, options) => {
				const content = typeof options === 'function' ? options().content : options.content;
				hoverContent = isHTMLElement(content) ? content : undefined;
				return toDisposable(() => { });
			};
			const part = createConversationSection(createThinkingPart('I need', 'preview'));
			const getSingleRow = () => getButton(part).querySelector('.chat-thinking-title-single-row');
			const started = snapshot(part);
			const startedElement = getSingleRow();
			part.updateThinking(createThinkingPart('I need to read `chatModel.ts` and **compare** it.\n\nThen run the tests.', 'preview'));
			// The text streams into one element whose hover follows it, so the hover can be open meanwhile.
			const firstLine = { ...snapshot(part), streamedInPlace: !!startedElement && startedElement === getSingleRow(), hover: hoverContent?.textContent };
			// The row ends a line that does not fit; the title itself is not cut short.
			const longText = `${'word '.repeat(60)}end`;
			part.setupThinkingContainer(createThinkingPart(`${longText}\n\nNext paragraph.`, 'long'));
			const longLine = { title: snapshot(part).title, singleRow: !!getSingleRow() };
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {}), 'Read renderer.ts');

			assert.deepStrictEqual({ started, firstLine, longLine, tool: { title: snapshot(part).title, singleRow: !!getSingleRow() } }, {
				started: { title: 'Thinking: I need', ariaLabel: 'Thinking: I need', expanded: false },
				firstLine: { title: 'Thinking: I need to read chatModel.ts and compare it.', ariaLabel: 'Thinking: I need to read chatModel.ts and compare it.', expanded: false, streamedInPlace: true, hover: 'Thinking: I need to read chatModel.ts and compare it.' },
				longLine: { title: `Thinking: ${longText}`, singleRow: true },
				tool: { title: 'Reading renderer.ts', singleRow: false },
			});
		});

		test('names reasoning by its latest summary heading while that reasoning is the current activity', () => {
			const part = createConversationSection(createThinkingPart('**Inspecting', 'inspect'));
			const partialHeading = snapshot(part).title;
			const inspecting = '**Inspecting changes and sources**\n\nI need to read the source.';
			part.updateThinking(createThinkingPart(inspecting, 'inspect'));
			const heading = snapshot(part);
			const reviewing = `${inspecting}\n\n**Reviewing \`chatModel.ts\`**\n\nThen the tests.`;
			part.updateThinking(createThinkingPart(reviewing, 'inspect'));
			const latestHeading = { title: snapshot(part).title, renderedAsMarkdown: !!getButton(part).querySelector('code') };
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {}), 'Read renderer.ts');
			part.updateThinking(createThinkingPart(`${reviewing}\n\n**Revisiting the plan**\n\nLate text.`, 'inspect'));
			const lateEarlierReasoning = snapshot(part).title;
			part.setupThinkingContainer(createThinkingPart('**Comparing the results**\n\nBoth paths match.', 'compare'));

			assert.deepStrictEqual({ partialHeading, heading, latestHeading, lateEarlierReasoning, nextReasoning: snapshot(part).title }, {
				partialHeading: 'Thinking',
				heading: { title: 'Inspecting changes and sources', ariaLabel: 'Inspecting changes and sources', expanded: false },
				latestHeading: { title: 'Reviewing chatModel.ts', renderedAsMarkdown: false },
				lateEarlierReasoning: 'Reading renderer.ts',
				nextReasoning: 'Comparing the results',
			});
		});

		test('stops naming a tool call that leaves the section, without disturbing earlier calls to the same tool', () => {
			const part = createConversationSection(createThinkingPart());
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading first.ts' }, readFile, 'first', undefined, {}), 'Read first.ts');
			const second = new ChatToolInvocation({ invocationMessage: 'Reading second.ts' }, readFile, 'second', undefined, {});
			appendTool(part, second, 'Read second.ts');
			const removed = part.removeLazyItem(second.toolId, second.toolCallId);
			const title = snapshot(part).title;
			getButton(part).click();

			assert.deepStrictEqual({
				removed,
				title,
				body: Array.from(part.domNode.querySelectorAll('.chat-thinking-collapsible .test-tool'), element => element.textContent?.trim()),
			}, {
				removed: true,
				title: 'Working',
				body: ['Read first.ts'],
			});
		});

		test('finished sections are named by their tool calls, or else their reasoning, with the time only when all of it was recorded', () => {
			type Case = { readonly reasoning: readonly { readonly startedAt?: number; readonly durationMs?: number; readonly text?: string; readonly provider?: boolean }[]; readonly tools: readonly (readonly [startedAt?: number, completedAt?: number])[] };
			const cases: Record<string, Case> = {
				shortReasoning: { reasoning: [{ startedAt: 1000, durationMs: 400 }], tools: [] },
				reasoningWithoutStart: { reasoning: [{ durationMs: 2600 }], tools: [] },
				textlessReasoning: { reasoning: [{ startedAt: 1000, durationMs: 2400, text: '\n' }], tools: [] },
				textlessReasoningAndTools: { reasoning: [{ startedAt: 1000, durationMs: 2000, text: ' ' }], tools: [[3000, 4500]] },
				toolsOnly: { reasoning: [], tools: [[1000, 2000], [3000, 66_000]] },
				reasoningAndTools: { reasoning: [{ startedAt: 1000, durationMs: 1500, provider: true }], tools: [[2500, 4000]] },
				unattributedReasoningAndTools: { reasoning: [{ startedAt: 1000, durationMs: 1500 }], tools: [[2500, 4000]] },
				reasoningWithoutStartAndTools: { reasoning: [{ durationMs: 2600, provider: true }], tools: [[1000, 2000], [3000]] },
				unfinishedTool: { reasoning: [{ startedAt: 1000, durationMs: 500, provider: true }], tools: [[1500]] },
				restoredReasoning: { reasoning: [{}], tools: [] },
				restoredTools: { reasoning: [], tools: [[], []] },
				restoredReasoningThenLiveTool: { reasoning: [{ provider: true }], tools: [[1000, 2000]] },
				liveReasoningThenRestoredTool: { reasoning: [{ startedAt: 1000, durationMs: 1500, provider: true }], tools: [[]] },
			};
			const titles = Object.fromEntries(Object.entries(cases).map(([name, { reasoning, tools }]) => {
				const [first, ...rest] = reasoning.length ? reasoning.map(({ startedAt, durationMs, text, provider }, index): IChatThinkingPart => ({
					...createThinkingPart(text ?? `Reasoning ${index}`, `reasoning-${index}`),
					reasoningTimingSource: provider ? 'provider' : undefined, reasoningStartedAt: startedAt, reasoningDurationMs: durationMs,
				})) : [createThinkingPart()];
				const part = createConversationSection(first, true);
				for (const [index, [startedAt, completedAt]] of tools.entries()) {
					appendTool(part, createSerializedTool(`tool-${index}`, startedAt, completedAt), `Read tool-${index}`);
				}
				for (const content of rest) {
					part.setupThinkingContainer(content);
				}
				part.finalizeTitleIfDefault();
				return [name, snapshot(part).title];
			}));

			assert.deepStrictEqual(titles, {
				shortReasoning: 'Thought for 1s',
				reasoningWithoutStart: 'Thought for 3s',
				textlessReasoning: 'Finished thinking',
				textlessReasoningAndTools: 'Finished with 1 step - 2s',
				toolsOnly: 'Finished with 2 steps - 1m 4s',
				reasoningAndTools: 'Finished with 1 step - 3s',
				unattributedReasoningAndTools: 'Finished with 1 step',
				reasoningWithoutStartAndTools: 'Finished with 2 steps',
				unfinishedTool: 'Finished with 1 step',
				restoredReasoning: 'Finished thinking',
				restoredTools: 'Finished with 2 steps',
				restoredReasoningThenLiveTool: 'Finished with 1 step',
				liveReasoningThenRestoredTool: 'Finished with 1 step',
			});
		});

		test('finished sections summarize their tool activity and list each reasoning run by its time', () => {
			const createReasoning = (text: string, id: string, reasoningDurationMs: number): IChatThinkingPart => ({ ...createThinkingPart(text, id), reasoningTimingSource: 'provider', reasoningDurationMs });
			const part = createConversationSection(createReasoning('Check the terminal.', 'first', 23_000), true);
			const tools: [ChatToolInvocationSummary, startedAt: number, completedAt: number][] = [
				[{ kind: 'command' }, 30_000, 32_000],
				[{ kind: 'unknown' }, 31_000, 33_000],
				[{ kind: 'read', resources: [{ uri: URI.file('/workspace/File.ts') }] }, 40_000, 41_000],
			];
			for (const [index, [summary, startedAt, completedAt]] of tools.entries()) {
				appendTool(part, { ...createSerializedTool(`tool-${index}`, startedAt, completedAt), summary }, `Tool ${index}`);
			}
			part.setupThinkingContainer(createReasoning('Wrap up.', 'second', 4000));
			part.finalizeTitleIfDefault();
			const title = snapshot(part).title;
			getButton(part).click();

			// The first two tool calls overlap, so their time counts once: 23s + 3s + 1s + 4s.
			assert.deepStrictEqual({ title, rows: getRows(part) }, {
				title: 'Ran 1 command, read File.ts, 1 other step - 31s',
				rows: ['Thought for 23s', 'Tool 0', 'Tool 1', 'Tool 2', 'Thought for 4s'],
			});
		});

		test('lists reasoning as rows only while the open section has other items', () => {
			const part = createConversationSection(createThinkingPart('Check the renderer.', 'first'));
			getButton(part).click();
			const alone = getRows(part);
			const tool = new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {});
			appendTool(part, tool, 'Read renderer.ts');
			const withTool = getRows(part);
			// The renderer moves a tool call out of the section the same way, such as one that needs confirmation.
			part.domNode.querySelector('.test-tool')?.parentElement?.remove();
			part.removeMaterializedItem(tool.toolCallId);

			assert.deepStrictEqual({ alone, withTool, aloneAgain: getRows(part) }, {
				alone: ['Check the renderer.'],
				withTool: ['Finished thinking', 'Read renderer.ts'],
				aloneAgain: ['Check the renderer.'],
			});
		});

		test('keeps keyboard focus in the section as its reasoning moves into and out of a row', () => {
			const part = createConversationSection(createThinkingPart('Check [the renderer](https://example.com/renderer).', 'first'));
			getButton(part).click();
			const link = part.domNode.querySelector<HTMLElement>('.chat-thinking-collapsible a');
			assert.ok(link);
			const isFocused = (element: HTMLElement) => mainWindow.document.activeElement === element;
			const removeTool = (tool: ChatToolInvocation) => {
				part.domNode.querySelector('.test-tool')?.parentElement?.remove();
				part.removeMaterializedItem(tool.toolCallId);
			};
			link.focus();
			const focusedAlone = isFocused(link);
			const first = new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'first', undefined, {});
			appendTool(part, first, 'Read renderer.ts');
			const inRow = { rows: getRows(part), rowsExpanded: getReasoningRowButtons(part).map(button => button.ariaExpanded), linkFocused: isFocused(link) };
			removeTool(first);
			const aloneAgain = { rows: getRows(part), linkFocused: isFocused(link) };
			const second = new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'second', undefined, {});
			appendTool(part, second, 'Read renderer.ts');
			getReasoningRowButtons(part)[0].focus();
			removeTool(second);

			assert.deepStrictEqual({ focusedAlone, inRow, aloneAgain, afterFocusedRowLeft: { rows: getRows(part), sectionHeaderFocused: isFocused(getButton(part)) } }, {
				focusedAlone: true,
				inRow: { rows: ['Finished thinking', 'Read renderer.ts'], rowsExpanded: ['true'], linkFocused: true },
				aloneAgain: { rows: ['Check the renderer.'], linkFocused: true },
				afterFocusedRowLeft: { rows: ['Check the renderer.'], sectionHeaderFocused: true },
			});
		});

		test('a reasoning row says Thinking until its run records how long it thought', () => {
			const part = createConversationSection(createThinkingPart());
			appendTool(part, new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {}), 'Read renderer.ts');
			getButton(part).click();
			const reasoning = createThinkingPart('Compare the results.', 'compare');
			part.setupThinkingContainer(reasoning);
			const thinking = getRows(part);
			part.updateReasoningTiming({ ...reasoning, reasoningDurationMs: 2000 });

			assert.deepStrictEqual({ thinking, thought: getRows(part) }, {
				thinking: ['Read renderer.ts', 'Thinking'],
				thought: ['Read renderer.ts', 'Thought for 2s'],
			});
		});

		test('a finished section adds its time once its last tool call records it', async () => {
			const clock = sinon.useFakeTimers({ now: 10_000, toFake: ['Date'] });
			store.add(toDisposable(() => clock.restore()));
			const part = createConversationSection({ ...createThinkingPart('**Planning the fix**\n\nCheck the renderer.', 'plan'), reasoningTimingSource: 'provider', reasoningDurationMs: 2000 });
			const tool = new ChatToolInvocation({ invocationMessage: 'Reading renderer.ts' }, readFile, 'read', undefined, {});
			appendTool(part, tool, 'Read renderer.ts');
			part.finalizeTitleIfDefault();
			const running = snapshot(part).title;
			clock.tick(3000);
			await tool.didExecuteTool(undefined);

			assert.deepStrictEqual({ running, completed: snapshot(part).title }, {
				running: '1 unfinished tool call',
				completed: 'Finished with 1 step - 5s',
			});
		});

		test('split array reasoning is one row per source and only combines the durations of provider-recorded runs', () => {
			const cases: Record<string, { parts: IChatThinkingPart[]; title: string; rows: string[] }> = {
				equalDurations: {
					parts: [
						{ kind: 'thinking', value: ['First', 'Second'], reasoningDurationMs: 1200 },
						{ kind: 'thinking', value: ['Third', 'Fourth'], reasoningDurationMs: 1200 },
					],
					title: 'Finished thinking',
					rows: ['Thought for 2s', 'Thought for 2s'],
				},
				knownSpan: {
					parts: [
						{ kind: 'thinking', value: ['First', 'Second'], reasoningStartedAt: 1000, reasoningDurationMs: 1200 },
						{ kind: 'thinking', value: ['Third', 'Fourth'], reasoningStartedAt: 5000, reasoningDurationMs: 1200 },
					],
					title: 'Finished thinking',
					rows: ['Thought for 2s', 'Thought for 2s'],
				},
				unknownTiming: {
					parts: [
						{ kind: 'thinking', value: ['First', 'Second'], reasoningDurationMs: 1200 },
						{ kind: 'thinking', value: ['Third', 'Fourth'] },
					],
					title: 'Finished thinking',
					rows: ['Thought for 2s', 'Finished thinking'],
				},
				providerRuns: {
					parts: [
						{ kind: 'thinking', value: ['First', 'Second'], reasoningTimingSource: 'provider', reasoningDurationMs: 1200 },
						{ kind: 'thinking', value: ['Third', 'Fourth'], reasoningTimingSource: 'provider', reasoningDurationMs: 1200 },
					],
					title: 'Thought for 3s',
					rows: ['Thought for 2s', 'Thought for 2s'],
				},
			};
			const sections = Object.fromEntries(Object.entries(cases).map(([name, { parts }]) => {
				const [first, ...rest] = parts.flatMap(source => (Array.isArray(source.value) ? source.value : [source.value ?? ''])
					.map(value => ({ source, rendered: { ...source, value } })));
				const part = createConversationSection(first.rendered, true);
				part.setThinkingPartSource(first.rendered, first.source);
				for (const { rendered, source } of rest) {
					part.setupThinkingContainer(rendered, source);
				}
				part.finalizeTitleIfDefault();
				const title = snapshot(part).title;
				getButton(part).click();
				return [name, { title, rows: getRows(part) }];
			}));

			assert.deepStrictEqual(sections, Object.fromEntries(Object.entries(cases).map(([name, { title, rows }]) => [name, { title, rows }])));
		});

		test('replacing a split reasoning fragment updates the recorded duration', () => {
			const source = { ...createThinkingPart(undefined, 'shared'), value: ['First', 'Second'], reasoningDurationMs: 1200 };
			const first = { ...source, value: 'First' };
			const part = createConversationSection(first);
			part.setThinkingPartSource(first, source);
			part.setupThinkingContainer({ ...source, value: 'Second' }, source);
			part.updateThinking({ ...source, value: 'Second updated', reasoningDurationMs: 2500 });
			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({ title: snapshot(part).title, ariaLabel: snapshot(part).ariaLabel }, {
				title: 'Thought for 3s',
				ariaLabel: 'Thought for 3s',
			});
		});

		test('a finished section is never named by a reasoning heading or a generated title, and keeps its headings in the details', () => {
			let registrations = 0;
			const registerThinkingTitle = () => {
				registrations++;
				return toDisposable(() => { });
			};
			const sections: Record<string, { readonly text: string; readonly generatedTitle?: string }> = {
				loneHeading: { text: '**Planning the fix**\n\nCheck the renderer.' },
				severalHeadings: { text: '**Evaluating code**\n\nCheck the renderer.\n\n**Reviewing build processes**\n\nCheck the build.' },
				savedTitle: { text: 'Check the renderer.', generatedTitle: 'Reviewed the renderer' },
			};
			const actual = Object.fromEntries(Object.entries(sections).map(([name, { text, generatedTitle }]) => {
				const content: IChatThinkingPart = { ...createThinkingPart(text, name), generatedTitle, reasoningTimingSource: 'provider', reasoningDurationMs: 2000 };
				const part = createConversationSection(content, false, registerThinkingTitle);
				part.finalizeTitleIfDefault();
				const title = snapshot(part).title;
				part.expandContent();
				return [name, { title, savedTitle: content.generatedTitle, body: Array.from(part.domNode.querySelectorAll('.chat-thinking-collapsible p'), paragraph => paragraph.textContent?.trim()) }];
			}));

			assert.deepStrictEqual({ registrations, ...actual }, {
				registrations: 0,
				loneHeading: { title: 'Thought for 2s', savedTitle: undefined, body: ['Planning the fix', 'Check the renderer.'] },
				severalHeadings: { title: 'Thought for 2s', savedTitle: undefined, body: ['Evaluating code', 'Check the renderer.', 'Reviewing build processes', 'Check the build.'] },
				savedTitle: { title: 'Thought for 2s', savedTitle: 'Reviewed the renderer', body: ['Check the renderer.'] },
			});
		});

	});

	suite('Thinking group identity', () => {
		for (const layout of ['legacy', 'persistent']) {
			test(`a single extracted header is the completed title without generation (${layout})`, () => {
				let registrations = 0;
				const content = createThinkingPart('**Reviewed implementation details**\n\nThe full reasoning remains here.');
				const part = createThinkingContentPart(content, {
					...createMockRenderContext(true),
					suppressProgressShimmer: layout !== 'legacy',
					registerThinkingTitle: () => { registrations++; return toDisposable(() => { }); },
				}, mockMarkdownRenderer, true);
				part.finalizeTitleIfDefault();
				part.expandContent();
				part.collapseContent();
				assert.deepStrictEqual({
					title: part.domNode.querySelector('.monaco-button')?.textContent,
					modelTitle: content.generatedTitle,
					registrations,
				}, { title: 'Reviewed implementation details', modelTitle: 'Reviewed implementation details', registrations: 0 });
			});

			test(`multiple extracted headers are the summary prompt, not the reasoning body (${layout})`, () => {
				let prepare: (() => IChatThinkingTitleRequest) | undefined;
				let eligible: boolean | undefined;
				let accept: ((title: string) => void) | undefined;
				const content = createThinkingPart('**Analyzing the request**\n\nDetailed reasoning.\n\n**Planning the edits**\n\nMore detailed reasoning.');
				content.generatedTitle = 'Analyzing the request';
				const part = createThinkingContentPart(content, {
					...createMockRenderContext(false),
					suppressProgressShimmer: layout !== 'legacy',
					registerThinkingTitle: (_header, getRequest, acceptTitle, newlyCompleted) => {
						prepare = getRequest;
						eligible = newlyCompleted;
						accept = acceptTitle;
						return toDisposable(() => { });
					},
				}, mockMarkdownRenderer, false);
				part.finalizeTitleIfDefault();
				const input = prepare?.();
				const before = part.domNode.querySelector('.monaco-button')?.textContent;
				assert.ok(accept);
				accept('Analyzed the request and planned edits');
				assert.deepStrictEqual({
					before, eligible, input: input?.content,
					reusesOnlyFirstHeader: input?.isValidTitle?.('Analyzing the request'),
					title: part.domNode.querySelector('.monaco-button')?.textContent,
				}, {
					before: 'Finished thinking', eligible: true, input: 'Analyzing the request\nPlanning the edits',
					reusesOnlyFirstHeader: false, title: 'Analyzed the request and planned edits',
				});
			});

			test(`a live completion registers once and retains its generated title after expansion (${layout})`, () => {
				let registered = 0;
				let removed = 0;
				let eligible: boolean | undefined;
				let acceptTitle: ((title: string) => void) | undefined;
				let prepare: (() => { readonly content: string }) | undefined;
				const source: IChatThinkingPart = {
					...createThinkingPart(undefined, 'array'),
					value: ['First reasoning', 'Second reasoning'],
					reasoningTimingSource: 'provider',
					reasoningDurationMs: 2500,
				};
				const first = { ...source, value: 'First reasoning' };
				const part = createThinkingContentPart(first, {
					...createMockRenderContext(false),
					suppressProgressShimmer: layout !== 'legacy',
					registerThinkingTitle: (_header, getRequest, accept, newlyCompleted) => {
						registered++;
						eligible = newlyCompleted;
						prepare = getRequest;
						acceptTitle = accept;
						return toDisposable(() => removed++);
					},
				}, mockMarkdownRenderer, false);
				part.setThinkingPartSource(first, source);
				part.setupThinkingContainer({ ...source, value: 'Second reasoning' }, source);
				part.finalizeTitleIfDefault();
				part.finalizeTitleIfDefault();
				const initial = part.domNode.querySelector('.monaco-button')?.textContent;
				assert.ok(acceptTitle);
				acceptTitle('Reviewed both approaches');
				part.expandContent();
				part.collapseContent();
				part.finalizeTitleIfDefault();
				assert.deepStrictEqual({
					initial, registered, removed, eligible, content: prepare?.().content,
					title: part.domNode.querySelector('.monaco-button')?.textContent,
					modelTitle: source.generatedTitle,
					durationRows: part.domNode.querySelectorAll('.chat-thinking-run-duration').length,
				}, {
					initial: 'Thought for 3s', registered: 1, removed: 1, eligible: true, content: 'First reasoning\nSecond reasoning',
					title: 'Reviewed both approaches - 3s', modelTitle: 'Reviewed both approaches', durationRows: 0,
				});
			});
		}

		for (const { responseComplete, sectionComplete } of [
			{ responseComplete: true, sectionComplete: true },
			{ responseComplete: true, sectionComplete: false },
			{ responseComplete: false, sectionComplete: true },
		]) {
			test(`existing sections can only reuse titles (response complete=${responseComplete}, section complete=${sectionComplete})`, () => {
				const eligibility: boolean[] = [];
				const part = createThinkingContentPart(createThinkingPart('Existing reasoning'), {
					...createMockRenderContext(responseComplete),
					registerThinkingTitle: (_header, _getRequest, _accept, newlyCompleted) => {
						eligibility.push(newlyCompleted);
						return toDisposable(() => { });
					},
				}, mockMarkdownRenderer, sectionComplete);
				part.finalizeTitleIfDefault();
				part.finalizeTitleIfDefault();
				assert.deepStrictEqual(eligibility, [false]);
			});
		}

		test('reuses generated headers with and without persistent progress, without model requests', async () => {
			let modelSelections = 0;
			mockLanguageModelsService.selectLanguageModels = async () => {
				modelSelections++;
				return [];
			};
			mockConfigurationService.setUserConfiguration(ChatConfiguration.ThinkingGenerateTitles, true);
			const titles: (string | null | undefined)[] = [];
			let durationRows = 0;
			for (const layout of ['legacy', 'readOnly', 'persistent']) {
				const context = {
					...createMockRenderContext(true),
					readOnly: layout === 'readOnly',
					suppressProgressShimmer: layout === 'persistent',
				};
				for (const split of [false, true]) {
					const values = ['**Reviewing code**\n\nDetails.', '**Planning tests**\n\nMore details.'];
					const source: IChatThinkingPart = {
						...createThinkingPart(),
						value: split ? values : values.join('\n\n'),
						reasoningTimingSource: 'provider',
						reasoningDurationMs: 1200,
						generatedTitle: 'Previously generated summary',
					};
					const content = split ? { ...source, value: values[0] } : source;
					const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);
					if (split) {
						part.setThinkingPartSource(content, source);
						part.setupThinkingContainer({ ...source, value: values[1] }, source);
					}
					part.finalizeTitleIfDefault();
					part.expandContent();
					durationRows += part.domNode.querySelectorAll('.chat-thinking-run-duration').length;
					part.collapseContent();
					titles.push(part.domNode.querySelector('.monaco-button')?.textContent);
				}
			}
			await timeout(0);
			assert.deepStrictEqual({ titles, durationRows, modelSelections }, {
				titles: Array.from({ length: 3 * 2 }, () => 'Previously generated summary - 2s'),
				durationRows: 0,
				modelSelections: 0,
			});
		});

		test('generated and saved titles drop their closing period', () => {
			let acceptTitle: ((title: string) => void) | undefined;
			const createTimedPart = (generatedTitle?: string): IChatThinkingPart => ({
				...createThinkingPart('Compare both approaches'), generatedTitle, reasoningTimingSource: 'provider', reasoningDurationMs: 2000,
			});
			const context = { suppressProgressShimmer: true };
			const generated = createTimedPart();
			const generatedPart = createThinkingContentPart(generated, {
				...createMockRenderContext(false), ...context,
				registerThinkingTitle: (_header, _getRequest, accept) => {
					acceptTitle = accept;
					return toDisposable(() => { });
				},
			}, mockMarkdownRenderer, false);
			generatedPart.finalizeTitleIfDefault();
			assert.ok(acceptTitle);
			acceptTitle('Reviewed plan for removing old chat settings and renaming.');
			const saved = createTimedPart('Reviewed both approaches...');
			const savedPart = createThinkingContentPart(saved, { ...createMockRenderContext(true), ...context }, mockMarkdownRenderer, true);
			savedPart.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				generated: { header: generatedPart.domNode.querySelector('.monaco-button')?.textContent, title: generated.generatedTitle },
				saved: { header: savedPart.domNode.querySelector('.monaco-button')?.textContent, title: saved.generatedTitle },
			}, {
				generated: { header: 'Reviewed plan for removing old chat settings and renaming - 2s', title: 'Reviewed plan for removing old chat settings and renaming' },
				saved: { header: 'Reviewed both approaches - 2s', title: 'Reviewed both approaches' },
			});
		});

		test('generated titles use only complete provider-recorded reasoning durations', () => {
			const cases = [
				{ name: 'recorded runs', provider: true, durations: [1200, 1800], title: 'Reviewed results - 3s', labels: [] },
				{ name: 'partially recorded runs', provider: true, durations: [1200, undefined], title: 'Reviewed results', labels: [] },
				{ name: 'invalid timing', provider: true, durations: [NaN], title: 'Reviewed results', labels: [] },
				{ name: 'untimed BYOK', provider: false, durations: [undefined], title: 'Reviewed results', labels: [] },
				{ name: 'unattributed saved timing', provider: false, durations: [2500], title: 'Reviewed results', labels: [] },
			];
			const actual = cases.map(({ name, provider, durations }) => {
				const [first, ...rest] = durations.map((duration, index): IChatThinkingPart => ({
					...createThinkingPart(`Reasoning ${index}`, `run-${index}`),
					generatedTitle: 'Reviewed results',
					reasoningTimingSource: provider ? 'provider' : undefined,
					reasoningDurationMs: duration,
				}));
				const part = createThinkingContentPart(first, {
					...createMockRenderContext(true),
					suppressProgressShimmer: true,
				}, mockMarkdownRenderer, true);
				for (const content of rest) {
					part.setupThinkingContainer(content);
				}
				part.finalizeTitleIfDefault();
				part.expandContent();
				const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
				return {
					name,
					title: button?.textContent,
					ariaLabel: button?.ariaLabel,
					labels: Array.from(part.domNode.querySelectorAll('.chat-thinking-run-duration'), label => label.textContent),
				};
			});

			assert.deepStrictEqual(actual, cases.map(({ name, title, labels }) => ({ name, title, ariaLabel: title, labels })));
		});

		test('shows recorded reasoning duration in finalized headers and accessible labels', () => {
			const content = createThinkingPart('Reviewed the implementation');
			content.reasoningDurationMs = 1200;
			const part = createThinkingContentPart(content, createMockRenderContext(false), mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.finalizeTitleIfDefault();
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			button?.click();
			button?.click();

			assert.deepStrictEqual({
				generatedTitle: content.generatedTitle,
				label: part.domNode.querySelector('.monaco-button')?.textContent,
				ariaLabel: button?.ariaLabel,
			}, {
				generatedTitle: undefined,
				label: 'Thought for 2s',
				ariaLabel: 'Thought for 2s',
			});
		});

		test('displays Thought for 45s when reasoning content is rehydrated', () => {
			const content = createThinkingPart('Reviewed the implementation');
			content.reasoningDurationMs = 45_000;
			const part = createThinkingContentPart(content, createMockRenderContext(false), mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			part.finalizeTitleIfDefault();

			assert.strictEqual(part.domNode.querySelector('.monaco-button')?.textContent, 'Thought for 45s');
		});

		test('distinguishes zero reasoning duration from unavailable or invalid timing', () => {
			const titles = [undefined, 0, 1, 999, 1000, 1001, 83_000, 83_001, -1, NaN, Infinity].map(reasoningDurationMs => {
				const content = createThinkingPart('Reviewed the implementation');
				content.reasoningDurationMs = reasoningDurationMs;
				const part = createThinkingContentPart(content, createMockRenderContext(false), mockMarkdownRenderer, true);
				part.finalizeTitleIfDefault();
				return part.domNode.querySelector('.monaco-button')?.textContent;
			});

			assert.deepStrictEqual(titles, ['Finished thinking', 'Thought for 1s', 'Thought for 1s', 'Thought for 1s', 'Thought for 1s', 'Thought for 2s', 'Thought for 1m 23s', 'Thought for 1m 24s', 'Finished thinking', 'Finished thinking', 'Finished thinking']);
		});
	});

	suite('Tool invocation appending', () => {
		test('does not render intermediate titles or materialize tools in a completed collapsed group', () => {
			const render = sinon.spy(mockMarkdownRenderer, 'render');
			const part = createThinkingContentPart(createThinkingPart(), createMockRenderContext(false), mockMarkdownRenderer, true);
			let materialized = 0;
			for (let index = 0; index < 200; index++) {
				const tool: IChatToolInvocationSerialized = {
					kind: 'toolInvocationSerialized', toolId: 'read_file', toolCallId: `read-${index}`,
					invocationMessage: new MarkdownString(`Read \`file-${index}.ts\``),
					source: ToolDataSource.Internal, isComplete: true, isConfirmed: { type: ToolConfirmKind.ConfirmationNotNeeded },
					originMessage: undefined, pastTenseMessage: undefined, presentation: undefined,
				};
				part.appendItem(() => {
					materialized++;
					return { domNode: $('div.test-tool') };
				}, tool.toolId, tool);
			}
			part.finalizeTitleIfDefault();
			assert.deepStrictEqual({ markdownRenders: render.callCount, materialized, title: part.domNode.querySelector('.monaco-button')?.textContent }, {
				markdownRenders: 0, materialized: 0, title: 'Finished thinking',
			});
		});

		for (const expanded of [false, true]) {
			test(`transfers retained tool ownership between rebuilt groups (expanded=${expanded})`, () => {
				const createGroup = () => {
					const group = disposables.add(instantiationService.createInstance(
						ChatThinkingContentPart, createThinkingPart('**Working**'), createReadOnlyRenderContext(), mockMarkdownRenderer, false,
					));
					group.collapseContent();
					return group;
				};
				const first = createGroup();
				const second = createGroup();
				const tool = new ChatToolInvocation(
					{ invocationMessage: 'Checking work' },
					{ id: 'test_tool', displayName: 'Test Tool', modelDescription: 'Test tool', source: ToolDataSource.Internal },
					'tool-call', undefined, {},
				);
				let disposeCount = 0;
				let renderCount = 0;
				const toolPart = disposables.add(toDisposable(() => disposeCount++));
				const toolNode = $('div', undefined, 'Tool result');
				const render = () => {
					renderCount++;
					return { domNode: toolNode, disposable: toolPart };
				};
				first.appendItem(render, tool.toolId, tool, undefined, undefined, toolPart);
				if (expanded) {
					first.expandContent();
				}

				const detachedPart = first.detachToolPart(tool.toolCallId);
				second.appendItem(render, tool.toolId, tool, undefined, undefined, detachedPart);
				first.dispose();
				const disposedWithFirstGroup = disposeCount;
				if (expanded) {
					second.expandContent();
				}
				second.dispose();

				assert.deepStrictEqual({
					detachedOriginal: detachedPart === toolPart,
					disposedWithFirstGroup,
					disposedWithSecondGroup: disposeCount,
					renderCount,
				}, {
					detachedOriginal: true,
					disposedWithFirstGroup: 0,
					disposedWithSecondGroup: 1,
					renderCount: expanded ? 2 : 0,
				});
			});
		}

		test('appendItem should use lazy rendering when collapsed', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			let factoryCalled = false;
			const factory = () => {
				factoryCalled = true;
				return {
					domNode: $('div.test-tool-item'),
					disposable: undefined
				};
			};

			// Append item while collapsed
			part.appendItem(factory, 'test-tool-id');

			// Factory should NOT be called yet due to lazy rendering
			assert.strictEqual(factoryCalled, false, 'Factory should not be called when collapsed (lazy rendering)');
		});

		test('appendItem should render immediately when expanded', () => {
			const content = createThinkingPart('**Working**\nSome detailed analysis of the problem');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Expand first
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			let factoryCalled = false;
			const factory = () => {
				factoryCalled = true;
				const div = $('div.test-tool-item');
				div.textContent = 'Test tool content';
				return { domNode: div };
			};

			// Append item while expanded
			part.appendItem(factory, 'test-tool-id');

			// Factory should be called immediately when expanded
			assert.strictEqual(factoryCalled, true, 'Factory should be called immediately when expanded');
		});

		test('lazy items should materialize when first expanded', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			let factoryCalled = false;
			const factory = () => {
				factoryCalled = true;
				const div = $('div.test-tool-item');
				div.textContent = 'Lazy content';
				return { domNode: div };
			};

			// Append item while collapsed
			part.appendItem(factory, 'test-tool-id');
			assert.strictEqual(factoryCalled, false, 'Factory should not be called yet');

			// Now expand
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Factory should now be called
			assert.strictEqual(factoryCalled, true, 'Factory should be called after expanding');
		});

		test('removeLazyItem should remove pending lazy items', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			let factoryCalled = false;
			const factory = () => {
				factoryCalled = true;
				return { domNode: $('div.test-tool-item') };
			};

			// Append and then remove
			part.appendItem(factory, 'test-tool-to-remove');
			const removed = part.removeLazyItem('test-tool-to-remove');

			assert.strictEqual(removed, true, 'Should successfully remove the lazy item');
			assert.strictEqual(factoryCalled, false, 'Factory should never have been called');
		});

		test('lazy items should preserve append order when mixing tool and markdown items', () => {
			// This test verifies that when tool invocations and markdown items are appended
			// in a specific order while collapsed, the DOM order matches the append order
			// when expanded. This catches the bug where markdown items render before
			// tool items because markdown isn't lazy.
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const appendOrder: string[] = [];

			// Append in order: tool1, markdown, tool2
			// Tool 1
			part.appendItem(() => {
				appendOrder.push('tool1');
				const div = $('div.test-item');
				div.setAttribute('data-order', 'tool1');
				div.textContent = 'Tool 1';
				return { domNode: div };
			}, 'tool-1');

			// Markdown content (simulated - no toolInvocationId means it's markdown-like)
			const markdownItem: IChatMarkdownContent = {
				kind: 'markdownContent',
				content: { value: 'test markdown' }
			};
			part.appendItem(() => {
				appendOrder.push('markdown');
				const div = $('div.test-item');
				div.setAttribute('data-order', 'markdown');
				div.textContent = 'Markdown content';
				return { domNode: div };
			}, undefined, markdownItem);

			// Tool 2
			part.appendItem(() => {
				appendOrder.push('tool2');
				const div = $('div.test-item');
				div.setAttribute('data-order', 'tool2');
				div.textContent = 'Tool 2';
				return { domNode: div };
			}, 'tool-2');

			// Nothing should have rendered yet
			assert.strictEqual(appendOrder.length, 0, 'No items should be rendered while collapsed');

			// Now expand to trigger lazy rendering
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// All items should now be rendered
			assert.strictEqual(appendOrder.length, 3, 'All 3 items should be rendered after expanding');

			// Verify the render order matches append order
			assert.deepStrictEqual(appendOrder, ['tool1', 'markdown', 'tool2'],
				'Items should render in the same order they were appended (tool1, markdown, tool2)');

			// Also verify the DOM order
			const wrapper = part.domNode.querySelector('.chat-used-context-list');
			const toolWrappers = wrapper?.querySelectorAll('.chat-thinking-tool-wrapper');
			assert.ok(toolWrappers, 'Should have tool wrappers');
			assert.strictEqual(toolWrappers?.length, 3, 'Should have 3 tool wrappers');

			const domOrder = Array.from(toolWrappers!).map(el => {
				const testItem = el.querySelector('.test-item');
				return testItem?.getAttribute('data-order');
			});

			assert.deepStrictEqual(domOrder, ['tool1', 'markdown', 'tool2'],
				'DOM order should match append order (tool1, markdown, tool2)');
		});

		test('setupThinkingContainer should preserve order with lazy tool items', () => {
			// This test reproduces the bug where markdown parts added via setupThinkingContainer
			// render before tool parts because setupThinkingContainer doesn't use lazy rendering.
			// Expected behavior: tool1, thinking2, tool2 in DOM order
			// Bug behavior: thinking2 renders before tool1 because its not lazy
			const initialContent = createThinkingPart('**Initial thinking**', 'thinking-1');
			const part = createCollapsedPreviewPart(initialContent);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Append tool1 while collapsed (lazy)
			let tool1Rendered = false;
			part.appendItem(() => {
				tool1Rendered = true;
				const div = $('div.test-item');
				div.setAttribute('data-test-id', 'tool1');
				div.textContent = 'Tool 1';
				return { domNode: div };
			}, 'tool-1');

			// Now setupThinkingContainer is called for a new thinking section
			// This simulates what happens when a new thinking part arrives during streaming
			const newThinkingContent = createThinkingPart('**Second thinking section**', 'thinking-2');
			part.setupThinkingContainer(newThinkingContent);

			// Append tool2 while collapsed (lazy)
			let tool2Rendered = false;
			part.appendItem(() => {
				tool2Rendered = true;
				const div = $('div.test-item');
				div.setAttribute('data-test-id', 'tool2');
				div.textContent = 'Tool 2';
				return { domNode: div };
			}, 'tool-2');

			// Tools should not have rendered yet
			assert.strictEqual(tool1Rendered, false, 'Tool 1 should not render while collapsed');
			assert.strictEqual(tool2Rendered, false, 'Tool 2 should not render while collapsed');

			// Now expand
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Everything should render now
			assert.strictEqual(tool1Rendered, true, 'Tool 1 should render after expand');
			assert.strictEqual(tool2Rendered, true, 'Tool 2 should render after expand');

			// Get all rendered items and check their order
			const wrapper = part.domNode.querySelector('.chat-used-context-list');
			assert.ok(wrapper, 'Should have wrapper');

			// The children should be in order: initial-thinking, tool1-wrapper, thinking2, tool2-wrapper
			// Get all direct children to check order
			const children = Array.from(wrapper!.children);

			// Find indices of our items
			const tool1Index = children.findIndex(el =>
				el.classList.contains('chat-thinking-tool-wrapper') &&
				el.querySelector('[data-test-id="tool1"]')
			);
			const tool2Index = children.findIndex(el =>
				el.classList.contains('chat-thinking-tool-wrapper') &&
				el.querySelector('[data-test-id="tool2"]')
			);

			// Find thinking containers (they have class chat-thinking-item)
			const thinkingItems = children.filter(el => el.classList.contains('chat-thinking-item'));

			// We should have 2 thinking items (initial and the one from setupThinkingContainer)
			// and 2 tool wrappers
			assert.ok(thinkingItems.length >= 1, 'Should have at least one thinking item');
			assert.ok(tool1Index >= 0, 'Should find tool1');
			assert.ok(tool2Index >= 0, 'Should find tool2');

			// The key assertion: tool1 should come before tool2 in DOM order
			// and any thinking content between them should also be in order
			assert.ok(tool1Index < tool2Index,
				`Tool1 (index ${tool1Index}) should come before Tool2 (index ${tool2Index}) in DOM order`);
		});

		test('markdown via updateThinking should preserve order with lazy tool items (BUG: markdown renders before tools)', () => {
			// This test exposes the lazy rendering bug where markdown content from updateThinking/
			// setupThinkingContainer gets rendered immediately and placed in DOM before tool items.
			//
			// The bug flow:
			// 1. Tool1 arrives → appendItem() → stored in lazyItems (not rendered yet)
			// 2. Thinking/markdown arrives → setupThinkingContainer() → textContainer created,
			//    updateThinking() → renderMarkdown() renders IMMEDIATELY into textContainer
			// 3. Tool2 arrives → appendItem() → stored in lazyItems (not rendered yet)
			// 4. User expands → initContent() creates wrapper, adds textContainer FIRST,
			//    then materializes lazyItems (tools)
			//
			// Result: DOM order is [markdown, tool1, tool2] instead of [tool1, markdown, tool2]
			const initialContent = createThinkingPart('', 'thinking-1');
			const part = createCollapsedPreviewPart(initialContent);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Step 1: Tool1 arrives while collapsed - should be lazy
			part.appendItem(() => {
				const div = $('div.test-item');
				div.setAttribute('data-test-id', 'tool1');
				div.setAttribute('data-order', '1');
				div.textContent = 'Tool 1';
				return { domNode: div };
			}, 'tool-1');

			// Step 2: New thinking section arrives - this uses setupThinkingContainer + updateThinking
			// In the bug, this creates textContainer and renders markdown immediately
			const thinkingContent = createThinkingPart('**Analyzing the codebase**', 'thinking-2');
			part.setupThinkingContainer(thinkingContent);

			// Step 3: Tool2 arrives while collapsed - should be lazy
			part.appendItem(() => {
				const div = $('div.test-item');
				div.setAttribute('data-test-id', 'tool2');
				div.setAttribute('data-order', '3');
				div.textContent = 'Tool 2';
				return { domNode: div };
			}, 'tool-2');

			// Now expand to trigger lazy rendering
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Get the wrapper and check DOM order
			const wrapper = part.domNode.querySelector('.chat-used-context-list');
			assert.ok(wrapper, 'Should have wrapper after expanding');

			const children = Array.from(wrapper!.children);

			// Find indices
			const tool1Index = children.findIndex(el =>
				el.querySelector('[data-test-id="tool1"]')
			);
			const tool2Index = children.findIndex(el =>
				el.querySelector('[data-test-id="tool2"]')
			);
			const markdownIndex = children.findIndex(el =>
				el.classList.contains('chat-thinking-item') && el.classList.contains('markdown-content')
			);

			assert.ok(tool1Index >= 0, `Should find tool1 in DOM (found at index ${tool1Index})`);
			assert.ok(tool2Index >= 0, `Should find tool2 in DOM (found at index ${tool2Index})`);
			assert.ok(markdownIndex >= 0, `Should find markdown in DOM (found at index ${markdownIndex})`);

			// The key assertion: order should match arrival order (tool1, markdown, tool2)
			// BUG: Currently markdown is always first because it's not lazy
			assert.ok(tool1Index < markdownIndex,
				`BUG: Tool1 (index ${tool1Index}) should come BEFORE markdown (index ${markdownIndex}) ` +
				`because tool1 was appended first. Current DOM order indicates markdown is eagerly ` +
				`placed first regardless of arrival order.`);
			assert.ok(markdownIndex < tool2Index,
				`Markdown (index ${markdownIndex}) should come before Tool2 (index ${tool2Index})`);
		});

		test('lazy thinking items should show updated content after streaming updates', () => {
			// This test exposes the bug where streaming updates to thinking content are lost
			// when the thinking part is collapsed.
			//
			// Bug flow:
			// 1. setupThinkingContainer(content1) creates lazy item with content1
			// 2. updateThinking(content2) is called with updated streaming content
			//    - this.content is updated to content2
			//    - this.currentThinkingValue is updated
			//    - but the lazy item still stores content1
			// 3. User expands:
			//    - initContent creates a NEW textContainer with currentThinkingValue (latest)
			//    - materializeLazyItem appends ANOTHER container from lazy item with stale content
			//
			// Result: Duplicate thinking containers, one with correct content, one with stale
			const initialContent = createThinkingPart('', 'thinking-1');
			const part = createCollapsedPreviewPart(initialContent);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Step 1: New thinking section arrives while collapsed
			const thinkingContent1 = createThinkingPart('**Starting analysis**', 'thinking-2');
			part.setupThinkingContainer(thinkingContent1);

			// Step 2: Streaming continues - more content arrives via updateThinking
			const thinkingContent2 = createThinkingPart('**Starting analysis** Looking at the code structure...', 'thinking-2');
			part.updateThinking(thinkingContent2);

			// Step 3: Even more streaming content
			const thinkingContent3 = createThinkingPart('**Starting analysis** Looking at the code structure... Found the issue in the parser module.', 'thinking-2');
			part.updateThinking(thinkingContent3);

			// Now expand to trigger lazy rendering
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Get the rendered content
			const wrapper = part.domNode.querySelector('.chat-used-context-list');
			assert.ok(wrapper, 'Should have wrapper after expanding');

			// Get ALL thinking items - the bug creates duplicate containers
			const thinkingItems = wrapper!.querySelectorAll('.chat-thinking-item.markdown-content');

			// BUG: There should only be ONE thinking item, but the bug causes TWO:
			// 1. One from initContent with correct current content
			// 2. One from materializeLazyItem with stale content
			assert.strictEqual(thinkingItems.length, 1,
				`BUG: Should have exactly 1 thinking item, but got ${thinkingItems.length}. ` +
				`materializeLazyItem creates a duplicate container from the lazy item. ` +
				`Items: ${Array.from(thinkingItems).map(i => `"${i.textContent}"`).join(', ')}`);

			// Also verify the single item has the latest content
			if (thinkingItems.length === 1) {
				const renderedText = thinkingItems[0].textContent || '';
				assert.ok(
					renderedText.includes('Found the issue in the parser module'),
					`Content should show latest streaming update. Got: "${renderedText}"`
				);
			}
		});

		test('lazy thinking items should work without streaming updates after setupThinkingContainer', () => {
			// Edge case: setupThinkingContainer is called but no subsequent updateThinking arrives
			// In this case, the lazy item's content should be used when materializing
			const initialContent = createThinkingPart('', 'thinking-1');
			const part = createCollapsedPreviewPart(initialContent);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Only call setupThinkingContainer, no subsequent updateThinking
			const thinkingContent = createThinkingPart('**Analyzing files**', 'thinking-2');
			part.setupThinkingContainer(thinkingContent);

			// Expand to trigger lazy rendering
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			// Get the rendered content
			const wrapper = part.domNode.querySelector('.chat-used-context-list');
			assert.ok(wrapper, 'Should have wrapper after expanding');

			const thinkingItems = wrapper!.querySelectorAll('.chat-thinking-item.markdown-content');
			assert.strictEqual(thinkingItems.length, 1, 'Should have exactly 1 thinking item');

			// The content should be the one from setupThinkingContainer
			const renderedText = thinkingItems[0].textContent || '';
			assert.ok(
				renderedText.includes('Analyzing files'),
				`Content should show setupThinkingContainer content. Got: "${renderedText}"`
			);
		});
	});

	suite('State management', () => {
		test('markAsInactive should update isActive state', () => {
			const content = createThinkingPart('**Active thinking**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			assert.strictEqual(part.getIsActive(), true, 'Should start as active');

			part.markAsInactive();

			assert.strictEqual(part.getIsActive(), false, 'Should be inactive after markAsInactive');
		});

		test('dispose should set isActive to false', () => {
			const content = createThinkingPart('**Active thinking**');
			const context = createMockRenderContext(false);

			const part = instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			);

			assert.strictEqual(part.getIsActive(), true, 'Should start as active');

			part.dispose();

			assert.strictEqual(part.getIsActive(), false, 'Should be inactive after dispose');
		});

		test('collapseContent should collapse the part', () => {
			const content = createThinkingPart('**Content**\nSome detailed reasoning that differs from the title');
			const context = createReadOnlyRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Should be expanded initially
			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), false);

			part.collapseContent();

			assert.strictEqual(part.domNode.classList.contains('chat-used-context-collapsed'), true,
				'Should be collapsed after collapseContent');
		});

		test('finalizeTitleIfDefault should update button icon to check', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.finalizeTitleIfDefault();

			// The button should now show a check icon
			const iconElement = part.domNode.querySelector('.codicon-check-compact');
			assert.ok(iconElement, 'Should have check icon after finalization');
			assert.ok(part.domNode.classList.contains('chat-collapsible-content-animated'), 'Should enable content animation after finalization');
		});

		test('finalizeTitleIfDefault reuses and persists a single extracted heading', () => {
			const content = createThinkingPart('**Reviewed renderer state**\nChecked completed response rendering');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.finalizeTitleIfDefault();

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.deepStrictEqual({
				generatedTitle: content.generatedTitle,
				label: button.textContent,
				ariaLabel: button.ariaLabel,
			}, {
				generatedTitle: 'Reviewed renderer state',
				label: 'Reviewed renderer state',
				ariaLabel: 'Reviewed renderer state',
			});
		});

		test('finalizeTitleIfDefault reuses restored terminal summaries without a request', () => {
			const content = createThinkingPart('');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const terminalTool: IChatToolInvocationSerialized = {
				kind: 'toolInvocationSerialized',
				toolId: 'run_in_terminal',
				toolCallId: 'terminal-call-1',
				invocationMessage: 'Running npm test',
				originMessage: undefined,
				pastTenseMessage: undefined,
				presentation: undefined,
				isConfirmed: { type: 0 },
				isComplete: true,
				source: ToolDataSource.Internal,
				generatedTitle: 'Ran npm test',
				isAttachedToThinking: false,
				toolSpecificData: {
					kind: 'terminal',
					commandLine: { original: 'npm test' },
					language: 'shellscript',
				}
			};

			part.appendItem(() => ({ domNode: $('div.test-terminal-tool') }), terminalTool.toolId, terminalTool);
			part.finalizeTitleIfDefault();

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.deepStrictEqual({
				contentGeneratedTitle: content.generatedTitle,
				toolGeneratedTitle: terminalTool.generatedTitle,
				label: button.textContent,
				ariaLabel: button.ariaLabel,
			}, {
				contentGeneratedTitle: 'Ran npm test',
				toolGeneratedTitle: 'Ran npm test',
				label: 'Ran npm test',
				ariaLabel: 'Ran npm test',
			});
		});

		test('finalizeTitleIfDefault defers cached reasoning titles without viewport registration', () => {
			const context = createMockRenderContext(true);
			const thinkingId = 'reasoning-part-1';

			// Seed the persisted title cache as if a previous session render had
			// generated and stored a header for this reasoning-only block.
			const storageService = instantiationService.get(IStorageService);
			const cacheKey = `${chatSessionResourceToId(context.element.sessionResource)}:${thinkingId}`;
			storageService.store(
				'chat.thinkingTitleCache',
				JSON.stringify({ [cacheKey]: { title: 'Analyzed authentication flow', storedAt: Date.now() } }),
				StorageScope.PROFILE,
				StorageTarget.MACHINE
			);

			const content = createThinkingPart('', thinkingId);
			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.finalizeTitleIfDefault();

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.deepStrictEqual({
				generatedTitle: content.generatedTitle,
				label: button.textContent,
				ariaLabel: button.ariaLabel,
			}, {
				generatedTitle: undefined,
				label: 'Finished thinking',
				ariaLabel: 'Finished thinking',
			});
		});
	});

	suite('hasSameContent', () => {
		test('should return true for tool invocations', () => {
			const content = createThinkingPart('**Working**', 'id-1');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const toolInvocation = {
				kind: 'toolInvocation' as const,
				toolId: 'test-tool',
				invocationMessage: 'Testing',
				resultDetails: [],
				isConfirmed: undefined,
				pastTenseMessage: undefined,
				isComplete: true,
				isCanceled: false
			} as unknown as IChatRendererContent;

			const result = part.hasSameContent(toolInvocation, [], context.element);
			assert.strictEqual(result, true, 'Should accept tool invocations as same content');
		});

		for (const isComplete of [false, true]) {
			for (const serialized of [false, true]) {
				test(`should replace thinking when a tool becomes a parent subagent (complete=${isComplete}, serialized=${serialized})`, () => {
					const content = createThinkingPart('**Working**', 'id-1');
					const context = createMockRenderContext(isComplete);
					const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);
					const invocation = new ChatToolInvocation(
						{ toolSpecificData: { kind: 'subagent' } },
						{ id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal },
						'launch', undefined, { mode: 'background' },
					);

					assert.strictEqual(part.hasSameContent(serialized ? invocation.toJSON() : invocation, [], context.element), false);
				});
			}

			test(`should preserve thinking for ordinary and nested tools (complete=${isComplete})`, () => {
				const context = createMockRenderContext(isComplete);
				const part = createThinkingContentPart(createThinkingPart('**Working**', 'id-1'), context, mockMarkdownRenderer, false);
				const toolData = { id: 'task', displayName: 'Task', modelDescription: 'Delegate work', source: ToolDataSource.Internal };
				const ordinary = new ChatToolInvocation(undefined, toolData, 'ordinary', undefined, {});
				const nested = new ChatToolInvocation({ toolSpecificData: { kind: 'subagent' } }, toolData, 'nested', 'parent', {});

				assert.deepStrictEqual(
					[ordinary, ordinary.toJSON(), nested, nested.toJSON()].map(invocation => part.hasSameContent(invocation, [], context.element)),
					[true, true, true, true],
				);
			});
		}

		test('should return true for markdown content', () => {
			const content = createThinkingPart('**Working**', 'id-1');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const markdownContent = {
				kind: 'markdownContent' as const,
				content: { value: 'test' }
			} as unknown as IChatRendererContent;

			const result = part.hasSameContent(markdownContent, [], context.element);
			assert.strictEqual(result, true, 'Should accept markdown content as same content');
		});

		test('should return false for different thinking part with same id', () => {
			const content = createThinkingPart('**Working**', 'id-1');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const otherThinking: IChatRendererContent = createThinkingPart('**Different**', 'id-1');

			// When the id is the same, hasSameContent returns true (other.id !== this.id is false)
			const result = part.hasSameContent(otherThinking, [], context.element);
			assert.strictEqual(result, false, 'Should return false for thinking part with same id');
		});

		test('should return true for thinking part with different id', () => {
			const content = createThinkingPart('**Working**', 'id-1');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const otherThinking: IChatRendererContent = createThinkingPart('**Different**', 'id-2');

			const result = part.hasSameContent(otherThinking, [], context.element);
			assert.strictEqual(result, true, 'Should return true for thinking part with different id');
		});
	});

	suite('DOM structure', () => {
		test('should have proper aria-expanded attribute', () => {
			const content = createThinkingPart('**Content**\nSome detailed reasoning that differs from the title');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.ok(button, 'Button should exist');
			assert.strictEqual(button.getAttribute('aria-expanded'), 'false', 'Should have aria-expanded="false" when collapsed');

			// Expand
			button.click();

			assert.strictEqual(button.getAttribute('aria-expanded'), 'true', 'Should have aria-expanded="true" when expanded');
		});

		test('should show loading spinner while streaming', () => {
			const content = createThinkingPart('**Streaming content**');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Should have circle-filled icon (not loading spinner) while streaming
			const circleIcon = part.domNode.querySelector('.codicon-circle-filled-compact');
			assert.ok(circleIcon, 'Should have circle-filled icon while streaming');
		});

		function createMockStreamingToolInvocation(toolId: string, invocationMessage: string, toolCallId: string): IChatToolInvocation {
			return {
				kind: 'toolInvocation',
				toolId,
				toolCallId,
				invocationMessage,
				originMessage: undefined,
				pastTenseMessage: undefined,
				presentation: undefined,
				source: ToolDataSource.Internal,
				isAttachedToThinking: false,
				generatedTitle: undefined,
				state: observableValue('state', {
					type: IChatToolInvocation.StateKind.Streaming,
					partialInput: observableValue('partialInput', undefined),
					streamingMessage: observableValue('streamingMessage', undefined),
				}),
				toolSpecificDataKind: observableValue('test', undefined),
				toJSON: () => ({} as IChatToolInvocationSerialized),
			} as IChatToolInvocation;
		}

		function createMockExecutingToolInvocation(
			toolId: string,
			invocationMessage: string | IMarkdownString,
			toolCallId: string,
			progress = observableValue<{ message?: string | IMarkdownString; progress: number | undefined }>('progress', { progress: 0 }),
		): IChatToolInvocation {
			return {
				kind: 'toolInvocation',
				toolId,
				toolCallId,
				invocationMessage,
				originMessage: undefined,
				pastTenseMessage: undefined,
				presentation: undefined,
				source: ToolDataSource.Internal,
				isAttachedToThinking: false,
				generatedTitle: undefined,
				state: observableValue('state', {
					type: IChatToolInvocation.StateKind.Executing,
					confirmed: { type: 0 },
					progress,
					parameters: {},
					confirmationMessages: undefined,
				}),
				toolSpecificDataKind: observableValue('test', undefined),
				toJSON: () => ({} as IChatToolInvocationSerialized),
			} as IChatToolInvocation;
		}

		function createMockSerializedImageToolInvocation(toolId: string, invocationMessage: string, toolCallId: string): IChatToolInvocationSerialized {
			return {
				kind: 'toolInvocationSerialized',
				toolId,
				toolCallId,
				invocationMessage,
				originMessage: undefined,
				pastTenseMessage: undefined,
				presentation: undefined,
				resultDetails: {
					output: {
						type: 'data',
						mimeType: 'image/png',
						base64Data: 'AQID'
					}
				},
				isConfirmed: { type: 0 },
				isComplete: true,
				source: ToolDataSource.Internal,
				generatedTitle: undefined,
				isAttachedToThinking: false,
			};
		}

		test('reuses identical tool titles without reparsing markdown and restores detail after expansion', () => {
			const renderer = sinon.spy(mockMarkdownRenderer, 'render');
			const part = createCollapsedPreviewPart(createThinkingPart(''));
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			const append = (index: number) => {
				const tool = createMockExecutingToolInvocation('read_file', new MarkdownString('Reading **file**'), `read-${index}`);
				part.appendItem(() => ({ domNode: $('div', undefined, 'Tool content') }), tool.toolId, tool);
			};
			append(0);
			const detail = part.domNode.querySelector('.chat-thinking-title-detail');
			for (let index = 1; index < 20; index++) {
				append(index);
			}
			const repeated = {
				renderCalls: renderer.callCount,
				sameDetail: part.domNode.querySelector('.chat-thinking-title-detail') === detail,
			};
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button')!;
			button.click();
			const detailRemoved = !part.domNode.querySelector('.chat-thinking-title-detail');
			button.click();
			assert.deepStrictEqual({
				repeated, detailRemoved,
				restoredTitle: part.domNode.querySelector('.chat-thinking-title-detail')?.textContent,
				renderCalls: renderer.callCount,
				ariaExpanded: button.ariaExpanded,
			}, {
				repeated: { renderCalls: 1, sameDetail: true },
				detailRemoved: true,
				restoredTitle: 'Reading **file**',
				renderCalls: 2,
				ariaExpanded: 'false',
			});
		});

		test('invalidates reused titles when markdown rendering metadata or mutable input changes', () => {
			const renderer = sinon.spy(mockMarkdownRenderer, 'render');
			const part = createCollapsedPreviewPart(createThinkingPart(''));
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));
			const title = new MarkdownString('Reading **file**');
			const renderCounts: number[] = [];
			let index = 0;
			const append = () => {
				const tool = createMockExecutingToolInvocation('read_file', title, `read-${index++}`);
				part.appendItem(() => ({ domNode: $('div', undefined, 'Tool content') }), tool.toolId, tool);
				renderCounts.push(renderer.callCount);
			};
			append();
			append();
			title.value = 'Reading **another file**';
			append();
			title.supportHtml = true;
			append();
			title.supportThemeIcons = true;
			append();
			title.baseUri = URI.file('/workspace/');
			append();
			title.uris = { reference: URI.file('/workspace/first.ts') };
			append();
			title.uris.reference = URI.file('/workspace/second.ts');
			append();
			const enabledCommands = ['first'];
			title.isTrusted = { enabledCommands };
			append();
			enabledCommands.push('second');
			append();
			append();
			assert.deepStrictEqual(renderCounts, [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9]);
		});

		test('finalizeTitleIfDefault should promote a single tool out of thinking even when it is not complete', () => {
			const content = createThinkingPart('');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			(part.domNode.querySelector('.monaco-button') as HTMLElement)?.click();

			const originalParent = $('div.original-parent');
			mainWindow.document.body.appendChild(originalParent);
			disposables.add(toDisposable(() => originalParent.remove()));

			const executingTool = createMockExecutingToolInvocation('copilot_readFile', 'Reading file', 'call-1');
			assert.strictEqual(IChatToolInvocation.isComplete(executingTool), false, 'precondition: tool is not complete');

			const toolDom = $('div.chat-tool-invocation-part');
			const toolHeader = $('div.tool-header');
			toolHeader.textContent = 'Reading file';
			const toolBody = $('div.tool-body');
			toolBody.textContent = 'AGENTS.md';
			toolDom.append(toolHeader, toolBody);
			part.appendItem(() => ({ domNode: toolDom }), executingTool.toolId, executingTool, originalParent);

			const usedContextList = part.domNode.querySelector('.chat-used-context-list');
			const thinkingWrapper = toolDom.parentElement;
			const thinkingItemCountBeforeFinalize = usedContextList?.childElementCount;
			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				thinkingItemCountBeforeFinalize,
				thinkingItemCountAfterFinalize: usedContextList?.childElementCount,
				toolChildCount: toolDom.childElementCount,
				toolParent: toolDom.parentElement === originalParent,
				thinkingWrapperRemoved: !thinkingWrapper?.parentElement,
				isAttachedToThinking: executingTool.isAttachedToThinking,
			}, {
				thinkingItemCountBeforeFinalize: 2,
				thinkingItemCountAfterFinalize: 0,
				toolChildCount: 2,
				toolParent: true,
				thinkingWrapperRemoved: true,
				isAttachedToThinking: false,
			});
		});

		test('Folded mode keeps a single tool wrapped in its accordion on finalizeTitleIfDefault', () => {
			const content = createThinkingPart('');
			const context = {
				...createMockRenderContext(false),
				suppressProgressShimmer: true,
				progressPolicy: getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Folded, ThinkingDisplayMode.Collapsed),
			};

			const part = disposables.add(instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			));

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const originalParent = $('div.original-parent');
			mainWindow.document.body.appendChild(originalParent);
			disposables.add(toDisposable(() => originalParent.remove()));

			const executingTool = createMockExecutingToolInvocation('copilot_readFile', 'Reading file', 'call-1');
			const toolDom = $('div.chat-tool-invocation-part');
			toolDom.textContent = 'Reading file';
			part.appendItem(() => ({ domNode: toolDom }), executingTool.toolId, executingTool, originalParent);
			executingTool.isAttachedToThinking = true;

			part.finalizeTitleIfDefault();

			assert.notStrictEqual(toolDom.parentElement, originalParent, 'Folded mode should not unwrap single tool to originalParent');
			assert.strictEqual(originalParent.childElementCount, 0, 'originalParent should remain empty when Folded keeps single tool wrapped');
			assert.strictEqual(part.domNode.isConnected, true, 'Folded accordion should remain connected');
			assert.strictEqual(executingTool.isAttachedToThinking, true, 'Single tool should remain attached to Folded accordion');
			assert.strictEqual(part.expanded.get(), false, 'Folded accordion should remain collapsed');
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok((button?.textContent?.trim().length ?? 0) > 0, 'Folded accordion should keep a non-empty header');
		});

		test('finalizeTitleIfDefault should promote a lazy single tool without its thinking icon', () => {
			const content = createThinkingPart('');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const originalParent = $('div.original-parent');
			mainWindow.document.body.appendChild(originalParent);
			disposables.add(toDisposable(() => originalParent.remove()));

			const executingTool = createMockExecutingToolInvocation('copilot_readFile', 'Reading file', 'call-1');
			const toolDom = $('div.chat-tool-invocation-part');
			toolDom.textContent = 'Reading file';
			part.appendItem(() => ({ domNode: toolDom }), executingTool.toolId, executingTool, originalParent);

			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				toolParent: toolDom.parentElement === originalParent,
				topLevelChildCount: originalParent.childElementCount,
				topLevelChild: originalParent.firstElementChild === toolDom,
				isAttachedToThinking: executingTool.isAttachedToThinking,
			}, {
				toolParent: true,
				topLevelChildCount: 1,
				topLevelChild: true,
				isAttachedToThinking: false,
			});
		});

		test('finalizeTitleIfDefault should keep a related item inside the preceding tool invocation part', () => {
			const content = createThinkingPart('');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const originalParent = $('div.original-parent');
			const toolInvocationPart = $('div.chat-tool-invocation-part');
			originalParent.append(toolInvocationPart, part.domNode);
			mainWindow.document.body.appendChild(originalParent);
			disposables.add(toDisposable(() => originalParent.remove()));

			(part.domNode.querySelector('.monaco-button') as HTMLElement)?.click();

			const editPill = $('div.chat-codeblock-pill-container');
			editPill.textContent = 'Edited AGENTS.md';
			const markdown: IChatMarkdownContent = { kind: 'markdownContent', content: { value: '' } };
			part.appendItem(() => ({ domNode: editPill }), 'edit-pill', markdown, originalParent);

			const thinkingWrapper = editPill.parentElement;
			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				editPillParent: editPill.parentElement === toolInvocationPart,
				thinkingWrapperRemoved: !thinkingWrapper?.parentElement,
			}, {
				editPillParent: true,
				thinkingWrapperRemoved: true,
			});
		});

		test('finalizeTitleIfDefault should promote an external edit beside a hidden tool invocation', () => {
			const content = createThinkingPart('');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const originalParent = $('div.original-parent');
			const hiddenToolInvocationPart = $('div.chat-tool-invocation-part');
			hiddenToolInvocationPart.style.display = 'none';
			originalParent.append(hiddenToolInvocationPart, part.domNode);
			mainWindow.document.body.appendChild(originalParent);
			disposables.add(toDisposable(() => originalParent.remove()));

			(part.domNode.querySelector('.monaco-button') as HTMLElement)?.click();

			const editPill = $('div.chat-codeblock-pill-container');
			editPill.textContent = 'Edited package.json';
			const externalEdit: IChatExternalEdit = {
				kind: 'externalEdit',
				uri: URI.file('/workspace/package.json'),
				editKind: 'edit',
			};
			part.appendItem(() => ({ domNode: editPill }), 'external-edit', externalEdit, originalParent);

			const thinkingWrapper = editPill.parentElement;
			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				editPillParent: editPill.parentElement === originalParent,
				hiddenToolChildCount: hiddenToolInvocationPart.childElementCount,
				thinkingWrapperRemoved: !thinkingWrapper?.parentElement,
			}, {
				editPillParent: true,
				hiddenToolChildCount: 0,
				thinkingWrapperRemoved: true,
			});
		});

		test('finalizeTitleIfDefault should use the original parent when finding a preceding tool invocation part', () => {
			const content = createThinkingPart('');
			const context = createMockRenderContext(false);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, false);

			const originalParent = $('div.original-parent');
			const originalToolInvocationPart = $('div.chat-tool-invocation-part');
			originalParent.append(originalToolInvocationPart, part.domNode);
			mainWindow.document.body.appendChild(originalParent);
			disposables.add(toDisposable(() => originalParent.remove()));

			(part.domNode.querySelector('.monaco-button') as HTMLElement)?.click();

			const editPill = $('div.chat-codeblock-pill-container');
			editPill.textContent = 'Edited AGENTS.md';
			const markdown: IChatMarkdownContent = { kind: 'markdownContent', content: { value: '' } };
			part.appendItem(() => ({ domNode: editPill }), 'edit-pill', markdown, originalParent);

			const unrelatedParent = $('div.unrelated-parent');
			const unrelatedToolInvocationPart = $('div.chat-tool-invocation-part');
			unrelatedParent.append(unrelatedToolInvocationPart, part.domNode);
			mainWindow.document.body.appendChild(unrelatedParent);
			disposables.add(toDisposable(() => unrelatedParent.remove()));

			part.finalizeTitleIfDefault();

			assert.deepStrictEqual({
				editPillParentIsOriginalTool: editPill.parentElement === originalToolInvocationPart,
				unrelatedToolChildCount: unrelatedToolInvocationPart.childElementCount,
			}, {
				editPillParentIsOriginalTool: true,
				unrelatedToolChildCount: 0,
			});
		});

		test('should show "Editing files" for streaming edit tools instead of generic display name', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const streamingReplaceTool = createMockStreamingToolInvocation(
				'copilot_replaceString', 'Replace String in File', 'call-1'
			);

			part.appendItem(() => {
				const div = $('div.test-item');
				div.textContent = 'Replace tool';
				return { domNode: div };
			}, streamingReplaceTool.toolId, streamingReplaceTool);

			// The title should show "Editing files" instead of "Replace String in File"
			const button = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.ok(button, 'Should have collapse button');
			const labelText = button.querySelector('.icon-label')?.textContent ?? button.textContent ?? '';
			assert.ok(labelText.includes('Editing files'), `Title should contain "Editing files" but got "${labelText}"`);
		});

		test('should show original message for non-edit streaming tools', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const streamingReadTool = createMockStreamingToolInvocation(
				'copilot_readFile', 'Reading file.ts', 'call-2'
			);

			part.appendItem(() => {
				const div = $('div.test-item');
				div.textContent = 'Read tool';
				return { domNode: div };
			}, streamingReadTool.toolId, streamingReadTool);

			const button = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.ok(button, 'Should have collapse button');
			const labelText = button.querySelector('.icon-label')?.textContent ?? button.textContent ?? '';
			assert.ok(labelText.includes('Reading file.ts'), `Title should contain "Reading file.ts" but got "${labelText}"`);
		});

		test('should show original message for non-streaming edit tools', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			// Non-streaming (executing) edit tool should show its invocation message
			const executingReplaceTool = createMockExecutingToolInvocation(
				'copilot_replaceString', 'Replacing 5 lines in file.ts', 'call-3'
			);

			part.appendItem(() => {
				const div = $('div.test-item');
				div.textContent = 'Replace tool';
				return { domNode: div };
			}, executingReplaceTool.toolId, executingReplaceTool);

			const button = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.ok(button, 'Should have collapse button');
			const labelText = button.querySelector('.icon-label')?.textContent ?? button.textContent ?? '';
			assert.ok(labelText.includes('Replacing 5 lines in file.ts'), `Title should contain "Replacing 5 lines in file.ts" but got "${labelText}"`);
		});

		test('should preserve markdown file pills in the thinking header', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options) => renderMarkdown(markdown, options),
			};
			const part = createCollapsedPreviewPart(createThinkingPart('**Working**'), markdownRenderer);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const title = 'Edit [](claudeAgent.ts)';
			const progress = observableValue<{ message?: string | IMarkdownString; progress: number | undefined }>('progress', { progress: 0 });
			const editTool = createMockExecutingToolInvocation('edit', title, 'call-markdown', progress);
			part.appendItem(() => ({ domNode: $('div.test-item') }), editTool.toolId, editTool);

			const button = part.domNode.querySelector<HTMLElement>('.chat-used-context-label .monaco-button');
			const header = part.domNode.querySelector<HTMLElement>('.chat-used-context-label');
			const initialPill = header?.querySelector<HTMLElement>('.chat-inline-anchor-widget .icon-label');
			const invocationMessage = new MarkdownString(title);
			invocationMessage.baseUri = URI.file('/workspace/');
			progress.set({ message: invocationMessage, progress: undefined }, undefined);

			const updatedPill = header?.querySelector<HTMLElement>('.chat-inline-anchor-widget .icon-label');
			button?.click();
			button?.click();
			const restoredPill = header?.querySelector<HTMLElement>('.chat-inline-anchor-widget .icon-label');

			assert.deepStrictEqual({
				initialPill: initialPill?.textContent,
				updatedPill: updatedPill?.textContent,
				pillInsideCollapseButton: !!updatedPill?.closest('.monaco-button'),
				restoredPill: restoredPill?.textContent,
				ariaLabel: button?.ariaLabel,
			}, {
				initialPill: undefined,
				updatedPill: 'claudeAgent.ts',
				pillInsideCollapseButton: false,
				restoredPill: 'claudeAgent.ts',
				ariaLabel: 'Working: Edit claudeAgent.ts',
			});
		});

		test('should keep original message for create_file tool even when streaming', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const streamingCreateTool = createMockStreamingToolInvocation(
				'copilot_createFile', 'Creating newFile.ts', 'call-4'
			);

			part.appendItem(() => {
				const div = $('div.test-item');
				div.textContent = 'Create tool';
				return { domNode: div };
			}, streamingCreateTool.toolId, streamingCreateTool);

			const button = part.domNode.querySelector('.chat-used-context-label .monaco-button');
			assert.ok(button, 'Should have collapse button');
			const labelText = button.querySelector('.icon-label')?.textContent ?? button.textContent ?? '';
			assert.ok(labelText.includes('Creating newFile.ts'), `Title should contain "Creating newFile.ts" but got "${labelText}"`);
		});

		test('should show external resources for serialized image tools when initially collapsed and hide them when expanded', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const serializedImageTool = createMockSerializedImageToolInvocation(
				'chat_screenshot', 'Captured screenshot', 'image-call-1'
			);

			part.appendItem(() => {
				const div = $('div.test-item');
				div.textContent = 'Image tool';
				return { domNode: div };
			}, serializedImageTool.toolId, serializedImageTool);

			const externalResources = part.domNode.querySelector('.chat-thinking-external-resources') as HTMLElement;
			assert.ok(externalResources, 'Should render external resources container');
			assert.notStrictEqual(externalResources.style.display, 'none', 'Should show external resources while initially collapsed');

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.ok(button, 'Should have expand button');
			button.click();

			assert.strictEqual(externalResources.style.display, 'none', 'Should hide external resources when expanded');

			button.click();
			assert.notStrictEqual(externalResources.style.display, 'none', 'Should show external resources again after collapsing');
		});

		test('should not show external resources for terminal tools that render their own image pills', () => {
			const content = createThinkingPart('**Working**');
			const part = createCollapsedPreviewPart(content);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const serializedTerminalImageTool: IChatToolInvocationSerialized = {
				...createMockSerializedImageToolInvocation('run_in_terminal', 'Ran command', 'terminal-image-call-1'),
				toolSpecificData: {
					kind: 'terminal',
					commandLine: { original: 'download image' },
					language: 'shellscript',
				},
			};

			part.appendItem(() => ({ domNode: $('div.test-terminal-tool') }), serializedTerminalImageTool.toolId, serializedTerminalImageTool);

			const externalResources = part.domNode.querySelector('.chat-thinking-external-resources') as HTMLElement;
			assert.deepStrictEqual({
				display: externalResources.style.display,
				attachmentCount: externalResources.querySelectorAll('.chat-attached-context-attachment').length,
			}, {
				display: 'none',
				attachmentCount: 0,
			});
		});

		test('offers only its visible reasoning text to the response selection menu', () => {
			const markdownRenderer: IMarkdownRenderer = {
				render: (markdown, options, target) => renderMarkdown(markdown, options, target),
			};
			const part = createCollapsedPreviewPart(createThinkingPart('Checking the `getCodeEditor` path'), markdownRenderer);
			// The response row is what makes its content selectable. Without motion, expanding shows the text at once.
			const row = $('.interactive-item-container.monaco-reduce-motion', undefined, part.domNode);
			mainWindow.document.body.appendChild(row);
			disposables.add(toDisposable(() => row.remove()));
			const button = part.domNode.querySelector<HTMLElement>('.monaco-button')!;
			button.click();
			const tool = createMockExecutingToolInvocation('read_file', 'Reading file', 'read-1');
			part.appendItem(() => ({ domNode: $('div', undefined, 'Tool content') }), tool.toolId, tool);

			const response = upcastPartial<IChatResponseViewModel>({ setVote: () => undefined });
			const selection = mainWindow.getSelection()!;
			disposables.add(toDisposable(() => selection.removeAllRanges()));
			const selectedText = (selector: string) => {
				selection.selectAllChildren(part.domNode.querySelector(selector)!);
				return resolveResponseSelection({ domNode: row, getElementFromNode: () => response })?.text;
			};

			const expanded = {
				reasoning: selectedText('.chat-thinking-item.markdown-content'),
				tool: selectedText('.chat-thinking-tool-wrapper'),
				title: selectedText('.chat-used-context-label'),
			};
			button.click();
			assert.deepStrictEqual({
				expanded,
				collapsedReasoning: selectedText('.chat-thinking-item.markdown-content'),
			}, {
				expanded: {
					reasoning: 'Checking the getCodeEditor path',
					tool: undefined,
					title: undefined,
				},
				collapsedReasoning: undefined,
			});
		});
	});

	suite('Diff aggregation in thinking header', () => {
		test('should show diff stats in finalized title when onDidChangeDiff fires', () => {
			const content = createThinkingPart('**Editing files**');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const diffEmitter = store.add(new Emitter<IChatContentPartDiffData>());

			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill') }),
				'edit-part-1',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter.event, diffData: undefined }
			);

			part.finalizeTitleIfDefault();

			// Fire diff event
			diffEmitter.fire(createDiffData(10, 3));

			const addedEl = part.domNode.querySelector('.label-added');
			const removedEl = part.domNode.querySelector('.label-removed');
			const label = part.domNode.querySelector('.chat-used-context-label');
			const titleButton = label?.querySelector<HTMLElement>('.monaco-icon-button');
			const chevron = label?.querySelector<HTMLElement>('.chat-collapsible-hover-chevron');
			const initialExpanded = titleButton?.ariaExpanded;
			chevron?.click();
			assert.deepStrictEqual({
				added: addedEl?.textContent,
				removed: removedEl?.textContent,
				headerHasDiff: label?.classList.contains('chat-thinking-title-with-diff'),
				childClasses: [...label!.children].map(child => child.className),
				initialExpanded,
				expandedAfterChevronClick: titleButton?.ariaExpanded,
			}, {
				added: '+10',
				removed: '-3',
				headerHasDiff: true,
				childClasses: [
					'monaco-button monaco-icon-button monaco-text-button',
					'monaco-button chat-thinking-title-diff',
					'chat-collapsible-hover-chevron codicon codicon-chevron-right-compact expanded',
				],
				initialExpanded: 'false',
				expandedAfterChevronClick: 'true',
			});
		});

		test('should aggregate diffs from multiple edit parts', () => {
			const content = createThinkingPart('**Editing files**');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const diffEmitter1 = store.add(new Emitter<IChatContentPartDiffData>());
			const diffEmitter2 = store.add(new Emitter<IChatContentPartDiffData>());

			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill-1') }),
				'edit-part-1',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter1.event, diffData: undefined }
			);

			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill-2') }),
				'edit-part-2',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter2.event, diffData: undefined }
			);

			part.finalizeTitleIfDefault();

			diffEmitter1.fire(createDiffData(5, 2, 'first.ts'));
			diffEmitter2.fire(createDiffData(8, 1, 'second.ts'));

			const addedEl = part.domNode.querySelector('.label-added');
			const removedEl = part.domNode.querySelector('.label-removed');
			assert.strictEqual(addedEl?.textContent, '+13');
			assert.strictEqual(removedEl?.textContent, '-3');
		});

		test('should not show diff stats when diff parts exist but have no changes', () => {
			const content = createThinkingPart('**Editing files**');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const diffEmitter = store.add(new Emitter<IChatContentPartDiffData>());

			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill') }),
				'edit-part-1',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter.event, diffData: undefined }
			);

			part.finalizeTitleIfDefault();
			diffEmitter.fire(createDiffData(0, 0));

			const addedEl = part.domNode.querySelector('.label-added');
			const removedEl = part.domNode.querySelector('.label-removed');
			assert.strictEqual(addedEl, null);
			assert.strictEqual(removedEl, null);
		});

		test('should include diff stats in aria-label', () => {
			const content = createThinkingPart('**Editing files**');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const diffEmitter = store.add(new Emitter<IChatContentPartDiffData>());

			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill') }),
				'edit-part-1',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter.event, diffData: undefined }
			);

			part.finalizeTitleIfDefault();
			diffEmitter.fire(createDiffData(7, 2));

			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			assert.ok(button?.ariaLabel?.includes('7'), 'aria-label should include added count');
			assert.ok(button?.ariaLabel?.includes('2'), 'aria-label should include removed count');
		});

		test('should not show diff stats when no diff events fired', () => {
			const content = createThinkingPart('**Analyzing code**');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			part.finalizeTitleIfDefault();

			const diffContainer = part.domNode.querySelector('.chat-thinking-title-diff');
			assert.strictEqual(diffContainer, null, 'Should not render diff container when no diffs exist');
		});

		test('opens consecutive edits of a file as one interval and unrelated edits separately', () => {
			let opened: unknown;
			instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
				override async openEditor(...args: unknown[]): Promise<undefined> {
					opened = args[0];
					return undefined;
				}
			}());

			const part = createThinkingContentPart(createThinkingPart('**Editing files**'), createMockRenderContext(true), mockMarkdownRenderer, true);
			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const firstAppEdit = store.add(new Emitter<IChatContentPartDiffData>());
			const utilEdit = store.add(new Emitter<IChatContentPartDiffData>());
			const lastAppEdit = store.add(new Emitter<IChatContentPartDiffData>());
			part.appendItem(() => ({ domNode: $('div') }), 'app-edit-1', undefined, undefined, { onDidChangeDiff: firstAppEdit.event, diffData: undefined });
			part.appendItem(() => ({ domNode: $('div') }), 'util-edit', undefined, undefined, { onDidChangeDiff: utilEdit.event, diffData: undefined });
			part.appendItem(() => ({ domNode: $('div') }), 'app-edit-2', undefined, undefined, { onDidChangeDiff: lastAppEdit.event, diffData: undefined });
			part.finalizeTitleIfDefault();

			// The later app.ts edit starts from the snapshot the earlier one produced, so they chain even
			// though they arrive out of order; util.ts has a single interval.
			const chained = (added: number, removed: number, before: string, after: string): IChatContentPartDiffData => ({
				added, removed, resources: [{ resource: URI.file('/workspace/app.ts'), originalURI: URI.file(`/snapshots/${before}/app.ts`), modifiedURI: URI.file(`/snapshots/${after}/app.ts`) }],
			});
			lastAppEdit.fire(chained(4, 1, 'b', 'c'));
			utilEdit.fire(createDiffData(2, 3, 'util.ts', 'only'));
			firstAppEdit.fire(chained(5, 0, 'a', 'b'));

			part.domNode.querySelector<HTMLElement>('.chat-thinking-title-diff')?.click();

			assert.ok(isResourceMultiDiffEditorInput(opened));
			assert.deepStrictEqual({
				label: opened.label,
				resources: opened.resources?.map(resource => ({
					original: resource.original.resource?.toString(),
					modified: resource.modified.resource?.toString(),
					goToFileResource: resource.goToFileResource?.toString(),
				})),
			}, {
				label: 'Section File Changes',
				resources: [{
					original: 'file:///snapshots/a/app.ts',
					modified: 'file:///snapshots/c/app.ts',
					goToFileResource: 'file:///workspace/app.ts',
				}, {
					original: 'file:///snapshots/only/before/util.ts',
					modified: 'file:///snapshots/only/after/util.ts',
					goToFileResource: 'file:///workspace/util.ts',
				}],
			});
		});

		test('removeEditPillByPartId cleans up lazy item and diff stats', () => {
			const content = createThinkingPart('**Editing files**');
			const context = createMockRenderContext(true);

			const part = createThinkingContentPart(content, context, mockMarkdownRenderer, true);

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			const diffEmitter1 = store.add(new Emitter<IChatContentPartDiffData>());
			const diffEmitter2 = store.add(new Emitter<IChatContentPartDiffData>());

			// Append two edit pills
			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill-1') }),
				'edit-part-1',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter1.event, diffData: undefined }
			);
			part.appendItem(
				() => ({ domNode: $('div.test-edit-pill-2') }),
				'edit-part-2',
				undefined,
				undefined,
				{ onDidChangeDiff: diffEmitter2.event, diffData: undefined }
			);

			part.finalizeTitleIfDefault();

			// Fire diff events for both
			diffEmitter1.fire(createDiffData(5, 2, 'first.ts'));
			diffEmitter2.fire(createDiffData(8, 1, 'second.ts'));

			// Remove the first edit pill
			part.removeEditPillByPartId('edit-part-1');

			// Aggregated diff should only reflect the second pill now
			const addedEl = part.domNode.querySelector('.label-added');
			const removedEl = part.domNode.querySelector('.label-removed');
			assert.strictEqual(addedEl?.textContent, '+8');
			assert.strictEqual(removedEl?.textContent, '-1');
		});
	});

	suite('eagerDisposable lifecycle', () => {
		test('eagerDisposable is disposed when thinking part is disposed even if factory was never called', () => {
			const content = createThinkingPart('**Working**');
			const context = createReadOnlyRenderContext();

			const part = instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			);
			part.collapseContent();

			mainWindow.document.body.appendChild(part.domNode);

			let disposed = false;
			let factoryCalled = false;
			const eagerDisposable = toDisposable(() => { disposed = true; });
			const factory = () => {
				factoryCalled = true;
				return { domNode: $('div.test-item'), disposable: eagerDisposable };
			};

			// Append while collapsed — factory is NOT called
			part.appendItem(factory, 'test-tool', undefined, undefined, undefined, eagerDisposable);

			assert.strictEqual(disposed, false, 'Should not be disposed yet');

			// Dispose the thinking part without ever expanding
			part.domNode.remove();
			part.dispose();

			assert.deepStrictEqual({ disposed, factoryCalled }, { disposed: true, factoryCalled: false });
		});

		test('eagerDisposable is disposed when thinking part is disposed after factory was called', () => {
			const content = createThinkingPart('**Working**\nSome detailed analysis');
			const context = createReadOnlyRenderContext();

			const part = instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			);
			part.collapseContent();

			mainWindow.document.body.appendChild(part.domNode);

			let disposed = false;
			const eagerDisposable = toDisposable(() => { disposed = true; });
			const factory = () => ({
				domNode: $('div.test-item'),
				disposable: eagerDisposable,
			});

			// Append while collapsed
			part.appendItem(factory, 'test-tool', undefined, undefined, undefined, eagerDisposable);

			// Expand to trigger factory call
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			assert.strictEqual(disposed, false, 'Should not be disposed yet');

			// Dispose
			part.domNode.remove();
			part.dispose();

			assert.strictEqual(disposed, true, 'eagerDisposable should be disposed even after being materialized');
		});

		test('appendItem without eagerDisposable disposes factory result on thinking part disposal', () => {
			const content = createThinkingPart('**Working**\nSome detailed analysis');
			const context = createMockRenderContext(false);

			const part = instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			);

			mainWindow.document.body.appendChild(part.domNode);

			// Expand first so factory is called immediately
			const button = part.domNode.querySelector('.monaco-button') as HTMLElement;
			button?.click();

			let disposed = false;
			const factory = () => ({
				domNode: $('div.test-item'),
				disposable: toDisposable(() => { disposed = true; }),
			});

			part.appendItem(factory, 'test-tool');

			assert.strictEqual(disposed, false, 'Should not be disposed yet');

			part.domNode.remove();
			part.dispose();

			assert.strictEqual(disposed, true, 'Factory disposable should be disposed with thinking part');
		});

		test('Folded mode mounts collapsed, tracks user expansion, and ignores mid-turn auto-collapse', () => {
			const content = createThinkingPart('**Working**\nSome detailed analysis');
			const context = {
				...createMockRenderContext(false),
				suppressProgressShimmer: true,
				progressPolicy: getChatProgressPresentationPolicy(true, ChatProgressVerbosity.Folded, ThinkingDisplayMode.Collapsed),
			};

			const part = disposables.add(instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			));

			mainWindow.document.body.appendChild(part.domNode);
			disposables.add(toDisposable(() => part.domNode.remove()));

			assert.strictEqual(part.expanded.get(), false, 'Folded mode should mount collapsed during active streaming');
			assert.strictEqual(part.isUserExpanded, false, 'Programmatic collapse should not mark user-expanded');

			part.appendItem(() => ({ domNode: $('div.test-item') }), 'tool-1');
			assert.strictEqual(part.expanded.get(), false, 'Appending items should not auto-expand in Folded mode');

			const button = part.domNode.querySelector<HTMLElement>('.monaco-button');
			assert.ok((button?.textContent?.trim().length ?? 0) > 0, 'Collapsed Folded row should display a non-empty header');
			button?.click();
			assert.strictEqual(part.expanded.get(), true, 'Manual click should expand the accordion');
			assert.strictEqual(part.isUserExpanded, true, 'Manual expand should record user-expanded state');

			part.collapseContent();
			part.collapseContentWhenUnfocused();
			assert.strictEqual(part.expanded.get(), true, 'Folded mode should not auto-collapse manually opened item mid-turn');

			button?.click();
			assert.strictEqual(part.expanded.get(), false, 'Manual click should collapse the accordion');
			assert.strictEqual(part.isUserExpanded, false, 'Manual collapse should clear user-expanded state');

			part.finalizeTitleIfDefault();
			assert.strictEqual(part.expanded.get(), false, 'Finalizing title should keep Folded accordion collapsed');
			assert.ok((button?.textContent?.trim().length ?? 0) > 0, 'Finalized Folded row should keep a non-empty header');
			assert.strictEqual(part.domNode.isConnected, true, 'Finalizing a single-item Folded accordion should keep it wrapped in place');

			// Re-opening and rebuilding the part against the same model preserves manual expansion (N1)
			button?.click();
			assert.strictEqual(part.isUserExpanded, true, 'Manual click should re-mark user-expanded');
			const rebuilt = disposables.add(instantiationService.createInstance(
				ChatThinkingContentPart,
				content,
				context,
				mockMarkdownRenderer,
				false
			));
			assert.strictEqual(rebuilt.expanded.get(), true, 'Rebuilt Folded thinking part should remount expanded');
			assert.strictEqual(rebuilt.isUserExpanded, true, 'Rebuilt Folded thinking part should retain isUserExpanded');
		});
	});
});
