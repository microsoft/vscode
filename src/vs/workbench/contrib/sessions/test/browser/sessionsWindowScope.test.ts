/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { ISessionGroup, ISessionGroupsService } from '../../browser/sessionGroupsService.js';
import { matchesSessionsWindowScope, parseSessionsWindowScope } from '../../browser/sessionsWindowScope.js';

suite('SessionsWindowScope', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the labels and groups of a workspace file, none without them', () => {
		assert.deepStrictEqual([
			parseSessionsWindowScope('{ "folders": [], // comment\n "agents": { "labels": ["l1", 2], "groups": ["g1"] } }'),
			parseSessionsWindowScope('{ "folders": [], "agents": { "labels": [] } }'),
			parseSessionsWindowScope('{ "folders": [] }'),
		], [
			{ labels: ['l1'], groups: ['g1'] },
			undefined,
			undefined,
		]);
	});

	test('a session is in the scope by one of its labels, or by its group or any group that group is nested in', () => {
		const groupOfSession = new Map([['s2', 'child'], ['s3', 'other']]);
		const parents = new Map([['child', 'parent']]);
		const groupsService = new class extends mock<ISessionGroupsService>() {
			override getGroupOfSession(sessionId: string) { return groupOfSession.get(sessionId); }
			override getGroup(groupId: string) { return { id: groupId, parentId: parents.get(groupId) } as ISessionGroup; }
		};
		const session = (sessionId: string) => ({ sessionId }) as ISession;
		const scope = { labels: ['l1'], groups: ['parent'] };
		assert.deepStrictEqual([
			matchesSessionsWindowScope(scope, session('s1'), ['l2', 'l1'], groupsService),
			matchesSessionsWindowScope(scope, session('s2'), [], groupsService),
			matchesSessionsWindowScope(scope, session('s3'), ['l2'], groupsService),
		], [true, true, false]);
	});
});
