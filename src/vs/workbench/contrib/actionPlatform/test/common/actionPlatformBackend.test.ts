/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { appIssuesArgv, githubRepository, parseAppIssues } from '../../common/actionPlatformAppIssues.js';
import {
	backendAccess,
	contextFileName,
	defaultBranchFrom,
	hasGhWorkflows,
	isContextFileName,
	localAppId,
	localAppName,
	localProjects,
	parseContextFile,
	parseCreatedIssue,
	parseGhRuns,
	parseLocalApps,
	parsePlatformMode,
	serializeLocalApps,
} from '../../common/actionPlatformBackend.js';
import { contextDocument } from '../../common/actionPlatformContextEntries.js';
import { ciSkipReason } from '../../common/actionPlatformTaskEngine.js';
import { projectWorkspaceFolders } from '../../common/actionPlatformWorkspaceFile.js';

suite('ActionPlatform backend', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('selects the backend mode, remote unless local is stored', () => {
		assert.deepStrictEqual([parsePlatformMode('local'), parsePlatformMode('remote'), parsePlatformMode(undefined), parsePlatformMode('other')], ['local', 'remote', 'remote', 'remote']);
	});

	test('maps the stored local app list to one project per group', () => {
		const apps = parseLocalApps({
			version: 1,
			apps: [
				{ path: '/w/web', name: 'web', group: 'Shop', url: 'git@github.com:acme/web.git', defaultBranch: 'main' },
				{ path: '/w/api', name: ' ', group: '' },
				{ path: '/w/web', name: 'duplicate' },
				{ name: 'no path' },
				'junk',
			]
		});

		assert.deepStrictEqual({
			apps,
			roundTrip: parseLocalApps(serializeLocalApps(apps)),
			projects: localProjects(apps),
			broken: [parseLocalApps(undefined), parseLocalApps({ apps: 'x' })],
		}, {
			apps: [
				{ path: '/w/web', name: 'web', group: 'Shop', url: 'git@github.com:acme/web.git', defaultBranch: 'main' },
				{ path: '/w/api', name: 'api', group: 'Local', url: undefined, defaultBranch: undefined },
			],
			roundTrip: apps,
			projects: [
				{ id: 'local-local', name: 'Local', slug: 'local', apps: [{ id: localAppId('/w/api'), name: 'api', url: undefined, default_branch: undefined, path: '/w/api' }] },
				{ id: 'local-shop', name: 'Shop', slug: 'shop', apps: [{ id: localAppId('/w/web'), name: 'web', url: 'git@github.com:acme/web.git', default_branch: 'main', path: '/w/web' }] },
			],
			broken: [[], []],
		});
	});

	test('names a local app from platform.toml, else from its folder, and reads git output', () => {
		assert.deepStrictEqual({
			names: [
				localAppName('[project]\nname = "shop-api"\n\n[[deploy.targets]]\nname = "pypi"\n', '/w/api'),
				localAppName('[[deploy.targets]]\nname = "pypi"\n', '/w/api/'),
				localAppName(undefined, 'C:\\work\\web'),
			],
			branches: [defaultBranchFrom('refs/remotes/origin/develop\n'), defaultBranchFrom('')],
			ids: localAppId('/w/api') === localAppId('/w/api') && localAppId('/w/api') !== localAppId('/w/web'),
			folders: projectWorkspaceFolders([{ organization: { id: 'local', name: 'Local', slug: 'local' }, project: { id: 'p', name: 'Local', slug: 'local', apps: [] }, app: { id: 'a', name: 'api', path: '/w/api' } }]),
		}, {
			names: ['shop-api', 'api', 'web'],
			branches: ['develop', undefined],
			ids: true,
			folders: [{ path: '/w/api', name: 'api' }],
		});
	});

	test('maps gh issue and run JSON of a local app', () => {
		const issues = JSON.stringify([{ number: 7, title: 'Fix login', url: 'https://github.com/acme/web/issues/7', labels: [{ name: 'bug' }], updatedAt: '2026-12-01T00:00:00Z', body: 'b', state: 'OPEN' }]);
		const runs = JSON.stringify([
			{ databaseId: 11, status: 'completed', conclusion: 'success', headSha: 'abc', headBranch: 'feature/7', createdAt: '2026-12-01T00:00:00Z', url: 'u', name: 'CI', event: 'push' },
			{ databaseId: 12, status: 'in_progress', conclusion: '', headBranch: 'feature/7' },
			{ status: 'queued' },
		]);

		assert.deepStrictEqual({
			argv: appIssuesArgv(githubRepository('git@github.com:acme/web.git')!),
			issues: parseAppIssues(issues).issues.map(issue => issue.number),
			runs: parseGhRuns(runs).map(run => [run.number, run.status, run.branch]),
			badRuns: parseGhRuns('nope'),
			created: [parseCreatedIssue('Creating issue in acme/web\n\nhttps://github.com/acme/web/issues/42\n'), parseCreatedIssue('error')],
		}, {
			argv: ['gh', 'issue', 'list', '--repo', 'acme/web', '--state', 'open', '--limit', '30', '--json', 'number,title,url,labels,updatedAt,body,state'],
			issues: [7],
			runs: [[11, 'success', 'feature/7'], [12, 'in_progress', 'feature/7']],
			badRuns: [],
			created: [{ number: 42, url: 'https://github.com/acme/web/issues/42' }, undefined],
		});
	});

	test('maps context note files to entries and back', () => {
		const entry = { id: 'deploy-notes.md', title: 'Deploy notes', body: 'Use the blue stack.\n\nNever on Fridays.', tags: ['ops', 'deploy'], updated_at: 't' };

		assert.deepStrictEqual({
			roundTrip: parseContextFile('deploy-notes.md', contextDocument(entry), 't'),
			plain: parseContextFile('Plain.md', 'just text', 't'),
			names: [contextFileName('Deploy notes', new Set()), contextFileName('Deploy notes', new Set(['deploy-notes.md', 'deploy-notes-2.md'])), contextFileName('  ', new Set())],
			valid: [isContextFileName('a.md'), isContextFileName('../a.md'), isContextFileName('a.txt')],
		}, {
			roundTrip: entry,
			plain: { id: 'Plain.md', title: 'Plain', body: 'just text', tags: [], updated_at: 't' },
			names: ['deploy-notes.md', 'deploy-notes-3.md', '_.md'],
			valid: [true, false, false],
		});
	});

	test('grants local mode full access and reads remote access from the session scopes', () => {
		assert.deepStrictEqual([
			backendAccess('local', undefined),
			backendAccess('remote', undefined),
			backendAccess('remote', { scopes: ['read'] }),
			backendAccess('remote', { scopes: ['read', 'write'] }),
		], [
			{ connected: true, canWrite: true, scopes: ['read', 'write'] },
			{ connected: false, canWrite: false, scopes: [] },
			{ connected: true, canWrite: false, scopes: ['read'] },
			{ connected: true, canWrite: true, scopes: ['read', 'write'] },
		]);
	});

	test('skips CI only when the backend knows the repository has no workflows or no run started in time', () => {
		assert.deepStrictEqual({
			workflows: [hasGhWorkflows('[{"id":1}]'), hasGhWorkflows('[]'), hasGhWorkflows(''), hasGhWorkflows('oops'), hasGhWorkflows('{}')],
			skip: [
				ciSkipReason(undefined, false, 10 * 60 * 60_000),
				ciSkipReason(false, false, 0),
				ciSkipReason(true, false, 60_000),
				ciSkipReason(true, false, 6 * 60_000),
				ciSkipReason(false, true, 0),
			],
		}, {
			workflows: [true, false, false, undefined, undefined],
			skip: [
				undefined,
				'CI skipped: the repository has no CI workflows',
				undefined,
				'CI skipped: no CI run started within 5 minutes',
				undefined,
			],
		});
	});
});
