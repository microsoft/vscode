/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { allowedMarkdownHtmlAttributes, MarkdownRendererMarkedOptions, type MarkdownRenderOptions } from '../../../../../../base/browser/markdownRenderer.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { createInstantHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { DomScrollableElement } from '../../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { addQuoteCopyButtons, getFocusedQuoteCopyButton } from './chatMarkdownQuoteCopy.js';
import { wrapTablesWithScrollable } from './chatMarkdownTableScrolling.js';
import { coalesce } from '../../../../../../base/common/arrays.js';
import { findLast } from '../../../../../../base/common/arraysFind.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Lazy } from '../../../../../../base/common/lazy.js';
import { Disposable, DisposableStore, dispose, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { autorun, autorunSelfDisposable, derived } from '../../../../../../base/common/observable.js';
import { ScrollbarVisibility } from '../../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { basename, isEqual } from '../../../../../../base/common/resources.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { isLocation, type SymbolTag } from '../../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../../editor/common/services/resolverService.js';
import { EditDeltaInfo } from '../../../../../../editor/common/textModelEditSource.js';
import { localize } from '../../../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId } from '../../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { AGENT_HOST_SCHEME } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IOpenEditorOptions, registerOpenEditorListeners } from '../../../../../../platform/editor/browser/editor.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IMarkdownRenderer } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { fillEditorsDragData } from '../../../../../browser/dnd.js';
import { IEditorService, SIDE_GROUP } from '../../../../../services/editor/common/editorService.js';
import { AccessibilityWorkbenchSettingId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { IAiEditTelemetryService } from '../../../../editTelemetry/browser/telemetry/aiEditTelemetry/aiEditTelemetryService.js';
import { MarkedKatexSupport } from '../../../../markdown/browser/markedKatexSupport.js';
import type { MarkedExtension, Tokens } from '../../../../../../base/common/marked/marked.js';
import { extractCodeblockUrisFromText, extractVulnerabilitiesFromText } from '../../../common/widget/annotations.js';
import { IEditSessionEntryDiff } from '../../../common/editing/chatEditingService.js';
import { IChatProgressRenderableResponseContent } from '../../../common/model/chatModel.js';
import { IChatContentInlineReference, IChatMarkdownContent, IChatService, IChatUndoStop } from '../../../common/chatService/chatService.js';
import { getAgentHostProviderForTelemetry, IChatSessionsService, isAgentHostSessionResource } from '../../../common/chatSessionsService.js';
import { getChatMarkdownImageFile, getChatMarkdownImageId } from '../../../common/chatImageExtraction.js';
import { getChatSessionType } from '../../../common/model/chatUri.js';
import { isRequestVM, isResponseVM } from '../../../common/model/chatViewModel.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { hookUpResourceContextMenu } from '../../attachments/chatAttachmentWidgets.js';
import { IChatCodeBlockInfo } from '../../chat.js';
import { IChatImageCarouselService } from '../../chatImageCarouselService.js';
import { createChatImageCopyActions } from '../../chatImageActions.js';
import { IChatOutputRendererService, type RenderedOutputPart } from '../../chatOutputItemRenderer.js';
import { allowedChatMarkdownHtmlTags } from '../chatContentMarkdownRenderer.js';
import { IMarkdownDiffBlockData, MarkdownDiffBlockPart, parseUnifiedDiff } from './chatDiffBlockPart.js';
import { ChatEditingActionContext } from '../../chatEditing/chatEditingActions.js';
import { ChatInlineAttachmentRenderer, ChatMarkdownDecorationsRenderer } from './chatMarkdownDecorationsRenderer.js';
import { CodeBlockPart, ICodeBlockData, ICodeBlockRenderOptions } from './codeBlockPart.js';
import './media/chatCodeBlockPill.css';
import { IDisposableReference } from './chatCollections.js';
import { EditorPool } from './chatContentCodePools.js';
import { IChatContentPart, IChatContentPartDiffData, IChatContentPartRenderContext } from './chatContentParts.js';
import { ChatEditPillElement, isResourceContentEmpty } from './chatEditPillElement.js';
import { ChatExtensionsContentPart } from './chatExtensionsContentPart.js';
import { ChatHtmlPreviewPart, isHtmlPreviewCodeBlock } from './chatHtmlPreviewPart.js';
import { getNativeComponentsFenceInfo, IChatNativeComponentsPart, IChatNativeComponentsRenderer } from './chatNativeComponents.js';
import { IChatWorkPresentationRenderer, isWorkPresentationCodeBlock } from './chatWorkPresentation.js';
import { WORK_PRESENTATION_LANGUAGE_ID } from '../../../../../../platform/agentHost/common/workPresentation.js';
import { ChatProgressSubPart } from './chatProgressContentPart.js';
import { IncrementalDOMMorpher } from './chatIncrementalRendering/chatIncrementalRendering.js';
import { IChatOutputPartStateCache, IOutputPartState } from './chatOutputPartStateCache.js';
import './media/chatMarkdownPart.css';

const $ = dom.$;

/** Horizontal padding and border of a blockquote, see `.rendered-markdown blockquote` in chat.css. */
const BLOCKQUOTE_HORIZONTAL_INSET = 10 + 16 + 5;

export interface IChatMarkdownContentPartOptions {
	readonly codeBlockRenderOptions?: ICodeBlockRenderOptions;
	readonly renderHtmlPreviews?: boolean;
	/** Renders closed native components fences of responses as visuals. */
	readonly nativeComponents?: IChatNativeComponentsRenderer;
	/** Renders closed work presentation fences of responses as presentations. */
	readonly workPresentations?: IChatWorkPresentationRenderer;
	readonly allowInlineDiffs?: boolean;
	/** Adds a Copy button to the quotes of responses, which copies their Markdown. */
	readonly copyQuotes?: boolean;
	readonly horizontalPadding?: number;
	readonly accessibilityOptions?: {
		/**
		 * Message to announce to screen readers as a status update if VerboseChatProgressUpdates is enabled.
		 * Will also be used as the aria-label for the container.
		 * */
		statusMessage?: string;
	};
	/**
	 * Creates the resize observer that re-measures math and table scrollbars when the part resizes.
	 * Defaults to the window's `ResizeObserver`; tests pass a fake to trigger resizes.
	 */
	readonly resizeObserverCtor?: typeof ResizeObserver;
	/** Renders the attachments of a request that are shown as pills inline with its text. */
	readonly renderInlineAttachment?: ChatInlineAttachmentRenderer;
}

interface IMarkdownPartCodeBlockInfo extends IChatCodeBlockInfo {
	isStreamingEdit: boolean;
}

export class ChatMarkdownContentPart extends Disposable implements IChatContentPart {

	private static ID_POOL = 0;

	readonly codeblocksPartId = String(++ChatMarkdownContentPart.ID_POOL);
	readonly domNode: HTMLElement;

	// This Event exists for one specific scenario and the pattern shouldn't be copied without a good reason
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight: Event<void> = this._onDidChangeHeight.event;

	private readonly _onDidChangeDiff = this._register(new Emitter<IChatContentPartDiffData>());
	/**
	 * Fires when any edit pill (CollapsedCodeBlock) in this markdown part updates its diff.
	 * The data includes the total stats and current resources across all edit pills.
	 */
	readonly onDidChangeDiff: Event<IChatContentPartDiffData> = this._onDidChangeDiff.event;
	private _diffData: IChatContentPartDiffData | undefined;
	/** The latest aggregated edit-pill diff, available even when it was emitted during construction. */
	get diffData(): IChatContentPartDiffData | undefined { return this._diffData; }

	private readonly _onDidFinishRendering = this._register(new Emitter<void>());
	readonly onDidFinishRendering: Event<void> = this._onDidFinishRendering.event;

	private readonly _onDidChangeCodeblocks = this._register(new Emitter<void>());
	readonly onDidChangeCodeblocks: Event<void> = this._onDidChangeCodeblocks.event;

	private readonly allRefs: IDisposableReference<CodeBlockPart | ChatOutputCodeBlockPart | ChatHtmlPreviewPart | IChatNativeComponentsPart | CollapsedCodeBlock | MarkdownDiffBlockPart>[] = [];
	/** The native components parts of the current render, by reuse key. They are also in {@link allRefs}. */
	private readonly nativeComponentsRefs = new Map<string, IDisposableReference<IChatNativeComponentsPart>>();

	private readonly _codeblocks: IMarkdownPartCodeBlockInfo[] = [];
	public get codeblocks(): IChatCodeBlockInfo[] {
		return this._codeblocks;
	}

	private readonly mathLayoutParticipants = new Set<() => void>();
	private readonly quoteHoverDelegate = new Lazy(() => this._register(createInstantHoverDelegate()));
	private readonly renderMarkdown: () => void;

	/** Incremental rendering morpher — only created when the experiment is enabled. */
	private _incrementalMorpher: IncrementalDOMMorpher | undefined;

	constructor(
		private markdown: IChatMarkdownContent,
		context: IChatContentPartRenderContext,
		private readonly editorPool: EditorPool,
		fillInIncompleteTokens = false,
		codeBlockStartIndex = 0,
		renderer: IMarkdownRenderer,
		markdownRenderOptions: MarkdownRenderOptions | undefined,
		currentWidthDelegate: () => number,
		private readonly rendererOptions: IChatMarkdownContentPartOptions,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAiEditTelemetryService private readonly aiEditTelemetryService: IAiEditTelemetryService,
		@IChatOutputRendererService private readonly chatOutputRendererService: IChatOutputRendererService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@IChatImageCarouselService private readonly chatImageCarouselService: IChatImageCarouselService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super();

		const element = context.element;
		const inUndoStop = (findLast(context.content, e => e.kind === 'undoStop', context.contentIndex) as IChatUndoStop | undefined)?.id;

		// Need to track the index of the codeblock within the response so it can have a unique ID,
		// and within this part to find it within the codeblocks array
		let globalCodeBlockIndexStart = codeBlockStartIndex;

		this.domNode = $('div.chat-markdown-part');

		if (this.rendererOptions.accessibilityOptions?.statusMessage) {
			this.domNode.ariaLabel = this.rendererOptions.accessibilityOptions.statusMessage;
			if (configurationService.getValue<boolean>(AccessibilityWorkbenchSettingId.VerboseChatProgressUpdates)) {
				status(this.rendererOptions.accessibilityOptions.statusMessage);
			}
		}

		const enableMath = configurationService.getValue<boolean>(ChatConfiguration.EnableMath);

		// Initialize incremental rendering morpher when the experiment is enabled.
		// Only create for actively streaming responses (!element.isComplete),
		// not for completed responses loaded from history — even if
		// fillInIncompleteTokens is true (e.g. canceled or incomplete responses).
		const incrementalRenderingEnabled = configurationService.getValue<boolean>(ChatConfiguration.IncrementalRendering);
		if (incrementalRenderingEnabled && isResponseVM(element) && fillInIncompleteTokens && !element.isComplete) {
			this._incrementalMorpher = this._register(instantiationService.createInstance(IncrementalDOMMorpher, this.domNode));
			this._register(this._incrementalMorpher.onDidDrain(() => this._onDidFinishRendering.fire()));
			this._incrementalMorpher.setRenderCallback((newMd) => {
				// Temporarily swap this.markdown to the buffered content
				// for renderMarkdown(), then restore it. The morpher may
				// render a subset of the full markdown (word/paragraph
				// buffering), but this.markdown must always reflect the
				// latest full content from tryIncrementalUpdate so that
				// hasSameContent() returns true and avoids unnecessary
				// re-diffs on the next renderElement call.
				const savedMarkdown = this.markdown;
				const content = new MarkdownString(newMd, this.markdown.content);
				content.baseUri = URI.revive(this.markdown.content.baseUri);
				content.uris = this.markdown.content.uris;
				this.markdown = { ...this.markdown, content };
				this.renderMarkdown();
				this.markdown = savedMarkdown;
				// Notify the list that our height changed so it can
				// update scroll position. The morpher renders via rAF,
				// outside the normal renderElement flow, so the list
				// won't pick this up without an explicit notification.
				this._onDidChangeHeight.fire();
			});
		}

		const renderStore = this._register(new MutableDisposable<DisposableStore>());
		const markdownDecorationsRenderer = this._register(instantiationService.createInstance(ChatMarkdownDecorationsRenderer));

		this.renderMarkdown = () => {
			if (this._store.isDisposed) {
				return;
			}

			// Rendering again replaces the quote Copy buttons, so move focus from the one that has it to its replacement
			const focusedQuote = getFocusedQuoteCopyButton(this.domNode);
			const previousRenderStore = renderStore.clearAndLeak();
			const reusableOutputCodeBlockRefs = new Map<string, IDisposableReference<ChatOutputCodeBlockPart>>();
			const reusableHtmlPreviewRefs = new Map<string, IDisposableReference<ChatHtmlPreviewPart>>();
			for (const ref of this.allRefs) {
				if (ref.object instanceof ChatOutputCodeBlockPart) {
					const outputRef = ref as IDisposableReference<ChatOutputCodeBlockPart>;
					previousRenderStore?.deleteAndLeak(outputRef);
					reusableOutputCodeBlockRefs.set(outputRef.object.reuseKey, outputRef);
				} else if (ref.object instanceof ChatHtmlPreviewPart) {
					const previewRef = ref as IDisposableReference<ChatHtmlPreviewPart>;
					previousRenderStore?.deleteAndLeak(previewRef);
					reusableHtmlPreviewRefs.set(previewRef.object.reuseKey, previewRef);
				}
			}
			const reusableNativeComponentsRefs = new Map(this.nativeComponentsRefs);
			for (const ref of reusableNativeComponentsRefs.values()) {
				previousRenderStore?.deleteAndLeak(ref);
			}
			this.nativeComponentsRefs.clear();
			previousRenderStore?.dispose();

			// Reset state for re-render
			const store = new DisposableStore();
			renderStore.value = store;
			this.allRefs.length = 0;
			this._codeblocks.length = 0;
			this.mathLayoutParticipants.clear();
			globalCodeBlockIndexStart = codeBlockStartIndex;

			// TODO: Move katex support into chatMarkdownRenderer
			// Math needs broader class and style rules than other Markdown. Only allow them when all HTML
			// comes from the renderer: not for Markdown with raw HTML, nor trusted Markdown with raw spans.
			const content = this.markdown.content;
			const renderMath = enableMath && !content.supportHtml && !(content.isTrusted && /<span/i.test(content.value));
			const hasMath = renderMath && content.value.includes('$');
			const markedExtensions: MarkedExtension[] = hasMath
				? coalesce([MarkedKatexSupport.getExtension(dom.getWindow(context.container), {
					throwOnError: false
				})])
				: [];
			if (hasMath && markedExtensions.length === 0) {
				MarkedKatexSupport.loadExtension(dom.getWindow(context.container))
					.then(() => {
						if (!store.isDisposed) {
							this.renderMarkdown();
						}
					})
					.catch(e => console.error('Failed to load MarkedKatexSupport extension:', e));
			}

			// Request code blocks are sized from the row width, so count the blockquotes they are rendered in.
			// Response quotes get a Copy button, so collect the Markdown of those outside other quotes.
			let blockquoteDepth = 0;
			const copyableQuotes: string[] | undefined = this.rendererOptions.copyQuotes && isResponseVM(element) && !element.errorDetails?.responseIsFiltered ? [] : undefined;
			let hasRawHtmlQuote = false;
			if (isRequestVM(element) || copyableQuotes) {
				markedExtensions.push({
					extensions: [{
						name: 'blockquote',
						renderer(token) {
							const quote = token as Tokens.Blockquote;
							if (!blockquoteDepth) {
								copyableQuotes?.push(quote.text);
							}
							blockquoteDepth++;
							try {
								return this.parser.renderer.blockquote(quote);
							} finally {
								blockquoteDepth--;
							}
						},
					}],
					// A quote written as raw HTML has no Markdown to copy, and one that wraps a Markdown quote would
					// copy only that, so then no quote gets a button
					walkTokens: copyableQuotes && content.supportHtml ? token => {
						if (token.type === 'html' && /<blockquote\b/i.test(token.raw)) {
							hasRawHtmlQuote = true;
						}
					} : undefined,
				});
			}

			// Enables github-flavored-markdown + line breaks with single newlines
			// (which matches typical expectations but isn't "proper" in markdown)
			const markedOpts: MarkdownRendererMarkedOptions = {
				gfm: true,
				breaks: true,
			};

			const configuredUriTransformer = markdownRenderOptions?.transformUri;
			const fileImages = new ResourceSet();
			const resolveUri = (href: string, kind: 'link' | 'image') => this.chatSessionsService.resolveChatResponseUri(element.sessionResource, href, kind);
			const transformUri = isResponseVM(element)
				? (href: string, kind: 'link' | 'image') => {
					const mapped = resolveUri(configuredUriTransformer?.(href, kind) ?? href, kind);
					const file = kind === 'image' ? getChatMarkdownImageFile(this.markdown.content, mapped, target => resolveUri(target, kind)) : undefined;
					if (file) {
						fileImages.add(file);
					}
					return mapped;
				}
				: configuredUriTransformer;
			const result = store.add(renderer.render(this.markdown.content, {
				fillInIncompleteTokens,
				codeBlockRendererSync: (languageId, text, raw) => {
					const isCodeBlockComplete = !isResponseVM(context.element) || context.element.isComplete || !raw || codeblockHasClosingBackticks(raw);
					const hasChatOutputRenderer = !!languageId
						&& this.chatOutputRendererService.hasCodeBlockRenderer(languageId);
					if ((!text || (isResponseVM(element) && text.startsWith('<vscode_codeblock_uri') && !text.includes('\n')))
						&& !isCodeBlockComplete
						&& !hasChatOutputRenderer) {
						const hideEmptyCodeblock = $('div');
						hideEmptyCodeblock.style.display = 'none';
						return hideEmptyCodeblock;
					}
					if (languageId === 'diff' && raw && this.rendererOptions.allowInlineDiffs) {
						const match = raw.match(/^```diff:(\w+)/);
						if (match && isResponseVM(context.element)) {
							const actualLanguageId = match[1];
							const codeBlockUri = extractCodeblockUrisFromText(text);
							const { before, after } = parseUnifiedDiff(codeBlockUri?.textWithoutResult ?? text);
							const diffData: IMarkdownDiffBlockData = {
								element: context.element,
								codeBlockIndex: globalCodeBlockIndexStart++,
								languageId: actualLanguageId,
								beforeContent: before,
								afterContent: after,
								codeBlockResource: codeBlockUri?.uri,
								isReadOnly: true,
								horizontalPadding: this.rendererOptions.horizontalPadding,
							};
							const diffPart = this.instantiationService.createInstance(MarkdownDiffBlockPart, diffData, context.diffEditorPool, context.currentWidth.get());
							const ref: IDisposableReference<MarkdownDiffBlockPart> = {
								object: diffPart,
								isStale: () => false,
								dispose: () => diffPart.dispose()
							};
							this.allRefs.push(ref);
							store.add(ref);
							return diffPart.element;
						}
					}
					if (languageId === 'vscode-extensions') {
						const chatExtensions = store.add(instantiationService.createInstance(ChatExtensionsContentPart, { kind: 'extensions', extensions: text.split(',') }));
						return chatExtensions.domNode;
					}
					const globalIndex = globalCodeBlockIndexStart++;
					let codeBlockText = text;
					const extractedVulns = extractVulnerabilitiesFromText(text);
					codeBlockText = fixCodeText(extractedVulns.newText, languageId);
					const vulns = extractedVulns.vulnerabilities;

					let codemapperUri: URI | undefined;
					let isEdit: boolean | undefined;
					const inlineCodeblockUri = isResponseVM(element) && !this.markdown.codeblockUri ? extractCodeblockUrisFromText(codeBlockText) : undefined;
					const codeblockUri = isResponseVM(element) ? this.markdown.codeblockUri ?? inlineCodeblockUri : undefined;
					if (codeblockUri) {
						codemapperUri = codeblockUri.uri;
						isEdit = codeblockUri.isEdit;
						codeBlockText = inlineCodeblockUri?.textWithoutResult ?? codeBlockText;
					}

					const hideToolbar = isResponseVM(element) && element.errorDetails?.responseIsFiltered;
					const renderOptions = {
						...this.rendererOptions.codeBlockRenderOptions,
					};
					if (hideToolbar !== undefined) {
						renderOptions.hideToolbar = hideToolbar;
					}
					if (blockquoteDepth && isRequestVM(element)) {
						renderOptions.reserveWidth = (renderOptions.reserveWidth ?? 0) + blockquoteDepth * BLOCKQUOTE_HORIZONTAL_INSET;
					}
					const codeBlockInfo: ICodeBlockData = { languageId, text: codeBlockText, codeBlockIndex: globalIndex, element, parentContextKeyService: contextKeyService, vulns, codemapperUri, renderOptions, chatSessionResource: element.sessionResource };
					const baseCodeBlockInfo = {
						ownerMarkdownPartId: this.codeblocksPartId,
						codeBlockIndex: globalIndex,
						elementId: element.id,
						chatSessionResource: element.sessionResource,
						languageId,
						editDeltaInfo: EditDeltaInfo.fromText(text),
					};

					if (element.isCompleteAddedRequest || !codemapperUri || !isEdit) {
						if (this.rendererOptions.renderHtmlPreviews && isResponseVM(element) && !hideToolbar
							&& !codemapperUri && isHtmlPreviewCodeBlock(languageId, raw)) {
							const reuseKey = CodeBlockPart.poolKey(element.id, globalIndex);
							let ref = reusableHtmlPreviewRefs.get(reuseKey);
							if (ref?.object.hasSameContent(codeBlockText)) {
								reusableHtmlPreviewRefs.delete(reuseKey);
							} else {
								const preview = this.instantiationService.createInstance(ChatHtmlPreviewPart, codeBlockInfo, context, this.editorPool, () => this._onDidChangeHeight.fire());
								ref = { object: preview, isStale: () => false, dispose: () => preview.dispose() };
							}
							this.allRefs.push(ref);
							store.add(ref);
							const preview = ref.object;
							this._codeblocks.push({
								...baseCodeBlockInfo,
								codemapperUri: undefined,
								isStreamingEdit: false,
								get uri() { return preview.uri; },
								get isFocused() { return preview.isFocused; },
								focus() { preview.focus(); },
								reveal() { return preview.reveal(); },
							});
							return preview.element;
						}

						// Work presentations and native components render as parts that show either a visual or its source.
						const rendersRichBlocks = isResponseVM(element) && !hideToolbar && !codemapperUri;
						const workPresentations = rendersRichBlocks ? this.rendererOptions.workPresentations : undefined;
						const nativeComponents = rendersRichBlocks ? this.rendererOptions.nativeComponents : undefined;
						const nativeComponentsFenceInfo = nativeComponents && getNativeComponentsFenceInfo(languageId, raw);
						const onDidChangeHeight = () => this._onDidChangeHeight.fire();
						const richBlock = workPresentations && isWorkPresentationCodeBlock(languageId, raw)
							? { fenceInfo: WORK_PRESENTATION_LANGUAGE_ID, createPart: () => workPresentations.createPart(this.instantiationService, codeBlockInfo, context, this.editorPool, onDidChangeHeight) }
							: nativeComponents && nativeComponentsFenceInfo !== undefined
								? { fenceInfo: nativeComponentsFenceInfo, createPart: () => nativeComponents.createPart(this.instantiationService, codeBlockInfo, nativeComponentsFenceInfo, context, this.editorPool, onDidChangeHeight) }
								: undefined;
						if (richBlock) {
							const reuseKey = CodeBlockPart.poolKey(element.id, globalIndex);
							let ref = reusableNativeComponentsRefs.get(reuseKey);
							if (ref?.object.hasSameContent(codeBlockText, richBlock.fenceInfo)) {
								reusableNativeComponentsRefs.delete(reuseKey);
							} else {
								const part = richBlock.createPart();
								ref = { object: part, isStale: () => false, dispose: () => part.dispose() };
							}
							this.nativeComponentsRefs.set(reuseKey, ref);
							this.allRefs.push(ref);
							store.add(ref);
							const part = ref.object;
							this._codeblocks.push({
								...baseCodeBlockInfo,
								codemapperUri: undefined,
								isStreamingEdit: false,
								get uri() { return part.uri; },
								get isFocused() { return part.isFocused; },
								focus() { part.focus(); },
								reveal() { return part.reveal(); },
							});
							return part.element;
						}

						if (hasChatOutputRenderer) {
							const ref = this.renderChatOutputCodeBlock(languageId, codeBlockText, globalIndex, context, isCodeBlockComplete, reusableOutputCodeBlockRefs);
							this._codeblocks.push({
								...baseCodeBlockInfo,
								codemapperUri: codeBlockInfo.codemapperUri,
								isStreamingEdit: false,
								get uri() {
									return undefined;
								},
								focus() {
									ref.object.focus();
								},
							});
							store.add(ref);
							return ref.object.element;
						}

						const ref = this.renderCodeBlock(codeBlockInfo, currentWidthDelegate());
						this._codeblocks.push({
							...baseCodeBlockInfo,
							codemapperUri: codeBlockInfo.codemapperUri,
							isStreamingEdit: false,
							get uri() {
								return ref.object.uri;
							},
							focus() {
								ref.object.focus();
							},
						});
						store.add(ref);
						return ref.object.element;
					}

					const requestId = isRequestVM(element) ? element.id : element.requestId;
					const ref = this.renderCodeBlockPill(element.sessionResource, requestId, inUndoStop, codemapperUri);
					this._codeblocks.push({
						...baseCodeBlockInfo,
						codemapperUri,
						isStreamingEdit: !isCodeBlockComplete,
						get uri() {
							return undefined;
						},
						focus() {
							return ref.object.element.focus();
						},
					});
					store.add(ref);
					return ref.object.element;
				},
				markedOptions: markedOpts,
				...markdownRenderOptions,
				markedExtensions: [...markedExtensions, ...(markdownRenderOptions?.markedExtensions ?? [])],
				sanitizerConfig: {
					...(renderMath
						? MarkedKatexSupport.getSanitizerOptions({ allowedTags: allowedChatMarkdownHtmlTags, allowedAttributes: allowedMarkdownHtmlAttributes })
						: { allowedTags: { override: allowedChatMarkdownHtmlTags } }),
					...markdownRenderOptions?.sanitizerConfig,
					allowedMediaSchemes: { augment: [AGENT_HOST_SCHEME] },
					remoteImageIsAllowed: uri => fileImages.has(uri),
				},
				asyncRenderCallback: () => {
					markdownRenderOptions?.asyncRenderCallback?.();
					this._onDidChangeHeight.fire();
				},
				transformUri,
			}, this.domNode));

			// Ideally this would happen earlier, but we need to parse the markdown.
			if (isResponseVM(element) && !element.model.codeBlockInfos && element.model.isComplete) {
				element.model.initializeCodeBlockInfos(this._codeblocks.map(info => {
					return {
						suggestionId: this.aiEditTelemetryService.createSuggestionId({
							presentation: 'codeBlock',
							feature: 'sideBarChat',
							editDeltaInfo: info.editDeltaInfo,
							languageId: info.languageId,
							modeId: element.model.request?.modeInfo?.telemetryModeId,
							modelId: element.model.request?.modelId,
							applyCodeBlockSuggestionId: undefined,
							source: undefined,
							sourceRequestId: undefined,
							isAgentHostSession: isAgentHostSessionResource(element.sessionResource),
							provider: getAgentHostProviderForTelemetry(getChatSessionType(element.sessionResource), this.chatSessionsService),
						})
					};
				}));
			}

			store.add(markdownDecorationsRenderer.walkTreeAndAnnotateReferenceLinks(this.markdown, result.element, this.rendererOptions.renderInlineAttachment));
			store.add(this.hookUpImages(result.element, fileImages, element.sessionResource, element.id));
			if (copyableQuotes?.length && !hasRawHtmlQuote) {
				store.add(addQuoteCopyButtons(this.domNode, {
					quotes: copyableQuotes,
					getMarkdown: () => this.markdown.content.value,
					focusedQuote,
					clipboardService: this.clipboardService,
					hoverDelegate: this.quoteHoverDelegate.value,
				}));
			}

			const layoutParticipants = new Lazy(() => {
				const observer = store.add(new dom.DisposableResizeObserver('ChatMarkdownContentPart.mathLayout', () => this.mathLayoutParticipants.forEach(layout => layout()), undefined, { resizeObserverCtor: this.rendererOptions.resizeObserverCtor }));
				store.add(observer.observe(this.domNode));
				return this.mathLayoutParticipants;
			});

			// Make katex blocks horizontally scrollable
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			for (const katexBlock of this.domNode.querySelectorAll('.katex-display')) {
				if (!dom.isHTMLElement(katexBlock)) {
					continue;
				}

				const scrollable = new DomScrollableElement(katexBlock.cloneNode(true) as HTMLElement, {
					vertical: ScrollbarVisibility.Hidden,
					horizontal: ScrollbarVisibility.Auto,
				});
				store.add(scrollable);
				katexBlock.replaceWith(scrollable.getDomNode());

				layoutParticipants.value.add(() => { scrollable.scanDomNode(); });
				scrollable.scanDomNode();
			}

			store.add(wrapTablesWithScrollable(this.domNode, layoutParticipants));
			this.domNode.classList.toggle('chat-markdown-has-code-block', this.allRefs.some(ref => ref.object instanceof CodeBlockPart));
			dispose(reusableOutputCodeBlockRefs.values());
			dispose(reusableHtmlPreviewRefs.values());
			dispose(reusableNativeComponentsRefs.values());
			this._onDidChangeCodeblocks.fire();
		};

		// Always render immediately
		this.renderMarkdown();

		// Seed the morpher *after* the initial render so it captures
		// the correct markdown baseline. Pass `animateInitial: true`
		// so the initial DOM children receive the entrance animation —
		// this is important when a markdown part first appears (e.g.
		// after thinking content) and already contains visible content.
		this._incrementalMorpher?.seed(markdown.content.value, /* animateInitial */ true);
	}

	override dispose(): void {
		super.dispose();

		dispose(this.allRefs);
		this.allRefs.length = 0;
		this.nativeComponentsRefs.clear();
	}

	/**
	 * Adds image copy menus and makes file images open, drag, and offer actions like file links.
	 */
	private hookUpImages(element: HTMLElement, fileImages: ResourceSet, sessionResource: URI, responseId: string): IDisposable {
		const store = new DisposableStore();
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		for (const image of element.querySelectorAll('img')) {
			const source = image.dataset.src;
			const resource = source ? URI.parse(source) : undefined;
			const fileResource = resource && fileImages.has(resource) ? resource : undefined;
			image.tabIndex = 0;
			if (!image.alt) {
				image.setAttribute('aria-label', localize('chat.markdownImage.label', "Image"));
			}
			store.add(this.instantiationService.invokeFunction(accessor => hookUpResourceContextMenu(accessor, image, fileResource, MenuId.ChatImageContext, createChatImageCopyActions(accessor, image, fileResource))));
			if (!resource || !fileImages.has(resource) || image.closest('a')) {
				continue;
			}

			image.style.cursor = 'pointer';
			image.setAttribute('role', 'button');
			image.setAttribute('aria-label', localize('chat.markdownImage.open', "Open image {0}", image.alt || basename(resource)));
			store.add(registerOpenEditorListeners(image, async options => {
				if (this.configurationService.getValue<boolean>(ChatConfiguration.ImageCarouselEnabled)) {
					await this.chatImageCarouselService.openCarouselAtResource(resource, undefined, { sessionResource, imageId: getChatMarkdownImageId(responseId, resource) });
				} else {
					await this.openerService.open(resource, { fromUserGesture: true, editorOptions: options.editorOptions, openToSide: options.openToSide });
				}
			}));
			store.add(dom.addDisposableListener(image, dom.EventType.DRAG_START, e => {
				// The browser's image data names a transport URL that drop targets cannot resolve
				e.dataTransfer?.clearData();
				this.instantiationService.invokeFunction(accessor => fillEditorsDragData(accessor, [resource], e));
			}));
		}
		return store;
	}

	private renderCodeBlockPill(sessionResource: URI, requestId: string, inUndoStop: string | undefined, codemapperUri: URI): IDisposableReference<CollapsedCodeBlock> {
		const codeBlock = this.instantiationService.createInstance(CollapsedCodeBlock, sessionResource, requestId, inUndoStop);
		const diffListenerStore = new DisposableStore();
		const ref: IDisposableReference<CollapsedCodeBlock> = {
			object: codeBlock,
			isStale: () => false,
			dispose: () => {
				codeBlock.dispose();
				diffListenerStore.dispose();
			}
		};

		// Push to allRefs and register the diff listener before calling render(),
		// since diff observables may fire synchronously when the editing session
		// already has finalized diff data (e.g. on session restore).
		this.allRefs.push(ref);
		diffListenerStore.add(codeBlock.onDidChangeDiff(() => this.fireAggregatedDiff()));
		codeBlock.render(codemapperUri);
		return ref;
	}

	private renderChatOutputCodeBlock(
		identifier: string,
		text: string,
		codeBlockIndex: number,
		context: IChatContentPartRenderContext,
		isComplete: boolean,
		reusableOutputCodeBlockRefs: Map<string, IDisposableReference<ChatOutputCodeBlockPart>>,
	): IDisposableReference<ChatOutputCodeBlockPart> {
		const reuseKey = ChatOutputCodeBlockPart.reuseKey(context.element.id, codeBlockIndex, identifier);
		const reusableRef = reusableOutputCodeBlockRefs.get(reuseKey);
		if (reusableRef?.object.hasSameContent(identifier, text, isComplete)) {
			reusableOutputCodeBlockRefs.delete(reuseKey);
			this.allRefs.push(reusableRef);
			return reusableRef;
		}

		const codeBlock = this.instantiationService.createInstance(
			ChatOutputCodeBlockPart,
			identifier,
			text,
			codeBlockIndex,
			context,
			isComplete,
			() => this._onDidChangeHeight.fire()
		);
		const ref: IDisposableReference<ChatOutputCodeBlockPart> = {
			object: codeBlock,
			isStale: () => false,
			dispose: () => codeBlock.dispose()
		};
		this.allRefs.push(ref);
		return ref;
	}

	private fireAggregatedDiff(): void {
		let totalAdded = 0;
		let totalRemoved = 0;
		const resources: IChatContentPartDiffData['resources'][number][] = [];
		for (const ref of this.allRefs) {
			if (ref.object instanceof CollapsedCodeBlock && ref.object.diff) {
				const diff = ref.object.diff;
				totalAdded += diff.added;
				totalRemoved += diff.removed;
				resources.push({
					resource: diff.modifiedURI,
					originalURI: diff.originalURI,
					modifiedURI: diff.isDeleted ? undefined : diff.modifiedSnapshotURI ?? diff.modifiedURI,
				});
			}
		}
		this._diffData = { added: totalAdded, removed: totalRemoved, resources };
		this._onDidChangeDiff.fire(this._diffData);
	}

	private renderCodeBlock(data: ICodeBlockData, currentWidth: number): IDisposableReference<CodeBlockPart> {
		const key = CodeBlockPart.poolKey(data.element.id, data.codeBlockIndex);
		const ref = this.editorPool.get(key);
		this.allRefs.push(ref);
		ref.object.render(data, currentWidth);

		// There is a scenario where request code block content changes without a ResizeObserver callback.
		// Work around it with this targeted onDidHeightChange. But this pattern generally shouldn't be necessary and
		// shouldn't be copied elsewhere.
		if (!this._store.isDisposed && isRequestVM(data.element)) {
			this._onDidChangeHeight.fire();
		}

		return ref;
	}

	hasSameContent(other: IChatProgressRenderableResponseContent): boolean {
		if (other.kind !== 'markdownContent' || other.codeblockUri !== this.markdown.codeblockUri) {
			return false;
		}

		if (other.content.value === this.markdown.content.value && equalsInlineReferences(other.inlineReferences, this.markdown.inlineReferences)) {
			return true;
		}

		// If we are streaming in code shown in an edit pill, do not re-render the entire content as long as it's coming in
		const lastCodeblock = this._codeblocks.at(-1);
		if (lastCodeblock && lastCodeblock.codemapperUri !== undefined && lastCodeblock.isStreamingEdit) {
			return other.content.value.lastIndexOf('```') === this.markdown.content.value.lastIndexOf('```');
		}

		return false;
	}

	get isRenderComplete(): boolean {
		return this._incrementalMorpher?.isDrained ?? true;
	}

	/** Attempts an append-only update, preserving rendered code blocks even when streaming animations are disabled. */
	tryIncrementalUpdate(newMarkdown: IChatMarkdownContent): boolean {
		if (newMarkdown.codeblockUri !== this.markdown.codeblockUri || !equalsInlineReferences(newMarkdown.inlineReferences, this.markdown.inlineReferences)) {
			return false;
		}

		if (!this._incrementalMorpher) {
			// Parts render again in place to keep rendered blocks, and a focused quote Copy button, which a new part would lose
			const keepsPart = this.nativeComponentsRefs.size > 0
				|| this.allRefs.some(ref => ref.object instanceof ChatOutputCodeBlockPart || ref.object instanceof ChatHtmlPreviewPart)
				|| getFocusedQuoteCopyButton(this.domNode) !== undefined;
			if (keepsPart && newMarkdown.content.value.startsWith(this.markdown.content.value)) {
				const previousMarkdown = this.markdown;
				this.markdown = newMarkdown;
				try {
					this.renderMarkdown();
				} catch (error) {
					// Leave the part describing what is actually rendered so the next update rebuilds it.
					this.markdown = previousMarkdown;
					throw error;
				}
				return true;
			}
			return false;
		}

		const success = this._incrementalMorpher.tryMorph(newMarkdown.content.value);

		if (success) {
			// Update the stored markdown so hasSameContent() returns true
			// for subsequent diffs with the same content, allowing the
			// progressive render to detect "caught up" and "complete" states.
			this.markdown = newMarkdown;
		}

		return success;
	}

	/**
	 * Forward the stream's word-rate estimate to the morpher's buffer.
	 */
	updateStreamRate(rate: number, isComplete: boolean): void {
		this._incrementalMorpher?.updateStreamRate(rate, isComplete);
	}

	layout(width: number): void {
		this.allRefs.forEach((ref, index) => {
			if (ref.object instanceof CodeBlockPart) {
				ref.object.layout(width);
			} else if (ref.object instanceof ChatOutputCodeBlockPart || ref.object instanceof ChatHtmlPreviewPart) {
				ref.object.layout(width);
			} else if (ref.object instanceof MarkdownDiffBlockPart) {
				ref.object.layout(width);
			} else if (ref.object instanceof CollapsedCodeBlock) {
				const codeblockModel = this._codeblocks[index];
				if (codeblockModel.codemapperUri && !isEqual(ref.object.uri, codeblockModel.codemapperUri)) {
					ref.object.render(codeblockModel.codemapperUri);
				}
			}
		});

		this.nativeComponentsRefs.forEach(ref => ref.object.layout(width));
		this.mathLayoutParticipants.forEach(layout => layout());
	}

	onDidRemount(): void {
		for (const ref of this.allRefs) {
			if (ref.object instanceof CodeBlockPart || ref.object instanceof ChatOutputCodeBlockPart || ref.object instanceof ChatHtmlPreviewPart) {
				ref.object.onDidRemount();
			}
		}
		this.nativeComponentsRefs.forEach(ref => ref.object.onDidRemount());
	}

	addDisposable(disposable: IDisposable): void {
		this._register(disposable);
	}
}

function equalsInlineReferences(a: Record<string, IChatContentInlineReference> | undefined, b: Record<string, IChatContentInlineReference> | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b) {
		return !a && !b;
	}

	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) {
		return false;
	}

	return aKeys.every(key => equalsInlineReference(a[key], b[key]));
}

function equalsInlineReference(a: IChatContentInlineReference | undefined, b: IChatContentInlineReference | undefined): boolean {
	if (!a || !b) {
		return !a && !b;
	}

	return a.resolveId === b.resolveId
		&& a.name === b.name
		&& equalsInlineReferenceValue(a.inlineReference, b.inlineReference);
}

type InlineReferenceValue = IChatContentInlineReference['inlineReference'];
type WorkspaceSymbolInlineReference = Extract<InlineReferenceValue, { name: string; location: unknown }>;
type WorkspaceSymbolComparer = (a: WorkspaceSymbolInlineReference, b: WorkspaceSymbolInlineReference) => boolean;

const workspaceSymbolComparers: { readonly [K in keyof WorkspaceSymbolInlineReference]-?: WorkspaceSymbolComparer } = {
	name: (a, b) => a.name === b.name,
	containerName: (a, b) => a.containerName === b.containerName,
	kind: (a, b) => a.kind === b.kind,
	tags: (a, b) => equalsSymbolTags(a.tags, b.tags),
	location: (a, b) => isEqual(a.location.uri, b.location.uri) && Range.equalsRange(a.location.range, b.location.range),
};

const workspaceSymbolComparerKeys = Object.keys(workspaceSymbolComparers) as (keyof WorkspaceSymbolInlineReference)[];

function equalsInlineReferenceValue(a: InlineReferenceValue, b: InlineReferenceValue): boolean {
	if (URI.isUri(a) || URI.isUri(b)) {
		return URI.isUri(a) && URI.isUri(b) && isEqual(a, b);
	}
	if (isLocation(a) || isLocation(b)) {
		return isLocation(a) && isLocation(b) && isEqual(a.uri, b.uri) && Range.equalsRange(a.range, b.range);
	}

	return equalsWorkspaceSymbol(a, b);
}

function equalsWorkspaceSymbol(a: WorkspaceSymbolInlineReference, b: WorkspaceSymbolInlineReference): boolean {
	return workspaceSymbolComparerKeys.every(key => workspaceSymbolComparers[key](a, b));
}

function equalsSymbolTags(a: readonly SymbolTag[] | undefined, b: readonly SymbolTag[] | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b || a.length !== b.length) {
		return false;
	}
	return a.every((tag, index) => tag === b[index]);
}

export function codeblockHasClosingBackticks(str: string): boolean {
	str = str.trim();
	return !!str.match(/\n```+$/);
}

class ChatOutputCodeBlockPart extends Disposable {

	static reuseKey(elementId: string, codeBlockIndex: number, identifier: string): string {
		return `${elementId}/${codeBlockIndex}/${identifier.toLowerCase()}`;
	}

	readonly element: HTMLElement;
	readonly reuseKey: string;

	private readonly _disposeCts = this._register(new CancellationTokenSource());
	private readonly _renderedOutputPart = this._register(new MutableDisposable<RenderedOutputPart>());

	constructor(
		private readonly identifier: string,
		private readonly text: string,
		codeBlockIndex: number,
		private readonly context: IChatContentPartRenderContext,
		private readonly isComplete: boolean,
		private readonly onDidChangeHeight: () => void,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatOutputRendererService private readonly chatOutputRendererService: IChatOutputRendererService,
		@IChatOutputPartStateCache private readonly stateCache: IChatOutputPartStateCache,
	) {
		super();
		this.reuseKey = ChatOutputCodeBlockPart.reuseKey(context.element.id, codeBlockIndex, identifier);

		const title = localize('chat.renderedCodeBlockLabel', "Rendered code block {0}", codeBlockIndex + 1);
		this.element = $('.interactive-result-code-block.chat-output-code-block.tool-output-part');
		this.element.tabIndex = -1;
		this.element.ariaLabel = title;

		const parent = $('.webview-output');
		parent.style.maxHeight = '80vh';
		parent.style.minHeight = '38px';
		this.element.appendChild(parent);

		const stateCacheKey = `codeBlock/${context.element.sessionResource.toString()}/${context.element.id}/${codeBlockIndex}/${identifier.toLowerCase()}`;
		const partState: IOutputPartState = this.stateCache.get(stateCacheKey) ?? { height: 0 };
		this.stateCache.set(stateCacheKey, partState);
		if (partState.height) {
			parent.style.height = `${partState.height}px`;
		}

		const progressMessage = $('span');
		progressMessage.textContent = localize('chat.codeBlockOutputRendering', "Rendering code block...");
		const progressPart = this._register(this.instantiationService.createInstance(ChatProgressSubPart, progressMessage, ThemeIcon.modify(Codicon.loading, 'spin'), undefined));
		parent.appendChild(progressPart.domNode);
		if (!isComplete) {
			this.onDidChangeHeight();
			return;
		}

		this.chatOutputRendererService.renderCodeBlock(identifier, new TextEncoder().encode(text), parent, {
			webviewState: partState.webviewState,
			title,
			chatSessionResource: this.context.element.sessionResource,
		}, this._disposeCts.token).then(renderedItem => {
			if (this._disposeCts.token.isCancellationRequested) {
				renderedItem.dispose();
				return;
			}

			this._renderedOutputPart.value = renderedItem;
			progressPart.domNode.remove();
			parent.style.minHeight = '';
			this.onDidChangeHeight();

			this._register(renderedItem.webview.onDidUpdateState(e => {
				partState.webviewState = e;
			}));

			this._register(renderedItem.onDidChangeHeight(newHeight => {
				partState.height = newHeight;
				this.onDidChangeHeight();
			}));
			this._register(this.context.onDidChangeVisibility(visible => {
				if (visible) {
					renderedItem.reinitialize();
				}
			}));
		}, error => {
			if (isCancellationError(error)) {
				return;
			}

			console.error('Error rendering chat code block:', error);
			progressPart.domNode.replaceWith(this.renderError(error));
			parent.style.minHeight = '';
			this.onDidChangeHeight();
		});
	}

	hasSameContent(identifier: string, text: string, isComplete: boolean): boolean {
		return identifier.toLowerCase() === this.identifier.toLowerCase()
			&& text === this.text
			&& isComplete === this.isComplete;
	}

	override dispose(): void {
		this._disposeCts.dispose(true);
		super.dispose();
	}

	layout(width: number): void {
		this.element.style.maxWidth = `${width}px`;
	}

	onDidRemount(): void {
		this._renderedOutputPart.value?.reinitialize();
	}

	focus(): void {
		const webview = this._renderedOutputPart.value?.webview;
		if (webview) {
			webview.focus();
		} else {
			this.element.focus();
		}
	}

	private renderError(error: Error): HTMLElement {
		const errorNode = $('.output-error');

		const errorHeaderNode = $('.output-error-header');
		dom.append(errorNode, errorHeaderNode);

		const iconElement = $('div');
		iconElement.classList.add(...ThemeIcon.asClassNameArray(Codicon.error));
		errorHeaderNode.append(iconElement);

		const errorTitleNode = $('.output-error-title');
		errorTitleNode.textContent = localize('chat.codeBlockOutputError', "Error rendering the code block");
		errorHeaderNode.append(errorTitleNode);

		const errorMessageNode = $('.output-error-details');
		errorMessageNode.textContent = error?.message || String(error);
		errorNode.append(errorMessageNode);

		return errorNode;
	}
}

export class CollapsedCodeBlock extends ChatEditPillElement {

	private currentDiff: IEditSessionEntryDiff | undefined;
	get diff(): IEditSessionEntryDiff | undefined {
		return this.currentDiff;
	}

	private readonly _onDidChangeDiff = this._register(new Emitter<IEditSessionEntryDiff>());
	readonly onDidChangeDiff: Event<IEditSessionEntryDiff> = this._onDidChangeDiff.event;

	private readonly progressStore = this._store.add(new DisposableStore());

	constructor(
		private readonly sessionResource: URI,
		private readonly requestId: string,
		private readonly inUndoStop: string | undefined,
		@ILabelService labelService: ILabelService,
		@IEditorService private readonly editorService: IEditorService,
		@IModelService modelService: IModelService,
		@ILanguageService languageService: ILanguageService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IMenuService private readonly menuService: IMenuService,
		@IHoverService hoverService: IHoverService,
		@IChatService private readonly chatService: IChatService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ITextModelService private readonly textModelService: ITextModelService,
	) {
		super(labelService, modelService, languageService, hoverService);

		this._register(this.onDidClick(e => this.showDiff(e)));
		this._register(this.onDidContextMenu(event => {
			this.contextMenuService.showContextMenu({
				contextKeyService: this.contextKeyService,
				getAnchor: () => event,
				getActions: () => {
					if (!this.uri) {
						return [];
					}
					const menu = this.menuService.getMenuActions(MenuId.ChatEditingCodeBlockContext, this.contextKeyService, {
						arg: {
							sessionResource: this.sessionResource,
							requestId: this.requestId,
							uri: this.uri,
							stopId: this.inUndoStop,
						} satisfies ChatEditingActionContext,
					});
					return getFlatContextMenuActions(menu);
				},
			});
		}));
	}

	private async showDiff({ editorOptions: options, openToSide }: IOpenEditorOptions): Promise<void> {
		const group = openToSide ? SIDE_GROUP : undefined;
		if (this.currentDiff) {
			// If the change is a pure addition into a file whose original version did not
			// exist or was empty, there is nothing meaningful to diff against. Open the
			// file in a normal editor instead of a diff editor.
			if (this.currentDiff.removed === 0 && await isResourceContentEmpty(this.textModelService, this.currentDiff.originalURI) && this.uri) {
				this.editorService.openEditor({ resource: this.uri, options }, group);
				return;
			}
			this.editorService.openEditor({
				original: { resource: this.currentDiff.originalURI },
				modified: { resource: this.currentDiff.modifiedURI },
				options
			}, group);
		} else if (this.uri) {
			this.editorService.openEditor({ resource: this.uri, options }, group);
		}
	}

	/**
	 * @param uri URI of the file on-disk being changed
	 */
	render(uri: URI): void {
		this.progressStore.clear();

		this.setUri(uri);
		this.setStatus(undefined, '');
		this.setLabelDetail('');
		this.setProgressFill(undefined);

		const session = this.chatService.getSession(this.sessionResource);
		const editSession = session?.editingSession;
		if (!editSession) {
			return;
		}

		const diffObservable = derived(reader => {
			const entry = editSession.readEntry(uri, reader);
			return entry && editSession.getEntryDiffBetweenStops(entry.modifiedURI, this.requestId, this.inUndoStop);
		}).map((d, r) => d?.read(r));

		const isStreaming = derived(r => {
			const entry = editSession.readEntry(uri, r);
			const currentlyModified = entry?.isCurrentlyBeingModifiedBy.read(r);
			return !!currentlyModified && currentlyModified.responseModel?.requestId === this.requestId && currentlyModified.undoStopId === this.inUndoStop;
		});

		// Set the icon/classes while edits are streaming
		const iconText = this.labelService.getUriBasenameLabel(uri);
		this.progressStore.add(autorun(r => {
			if (isStreaming.read(r)) {
				const codicon = ThemeIcon.modify(Codicon.loading, 'spin');
				this.setStatus(codicon, localize('chat.codeblock.applyingEdits', 'Applying edits'));
				const entry = editSession.readEntry(uri, r);
				const rwRatio = Math.floor((entry?.rewriteRatio.read(r) || 0) * 100);

				const showAnimation = this.configurationService.getValue<boolean>(ChatConfiguration.ShowCodeBlockProgressAnimation);
				if (showAnimation) {
					this.setProgressFill(rwRatio);
					this.setLabelDetail('');
				} else {
					this.setProgressFill(undefined);
					this.setLabelDetail(rwRatio === 0 || !rwRatio ? localize('chat.codeblock.generating', "Generating edits...") : localize('chat.codeblock.applyingPercentage', "({0}%)...", rwRatio));
				}
			} else {
				this.setStatus(Codicon.check, localize('chat.codeblock.edited', 'Edited'));
				this.setProgressFill(undefined);
				this.setLabelDetail('');
			}
		}));

		// Render the +/- diff
		this.progressStore.add(autorunSelfDisposable(r => {
			const changes = diffObservable.read(r);
			if (changes === undefined) {
				return;
			}

			if (changes && !changes?.identical && !changes?.quitEarly) {
				this.currentDiff = changes;
				this._onDidChangeDiff.fire(changes);
				this.setDiff({ added: changes.added, removed: changes.removed });
				const insertionsFragment = changes.added === 1 ? localize('chat.codeblock.insertions.one', "1 insertion") : localize('chat.codeblock.insertions', "{0} insertions", changes.added);
				const deletionsFragment = changes.removed === 1 ? localize('chat.codeblock.deletions.one', "1 deletion") : localize('chat.codeblock.deletions', "{0} deletions", changes.removed);
				this.setAriaLabel(localize('summary', 'Edited {0}, {1}, {2}', iconText, insertionsFragment, deletionsFragment));

				// No need to keep updating once we get the diff info
				if (changes.isFinal) {
					r.dispose();
				}
			}
		}));
	}
}

function fixCodeText(text: string, languageId: string | undefined): string {
	if (languageId === 'php') {
		// <?php or short tag version <?
		if (!text.trim().startsWith('<?')) {
			return `<?php\n${text}`;
		}
	}

	return text;
}
