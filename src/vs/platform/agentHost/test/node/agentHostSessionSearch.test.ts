/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgentSessionMetadata } from '../../common/agent.js';
import type { IAgentHostConnectionChannel, IAgentHostConnectionChannelAction } from '../../common/agentHostConnectionChannel.js';
import { ActionType } from '../../common/state/protocol/actions.js';
import { SearchTargetKind, type SearchState, type SearchTarget } from '../../common/state/protocol/state.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { AgentHostSessionSearch, type ISessionSearchSource } from '../../node/agentHostSessionSearch.js';

suite('AgentHostSessionSearch', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function session(id: string, summary: string, modifiedTime: number): IAgentSessionMetadata {
		return { session: URI.parse(`copilot:/${id}`), summary, startTime: 0, modifiedTime };
	}

	class FakeSource implements ISessionSearchSource {
		readonly reads: string[] = [];
		constructor(public sessions: IAgentSessionMetadata[], readonly messages: Record<string, string[]>) { }
		async listSessions() {
			return this.sessions;
		}
		async getUserMessages(session: IAgentSessionMetadata) {
			const id = session.session.path.slice(1);
			this.reads.push(id);
			return this.messages[id];
		}
	}

	function completed(channel: IAgentHostConnectionChannel): Promise<IAgentHostConnectionChannelAction> {
		return Event.toPromise(Event.filter(channel.onDidAction, action => action.type === ActionType.SearchLifecycleChanged));
	}

	async function search(provider: AgentHostSessionSearch, channel: string, text: string): Promise<IAgentHostConnectionChannel> {
		provider.createSearch({ channel, query: { text, fuzzy: true, targets: [{ kind: SearchTargetKind.Sessions }] } }, 'client');
		const opened = store.add(provider.open(channel, 'client'));
		await completed(opened);
		return opened;
	}

	/** The results without their scores, which only order them. */
	function results(channel: IAgentHostConnectionChannel) {
		const state = channel.state as SearchState;
		return { lifecycle: state.lifecycle, results: state.results.map(({ score: _score, ...result }) => result) };
	}

	test('ranks title matches above message matches, and highlights both', async () => {
		const source = new FakeSource([
			session('a', 'Fix parser bug', 1),
			session('b', 'Refactor', 3),
			session('c', 'Parsing notes', 2),
			session('d', 'Unrelated', 4),
		], {
			b: ['please fix the parser crash'],
			d: ['nothing to see'],
		});
		const provider = store.add(new AgentHostSessionSearch(source, ':memory:', new NullLogService()));
		const channel = await search(provider, 'ahp-search:/1', 'pars');
		const first = results(channel);

		const actions: string[] = [];
		store.add(channel.onDidAction(action => actions.push(action.type)));
		channel.dispatch({ type: ActionType.SearchQueryChanged, query: { text: 'refac', targets: [{ kind: SearchTargetKind.Sessions }] } });
		await completed(channel);

		assert.deepStrictEqual({ first, actions: actions[0], second: results(channel) }, {
			first: {
				lifecycle: { status: 'completed', reason: 'exhausted' },
				results: [
					{ kind: 'session', resource: 'copilot:/c', title: 'Parsing notes', match: { text: 'Parsing notes', highlights: [{ rangeStart: 0, rangeEnd: 4 }] } },
					{ kind: 'session', resource: 'copilot:/a', title: 'Fix parser bug', match: { text: 'Fix parser bug', highlights: [{ rangeStart: 4, rangeEnd: 8 }] } },
					{ kind: 'session', resource: 'copilot:/b', title: 'Refactor', match: { text: 'please fix the parser crash', highlights: [{ rangeStart: 15, rangeEnd: 21 }] } },
				],
			},
			actions: ActionType.SearchResultsChanged,
			second: {
				lifecycle: { status: 'completed', reason: 'exhausted' },
				results: [
					{ kind: 'session', resource: 'copilot:/b', title: 'Refactor', match: { text: 'Refactor', highlights: [{ rangeStart: 0, rangeEnd: 5 }] } },
				],
			},
		});
	});

	test('indexes again only the sessions that changed', async () => {
		const source = new FakeSource([session('a', 'One', 1), session('b', 'Two', 1), session('c', 'Three', 1)], {
			a: ['alpha words'],
			b: ['beta words'],
			c: ['gamma words'],
		});
		const provider = store.add(new AgentHostSessionSearch(source, ':memory:', new NullLogService()));
		await search(provider, 'ahp-search:/1', 'words');
		const firstReads = [...source.reads].sort();

		source.reads.length = 0;
		source.sessions = [session('a', 'One', 1), session('b', 'Two', 2)];
		source.messages.b = ['delta words'];
		const channel = await search(provider, 'ahp-search:/2', 'delta');

		assert.deepStrictEqual({ firstReads, secondReads: source.reads, results: results(channel).results.map(result => result.resource) }, {
			firstReads: ['a', 'b', 'c'],
			secondReads: ['b'],
			results: ['copilot:/b'],
		});
	});
	test('refuses query options it cannot honor', () => {
		const provider = store.add(new AgentHostSessionSearch(new FakeSource([], {}), ':memory:', new NullLogService()));
		const targets: SearchTarget[] = [{ kind: SearchTargetKind.Sessions }];
		const refused = [{ matchCase: true, fuzzy: true }, { isRegex: true }, { wholeWord: true }].map((options, index) => {
			try {
				provider.createSearch({ channel: `ahp-search:/${index}`, query: { text: 'a', targets, ...options } }, 'client');
				return undefined;
			} catch (error) {
				return error instanceof ProtocolError ? error.code : error;
			}
		});
		provider.createSearch({ channel: 'ahp-search:/fuzzy', query: { text: 'a', targets, fuzzy: true, isRegex: true, wholeWord: true } }, 'client');
		assert.deepStrictEqual(refused, [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams]);
	});
});
