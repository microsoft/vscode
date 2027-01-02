/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ConfirmationOptionKind } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IWorkspace, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IChatWidgetService } from '../../../../contrib/chat/browser/chat.js';
import { IChatToolRiskAssessmentService } from '../../../../contrib/chat/browser/tools/chatToolRiskAssessmentService.js';
import { IChatContentPartRenderContext, InlineTextModelCollection } from '../../../../contrib/chat/browser/widget/chatContentParts/chatContentParts.js';
import { IChatMarkdownAnchorService } from '../../../../contrib/chat/browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { ChatToolConfirmationCarouselPart, ToolInvocationPartFactory } from '../../../../contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatToolConfirmationCarouselPart.js';
import { ChatToolInvocationPart } from '../../../../contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatToolInvocationPart.js';
import { IChatConnectorSuggestionData } from '../../../../contrib/chat/common/chatService/chatService.js';
import { ChatToolInvocation } from '../../../../contrib/chat/common/model/chatProgressTypes/chatToolInvocation.js';
import { IChatResponseViewModel } from '../../../../contrib/chat/common/model/chatViewModel.js';
import { IChatTodoListService } from '../../../../contrib/chat/common/tools/chatTodoListService.js';
import { ILanguageModelToolsService, IToolData, ToolDataSource } from '../../../../contrib/chat/common/tools/languageModelToolsService.js';
import { IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { INotebookDocumentService } from '../../../../services/notebook/common/notebookDocumentService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from '../fixtureUtils.js';

import '../../../../contrib/chat/browser/widget/media/chat.css';
import '../../../../contrib/chat/browser/widget/chatContentParts/media/chatConfirmationWidget.css';
import '../../../../contrib/chat/browser/widget/chatContentParts/media/chatToolConfirmationCarousel.css';

const icon = URI.parse(`data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#5e6ad2"/><path d="M9 21.5 21.5 9M9 16l7-7M16 23l7-7" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg>')}`);

interface IConnectorSuggestionFixtureOptions {
	readonly title: string;
	readonly connectLabel?: string;
	readonly connector: Omit<IChatConnectorSuggestionData, 'kind'>;
	readonly width?: number;
}

function createToolInvocation(options: IConnectorSuggestionFixtureOptions): ChatToolInvocation {
	const toolData: IToolData = {
		id: 'vscode_suggestConnector',
		source: ToolDataSource.Internal,
		displayName: 'Suggest Connector',
		modelDescription: 'suggestConnector',
	};
	return new ChatToolInvocation(
		{
			confirmationMessages: {
				title: options.title,
				message: options.connector.reason,
				customOptions: [
					{ id: 'connect', label: options.connectLabel ?? 'Connect', kind: ConfirmationOptionKind.Approve },
					{ id: 'notNow', label: 'Not Now', kind: ConfirmationOptionKind.Deny },
					{ id: 'dontSuggestAgain', label: 'Don\'t Suggest Again', kind: ConfirmationOptionKind.Deny },
				],
			},
			toolSpecificData: { kind: 'connectorSuggestion', ...options.connector },
		},
		toolData,
		'fixture-tool-call',
		undefined,
		undefined,
	);
}

function createMockContext(): IChatContentPartRenderContext {
	const element = new class extends mock<IChatResponseViewModel>() {
		override readonly sessionResource = URI.parse('copilot:/fixture-session');
	}();
	return {
		element,
		inlineTextModels: upcastPartial<InlineTextModelCollection>({}),
		elementIndex: 0,
		container: document.createElement('div'),
		content: [],
		contentIndex: 0,
		editorPool: undefined!,
		codeBlockStartIndex: 0,
		treeStartIndex: 0,
		diffEditorPool: undefined!,
		currentWidth: observableValue('currentWidth', 480),
		onDidChangeVisibility: Event.None,
		inToolConfirmationCarousel: true,
	};
}

/** Renders the suggestion in the confirmation carousel above the chat input, where it appears in product. */
async function renderSuggestion(context: ComponentFixtureContext, options: IConnectorSuggestionFixtureOptions): Promise<void> {
	const { container, disposableStore } = context;
	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: context.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IMarkdownRendererService, MarkdownRendererService);
			reg.defineInstance(IDecorationsService, new class extends mock<IDecorationsService>() { override onDidChangeDecorations = Event.None; }());
			reg.defineInstance(ITextFileService, new class extends mock<ITextFileService>() { override readonly untitled = new class extends mock<ITextFileService['untitled']>() { override readonly onDidChangeLabel = Event.None; }(); }());
			reg.defineInstance(IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() { override onDidChangeWorkspaceFolders = Event.None; override getWorkspace(): IWorkspace { return testIWorkspace({ id: '', folders: [], configuration: undefined }); } }());
			reg.defineInstance(INotebookDocumentService, new class extends mock<INotebookDocumentService>() { }());
			reg.defineInstance(IEditorService, new class extends mock<IEditorService>() { override onDidActiveEditorChange = Event.None; }());
			reg.defineInstance(IChatTodoListService, new class extends mock<IChatTodoListService>() { override setTodos() { } }());
			reg.defineInstance(IChatMarkdownAnchorService, new class extends mock<IChatMarkdownAnchorService>() {
				override register() { return { dispose() { } }; }
			}());
			reg.defineInstance(IChatWidgetService, new class extends mock<IChatWidgetService>() {
				override getWidgetBySessionResource() { return undefined; }
			}());
			reg.defineInstance(IChatToolRiskAssessmentService, new class extends mock<IChatToolRiskAssessmentService>() { }());
			reg.defineInstance(ILanguageModelToolsService, new class extends mock<ILanguageModelToolsService>() {
				override getTool() { return undefined; }
			}());
		},
	});

	const renderContext = createMockContext();
	const toolPartFactory: ToolInvocationPartFactory = (tool, confirmationButtonsHost) => instantiationService.createInstance(
		ChatToolInvocationPart,
		tool,
		{ ...renderContext, confirmationButtonsHost },
		undefined!, // renderer: unused by the connector suggestion confirmation
		undefined!, // listPool: unused by the connector suggestion confirmation
		undefined!, // editorPool: unused by the connector suggestion confirmation
		() => 480,
		undefined,
		0,
	);
	const carousel = disposableStore.add(instantiationService.createInstance(ChatToolConfirmationCarouselPart, toolPartFactory, [createToolInvocation(options)]));

	container.style.width = `${options.width ?? 680}px`;
	container.style.padding = '8px';
	container.classList.add('interactive-session');
	container.style.backgroundColor = 'var(--vscode-sideBar-background, var(--vscode-editor-background))';

	// The carousel CSS keys off `.interactive-session .interactive-input-part > .chat-tool-confirmation-carousel-container`.
	const inputPart = dom.$('.interactive-input-part');
	const carouselContainer = dom.append(inputPart, dom.$('.chat-tool-confirmation-carousel-container'));
	container.appendChild(inputPart);
	carouselContainer.appendChild(carousel.domNode);

	const image = carousel.domNode.querySelector<HTMLImageElement>('.chat-connector-suggestion-icon img');
	if (image) {
		await image.decode();
	}
}

export default defineThemedFixtureGroup({ path: 'chat/' }, {
	WithIcon: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderSuggestion(ctx, {
			title: 'Connect Linear?',
			connector: {
				name: 'githubcopilotlinearmcp',
				displayName: 'Linear',
				description: 'Search, create and update Linear issues, projects and cycles.',
				icon,
				reason: 'I can file this bug in Linear for you.',
			},
		}),
	}),

	FallbackIcon: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderSuggestion(ctx, {
			title: 'Connect Notion?',
			connector: {
				name: 'githubcopilotnotionmcp',
				displayName: 'Notion',
				description: 'Search, read and create pages and databases in your Notion workspace.',
				reason: 'I can save these meeting notes as a page in your Notion workspace.',
			},
		}),
	}),

	Reconnect: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderSuggestion(ctx, {
			title: 'Reconnect Linear?',
			connectLabel: 'Reconnect',
			connector: {
				name: 'githubcopilotlinearmcp',
				displayName: 'Linear',
				description: 'Search, create and update Linear issues, projects and cycles, add comments, change assignees and labels, and link pull requests to the issues they fix.',
				icon,
				reason: 'Your Linear connection needs attention. Reconnect it and I can file this bug, assign it to the owner of the export feature and link it to the failing test.',
			},
		}),
	}),

	Narrow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderSuggestion(ctx, {
			title: 'Connect Linear?',
			width: 360,
			connector: {
				name: 'githubcopilotlinearmcp',
				displayName: 'Linear',
				description: 'Search, create and update Linear issues, projects and cycles.',
				icon,
				reason: 'I can file this bug in Linear for you.',
			},
		}),
	}),
});
