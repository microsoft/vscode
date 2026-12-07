/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { EventBus, PDFFindController } from 'pdfjs-dist/web/pdf_viewer.mjs';

interface MatchesCount {
	readonly current: number;
	readonly total: number;
}

/** `FindState.NOT_FOUND` of the find controller of pdf.js. */
const notFound = 1;
/** `FindState.PENDING` of the find controller of pdf.js. */
const pending = 3;

/**
 * The find widget of the preview, which looks and works like the find widget of the editor. It
 * searches the whole document with the find controller of pdf.js and shows the number of matches.
 */
export class FindWidget {

	private readonly _input: HTMLInputElement;
	private readonly _count: HTMLElement;
	private _state: 'loading' | 'ready' | 'blocked' = 'loading';
	/** Find Next or Find Previous while the document loads: whether to go to the previous match. */
	private _pendingFindAgain: boolean | undefined;
	/** Whether the user searched while the document loads, so the search moves to its first match. */
	private _pendingFind = false;
	/** Whether the current search may scroll to the match that it selects. */
	private _navigates = true;
	/**
	 * Which numbers of matches the live region announces: all of them while the widget is open,
	 * and only the match that Find Next or Find Previous moves to while it is closed. pdf.js keeps
	 * counting the matches after Find closes, which would otherwise interrupt reading.
	 */
	private _announces: 'all' | 'result' | 'none' = 'none';

	/**
	 * @param _status The live region that announces the number of matches, also while the widget
	 * is closed, e.g. after Find Next.
	 * @param query The last search, which the webview keeps while the editor is hidden.
	 * @param onDidChangeQuery Called when the user changes the search.
	 */
	constructor(
		private readonly _element: HTMLElement,
		private readonly _status: HTMLElement,
		findController: PDFFindController,
		private readonly _eventBus: EventBus,
		private readonly _container: HTMLElement,
		query: string,
		onDidChangeQuery: (query: string) => void,
	) {
		this._input = _element.querySelector<HTMLInputElement>('#findInput')!;
		this._count = _element.querySelector<HTMLElement>('#findCount')!;
		this._input.value = query;

		// pdf.js scrolls to the match that a search selects once it sets `_scrollMatches`. Searching
		// a new version of the file only refreshes the matches, so it keeps the restored position.
		let scrollMatches = false;
		Object.defineProperty(findController, '_scrollMatches', {
			get: () => scrollMatches,
			set: (value: boolean) => {
				scrollMatches = value && this._navigates;
			},
		});

		this._input.addEventListener('input', () => {
			onDidChangeQuery(this._input.value);
			this._pendingFindAgain = undefined;
			if (this._state === 'ready') {
				this._find(false, false);
			} else {
				this._pendingFind = true;
			}
		});
		this._input.addEventListener('keydown', event => {
			const modifier = event.ctrlKey || event.metaKey;
			if (event.isComposing || event.keyCode === 229) {
				// An input method editor composes text with the key, e.g. Enter confirms the text and Escape
				// cancels it, so neither search, close Find nor let the workbench run a keybinding
				event.stopPropagation();
			} else if (event.key === 'Enter' && !modifier && !event.altKey) {
				event.preventDefault();
				// The webview would also send the key to the workbench, which could run a keybinding
				event.stopPropagation();
				this.findAgain(event.shiftKey);
			} else if (modifier && !event.altKey && (event.keyCode === 90 || (event.keyCode === 89 && !event.shiftKey))) {
				// The webview would undo in the workbench instead of in the input. Like the webview, use
				// the key codes of Z and Y, which keyboard layouts with other letters also have.
				event.stopPropagation();
			} else if (event.getModifierState('AltGraph') && [...event.key].length === 1) {
				// On Windows, AltGr is Ctrl+Alt, which the webview would take for a shortcut instead of
				// typing the character, e.g. AltGr+C for Copy instead of the cruzeiro sign of the
				// Brazilian layout
				event.stopPropagation();
			}
		});
		// Like in the editor, Escape closes Find also while the focus is in the document
		document.addEventListener('keydown', event => {
			if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && this._element.classList.contains('visible')) {
				event.preventDefault();
				event.stopPropagation();
				this.hide();
			}
		});
		_element.querySelector('#findPrevious')!.addEventListener('click', () => this.findAgain(true));
		_element.querySelector('#findNext')!.addEventListener('click', () => this.findAgain(false));
		_element.querySelector('#findClose')!.addEventListener('click', () => this.hide());
		for (const button of _element.querySelectorAll('button')) {
			button.addEventListener('keydown', event => {
				if ((event.key === 'Enter' || event.key === ' ') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
					// The key clicks the button, and the webview would also send it to the workbench, which
					// could run a keybinding
					event.stopPropagation();
				}
			});
		}

		// The count grows while the find controller searches the pages
		_eventBus.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: MatchesCount }) => {
			if (matchesCount.total && this._state === 'ready') {
				this._showCount(matchesCount, false);
			}
		});
		_eventBus.on('updatefindcontrolstate', ({ state, matchesCount }: { state: number; matchesCount: MatchesCount }) => {
			// Ignore the document that a new one replaces
			if (this._state === 'ready') {
				this._showCount(matchesCount, state === notFound);
				if (this._announces === 'result' && state !== pending) {
					this._announces = 'none';
					// pdf.js counts the matches of a page that it just searched right after it moves to one
					queueMicrotask(() => {
						this._status.textContent = this._count.textContent;
					});
				}
			}
		});
	}

	/**
	 * Whether the focus is in the find widget. The document can keep its focused element while the
	 * focus is elsewhere, e.g. in another editor, and the closed widget keeps it until it moves.
	 */
	public get hasFocus(): boolean {
		return document.hasFocus() && !this._element.inert && this._element.contains(document.activeElement);
	}

	/**
	 * Tells whether a document loads, shows or is replaced by a message, such as an error or a
	 * request for the password. While it loads, the widget opens and searches once the document
	 * shows. A message closes the widget, which doesn't open until a document shows.
	 */
	public setState(state: 'loading' | 'ready' | 'blocked'): void {
		this._state = state;
		if (state === 'blocked') {
			this.hide();
		} else if (state === 'loading') {
			// The matches of the previous document no longer apply
			this._showCount({ current: 0, total: 0 }, false);
		} else {
			// Search the new document, e.g. a new version of the file. Unless the user searched while
			// it loaded, only refresh the matches.
			if (this._element.classList.contains('visible') && this._input.value) {
				this._find(false, false, this._pendingFind);
			}
			this._pendingFind = false;
			if (this._pendingFindAgain !== undefined) {
				const previous = this._pendingFindAgain;
				this._pendingFindAgain = undefined;
				this.findAgain(previous);
			}
		}
	}

	/**
	 * Shows the find widget and moves the focus to it, with the last search selected.
	 */
	public show(): void {
		if (this._state === 'blocked') {
			return;
		}
		const wasVisible = this._element.classList.contains('visible');
		this._announces = 'all';
		this._element.inert = false;
		this._element.classList.add('visible');
		this._input.focus();
		this._input.select();
		// Closing the widget removed the highlights of the matches
		if (!wasVisible && this._input.value) {
			if (this._state === 'ready') {
				this._find(false, false);
			} else {
				this._pendingFind = true;
			}
		}
	}

	/**
	 * Hides the find widget and the highlights of the matches, and returns to the document.
	 */
	public hide(): void {
		this._pendingFindAgain = undefined;
		this._pendingFind = false;
		this._announces = 'none';
		// The number of matches no longer applies
		this._status.textContent = '';
		if (this.hasFocus) {
			this._container.focus();
		}
		this._element.classList.remove('visible');
		this._element.inert = true;
		this._eventBus.dispatch('findbarclose', { source: null });
	}

	/**
	 * Moves to the next or the previous match of the last search, e.g. with F3, or shows the find
	 * widget when there was no search.
	 */
	public findAgain(previous: boolean): void {
		if (this._state === 'blocked') {
			return;
		}
		if (!this._element.classList.contains('visible')) {
			// Announce only the match that it moves to, even when it reads like the last one
			this._announces = 'result';
			this._status.textContent = '';
		}
		if (!this._input.value) {
			this.show();
		} else if (this._state === 'loading') {
			this._pendingFindAgain = previous;
		} else {
			this._find(true, previous);
		}
	}

	private _find(again: boolean, previous: boolean, navigate = true): void {
		this._navigates = navigate;
		const query = this._input.value;
		if (!query) {
			this._showCount({ current: 0, total: 0 }, false);
		}
		this._eventBus.dispatch('find', { source: null, type: again ? 'again' : '', query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: false });
	}

	private _showCount({ current, total }: MatchesCount, notFound: boolean): void {
		const noResults = !!this._input.value && !total && notFound;
		this._count.textContent = !this._input.value ? '' : total
			? this._element.dataset.matches!.replace('{0}', String(current)).replace('{1}', String(total))
			: noResults ? this._element.dataset.noResults! : '';
		if (this._announces === 'all') {
			this._status.textContent = this._count.textContent;
		}
		this._element.classList.toggle('no-results', noResults);
	}
}
