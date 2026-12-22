/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../../base/browser/mouseEvent.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { Action, IAction, Separator } from '../../../../../../base/common/actions.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { hash } from '../../../../../../base/common/hash.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { joinPath } from '../../../../../../base/common/resources.js';
import { localize } from '../../../../../../nls.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { WebviewThemeDataProvider } from '../../../../webview/browser/themeing.js';
import { IWebviewElement, IWebviewService, WebviewContentPurpose } from '../../../../webview/browser/webview.js';
import { IChatWidgetService } from '../../chat.js';
import { IChatLayoutService } from '../../../common/widget/chatLayoutService.js';
import { getClosedCodeFenceInfo } from '../../../common/widget/codeFence.js';
import { delegateWebviewScrollToChatWidget } from '../../chatOutputItemRenderer.js';
import { openChatTurnFile, previewKind } from '../chatTurnPills.js';
import { IDisposableReference } from './chatCollections.js';
import { EditorPool } from './chatContentCodePools.js';
import { IChatContentPartRenderContext } from './chatContentParts.js';
import { createHtmlPreviewDocument, getHtmlPreviewWebviewOptions } from './chatHtmlPreviewDocument.js';
import { ChatHtmlPreviewEditorInput } from './chatHtmlPreviewEditorInput.js';
import { IChatOutputPartStateCache, IOutputPartState } from './chatOutputPartStateCache.js';
import { CodeBlockPart, ICodeBlockData } from './codeBlockPart.js';
import './media/chatHtmlPreviewPart.css';

/** While the preview has focus, height changes that are closer together than this, in milliseconds, belong to one unsettled run. */
const heightSettleTime = 500;

export function isHtmlPreviewCodeBlock(languageId: string, raw: string | undefined): boolean {
	return languageId.toLowerCase() === 'html-preview' && getClosedCodeFenceInfo(raw) !== undefined;
}

export class ChatHtmlPreviewPart extends Disposable {
	static readonly maxPreviewLength = 64_000;
	/** The tallest an inline preview grows, in pixels. A taller document is cut off there. */
	static readonly maxPreviewHeight = 16_000;
	/**
	 * Changes in one unsettled run after which the preview keeps the run's tallest height, so that a document that keeps resizing itself settles.
	 * It keeps that height until the chat's width or font changes, or another document replaces this one in the block.
	 * While the preview does not have focus, all changes belong to one run.
	 */
	static readonly maxUnsettledHeightChanges = 120;

	readonly element = dom.$('.chat-html-preview');
	readonly reuseKey: string;

	private readonly source: IDisposableReference<CodeBlockPart>;
	private readonly webviewDisposables = this._register(new DisposableStore());
	private webview: IWebviewElement | undefined;
	private readonly renderPreview: (() => void) | undefined;
	private readonly previewFrame = dom.$('.chat-html-preview-frame');
	private readonly previewContainer = dom.$('.chat-html-preview-content');
	private readonly cutOffNotice = dom.$('.chat-html-preview-cut-off');
	private readonly sourceContainer = dom.$('.chat-html-preview-source');
	private readonly sourceAction: Action;
	private readonly openAction: Action;
	private readonly saveAction: Action;
	private expandedPreview: ChatHtmlPreviewEditorInput | undefined;
	private readonly stateCacheKey: string;
	private readonly partState: IOutputPartState;
	private width: number;
	private unsettledHeightChanges = 0;
	private tallestUnsettledHeight = 0;
	private lastHeightChange = 0;

	constructor(
		private readonly data: ICodeBlockData,
		context: IChatContentPartRenderContext,
		editorPool: EditorPool,
		private readonly onDidChangeHeight: () => void,
		@IWebviewService webviewService: IWebviewService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@ILogService logService: ILogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IChatLayoutService private readonly chatLayoutService: IChatLayoutService,
		@IChatOutputPartStateCache stateCache: IChatOutputPartStateCache,
	) {
		super();
		this.element.setAttribute('data-chat-find-ignore', '');
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'group');
		this.element.setAttribute('aria-label', localize('chat.htmlPreview.label', "HTML preview for code block {0}", data.codeBlockIndex + 1));
		this.reuseKey = CodeBlockPart.poolKey(data.element.id, data.codeBlockIndex);
		this.stateCacheKey = `htmlPreview/${data.chatSessionResource.toString()}/${data.element.id}/${data.codeBlockIndex}`;
		this.partState = stateCache.get(this.stateCacheKey) ?? { height: 0 };
		stateCache.set(this.stateCacheKey, this.partState);
		this.width = context.currentWidth.get();
		const hold = this.partState.heightHold;
		if (hold && (hold.width !== this.width || hold.layoutHash !== this.getLayoutHash())) {
			// The hold was taken at another chat width, with another chat font, or for a document that this one has replaced in the block.
			this.partState.heightHold = undefined;
		}
		this._register(autorun(reader => this.setWidth(context.currentWidth.read(reader))));
		this.source = this._register(editorPool.get(this.reuseKey));
		this.source.object.render({ ...data, languageId: 'html' }, context.currentWidth.get());

		this.sourceAction = this._register(new Action('chat.htmlPreview.source', localize('chat.htmlPreview.source', "Show Source"), undefined, true, async () => {
			this.showSource(!this.sourceAction.checked);
			this.focus();
		}));
		this.sourceAction.checked = !!this.partState.showingSource;
		this.openAction = this._register(new Action('chat.htmlPreview.open', localize('chat.htmlPreview.open', "Open Preview"), undefined, true, () => this.openPreview()));
		this.saveAction = this._register(new Action('chat.htmlPreview.save', localize('chat.htmlPreview.save', "Save HTML..."), undefined, true, () => this.savePreview()));
		this._register(dom.addDisposableListener(this.element, dom.EventType.CONTEXT_MENU, event => {
			event.preventDefault();
			event.stopPropagation();
			this.showContextMenu(new StandardMouseEvent(dom.getWindow(this.element), event));
		}, true));
		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.equals(KeyMod.Shift | KeyCode.F10) || keyboardEvent.equals(KeyCode.ContextMenu)) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				this.showContextMenu();
			}
		}, true));

		const notice = dom.append(this.element, dom.$('.chat-html-preview-notice'));
		notice.hidden = true;
		// The workbench draws the frame and its label, so content in the webview cannot pass for VS Code's own UI.
		const frameLabel = dom.append(this.previewFrame, dom.$('.chat-html-preview-label'));
		frameLabel.textContent = localize('chat.htmlPreview.frameLabel', "HTML preview");
		frameLabel.setAttribute('aria-hidden', 'true');
		this.cutOffNotice.textContent = localize('chat.htmlPreview.cutOff', "This preview is cut off. Use Open Preview from its context menu to see the whole document.");
		this.cutOffNotice.hidden = true;
		this.previewFrame.append(this.previewContainer, this.cutOffNotice);
		// The chat list reveals the top of whatever takes focus, and a preview can be much taller than the viewport.
		// A press on the frame must therefore not move focus to the preview: the transcript would scroll away from that place, for example from the cut-off note.
		this._register(dom.addDisposableListener(this.previewFrame, dom.EventType.MOUSE_DOWN, event => event.preventDefault()));
		this.element.append(this.previewFrame, this.sourceContainer);
		this.sourceContainer.appendChild(this.source.object.element);
		const showingSource = this.updateViewState();

		if (data.text.length > ChatHtmlPreviewPart.maxPreviewLength) {
			notice.textContent = localize('chat.htmlPreview.tooLarge', "HTML preview is too large. Showing source instead.");
			notice.hidden = false;
			this.showSource(true);
			this.sourceAction.enabled = this.openAction.enabled = this.saveAction.enabled = false;
			return;
		}

		const webviewOptions = getHtmlPreviewWebviewOptions(localize('chat.htmlPreview.label', "HTML preview for code block {0}", data.codeBlockIndex + 1));
		const html = createHtmlPreviewDocument(data.text, undefined, 'inline');
		this.renderPreview = () => {
			const webview = this.webview = this.webviewDisposables.add(webviewService.createWebviewElement({
				...webviewOptions,
				options: {
					...webviewOptions.options,
					purpose: WebviewContentPurpose.ChatOutputItem,
					getContextMenuActions: () => this.getContextMenuActions(),
					transformCssVariables: styles => ({
						...styles,
						'vscode-font-family': chatLayoutService.fontFamily.get() ?? styles['vscode-font-family'],
						'vscode-font-size': `${chatLayoutService.fontSize.get()}px`,
					}),
				},
			}));
			webview.setContextKeyService(this.webviewDisposables.add(contextKeyService.createScoped(this.previewContainer)));
			this.webviewDisposables.add(delegateWebviewScrollToChatWidget(webview, data.chatSessionResource, chatWidgetService));
			this.webviewDisposables.add(autorun(reader => {
				const size = webview.intrinsicContentSize.read(reader);
				if (size && this.applyReportedHeight(size.height)) {
					this.onDidChangeHeight();
				}
			}));
			this.webviewDisposables.add(webview.onFatalError(error => {
				logService.error('Error loading chat HTML preview', error.message);
				notice.textContent = localize('chat.htmlPreview.error', "Unable to load HTML preview. Showing source instead.");
				notice.setAttribute('role', 'alert');
				notice.hidden = false;
				const restoreFocus = webview.isFocused;
				this.showSource(true);
				this.sourceAction.enabled = false;
				if (restoreFocus) {
					this.source.object.focus();
				}
			}));
			webview.setHtml(html);
			webview.mountTo(this.previewContainer, dom.getWindow(context.container));
		};
		const connectionObserver = dom.append(this.element, dom.$<dom.ConnectionObserverElement>('connection-observer'));
		connectionObserver.hidden = true;
		this._register(toDisposable(() => {
			connectionObserver.onDidConnect = undefined;
			connectionObserver.onDidDisconnect = undefined;
			connectionObserver.remove();
		}));
		connectionObserver.onDidDisconnect = () => this.clearWebview();
		connectionObserver.onDidConnect = () => {
			if (!this.webview) {
				this.onDidRemount();
			}
		};
		this._register(context.onDidChangeVisibility(visible => {
			if (visible) {
				this.onDidRemount();
			} else {
				this.clearWebview();
			}
		}));
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('chat.fontFamily') || event.affectsConfiguration('chat.fontSize')) {
				// A height that was held for the old font does not fit the document in the new one.
				this.releaseHeightHold();
				this.onDidRemount();
			}
		}));
		if (!showingSource) {
			this.renderPreview();
		}
	}

	get uri() {
		return this.source.object.uri;
	}

	get isFocused(): boolean {
		return this.element.contains(dom.getWindow(this.element).document.activeElement);
	}

	hasSameContent(text: string): boolean {
		return this.data.text === text;
	}

	layout(width: number): void {
		this.source.object.layout(width);
	}

	onDidRemount(): void {
		const previousSource = this.sourceAction.checked;
		const previousHeight = this.previewContainer.style.height;
		const showingSource = this.updateViewState();
		const viewStateChanged = previousSource !== showingSource || previousHeight !== this.previewContainer.style.height;
		this.source.object.onDidRemount();
		// A detached iframe can retain an unpainted document even after reinitialization.
		this.clearWebview();
		if (!showingSource && !this._store.isDisposed) {
			this.renderPreview?.();
		}
		if (viewStateChanged) {
			this.onDidChangeHeight();
		}
	}

	private clearWebview(): void {
		this.webviewDisposables.clear();
		this.webview = undefined;
	}

	private getContextMenuActions(): IAction[] {
		return Separator.join([this.openAction], [this.sourceAction], [this.saveAction]);
	}

	private showContextMenu(anchor?: StandardMouseEvent): void {
		const editor = this.sourceContainer.hidden ? undefined : this.source.object.editor;
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor ?? this.element,
			getActions: () => this.getContextMenuActions(),
			menuId: editor?.contextMenuId,
			contextKeyService: editor?.contextKeyService,
			menuActionOptions: { arg: editor?.getModel()?.uri },
			onHide: cancelled => {
				// A menu that the mouse opened on the frame did not move focus to the preview, so there is no focus to return to it.
				if (cancelled && (!anchor || !this.sourceContainer.hidden)) {
					this.focus();
				}
			},
		});
	}

	focus(): void {
		if (this.sourceContainer.hidden) {
			this.element.focus();
		} else {
			this.source.object.focus();
		}
	}

	reveal(): boolean {
		if (!this.sourceContainer.hidden) {
			return false;
		}
		this.showSource(true);
		return true;
	}

	private showSource(show: boolean): void {
		this.partState.showingSource = show;
		const showingSource = this.updateViewState();
		if (showingSource) {
			this.source.object.onDidRemount();
		} else if (!this.webview) {
			this.renderPreview?.();
		}
		this.onDidChangeHeight();
	}

	private updateViewState(): boolean {
		const showingSource = !!this.partState.showingSource || !this.sourceAction.enabled;
		this.sourceContainer.hidden = !showingSource;
		this.previewFrame.hidden = showingSource;
		this.sourceAction.checked = showingSource;
		this.setPreviewHeight(this.partState.height);
		return showingSource;
	}

	/** Sets the preview's height, limited to {@link maxPreviewHeight} because the document chooses its own height. */
	private setPreviewHeight(height: number): boolean {
		if (!Number.isFinite(height) || height <= 0) {
			return false;
		}
		this.partState.height = Math.min(height, ChatHtmlPreviewPart.maxPreviewHeight);
		this.previewContainer.style.height = `${this.partState.height}px`;
		return true;
	}

	/** Applies the height that the document reports, and returns whether the preview's own height changed, which includes its cut-off note appearing or disappearing. */
	private applyReportedHeight(reported: number): boolean {
		if (!Number.isFinite(reported) || reported <= 0) {
			return false;
		}
		const current = this.partState.height;
		const wasCutOff = !this.cutOffNotice.hidden;
		let height = Math.min(reported, ChatHtmlPreviewPart.maxPreviewHeight);
		let cutOff = reported > height;
		if (this.partState.heightHold) {
			// The height no longer follows the document. The note can still appear, but then it stays.
			height = current;
			cutOff = wasCutOff || reported > height;
		} else if (height !== current || cutOff !== wasCutOff) {
			const now = Date.now();
			// Without focus, the user is not working in the preview, so the document changes its height by itself, however slowly.
			const continuesRun = !this.webview?.isFocused || now - this.lastHeightChange < heightSettleTime;
			this.lastHeightChange = now;
			this.unsettledHeightChanges = continuesRun ? this.unsettledHeightChanges + 1 : 1;
			this.tallestUnsettledHeight = continuesRun ? Math.max(this.tallestUnsettledHeight, height) : height;
			if (this.unsettledHeightChanges >= ChatHtmlPreviewPart.maxUnsettledHeightChanges) {
				this.partState.heightHold = { width: this.width, layoutHash: this.getLayoutHash() };
				height = this.tallestUnsettledHeight;
				cutOff = reported > height;
			}
		}
		if (cutOff !== wasCutOff) {
			this.cutOffNotice.hidden = !cutOff;
		}
		const heightChanged = height !== current && this.setPreviewHeight(height);
		return heightChanged || cutOff !== wasCutOff;
	}

	/** Identifies what the document is laid out from, apart from the chat's width: its text and the chat font. */
	private getLayoutHash(): number {
		return hash([this.data.text, this.chatLayoutService.fontFamily.get(), this.chatLayoutService.fontSize.get()]);
	}

	private setWidth(width: number): void {
		if (width !== this.width) {
			this.width = width;
			this.releaseHeightHold();
		}
	}

	/** Lets the document choose its height again, for a new chat width or font. A new webview alone does not, because scrolling the preview out of view and back creates one. */
	private releaseHeightHold(): void {
		this.unsettledHeightChanges = 0;
		this.tallestUnsettledHeight = 0;
		this.lastHeightChange = 0;
		this.partState.heightHold = undefined;
	}

	private async openPreview(): Promise<void> {
		this.openAction.enabled = false;
		let created: ChatHtmlPreviewEditorInput | undefined;
		try {
			if (!this.expandedPreview || this.expandedPreview.isDisposed()) {
				this.expandedPreview = this.editorService.editors.find((input): input is ChatHtmlPreviewEditorInput =>
					input instanceof ChatHtmlPreviewEditorInput && input.sourceId === this.stateCacheKey && input.source === this.data.text);
				if (!this.expandedPreview) {
					created = this.instantiationService.createInstance(ChatHtmlPreviewEditorInput, this.data.text, this.stateCacheKey);
					this.expandedPreview = created;
				}
			}
			if (!await this.editorService.openEditor(this.expandedPreview, { pinned: true })) {
				created?.dispose();
			}
		} catch (error) {
			created?.dispose();
			throw error;
		} finally {
			this.openAction.enabled = true;
		}
	}

	private async savePreview(): Promise<void> {
		this.saveAction.enabled = false;
		try {
			const store = new DisposableStore();
			let html: string;
			try {
				const theme = store.add(this.instantiationService.createInstance(WebviewThemeDataProvider)).getWebviewThemeData();
				html = createHtmlPreviewDocument(this.data.text, theme);
			} finally {
				store.dispose();
			}
			const target = await this.fileDialogService.showSaveDialog({
				defaultUri: joinPath(await this.fileDialogService.defaultFilePath(), 'html-preview.html'),
				title: localize('chat.htmlPreview.saveTitle', "Save Sanitized HTML Preview"),
				filters: [{ name: localize('chat.htmlPreview.htmlFiles', "HTML"), extensions: ['html'] }],
			});
			if (!target) {
				return;
			}

			await this.fileService.writeFile(target, VSBuffer.fromString(html));
			status(localize('chat.htmlPreview.saved', "Sanitized HTML preview saved."));
			const kind = previewKind(target);
			if (kind) {
				await openChatTurnFile({ uri: target, kind, created: true }, this.openerService, this.configurationService);
			} else {
				await this.editorService.openEditor({ resource: target, options: { pinned: true } });
			}
		} finally {
			this.saveAction.enabled = true;
		}
	}
}
