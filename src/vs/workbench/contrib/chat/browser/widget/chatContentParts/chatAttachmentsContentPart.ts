/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { IHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { basename } from '../../../../../../base/common/path.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ResourceLabels } from '../../../../../browser/labels.js';
import { getImageAttachmentLimit, IChatRequestVariableEntry, isAgentHostCompletionVariableEntry, isBrowserViewVariableEntry, isDebugSessionVariableEntry, isElementVariableEntry, isImageVariableEntry, isNotebookOutputVariableEntry, isPasteVariableEntry, isPromptFileVariableEntry, isPromptTextVariableEntry, isSCMHistoryItemChangeRangeVariableEntry, isSCMHistoryItemChangeVariableEntry, isSCMHistoryItemVariableEntry, isTerminalVariableEntry, isTestResultVariableEntry, isWorkspaceVariableEntry, OmittedState } from '../../../common/attachments/chatVariableEntries.js';
import { ChatResponseReferencePartStatusKind, IChatContentReference } from '../../../common/chatService/chatService.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, isAutoLanguageModel } from '../../../common/languageModels.js';
import { DefaultChatAttachmentWidget, DebugSessionAttachmentWidget, ElementChatAttachmentWidget, FileAttachmentWidget, ImageAttachmentWidget, IChatImageBase64Data, BrowserViewAttachmentWidget, NotebookCellOutputChatAttachmentWidget, PasteAttachmentWidget, PromptFileAttachmentWidget, PromptTextAttachmentWidget, SCMHistoryItemAttachmentWidget, SCMHistoryItemChangeAttachmentWidget, SCMHistoryItemChangeRangeAttachmentWidget, TerminalCommandAttachmentWidget, TestResultAttachmentWidget, ToolSetOrToolItemAttachmentWidget } from '../../attachments/chatAttachmentWidgets.js';
import { IChatAttachmentWidgetRegistry } from '../../attachments/chatAttachmentWidgetRegistry.js';
import { IChatImageRevealOrigin } from '../../attachments/chatImageReveal.js';

export interface IChatAttachmentsContentPartOptions {
	readonly variables: readonly IChatRequestVariableEntry[];
	/** The session of the chat that shows the attachments, `undefined` outside a chat session. */
	readonly sessionResource: URI | undefined;
	readonly contentReferences?: ReadonlyArray<IChatContentReference>;
	readonly modelId?: string;
	readonly resolvedModelId?: string;
	readonly domNode?: HTMLElement;
	readonly limit?: number;
	readonly showImageInHover?: boolean;
	/** Render original images directly instead of preparing attachment thumbnails. */
	readonly imagePresentation?: 'thumbnail' | 'inline';
	readonly imageReveal?: IChatImageRevealOrigin;
	readonly imageDimensions?: ResourceMap<dom.IDimension>;
	readonly imageBase64Data?: ReadonlyMap<string, IChatImageBase64Data>;
	/** Shared by related pills that preview a GitHub issue or pull request, so that moving between them shows the next preview right away. */
	readonly hoverDelegate?: IHoverDelegate;
}

export class ChatAttachmentsContentPart extends Disposable {
	private readonly attachedContextDisposables = this._register(new DisposableStore());

	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	private readonly _contextResourceLabels: ResourceLabels;
	private readonly _onDidShowAll = this._register(new Emitter<void>());
	/** Fires once the attachments beyond the limit are rendered too. */
	public readonly onDidShowAll = this._onDidShowAll.event;
	private _showingAll = false;

	private _variables: readonly IChatRequestVariableEntry[];
	private readonly sessionResource: URI | undefined;
	private readonly contentReferences: ReadonlyArray<IChatContentReference>;
	private readonly modelId?: string;
	private readonly resolvedModelId?: string;
	private readonly limit?: number;
	private readonly showImageInHover: boolean;
	private readonly imagePresentation: IChatAttachmentsContentPartOptions['imagePresentation'];
	private readonly imageReveal: IChatImageRevealOrigin | undefined;
	private readonly imageDimensions: ResourceMap<dom.IDimension> | undefined;
	private readonly imageBase64Data: ReadonlyMap<string, IChatImageBase64Data> | undefined;
	private readonly hoverDelegate: IHoverDelegate | undefined;
	public readonly domNode: HTMLElement | undefined;

	public contextMenuHandler?: (attachment: IChatRequestVariableEntry, event: MouseEvent) => void;

	constructor(
		options: IChatAttachmentsContentPartOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IChatAttachmentWidgetRegistry private readonly chatAttachmentWidgetRegistry: IChatAttachmentWidgetRegistry,
	) {
		super();
		this._variables = options.variables;
		this.sessionResource = options.sessionResource;
		this.contentReferences = options.contentReferences ?? [];
		this.modelId = options.modelId;
		this.resolvedModelId = options.resolvedModelId;
		this.limit = options.limit;
		this.showImageInHover = options.showImageInHover ?? true;
		this.imagePresentation = options.imagePresentation;
		this.imageReveal = options.imageReveal;
		this.imageDimensions = options.imageDimensions;
		this.imageBase64Data = options.imageBase64Data;
		this.hoverDelegate = options.hoverDelegate;
		this.domNode = options.domNode ?? dom.$('.chat-attached-context');

		this._contextResourceLabels = this._register(this.instantiationService.createInstance(ResourceLabels, { onDidChangeVisibility: this._onDidChangeVisibility.event }));

		this.initAttachedContext(this.domNode);
		if (!this.domNode.childElementCount) {
			this.domNode = undefined;
		}
	}

	/**
	 * Update the variables and re-render the attachments in place.
	 */
	public updateVariables(variables: readonly IChatRequestVariableEntry[]): void {
		this._variables = variables;
		if (this.domNode) {
			// Rendering replaces the attachments, so keep the keyboard position of a focused one
			const focused = this.domNode.ownerDocument.activeElement;
			const focusedIndex = Array.from(this.domNode.children).findIndex(child => child.contains(focused));
			this.initAttachedContext(this.domNode);
			const replacement = focusedIndex >= 0 ? this.domNode.children[Math.min(focusedIndex, this.domNode.childElementCount - 1)] : undefined;
			if (dom.isHTMLElement(replacement)) {
				replacement.focus({ preventScroll: true });
			}
		}
	}

	/** The attachments that are rendered, which leaves out the ones beyond the limit until they are shown. */
	public getRenderedAttachments(): readonly IChatRequestVariableEntry[] {
		return this.getVisibleAttachments(this.getRenderableAttachments());
	}

	private initAttachedContext(container: HTMLElement) {
		dom.clearNode(container);
		this.attachedContextDisposables.clear();

		const renderableAttachments = this.getRenderableAttachments();
		const visibleAttachments = this.getVisibleAttachments(renderableAttachments);
		const remainingCount = renderableAttachments.length - visibleAttachments.length;
		const hasMoreAttachments = remainingCount > 0 && !this._showingAll;

		this.markImageLimitExceeded(this._variables);

		for (const attachment of visibleAttachments) {
			this.renderAttachment(attachment, container);
		}

		if (hasMoreAttachments) {
			this.renderShowMoreButton(container, remainingCount);
		}
	}

	private getRenderableAttachments(): readonly IChatRequestVariableEntry[] {
		return this._variables.filter(attachment => !isAgentHostCompletionVariableEntry(attachment));
	}

	private getVisibleAttachments(visibleAttachments: readonly IChatRequestVariableEntry[]): readonly IChatRequestVariableEntry[] {
		if (!this.limit || this._showingAll) {
			return visibleAttachments;
		}
		return visibleAttachments.slice(0, this.limit);
	}

	private currentModelDoesNotSupportImages(): boolean {
		const model = this.getCurrentLanguageModel();
		return !!model && !isAutoLanguageModel(model) && model.metadata.capabilities?.vision === false;
	}

	/**
	 * When the total number of image attachments exceeds the model-specific
	 * per-request limit, mark the oldest images (those dropped by the backend)
	 * with {@link OmittedState.ImageLimitExceeded}.
	 */
	private markImageLimitExceeded(attachments: readonly IChatRequestVariableEntry[]): void {
		const imageAttachments = attachments.filter(isImageVariableEntry);
		const maxImagesPerRequest = this.getImageLimitForCurrentModel();

		// If we can't determine the model's limit (e.g. historical request whose
		// model is no longer available), leave existing ImageLimitExceeded flags
		// alone so we don't lose information about images that were actually dropped.
		if (maxImagesPerRequest === undefined) {
			return;
		}

		if (imageAttachments.length <= maxImagesPerRequest) {
			for (const attachment of imageAttachments) {
				if (attachment.omittedState === OmittedState.ImageLimitExceeded) {
					attachment.omittedState = OmittedState.NotOmitted;
				}
			}
			return;
		}

		// The backend keeps the most-recent images, so mark the oldest ones as exceeded.
		// Only overwrite NotOmitted or ImageLimitExceeded to avoid clobbering other states (e.g. Partial for GIFs).
		const excessCount = imageAttachments.length - maxImagesPerRequest;
		for (let i = 0; i < excessCount; i++) {
			if (imageAttachments[i].omittedState === OmittedState.NotOmitted || imageAttachments[i].omittedState === OmittedState.ImageLimitExceeded) {
				imageAttachments[i].omittedState = OmittedState.ImageLimitExceeded;
			}
		}

		for (let i = excessCount; i < imageAttachments.length; i++) {
			if (imageAttachments[i].omittedState === OmittedState.ImageLimitExceeded) {
				imageAttachments[i].omittedState = OmittedState.NotOmitted;
			}
		}
	}

	private getImageLimitForCurrentModel(): number | undefined {
		return getImageAttachmentLimit(this.getCurrentLanguageModel()?.metadata);
	}

	private getCurrentLanguageModel(): ILanguageModelChatMetadataAndIdentifier | undefined {
		const selectedMetadata = this.modelId ? this.languageModelsService.lookupLanguageModel(this.modelId) : undefined;
		if (!this.resolvedModelId) {
			return this.modelId && selectedMetadata ? { identifier: this.modelId, metadata: selectedMetadata } : undefined;
		}

		const directMetadata = this.languageModelsService.lookupLanguageModel(this.resolvedModelId);
		if (directMetadata) {
			return { identifier: this.resolvedModelId, metadata: directMetadata };
		}

		for (const identifier of this.languageModelsService.getLanguageModelIds()) {
			const metadata = this.languageModelsService.lookupLanguageModel(identifier);
			if (metadata?.id === this.resolvedModelId && (!selectedMetadata || metadata.vendor === selectedMetadata.vendor)) {
				return { identifier, metadata };
			}
		}

		return undefined;
	}

	private renderShowMoreButton(container: HTMLElement, remainingCount: number) {
		// Create a button that looks like the attachment pills
		const showMoreButton = dom.$('div.chat-attached-context-attachment.chat-attachments-show-more-button');
		showMoreButton.setAttribute('role', 'button');
		showMoreButton.setAttribute('tabindex', '0');
		showMoreButton.style.cursor = 'pointer';

		// Add pill icon (ellipsis)
		const pillIcon = dom.$('div.chat-attached-context-pill', {}, dom.$('span.codicon.codicon-ellipsis'));

		// Add text label
		const textLabel = dom.$('span.chat-attached-context-custom-text');
		textLabel.textContent = `${remainingCount} more`;

		showMoreButton.appendChild(pillIcon);
		showMoreButton.appendChild(textLabel);

		// Add click and keyboard event handlers
		const clickHandler = () => {
			this._showingAll = true;
			this.initAttachedContext(container);
			this._onDidShowAll.fire();
		};

		this.attachedContextDisposables.add(dom.addDisposableListener(showMoreButton, 'click', clickHandler));
		this.attachedContextDisposables.add(dom.addDisposableListener(showMoreButton, 'keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				clickHandler();
			}
		}));

		container.appendChild(showMoreButton);
		this.attachedContextDisposables.add({ dispose: () => showMoreButton.remove() });
	}

	private renderAttachment(attachment: IChatRequestVariableEntry, container: HTMLElement) {
		const resource = URI.isUri(attachment.value) ? attachment.value : attachment.value && typeof attachment.value === 'object' && 'uri' in attachment.value && URI.isUri(attachment.value.uri) ? attachment.value.uri : undefined;
		const range = attachment.value && typeof attachment.value === 'object' && 'range' in attachment.value && Range.isIRange(attachment.value.range) ? attachment.value.range : undefined;
		const correspondingContentReference = this.contentReferences.find((ref) => (typeof ref.reference === 'object' && 'variableName' in ref.reference && ref.reference.variableName === attachment.name) || (URI.isUri(ref.reference) && basename(ref.reference.path) === attachment.name));
		const isAttachmentOmitted = correspondingContentReference?.options?.status?.kind === ChatResponseReferencePartStatusKind.Omitted;
		const isAttachmentPartialOrOmitted = isAttachmentOmitted || correspondingContentReference?.options?.status?.kind === ChatResponseReferencePartStatusKind.Partial;

		let widget;
		if (attachment.kind === 'tool' || attachment.kind === 'toolset') {
			widget = this.instantiationService.createInstance(ToolSetOrToolItemAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isElementVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(ElementChatAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isImageVariableEntry(attachment)) {
			const renderedAttachment = isAttachmentPartialOrOmitted || this.currentModelDoesNotSupportImages()
				? { ...attachment, omittedState: OmittedState.Full }
				: attachment;
			widget = this.instantiationService.createInstance(ImageAttachmentWidget, resource, renderedAttachment, this.getCurrentLanguageModel(), { shouldFocusClearButton: false, supportsDeletion: false, showImageInHover: this.showImageInHover, imagePresentation: this.imagePresentation, imageReveal: this.imageReveal, imageDimensions: this.imageDimensions, imageBase64Data: this.imageBase64Data?.get(attachment.id) }, container, this._contextResourceLabels);
		} else if (isPromptFileVariableEntry(attachment)) {
			if (attachment.automaticallyAdded) {
				return; // Skip automatically added prompt files
			}
			widget = this.instantiationService.createInstance(PromptFileAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isPromptTextVariableEntry(attachment)) {
			if (attachment.automaticallyAdded) {
				return; // Skip automatically added prompt text
			}
			widget = this.instantiationService.createInstance(PromptTextAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (resource && (attachment.kind === 'file' || attachment.kind === 'directory')) {
			widget = this.instantiationService.createInstance(FileAttachmentWidget, resource, range, attachment, correspondingContentReference, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isTerminalVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(TerminalCommandAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isPasteVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(PasteAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (resource && isNotebookOutputVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(NotebookCellOutputChatAttachmentWidget, resource, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isSCMHistoryItemVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(SCMHistoryItemAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isSCMHistoryItemChangeVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(SCMHistoryItemChangeAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isSCMHistoryItemChangeRangeVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(SCMHistoryItemChangeRangeAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isBrowserViewVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(BrowserViewAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isDebugSessionVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(DebugSessionAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isTestResultVariableEntry(attachment)) {
			widget = this.instantiationService.createInstance(TestResultAttachmentWidget, attachment, undefined, { shouldFocusClearButton: false, supportsDeletion: false }, container, this._contextResourceLabels);
		} else if (isWorkspaceVariableEntry(attachment)) {
			// skip workspace attachments
			return;
		} else {
			// These attachments are shown rather than edited, so a GitHub issue or pull request previews its details and opens when activated.
			widget = this.chatAttachmentWidgetRegistry.createWidget(attachment, { shouldFocusClearButton: false, supportsDeletion: false }, container, this.sessionResource)
				?? this.instantiationService.createInstance(DefaultChatAttachmentWidget, resource, range, attachment, correspondingContentReference, undefined, { shouldFocusClearButton: false, supportsDeletion: false, supportsReferencePreview: true, hoverDelegate: this.hoverDelegate }, container, this._contextResourceLabels);
		}

		let ariaLabel: string | null = null;

		if (isAttachmentPartialOrOmitted) {
			widget.element.classList.add('warning');
		}
		const description = correspondingContentReference?.options?.status?.description;
		if (isAttachmentPartialOrOmitted) {
			ariaLabel = `${ariaLabel}${description ? ` ${description}` : ''}`;
			for (const selector of ['.monaco-icon-suffix-container', '.monaco-icon-name-container']) {
				// eslint-disable-next-line eslint-js/no-restricted-syntax
				const element = widget.label?.element.querySelector(selector);
				if (element) {
					element.classList.add('warning');
				}
			}
		}

		this._register(dom.addDisposableListener(widget.element, 'contextmenu', e => this.contextMenuHandler?.(attachment, e)));

		if (this.attachedContextDisposables.isDisposed) {
			widget.dispose();
			return;
		}

		if (ariaLabel) {
			widget.element.ariaLabel = ariaLabel;
		}

		this.attachedContextDisposables.add(widget);
	}
}
