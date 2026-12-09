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
let sections: Awaited<ReturnType<typeof getSections>> = [];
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
		sections = [];
		sectionFocus?.abort();
		viewer.setDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';

		const [pageLabels, documentSections] = await Promise.all([pdfDocument.getPageLabels(), getSections(pdfDocument)]);
		viewer.setPageLabels(pageLabels);
		sections = documentSections;
		vscode.postMessage({ type: 'loaded', load: id, pageCount: pdfDocument.numPages, pageLabels, outline: sections.map(({ title, level, target }) => ({ title, level, page: target?.page })) });
		// Send the section of the view again, for the new outline
		view = '';
		viewer.update();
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
async function getSections(pdfDocument: PDFDocumentProxy) {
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

/** Returns the explicit form of `destination` and the number of its page. */
async function resolveDestination(pdfDocument: PDFDocumentProxy, destination: Destination): Promise<{ page: number; destination: unknown[] }> {
	const explicit = (typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination) ?? [];
	const [page] = explicit;
	return { page: (typeof page === 'number' ? page : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0])) + 1, destination: explicit };
}

/** Returns how far below the top of its page `PDFViewer.scrollPageIntoView` goes to `destination`, in pixels. */
function getTopInPage(viewport: PageViewport, [, mode, ...args]: unknown[]): number {
	const name = (mode as { name?: string } | null)?.name;
	// Like pdf.js, the top of the page without a top, or for FitH and FitBH, with a negative one, and for FitR, the top of the rectangle
	const points: unknown[][] = name === 'XYZ' ? [args] : name === 'FitH' || name === 'FitBH' ? [[0, typeof args[0] === 'number' && args[0] >= 0 ? args[0] : undefined]] : name === 'FitR' ? [args, args.slice(2)] : [];
	const tops = points.flatMap(([left, top]) => typeof top === 'number' ? [viewport.convertToViewportPoint(typeof left === 'number' ? left : 0, top)[1]] : []);
	return tops.length ? Math.max(0, Math.min(...tops)) : 0;
}

/**
 * Returns the index of the section at the top of the view, or at the end of the document, whose last
 * sections may not reach the top, of the last section in the view.
 */
function getCurrentSection(): number {
	// Not when the whole document fits in the view
	const atEnd = container.scrollTop > 0 && container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
	// The top of the view, or at the start of the document, of the first page, below its margin
	const firstPage: HTMLDivElement | undefined = viewer.getPageView(0)?.div;
	const viewTop = Math.max(container.getBoundingClientRect().top, firstPage?.isConnected ? firstPage.getBoundingClientRect().top + firstPage.clientTop : -Infinity);
	// With room for the rounding of the position that pdf.js scrolls to
	const limit = viewTop + (atEnd ? container.clientHeight : 2);
	let current = -1;
	let currentTop = -Infinity;
	for (const [index, { target }] of sections.entries()) {
		const pageView: { readonly div: HTMLDivElement; readonly viewport: PageViewport } | undefined = target && viewer.getPageView(target.page - 1);
		const top = target && pageView?.div.isConnected ? pageView.div.getBoundingClientRect().top + pageView.div.clientTop + getTopInPage(pageView.viewport, target.destination) : Infinity;
		// Of the sections that start at the same place, like a chapter and its first section, the last
		if (top <= limit && top >= currentTop) {
			current = index;
			currentTop = top;
		}
	}
	return current;
}

let view = '';
eventBus.on('updateviewarea', ({ location }: { location: { pageNumber: number; pdfOpenParams: string } }) => {
	vscode.setState({ location: location.pdfOpenParams.slice(1) });
	const section = getCurrentSection();
	// Scrolling within a section of a page changes neither the page, the section nor the zoom
	const current = `${location.pageNumber} ${section} ${viewer.currentScale}`;
	if (current !== view) {
		view = current;
		vscode.postMessage({ type: 'view', page: location.pageNumber, section, scale: viewer.currentScale });
	}
});
for (const event of ['updatefindmatchescount', 'updatefindcontrolstate']) {
	eventBus.on(event, ({ matchesCount }: { matchesCount: { current: number; total: number } }) => vscode.postMessage({ type: 'find', ...matchesCount }));
}

window.addEventListener('message', ({ data }: MessageEvent<ExtensionMessage>) => {
	// Going elsewhere in the document cancels moving the focus to the text of a section
	if (data.type === 'zoom' || data.type === 'goToPage' || data.type === 'goToSection' || data.type === 'find') {
		sectionFocus?.abort();
	}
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
			if (typeof data.value === 'number') {
				viewer.updateScale({ steps: data.value });
			} else {
				viewer.currentScaleValue = data.value;
			}
			break;
		case 'goToPage':
			viewer.currentPageLabel = data.page;
			break;
		case 'goToSection': {
			// An index of the outline of another load would lead to another section
			const target = data.load === latestLoad ? sections[data.index]?.target : undefined;
			if (target) {
				// Not `PDFLinkService.goToDestination`, which focuses the page once it is drawn, and that can scroll away from the section
				viewer.scrollPageIntoView({ pageNumber: target.page, destArray: target.destination });
				if (!data.preserveFocus) {
					// For screen readers, move the focus to the text of the page like links do, but without scrolling, once it is shown
					const focus = sectionFocus = new AbortController();
					const focusText = () => {
						const text: HTMLElement | undefined = viewer.getPageView(target.page - 1)?.textLayer?.div;
						// Only while the preview has the focus, which can arrive after this message, and until the text takes it, which it can't while it is hidden to be drawn again
						if (text && document.hasFocus()) {
							text.focus({ preventScroll: true });
							if (document.activeElement === text) {
								focus.abort();
							}
						}
					};
					eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => pageNumber === target.page && focusText(), { signal: focus.signal });
					window.addEventListener('focus', focusText, { signal: focus.signal });
					focusText();
				}
			}
			break;
		}
		case 'find':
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

// Keyboard navigation scrolls the focused element, so move focus from the webview into the document, unless it is in there, e.g. on the text of a section
window.addEventListener('focus', () => container.contains(document.activeElement) || container.focus());
// Leaving the preview or using it cancels moving the focus to the text of a section
window.addEventListener('blur', () => sectionFocus?.abort());
for (const type of ['pointerdown', 'keydown', 'wheel']) {
	window.addEventListener(type, () => sectionFocus?.abort(), true);
}

vscode.postMessage({ type: 'ready' });
