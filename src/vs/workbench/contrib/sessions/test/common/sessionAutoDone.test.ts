/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SessionStatus } from '../../../../services/sessions/common/session.js';
import { evaluateSessionDone, ISessionDoneContext, SessionDoneWhen } from '../../common/sessionAutoDone.js';
import { buildTestSession, ITestSessionSpec } from './testSessionBuilder.js';

suite('Session Auto Done', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const now = Date.UTC(2026, 11, 1, 12);
	const day = 24 * 60;
	const merged: ITestSessionSpec['pullRequest'] = { number: 1, title: 'PR', state: 'merged' };

	/** The reason a session is done, or what holds it back. */
	function evaluate(spec: Omit<ITestSessionSpec, 'id' | 'title'>, context: Partial<ISessionDoneContext> = {}): string {
		const { session } = buildTestSession({ id: 's', title: 's', workspace: 'vscode', repository: 'microsoft/vscode', status: SessionStatus.Completed, isRead: true, ...spec }, now);
		const verdict = evaluateSessionDone(session, { now, idleDays: 3, declared: undefined, kept: undefined, restoredAt: undefined, ...context }, undefined);
		return verdict.reason ?? `not: ${verdict.blocker ?? 'yet'}`;
	}

	test('moves finished work by the default rules, and never what needs the user or still holds work', () => {
		assert.deepStrictEqual({
			mergedWhilePinned: evaluate({ pullRequest: merged, minutesAgo: 5 }, { kept: 'pinned' }),
			openPullRequest: evaluate({ pullRequest: { number: 2, title: 'PR' }, minutesAgo: 10 * day }),
			quickChatReadADayAgo: evaluate({ isQuickChat: true, workspace: undefined, repository: undefined, minutesAgo: day + 1 }),
			idleThreeDays: evaluate({ minutesAgo: 3 * day + 1 }),
			idleTwoDays: evaluate({ minutesAgo: 2 * day }),
			idleWithChanges: evaluate({ minutesAgo: 5 * day, changesSummary: { files: 2, additions: 3, deletions: 1 } }),
			idleHighPriority: evaluate({ minutesAgo: 5 * day }, { kept: 'priority' }),
			idleUnread: evaluate({ minutesAgo: 5 * day, isRead: false }),
			mergedButWaiting: evaluate({ pullRequest: merged, status: SessionStatus.NeedsInput }),
			restored: evaluate({ minutesAgo: 5 * day }, { restoredAt: now - 60_000 }),
			restoredThenChanged: evaluate({ minutesAgo: 5 * day }, { restoredAt: now - 6 * day * 60_000 }),
		}, {
			mergedWhilePinned: 'prMerged',
			openPullRequest: 'not: its pull request is open',
			quickChatReadADayAgo: 'quickChatRead',
			idleThreeDays: 'idle',
			idleTwoDays: 'not: yet',
			idleWithChanges: 'not: it has changes without a pull request',
			idleHighPriority: 'not: its priority is high',
			idleUnread: 'not: you have not read its result',
			mergedButWaiting: 'not: it waits for you',
			restored: 'not: you restored it, so it stays until it changes',
			restoredThenChanged: 'idle',
		});
	});

	test('follows what the agent declared over the default rules', () => {
		assert.deepStrictEqual({
			answerRead: evaluate({ minutesAgo: 5 }, { declared: SessionDoneWhen.AnswerRead, kept: 'priority' }),
			manual: evaluate({ pullRequest: merged, minutesAgo: 10 * day }, { declared: SessionDoneWhen.Manual }),
			mergeNotClose: evaluate({ pullRequest: { number: 3, title: 'PR', state: 'closed' } }, { declared: SessionDoneWhen.PullRequestMerged }),
			mergeWithoutPullRequest: evaluate({ minutesAgo: 10 * day }, { declared: SessionDoneWhen.PullRequestMerged }),
		}, {
			answerRead: 'answerRead',
			manual: 'not: yet',
			mergeNotClose: 'not: its pull request closed without merging',
			mergeWithoutPullRequest: 'not: it has no pull request yet',
		});
	});
});
