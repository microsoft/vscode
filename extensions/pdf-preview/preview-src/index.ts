/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, PasswordResponses, type PageViewport, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './index.css';

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'goToPage'; readonly page: string }
	| { readonly type: 'goToSection'; readonly index: number; readonly load: number; readonly preserveFocus: boolean }
	| { readonly type: 'find'; readonly query: string; readonly again: boolean; readonly previous: boolean }
	| { readonly type: 'findClose' };

type Destination = string | unknown[];

interface Section {
	readonly title: string;
	readonly level: number;
	/** Where the section starts, if pdf.js can resolve it: its page, from 0, and its explicit destination. */
	readonly target: { readonly pageIndex: number; readonly destination: unknown[] } | undefined;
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
/** The indices of the {@link sections} by the page that they start on. */
const sectionsByPage = new Map<number, number[]>();
/** The pages of {@link sectionsByPage}, in order. */
let pagesWithSections: number[] = [];
let sectionFocus: AbortController | undefined;
let setPassword: ((password: string) => void) | undefined;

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
			// pdf.js, restore the position again when some pages have another size
			void viewer.pagesPromise?.then(() => location && !viewer.hasEqualPageSizes && id === latestLoad && restore());
		}, { once: true });
		// The sections of the previous document don't point into this one
		sections = [];
		sectionsByPage.clear();
		pagesWithSections = [];
		sectionFocus?.abort();
		viewer.setDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';

		const [pageLabels, documentSections] = await Promise.all([pdfDocument.getPageLabels(), getSections(pdfDocument)]);
		viewer.setPageLabels(pageLabels);
		sections = documentSections;
		sectionsLoad = id;
		sections.forEach(({ target }, index) => {
			if (target && !sectionsByPage.get(target.pageIndex)?.push(index)) {
				sectionsByPage.set(target.pageIndex, [index]);
			}
		});
		pagesWithSections = [...sectionsByPage.keys()].sort((a, b) => a - b);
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
	const sections: { title: string; level: number; destination: Destination }[] = [];
	const visit = (items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>> | null, level: number) => {
		for (const item of items ?? []) {
			if (item.dest) {
				sections.push({ title: item.title, level, destination: item.dest });
			}
			// The items of a bookmark that leads nowhere take its place
			visit(item.items, item.dest ? level + 1 : level);
		}
	};
	visit(await pdfDocument.getOutline(), 0);
	return Promise.all(sections.map(async ({ title, level, destination }) => ({ title, level, target: await resolveDestination(pdfDocument, destination).catch(() => undefined) })));
}

async function resolveDestination(pdfDocument: PDFDocumentProxy, destination: Destination): Promise<NonNullable<Section['target']>> {
	const explicit = (typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination) ?? [];
	const [page] = explicit;
	return { pageIndex: typeof page === 'number' ? page : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0]), destination: explicit };
}

/**
 * Returns how far below the top of its page `PDFViewer.scrollPageIntoView` goes to `destination`, in
 * pixels, for a viewer that isn't rotated.
 */
function getTopInPage(viewport: PageViewport, [, mode, ...args]: unknown[]): number {
	const [x, y, x2, y2] = args.map(arg => typeof arg === 'number' ? arg : undefined);
	const pageHeight = viewport.height / viewport.scale;
	let corners: [number, number][];
	switch ((mode as { name?: unknown } | null)?.name) {
		case 'XYZ':
			corners = [[x ?? 0, y ?? pageHeight]];
			break;
		case 'FitH':
		case 'FitBH':
			// The only argument is the top, without which pdf.js goes to the top of the page
			corners = [[0, x !== undefined && x >= 0 ? x : pageHeight]];
			break;
		case 'FitR':
			corners = [[x ?? 0, y ?? 0], [x2 ?? 0, y2 ?? 0]];
			break;
		default:
			return 0; // The top of the page
	}
	return Math.max(0, Math.min(...corners.map(([left, top]) => viewport.convertToViewportPoint(left, top)[1])));
}

/**
 * Returns the index of the section at the top of the view: the one that starts the nearest above it, or
 * at the end of the document, whose last sections may not reach the top, the last one in the view.
 */
function getCurrentSection(): number | undefined {
	// Not when the whole document fits, whose top is in the view
	const atEnd = container.scrollTop > 0 && container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
	// With room for the rounding of the position that pdf.js scrolls to
	const limit = container.getBoundingClientRect().top + container.clientTop + (atEnd ? container.clientHeight : 2);
	let current: { readonly index: number; readonly pageIndex: number; readonly top: number; readonly level: number } | undefined;
	// Of the sections on a page that start above `limitInPage`, the last, or of those that start at the same place, like a chapter and its first section, the deepest
	const findOnPage = (pageIndex: number, limitInPage: number) => {
		const viewport = (viewer.getPageView(pageIndex) as { readonly viewport: PageViewport } | undefined)?.viewport;
		if (!viewport) {
			return;
		}
		for (const index of sectionsByPage.get(pageIndex) ?? []) {
			const { level, target } = sections[index];
			const top = getTopInPage(viewport, target!.destination);
			if (top <= limitInPage && (!current || pageIndex > current.pageIndex || top > current.top || (top === current.top && level >= current.level))) {
				current = { index, pageIndex, top, level };
			}
		}
	};
	// Only the pages in the view are measured: pdf.js detaches the others of huge documents
	for (let pageIndex = viewPage - 1; ; pageIndex++) {
		const div = (viewer.getPageView(pageIndex) as { readonly div: HTMLDivElement } | undefined)?.div;
		const pageTop = div?.isConnected ? div.getBoundingClientRect().top + div.clientTop : Infinity;
		if (pageTop > limit) {
			break;
		}
		findOnPage(pageIndex, limit - pageTop);
	}
	// Or else, the last section on the nearest earlier page that has some
	const earlierPage = current ? undefined : pagesWithSections.findLast(pageIndex => pageIndex < viewPage - 1);
	if (earlierPage !== undefined) {
		findOnPage(earlierPage, Infinity);
	}
	return current?.index;
}

/** Moves the focus to the text of a page for screen readers like links do, but without scrolling, once the preview has the focus and the text is shown. */
function focusTextLayer(pageNumber: number): void {
	const focus = sectionFocus = new AbortController();
	const tryFocus = () => {
		const textLayer = (viewer.getPageView(pageNumber - 1) as { readonly textLayer?: { readonly div: HTMLDivElement } | null } | undefined)?.textLayer?.div;
		// Only while the preview has the focus, and done once the text takes it, which it doesn't while it is hidden to be drawn again
		if (textLayer && document.hasFocus()) {
			textLayer.focus({ preventScroll: true });
			if (document.activeElement === textLayer) {
				focus.abort();
			}
		}
	};
	eventBus.on('textlayerrendered', (event: { pageNumber: number }) => event.pageNumber === pageNumber && tryFocus(), { signal: focus.signal });
	// The webview takes the focus after the preview goes to the section
	window.addEventListener('focus', tryFocus, { signal: focus.signal });
	tryFocus();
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
			sectionFocus?.abort();
			if (typeof data.value === 'number') {
				viewer.updateScale({ steps: data.value });
			} else {
				viewer.currentScaleValue = data.value;
			}
			break;
		case 'goToPage':
			sectionFocus?.abort();
			viewer.currentPageLabel = data.page;
			break;
		case 'goToSection': {
			sectionFocus?.abort();
			// An index of the outline of another load would lead to another section
			const target = data.load === sectionsLoad ? sections[data.index]?.target : undefined;
			if (target) {
				viewer.scrollPageIntoView({ pageNumber: target.pageIndex + 1, destArray: target.destination });
				if (!data.preserveFocus) {
					focusTextLayer(target.pageIndex + 1);
				}
			}
			break;
		}
		case 'find':
			sectionFocus?.abort();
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

// Keyboard navigation scrolls the focused element, so move focus from the webview into the document
window.addEventListener('focus', () => {
	if (!container.contains(document.activeElement)) {
		container.focus();
	}
});
// Leaving the preview, or going or putting the focus elsewhere in it, cancels focusing the page of a section
for (const type of ['blur', 'pointerdown', 'keydown', 'wheel']) {
	window.addEventListener(type, () => sectionFocus?.abort(), true);
}

vscode.postMessage({ type: 'ready' });
