/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../base/common/observable.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { IAgentHostConnectionChannelAction, IAgentHostConnectionChannelSubscription } from './agentHostConnectionChannel.js';
import type { IAgentConnection } from './agentService.js';
import type { SearchAction } from './state/protocol/action-origin.generated.js';
import { ActionType, type SearchQueryChangedAction } from './state/protocol/actions.js';
import { searchReducer } from './state/protocol/reducers.js';
import { SearchLifecycleStatus, SearchTargetKind, type SearchQuery, type SearchState } from './state/protocol/state.js';

const searchActionTypes: ReadonlySet<string> = new Set([ActionType.SearchQueryChanged, ActionType.SearchResultsChanged, ActionType.SearchLifecycleChanged]);

/** The parts of a connection that a session search uses. */
export type IAgentHostSessionSearchConnection = Required<Pick<IAgentConnection, 'createSearch' | 'subscribeConnectionChannel'>>;

/** Whether `connection`'s host can search its sessions. */
export function supportsAgentHostSessionSearch(connection: IAgentConnection | undefined): connection is IAgentConnection & IAgentHostSessionSearchConnection {
	return !!connection?.createSearch && !!connection.subscribeConnectionChannel
		&& !!connection.initializeResult?.get()?.search?.targets.includes(SearchTargetKind.Sessions);
}

/**
 * A fuzzy search of one host's sessions on an `ahp-search:` channel. The search starts with the first non-empty query,
 * later queries change it on the same channel, and disposing it cancels it on the host.
 */
export class AgentHostSessionSearch extends Disposable {

	private readonly _state = observableValue<SearchState | undefined>(this, undefined);
	/** The search's state, `undefined` until the host sent it. */
	readonly state: IObservable<SearchState | undefined> = this._state;

	private readonly _channel = `ahp-search:/${generateUuid()}`;
	private _subscription: IAgentHostConnectionChannelSubscription | undefined;
	private _started = false;
	private _text = '';

	constructor(
		private readonly _connection: IAgentHostSessionSearchConnection,
		private readonly _maxResults = 50,
	) {
		super();
	}

	/** Searches for `text`. The search applies the query at once, and the host replaces the results. */
	setQuery(text: string): void {
		if (this._store.isDisposed || text === this._text) {
			return;
		}
		this._text = text;
		if (!this._started) {
			if (text) {
				this._started = true;
				this._start(this._query(text));
			}
			return;
		}
		// Before the host sent the state, the snapshot handler sends the latest query.
		if (this._state.get()) {
			this._changeQuery();
		}
	}

	private _query(text: string): SearchQuery {
		return { text, fuzzy: true, targets: [{ kind: SearchTargetKind.Sessions }], maxResults: this._maxResults };
	}

	private _changeQuery(): void {
		const state = this._state.get();
		if (!state || !this._subscription || state.query.text === this._text) {
			return;
		}
		const action: SearchQueryChangedAction = { type: ActionType.SearchQueryChanged, query: this._query(this._text) };
		this._subscription.dispatch(action as unknown as IAgentHostConnectionChannelAction);
		// The host does not echo the client's own actions on the channel.
		this._state.set(searchReducer(state, action), undefined);
	}

	private async _start(query: SearchQuery): Promise<void> {
		try {
			await this._connection.createSearch({ channel: this._channel, query });
		} catch (error) {
			if (!this._store.isDisposed) {
				const message = error instanceof Error ? error.message : String(error);
				this._state.set({ query, results: [], lifecycle: { status: SearchLifecycleStatus.Failed, error: { errorType: 'createSearchFailed', message } } }, undefined);
			}
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		const subscription = this._subscription = this._register(this._connection.subscribeConnectionChannel(this._channel));
		this._register(subscription.onDidSnapshot(snapshot => {
			this._state.set(snapshot as SearchState, undefined);
			this._changeQuery();
		}));
		this._register(subscription.onDidAction(action => {
			const state = this._state.get();
			if (state && searchActionTypes.has(action.type)) {
				this._state.set(searchReducer(state, action as unknown as SearchAction), undefined);
			}
		}));
	}
}
