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
	| { readonly type: 'focusPage' }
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

const toolbar = document.getElementById('toolbar')!;
const pageInput = document.getElementById('pageInput') as HTMLInputElement;
const zoomSelect = document.getElementById('zoomSelect') as HTMLSelectElement;
let toolbarTimer: ReturnType<typeof setTimeout> | undefined;
let pageEdited = false;
let pendingFocusPage = false;
let refocusPage = false;

function showToolbar(): void {
	toolbar.classList.add('visible');
	clearTimeout(toolbarTimer);
	toolbarTimer = setTimeout(() => toolbar.classList.remove('visible'), 2500);
}

/** Enables the toolbar once the viewer created the pages of a document, or disables it while none shows. */
function setToolbarDocument(pageCount: number, pageLabels: readonly string[] | null = null): void {
	if (!pageCount && document.hasFocus() && toolbar.contains(document.activeElement)) {
		container.focus();
	}
	toolbar.inert = !pageCount;
	pageInput.size = Math.min(10, (pageLabels ?? []).reduce((size, label) => Math.max(size, label.length), Math.max(2, String(pageCount).length)));
	showPage();
	showToolbar();
	if (pageCount && pendingFocusPage && document.hasFocus()) {
		pageInput.focus();
	}
	pendingFocusPage &&= !pageCount;
}

function showPage(keepTyped = false): void {
	const page = String(viewer.currentPageNumber);
	const label = viewer.currentPageLabel || page; // Some documents have empty page labels
	if (!keepTyped) {
		// Selected, so that typing replaces it
		pageInput.setRangeText(label, 0, pageInput.value.length, 'select');
		setPageState('', false);
	}
	// Like the viewer of pdf.js, show the page number next to a different page label
	document.getElementById('pageCount')!.textContent = toolbar.dataset[label === page ? 'pageCount' : 'pageOfPages']!.replace('{0}', page).replace('{1}', String(viewer.pagesCount));
}

/** Shows an error about the page field, or none, and whether it has a typed page instead of the current one. */
function setPageState(error: string, edited = true): void {
	pageEdited = edited;
	document.getElementById('pageError')!.textContent = error;
	pageInput.setAttribute('aria-invalid', String(!!error));
}

function showZoom(): void {
	// Other zoom levels, such as the automatic one, show in the first option, which is hidden
	zoomSelect.options[0].textContent = `${Math.round(viewer.currentScale * 100)}%`;
	zoomSelect.value = viewer.currentScaleValue;
	zoomSelect.selectedIndex = Math.max(0, zoomSelect.selectedIndex);
}

eventBus.on('pagechanging', () => showPage(pageEdited));
eventBus.on('scalechanging', showZoom);
pageInput.addEventListener('input', () => setPageState(''));
pageInput.addEventListener('blur', () => showPage());
toolbar.addEventListener('keydown', event => {
	refocusPage = false;
	const composing = event.isComposing || event.keyCode === 229;
	const plain = !composing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
	// The webview sends keys to the workbench's shortcuts and prevents undo: keep the toolbar's, IME, AltGr (Ctrl+Alt on Windows) and field undo keys
	if (composing || (plain && ['Escape', 'Enter', ' '].includes(event.key)) || (event.key.length === 1 && event.getModifierState('AltGraph'))
		|| (event.target === pageInput && (event.ctrlKey || event.metaKey) && !event.altKey && (event.keyCode === 90 || (event.keyCode === 89 && !event.shiftKey)))) {
		event.stopPropagation();
	}
	if (plain && (event.key === 'Escape' || (event.key === 'Enter' && event.target === pageInput))) {
		event.preventDefault();
		// Escape, and Enter without a typed page, return to the document. Like the viewer, prefer page labels to numbers.
		const typed = event.key === 'Enter' && pageEdited ? pageInput.value : '';
		const page = (typed && viewer.pageLabelToPageNumber(typed)) || Number(typed);
		if (Number.isInteger(page) && page >= 1 && page <= viewer.pagesCount) {
			viewer.currentPageNumber = page;
		} else if (typed.trim()) {
			setPageState(toolbar.dataset.noPage!.replace('{0}', () => typed));
			return;
		}
		container.focus();
	}
});
// A click leaves the focus where it is, e.g. in the document to scroll it with the keyboard, unless it is in a field.
// Like Tab, a click that focuses the page field, also back from another window, keeps the page selected, so that typing replaces it.
toolbar.addEventListener('mousedown', event => {
	if (event.target === pageInput && (document.activeElement !== pageInput || refocusPage)) {
		event.preventDefault();
		pageInput.focus();
	} else if (!(event.target as Element).matches('input, select')) {
		event.preventDefault();
	}
	refocusPage = false;
});
for (const [id, steps] of [['zoomOut', -1], ['zoomIn', 1]] as const) {
	document.getElementById(id)!.addEventListener('click', () => { viewer.updateScale({ steps }); showZoom(); });
}
zoomSelect.addEventListener('change', () => viewer.currentScaleValue = zoomSelect.value);
// After a pick with the pointer's primary button, return to the document, unlike when the keyboard browses the zoom levels
const focusDocument = () => container.focus();
zoomSelect.addEventListener('pointerdown', event => event.button === 0 && zoomSelect.addEventListener('change', focusDocument, { once: true }));
zoomSelect.addEventListener('blur', () => zoomSelect.removeEventListener('change', focusDocument));
zoomSelect.addEventListener('keydown', () => zoomSelect.removeEventListener('change', focusDocument));
document.addEventListener('pointermove', showToolbar);
document.addEventListener('click', showToolbar); // A tap doesn't move the pointer
container.addEventListener('scroll', showToolbar);

let loadingTask: PDFDocumentLoadingTask | undefined;
let loads = Promise.resolve();
let latestLoad = 0;
let sectionDestinations: Destination[] = [];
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
		if (id !== latestLoad) {
			return; // pdf.js can still resolve the task of a version that a newer one replaced
		}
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
		viewer.setDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';

		// The toolbar needs the labels and the pages, not the outline. pdf.js creates the pages with the first one, and if that fails rejects only `pagesPromise`.
		const [pageLabels] = await Promise.all([pdfDocument.getPageLabels(), Promise.race([viewer.firstPagePromise, viewer.pagesPromise])]);
		if (id !== latestLoad) {
			return; // A newer version of the file arrived meanwhile, and disabled the toolbar
		}
		viewer.setPageLabels(pageLabels);
		setToolbarDocument(pdfDocument.numPages, pageLabels);
		const sections = await getSections(pdfDocument);
		if (id !== latestLoad) {
			return;
		}
		sectionDestinations = sections.map(section => section.destination);
		vscode.postMessage({ type: 'loaded', pageCount: pdfDocument.numPages, outline: sections.map(({ title, level, page }) => ({ title, level, page })) });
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
// The status bar shows the page of the toolbar, also when it changes without a scroll
function sendView(): void {
	// Scrolling within a page changes neither the page nor the zoom
	const current = `${viewer.currentPageNumber} ${viewer.currentScale}`;
	if (current !== view) {
		view = current;
		vscode.postMessage({ type: 'view', page: viewer.currentPageNumber, scale: viewer.currentScale });
	}
}
eventBus.on('pagechanging', sendView);
eventBus.on('updateviewarea', ({ location }: { location: { pdfOpenParams: string } }) => {
	vscode.setState({ location: location.pdfOpenParams.slice(1) });
	sendView();
});
for (const event of ['updatefindmatchescount', 'updatefindcontrolstate']) {
	eventBus.on(event, ({ matchesCount }: { matchesCount: { current: number; total: number } }) => vscode.postMessage({ type: 'find', ...matchesCount }));
}

window.addEventListener('message', ({ data }: MessageEvent<ExtensionMessage>) => {
	switch (data.type) {
		case 'load': {
			const id = ++latestLoad;
			setToolbarDocument(0);
			// A document that waits for its password would hold up the next one
			void loadingTask?.destroy();
			loads = loads.then(() => load(data.data, id)).catch(() => vscode.postMessage({ type: 'error' }));
			break;
		}
		case 'message':
			if (data.load === undefined || data.load === latestLoad) {
				message.textContent = data.text;
				pendingFocusPage = false;
				setToolbarDocument(0);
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
			showZoom(); // pdf.js reports no new zoom value with the same scale
			break;
		case 'focusPage':
			// While no document shows, once one enables the toolbar, if the preview keeps the focus
			pendingFocusPage = toolbar.inert;
			pageInput.focus();
			pageInput.select();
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

// Like the PDF viewer of Chrome, zoom with Ctrl and the mouse wheel, which is also what pinching on a
// trackpad sends
window.addEventListener('wheel', event => {
	if (event.ctrlKey) {
		event.preventDefault();
		// Horizontal scrolling would leave Fit Width or Fit Page without zooming
		if (event.deltaY) {
			viewer.updateScale({ scaleFactor: Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) / 100), origin: [event.clientX, event.clientY], drawingDelay: 400 });
			showZoom(); // pdf.js reports no new zoom value when a small pinch rounds to the same scale
		}
	} else if (toolbar.contains(event.target as Node)) {
		// The toolbar isn't in the document, so scroll the document under it, by pixels like scrollBy
		const [x, y] = [[1, 1], [16, 16], [container.clientWidth, container.clientHeight]][event.deltaMode];
		container.scrollBy(event.deltaX * x, event.deltaY * y);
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
window.addEventListener('focus', () => {
	// The focus stays in the toolbar while the webview doesn't have it
	if (toolbar.inert || !toolbar.contains(document.activeElement)) {
		container.focus();
	}
});
window.addEventListener('blur', () => {
	pendingFocusPage = false;
	// The page field stays the active element of the unfocused webview, so a click back into it doesn't focus it again
	refocusPage = document.activeElement === pageInput;
});

vscode.postMessage({ type: 'ready' });
