/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../browser/parts/mobile/contributions/media/mobileOverlayViews.css';
import './media/mobileImageViewer.css';
import * as DOM from '../../../../base/browser/dom.js';
import { Gesture, EventType as TouchEventType } from '../../../../base/browser/touch.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenImageCarouselCollectionArgs, OPEN_IMAGE_CAROUSEL_COMMAND_ID, toImageCarouselCollectionArgs } from '../../../../workbench/contrib/imageCarousel/browser/imageCarouselCommand.js';
import { ICarouselImage, isVideoMimeType } from '../../../../workbench/contrib/imageCarousel/browser/imageCarouselTypes.js';
import { trackMobileSheetNavigation } from '../../../../workbench/contrib/sessions/browser/mobile/mobileSheetNavigation.js';
// Chat skips the Images Preview unless its setting is registered.
import '../../../../workbench/contrib/imageCarousel/common/imageCarouselConfiguration.js';

const $ = DOM.$;

interface ISlide {
	readonly image: ICarouselImage;
	readonly caption: string;
	readonly element: HTMLElement;
	readonly media: HTMLImageElement | HTMLVideoElement;
	readonly video?: HTMLVideoElement;
	requested: boolean;
}

/**
 * The phone presentation of the Images Preview: a full-screen overlay that
 * pages through the images with a native horizontal swipe, instead of the
 * desktop editor pane. Disposing it closes it.
 */
export class MobileImageViewer extends Disposable {

	private readonly _onDidDispose = this._register(new Emitter<void>());
	/** Fires once the viewer closes, either from Back or Escape or because it was disposed. */
	readonly onDidDispose: Event<void> = this._onDidDispose.event;

	private readonly slides: ISlide[] = [];
	private currentIndex: number;
	private disposed = false;

	private readonly overlay: HTMLElement;
	private readonly backButton: HTMLButtonElement;
	private readonly titleElement: HTMLElement;
	private readonly positionElement: HTMLElement;
	private readonly track: HTMLElement;
	private readonly captionElement: HTMLElement;

	constructor(
		container: HTMLElement,
		args: IOpenImageCarouselCollectionArgs,
		private readonly readImage: (uri: URI) => Promise<Uint8Array>,
	) {
		super();

		const previousFocus = DOM.getActiveElement();

		this.overlay = DOM.append(container, $('div.mobile-overlay-view.mobile-image-viewer'));
		this.overlay.setAttribute('role', 'dialog');
		this.overlay.setAttribute('aria-modal', 'true');
		this.overlay.setAttribute('aria-label', args.collection.title);
		this._register(toDisposable(() => {
			this.overlay.remove();
			if (DOM.isHTMLElement(previousFocus) && previousFocus.isConnected) {
				previousFocus.focus();
			}
		}));
		this._register(trackMobileSheetNavigation(container, () => this.dispose()));
		this._register(DOM.addDisposableListener(this.overlay, DOM.EventType.CONTEXT_MENU, e => e.preventDefault()));
		this._register(DOM.addDisposableListener(this.overlay, DOM.EventType.KEY_DOWN, e => this.onKeyDown(e)));

		const header = DOM.append(this.overlay, $('div.mobile-overlay-header'));
		this.backButton = DOM.append(header, $('button.mobile-overlay-back-btn', { type: 'button', tabindex: 0 })) as HTMLButtonElement;
		this.backButton.setAttribute('aria-label', localize('mobileImageViewer.back', "Back"));
		DOM.append(this.backButton, $('span')).classList.add(...ThemeIcon.asClassNameArray(Codicon.chevronLeft));
		this._register(Gesture.addTarget(this.backButton));
		this._register(DOM.addDisposableListener(this.backButton, DOM.EventType.CLICK, () => this.dispose()));
		this._register(DOM.addDisposableListener(this.backButton, TouchEventType.Tap, () => this.dispose()));

		const info = DOM.append(header, $('div.mobile-overlay-header-info'));
		this.titleElement = DOM.append(info, $('div.mobile-overlay-header-title'));
		this.positionElement = DOM.append(info, $('div.mobile-overlay-header-subtitle'));
		this.positionElement.setAttribute('aria-live', 'polite');

		const body = DOM.append(this.overlay, $('div.mobile-overlay-body'));
		this.track = DOM.append(body, $('div.mobile-image-viewer-track', { tabindex: -1 }));
		this.captionElement = DOM.append(body, $('div.mobile-image-viewer-caption'));
		const captionObserver = this._register(new DOM.DisposableResizeObserver('MobileImageViewer.caption', () => this.updateCaptionAccessibility(), DOM.getWindow(container)));
		this._register(captionObserver.observe(this.captionElement));
		this.trapTabFocus();

		for (const section of args.collection.sections) {
			for (const image of section.images) {
				this.slides.push(this.createSlide(image, image.caption || section.title));
			}
		}
		this.currentIndex = Math.min(Math.max(args.startIndex, 0), Math.max(this.slides.length - 1, 0));

		this._register(DOM.addDisposableListener(this.track, DOM.EventType.SCROLL, () => this.onTrackScrolled()));
		for (const type of [DOM.EventType.KEY_UP, DOM.EventType.FOCUS_OUT, DOM.EventType.POINTER_DOWN]) {
			this._register(DOM.addDisposableListener(this.track, type, () => this.track.classList.remove('video-arrow-key')));
		}

		this.scrollToSlide(this.currentIndex);
		this.backButton.focus();
	}

	get index(): number {
		return this.currentIndex;
	}

	private trapTabFocus(): void {
		const end = DOM.append(this.overlay, $('span', { tabindex: 0 }));
		let wrappingBackwards = false;
		this._register(DOM.addDisposableListener(end, DOM.EventType.FOCUS, () => {
			if (!wrappingBackwards) {
				this.backButton.focus();
			}
		}));
		this._register(DOM.addDisposableListener(this.backButton, DOM.EventType.KEY_DOWN, e => {
			if (e.key === 'Tab' && e.shiftKey) {
				// Let the browser tab backwards from the end, including through the video's native controls.
				wrappingBackwards = true;
				end.focus();
				wrappingBackwards = false;
			}
		}));
	}

	/** Pages to the image at `index`, as a swipe would. */
	reveal(index: number): void {
		if (index < 0 || index >= this.slides.length) {
			return;
		}
		this.scrollToSlide(index);
	}

	private get isRTL(): boolean {
		return DOM.getComputedStyle(this.track).direction === 'rtl';
	}

	private scrollToSlide(index: number): void {
		const offset = index * this.track.clientWidth;
		this.track.scrollTo({ left: this.isRTL ? -offset : offset, behavior: 'instant' });
		this.showSlide(index);
	}

	private createSlide(image: ICarouselImage, caption: string): ISlide {
		const element = DOM.append(this.track, $('div.mobile-image-viewer-slide.loading'));
		element.setAttribute('role', 'group');
		element.setAttribute('aria-roledescription', localize('mobileImageViewer.slide', "slide"));
		element.setAttribute('aria-label', image.name);

		if (isVideoMimeType(image.mimeType)) {
			const video = DOM.append(element, $('video')) as HTMLVideoElement;
			video.controls = true;
			video.tabIndex = 0;
			video.playsInline = true;
			video.preload = 'metadata';
			return { image, caption, element, media: video, video, requested: false };
		}
		const img = DOM.append(element, $('img')) as HTMLImageElement;
		img.alt = image.name;
		img.draggable = false;
		return { image, caption, element, media: img, requested: false };
	}

	private onTrackScrolled(): void {
		const width = this.track.clientWidth;
		if (width === 0) {
			return;
		}
		// `scrollLeft` is negative in right-to-left layouts.
		const index = Math.round(Math.abs(this.track.scrollLeft) / width);
		if (index !== this.currentIndex && index >= 0 && index < this.slides.length) {
			this.showSlide(index);
		}
	}

	private showSlide(index: number): void {
		if (index !== this.currentIndex) {
			this.slides[this.currentIndex]?.video?.pause();
		}
		this.currentIndex = index;

		const slide = this.slides[index];
		this.titleElement.textContent = slide?.image.name ?? '';
		this.positionElement.textContent = this.slides.length > 1
			? localize('mobileImageViewer.position', "{0} of {1}", index + 1, this.slides.length)
			: '';
		this.captionElement.textContent = slide?.caption ?? '';
		this.captionElement.scrollTop = 0;
		if (!slide?.caption && DOM.isAncestorOfActiveElement(this.captionElement)) {
			this.backButton.focus();
		}
		this.overlay.classList.toggle('no-caption', !slide?.caption);
		this.updateCaptionAccessibility();

		for (const [slideIndex, { element }] of this.slides.entries()) {
			if (slideIndex !== index && DOM.isAncestorOfActiveElement(element)) {
				this.backButton.focus();
			}
			element.inert = slideIndex !== index;
			element.setAttribute('aria-hidden', String(element.inert));
		}
		for (const neighbor of [index, index - 1, index + 1]) {
			void this.load(neighbor);
		}
	}

	private updateCaptionAccessibility(): void {
		const caption = this.captionElement;
		const overflows = caption.scrollHeight > caption.clientHeight;
		caption.tabIndex = overflows ? 0 : -1;
		if (overflows) {
			caption.setAttribute('role', 'region');
			caption.setAttribute('aria-label', localize('mobileImageViewer.caption', "Caption"));
		} else {
			caption.removeAttribute('role');
			caption.removeAttribute('aria-label');
		}
	}

	private async load(index: number): Promise<void> {
		const slide = this.slides[index];
		if (!slide || slide.requested) {
			return;
		}
		slide.requested = true;
		let bytes: Uint8Array;
		try {
			bytes = await this.readBytes(slide.image);
		} catch {
			this.showLoadError(slide);
			return;
		}
		if (this.disposed) {
			return;
		}
		const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: slide.image.mimeType }));
		this._register(toDisposable(() => URL.revokeObjectURL(url)));
		this._register(DOM.addDisposableListener(slide.media, slide.video ? 'loadedmetadata' : DOM.EventType.LOAD, () => slide.element.classList.remove('loading'), { once: true }));
		this._register(DOM.addDisposableListener(slide.media, DOM.EventType.ERROR, () => this.showLoadError(slide), { once: true }));
		slide.media.src = url;
	}

	private showLoadError(slide: ISlide): void {
		if (this.disposed) {
			return;
		}
		slide.element.classList.remove('loading');
		slide.element.classList.add('error');
		if (DOM.isAncestorOfActiveElement(slide.media)) {
			this.backButton.focus();
		}
		slide.media.remove();
		DOM.append(slide.element, $('div.mobile-image-viewer-error')).textContent = localize('mobileImageViewer.loadError', "Couldn't load {0}", slide.image.name);
	}

	private async readBytes(image: ICarouselImage): Promise<Uint8Array> {
		if (image.data) {
			// Chat passes raw bytes even though the type says VSBuffer.
			return image.data instanceof Uint8Array ? image.data : image.data.buffer;
		}
		if (image.uri) {
			return this.readImage(image.uri);
		}
		throw new Error('The image has no data.');
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			this.dispose();
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			if (e.target === this.slides[this.currentIndex]?.video) {
				// Leave native seeking alone without letting WebKit's default arrow action scroll the track instead.
				this.track.classList.add('video-arrow-key');
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			const forward = (e.key === 'ArrowRight') !== this.isRTL;
			this.reveal(this.currentIndex + (forward ? 1 : -1));
		}
	}

	override dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this._onDidDispose.fire();
		super.dispose();
	}
}

// One viewer at a time: opening another image replaces the open viewer.
const activeViewer = new MutableDisposable<MobileImageViewer>();

/**
 * The phone's handler for the Images Preview command that chat runs when an
 * image is tapped. The phone bundle does not load the desktop editor that
 * otherwise handles it.
 */
export class MobileOpenImageCarouselAction extends Action2 {
	constructor() {
		super({
			id: OPEN_IMAGE_CAROUSEL_COMMAND_ID,
			title: localize2('mobileOpenImageCarousel', "Open in Images Preview"),
			f1: false,
		});
	}

	run(accessor: ServicesAccessor, args?: unknown): void {
		const collectionArgs = toImageCarouselCollectionArgs(args);
		if (!collectionArgs) {
			return;
		}
		const fileService = accessor.get(IFileService);
		activeViewer.clear();
		const viewer = new MobileImageViewer(accessor.get(ILayoutService).mainContainer, collectionArgs, async uri => (await fileService.readFile(uri)).value.buffer);
		activeViewer.value = viewer;
		Event.once(viewer.onDidDispose)(() => {
			if (activeViewer.value === viewer) {
				activeViewer.clear();
			}
		});
	}
}

