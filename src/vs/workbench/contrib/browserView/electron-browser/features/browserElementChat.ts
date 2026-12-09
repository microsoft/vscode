/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { Event } from '../../../../../base/common/event.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { safeSetInnerHtml } from '../../../../../base/browser/domSanitize.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { BrowserElementSelectionMode, IBrowserElementSelectionOptions, IElementAncestor, IElementData } from '../../../../../platform/browserView/common/browserView.js';
import { IChatWidget } from '../../../chat/browser/chat.js';
import { ChatDynamicVariableModel } from '../../../chat/browser/attachments/chatDynamicVariables.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { IDynamicVariable, toAttachedContextDynamicVariable } from '../../../chat/common/attachments/chatVariables.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { IBrowserViewModel } from '../../common/browserView.js';

/**
 * Setting that controls whether a screenshot of the selected element is attached
 * to the chat when sending elements from the Integrated Browser.
 */
export const BrowserSendElementsToChatAttachImagesSettingId = 'workbench.browser.sendElementsToChat.attachImages';

/** The active element selection mode of the page in focus, set while a page is selecting elements. */
export const CONTEXT_BROWSER_ELEMENT_SELECTION_MODE = new RawContextKey<BrowserElementSelectionMode | undefined>('browserElementSelectionMode', undefined, localize('browser.elementSelectionMode', "The active element selection mode"));

/**
 * Starts selecting an element of the page of `model` to add to the chat, or stops it when it is
 * already selecting. Selecting stops after one element. Switches from commenting to selecting
 * when the page is commenting.
 */
export function toggleElementAddSelection(model: IBrowserViewModel, options?: IBrowserElementSelectionOptions): void {
	const isActiveMode = model.elementSelectionState.active && model.elementSelectionState.options.mode !== BrowserElementSelectionMode.Comment;
	void model.toggleElementSelection(!isActiveMode, { ...options, continuous: false, mode: BrowserElementSelectionMode.Select });
}

/**
 * Starts commenting on elements of the page of `model`, or stops it when it is
 * already commenting. Commenting stays active after each comment.
 */
export function toggleElementCommentSelection(model: IBrowserViewModel, options?: IBrowserElementSelectionOptions): void {
	const isActiveMode = model.elementSelectionState.active && model.elementSelectionState.options.mode === BrowserElementSelectionMode.Comment;
	void model.toggleElementSelection(!isActiveMode, { ...options, continuous: true, mode: BrowserElementSelectionMode.Comment });
}

/**
 * Format an array of element ancestors into a CSS-selector-like path string.
 */
function formatElementPath(ancestors: readonly IElementAncestor[] | undefined): string | undefined {
	if (!ancestors || ancestors.length === 0) {
		return undefined;
	}

	return ancestors
		.map(ancestor => {
			const classes = ancestor.classNames?.length ? `.${ancestor.classNames.join('.')}` : '';
			const id = ancestor.id ? `#${ancestor.id}` : '';
			return `${ancestor.tagName}${id}${classes}`;
		})
		.join(' > ');
}

function createElementContextValue(elementData: IElementData, displayName: string): string {
	const sections: string[] = [];
	sections.push('Attached Element Context from Integrated Browser');
	sections.push(`Element: ${displayName}`);

	if (elementData.url) {
		sections.push(`URL: ${elementData.url}`);
	}

	const htmlPath = formatElementPath(elementData.ancestors);
	if (htmlPath) {
		sections.push(`HTML Path: ${htmlPath}`);
	}

	sections.push(`Outer HTML:\n\`\`\`html\n${elementData.outerHTML}\n\`\`\``);

	if (elementData.dimensions) {
		const { top, left, width, height } = elementData.dimensions;
		sections.push(
			`Dimensions:\n- top: ${Math.round(top)}px\n- left: ${Math.round(left)}px\n- width: ${Math.round(width)}px\n- height: ${Math.round(height)}px`
		);
	}

	sections.push(`CSS:\n\`\`\`css\n${elementData.computedStyle}\n\`\`\``);

	return sections.join('\n\n');
}

/**
 * The reference in the chat input to the element that a comment is about. It is
 * text, or a pill when attachments are shown inline, whose range is its anchor.
 */
function findCommentReference(widget: IChatWidget, dynamicVariableModel: ChatDynamicVariableModel | undefined, attachmentId: string): IDynamicVariable | undefined {
	const isCommentReference = (candidate: IDynamicVariable) => candidate.id === attachmentId && !!candidate.isAttachmentReference;
	return dynamicVariableModel?.variables.find(isCommentReference) ?? widget.input.inlineAttachments?.getPillReferences().find(isCommentReference);
}

/**
 * Waits until a chat widget has its view model bound. When a chat panel is opened
 * for the first time its session model loads asynchronously, and once it loads the
 * chat input clears any attachments that were added before the model was bound, so
 * attachments must only be added to a widget after this resolves.
 */
export async function whenChatWidgetHasViewModel(widget: IChatWidget): Promise<IChatWidget> {
	if (!widget.viewModel) {
		await Event.toPromise(widget.onDidChangeViewModel);
	}
	return widget;
}

/**
 * What {@link BrowserElementChat} needs from the surface that shows the page.
 */
export interface IBrowserElementChatHost {
	/**
	 * Reveals the chat that receives elements and comments, and resolves to its
	 * widget once its view model is bound (see {@link whenChatWidgetHasViewModel}),
	 * or `undefined` when there is none.
	 */
	revealChatWidget(preserveFocus: boolean): Promise<IChatWidget | undefined>;
	/**
	 * Confirms that content of the page at `url` may be attached to chat, resolving
	 * to `false` when the user declines. Content is attached without asking when absent.
	 */
	confirmContentAttachment?(url: string): Promise<boolean>;
	/** Called after an element was attached to chat. */
	didAttachElement?(attachImages: boolean): void;
}

/**
 * Turns the elements the user selects or comments on in a page into `'element'` chat
 * attachments, and keeps the numbered comment pins in the page in sync with the
 * references to those elements in the chat input. Works against any
 * {@link IBrowserViewModel}; the surface that shows it is a {@link IBrowserElementChatHost}.
 */
export class BrowserElementChat extends Disposable {
	private readonly _elementSelectionModeContext: IContextKey<BrowserElementSelectionMode | undefined>;
	private _elementSelectionMode: BrowserElementSelectionMode | undefined;
	private _model: IBrowserViewModel | undefined;
	private readonly _commentReferences = new Map<string, { elementId: string; attachmentIds: readonly string[]; widget: IChatWidget; browserModel: IBrowserViewModel }>();
	private readonly _commentReferenceListeners = this._register(new DisposableMap<IChatWidget, DisposableStore>());
	private readonly _commentModelListeners = this._register(new DisposableMap<IBrowserViewModel, DisposableStore>());
	private readonly _disposedCommentModels = new WeakSet<IBrowserViewModel>();
	private readonly _commentSessionsWithComments = new Set<IBrowserViewModel>();

	constructor(
		private readonly host: IBrowserElementChatHost,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ILogService private readonly logService: ILogService,
		@IChatService chatService: IChatService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
	) {
		super();
		this._elementSelectionModeContext = CONTEXT_BROWSER_ELEMENT_SELECTION_MODE.bindTo(contextKeyService);

		// Auto-disable element selection when the user sends a chat request.
		this._register(chatService.onDidSubmitRequest(event => {
			if (this._model?.elementSelectionState.active) {
				void this._model.toggleElementSelection(false);
			}
			const submittedComments = [...this._commentReferences]
				.filter(([, reference]) => reference.widget.viewModel && isEqual(reference.widget.viewModel.sessionResource, event.chatSessionResource));
			if (submittedComments.length > 0) {
				const browserModels = new Set(submittedComments.map(([, reference]) => reference.browserModel));
				const widgets = new Set(submittedComments.map(([, reference]) => reference.widget));
				for (const [attachmentId] of submittedComments) {
					this._commentReferences.delete(attachmentId);
				}
				for (const widget of widgets) {
					this._disposeCommentReferenceListenerIfUnused(widget);
				}
				for (const browserModel of browserModels) {
					this._syncElementComments(browserModel);
					this._disposeCommentModelListenerIfUnused(browserModel);
				}
			}
		}));
	}

	/**
	 * Starts handling the elements that the user selects in the page of `model`. Handling
	 * ends, and the element selection mode context is reset, when `store` is disposed.
	 */
	attach(model: IBrowserViewModel, store: DisposableStore): void {
		this._model = model;
		store.add(toDisposable(() => {
			if (this._model === model) {
				this._model = undefined;
			}
			this._commentSessionsWithComments.delete(model);
			this._elementSelectionModeContext.reset();
			this._elementSelectionMode = undefined;
		}));
		store.add(model.onDidSelectElement(async data => {
			const tracksComment = data.comment !== undefined && data.elementId !== undefined;
			if (tracksComment) {
				this._ensureCommentModelListeners(model);
			}
			let attached = false;
			try {
				attached = await this._attachElementDataToChat(data, model);
			} catch (error) {
				this.logService.error('BrowserEditor.addElementToChat: Failed to attach element', error);
			}
			if (!attached && data.comment !== undefined && data.elementId && !this._disposedCommentModels.has(model)) {
				this._syncElementComments(model, [data.elementId]);
			}
			if (tracksComment) {
				this._disposeCommentModelListenerIfUnused(model);
			}
		}));

		// Sync context key with model state
		this._elementSelectionMode = model.elementSelectionState.active ? model.elementSelectionState.options.mode : undefined;
		this._elementSelectionModeContext.set(this._elementSelectionMode);
		store.add(model.onDidChangeElementSelectionState(state => {
			const wasCommenting = this._elementSelectionMode === BrowserElementSelectionMode.Comment;
			this._elementSelectionMode = state.active ? state.options.mode : undefined;
			this._elementSelectionModeContext.set(this._elementSelectionMode);
			const isCommenting = this._elementSelectionMode === BrowserElementSelectionMode.Comment;
			const accessibilityHelpHint = isCommenting && state.active
				? this.accessibleViewService.getOpenAriaHint(AccessibilityVerbositySettingId.BrowserElementCommenting)
				: undefined;
			this.accessibilityService.status(isCommenting
				? state.active
					? accessibilityHelpHint
						? localize('browser.elementCommentingEnabledWithAccessibilityHelp', "Element commenting enabled. Press Enter to comment on the focused element. {0}", accessibilityHelpHint)
						: localize('browser.elementCommentingEnabled', "Element commenting enabled. Press Enter to comment on the focused element.")
					: localize('browser.elementCommentingDisabled', "Element commenting disabled.")
				: state.active
					? localize('browser.elementSelectionEnabled', "Element selection enabled. Press Enter to add the focused element to chat.")
					: localize('browser.elementSelectionDisabled', "Element selection disabled."));
			if (isCommenting && !wasCommenting) {
				this._commentSessionsWithComments.delete(model);
			} else if (wasCommenting && !isCommenting && this._commentSessionsWithComments.delete(model)) {
				this._focusChatInputForComments(model);
			}
		}));
	}

	private async _attachElementDataToChat(elementData: IElementData, model: IBrowserViewModel): Promise<boolean> {
		const bounds = elementData.bounds;
		const toAttach: IChatRequestVariableEntry[] = [];

		const container = document.createElement('div');
		safeSetInnerHtml(container, elementData.outerHTML);
		const element = container.firstElementChild;
		const innerText = container.textContent;

		let displayNameShort = element ? `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}` : '';
		let displayNameFull = element ? `${displayNameShort}${element.classList.length ? `.${[...element.classList].join('.')}` : ''}` : '';
		if (elementData.ancestors && elementData.ancestors.length > 0) {
			let last = elementData.ancestors[elementData.ancestors.length - 1];
			let pseudo = '';
			if (last.tagName.startsWith('::') && elementData.ancestors.length > 1) {
				pseudo = last.tagName;
				last = elementData.ancestors[elementData.ancestors.length - 2];
			}
			displayNameShort = `${last.tagName.toLowerCase()}${last.id ? `#${last.id}` : ''}${pseudo}`;
			displayNameFull = `${last.tagName.toLowerCase()}${last.id ? `#${last.id}` : ''}${last.classNames && last.classNames.length ? `.${last.classNames.join('.')}` : ''}${pseudo}`;
		}

		const value = createElementContextValue(elementData, displayNameFull);
		const attachImages = this.configurationService.getValue<boolean>(BrowserSendElementsToChatAttachImagesSettingId);
		const screenshotBuffer = attachImages
			? await model.captureScreenshot({
				quality: 90,
				pageRect: bounds,
				awaitNextPaint: true
			})
			: undefined;

		const elementEntry: IChatRequestVariableEntry = {
			id: 'element-' + Date.now(),
			name: displayNameShort,
			fullName: displayNameFull,
			value: value,
			modelDescription: 'Structured browser element context with HTML path, outer HTML, dimensions, and computed styles.',
			kind: 'element',
			icon: ThemeIcon.fromId(Codicon.layout.id),
			ancestors: elementData.ancestors,
			attributes: elementData.attributes,
			computedStyles: elementData.computedStyles,
			dimensions: elementData.dimensions,
			innerText,
			imageData: screenshotBuffer?.buffer,
			imageMimeType: screenshotBuffer ? 'image/jpeg' : undefined,
		};
		toAttach.push(elementEntry);

		if (this.host.confirmContentAttachment && !await this.host.confirmContentAttachment(elementData.url ?? model.url)) {
			return false;
		}
		const widget = await this.host.revealChatWidget(elementData.comment !== undefined);
		if (!widget?.attachmentModel || this._disposedCommentModels.has(model)) {
			return false;
		}
		widget.attachmentModel.addContext(...toAttach);
		if (elementData.comment !== undefined && elementData.elementId) {
			if (!this._insertElementCommentReference(widget, model, elementEntry, toAttach.map(attachment => attachment.id), elementData.elementId, elementData.comment)) {
				widget.attachmentModel.delete(...toAttach.map(attachment => attachment.id));
				return false;
			}
			if (model.elementSelectionState.active) {
				this._commentSessionsWithComments.add(model);
			} else {
				widget.focusInput();
			}
		}

		this.host.didAttachElement?.(attachImages);
		return true;
	}

	private _insertElementCommentReference(widget: IChatWidget, browserModel: IBrowserViewModel, attachment: IChatRequestVariableEntry, attachmentIds: readonly string[], elementId: string, comment: string): boolean {
		const inputModel = widget.inputEditor.getModel();
		const dynamicVariableModel = widget.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID);
		if (!inputModel || !dynamicVariableModel) {
			return false;
		}

		const insertionPosition = widget.inputEditor.getPosition() ?? inputModel.getFullModelRange().getEndPosition();
		const prefix = insertionPosition.column > 1 ? '\n' : '';
		const suffix = insertionPosition.column < inputModel.getLineMaxColumn(insertionPosition.lineNumber) ? '\n' : '';
		const reference = `@${attachment.name}`;
		const commentText = comment ? ` ${comment}` : '';
		const text = `${prefix}${reference}${commentText}${suffix}`;
		if (!widget.inputEditor.executeEdits('browserElementComment', [{ range: Range.fromPositions(insertionPosition), text }])) {
			return false;
		}
		const referenceStart = prefix ? { lineNumber: insertionPosition.lineNumber + 1, column: 1 } : insertionPosition;
		const referenceRange = new Range(referenceStart.lineNumber, referenceStart.column, referenceStart.lineNumber, referenceStart.column + reference.length);
		dynamicVariableModel.addReference(toAttachedContextDynamicVariable(attachment, referenceRange));
		widget.inputEditor.setPosition({
			lineNumber: referenceRange.endLineNumber,
			column: referenceRange.endColumn + commentText.length
		});

		this._commentReferences.set(attachment.id, { elementId, attachmentIds, widget, browserModel });
		this._ensureCommentReferenceListeners(widget, dynamicVariableModel);
		this._ensureCommentModelListeners(browserModel);
		this._syncElementComments(browserModel);
		return true;
	}

	private _ensureCommentReferenceListeners(widget: IChatWidget, dynamicVariableModel: ChatDynamicVariableModel): void {
		if (this._commentReferenceListeners.has(widget)) {
			return;
		}
		const store = new DisposableStore();
		store.add(dynamicVariableModel.onDidChangeReferences(() => this._syncElementCommentsForWidget(widget)));
		store.add(widget.inputEditor.onDidChangeModelContent(() => this._syncElementCommentsForWidget(widget)));
		store.add(widget.attachmentModel.onDidChange(event => {
			for (const [attachmentId, tracked] of this._commentReferences) {
				if (tracked.widget === widget && event.deleted.includes(attachmentId)) {
					this._removeElementCommentReference(tracked.browserModel, tracked.elementId);
				}
			}
		}));
		this._commentReferenceListeners.set(widget, store);
	}

	private _ensureCommentModelListeners(browserModel: IBrowserViewModel): void {
		if (this._commentModelListeners.has(browserModel)) {
			return;
		}
		const store = new DisposableStore();
		store.add(browserModel.onDidRemoveElementComment(elementId => this._removeElementCommentReference(browserModel, elementId)));
		store.add(browserModel.onDidNavigate(() => this._detachElementCommentReferences(browserModel)));
		store.add(browserModel.onWillDispose(() => {
			this._disposedCommentModels.add(browserModel);
			this._detachElementCommentReferences(browserModel, false);
		}));
		this._commentModelListeners.set(browserModel, store);
	}

	private _syncElementCommentsForWidget(widget: IChatWidget): void {
		const browserModels = new Set<IBrowserViewModel>();
		for (const reference of this._commentReferences.values()) {
			if (reference.widget === widget) {
				browserModels.add(reference.browserModel);
			}
		}
		for (const browserModel of browserModels) {
			this._syncElementComments(browserModel);
		}
	}

	private _syncElementComments(browserModel: IBrowserViewModel, pendingCommentIdsToDiscard?: readonly string[]): void {
		const comments: { elementId: string; body: string }[] = [];
		for (const [attachmentId, tracked] of this._commentReferences) {
			if (tracked.browserModel !== browserModel) {
				continue;
			}
			const inputModel = tracked.widget.inputEditor.getModel();
			const dynamicVariableModel = tracked.widget.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID);
			if (!inputModel || !dynamicVariableModel) {
				continue;
			}
			const variable = findCommentReference(tracked.widget, dynamicVariableModel, attachmentId);
			if (!variable) {
				this._deleteCommentAttachments(attachmentId, tracked);
				continue;
			}
			const lineNumber = variable.range.endLineNumber;
			const bodyRange = new Range(lineNumber, variable.range.endColumn, lineNumber, inputModel.getLineMaxColumn(lineNumber));
			comments.push({
				elementId: tracked.elementId,
				body: (tracked.widget.input.inlineAttachments?.getPromptText(bodyRange) ?? inputModel.getValueInRange(bodyRange)).trimStart()
			});
		}
		void browserModel.setElementComments({ comments, pendingCommentIdsToDiscard });
	}

	private _removeElementCommentReference(browserModel: IBrowserViewModel, elementId: string): void {
		for (const [attachmentId, tracked] of this._commentReferences) {
			if (tracked.browserModel !== browserModel || tracked.elementId !== elementId) {
				continue;
			}
			const dynamicVariableModel = tracked.widget.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID);
			const variable = findCommentReference(tracked.widget, dynamicVariableModel, attachmentId);
			const inputModel = tracked.widget.inputEditor.getModel();
			if (variable && inputModel) {
				const lineNumber = variable.range.startLineNumber;
				const lineRange = lineNumber < inputModel.getLineCount()
					? new Range(lineNumber, 1, lineNumber + 1, 1)
					: lineNumber > 1
						? new Range(lineNumber - 1, inputModel.getLineMaxColumn(lineNumber - 1), lineNumber, inputModel.getLineMaxColumn(lineNumber))
						: inputModel.getFullModelRange();
				tracked.widget.inputEditor.executeEdits('browserElementComment', [{
					range: lineRange,
					text: ''
				}]);
			}
			this._deleteCommentAttachments(attachmentId, tracked);
		}
	}

	private _detachElementCommentReferences(browserModel: IBrowserViewModel, syncComments = true): void {
		this._commentSessionsWithComments.delete(browserModel);
		const widgets = new Set<IChatWidget>();
		for (const [attachmentId, reference] of this._commentReferences) {
			if (reference.browserModel === browserModel) {
				widgets.add(reference.widget);
				this._commentReferences.delete(attachmentId);
			}
		}
		for (const widget of widgets) {
			this._disposeCommentReferenceListenerIfUnused(widget);
		}
		this._commentModelListeners.deleteAndDispose(browserModel);
		if (syncComments) {
			void browserModel.setElementComments({ comments: [] });
		}
	}

	private _focusChatInputForComments(browserModel: IBrowserViewModel): void {
		for (const reference of this._commentReferences.values()) {
			if (reference.browserModel === browserModel) {
				reference.widget.focusInput();
				return;
			}
		}
	}

	private _deleteCommentAttachments(elementAttachmentId: string, tracked: { attachmentIds: readonly string[]; widget: IChatWidget; browserModel: IBrowserViewModel }): void {
		this._commentReferences.delete(elementAttachmentId);
		tracked.widget.attachmentModel.delete(...tracked.attachmentIds);
		this._disposeCommentReferenceListenerIfUnused(tracked.widget);
		this._disposeCommentModelListenerIfUnused(tracked.browserModel);
	}

	private _disposeCommentReferenceListenerIfUnused(widget: IChatWidget): void {
		for (const reference of this._commentReferences.values()) {
			if (reference.widget === widget) {
				return;
			}
		}
		this._commentReferenceListeners.deleteAndDispose(widget);
	}

	private _disposeCommentModelListenerIfUnused(browserModel: IBrowserViewModel): void {
		for (const reference of this._commentReferences.values()) {
			if (reference.browserModel === browserModel) {
				return;
			}
		}
		this._commentModelListeners.deleteAndDispose(browserModel);
	}
}
