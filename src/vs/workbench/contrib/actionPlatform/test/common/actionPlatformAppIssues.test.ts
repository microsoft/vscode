/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { appIssuesArgv, githubRepository, issueMatches, pageIssues, parseAppIssues } from '../../common/actionPlatformAppIssues.js';

suite('ActionPlatform app issues', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parses gh json output', () => {
		const output = JSON.stringify([
			{ number: 7, title: 'Fix login', url: 'https://github.com/o/r/issues/7', labels: [{ name: 'bug', color: 'f00' }, { name: 'ui' }], updatedAt: '2026-12-01T10:00:00Z', body: '## Steps\n- one', state: 'OPEN' },
			{ number: 9, title: 'No labels', url: 'https://github.com/o/r/issues/9', labels: [], updatedAt: '2026-12-02T10:00:00Z', state: 'CLOSED' },
			{ title: 'broken entry' },
		]);

		assert.deepStrictEqual(parseAppIssues(output), {
			issues: [
				{ number: 7, title: 'Fix login', url: 'https://github.com/o/r/issues/7', labels: ['bug', 'ui'], updatedAt: '2026-12-01T10:00:00Z', body: '## Steps\n- one', state: 'open' },
				{ number: 9, title: 'No labels', url: 'https://github.com/o/r/issues/9', labels: [], updatedAt: '2026-12-02T10:00:00Z', body: '', state: 'closed' },
			],
		});
	});

	test('empty output is no issues', () => {
		assert.deepStrictEqual([parseAppIssues(''), parseAppIssues('  \n'), parseAppIssues('[]')], [{ issues: [] }, { issues: [] }, { issues: [] }]);
	});

	test('malformed json is an error', () => {
		assert.deepStrictEqual([parseAppIssues('not json'), parseAppIssues('{"a":1}')], [{ issues: [], error: 'invalid JSON' }, { issues: [], error: 'invalid JSON' }]);
	});

	test('search matches number, title and labels', () => {
		const issue = { number: 7, title: 'Fix login', url: '', labels: ['Bug'], updatedAt: '', body: '', state: 'open' as const };

		assert.deepStrictEqual([issueMatches(issue, ''), issueMatches(issue, '#7'), issueMatches(issue, 'LOGIN'), issueMatches(issue, 'bug'), issueMatches(issue, 'nope')], [true, true, true, true, false]);
	});

	test('pages issues and counts the hidden ones', () => {
		assert.deepStrictEqual([pageIssues([1, 2, 3], 2), pageIssues([1, 2], 5)], [{ visible: [1, 2], hidden: 1 }, { visible: [1, 2], hidden: 0 }]);
	});

	test('repository comes from the github url', () => {
		assert.deepStrictEqual([githubRepository('https://github.com/dotflow-io/dotflow.git'), githubRepository('git@github.com:dotflow-io/docs.git'), githubRepository('https://gitlab.com/a/b.git'), githubRepository(undefined)], ['dotflow-io/dotflow', 'dotflow-io/docs', undefined, undefined]);
	});

	test('issues command targets the repository', () => {
		assert.deepStrictEqual(appIssuesArgv('a/b').slice(0, 5), ['gh', 'issue', 'list', '--repo', 'a/b']);
	});
});
