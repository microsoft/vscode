/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ISession, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { foldQuietSessionsForList, groupByPriority, groupSessionsForList } from '../../../browser/views/sessionsListHelpers.js';
import { SessionsGrouping, SessionsSorting } from '../../../browser/views/sessionsListCommon.js';
import { buildTestSession } from '../../common/testSessionBuilder.js';

suite('Sessions list prototype helpers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const now = Date.UTC(2026, 11, 1, 12);
	const session = (id: string, minutesAgo: number, status = SessionStatus.Completed, isRead = true) =>
		buildTestSession({ id, title: id, workspace: 'vscode', minutesAgo, status, isRead }, now).session;
	const ids = (sessions: readonly ISession[]) => sessions.map(s => s.sessionId);

	test('folds quiet sessions behind one row, whatever their order', () => {
		const sessions = [session('new', 5), session('old-a', 3000), session('waiting', 4000, SessionStatus.NeedsInput), session('old-b', 5000)];
		const isQuiet = (s: ISession) => s.status.get() === SessionStatus.Completed && s.isRead.get() && now - s.updatedAt.get().getTime() > 24 * 60 * 60 * 1000;
		const folded = foldQuietSessionsForList(sessions, isQuiet, { expanded: false, sectionId: 'workspace:vscode', sectionLabel: 'vscode' });
		const expanded = foldQuietSessionsForList(sessions, isQuiet, { expanded: true, sectionId: 'workspace:vscode', sectionLabel: 'vscode' });
		const revealed = foldQuietSessionsForList(sessions, isQuiet, { expanded: false, sectionId: 'workspace:vscode', sectionLabel: 'vscode', revealSessionIds: ['old-b'] });
		assert.deepStrictEqual({
			folded: { sessions: ids(folded.sessions), mode: folded.showMore?.mode, count: folded.showMore?.remainingCount, quiet: folded.showMore?.quiet },
			expanded: { sessions: ids(expanded.sessions), mode: expanded.showMore?.mode, count: expanded.showMore?.remainingCount },
			revealed: { sessions: ids(revealed.sessions), count: revealed.showMore?.remainingCount },
		}, {
			folded: { sessions: ['new', 'waiting'], mode: 'more', count: 2, quiet: true },
			expanded: { sessions: ['new', 'old-a', 'waiting', 'old-b'], mode: 'less', count: 2 },
			revealed: { sessions: ['new', 'waiting', 'old-b'], count: 1 },
		});
	});

	test('lifts sessions that need the user above pins, and sections by priority', () => {
		const sessions = [session('done', 10), session('question', 20, SessionStatus.NeedsInput), session('pinned', 30), session('unread', 40, SessionStatus.Completed, false)];
		const priorities = new Map([['done', 1], ['question', 0]]);
		const sections = groupSessionsForList(sessions, SessionsGrouping.Date, SessionsSorting.Updated, s => s.sessionId === 'pinned',
			undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, now,
			undefined, undefined, undefined, s => priorities.get(s.sessionId), s => s.status.get() === SessionStatus.NeedsInput || !s.isRead.get());
		assert.deepStrictEqual({
			sections: sections.map(section => ({ id: section.id, sessions: ids(section.sessions) })),
			byPriority: groupByPriority(sessions, s => priorities.get(s.sessionId)).map(section => ({ id: section.id, label: section.label, sessions: ids(section.sessions) })),
		}, {
			sections: [
				{ id: 'needsYou', sessions: ['question', 'unread'] },
				{ id: 'pinned', sessions: ['pinned'] },
				{ id: 'priority:1', sessions: ['done'] },
			],
			byPriority: [
				{ id: 'priority:0', label: 'P0 · Urgent', sessions: ['question'] },
				{ id: 'priority:1', label: 'P1 · High', sessions: ['done'] },
				{ id: 'priority:none', label: 'No Priority', sessions: ['pinned', 'unread'] },
			],
		});
	});
});
