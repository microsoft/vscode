/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, PasswordResponses, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './index.css';

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'goToPage'; readonly page: string }
	| { readonly type: 'goToSection'; readonly index: number }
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

/**
 * Keeps the search, its selected match and its highlights when the same document is shown again.
 * The viewer resets its find controller whenever it creates the pages of a document.
 */
class FindController extends PDFFindController {
	override setDocument(pdfDocument: PDFDocumentProxy): void {
		if (this._pdfDocument !== shownDocument) {
			super.setDocument(pdfDocument);
		}
	}
}

const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({
	container,
	eventBus,
	linkService,
	findController: new FindController({ eventBus, linkService }),
	annotationMode: AnnotationMode.ENABLE,
	annotationEditorMode: AnnotationEditorType.DISABLE,
	imageResourcesPath: new URL('images/', import.meta.url).href,
});
linkService.setViewer(viewer);

let loadingTask: PDFDocumentLoadingTask | undefined;
let loads = Promise.resolve();
let latestLoad = 0;
let sectionDestinations: Destination[] = [];
let pageLabels: string[] | null = null;
let shownDocument: PDFDocumentProxy | undefined;
let pagesReady = false;
let setPassword: ((password: string) => void) | undefined;

/**
 * Returns the colors of high contrast themes, to show documents in them like other editors, or
 * `undefined` to show documents in their own colors.
 */
function getPageColors(): { background: string; foreground: string } | undefined {
	if (!document.body.classList.contains('vscode-high-contrast')) {
		return undefined;
	}
	const style = getComputedStyle(document.documentElement);
	return { background: style.getPropertyValue('--vscode-editor-background'), foreground: style.getPropertyValue('--vscode-editor-foreground') };
}

/**
 * Shows `pdfDocument` in the colors of the current theme, at the position in the state if there is
 * one. pdf.js only applies the colors when it creates the pages of a document.
 */
function showDocument(pdfDocument: PDFDocumentProxy): void {
	// Loading a newer version of the file destroys this document
	const isCurrent = () => viewer.pdfDocument === pdfDocument && !pdfDocument.loadingTask.destroyed;
	const location = vscode.getState()?.location;
	const restore = () => {
		viewer.currentScaleValue = 'auto';
		if (location) {
			// The new version of the file may have fewer pages
			linkService.setHash(location.replace(/^page=\d+/, page => `page=${Math.min(Number(page.slice(5)), pdfDocument.numPages)}`));
		}
	};
	eventBus.on('pagesinit', () => {
		// The labels of the previous pages are gone when the document is shown again
		if (pageLabels && isCurrent()) {
			viewer.setPageLabels(pageLabels);
		}
		restore();
	}, { once: true });
	viewer.pageColors = getPageColors() ?? null;
	// pdf.js sets the background of the pages for the colors, but doesn't remove it without them
	container.querySelector<HTMLDivElement>('.pdfViewer')?.style.removeProperty('--page-bg-color');
	// Creating the pages removes a focused link or annotation, which would leave focus on the body
	// where keyboard navigation doesn't scroll the document
	if (document.hasFocus() && document.activeElement !== container && container.contains(document.activeElement)) {
		container.focus({ preventScroll: true });
	}
	shownDocument = pdfDocument;
	pagesReady = false;
	viewer.setDocument(pdfDocument);
	void viewer.pagesPromise?.then(() => {
		if (!isCurrent()) {
			return;
		}
		// Until all pages are known, pages have the size of the first one, so like the viewer of
		// pdf.js, restore the position again when some pages have another size
		if (location && !viewer.hasEqualPageSizes) {
			restore();
			viewer.update(); // Updates the position in the state
		}
		pagesReady = true;
		updatePageColors();
	}, () => { /* pdf.js logs why it can't show the pages */ });
}

/**
 * Shows the document again if the theme changed to, from or between the colors of high contrast
 * themes. pdf.js would add the pages twice if this happened while it still creates them, so changes
 * until then are applied together once the pages are ready.
 */
function updatePageColors(): void {
	const pdfDocument = viewer.pdfDocument;
	// While a newer version of the file loads, the shown document is already destroyed
	if (pagesReady && pdfDocument && !pdfDocument.loadingTask.destroyed && JSON.stringify(getPageColors() ?? null) !== JSON.stringify(viewer.pageColors)) {
		showDocument(pdfDocument);
	}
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
		pageLabels = null;
		// Restore the position after a reload or after the editor was hidden
		showDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';

		const [labels, sections] = await Promise.all([pdfDocument.getPageLabels(), getSections(pdfDocument)]);
		pageLabels = labels;
		viewer.setPageLabels(pageLabels);
		sectionDestinations = sections.map(section => section.destination);
		vscode.postMessage({ type: 'loaded', pageCount: pdfDocument.numPages, pageLabels, outline: sections.map(({ title, level, page }) => ({ title, level, page })) });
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
			visit(item.items, level + 1);
		}
	};
	visit(await pdfDocument.getOutline(), 0);
	return Promise.all(sections.map(async section => ({ ...section, page: await getPageNumber(pdfDocument, section.destination).catch(() => undefined) })));
}

async function getPageNumber(pdfDocument: PDFDocumentProxy, destination: Destination): Promise<number> {
	const [page] = (typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination) ?? [];
	return typeof page === 'number' ? page + 1 : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0]) + 1;
}

let view = '';
eventBus.on('updateviewarea', ({ location }: { location: { pageNumber: number; pdfOpenParams: string } }) => {
	vscode.setState({ location: location.pdfOpenParams.slice(1) });
	// Scrolling within a page changes neither the page nor the zoom
	const current = `${location.pageNumber} ${viewer.currentScale}`;
	if (current !== view) {
		view = current;
		vscode.postMessage({ type: 'view', page: location.pageNumber, scale: viewer.currentScale });
	}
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
			if (typeof data.value === 'number') {
				viewer.updateScale({ steps: data.value });
			} else {
				viewer.currentScaleValue = data.value;
			}
			break;
		case 'goToPage':
			viewer.currentPageLabel = data.page;
			break;
		case 'goToSection':
			void linkService.goToDestination(sectionDestinations[data.index]);
			break;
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

// Keyboard navigation scrolls the focused element, so move focus from the webview to the document
window.addEventListener('focus', () => container.focus());

// The webview updates the classes and the colors of the theme in place
const themeObserver = new MutationObserver(updatePageColors);
themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

vscode.postMessage({ type: 'ready' });
