/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs';

interface MatchesCount {
	readonly current: number;
	readonly total: number;
}

/** `FindState.NOT_FOUND` and `FindState.PENDING` of pdf.js. */
const notFound = 1;
const pending = 3;

/**
 * A find widget like the editor's, which searches the whole document with the find controller of
 * pdf.js and shows the number of matches.
 */
export class FindWidget {

	private readonly _element = document.getElementById('findWidget')!;
	private readonly _input = document.getElementById('findInput') as HTMLInputElement;
	private readonly _count = document.getElementById('findCount')!;
	/** A live region outside the widget, so that Find Next also announces its match while Find is closed. */
	private readonly _status = document.getElementById('findStatus')!;
	/** False while an error or a request for the password covers the document. */
	private _enabled = true;
	/** Whether to announce the result of Find Next or Find Previous while Find is closed. */
	private _announceResult = false;
	/** Whether the first or a new document loads, which holds back the last search until it shows. */
	private _replacing = true;
	private _pending: [type: '' | 'again', findPrevious: boolean][] = [];
	/** Called when the search that Find reruns on a new document has a result, before pdf.js scrolls to it. */
	private _onDidRefresh: (() => void) | undefined;

	/** @param query The last search, which the webview keeps while the editor is hidden. */
	constructor(
		private readonly _eventBus: EventBus,
		private readonly _container: HTMLElement,
		query: string,
		onDidChangeQuery: (query: string) => void,
	) {
		this._input.value = query;
		const update = () => {
			// Some browsers also send an input event after the composition ends
			if (this._input.value !== query) {
				query = this._input.value;
				onDidChangeQuery(query);
				this._showCount({ current: 0, total: 0 });
				this._find('', false);
			}
		};
		// Search only the text that an input method editor commits
		this._input.addEventListener('input', event => {
			if (!(event as InputEvent).isComposing) {
				update();
			}
		});
		this._input.addEventListener('compositionend', update);
		this._element.addEventListener('keydown', event => {
			const ctrl = event.ctrlKey || event.metaKey;
			// An input method editor composes text with keys such as Enter and Escape
			const composing = event.isComposing || event.keyCode === 229;
			if (event.key === 'Enter' && !ctrl && !event.altKey && !composing && event.target === this._input) {
				event.preventDefault();
				this.findAgain(event.shiftKey);
			}
			// The webview also sends keys to the workbench, which could run a keybinding instead: Enter
			// and Space click a button, the webview matches undo and redo by key code, and on Windows
			// AltGr is Ctrl+Alt
			if (composing || ((event.key === 'Enter' || event.key === ' ') && !ctrl && !event.altKey)
				|| (ctrl && !event.altKey && (event.keyCode === 90 || (event.keyCode === 89 && !event.shiftKey)))
				|| (event.getModifierState('AltGraph') && [...event.key].length === 1)) {
				event.stopPropagation();
			}
		});
		// Like in the editor, Escape closes Find also while the focus is in the document
		document.addEventListener('keydown', event => {
			if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !this._element.inert) {
				event.preventDefault();
				event.stopPropagation();
				this.hide();
			}
		});
		document.getElementById('findPrevious')!.addEventListener('click', () => this.findAgain(true));
		document.getElementById('findNext')!.addEventListener('click', () => this.findAgain(false));
		document.getElementById('findClose')!.addEventListener('click', () => this.hide());

		// The count grows while pdf.js searches the pages
		_eventBus.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: MatchesCount }) => {
			if (!this._replacing) {
				this._showCount(matchesCount);
			}
		});
		_eventBus.on('updatefindcontrolstate', ({ state, matchesCount }: { state: number; matchesCount: MatchesCount }) => {
			// A pending search still has the count of the last one, and the document being replaced its own
			if (state === pending || this._replacing) {
				return;
			}
			this._showCount(matchesCount, state === notFound);
			this._onDidRefresh?.();
			this._onDidRefresh = undefined;
			// pdf.js counts the matches of the page that it moved to right after this event
			queueMicrotask(() => {
				// Run the next search held back meanwhile, as pdf.js drops one made while it still searches
				const next = this._pending.shift();
				if (next) {
					this._find(...next);
				} else if (this._announceResult && this._count.textContent && document.hasFocus()) {
					this._announceResult = false;
					this._status.textContent = this._count.textContent;
				}
			});
		});
	}

	/**
	 * Whether the focus is in the widget. The document keeps its active element while another
	 * editor has the focus.
	 */
	public get hasFocus(): boolean {
		return document.hasFocus() && !this._element.inert && this._element.contains(document.activeElement);
	}

	/**
	 * Holds back searches while a new document replaces the old one, whose matches no longer apply.
	 */
	public replaceDocument(): void {
		this._replacing = true;
		this._showCount({ current: 0, total: 0 });
		this._status.textContent = '';
	}

	/**
	 * Enables Find when a document shows, which runs the searches held back meanwhile or reruns an
	 * open search, or closes and disables it while an error or a request for the password covers the
	 * preview.
	 */
	public setEnabled(enabled: boolean, onDidRefresh?: () => void): void {
		this._enabled = enabled;
		if (enabled) {
			this._replacing = false;
			const next = this._pending.shift();
			if (next) {
				this._find(...next);
			} else if (!this._element.inert && this._input.value) {
				this._find('', false);
				this._onDidRefresh = onDidRefresh;
			}
		} else {
			this.hide();
		}
	}

	/**
	 * Shows the widget and moves the focus to it, with the last search selected.
	 */
	public show(): void {
		if (!this._enabled) {
			return;
		}
		// Closing removed the highlights
		if (this._element.inert && this._input.value) {
			this._find('', false);
		}
		this._element.inert = false;
		this._input.focus();
		this._input.select();
	}

	/**
	 * Hides the widget and the highlights, and returns to the document.
	 */
	public hide(): void {
		if (this.hasFocus) {
			this._container.focus();
		}
		this._element.inert = true;
		this._announceResult = false;
		this._pending = [];
		this._onDidRefresh = undefined;
		this._status.textContent = '';
		this._eventBus.dispatch('findbarclose', { source: null });
	}

	/**
	 * Moves to the next or the previous match of the last search. Returns false when there is no
	 * search, so that Find has to open instead.
	 */
	public findAgain(previous: boolean): boolean {
		if (!this._enabled) {
			return true;
		}
		if (!this._input.value) {
			return false;
		}
		if (this._element.inert) {
			// Announce the match that it moves to, even when it reads like the last one
			this._announceResult = true;
			this._status.textContent = '';
		}
		this._find('again', previous);
		return true;
	}

	private _find(type: '' | 'again', findPrevious: boolean): void {
		this._onDidRefresh = undefined;
		// A new query supersedes the steps held back before it
		if (!type) {
			this._pending = [];
		}
		if (this._replacing) {
			// Like in pdf.js, a step after a new query searches it right away
			this._pending = [...this._pending.filter(([pendingType]) => pendingType), [type, findPrevious]];
		} else {
			this._eventBus.dispatch('find', { source: null, type, query: this._input.value, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious, matchDiacritics: false });
		}
	}

	private _showCount({ current, total }: MatchesCount, notFound = false): void {
		const noResults = !!this._input.value && !total && notFound;
		this._count.textContent = this._input.value && total
			? this._element.dataset.matches!.replace('{0}', String(current)).replace('{1}', String(total))
			: noResults ? this._element.dataset.noResults! : '';
		this._element.classList.toggle('no-results', noResults);
		// Only the focused preview announces its count, e.g. not the other side of a split
		if (!this._element.inert && document.hasFocus()) {
			this._status.textContent = this._count.textContent;
		}
	}
}
