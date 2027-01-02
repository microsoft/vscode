/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, PasswordResponses, type PageViewport, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { EventBus, FindState, PDFFindController, PDFLinkService, PDFViewer, RenderingStates } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './index.css';

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'focusPage' }
	| { readonly type: 'goToSection'; readonly index: number; readonly load: number; readonly preserveFocus: boolean }
	| { readonly type: 'find'; readonly query: string; readonly previous?: boolean }
	| { readonly type: 'colors'; readonly inverted: boolean };

type Destination = string | unknown[];

const vscode = acquireVsCodeApi<{ readonly location: string }>();
const assets = new URL('pdfjs/', import.meta.url).href;
const container = document.getElementById('viewerContainer') as HTMLDivElement;
const message = document.getElementById('message')!;
const findWidget = document.getElementById('findWidget')!;
const findInput = document.getElementById('findInput') as HTMLInputElement;
const findCount = document.getElementById('findCount')!;
const findStatus = document.getElementById('findStatus')!;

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
});
linkService.setViewer(viewer);

/** Sets the colors of the pages for the theme, and draws the pages again when they change. Unlike setting the document again, this keeps the search, position, zoom and focus. */
function updatePageColors(): void {
	// Show documents in the colors of high contrast themes, like other editors
	const pageColors = viewer.pageColors = document.body.className.includes('vscode-high-contrast')
		? { background: style.getPropertyValue('--vscode-editor-background'), foreground: style.getPropertyValue('--vscode-editor-foreground') }
		: null;
	(viewer.viewer as HTMLElement).style.setProperty('--page-bg-color', pageColors?.background ?? '');
	// Pages get the colors that the viewer had when their document was set, and would be drawn blank once a newer document destroyed theirs
	if (!viewer.pagesCount || JSON.stringify(viewer.getPageView(0).pageColors) === JSON.stringify(pageColors) || viewer.pdfDocument?.loadingTask.destroyed) {
		return;
	}
	for (let index = 0; index < viewer.pagesCount; index++) {
		const pageView = viewer.getPageView(index);
		pageView.pageColors = pageColors;
		// Draw new canvases, which replace the current ones once drawn, without hiding the text and the links like `reset` and `refresh` do, which loses their focus
		pageView.cancelRendering({ keepAnnotationLayer: true, keepTextLayer: true });
		pageView.renderingState = RenderingStates.INITIAL;
		pageView.detailView?.reset({ keepCanvas: true });
		// Drawing the page creates the layer of the selection again, with the new colors
		pageView.drawLayer?.cancel();
		pageView.drawLayer = null;
	}
	// A new document gets its zoom after pagesinit, which then draws its pages: updating before would save a location without a zoom
	if (viewer.currentScaleValue) {
		viewer.update();
	}
}
updatePageColors();
eventBus.on('pagesinit', updatePageColors);
// The webview sets the classes of the body together with the variables of a new theme
new MutationObserver(updatePageColors).observe(document.body, { attributeFilter: ['class'] });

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
// The load during which the last step of a search went back, which a new version of the file repeats
let backStepLoad = 0;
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
		// pdf.js drops the search of a document that another replaces, but keeps one made before the first
		const rerun = !!viewer.pdfDocument && !findWidget.hidden && !!findInput.value;
		sections = [];
		sectionFocus?.abort();
		viewer.setDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';
		findCount.title = findCount.textContent = findStatus.textContent = '';
		if (rerun) {
			find('', backStepLoad === id);
		}

		// The toolbar needs the labels and the pages, not the outline. pdf.js creates the pages with the first one, and if that fails rejects only `pagesPromise`.
		const [pageLabels] = await Promise.all([pdfDocument.getPageLabels(), Promise.race([viewer.firstPagePromise, viewer.pagesPromise])]);
		if (id !== latestLoad) {
			return; // A newer version of the file arrived meanwhile, and disabled the toolbar
		}
		viewer.setPageLabels(pageLabels);
		setToolbarDocument(pdfDocument.numPages, pageLabels);
		const documentSections = await getSections(pdfDocument);
		if (id !== latestLoad) {
			return;
		}
		sections = documentSections;
		vscode.postMessage({ type: 'loaded', load: id, pageCount: pdfDocument.numPages, outline: sections.map(({ title, level, target }) => ({ title, level, page: target?.page })) });
		// Send the section of the view again, for the new outline
		view = '';
		sendView();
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
	const [page, mode, first] = explicit;
	// For a FitH without a top, pdf.js keeps the place in the current page, and for a FitV without a left, goes to the start of the document: go to the top of the page as for a negative top, or to its left edge
	const fit = typeof first !== 'number' && /^FitB?([HV])$/.exec((mode as { name?: string } | null)?.name ?? '')?.[1];
	return { page: (typeof page === 'number' ? page : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0])) + 1, destination: fit ? [page, mode, fit === 'H' ? -1 : 0] : explicit };
}

/** Returns how far below the top of its page `PDFViewer.scrollPageIntoView` goes to `destination`, in pixels. */
function getTopInPage(viewport: PageViewport, [, mode, ...args]: unknown[]): number {
	// Like pdf.js, the size of the page as it shows, in page units
	const width = viewport.width / viewport.scale, height = viewport.height / viewport.scale;
	const [a, b, c, d] = args.map(arg => typeof arg === 'number' ? arg : undefined);
	const name = (mode as { name?: string } | null)?.name ?? '';
	// Like pdf.js, the corners of the place in page units, where null coordinates are 0, but a missing top, or a negative one of FitH, is the top of the page
	const corners = new Map([
		['XYZ', [[a ?? 0, b ?? height]]],
		['FitH', [[0, a !== undefined && a >= 0 ? a : height]]],
		['FitV', [[a ?? 0, 0], [(a ?? 0) + width, height]]],
		['FitR', [[a ?? 0, b ?? 0], [c ?? 0, d ?? 0]]],
	]).get(name.replace(/^FitB(?=[HV]$)/, 'Fit')) ?? []; // Fit and FitB go to the top of the page
	return corners.length ? Math.max(0, Math.min(...corners.map(([x, y]) => viewport.convertToViewportPoint(x, y)[1]))) : 0;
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
// The status bar shows the page of the toolbar, also when it changes without a scroll
function sendView(): void {
	const section = getCurrentSection();
	// Scrolling within a section of a page changes neither the page, the section nor the zoom
	const current = `${viewer.currentPageNumber} ${section} ${viewer.currentScale}`;
	if (current !== view) {
		view = current;
		vscode.postMessage({ type: 'view', page: viewer.currentPageNumber, section, scale: viewer.currentScale });
	}
}
eventBus.on('pagechanging', sendView);
eventBus.on('updateviewarea', ({ location }: { location: { pdfOpenParams: string } }) => {
	vscode.setState({ location: location.pdfOpenParams.slice(1) });
	sendView();
});

/** Searches the whole document with pdf.js, which only renders the text of the pages near the viewport. */
function find(type: '' | 'again', findPrevious = false): void {
	backStepLoad = type && findPrevious ? latestLoad : 0;
	// pdf.js extracts the text of every page first, so step only with a query, and search without one only to clear the search it holds
	if (findInput.value || (!type && !!viewer.findController?.state)) {
		eventBus.dispatch('find', { source: null, type, query: findInput.value, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious, matchDiacritics: false });
	}
}

function search(): void {
	vscode.postMessage({ type: 'findQuery', query: findInput.value });
	findCount.title = findCount.textContent = findStatus.textContent = '';
	find('');
}

function hideFind(): void {
	// The webview keeps its active element while another editor has the focus
	if (document.hasFocus() && findWidget.contains(document.activeElement)) {
		container.focus();
	}
	findWidget.hidden = true;
	findCount.title = findCount.textContent = findStatus.textContent = '';
	eventBus.dispatch('findbarclose', { source: null });
}

// Search only the text that an input method editor commits
findInput.addEventListener('input', event => {
	if (!(event as InputEvent).isComposing) {
		search();
	}
});
findInput.addEventListener('compositionend', search);
document.getElementById('findPrevious')!.addEventListener('click', () => find('again', true));
document.getElementById('findNext')!.addEventListener('click', () => find('again', false));
document.getElementById('findClose')!.addEventListener('click', hideFind);

let statusTimer = 0;
/** Announces the count once pdf.js searched every page, which it does page by page, sending no count for a page without matches. */
function announceCount(): void {
	if (findCount.textContent && viewer.findController!.pageMatches!.length < linkService.pagesCount) {
		statusTimer = setTimeout(announceCount, 500);
	} else {
		findStatus.textContent = findCount.textContent;
	}
}
for (const event of ['updatefindmatchescount', 'updatefindcontrolstate']) {
	eventBus.on(event, ({ state, matchesCount: { current, total } }: { state?: number; matchesCount: { current: number; total: number } }) => {
		// A new request cancels the announcement of the last count
		clearTimeout(statusTimer);
		// A pending search still has the count of the previous one, and closed Find shows none
		if (state !== FindState.PENDING && !findWidget.hidden) {
			findCount.title = findCount.textContent = total ? findWidget.dataset.matches!.replace('{0}', String(current)).replace('{1}', String(total))
				: state === FindState.NOT_FOUND ? findWidget.dataset.noResults! : '';
			findCount.classList.toggle('no-results', state === FindState.NOT_FOUND);
			statusTimer = setTimeout(announceCount, 500);
		}
	});
}

document.addEventListener('keydown', event => {
	const ctrl = event.ctrlKey || event.metaKey;
	// An input method editor composes text with keys such as Enter and Escape
	const composing = event.isComposing || event.keyCode === 229;
	// Like in the editor, Escape closes Find also while the focus is in the document
	if (event.key === 'Escape' && !composing && !findWidget.hidden) {
		event.stopPropagation();
		hideFind();
	} else if (findWidget.contains(document.activeElement)) {
		if (event.key === 'Enter' && document.activeElement === findInput && !composing && !ctrl && !event.altKey) {
			find('again', event.shiftKey);
		}
		// The webview also sends keys to the workbench, which could run a keybinding instead: Enter and
		// Space press a button, undo and redo are matched by key code, and AltGr is Ctrl+Alt on Windows
		if (composing || ((event.key === 'Enter' || event.key === ' ') && !ctrl && !event.altKey)
			|| (ctrl && !event.altKey && (event.keyCode === 90 || (event.keyCode === 89 && !event.shiftKey)))
			|| (event.getModifierState('AltGraph') && [...event.key].length === 1)) {
			event.stopPropagation();
		}
	}
});

window.addEventListener('message', ({ data }: MessageEvent<ExtensionMessage>) => {
	// Going elsewhere in the document cancels moving the focus to the text of a section
	if (data.type === 'zoom' || data.type === 'focusPage' || data.type === 'goToSection' || data.type === 'find') {
		sectionFocus?.abort();
	}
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
				hideFind();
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
						if (document.hasFocus()) {
							text?.focus({ preventScroll: true });
							if (document.activeElement === text) {
								focus.abort();
							} else if (!container.contains(document.activeElement)) {
								// Meanwhile the document has the focus, not a field of the toolbar or of Find that kept it, e.g. in a floating window, which would take the keys
								container.focus({ preventScroll: true });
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
			if (message.textContent) {
				break;
			}
			// Closed Find opens with the last search of any preview, and searching shows its highlights or stops a search pdf.js kept
			if (findWidget.hidden) {
				const searchAgain = data.query ? data.previous === undefined : !!findInput.value;
				findInput.value = data.query;
				if (searchAgain) {
					find('');
				}
			}
			findWidget.hidden = false;
			// Like in the editor, Find Next shows Find without taking the focus
			if (data.previous !== undefined && findInput.value) {
				find('again', data.previous);
				break;
			}
			// Find takes the focus instead of a Go to Page that waits for the document
			pendingFocusPage = false;
			findInput.focus();
			findInput.select();
			break;
		case 'colors':
			// The styles ignore this in high contrast themes, whose colors the pages already have
			container.classList.toggle('inverted', data.inverted);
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

// Keyboard navigation scrolls the focused element, so move focus from the webview into the document, unless it is in there, e.g. on
// the text of a section, or in the find widget or in the toolbar, where it stays while the webview doesn't have it
window.addEventListener('focus', () => {
	if (!container.contains(document.activeElement) && !findWidget.contains(document.activeElement) && (toolbar.inert || !toolbar.contains(document.activeElement))) {
		container.focus();
	}
});
window.addEventListener('blur', () => {
	pendingFocusPage = false;
	// The page field stays the active element of the unfocused webview, so a click back into it doesn't focus it again
	refocusPage = document.activeElement === pageInput;
	// Leaving the preview cancels moving the focus to the text of a section, and so does using it
	sectionFocus?.abort();
});
for (const type of ['pointerdown', 'keydown', 'wheel', 'click']) {
	window.addEventListener(type, () => sectionFocus?.abort(), true);
}

vscode.postMessage({ type: 'ready' });
