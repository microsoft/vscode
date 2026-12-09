/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, PasswordResponses, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { EventBus, FindState, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './index.css';

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'goToPage'; readonly page: string }
	| { readonly type: 'goToSection'; readonly index: number }
	| { readonly type: 'find'; readonly query: string; readonly previous?: boolean };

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
	// Show documents in the colors of high contrast themes, like other editors
	pageColors: document.body.className.includes('vscode-high-contrast')
		? { background: style.getPropertyValue('--vscode-editor-background'), foreground: style.getPropertyValue('--vscode-editor-foreground') }
		: undefined,
});
linkService.setViewer(viewer);

let loadingTask: PDFDocumentLoadingTask | undefined;
let loads = Promise.resolve();
let latestLoad = 0;
// The load during which the last step of a search went back, which a new version of the file repeats
let backStepLoad = 0;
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
		viewer.setDocument(pdfDocument);
		linkService.setDocument(pdfDocument);
		message.textContent = '';
		findCount.title = findCount.textContent = findStatus.textContent = '';
		if (rerun) {
			find('', backStepLoad === id);
		}

		const [pageLabels, sections] = await Promise.all([pdfDocument.getPageLabels(), getSections(pdfDocument)]);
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
				hideFind();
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
			findInput.focus();
			findInput.select();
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

// Keyboard navigation scrolls the focused element, so move focus from the webview to the document,
// unless it is in the find widget
window.addEventListener('focus', () => {
	if (!findWidget.contains(document.activeElement)) {
		container.focus();
	}
});

vscode.postMessage({ type: 'ready' });
