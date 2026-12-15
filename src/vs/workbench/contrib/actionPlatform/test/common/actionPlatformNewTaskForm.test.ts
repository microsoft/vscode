/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	groupApplications, groupToggleSelects, initialExpansion, isFormEdited, isGroupExpanded, issueRepository, issueSwitchAction, normalizeRepositoryUrl,
	ownerRepository, planIssueApplications, RequestTracker, resolveIssueApplications, selectAllKeys,
} from '../../common/actionPlatformNewTaskForm.js';

const ISSUE = { number: 98, url: 'https://github.com/acme/stackin-integrations/issues/98', title: 'Keep the chargeback flow' };

const ROWS = [
	{ key: 'a', projectName: 'Eduzz', appName: 'api', repository: 'https://github.com/acme/api' },
	{ key: 'b', projectName: 'Eduzz', appName: 'integrations', repository: 'https://github.com/acme/stackin-integrations' },
	{ key: 'c', projectName: 'Core', appName: 'web', repository: 'https://github.com/acme/web' },
];

suite('ActionPlatform new task form', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('normalizes repository urls of every shape', () => {
		assert.deepStrictEqual([
			'https://github.com/Acme/Repo.git',
			'git@github.com:acme/repo.git',
			'ssh://git@github.com/acme/repo',
			'https://www.github.com/acme/repo/',
			'https://github.com/acme/repo/issues/9',
			'acme/repo',
			'',
		].map(normalizeRepositoryUrl), [
			'github.com/acme/repo', 'github.com/acme/repo', 'github.com/acme/repo', 'github.com/acme/repo', 'github.com/acme/repo', undefined, undefined,
		]);
		assert.deepStrictEqual([ownerRepository('Acme/Repo'), ownerRepository('https://gitlab.com/a/b.git'), ownerRepository('repo')], ['acme/repo', 'a/b', undefined]);
		assert.strictEqual(issueRepository(ISSUE.url), 'github.com/acme/stackin-integrations');
	});

	test('resolver matches by normalized url, then by exact owner/repo, never fuzzy', () => {
		const apps = [
			{ key: 'a', url: 'git@github.com:acme/api.git' },
			{ key: 'b', url: 'https://github.com/acme/api-gateway' },
			{ key: 'c', url: 'https://gitlab.com/acme/api' },
			{ key: 'd' },
		];

		assert.deepStrictEqual(resolveIssueApplications('https://github.com/acme/api/issues/1', apps), { kind: 'one', keys: ['a'] });
		assert.deepStrictEqual(resolveIssueApplications('https://github.com/acme/other', apps), { kind: 'none', keys: [] });
		assert.deepStrictEqual(resolveIssueApplications('acme/api', apps), { kind: 'many', keys: ['a', 'c'] });
		assert.deepStrictEqual(resolveIssueApplications('api', apps), { kind: 'none', keys: [] });
		assert.deepStrictEqual(resolveIssueApplications(undefined, apps), { kind: 'none', keys: [] });
	});

	test('resolver returns many for a repository shared by several apps', () => {
		const apps = [{ key: 'a', url: 'https://github.com/acme/mono' }, { key: 'b', url: 'https://github.com/acme/mono.git' }];

		assert.deepStrictEqual(resolveIssueApplications('https://github.com/acme/mono', apps), { kind: 'many', keys: ['a', 'b'] });
	});

	test('an issue selects only the identified app', () => {
		const apps = [
			{ key: 'a', url: 'https://github.com/acme/api', cloned: true },
			{ key: 'b', url: 'https://github.com/acme/stackin-integrations', cloned: true },
		];

		assert.deepStrictEqual(planIssueApplications(ISSUE, apps), { selected: ['b'], candidates: [], notice: undefined });
		assert.deepStrictEqual(planIssueApplications(ISSUE, apps, 'a'), { selected: ['a'], candidates: [], notice: undefined });
	});

	test('an issue with no match or no clone selects nothing and shows a notice', () => {
		assert.deepStrictEqual(planIssueApplications(ISSUE, [{ key: 'a', url: 'https://github.com/acme/api', cloned: true }]), { selected: [], candidates: [], notice: 'none' });
		assert.deepStrictEqual(planIssueApplications(ISSUE, [{ key: 'b', url: 'https://github.com/acme/stackin-integrations', cloned: false }]), { selected: [], candidates: [], notice: 'notCloned' });
	});

	test('an issue with several matches asks for an explicit choice', () => {
		const apps = [
			{ key: 'a', url: 'https://github.com/acme/stackin-integrations', cloned: true },
			{ key: 'b', url: 'https://github.com/acme/stackin-integrations', cloned: true },
			{ key: 'c', url: 'https://github.com/acme/stackin-integrations', cloned: false },
		];

		assert.deepStrictEqual(planIssueApplications(ISSUE, apps), { selected: [], candidates: ['a', 'b'], notice: 'many' });
	});

	test('groups apps and filters by app name, group name and repository', () => {
		const none = new Set<string>();
		const keys = (search: string) => groupApplications(ROWS, { search, showSelected: false, selected: none }).map(group => [group.project, group.apps.map(row => row.key)]);

		assert.deepStrictEqual(keys(''), [['Eduzz', ['a', 'b']], ['Core', ['c']]]);
		assert.deepStrictEqual(keys('INTEG'), [['Eduzz', ['b']]]);
		assert.deepStrictEqual(keys('core'), [['Core', ['c']]]);
		assert.deepStrictEqual(keys('acme/web'), [['Core', ['c']]]);
		assert.deepStrictEqual(keys('eduzz'), [['Eduzz', ['a', 'b']]]);
		assert.deepStrictEqual(keys('nothing'), []);
	});

	test('group counters and tri-state', () => {
		const groups = groupApplications(ROWS, { search: '', showSelected: false, selected: new Set(['a']) });

		assert.deepStrictEqual(groups.map(group => [group.project, group.selectedCount, group.total, group.state]), [['Eduzz', 1, 2, 'some'], ['Core', 0, 1, 'none']]);
		assert.deepStrictEqual(groupApplications(ROWS, { search: '', showSelected: false, selected: new Set(['c']) })[1].state, 'all');
		assert.strictEqual(groupToggleSelects(['a', 'b'], new Set(['a'])), true);
		assert.strictEqual(groupToggleSelects(['a', 'b'], new Set(['a', 'b'])), false);
	});

	test('show selected hides groups without selection', () => {
		const groups = groupApplications(ROWS, { search: '', showSelected: true, selected: new Set(['c']) });

		assert.deepStrictEqual(groups.map(group => [group.project, group.apps.map(row => row.key), group.total]), [['Core', ['c'], 1]]);
	});

	test('select all matches only the search results, select all takes everything', () => {
		assert.deepStrictEqual(selectAllKeys(ROWS, ''), ['a', 'b', 'c']);
		assert.deepStrictEqual(selectAllKeys(ROWS, 'integ'), ['b']);
	});

	test('expansion from an issue opens only the group of the selected app', () => {
		assert.deepStrictEqual([...initialExpansion(ROWS, new Set(['b']), true, ['Core'])], ['Eduzz']);
	});

	test('expansion of a manual task keeps the persisted groups and the selected ones', () => {
		assert.deepStrictEqual([...initialExpansion(ROWS, new Set(['b']), false, ['Core'])], ['Core', 'Eduzz']);
		assert.deepStrictEqual([...initialExpansion(ROWS, new Set(), false, undefined)], []);
	});

	test('a search opens every group without changing the stored expansion', () => {
		const expanded = new Set(['Core']);

		assert.deepStrictEqual([isGroupExpanded('Eduzz', expanded, ''), isGroupExpanded('Eduzz', expanded, 'api'), isGroupExpanded('Core', expanded, '  ')], [false, true, true]);
		assert.deepStrictEqual([...expanded], ['Core']);
	});

	test('switching issues replaces an intact form and asks for an edited one', () => {
		const origin = { title: ISSUE.title, description: 'Body' };

		assert.strictEqual(isFormEdited({ title: ISSUE.title, description: 'Body ' }, origin), false);
		assert.strictEqual(issueSwitchAction({ title: ISSUE.title, description: 'Body' }, origin), 'replace');
		assert.strictEqual(issueSwitchAction({ title: ISSUE.title, description: 'Body changed' }, origin), 'confirm');
		assert.strictEqual(issueSwitchAction({ title: '', description: '' }, undefined), 'replace');
		assert.strictEqual(issueSwitchAction({ title: 'mine', description: '' }, undefined), 'confirm');
	});

	test('stale async responses are ignored', () => {
		const tracker = new RequestTracker();
		const first = tracker.begin();
		const second = tracker.begin();

		assert.deepStrictEqual([tracker.isCurrent(first), tracker.isCurrent(second)], [false, true]);

		tracker.invalidate();

		assert.strictEqual(tracker.isCurrent(second), false);
	});
});
