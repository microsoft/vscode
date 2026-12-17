/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IAgentHostConnectionChannelAction, IAgentHostConnectionChannelSubscription } from '../../common/agentHostConnectionChannel.js';
import { AgentHostSessionSearch, IAgentHostSessionSearchConnection } from '../../common/agentHostSessionSearch.js';
import type { CreateSearchParams } from '../../common/state/protocol/commands.js';
import { ActionType } from '../../common/state/protocol/actions.js';
import { SearchCompletionReason, SearchLifecycleStatus, SearchResultKind, SearchTargetKind, type SearchState } from '../../common/state/protocol/state.js';

suite('AgentHostSessionSearch', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class FakeConnection implements IAgentHostSessionSearchConnection {
		readonly log: string[] = [];
		readonly onDidSnapshot = disposables.add(new Emitter<unknown>());
		readonly onDidAction = disposables.add(new Emitter<IAgentHostConnectionChannelAction>());
		failCreate = false;

		async createSearch(params: CreateSearchParams): Promise<{}> {
			this.log.push(`create ${params.query.text} fuzzy=${params.query.fuzzy} targets=${params.query.targets.map(t => t.kind).join(',')}`);
			if (this.failCreate) {
				throw new Error('nope');
			}
			return {};
		}

		subscribeConnectionChannel(channel: string): IAgentHostConnectionChannelSubscription {
			this.log.push(`subscribe ${channel.startsWith('ahp-search:/')}`);
			const store = new DisposableStore();
			store.add(toDisposable(() => this.log.push('unsubscribe')));
			return {
				onDidSnapshot: this.onDidSnapshot.event,
				onDidAction: this.onDidAction.event,
				dispatch: action => this.log.push(`dispatch ${action.type} ${(action as { query?: { text: string } }).query?.text}`),
				dispose: () => store.dispose(),
			};
		}
	}

	const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

	function summarize(state: SearchState | undefined) {
		return state && { text: state.query.text, status: state.lifecycle.status, results: state.results.map(r => r.resource) };
	}

	test('starts on the first query, applies query changes locally and reduces host actions', async () => {
		const connection = new FakeConnection();
		const search = disposables.add(new AgentHostSessionSearch(connection));

		search.setQuery('');
		search.setQuery('pa');
		search.setQuery('par'); // typed before the snapshot: sent after it
		await flush();
		connection.onDidSnapshot.fire({ query: { text: 'pa', targets: [{ kind: SearchTargetKind.Sessions }] }, results: [], lifecycle: { status: SearchLifecycleStatus.Running } } satisfies SearchState);
		const afterSnapshot = summarize(search.state.get());

		connection.onDidAction.fire({ type: ActionType.SearchResultsChanged, replace: true, results: [{ kind: SearchResultKind.Session, resource: 'copilot:/a', title: 'Parse', match: { text: 'Parse', highlights: [{ rangeStart: 0, rangeEnd: 3 }] }, score: 2 }] });
		connection.onDidAction.fire({ type: ActionType.SearchLifecycleChanged, lifecycle: { status: SearchLifecycleStatus.Completed, reason: SearchCompletionReason.Exhausted } });
		const afterActions = summarize(search.state.get());

		search.setQuery('parse');
		const afterQueryChange = summarize(search.state.get());
		search.dispose();

		assert.deepStrictEqual({ log: connection.log, afterSnapshot, afterActions, afterQueryChange }, {
			log: [
				'create pa fuzzy=true targets=sessions',
				'subscribe true',
				'dispatch search/queryChanged par',
				'dispatch search/queryChanged parse',
				'unsubscribe',
			],
			afterSnapshot: { text: 'par', status: SearchLifecycleStatus.Pending, results: [] },
			afterActions: { text: 'par', status: SearchLifecycleStatus.Completed, results: ['copilot:/a'] },
			afterQueryChange: { text: 'parse', status: SearchLifecycleStatus.Pending, results: ['copilot:/a'] },
		});
	});

	test('reports a failed search when the host refuses it', async () => {
		const connection = new FakeConnection();
		connection.failCreate = true;
		const search = disposables.add(new AgentHostSessionSearch(connection));

		search.setQuery('x');
		await flush();

		assert.deepStrictEqual({ log: connection.log, state: summarize(search.state.get()) }, {
			log: ['create x fuzzy=true targets=sessions'],
			state: { text: 'x', status: SearchLifecycleStatus.Failed, results: [] },
		});
	});
});
