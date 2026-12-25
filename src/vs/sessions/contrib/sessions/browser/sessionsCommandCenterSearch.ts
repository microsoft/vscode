/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, addStandardDisposableListener, EventType, isActiveElement } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { findSearchWords, SessionsListSearchQuery } from '../../../../workbench/contrib/sessions/browser/views/sessionsListSearch.js';
import { SessionSearchModel } from '../../../../workbench/contrib/sessions/common/sessionSearch.js';
import type { ISessionSearchResult, ISessionsProvider, ISessionsProviderSearch } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';

/**
 * Searches the titles of a provider's sessions in the window, for a provider whose host cannot search them, so that
 * the dropdown still finds its sessions by title when other hosts search their messages too.
 */
class SessionTitleSearch extends Disposable implements ISessionsProviderSearch {

	private readonly _query = observableValue(this, SessionsListSearchQuery.empty);
	readonly complete = constObservable(true);
	readonly results: IObservable<readonly ISessionSearchResult[]>;

	constructor(provider: ISessionsProvider) {
		super();
		const sessionsChanged = observableSignalFromEvent(this, provider.onDidChangeSessions);
		this.results = derived(reader => {
			const { words } = this._query.read(reader);
			sessionsChanged.read(reader);
			const results: ISessionSearchResult[] = [];
			for (const session of words.length ? provider.getSessions() : []) {
				const title = session.title.read(reader);
				if (words.every(word => findSearchWords([word], title).length > 0)) {
					results.push({ session, score: 0, match: title, highlights: findSearchWords(words, title), matchInTitle: true });
				}
			}
			return results;
		});
	}

	setQuery(text: string): void {
		this._query.set(new SessionsListSearchQuery(text), undefined);
	}
}

/** One search for each provider: its host's search, or a search of its session titles when its host cannot search. */
export function createCommandCenterSessionSearches(providers: readonly ISessionsProvider[]): ISessionsProviderSearch[] {
	return providers.map(provider => provider.createSessionSearch?.() ?? new SessionTitleSearch(provider));
}

export interface ICommandCenterSessionSearchOptions {
	/** Moves focus from the search input to the sessions shown below it. */
	readonly focusSessions: () => void;
	/** Opens the best matching session. */
	readonly openFirstResult: () => void;
}

/** Whether `event` types a character, which starts a search in a list that offers one. */
export function isTypeToSearchKey(event: KeyboardEvent): boolean {
	return !event.isComposing && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/**
 * The search field of the command-center sessions dropdown. Opened by typing in the dropdown or by its Search action, it
 * takes the place of the dropdown's title, as the model picker's search takes the place of its tabs, and closes again
 * when the user clears it or presses Escape.
 */
export class CommandCenterSessionSearch extends Disposable {

	private readonly _input: HTMLInputElement;
	private readonly _isOpen = observableValue(this, false);
	/** Whether the field shows in place of the title. */
	readonly isOpen: IObservable<boolean> = this._isOpen;
	private _announcedCount: number | undefined;

	constructor(
		private readonly _title: HTMLElement,
		private readonly _model: SessionSearchModel,
		private readonly _options: ICommandCenterSessionSearchOptions,
	) {
		super();

		this._input = $('input.agent-sessions-command-center-search-input', {
			type: 'text',
			placeholder: localize('searchSessionsPlaceholder', "Search sessions"),
			'aria-label': localize('searchSessionsAriaLabel', "Search sessions by title or message"),
		});
		this._input.hidden = true;
		_title.after(this._input);
		this._register(toDisposable(() => this._input.remove()));

		this._register(addDisposableListener(this._input, EventType.INPUT, () => {
			this._announcedCount = undefined;
			if (this._input.value) {
				this._model.setQuery(this._input.value);
			} else {
				this.close();
			}
		}));
		this._register(addStandardDisposableListener(this._input, EventType.KEY_DOWN, event => {
			if (event.keyCode === KeyCode.DownArrow) {
				_options.focusSessions();
			} else if (event.keyCode === KeyCode.Enter) {
				_options.openFirstResult();
			} else if (event.keyCode === KeyCode.Escape && this._input.value) {
				// An empty field leaves Escape to close the dropdown.
				this.close();
			} else {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
		}));

		this._register(autorun(reader => {
			const results = _model.results.read(reader);
			if (results && _model.complete.read(reader) && results.length !== this._announcedCount) {
				this._announcedCount = results.length;
				status(results.length === 1 ? localize('oneMatchingSession', "1 matching session") : localize('matchingSessions', "{0} matching sessions", results.length));
			}
		}));
	}

	/** Shows the field in place of the title, seeded with `text`, and focuses it. */
	open(text = ''): void {
		this._title.hidden = true;
		this._input.hidden = false;
		this._input.value = text;
		this._announcedCount = undefined;
		this._model.setQuery(text);
		this._isOpen.set(true, undefined);
		this._input.focus();
	}

	/** Clears the search and shows the title again, moving focus to the sessions when the field had it. */
	close(): void {
		const hadFocus = isActiveElement(this._input);
		this._input.value = '';
		this._model.setQuery('');
		this._isOpen.set(false, undefined);
		// Move focus before hiding the field, so that focus never leaves the dropdown.
		if (hadFocus) {
			this._options.focusSessions();
		}
		this._input.hidden = true;
		this._title.hidden = false;
	}

	toggle(): void {
		if (this._isOpen.get()) {
			this.close();
		} else {
			this.open();
		}
	}

	focus(): void {
		this._input.focus();
	}
}
