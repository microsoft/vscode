/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../base/common/async.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { observableFromEvent, waitForState } from '../../../base/common/observable.js';
import type { URI } from '../../../base/common/uri.js';
import type { IAgentConnection } from './agentService.js';
import { SearchLifecycleStatus, SearchResultKind, type SearchQuery, type SearchState } from './state/protocol/channels-search/state.js';

/** Reads the final results from one private search channel and releases it on completion or cancellation. */
export function searchChatMessages(openSearch: NonNullable<IAgentConnection['openChatMessageSearch']>, chats: readonly URI[], query: Omit<SearchQuery, 'targets'>, token: CancellationToken): Promise<SearchState> {
	const read = openSearch(chats, query, token).then(async reference => {
		try {
			const subscription = reference.object;
			const changed = Event.any(Event.signal(subscription.onDidChange), Event.signal(subscription.onDidError ?? Event.None));
			const state = await waitForState(observableFromEvent(reference, changed, () => subscription.value),
				(value): value is SearchState => !!value && !(value instanceof Error) && (value.lifecycle.status === SearchLifecycleStatus.Completed || value.lifecycle.status === SearchLifecycleStatus.Failed),
				value => value instanceof Error ? value : undefined, token);
			const targets = new Set(chats.map(chat => chat.toString()));
			return { ...state, results: state.results.filter(hit => hit.kind === SearchResultKind.ChatMessage && targets.has(hit.resource)).slice(0, query.maxResults) };
		} finally {
			reference.dispose();
		}
	});
	return raceCancellationError(read, token);
}
