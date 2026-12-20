/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { equals } from '../../../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derivedOpts, IObservable, IReader, observableValue } from '../../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { localize } from '../../../../../../../nls.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IChatToolInvocation, IChatToolInvocationSerialized, isLegacyChatTerminalToolInvocationData, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ChatConfiguration } from '../../../../common/constants.js';
import { IChatRendererContent, isResponseVM } from '../../../../common/model/chatViewModel.js';
import { IChatTodoListService } from '../../../../common/tools/chatTodoListService.js';
import { isToolResultInputOutputDetails, isToolResultOutputDetails, ToolInvocationPresentation } from '../../../../common/tools/languageModelToolsService.js';
import { ChatTreeItem, IChatCodeBlockInfo, IChatWidgetService } from '../../../chat.js';
import { getCompactCodicon } from '../../../chatIcons.js';
import { EditorPool } from '../chatContentCodePools.js';
import { IChatContentPart, IChatContentPartRenderContext } from '../chatContentParts.js';
import { CollapsibleListPool } from '../chatReferencesContentPart.js';
import { ExtensionsInstallConfirmationWidgetSubPart } from './chatExtensionsInstallToolSubPart.js';
import { ChatInputOutputMarkdownProgressPart } from './chatInputOutputMarkdownProgressPart.js';
import { ChatMcpAppSubPart, IMcpAppRenderData } from './chatMcpAppSubPart.js';
import { ChatResultListSubPart } from './chatResultListSubPart.js';
import { ChatAutomationConfiguredResultSubPart } from './chatAutomationConfiguredResultSubPart.js';
import { ChatGeneratedImageResultSubPart, getGeneratedImageResultCount, getGeneratedImageResultSnapshot, getLastGeneratedImageToolCallId } from './chatGeneratedImageResultSubPart.js';
import { ChatImageGenerationToolProgressPart } from './chatImageGenerationProgressPart.js';
import { ChatSessionTargetResultPillSubPart } from './chatSessionTargetResultPillSubPart.js';
import { ChatSimpleToolProgressPart } from './chatSimpleToolProgressPart.js';
import { ChatSandboxPrerequisiteConfirmationSubPart } from './chatSandboxPrerequisiteConfirmationSubPart.js';
import { ChatModifiedFilesConfirmationSubPart } from './chatModifiedFilesConfirmationSubPart.js';
import { ChatAgentFeedbackReviewConfirmationSubPart } from './chatAgentFeedbackReviewConfirmationSubPart.js';
import { ChatConnectorSuggestionConfirmationSubPart } from './chatConnectorSuggestionConfirmationSubPart.js';
import { ChatTerminalToolConfirmationSubPart } from './chatTerminalToolConfirmationSubPart.js';
import { ChatTerminalToolProgressPart } from './chatTerminalToolProgressPart.js';
import { ChatToolAuthenticationSubPart } from './chatToolAuthenticationSubPart.js';
import { ToolConfirmationSubPart } from './chatToolConfirmationSubPart.js';
import { BaseChatToolInvocationSubPart } from './chatToolInvocationSubPart.js';
import { ChatToolOutputSubPart } from './chatToolOutputPart.js';
import { ChatToolPostExecuteConfirmationPart } from './chatToolPostExecuteConfirmationPart.js';
import { ChatToolProgressSubPart } from './chatToolProgressPart.js';
import { ChatToolStreamingSubPart } from './chatToolStreamingSubPart.js';
import { ChatOtherClientToolProgressPart } from './chatOtherClientToolProgressPart.js';
import { createImageGenerationLabel, getImageGenerationBatch, getToolInvocationIcon, hasToolInvocationError, isCarouselToolConfirmation, isImageGenerationToolInProgress, isImageGenerationToolInvocation } from './chatToolPartUtilities.js';

/**
 * Value equality for {@link IMcpAppRenderData}, used so the App's derived
 * render data stays stable across state ticks that don't actually change what
 * the webview renders — otherwise re-reading `state` (to react to in-place
 * `toolSpecificData` mutations) would recreate the webview on every progress
 * update.
 */
function mcpAppRenderDataEquals(a: IMcpAppRenderData | undefined, b: IMcpAppRenderData | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b) {
		return false;
	}
	if (a.kind !== b.kind || a.resourceUri !== b.resourceUri || a.input !== b.input || a.sessionResource.toString() !== b.sessionResource.toString()) {
		return false;
	}
	if (a.kind === 'agentHost' && b.kind === 'agentHost') {
		return a.serverId === b.serverId && a.serverName === b.serverName && a.channel === b.channel && a.connectionAuthority === b.connectionAuthority;
	}
	if (a.kind === 'local' && b.kind === 'local') {
		return a.serverDefinitionId === b.serverDefinitionId && a.collectionId === b.collectionId;
	}
	return false;
}

export function shouldRenderSessionTargetResultPill(toolSpecificDataKind: string | undefined, isResponseComplete: boolean): boolean {
	return toolSpecificDataKind === 'sessionCreated' && isResponseComplete;
}

export function shouldRenderGeneratedImageResult(toolSpecificDataKind: string | undefined, isToolComplete: boolean): boolean {
	return toolSpecificDataKind === 'generatedImage' && isToolComplete;
}

export class ChatToolInvocationPart extends Disposable implements IChatContentPart {
	public readonly domNode: HTMLElement;
	private readonly _isVisible = observableValue(this, true);
	public readonly isVisible: IObservable<boolean> = this._isVisible;

	public get toolCallId(): string {
		return this.toolInvocation.toolCallId;
	}

	public get codeblocks(): IChatCodeBlockInfo[] {
		const codeblocks = this.subPart?.codeblocks ?? [];
		if (this.mcpAppPart) {
			codeblocks.push(...this.mcpAppPart.value?.codeblocks ?? []);
		}
		return codeblocks;
	}

	public get codeblocksPartId(): string | undefined {
		return this.subPart?.codeblocksPartId;
	}

	public get isUserExpanded(): boolean {
		return this.subPart?.isUserExpanded ?? false;
	}

	public acceptConfirmation(): void {
		if (this.toolInvocation.kind === 'toolInvocation' && this.toolInvocation.state.get().type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
			this.subPart?.acceptConfirmation();
		}
	}

	private subPart: BaseChatToolInvocationSubPart | undefined;
	private readonly mcpAppPart = this._register(new MutableDisposable<ChatMcpAppSubPart>());
	private readonly renderedSessionTargetResultPill: boolean;
	private renderedGeneratedImageResult: boolean;
	private renderedLastGeneratedImageToolCallId: string | undefined;
	private renderedGeneratedImageResults: ReturnType<typeof getGeneratedImageResultSnapshot>;
	private imageGenerationProgressSuppressed: boolean;

	private readonly _onDidRemount = this._register(new Emitter<void>());
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	public readonly onDidChangeHeight = this._onDidChangeHeight.event;

	constructor(
		private readonly toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		private readonly context: IChatContentPartRenderContext,
		private readonly renderer: IMarkdownRenderer,
		private readonly listPool: CollapsibleListPool,
		private readonly editorPool: EditorPool,
		private readonly currentWidthDelegate: () => number,
		private readonly announcedToolProgressKeys: Set<string> | undefined,
		private readonly codeBlockStartIndex: number,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatTodoListService private readonly chatTodoListService: IChatTodoListService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
	) {
		super();

		this.renderedSessionTargetResultPill = shouldRenderSessionTargetResultPill(
			toolInvocation.toolSpecificData?.kind,
			isResponseVM(context.element) && context.element.isComplete,
		);
		this.renderedGeneratedImageResult = shouldRenderGeneratedImageResult(
			toolInvocation.toolSpecificData?.kind,
			IChatToolInvocation.isComplete(toolInvocation),
		);
		const imageBatch = getImageGenerationBatch(context.content, toolInvocation.toolCallId);
		this.renderedLastGeneratedImageToolCallId = toolInvocation.subAgentInvocationId ? undefined : getLastGeneratedImageToolCallId(imageBatch);
		this.renderedGeneratedImageResults = this.renderedGeneratedImageResult && this.renderedLastGeneratedImageToolCallId === toolInvocation.toolCallId
			? getGeneratedImageResultSnapshot(imageBatch) : [];
		this.imageGenerationProgressSuppressed = this.shouldSuppressImageGenerationProgress();
		this.domNode = dom.$('.chat-tool-invocation-part');
		this._register(autorun(reader => {
			dom.setVisibility(this.isVisible.read(reader), this.domNode);
			this._onDidChangeHeight.fire();
		}));
		this.domNode.classList.toggle('generated-image-tool-invocation', this.renderedGeneratedImageResult);
		if (toolInvocation.presentation === 'hidden') {
			this._isVisible.set(false, undefined);
			return;
		}

		const toolIcon = !context.inToolConfirmationCarousel ? dom.$('span.chat-tool-call-icon', { 'aria-hidden': 'true' }) : undefined;
		const updateToolIcon = () => {
			if (!toolIcon) {
				return;
			}
			const message = IChatToolInvocation.isComplete(toolInvocation) ? toolInvocation.pastTenseMessage ?? toolInvocation.invocationMessage : undefined;
			const icon = hasToolInvocationError(toolInvocation) ? Codicon.error : getToolInvocationIcon(toolInvocation.toolId, {
				icon: toolInvocation.icon ?? (isImageGenerationToolInvocation(toolInvocation) ? Codicon.fileMedia : undefined),
				source: toolInvocation.source,
				toolSpecificData: toolInvocation.toolSpecificData,
			}, typeof message === 'string' ? message : message?.value);
			toolIcon.className = 'chat-tool-call-icon';
			toolIcon.classList.add(...ThemeIcon.asClassNameArray(getCompactCodicon(icon)));
		};

		// Update the todo list service if this tool invocation contains todo data
		if (toolInvocation.toolSpecificData?.kind === 'todoList') {
			const sessionResource = context.element.sessionResource;
			const todos = toolInvocation.toolSpecificData.todoList.map((todo, index) => {
				const parsedId = parseInt(todo.id, 10);
				const id = Number.isNaN(parsedId) ? index + 1 : parsedId;
				return {
					id,
					title: todo.title,
					status: todo.status as 'not-started' | 'in-progress' | 'completed'
				};
			});
			this.chatTodoListService.setTodos(sessionResource, todos);
		}

		let appData: IObservable<IMcpAppRenderData | undefined> = constObservable(undefined);
		if (toolInvocation.kind === 'toolInvocation') {
			let previousState = toolInvocation.state.get();
			let previousDataKind = toolInvocation.toolSpecificDataKind.get();
			let previousToolSpecificData = toolInvocation.toolSpecificData;
			let previousIcon = toolInvocation.icon;
			this._register(autorun(reader => {
				const state = toolInvocation.state.read(reader);
				const dataKind = toolInvocation.toolSpecificDataKind.read(reader);
				const toolSpecificData = toolInvocation.toolSpecificData;
				const imageGenerationProgressSuppressed = this.shouldSuppressImageGenerationProgress(reader);
				const stateChanged = state.type !== previousState.type;
				const dataKindChanged = dataKind !== previousDataKind;
				const dataChanged = state !== previousState && toolSpecificData !== previousToolSpecificData;
				const iconChanged = toolInvocation.icon !== previousIcon && (!toolInvocation.icon || !previousIcon || !ThemeIcon.isEqual(toolInvocation.icon, previousIcon));
				const confirmationMessagesChanged = state.type === IChatToolInvocation.StateKind.WaitingForConfirmation
					&& previousState.type === IChatToolInvocation.StateKind.WaitingForConfirmation
					&& state.confirmationMessages !== previousState.confirmationMessages;
				previousState = state;
				previousDataKind = dataKind;
				previousToolSpecificData = toolSpecificData;
				previousIcon = toolInvocation.icon;
				if (stateChanged || dataKindChanged || dataChanged || confirmationMessagesChanged || imageGenerationProgressSuppressed !== this.imageGenerationProgressSuppressed) {
					render();
				} else if (iconChanged) {
					updateToolIcon();
				}
			}));

			appData = derivedOpts<IMcpAppRenderData | undefined>({
				owner: this,
				equalsFn: mcpAppRenderDataEquals,
			}, reader => {
				// Read `state` alongside `toolSpecificDataKind` so the App
				// re-derives when `toolSpecificData` is mutated in place — e.g.
				// `mcpAppData` attached on the confirmation -> running
				// transition, which bumps `state` via
				// `notifyToolSpecificDataChanged()` but leaves the kind (`input`)
				// unchanged. `equalsFn` keeps the webview stable across state
				// ticks that don't change the render data.
				reader.readObservable(toolInvocation.state);
				reader.readObservable(toolInvocation.toolSpecificDataKind);
				const data = this.getMcpAppRenderData();
				if (!data) {
					return undefined;
				}

				const outcome = IChatToolInvocation.executionConfirmedOrDenied(toolInvocation, reader);
				return !!outcome && outcome.type !== ToolConfirmKind.Denied && outcome.type !== ToolConfirmKind.Skipped ? data : undefined;
			});
		} else {
			const data = this.getMcpAppRenderData();
			if (data) {
				const outcome = IChatToolInvocation.executionConfirmedOrDenied(toolInvocation, undefined);
				appData = constObservable(!!outcome && outcome.type !== ToolConfirmKind.Denied && outcome.type !== ToolConfirmKind.Skipped ? data : undefined);
			}
		}

		// This part is a bit different, since IChatToolInvocation is not an immutable model object. So this part is able to rerender itself.
		// If this turns out to be a typical pattern, we could come up with a more reusable pattern, like telling the list to rerender an element
		// when the model changes, or trying to make the model immutable and swap out one content part for a new one based on user actions in the view.
		// Note that `node.replaceWith` is used to ensure order is preserved when an mpc app is present.
		const partStore = this._register(new DisposableStore());
		const imageResultPart = this._register(new MutableDisposable<ChatGeneratedImageResultSubPart>());
		let subPartDomNode: HTMLElement = document.createElement('div');
		this.domNode.appendChild(subPartDomNode);

		const render = () => {
			const state = toolInvocation.kind === 'toolInvocation' ? toolInvocation.state.get() : undefined;
			if (context.renderInputRequests === false && state && (
				state.type === IChatToolInvocation.StateKind.WaitingForConfirmation
				|| state.type === IChatToolInvocation.StateKind.WaitingForPostApproval
				|| state.type === IChatToolInvocation.StateKind.WaitingForAuthentication
				|| (toolInvocation.toolSpecificData?.kind === 'extensions' && !IChatToolInvocation.isComplete(toolInvocation))
			)) {
				partStore.clear();
				imageResultPart.clear();
				this.subPart = undefined;
				this._isVisible.set(false, undefined);
				return;
			}
			const wasGeneratingImage = this.subPart instanceof ChatImageGenerationToolProgressPart;
			const imageReveal = this.subPart instanceof ChatImageGenerationToolProgressPart ? this.subPart.getRevealOrigin(this.domNode) : undefined;
			const isGeneratingImage = isImageGenerationToolInProgress(toolInvocation);
			this.imageGenerationProgressSuppressed = this.shouldSuppressImageGenerationProgress();
			if (this.subPart instanceof ChatImageGenerationToolProgressPart && isGeneratingImage) {
				this.subPart.setShowAnimation(!this.imageGenerationProgressSuppressed);
				return;
			}
			const error = hasToolInvocationError(toolInvocation);
			this.domNode.classList.toggle('chat-tool-call-error', !!error);
			this.renderedGeneratedImageResult = shouldRenderGeneratedImageResult(toolInvocation.toolSpecificData?.kind, IChatToolInvocation.isComplete(toolInvocation));
			const imageBatch = getImageGenerationBatch(context.content, toolInvocation.toolCallId);
			const isSingleImage = isImageGenerationToolInvocation(toolInvocation) && !error
				&& (isGeneratingImage || (this.renderedGeneratedImageResult && getGeneratedImageResultCount(toolInvocation.subAgentInvocationId ? [toolInvocation] : imageBatch, toolInvocation.subAgentInvocationId) === 1));
			this.domNode.classList.toggle('chat-image-generation-single', isSingleImage);
			this.renderedLastGeneratedImageToolCallId = toolInvocation.subAgentInvocationId ? undefined : getLastGeneratedImageToolCallId(imageBatch);
			this.renderedGeneratedImageResults = this.renderedGeneratedImageResult && this.renderedLastGeneratedImageToolCallId === toolInvocation.toolCallId
				? getGeneratedImageResultSnapshot(imageBatch) : [];
			if (toolInvocation.presentation === ToolInvocationPresentation.Hidden
				|| (toolInvocation.presentation === ToolInvocationPresentation.HiddenAfterComplete && IChatToolInvocation.isComplete(toolInvocation))) {
				partStore.clear();
				imageResultPart.clear();
				this.subPart = undefined;
				this._isVisible.set(false, undefined);
				return;
			}

			// Let the reveal claim the painted loading surface before disposing its previous owner.
			const resultDetails = IChatToolInvocation.resultDetails(toolInvocation);
			imageResultPart.value = !context.inImageGenerationBatch && this.renderedGeneratedImageResult && isToolResultInputOutputDetails(resultDetails) && !resultDetails.isError
				? this.instantiationService.createInstance(ChatGeneratedImageResultSubPart, toolInvocation, context, imageReveal)
				: undefined;
			partStore.clear();
			const subPart = this.subPart = partStore.add(this.createToolInvocationSubPart());
			if (subPart instanceof ChatImageGenerationToolProgressPart) {
				partStore.add(subPart.onDidChangeHeight(() => this._onDidChangeHeight.fire()));
			}
			partStore.add(autorun(reader => {
				this._isVisible.set(!this.defersConfirmationToCarousel() && (!subPart.isHidden.read(reader) || !!appData.read(reader)), undefined);
			}));
			subPartDomNode.replaceWith(this.subPart.domNode);
			subPartDomNode = this.subPart.domNode;

			const imageResult = imageResultPart.value;
			if (imageResult) {
				this.subPart.domNode.appendChild(imageResult.domNode);
				partStore.add(imageResult.onDidChangeHeight(() => this._onDidChangeHeight.fire()));
			}

			this.domNode.classList.toggle('generated-image-tool-invocation', this.renderedGeneratedImageResult);
			this.domNode.classList.toggle('chat-tool-call-with-icon', !!toolIcon);
			if (toolIcon) {
				updateToolIcon();
				if (!toolIcon.parentElement) {
					this.domNode.prepend(toolIcon);
				}
			}

			// Add class when displaying a confirmation widget
			const isConfirmation = this.subPart instanceof ToolConfirmationSubPart ||
				this.subPart instanceof ChatTerminalToolConfirmationSubPart ||
				this.subPart instanceof ChatModifiedFilesConfirmationSubPart ||
				this.subPart instanceof ChatSandboxPrerequisiteConfirmationSubPart ||
				this.subPart instanceof ChatConnectorSuggestionConfirmationSubPart ||
				this.subPart instanceof ExtensionsInstallConfirmationWidgetSubPart ||
				this.subPart instanceof ChatToolAuthenticationSubPart ||
				this.subPart instanceof ChatToolPostExecuteConfirmationPart;
			this.domNode.classList.toggle('has-confirmation', isConfirmation);

			partStore.add(this.subPart.onNeedsRerender(render));
			if (wasGeneratingImage !== isGeneratingImage) {
				this._onDidChangeHeight.fire();
			}
		};

		let appDomNode: HTMLElement = document.createElement('div');
		this.domNode.appendChild(appDomNode);

		this._register(autorun(r => {
			const data = appData.read(r);
			if (!data) {
				this.mcpAppPart.clear();
				dom.clearNode(appDomNode);
				return;
			}

			this.mcpAppPart.value = this.instantiationService.createInstance(
				ChatMcpAppSubPart,
				this.toolInvocation,
				this._onDidRemount.event,
				context,
				data,
			);

			appDomNode.replaceWith(this.mcpAppPart.value.domNode);
			appDomNode = this.mcpAppPart.value.domNode;
		}));

		render();
	}

	private shouldSuppressImageGenerationProgress(reader?: IReader): boolean {
		if (this.context.inImageGenerationBatch) {
			return true;
		}
		if (this.toolInvocation.kind !== 'toolInvocation' || this.toolInvocation.otherClientToolCall
			|| !isImageGenerationToolInProgress(this.toolInvocation, this.toolInvocation.state.read(reader))) {
			return false;
		}

		const content = isResponseVM(this.context.element) ? this.context.element.response.value : this.context.content;
		const imageBatch = this.toolInvocation.subAgentInvocationId ? content : getImageGenerationBatch(content, this.toolInvocation.toolCallId);
		for (const part of imageBatch) {
			if (part.kind !== 'toolInvocation') {
				continue;
			}
			if (part.toolCallId === this.toolInvocation.toolCallId) {
				break;
			}
			if (!part.otherClientToolCall && part.subAgentInvocationId === this.toolInvocation.subAgentInvocationId
				&& isImageGenerationToolInvocation(part) && isImageGenerationToolInProgress(part, part.state.read(reader))) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Transcript copies of a confirmation defer to the carousel above the input whenever it is enabled
	 * for the tool and a chat widget exists to host it; only the carousel's own copy renders it.
	 */
	private defersConfirmationToCarousel(): boolean {
		return this.context.renderInputRequests !== false
			&& !this.context.inToolConfirmationCarousel
			&& isCarouselToolConfirmation(this.toolInvocation)
			&& !!this.configurationService.getValue<boolean>(ChatConfiguration.ToolConfirmationCarousel)
			&& !!this.chatWidgetService.getWidgetBySessionResource(this.context.element.sessionResource);
	}

	private createToolInvocationSubPart(): BaseChatToolInvocationSubPart {
		if (this.toolInvocation.kind === 'toolInvocation') {
			if (this.toolInvocation.otherClientToolCall && !IChatToolInvocation.isComplete(this.toolInvocation)) {
				return this.instantiationService.createInstance(ChatOtherClientToolProgressPart, this.toolInvocation, this.renderer, this.announcedToolProgressKeys);
			}
			if (this.toolInvocation.toolSpecificData?.kind === 'extensions') {
				return this.instantiationService.createInstance(ExtensionsInstallConfirmationWidgetSubPart, this.toolInvocation, this.context);
			}
			const state = this.toolInvocation.state.get();

			if (isImageGenerationToolInProgress(this.toolInvocation, state)) {
				return this.instantiationService.createInstance(ChatImageGenerationToolProgressPart, this.toolInvocation, this.context, this.codeBlockStartIndex, !this.imageGenerationProgressSuppressed);
			}

			// Handle streaming state - show streaming progress
			if (state.type === IChatToolInvocation.StateKind.Streaming) {
				return this.instantiationService.createInstance(ChatToolStreamingSubPart, this.toolInvocation, this.context, this.renderer);
			}

			if (state.type === IChatToolInvocation.StateKind.WaitingForConfirmation) {
				if (this.toolInvocation.toolSpecificData?.kind === 'terminal' && !isLegacyChatTerminalToolInvocationData(this.toolInvocation.toolSpecificData) && (this.toolInvocation.toolSpecificData.missingSandboxDependencies?.length || this.toolInvocation.toolSpecificData.sandboxRemediations?.length)) {
					return this.instantiationService.createInstance(ChatSandboxPrerequisiteConfirmationSubPart, this.toolInvocation, this.toolInvocation.toolSpecificData, this.context, this.renderer);
				} else if (this.toolInvocation.toolSpecificData?.kind === 'terminal') {
					return this.instantiationService.createInstance(ChatTerminalToolConfirmationSubPart, this.toolInvocation, this.toolInvocation.toolSpecificData, this.context, this.renderer, this.editorPool, this.currentWidthDelegate, this.codeBlockStartIndex);
				} else if (this.toolInvocation.toolSpecificData?.kind === 'modifiedFilesConfirmation') {
					return this.instantiationService.createInstance(ChatModifiedFilesConfirmationSubPart, this.toolInvocation, this.context, this.listPool);
				} else if (this.toolInvocation.toolSpecificData?.kind === 'agentFeedbackReviewConfirmation') {
					return this.instantiationService.createInstance(ChatAgentFeedbackReviewConfirmationSubPart, this.toolInvocation, this.context);
				} else if (this.toolInvocation.toolSpecificData?.kind === 'connectorSuggestion') {
					return this.instantiationService.createInstance(ChatConnectorSuggestionConfirmationSubPart, this.toolInvocation, this.context);
				} else {
					return this.instantiationService.createInstance(ToolConfirmationSubPart, this.toolInvocation, this.context, this.renderer, this.editorPool, this.currentWidthDelegate, this.codeBlockStartIndex);
				}
			}
			if (state.type === IChatToolInvocation.StateKind.WaitingForAuthentication) {
				return this.instantiationService.createInstance(ChatToolAuthenticationSubPart, this.toolInvocation, this.context);
			}
			if (state.type === IChatToolInvocation.StateKind.WaitingForPostApproval) {
				return this.instantiationService.createInstance(ChatToolPostExecuteConfirmationPart, this.toolInvocation, this.context);
			}
		}

		if (this.renderedSessionTargetResultPill && this.toolInvocation.toolSpecificData?.kind === 'sessionCreated') {
			return this.instantiationService.createInstance(ChatSessionTargetResultPillSubPart, this.toolInvocation, this.toolInvocation.toolSpecificData, this.context, this.renderer);
		}

		if (this.toolInvocation.toolSpecificData?.kind === 'automationConfigured') {
			return this.instantiationService.createInstance(ChatAutomationConfiguredResultSubPart, this.toolInvocation, this.toolInvocation.toolSpecificData, this.context, this.renderer);
		}

		if (this.toolInvocation.toolSpecificData?.kind === 'terminal') {
			return this.instantiationService.createInstance(ChatTerminalToolProgressPart, this.toolInvocation, this.toolInvocation.toolSpecificData, this.context, this.renderer, this.editorPool, this.currentWidthDelegate, this.codeBlockStartIndex);
		}

		if (this.toolInvocation.toolSpecificData?.kind === 'resources' && this.toolInvocation.toolSpecificData.values.length > 0) {
			return this.instantiationService.createInstance(ChatResultListSubPart, this.toolInvocation, this.context, this.toolInvocation.pastTenseMessage ?? this.toolInvocation.invocationMessage, this.toolInvocation.toolSpecificData.values, this.listPool);
		}

		if (this.toolInvocation.toolSpecificData?.kind === 'simpleToolInvocation') {
			return this.instantiationService.createInstance(
				ChatSimpleToolProgressPart,
				this.toolInvocation,
				this.context,
				this.codeBlockStartIndex,
				this.toolInvocation.pastTenseMessage ?? this.toolInvocation.invocationMessage,
				this.toolInvocation.originMessage,
				this.toolInvocation.toolSpecificData,
				false,
			);
		}


		const resultDetails = IChatToolInvocation.resultDetails(this.toolInvocation);
		if (Array.isArray(resultDetails) && resultDetails.length) {
			return this.instantiationService.createInstance(ChatResultListSubPart, this.toolInvocation, this.context, this.toolInvocation.pastTenseMessage ?? this.toolInvocation.invocationMessage, resultDetails, this.listPool);
		}

		if (isToolResultOutputDetails(resultDetails)) {
			return this.instantiationService.createInstance(ChatToolOutputSubPart, this.toolInvocation, this.context, this._onDidRemount.event);
		}

		if (isToolResultInputOutputDetails(resultDetails)) {
			let message = this.toolInvocation.pastTenseMessage ?? this.toolInvocation.invocationMessage;
			const isImageGeneration = isImageGenerationToolInvocation(this.toolInvocation);
			const isError = isImageGeneration ? hasToolInvocationError(this.toolInvocation) : !!resultDetails.isError;
			if (isImageGeneration) {
				const confirmation = IChatToolInvocation.executionConfirmedOrDenied(this.toolInvocation);
				if (confirmation?.type !== ToolConfirmKind.Denied && confirmation?.type !== ToolConfirmKind.Skipped) {
					if (isError) {
						message = localize('imageGeneration.failed', "Generated image failed");
					} else if (this.renderedGeneratedImageResult) {
						message = this.toolInvocation.pastTenseMessage ?? localize('imageGeneration.generated', "Generated image");
						if (typeof message === 'string') {
							message = createImageGenerationLabel(message);
						}
					}
				}
			}
			return this.instantiationService.createInstance(
				ChatInputOutputMarkdownProgressPart,
				this.toolInvocation,
				this.context,
				this.codeBlockStartIndex,
				message,
				this.toolInvocation.originMessage,
				resultDetails.input,
				resultDetails.inputLanguage,
				resultDetails.output,
				isError,
			);
		}

		if (isImageGenerationToolInvocation(this.toolInvocation)) {
			const state = this.toolInvocation.kind === 'toolInvocation' ? this.toolInvocation.state.get() : undefined;
			const input: unknown = this.toolInvocation.toolSpecificData?.kind === 'input'
				? this.toolInvocation.toolSpecificData.rawInput
				: IChatToolInvocation.getParameters(this.toolInvocation);
			const confirmation = IChatToolInvocation.executionConfirmedOrDenied(this.toolInvocation);
			const cancelled = confirmation?.type === ToolConfirmKind.Denied || confirmation?.type === ToolConfirmKind.Skipped;
			const message = cancelled
				? this.toolInvocation.pastTenseMessage ?? (state?.type === IChatToolInvocation.StateKind.Cancelled ? state.reasonMessage : undefined) ?? localize('imageGeneration.cancelled', "Image generation cancelled")
				: this.toolInvocation.pastTenseMessage ?? this.toolInvocation.invocationMessage;
			return this.instantiationService.createInstance(
				ChatInputOutputMarkdownProgressPart,
				this.toolInvocation,
				this.context,
				this.codeBlockStartIndex,
				message,
				this.toolInvocation.originMessage,
				typeof input === 'string' ? input : JSON.stringify(input, null, 2) ?? '',
				undefined,
				undefined,
				false,
			);
		}

		if (this.toolInvocation.kind === 'toolInvocation' && this.toolInvocation.toolSpecificData?.kind === 'input' && !IChatToolInvocation.isComplete(this.toolInvocation)) {
			return this.instantiationService.createInstance(
				ChatInputOutputMarkdownProgressPart,
				this.toolInvocation,
				this.context,
				this.codeBlockStartIndex,
				this.toolInvocation.invocationMessage,
				this.toolInvocation.originMessage,
				typeof this.toolInvocation.toolSpecificData.rawInput === 'string' ? this.toolInvocation.toolSpecificData.rawInput : JSON.stringify(this.toolInvocation.toolSpecificData.rawInput, null, 2),
				undefined,
				undefined,
				false,
			);
		}

		return this.instantiationService.createInstance(ChatToolProgressSubPart, this.toolInvocation, this.context, this.renderer, this.announcedToolProgressKeys);
	}

	/**
	 * Gets MCP App render data if this tool invocation has MCP App UI.
	 * Returns data from either:
	 * - toolSpecificData.mcpAppData (for in-progress tools)
	 * - result details mcpOutput (for completed tools)
	 */
	private getMcpAppRenderData(): IMcpAppRenderData | undefined {
		const toolSpecificData = this.toolInvocation.toolSpecificData;
		if (toolSpecificData?.kind === 'input' && toolSpecificData.mcpAppData) {
			const rawInput = typeof toolSpecificData.rawInput === 'string'
				? toolSpecificData.rawInput
				: JSON.stringify(toolSpecificData.rawInput, null, 2);

			return {
				...toolSpecificData.mcpAppData,
				input: rawInput,
				sessionResource: this.context.element.sessionResource,
			};
		}

		return undefined;
	}

	onDidRemount(): void {
		this._onDidRemount.fire();
	}

	hasSameContent(other: IChatRendererContent, content: readonly IChatRendererContent[], element: ChatTreeItem, contentIndex: number): boolean {
		if (this.imageGenerationProgressSuppressed !== this.shouldSuppressImageGenerationProgress()) {
			return false;
		}
		if ((other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized')
			&& other.toolSpecificData?.kind === 'subagent'
			&& !other.subAgentInvocationId) {
			return false;
		}
		if ((other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized')
			&& this.renderedSessionTargetResultPill !== shouldRenderSessionTargetResultPill(other.toolSpecificData?.kind, isResponseVM(element) && element.isComplete)) {
			return false;
		}
		if ((other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized')
			&& this.renderedGeneratedImageResult !== shouldRenderGeneratedImageResult(other.toolSpecificData?.kind, IChatToolInvocation.isComplete(other))) {
			return false;
		}
		if ((other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized')
			&& !other.subAgentInvocationId
			&& this.renderedGeneratedImageResult
			&& this.renderedLastGeneratedImageToolCallId !== getLastGeneratedImageToolCallId(getImageGenerationBatch(content, other.toolCallId, contentIndex))) {
			return false;
		}
		if (this.renderedGeneratedImageResult && this.renderedLastGeneratedImageToolCallId === this.toolInvocation.toolCallId && isResponseVM(element)
			&& !equals(this.renderedGeneratedImageResults, getGeneratedImageResultSnapshot(getImageGenerationBatch(element.response.value, this.toolInvocation.toolCallId)), (a, b) => a.toolCallId === b.toolCallId && a.details === b.details)) {
			return false;
		}
		return (other.kind === 'toolInvocation' || other.kind === 'toolInvocationSerialized') && this.toolInvocation.toolCallId === other.toolCallId;
	}

	addDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}
}
