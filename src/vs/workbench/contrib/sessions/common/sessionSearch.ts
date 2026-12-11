/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, observableValue } from '../../../../base/common/observable.js';
import { ISessionSearchResult, ISessionsProviderSearch } from './sessionsProvider.js';

const SESSION_SEARCH_DEBOUNCE_DELAY = 100;

/**
 * Orders the results of several providers' searches, whose scores compare only within one search: sessions whose
 * title matched come before those that matched only in a message, and within each, the searches' results are
 * interleaved by their rank in their own search. A session that several searches found appears once, where it ranks
 * best.
 */
export function rankSessionSearchResults(resultsBySearch: readonly (readonly ISessionSearchResult[])[]): ISessionSearchResult[] {
	const ranked = resultsBySearch.flatMap((results, searchIndex) => {
		const nextRank = [0, 0];
		return [...results].sort((a, b) => b.score - a.score).map(result => {
			const group = result.matchInTitle ? 0 : 1;
			return { result, searchIndex, group, rank: nextRank[group]++ };
		});
	});
	ranked.sort((a, b) => a.group - b.group || a.rank - b.rank || a.searchIndex - b.searchIndex);
	const seen = new Set<string>();
	return ranked.map(({ result }) => result).filter(result => !seen.has(result.session.sessionId) && !!seen.add(result.session.sessionId));
}

/**
 * Searches the sessions of several providers as the user types: sends the query to each search, which it owns, once
 * typing pauses, and ranks their results with {@link rankSessionSearchResults}.
 */
export class SessionSearchModel extends Disposable {

	private readonly _query = observableValue(this, '');
	private readonly _searchedQuery = observableValue(this, '');
	private readonly _sendQuery = this._register(new RunOnceScheduler(() => this._send(), SESSION_SEARCH_DEBOUNCE_DELAY));

	/** The ranked results of the query the searches received, or `undefined` when it is empty. */
	readonly results: IObservable<readonly ISessionSearchResult[] | undefined>;
	/** Whether every search found all results of the latest query, or failed. */
	readonly complete: IObservable<boolean>;

	constructor(private readonly _searches: readonly ISessionsProviderSearch[]) {
		super();
		_searches.forEach(search => this._register(search));
		this.results = derived(reader => this._searchedQuery.read(reader)
			? rankSessionSearchResults(_searches.map(search => search.results.read(reader)))
			: undefined);
		this.complete = derived(reader => this._query.read(reader) === this._searchedQuery.read(reader)
			&& _searches.every(search => search.complete.read(reader)));
	}

	/** Searches for `text` once typing pauses, or at once clears the results when it is empty. */
	setQuery(text: string): void {
		text = text.trim();
		if (text === this._query.get()) {
			return;
		}
		this._query.set(text, undefined);
		if (text) {
			this._sendQuery.schedule();
		} else {
			this._sendQuery.cancel();
			this._send();
		}
	}

	private _send(): void {
		const text = this._query.get();
		this._searches.forEach(search => search.setQuery(text));
		this._searchedQuery.set(text, undefined);
	}
}
