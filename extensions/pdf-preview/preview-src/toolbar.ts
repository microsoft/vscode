/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';

/**
 * The toolbar at the bottom of the preview, with the page to go to and the zoom. Like in browsers,
 * it shows while the pointer moves or the document scrolls, and while it has the focus or the pointer.
 */
export class Toolbar {

	private readonly _pageInput = document.getElementById('pageInput') as HTMLInputElement;
	private readonly _zoomSelect = document.getElementById('zoomSelect') as HTMLSelectElement;
	private _pages = 0;
	private _pageLabels: readonly string[] | null = null;
	/** Whether the user typed in the page field since it showed the current page. */
	private _edited = false;
	private _hideTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly _element: HTMLElement,
		private readonly _viewer: PDFViewer,
		eventBus: EventBus,
		private readonly _container: HTMLElement,
	) {
		eventBus.on('pagechanging', () => {
			this._showCount();
			if (!this._edited) {
				this._resetPage();
			}
		});
		eventBus.on('scalechanging', () => this.updateZoom());

		this._pageInput.addEventListener('input', () => {
			this._edited = true;
			this._setError('');
		});
		this._pageInput.addEventListener('blur', () => this._resetPage());
		_element.addEventListener('keydown', event => {
			const modifier = event.ctrlKey || event.metaKey;
			const plain = !modifier && !event.altKey && !event.shiftKey;
			const composing = event.isComposing || event.keyCode === 229;
			const inField = event.target === this._pageInput;
			if (plain && !composing && (event.key === 'Escape' || (event.key === 'Enter' && inField))) {
				event.preventDefault();
				// Enter without a typed page returns to the document, like Escape
				if (event.key === 'Enter' && this._edited) {
					this._goToPage();
				} else {
					this._container.focus();
				}
			}
			// The webview sends keys to the workbench and prevents the default of some, e.g. undo and redo by key code
			// (Z is 90, Y is 89). Keep the toolbar's keys, input method keys and AltGr characters (Ctrl+Alt on Windows).
			if (composing || (plain && ['Escape', 'Enter', ' '].includes(event.key))
				|| (event.key.length === 1 && event.getModifierState('AltGraph'))
				|| (inField && modifier && !event.altKey && (event.keyCode === 90 || (event.keyCode === 89 && !event.shiftKey)))) {
				event.stopPropagation();
			}
		});
		// A click leaves the focus where it is, e.g. in the document to scroll it with the keyboard, unless it is in a field
		_element.addEventListener('mousedown', event => {
			if (event.target !== this._pageInput && event.target !== this._zoomSelect) {
				event.preventDefault();
			}
		});
		for (const [id, steps] of [['zoomOut', -1], ['zoomIn', 1]] as const) {
			document.getElementById(id)!.addEventListener('click', () => {
				_viewer.updateScale({ steps });
				this.updateZoom();
			});
		}
		this._zoomSelect.addEventListener('change', () => _viewer.currentScaleValue = this._zoomSelect.value);

		document.addEventListener('mousemove', () => this.show());
		_container.addEventListener('scroll', () => this.show(), { passive: true });
	}

	/** Whether the focus is in the toolbar: a control stays the active element when the webview loses the focus. */
	public get hasFocus(): boolean {
		return document.hasFocus() && !this._element.inert && this._element.contains(document.activeElement);
	}

	/** Shows the pages of a loaded document, or disables the toolbar while no document shows. */
	public setDocument(pages: number, pageLabels: readonly string[] | null = null): void {
		if (!pages && this.hasFocus) {
			this._container.focus();
		}
		this._pages = pages;
		this._pageLabels = pageLabels;
		this._element.inert = !pages;
		this._element.classList.remove('visible');
		if (pages) {
			this._showCount();
			this._pageInput.size = (pageLabels ?? []).reduce((size, label) => Math.max(size, label.length), Math.max(2, String(pages).length));
			this._resetPage();
			this.show();
		}
	}

	/** Moves the focus to the page field, unless the toolbar is disabled. */
	public focusPage(): void {
		this._pageInput.focus();
		this._pageInput.select();
	}

	/** Shows the toolbar for a while. It also shows while it has the pointer or the focus (see index.css). */
	public show(): void {
		if (this._pages) {
			this._element.classList.add('visible');
			clearTimeout(this._hideTimer);
			this._hideTimer = setTimeout(() => this._element.classList.remove('visible'), 2500);
		}
	}

	private _goToPage(): void {
		const typed = this._pageInput.value;
		const value = typed.trim();
		const labels = this._pageLabels ?? [];
		// Like the viewer, prefer a page label over a page number, and the typed label over a trimmed one
		const exact = typed ? labels.indexOf(typed) : -1;
		const index = exact >= 0 ? exact : labels.findIndex(label => value && label.trim() === value);
		const page = index >= 0 ? index + 1 : /^\d+$/.test(value) ? Number(value) : 0;
		if (page >= 1 && page <= this._pages) {
			this._viewer.currentPageNumber = page;
		} else if (value) {
			// A function, so that `$&` in the typed page isn't a replacement pattern
			this._setError(this._element.dataset.noPage!.replace('{0}', () => value));
			return;
		}
		this._container.focus();
	}

	private _resetPage(): void {
		const label = this._viewer.currentPageLabel;
		// Selected, so that typing replaces it. Some documents have empty or blank page labels.
		this._pageInput.setRangeText(label?.trim() ? label : String(this._viewer.currentPageNumber), 0, this._pageInput.value.length, 'select');
		this._edited = false;
		this._setError('');
	}

	/** Shows the number of pages, and like the viewer of pdf.js, which of them the current page is when the field shows page labels. */
	private _showCount(): void {
		const { dataset } = this._element;
		document.getElementById('pageCount')!.textContent = this._pageLabels
			? dataset.pageOfPages!.replace('{0}', String(this._viewer.currentPageNumber)).replace('{1}', String(this._pages))
			: dataset.pageCount!.replace('{0}', String(this._pages));
	}

	private _setError(message: string): void {
		document.getElementById('pageError')!.textContent = message;
		this._pageInput.setAttribute('aria-invalid', String(!!message));
	}

	/** Shows the zoom of the viewer, also a new value with the previous scale, which pdf.js doesn't report. */
	public updateZoom(): void {
		this._zoomSelect.options[0].textContent = `${Math.round(this._viewer.currentScale * 100)}%`;
		this._zoomSelect.value = this._viewer.currentScaleValue;
		// Other zoom levels show in the first, hidden option
		this._zoomSelect.selectedIndex = Math.max(0, this._zoomSelect.selectedIndex);
	}
}
