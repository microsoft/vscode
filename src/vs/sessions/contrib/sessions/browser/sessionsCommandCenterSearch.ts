/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addStandardDisposableListener, EventType } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ISessionSearchResult, ISessionsProviderSearch } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';

const SEARCH_DEBOUNCE_DELAY = 100;

export interface ICommandCenterSessionSearchOptions {
	/** Moves focus from the search input to the sessions shown below it. */
	readonly focusSessions: () => void;
	/** Opens the best matching session. */
	readonly openFirstResult: () => void;
}

/**
 * The search input of the command-center sessions dropdown, which searches the given provider searches, owned by it,
 * and merges the sessions they find.
 */
export class CommandCenterSessionSearch extends Disposable {

	private readonly _input: InputBox;
	private readonly _query = observableValue(this, '');
	/** Whether the searches have not received the latest query yet. */
	private readonly _debouncing = observableValue(this, false);
	private readonly _updateSearches = this._register(new RunOnceScheduler(() => {
		this._searches.forEach(search => search.setQuery(this._query.get()));
		this._debouncing.set(false, undefined);
	}, SEARCH_DEBOUNCE_DELAY));
	private _announcedCount: number | undefined;

	/** The matching sessions, best first, or `undefined` while the query is empty. */
	readonly results: IObservable<readonly ISessionSearchResult[] | undefined>;
	/** Whether every search found all results of the current query. */
	readonly complete: IObservable<boolean>;

	constructor(
		inputContainer: HTMLElement,
		private readonly _searches: readonly ISessionsProviderSearch[],
		options: ICommandCenterSessionSearchOptions,
	) {
		super();
		_searches.forEach(search => this._register(search));

		this._input = this._register(new InputBox(inputContainer, undefined, {
			placeholder: localize('searchSessionsPlaceholder', "Search sessions"),
			ariaLabel: localize('searchSessionsAriaLabel', "Search sessions by title or message"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(this._input.onDidChange(value => {
			this._query.set(value.trim(), undefined);
			this._debouncing.set(true, undefined);
			this._announcedCount = undefined;
			this._updateSearches.schedule();
		}));
		this._register(addStandardDisposableListener(this._input.inputElement, EventType.KEY_DOWN, event => {
			if (event.keyCode === KeyCode.DownArrow) {
				event.preventDefault();
				event.stopPropagation();
				options.focusSessions();
			} else if (event.keyCode === KeyCode.Enter && this.isSearching) {
				event.preventDefault();
				options.openFirstResult();
			}
		}));

		this.results = derived(reader => {
			if (!this._query.read(reader)) {
				return undefined;
			}
			const seen = new Set<string>();
			return _searches
				.flatMap(search => search.results.read(reader))
				.sort((a, b) => b.score - a.score)
				.filter(result => !seen.has(result.session.sessionId) && !!seen.add(result.session.sessionId));
		});
		this.complete = derived(reader => !this._debouncing.read(reader) && _searches.every(search => search.complete.read(reader)));

		this._register(autorun(reader => {
			const results = this.results.read(reader);
			if (results && this.complete.read(reader) && results.length !== this._announcedCount) {
				this._announcedCount = results.length;
				status(results.length === 1 ? localize('oneMatchingSession', "1 matching session") : localize('matchingSessions', "{0} matching sessions", results.length));
			}
		}));
	}

	/** Whether the query is not empty, so matching sessions replace the sessions shown without one. */
	get isSearching(): boolean {
		return !!this._query.get();
	}

	focus(): void {
		this._input.focus();
	}
}
