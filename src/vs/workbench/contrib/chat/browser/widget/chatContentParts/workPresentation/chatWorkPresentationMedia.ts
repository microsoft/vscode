/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../../base/common/observable.js';
import { basename, extname } from '../../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../../base/common/buffer.js';
import { localize } from '../../../../../../../nls.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../../../platform/label/common/label.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { IWebviewService, WebviewContentPurpose } from '../../../../../webview/browser/webview.js';
import { getWorkPresentationMediaMimeType, IWorkPresentationMedia, toWorkPresentationMediaUri } from '../../../../../../../platform/agentHost/common/workPresentation.js';
import { IChatWidgetService } from '../../../chat.js';
import { delegateWebviewScrollToChatWidget, IChatOutputRendererService } from '../../../chatOutputItemRenderer.js';
import { createHtmlPreviewDocument, getHtmlPreviewWebviewOptions } from '../chatHtmlPreviewDocument.js';

const maxImageSize = 25 * 1024 * 1024;
const maxVideoSize = 250 * 1024 * 1024;
const maxHtmlSize = 256 * 1024;

/** The label of a visual: the agent's, or one derived from its role or type. */
export function getWorkPresentationMediaLabel(media: IWorkPresentationMedia): string {
	if (media.label) {
		return media.label;
	}
	if (media.role === 'before') {
		return localize('chat.workPresentation.defaultLabel.before', "Before");
	}
	if (media.role === 'after') {
		return localize('chat.workPresentation.defaultLabel.after', "After");
	}
	switch (media.type) {
		case 'image': return localize('chat.workPresentation.defaultLabel.image', "Screenshot");
		case 'video': return localize('chat.workPresentation.defaultLabel.video', "Recording");
		case 'mermaid': return localize('chat.workPresentation.defaultLabel.mermaid', "Diagram");
		case 'html': return localize('chat.workPresentation.defaultLabel.html', "Report");
	}
}

/**
 * Reads the local files of one presentation into object URLs, once per path, and releases them with
 * the presentation. Media are read through the file service rather than referenced by path, so they
 * render under the window's content security policy.
 */
export class WorkPresentationMediaLoader extends Disposable {

	private readonly urls = new Map<string, Promise<string>>();
	private readonly texts = new Map<string, Promise<string>>();

	constructor(@IFileService private readonly fileService: IFileService) {
		super();
		this._register(toDisposable(() => {
			for (const url of this.urls.values()) {
				url.then(value => URL.revokeObjectURL(value), () => { });
			}
		}));
	}

	loadObjectUrl(media: IWorkPresentationMedia): Promise<string> {
		const path = media.path!;
		let url = this.urls.get(path);
		if (!url) {
			url = this.doLoadObjectUrl(media);
			this.urls.set(path, url);
		}
		return url;
	}

	loadText(path: string): Promise<string> {
		let text = this.texts.get(path);
		if (!text) {
			text = this.fileService.readFile(toWorkPresentationMediaUri(path), { limits: { size: maxHtmlSize } }).then(content => content.value.toString());
			this.texts.set(path, text);
		}
		return text;
	}

	private async doLoadObjectUrl(media: IWorkPresentationMedia): Promise<string> {
		const uri = toWorkPresentationMediaUri(media.path!);
		const mimeType = getWorkPresentationMediaMimeType(media.type, uri);
		if (!mimeType) {
			throw new Error(localize('chat.workPresentation.unsupportedFormat', "Unsupported file type {0}.", extname(uri) || basename(uri)));
		}
		const content = await this.fileService.readFile(uri, { limits: { size: media.type === 'video' ? maxVideoSize : maxImageSize } });
		if (this._store.isDisposed) {
			throw new Error('disposed');
		}
		return URL.createObjectURL(new Blob([content.value.buffer as Uint8Array<ArrayBuffer>], { type: mimeType }));
	}
}

/** What an annotation starts from: a still image of a visual. */
export interface IWorkPresentationAnnotationSource {
	readonly label: string;
	readonly image: CanvasImageSource;
	readonly width: number;
	readonly height: number;
}

export interface IWorkPresentationMediaViewOptions {
	readonly loader: WorkPresentationMediaLoader;
	readonly chatSessionResource: URI;
	readonly onDidChangeHeight: () => void;
	readonly onAnnotate: (source: IWorkPresentationAnnotationSource) => void;
	/** Whether to show the caption below the visual. Layouts that show it elsewhere turn it off. */
	readonly showCaption?: boolean;
	/** Whether to show the label above the visual. */
	readonly showLabel?: boolean;
	/** The comments on a recording's timeline. The view adds to it, so comments outlive the view. */
	readonly timelineComments?: IWorkPresentationTimelineComment[];
	readonly onTimelineComment?: (comment: IWorkPresentationTimelineComment, frame: IWorkPresentationFrame | undefined) => void;
}

/** A comment the user made at a point of a recording. */
export interface IWorkPresentationTimelineComment {
	/** Seconds from the start. */
	readonly time: number;
	readonly text: string;
}

/** A frame of a recording, encoded as PNG. */
export interface IWorkPresentationFrame {
	readonly label: string;
	readonly png: Uint8Array;
}

function icon(parent: HTMLElement, themeIcon: ThemeIcon): void {
	dom.append(parent, dom.$(ThemeIcon.asCSSSelector(themeIcon))).setAttribute('aria-hidden', 'true');
}

export function formatWorkPresentationTime(seconds: number): string {
	const total = Math.max(0, Math.floor(seconds));
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Shows one visual of a presentation with its annotate and open actions. */
export class WorkPresentationMediaView extends Disposable {

	readonly element: HTMLElement;
	/** The label shown for the visual and used to name it in actions and messages. */
	readonly label: string;
	private readonly stage: HTMLElement;
	/** Controls that only make sense for media that loaded: removed when it fails. */
	private readonly loadedOnly: HTMLElement[] = [];
	private _video: HTMLVideoElement | undefined;
	private image: HTMLImageElement | undefined;

	get video(): HTMLVideoElement | undefined { return this._video; }

	constructor(
		readonly media: IWorkPresentationMedia,
		private readonly options: IWorkPresentationMediaViewOptions,
		@IOpenerService private readonly openerService: IOpenerService,
		@IHoverService private readonly hoverService: IHoverService,
		@ILabelService private readonly labelService: ILabelService,
		@IWebviewService private readonly webviewService: IWebviewService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IChatOutputRendererService private readonly chatOutputRendererService: IChatOutputRendererService,
	) {
		super();
		this.label = getWorkPresentationMediaLabel(media);
		this.element = dom.$('.chat-wp-media');
		this.element.dataset.type = media.type;
		if (media.role) {
			this.element.dataset.role = media.role;
		}
		if (options.showLabel) {
			const label = dom.append(this.element, dom.$('.chat-wp-media-label'));
			if (media.role) {
				dom.append(label, dom.$(`span.chat-wp-role-dot.${media.role}`)).setAttribute('aria-hidden', 'true');
			}
			dom.append(label, dom.$('span')).textContent = this.label;
		}
		const frame = dom.append(this.element, dom.$('.chat-wp-media-frame'));
		this.stage = dom.append(frame, dom.$('.chat-wp-media-stage'));
		this.renderToolbar(frame);
		this.renderStage();
		if (this._video && options.timelineComments && options.onTimelineComment) {
			this.renderTimeline(this._video, options.timelineComments, options.onTimelineComment);
		}
		if (options.showCaption !== false && media.caption) {
			dom.append(this.element, dom.$('.chat-wp-media-caption')).textContent = media.caption;
		}
	}

	private renderToolbar(frame: HTMLElement): void {
		const toolbar = dom.append(frame, dom.$('.chat-wp-media-toolbar'));
		this.loadedOnly.push(toolbar);
		if (this.media.type === 'image' || this.media.type === 'video') {
			this.addToolbarButton(toolbar, Codicon.edit, localize('chat.workPresentation.annotate', "Annotate {0}", this.label), () => this.annotate());
		}
		if (this.media.path) {
			const uri = toWorkPresentationMediaUri(this.media.path);
			this.addToolbarButton(toolbar, Codicon.linkExternal, localize('chat.workPresentation.openMedia', "Open {0}", this.label), () => this.openerService.open(uri, { fromUserGesture: true }));
		}
	}

	private addToolbarButton(toolbar: HTMLElement, icon: ThemeIcon, label: string, run: () => void): void {
		const button = dom.append(toolbar, dom.$<HTMLButtonElement>('button.chat-wp-icon-button'));
		button.type = 'button';
		button.setAttribute('aria-label', label);
		dom.append(button, dom.$(ThemeIcon.asCSSSelector(icon))).setAttribute('aria-hidden', 'true');
		this._register(this.hoverService.setupDelayedHover(button, { content: label }));
		this._register(dom.addDisposableListener(button, dom.EventType.CLICK, event => {
			dom.EventHelper.stop(event, true);
			run();
		}));
	}

	private renderStage(): void {
		switch (this.media.type) {
			case 'image': return this.renderImage();
			case 'video': return this.renderVideo();
			case 'mermaid': return this.renderMermaid();
			case 'html': return this.renderHtml();
		}
	}

	private renderImage(): void {
		const image = this.image = dom.append(this.stage, dom.$<HTMLImageElement>('img.chat-wp-image'));
		image.alt = this.media.caption ? `${this.label}: ${this.media.caption}` : this.label;
		image.draggable = false;
		this._register(dom.addDisposableListener(image, 'load', () => this.options.onDidChangeHeight()));
		this._register(dom.addDisposableListener(image, dom.EventType.CLICK, () => this.annotate()));
		this.options.loader.loadObjectUrl(this.media).then(url => {
			if (!this._store.isDisposed) {
				image.src = url;
			}
		}, error => this.showError(error));
	}

	private renderVideo(): void {
		const video = this._video = dom.append(this.stage, dom.$<HTMLVideoElement>('video.chat-wp-video'));
		video.controls = true;
		video.muted = true;
		video.loop = true;
		video.playsInline = true;
		video.preload = 'metadata';
		video.setAttribute('aria-label', this.media.caption ? `${this.label}: ${this.media.caption}` : this.label);
		this._register(dom.addDisposableListener(video, 'loadedmetadata', () => this.options.onDidChangeHeight()));
		this.options.loader.loadObjectUrl(this.media).then(url => {
			if (!this._store.isDisposed) {
				video.src = url;
			}
		}, error => this.showError(error));
	}

	/**
	 * Renders a webview only while the media is in the document, as chat rows are detached when they scroll away.
	 * Each connection gets its own store, which is disposed on disconnect, so late async results can tell they are stale.
	 */
	private renderWhileConnected(render: (container: HTMLElement, store: DisposableStore) => void): void {
		const container = dom.append(this.stage, dom.$('.chat-wp-webview'));
		const connection = this._register(new MutableDisposable<DisposableStore>());
		const observer = dom.append(this.stage, dom.$<dom.ConnectionObserverElement>('connection-observer'));
		observer.hidden = true;
		const mount = () => {
			connection.clear();
			if (!this._store.isDisposed) {
				const store = connection.value = new DisposableStore();
				render(container, store);
			}
		};
		observer.onDidConnect = mount;
		observer.onDidDisconnect = () => connection.clear();
		this._register(toDisposable(() => {
			observer.onDidConnect = undefined;
			observer.onDidDisconnect = undefined;
		}));
		if (observer.isConnected) {
			mount();
		}
	}

	private renderMermaid(): void {
		const source = this.media.source!;
		if (!this.chatOutputRendererService.hasCodeBlockRenderer('mermaid')) {
			dom.append(this.stage, dom.$('pre.chat-wp-source')).textContent = source;
			return;
		}
		this.renderWhileConnected((container, store) => {
			const cts = new CancellationTokenSource();
			store.add(toDisposable(() => cts.dispose(true)));
			this.chatOutputRendererService.renderCodeBlock('mermaid', VSBuffer.fromString(source).buffer, container, { chatSessionResource: this.options.chatSessionResource, title: this.label }, cts.token).then(rendered => {
				if (store.isDisposed) {
					rendered.dispose();
					return;
				}
				store.add(rendered);
				store.add(rendered.onDidChangeHeight(() => this.options.onDidChangeHeight()));
			}, error => {
				if (!store.isDisposed) {
					this.showError(error);
				}
			});
		});
	}

	private renderHtml(): void {
		const html = this.media.path ? this.options.loader.loadText(this.media.path) : Promise.resolve(this.media.source!);
		this.renderWhileConnected((container, store) => {
			html.then(text => {
				if (store.isDisposed) {
					return;
				}
				const webviewOptions = getHtmlPreviewWebviewOptions(this.label);
				const webview = store.add(this.webviewService.createWebviewElement({
					...webviewOptions,
					options: { ...webviewOptions.options, purpose: WebviewContentPurpose.ChatOutputItem },
				}));
				store.add(delegateWebviewScrollToChatWidget(webview, this.options.chatSessionResource, this.chatWidgetService));
				store.add(autorun(reader => {
					const size = webview.intrinsicContentSize.read(reader);
					if (size && Number.isFinite(size.height) && size.height > 0) {
						container.style.height = `${size.height}px`;
						this.options.onDidChangeHeight();
					}
				}));
				webview.setHtml(createHtmlPreviewDocument(text, undefined, 'inline'));
				webview.mountTo(container, dom.getWindow(container));
			}, error => {
				if (!store.isDisposed) {
					this.showError(error);
				}
			});
		});
	}

	private showError(error: unknown): void {
		if (this._store.isDisposed) {
			return;
		}
		dom.clearNode(this.stage);
		for (const element of this.loadedOnly.splice(0)) {
			element.remove();
		}
		const message = dom.append(this.stage, dom.$('.chat-wp-media-error'));
		message.setAttribute('role', 'note');
		dom.append(message, dom.$(ThemeIcon.asCSSSelector(Codicon.warning))).setAttribute('aria-hidden', 'true');
		dom.append(message, dom.$('span')).textContent = error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND && this.media.path
			? localize('chat.workPresentation.mediaNotFound', "Couldn't find {0} at {1}", this.label, this.labelService.getUriLabel(toWorkPresentationMediaUri(this.media.path)))
			: localize('chat.workPresentation.mediaError', "Couldn't show {0}: {1}", this.label, error instanceof Error ? error.message : String(error));
		this.options.onDidChangeHeight();
	}

	/**
	 * A track under a recording with a marker for each comment, and a button that comments on the
	 * current time. A marker seeks to its comment. A comment goes to the chat input with its frame.
	 */
	private renderTimeline(video: HTMLVideoElement, comments: IWorkPresentationTimelineComment[], onComment: NonNullable<IWorkPresentationMediaViewOptions['onTimelineComment']>): void {
		const timeline = dom.append(this.element, dom.$('.chat-wp-timeline'));
		this.loadedOnly.push(timeline);
		const track = dom.append(timeline, dom.$('.chat-wp-timeline-track'));
		track.setAttribute('role', 'group');
		track.setAttribute('aria-label', localize('chat.workPresentation.timeline', "Comments on {0}", this.label));
		const progress = dom.append(track, dom.$('.chat-wp-timeline-progress'));
		progress.setAttribute('aria-hidden', 'true');
		const markers = dom.append(track, dom.$('.chat-wp-timeline-markers'));
		const add = dom.append(timeline, dom.$<HTMLButtonElement>('button.chat-wp-timeline-add'));
		add.type = 'button';
		icon(add, Codicon.comment);
		const addLabel = dom.append(add, dom.$('span'));

		// The field is created when it opens: the markdown renderer replaces every text input in a
		// response, including inside a code block part, with its source text.
		const composer = this.element.insertBefore(dom.$('.chat-wp-timeline-composer'), timeline.nextSibling);
		this.loadedOnly.push(composer);
		composer.hidden = true;
		let input: HTMLInputElement | undefined;

		// The moment and frame the open comment is about, captured together so seeking meanwhile does not change them.
		let pendingTime = 0;
		let pendingFrame: HTMLCanvasElement | undefined;
		const duration = () => Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
		const markerStore = this._register(new DisposableStore());
		const renderMarkers = () => {
			markerStore.clear();
			dom.clearNode(markers);
			const total = duration();
			for (const comment of comments) {
				const marker = dom.append(markers, dom.$<HTMLButtonElement>('button.chat-wp-timeline-marker'));
				marker.type = 'button';
				marker.style.left = total ? `${Math.min(100, comment.time / total * 100)}%` : '0';
				const label = localize('chat.workPresentation.marker', "Comment at {0}: {1}", formatWorkPresentationTime(comment.time), comment.text);
				marker.setAttribute('aria-label', label);
				markerStore.add(this.hoverService.setupDelayedHover(marker, { content: label }));
				markerStore.add(dom.addDisposableListener(marker, dom.EventType.CLICK, () => {
					video.pause();
					video.currentTime = comment.time;
				}));
			}
		};
		const update = () => {
			const total = duration();
			progress.style.width = total ? `${Math.min(100, video.currentTime / total * 100)}%` : '0';
			addLabel.textContent = localize('chat.workPresentation.commentAt', "Comment at {0}", formatWorkPresentationTime(video.currentTime));
		};
		const close = (restoreFocus: boolean) => {
			composer.hidden = true;
			pendingFrame = undefined;
			if (input) {
				input.value = '';
			}
			this.options.onDidChangeHeight();
			if (restoreFocus) {
				add.focus();
			}
		};
		const commit = () => {
			const text = input?.value.trim();
			if (!text) {
				close(true);
				return;
			}
			const comment: IWorkPresentationTimelineComment = { time: pendingTime, text };
			comments.push(comment);
			renderMarkers();
			const frame = pendingFrame;
			close(true);
			if (!frame) {
				onComment(comment, undefined);
				return;
			}
			frame.toBlob(blob => {
				if (!blob) {
					onComment(comment, undefined);
					return;
				}
				blob.arrayBuffer().then(buffer => onComment(comment, {
					label: localize('chat.workPresentation.videoFrame', "{0} at {1}", this.label, formatWorkPresentationTime(comment.time)),
					png: new Uint8Array(buffer),
				}));
			}, 'image/png');
		};

		this._register(dom.addDisposableListener(video, 'timeupdate', update));
		this._register(dom.addDisposableListener(video, 'loadedmetadata', () => {
			update();
			renderMarkers();
		}));
		const createField = (): HTMLInputElement => {
			const field = dom.append(composer, dom.$<HTMLInputElement>('input.chat-wp-timeline-input'));
			field.type = 'text';
			const submit = dom.append(composer, dom.$<HTMLButtonElement>('button.chat-wp-timeline-submit'));
			submit.type = 'button';
			submit.textContent = localize('chat.workPresentation.addComment', "Add to Chat");
			const cancel = dom.append(composer, dom.$<HTMLButtonElement>('button.chat-wp-timeline-cancel'));
			cancel.type = 'button';
			cancel.textContent = localize('chat.workPresentation.cancelComment', "Cancel");
			this._register(dom.addDisposableListener(submit, dom.EventType.CLICK, commit));
			this._register(dom.addDisposableListener(cancel, dom.EventType.CLICK, () => close(true)));
			this._register(dom.addDisposableListener(field, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				if (keyboardEvent.equals(KeyCode.Enter)) {
					dom.EventHelper.stop(event, true);
					commit();
				} else if (keyboardEvent.equals(KeyCode.Escape)) {
					dom.EventHelper.stop(event, true);
					close(true);
				}
			}));
			return field;
		};
		this._register(dom.addDisposableListener(add, dom.EventType.CLICK, () => {
			video.pause();
			pendingTime = video.currentTime;
			pendingFrame = this.captureFrame();
			input ??= createField();
			input.placeholder = localize('chat.workPresentation.commentPlaceholder', "What should change at {0}?", formatWorkPresentationTime(pendingTime));
			input.setAttribute('aria-label', input.placeholder);
			composer.hidden = false;
			this.options.onDidChangeHeight();
			input.focus();
		}));
		update();
		renderMarkers();
	}

	/** The current frame of the recording, or `undefined` when it has none yet. */
	private captureFrame(): HTMLCanvasElement | undefined {
		const video = this._video;
		if (!video?.videoWidth) {
			return undefined;
		}
		// Created in the main window's realm: an auxiliary window's document does not allow creating elements.
		const frame = dom.$<HTMLCanvasElement>('canvas');
		frame.width = video.videoWidth;
		frame.height = video.videoHeight;
		frame.getContext('2d')?.drawImage(video, 0, 0);
		return frame;
	}

	/** Captures what the visual shows right now and opens it for annotation. */
	annotate(): void {
		if (this.image?.complete && this.image.naturalWidth) {
			this.options.onAnnotate({ label: this.label, image: this.image, width: this.image.naturalWidth, height: this.image.naturalHeight });
		} else if (this._video) {
			const video = this._video;
			video.pause();
			const frame = this.captureFrame();
			if (!frame) {
				return;
			}
			this.options.onAnnotate({
				label: localize('chat.workPresentation.videoFrame', "{0} at {1}", this.label, formatWorkPresentationTime(video.currentTime)),
				image: frame,
				width: frame.width,
				height: frame.height,
			});
		}
	}
}
