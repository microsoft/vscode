/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, PasswordResponses, PixelsPerInch, type PageViewport, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './index.css';

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'goToPage'; readonly page: string }
	| { readonly type: 'goToSection'; readonly index: number; readonly load: number; readonly focus: boolean }
	| { readonly type: 'find'; readonly query: string; readonly again: boolean; readonly previous: boolean }
	| { readonly type: 'findClose' };

type Destination = string | unknown[];

/**
 * A section of the outline of the document, with the place it points to when pdf.js could resolve it.
 */
interface Section {
	readonly title: string;
	readonly level: number;
	readonly target: { readonly pageIndex: number; readonly destination: unknown[] } | undefined;
}

/** The parts of a page view of pdf.js that the preview reads. */
interface PageView {
	readonly div: HTMLDivElement;
	readonly viewport: PageViewport;
	/** The rotation of the viewer, without the rotation of the page itself. */
	readonly rotation: number;
	readonly scale: number;
	readonly width: number;
	readonly height: number;
	readonly textLayer?: { readonly div: HTMLDivElement } | null;
	/** The page, once pdf.js loaded it. */
	readonly pdfPage: PDFPageProxy | null;
	setPdfPage(pdfPage: PDFPageProxy): void;
}

const vscode = acquireVsCodeApi<{ readonly location: string }>();
const assets = new URL('pdfjs/', import.meta.url).href;
const container = document.getElementById('viewerContainer') as HTMLDivElement;
const message = document.getElementById('message')!;

// The worker can't load files through the service worker of the webview, so start it from its
// source and let pdf.js load CMaps and fonts on the page (`useWorkerFetch: false`)
const workerStarted = fetch(`${assets}pdf.worker.min.mjs`).then(response => response.text()).then(source => {
	GlobalWorkerOptions.workerPort = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' });
});

const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const style = getComputedStyle(document.documentElement);
const viewer = new PDFViewer({
	container,
	eventBus,
	linkService,
	findController: new PDFFindController({ eventBus, linkService }),
	annotationMode: AnnotationMode.ENABLE,
	annotationEditorMode: AnnotationEditorType.DISABLE,
	imageResourcesPath: new URL('images/', import.meta.url).href,
	// Show documents in the colors of high contrast themes, like other editors
	pageColors: document.body.className.includes('vscode-high-contrast')
		? { background: style.getPropertyValue('--vscode-editor-background'), foreground: style.getPropertyValue('--vscode-editor-foreground') }
		: undefined,
});
linkService.setViewer(viewer);

let loadingTask: PDFDocumentLoadingTask | undefined;
let loads = Promise.resolve();
let latestLoad = 0;
let sections: readonly Section[] = [];
/** The load of the document that {@link sections} come from. */
let sectionsLoad = 0;
/** Moves the focus to a page that is being rendered. */
let pendingFocus: AbortController | undefined;
/**
 * Counts the jumps to sections and the other ways the view goes elsewhere, so that a jump that waits for
 * its page knows when the view went elsewhere meanwhile.
 */
let navigations = 0;
/** Restores the position again once the sizes of all pages are known, unless the view changes meanwhile. */
let pendingRestore: AbortController | undefined;
let setPassword: ((password: string) => void) | undefined;

/**
 * Cancels the jump to a section that waits for its page, the focus that a jump moves to its page, and
 * the restore of the position that waits for the pages, when the view goes elsewhere.
 */
function supersedeJump(): void {
	navigations++;
	pendingFocus?.abort();
	pendingRestore?.abort();
}

async function load(data: Uint8Array, id: number): Promise<void> {
	await workerStarted;
	// Documents share the worker, which pdf.js only allows once the previous document is destroyed
	await loadingTask?.destroy();
	if (id !== latestLoad) {
		return; // A newer version of the file arrived meanwhile
	}
	// No `wasmUrl`: the preview doesn't ship the image decoders (see esbuild.webview.mts), so JPEG
	// 2000 and JBIG2 images don't show, but the rest of the page does
	const task = loadingTask = getDocument({
		data,
		cMapUrl: `${assets}cmaps/`,
		standardFontDataUrl: `${assets}standard_fonts/`,
		useWorkerFetch: false,
		enableXfa: false,
	});
	task.onPassword = (callback: (password: string) => void, reason: number) => {
		setPassword = callback;
		vscode.postMessage({ type: 'password', incorrect: reason === PasswordResponses.INCORRECT_PASSWORD, load: id });
	};

	try {
		const pdfDocument = await task.promise;
		// Restore the position after a reload or after the editor was hidden
		const location = vscode.getState()?.location;
		const restore = () => {
			viewer.currentScaleValue = 'auto';
			if (location) {
				// The new version of the file may have fewer pages
				linkService.setHash(location.replace(/^page=\d+/, page => `page=${Math.min(Number(page.slice(5)), pdfDocument.numPages)}`));
			}
		};
		eventBus.on('pagesinit', () => {
			restore();
			// Until all pages are known, pages have the size of the first one, so like the viewer of
			// pdf.js, restore the position again when some pages have another size, unless the
			// preview went to a section, or the user went elsewhere or zoomed meanwhile
			pendingRestore?.abort();
			const restoring = pendingRestore = new AbortController();
			void viewer.pagesPromise?.then(() => location && !viewer.hasEqualPageSizes && id === latestLoad && !restoring.signal.aborted && restore());
		}, { once: true });
		// The sections of the previous document don't point into this one
		sections = [];
		pendingFocus?.abort();
		viewer.setDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';

		const [pageLabels, documentSections] = await Promise.all([pdfDocument.getPageLabels(), getSections(pdfDocument)]);
		viewer.setPageLabels(pageLabels);
		sections = documentSections;
		sectionsLoad = id;
		vscode.postMessage({ type: 'loaded', load: id, pageCount: pdfDocument.numPages, pageLabels, outline: sections.map(({ title, level, target }) => ({ title, level, page: target ? target.pageIndex + 1 : undefined })) });
		// The section of the view may have been sent for the previous document
		view = '';
		postView();
	} catch {
		// Unless a newer document replaced this one
		if (!task.destroyed) {
			vscode.postMessage({ type: 'error' });
		}
	}
}

/**
 * Returns the sections of the outline of `pdfDocument` that point to a place in the document.
 */
async function getSections(pdfDocument: PDFDocumentProxy): Promise<Section[]> {
	const items: { title: string; level: number; destination: Destination }[] = [];
	const visit = (outline: Awaited<ReturnType<PDFDocumentProxy['getOutline']>> | null, level: number) => {
		for (const item of outline ?? []) {
			if (item.dest) {
				items.push({ title: item.title, level, destination: item.dest });
			}
			// The items of a bookmark that leads nowhere take its place
			visit(item.items, item.dest ? level + 1 : level);
		}
	};
	visit(await pdfDocument.getOutline(), 0);
	return Promise.all(items.map(async ({ title, level, destination }) => ({ title, level, target: await resolveDestination(pdfDocument, destination).catch(() => undefined) })));
}

/**
 * Returns the page of `destination`, from 0, and its explicit form, which says where it is on the page.
 */
async function resolveDestination(pdfDocument: PDFDocumentProxy, destination: Destination): Promise<{ pageIndex: number; destination: unknown[] }> {
	const explicit = typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination;
	if (!Array.isArray(explicit)) {
		throw new Error('The destination is not in the document');
	}
	const [page] = explicit;
	return { pageIndex: typeof page === 'number' ? page : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0]), destination: explicit };
}

/**
 * Returns how far below the top of its page pdf.js scrolls to `destination`, in pixels of the page,
 * like `PDFViewer.scrollPageIntoView` computes it.
 */
function getTopInPage(pageView: PageView, destination: unknown[]): number {
	const [, mode, ...args] = destination;
	const value = (index: number) => typeof args[index] === 'number' ? args[index] : null;
	// pdf.js uses the size of the page in its units for positions that are missing
	const rotated = pageView.rotation % 180 !== 0;
	const pageWidth = (rotated ? pageView.height : pageView.width) / pageView.scale / PixelsPerInch.PDF_TO_CSS_UNITS;
	const pageHeight = (rotated ? pageView.width : pageView.height) / pageView.scale / PixelsPerInch.PDF_TO_CSS_UNITS;
	let x = 0;
	let y = 0;
	let width = 0;
	let height = 0;
	switch ((mode as { name?: unknown } | null)?.name) {
		case 'XYZ':
			x = value(0) ?? 0;
			y = value(1) ?? pageHeight;
			break;
		case 'FitH':
		case 'FitBH': {
			// Without a top, pdf.js keeps the position of the view, which a section can't follow, so
			// the section starts at the top of the page
			const top = value(0);
			y = top !== null && top >= 0 ? top : pageHeight;
			break;
		}
		case 'FitV':
		case 'FitBV':
			x = value(0) ?? 0;
			width = pageWidth;
			height = pageHeight;
			break;
		case 'FitR':
			x = value(0) ?? 0;
			y = value(1) ?? 0;
			width = (value(2) ?? 0) - x;
			height = (value(3) ?? 0) - y;
			break;
		default:
			return 0; // The top of the page
	}
	const { viewport } = pageView;
	return Math.max(0, Math.min(viewport.convertToViewportPoint(x, y)[1], viewport.convertToViewportPoint(x + width, y + height)[1]));
}

/**
 * Returns the index of the section at the top of the view: the section that starts the nearest above
 * it. At the end of the document, whose last sections may not reach the top, it is the last section
 * that starts in the view.
 */
function getCurrentSection(): number | undefined {
	// pdf.js may only show some of the pages, so only the pages at the top of the view are measured, and
	// sections on other pages are compared by their page
	let pageIndex = viewPage - 1;
	let pageView = viewer.getPageView(pageIndex) as PageView | undefined;
	if (!pageView?.div.isConnected) {
		return undefined;
	}
	// At the end of the document, when pdf.js shows its last page and can't scroll further
	const lastPage = viewer.getPageView(viewer.pagesCount - 1) as PageView | undefined;
	const atEnd = !!lastPage?.div.isConnected && container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
	// The top of the view, with room for the rounding of the position that pdf.js scrolls to, or at the
	// end of the document, its bottom
	const limit = container.getBoundingClientRect().top + container.clientTop + (atEnd ? container.clientHeight : 2);
	const getPageTop = (view: PageView) => view.div.getBoundingClientRect().top + view.div.clientTop;
	for (let next = viewer.getPageView(pageIndex + 1) as PageView | undefined; next?.div.isConnected && getPageTop(next) <= limit; next = viewer.getPageView(pageIndex + 1) as PageView | undefined) {
		pageIndex++;
		pageView = next;
	}
	const limitInPage = limit - getPageTop(pageView);
	let current: { readonly index: number; readonly pageIndex: number; readonly top: number; readonly level: number } | undefined;
	sections.forEach(({ level, target }, index) => {
		const sectionPage = target && viewer.getPageView(target.pageIndex) as PageView | undefined;
		if (!target || !sectionPage || target.pageIndex > pageIndex) {
			return;
		}
		const top = getTopInPage(sectionPage, target.destination);
		if (target.pageIndex === pageIndex && top > limitInPage) {
			return;
		}
		// The nearest section, and of sections that start at the same place, like a chapter and its
		// first section, the deepest
		if (!current || target.pageIndex > current.pageIndex || (target.pageIndex === current.pageIndex && (top > current.top || (top === current.top && level >= current.level)))) {
			current = { index, pageIndex: target.pageIndex, top, level };
		}
	});
	return current?.index;
}

/**
 * Goes to a section like pdf.js goes to the destination of a link, but without its focus on the text
 * layer of the page once it is rendered, which scrolls the page into view again, away from the section.
 */
async function goToSection(target: NonNullable<Section['target']>, focus: boolean): Promise<void> {
	supersedeJump();
	const jump = navigations;
	// Before waiting for the page, so that input of the user meanwhile keeps the focus where it is
	const focusing = focus ? pendingFocus = new AbortController() : undefined;
	const pageView = viewer.getPageView(target.pageIndex) as PageView | undefined;
	const pdfDocument = viewer.pdfDocument;
	// Until pdf.js loads a page, its view has the size of the first page, which may put the section
	// elsewhere, so load it like pdf.js does before it renders a page
	if (pageView && !pageView.pdfPage && pdfDocument) {
		const pdfPage = await pdfDocument.getPage(target.pageIndex + 1).catch(() => undefined);
		if (jump !== navigations || viewer.pdfDocument !== pdfDocument) {
			return; // The view went elsewhere or another document came meanwhile
		}
		if (pdfPage && !pageView.pdfPage) {
			pageView.setPdfPage(pdfPage);
		}
	}
	viewer.scrollPageIntoView({ pageNumber: target.pageIndex + 1, destArray: target.destination });
	if (focusing && !focusing.signal.aborted) {
		focusTextLayer(target.pageIndex + 1, focusing);
	}
}

/**
 * Moves the focus to the text of a page, like pdf.js does after going to a link so that screen readers
 * continue there, but without scrolling the page into view again. The webview doesn't take the focus:
 * the text gets it once it is rendered and the webview has the focus, unless `controller` aborts.
 */
function focusTextLayer(pageNumber: number, controller: AbortController): void {
	const focus = () => {
		const textLayer = (viewer.getPageView(pageNumber - 1) as PageView | undefined)?.textLayer?.div;
		if (textLayer?.isConnected && document.hasFocus()) {
			textLayer.focus({ preventScroll: true });
			if (document.activeElement === textLayer) {
				controller.abort();
			}
		}
	};
	eventBus.on('textlayerrendered', ({ pageNumber: rendered }: { pageNumber: number }) => {
		if (rendered === pageNumber) {
			focus();
		}
	}, { signal: controller.signal });
	window.addEventListener('focus', focus, { signal: controller.signal });
	focus();
}

let view = '';
let viewPage = 1;
function postView(): void {
	const section = getCurrentSection();
	// Scrolling within a section of a page changes neither the page, the section nor the zoom
	const current = `${viewPage} ${section} ${viewer.currentScale}`;
	if (current !== view) {
		view = current;
		vscode.postMessage({ type: 'view', page: viewPage, section, scale: viewer.currentScale });
	}
}

eventBus.on('updateviewarea', ({ location }: { location: { pageNumber: number; pdfOpenParams: string } }) => {
	vscode.setState({ location: location.pdfOpenParams.slice(1) });
	viewPage = location.pageNumber;
	postView();
});
for (const event of ['updatefindmatchescount', 'updatefindcontrolstate']) {
	eventBus.on(event, ({ matchesCount }: { matchesCount: { current: number; total: number } }) => vscode.postMessage({ type: 'find', ...matchesCount }));
}

window.addEventListener('message', ({ data }: MessageEvent<ExtensionMessage>) => {
	switch (data.type) {
		case 'load': {
			const id = ++latestLoad;
			// A document that waits for its password would hold up the next one
			void loadingTask?.destroy();
			loads = loads.then(() => load(data.data, id)).catch(() => vscode.postMessage({ type: 'error' }));
			break;
		}
		case 'message':
			if (data.load === undefined || data.load === latestLoad) {
				message.textContent = data.text;
			}
			break;
		case 'password':
			if (data.load === latestLoad) {
				setPassword?.(data.password);
			}
			break;
		case 'zoom':
			// Restoring the position again would restore the zoom too
			pendingRestore?.abort();
			if (typeof data.value === 'number') {
				viewer.updateScale({ steps: data.value });
			} else {
				viewer.currentScaleValue = data.value;
			}
			break;
		case 'goToPage':
			supersedeJump();
			viewer.currentPageLabel = data.page;
			break;
		case 'goToSection': {
			// An index of the outline of another load would lead to another section
			const target = data.load === sectionsLoad ? sections[data.index]?.target : undefined;
			if (target) {
				void goToSection(target, data.focus);
			}
			break;
		}
		case 'find':
			// Finding goes to a match
			supersedeJump();
			eventBus.dispatch('find', { source: null, type: data.again ? 'again' : '', query: data.query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: data.previous, matchDiacritics: false });
			break;
		case 'findClose':
			eventBus.dispatch('findbarclose', { source: null });
			break;
	}
});

// Zoom with Ctrl or Cmd and the mouse wheel, which is also what pinching on a trackpad sends
container.addEventListener('wheel', event => {
	if (event.ctrlKey || event.metaKey) {
		event.preventDefault();
		viewer.updateScale({ scaleFactor: Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) / 100), origin: [event.clientX, event.clientY], drawingDelay: 400 });
	}
}, { passive: false });

// Fit the pages to the editor again when it is resized
window.addEventListener('resize', () => {
	const scale = viewer.currentScaleValue;
	if (scale === 'auto' || scale === 'page-width' || scale === 'page-fit') {
		viewer.currentScaleValue = scale;
	}
	viewer.update();
});

// Keyboard navigation scrolls the focused element, so move focus from the webview to the document, unless
// it is in the document already, e.g. on the page of a section that the preview went to
window.addEventListener('focus', () => {
	if (!container.contains(document.activeElement)) {
		container.focus();
	}
});
// Where the user goes, e.g. with a link or by scrolling, or puts the focus, the preview doesn't go to a
// section or move the focus there any more
for (const type of ['pointerdown', 'keydown', 'wheel']) {
	window.addEventListener(type, supersedeJump, true);
}

vscode.postMessage({ type: 'ready' });
