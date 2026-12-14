/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isAllowedCloneUrl, MISSING_GIT_STATUS, parsePorcelainStatus, pullDecision } from '../../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { appFolderSegments, AppSyncStatus, expandRoot, folderSegment, newAppKeys, syncStatusOf, visibleOrganizations } from '../../common/actionPlatformWorkspaces.js';

suite('ActionPlatform workspaces', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('lays apps out as root/org/project/app with safe folder names', () => {
		assert.deepStrictEqual({
			segments: appFolderSegments({
				organization: { id: 'o1', name: 'Acme Labs', slug: 'acme-labs' },
				project: { id: 'p1', name: 'Core', slug: '', apps: [] },
				app: { id: 'a1', name: '../api gateway' }
			}),
			dots: [folderSegment('..'), folderSegment('.'), folderSegment(' / ')],
			roots: [expandRoot(undefined, '/home/dev'), expandRoot('~/Work/', '/home/dev/'), expandRoot('/srv/apps', '/home/dev')]
		}, {
			segments: ['acme-labs', 'Core', '..-api-gateway'],
			dots: ['_', '_', '_'],
			roots: ['/home/dev/ActionStudio', '/home/dev/Work', '/srv/apps']
		});
	});

	test('maps git state to the app status', () => {
		const repo = { exists: true, repository: true, ahead: 0, behind: 0, dirty: false, upstream: 'origin/main' };

		assert.deepStrictEqual([
			syncStatusOf(undefined, false),
			syncStatusOf(MISSING_GIT_STATUS, false),
			syncStatusOf(repo, false),
			syncStatusOf({ ...repo, behind: 2 }, false),
			syncStatusOf(repo, true)
		], [AppSyncStatus.NotCloned, AppSyncStatus.NotCloned, AppSyncStatus.Synced, AppSyncStatus.Behind, AppSyncStatus.Syncing]);
	});

	test('pulls only clean fast-forwards', () => {
		const repo = { exists: true, repository: true, ahead: 0, behind: 3, dirty: false, upstream: 'origin/main' };

		assert.deepStrictEqual([
			pullDecision(repo),
			pullDecision({ ...repo, dirty: true }),
			pullDecision({ ...repo, ahead: 1 }),
			pullDecision({ ...repo, behind: 0 }),
			pullDecision({ ...repo, upstream: undefined }),
			pullDecision(MISSING_GIT_STATUS)
		], [undefined, 'dirty', 'diverged', 'upToDate', 'noUpstream', 'notRepository']);
	});

	test('parses porcelain v2 status', () => {
		assert.deepStrictEqual(parsePorcelainStatus([
			'# branch.oid abc',
			'# branch.head develop',
			'# branch.upstream origin/develop',
			'# branch.ab +1 -4',
			'1 .M N... 100644 100644 100644 a b src/x.ts',
			''
		].join('\n')), { branch: 'develop', upstream: 'origin/develop', ahead: 1, behind: 4, dirty: true });
	});

	test('accepts only https, ssh and scp-like clone URLs', () => {
		assert.deepStrictEqual([
			'https://github.com/acme/api.git',
			'ssh://git@github.com/acme/api.git',
			'git@github.com:acme/api.git',
			'--upload-pack=evil',
			'file:///etc',
			'http://github.com/acme/api.git',
			'ext::sh -c x'
		].map(isAllowedCloneUrl), [true, true, true, false, false, false, false]);
	});

	test('limits organizations to the token organization and finds new apps', () => {
		const rows = [{ id: 'o1', name: 'A', slug: 'a' }, { id: 'o2', name: 'B', slug: 'b' }];

		assert.deepStrictEqual({
			all: visibleOrganizations(rows, null).map(r => r.id),
			bound: visibleOrganizations(rows, { id: 'o2' }).map(r => r.id),
			firstRun: newAppKeys(['x'], new Set()),
			fresh: newAppKeys(['x', 'y'], new Set(['x']))
		}, { all: ['o1', 'o2'], bound: ['o2'], firstRun: [], fresh: ['y'] });
	});
});
