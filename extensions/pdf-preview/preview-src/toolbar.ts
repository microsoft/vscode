/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';

/** How long the toolbar stays after the pointer stops moving and the document stops scrolling. */
const hideDelay = 2500;

/**
 * The toolbar at the bottom of the preview, with the page to go to and the zoom. Like the toolbars
 * of the PDF viewers of browsers, it shows while the pointer moves or the document scrolls, and
 * while it has the focus or the pointer.
 */
export class Toolbar {

	private readonly _pageInput: HTMLInputElement;
	private readonly _pageCount: HTMLElement;
	private readonly _pageError: HTMLElement;
	private readonly _zoomSelect: HTMLSelectElement;
	private readonly _currentZoom: HTMLOptionElement;
	private _pages = 0;
	private _pageLabels: readonly string[] | null = null;
	private _hideTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly _element: HTMLElement,
		private readonly _viewer: PDFViewer,
		eventBus: EventBus,
		private readonly _container: HTMLElement,
	) {
		this._pageInput = _element.querySelector<HTMLInputElement>('#pageInput')!;
		this._pageCount = _element.querySelector<HTMLElement>('#pageCount')!;
		this._pageError = _element.querySelector<HTMLElement>('#pageError')!;
		this._zoomSelect = _element.querySelector<HTMLSelectElement>('#zoomSelect')!;
		this._currentZoom = _element.querySelector<HTMLOptionElement>('#currentZoom')!;

		eventBus.on('pagechanging', ({ pageNumber, pageLabel }: { pageNumber: number; pageLabel: string | null }) => {
			// Don't replace what the user is typing
			if (!this.hasFocus || document.activeElement !== this._pageInput) {
				this._pageInput.value = pageLabel ?? String(pageNumber);
			}
		});
		eventBus.on('scalechanging', ({ scale, presetValue }: { scale: number; presetValue?: string }) => this._showZoom(scale, presetValue));

		this._pageInput.addEventListener('focus', () => this._pageInput.select());
		this._pageInput.addEventListener('input', () => this._setError(undefined));
		this._pageInput.addEventListener('blur', () => this._resetPage());
		this._pageInput.addEventListener('keydown', event => {
			const modifier = event.ctrlKey || event.metaKey;
			if (event.isComposing || event.keyCode === 229) {
				// The key is for the input method, e.g. Enter to accept a candidate or Escape to cancel
				event.stopPropagation();
			} else if (event.key.length === 1 && event.getModifierState('AltGraph')) {
				// A character typed with AltGr, e.g. ś on Polish keyboards. Windows reports AltGr as Ctrl
				// and Alt, so the webview would take AltGr+S for Save and not type the character.
				event.stopPropagation();
			} else if (event.key === 'Enter' && !modifier && !event.altKey && !event.shiftKey) {
				event.preventDefault();
				// The webview would also send the key to the workbench, which could run a keybinding
				event.stopPropagation();
				this._goToPage(this._pageInput.value);
			} else if (modifier && !event.altKey && (event.keyCode === 90 || (event.keyCode === 89 && !event.shiftKey))) {
				// The webview would undo in the workbench instead of in the field. Like the webview, use
				// the key codes of Z and Y, which keyboard layouts with other letters also have.
				event.stopPropagation();
			}
		});
		_element.addEventListener('keydown', event => {
			if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				this._container.focus();
			} else if ((event.key === 'Enter' || event.key === ' ') && event.target !== this._pageInput) {
				// The key activates a zoom button or the zoom selector
				event.stopPropagation();
			}
		});
		_element.querySelector('#zoomOut')!.addEventListener('click', () => {
			_viewer.updateScale({ steps: -1 });
			this.updateZoom();
		});
		_element.querySelector('#zoomIn')!.addEventListener('click', () => {
			_viewer.updateScale({ steps: 1 });
			this.updateZoom();
		});
		this._zoomSelect.addEventListener('change', () => {
			if (this._zoomSelect.value) {
				_viewer.currentScaleValue = this._zoomSelect.value;
			}
		});

		document.addEventListener('mousemove', () => this.show());
		_container.addEventListener('scroll', () => this.show(), { passive: true });
		_element.addEventListener('focusin', () => this.show());
		// Until a document shows, the toolbar can't take the focus
		_element.inert = true;
	}

	/**
	 * Whether the focus is in the toolbar. A control can stay the active element of the webview after
	 * the webview loses the focus, also while the toolbar is disabled.
	 */
	public get hasFocus(): boolean {
		return document.hasFocus() && !this._element.inert && this._element.contains(document.activeElement);
	}

	/**
	 * Shows the pages of a document that was loaded, or hides the toolbar when no document shows.
	 */
	public setDocument(pages: number, pageLabels: readonly string[] | null): void {
		this._pages = pages;
		this._pageLabels = pageLabels;
		if (!pages) {
			clearTimeout(this._hideTimer);
			if (this.hasFocus) {
				this._container.focus();
			}
			this._element.classList.remove('visible');
			this._element.inert = true;
			return;
		}
		this._element.inert = false;
		this._pageCount.textContent = this._element.dataset.pageCount!.replace('{0}', String(pages));
		let size = String(pages).length;
		for (const label of pageLabels ?? []) {
			size = Math.max(size, label.length);
		}
		this._pageInput.size = Math.max(2, size);
		this._resetPage();
		this.show();
	}

	/**
	 * Shows the toolbar and moves the focus to the page, so that the user types the page to go to.
	 */
	public focusPage(): void {
		if (this._pages) {
			this.show();
			this._pageInput.focus();
			this._pageInput.select();
		}
	}

	public show(): void {
		if (!this._pages) {
			return;
		}
		this._element.classList.add('visible');
		clearTimeout(this._hideTimer);
		this._hideTimer = setTimeout(() => this._hide(), hideDelay);
	}

	private _hide(): void {
		if (this.hasFocus || this._element.matches(':hover')) {
			this._hideTimer = setTimeout(() => this._hide(), hideDelay);
		} else {
			this._element.classList.remove('visible');
		}
	}

	private _goToPage(value: string): void {
		// Like the viewer, prefer a page label over a page number. Labels can start or end with spaces.
		const label = this._pageLabels?.includes(value) ? value : this._pageLabels?.includes(value.trim()) ? value.trim() : undefined;
		const number = /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
		if (label !== undefined) {
			this._viewer.currentPageLabel = label;
		} else if (number >= 1 && number <= this._pages) {
			this._viewer.currentPageNumber = number;
		} else {
			// A function, so that `$` in the typed text isn't a replacement pattern
			this._setError(this._element.dataset.noPage!.replace('{0}', () => value.trim()));
			return;
		}
		this._container.focus();
	}

	/**
	 * Shows the current page again, e.g. after the user typed another one but didn't go there.
	 */
	private _resetPage(): void {
		this._pageInput.value = this._viewer.currentPageLabel ?? String(this._viewer.currentPageNumber);
		this._setError(undefined);
	}

	private _setError(message: string | undefined): void {
		this._pageError.textContent = message ?? '';
		this._pageInput.classList.toggle('invalid', !!message);
		this._pageInput.setAttribute('aria-invalid', String(!!message));
	}

	/**
	 * Shows the zoom level of the viewer, e.g. after it was set from the status bar.
	 */
	public updateZoom(): void {
		const value = this._viewer.currentScaleValue;
		this._showZoom(this._viewer.currentScale, ['page-width', 'page-fit', 'page-actual', 'auto'].includes(value) ? value : undefined);
	}

	private _showZoom(scale: number, presetValue: string | undefined): void {
		const option = [...this._zoomSelect.options].find(option => option.value && (option.value === presetValue || (!presetValue && Math.abs(Number(option.value) - scale) < 1e-6)));
		if (option) {
			this._zoomSelect.value = option.value;
		} else {
			this._currentZoom.textContent = `${Math.round(scale * 100)}%`;
			this._zoomSelect.value = '';
		}
	}
}
