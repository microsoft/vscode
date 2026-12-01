/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISessionQueryFacts, matchesSessionQuery, parseSessionQuery } from '../../common/sessionQuery.js';

suite('sessionQuery', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const now = Date.UTC(2026, 11, 1, 12);
	const hour = 3_600_000;

	function facts(id: string, overrides: Partial<ISessionQueryFacts>): ISessionQueryFacts & { id: string } {
		return {
			id,
			title: id,
			tags: [],
			priority: undefined,
			workspace: 'vscode',
			repository: 'microsoft/vscode',
			status: 'done',
			unread: false,
			needsYou: false,
			pinned: false,
			archived: false,
			quickChat: false,
			pullRequestStates: [],
			hasChanges: false,
			harness: 'copilot',
			environment: 'local',
			group: undefined,
			createdAt: now - 48 * hour,
			updatedAt: now - 2 * hour,
			...overrides,
		};
	}

	const sessions = [
		facts('flaky dnd test', { tags: ['sessions-list', 'tests'], priority: 1, status: 'needs-input', unread: true, needsYou: true }),
		facts('reconnect drops approvals', { tags: ['agent-host', 'bug'], priority: 0, status: 'working' }),
		facts('release notes', { tags: ['release', 'docs'], priority: 2, workspace: 'vscode-docs', repository: 'microsoft/vscode-docs', pullRequestStates: ['open'] }),
		facts('zsh prompt', { tags: ['personal'], priority: 3, workspace: 'dotfiles', repository: 'giuspepe/dotfiles', updatedAt: now - 20 * 24 * hour }),
		facts('quick question', { workspace: undefined, repository: undefined, quickChat: true }),
	];

	function query(text: string): string[] {
		const parsed = parseSessionQuery(text);
		assert.deepStrictEqual(parsed.errors, [], text);
		return sessions.filter(session => matchesSessionQuery(parsed, session, now)).map(session => session.id);
	}

	test('matches the clauses of a query', () => {
		assert.deepStrictEqual({
			empty: query(''),
			urgent: query('priority:<p2'),
			urgentInVscode: query('priority:<=p1 ws:vscode #agent-host'),
			notPersonal: query('-#personal has:priority'),
			noPriority: query('priority:none'),
			needsMe: query('status:needs-input,error OR is:unread'),
			needsMeShorthand: query('is:needs-me'),
			stale: query('updated:>1w'),
			openPullRequests: query('pr:open'),
			tagPrefix: query('#sessions*'),
			title: query('"release notes"'),
			repository: query('repo:dotfiles'),
		}, {
			empty: ['flaky dnd test', 'reconnect drops approvals', 'release notes', 'zsh prompt', 'quick question'],
			urgent: ['flaky dnd test', 'reconnect drops approvals'],
			urgentInVscode: ['reconnect drops approvals'],
			notPersonal: ['flaky dnd test', 'reconnect drops approvals', 'release notes'],
			noPriority: ['quick question'],
			needsMe: ['flaky dnd test'],
			needsMeShorthand: ['flaky dnd test'],
			stale: ['zsh prompt'],
			openPullRequests: ['release notes'],
			tagPrefix: ['flaky dnd test'],
			title: ['release notes'],
			repository: ['zsh prompt'],
		});
	});

	test('reports clauses that do not parse and ignores them', () => {
		const parsed = parseSessionQuery('priority:p7 updated:soon is:snoozed #');
		assert.deepStrictEqual({ errors: parsed.errors.length, alternatives: parsed.alternatives }, { errors: 4, alternatives: [[]] });
	});
});
