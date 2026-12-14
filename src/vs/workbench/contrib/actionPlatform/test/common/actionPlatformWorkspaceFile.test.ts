/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	fileNameSegment,
	organizationWorkspaceFolders,
	organizationWorkspaceName,
	organizationWorkspaceSegments,
	projectWorkspaceFolders,
	projectWorkspaceName,
	projectWorkspaceSegments,
	workspaceFileContent,
} from '../../common/actionPlatformWorkspaceFile.js';

suite('ActionPlatform workspace files', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const organization = { id: 'o1', name: 'Dotflow', slug: 'dotflow' };
	const cloud = { id: 'p1', name: 'Dotflow Cloud', slug: 'dotflow-cloud', apps: [] };
	const site = { id: 'p2', name: 'Site', slug: '', apps: [] };

	test('names and places project and organization workspace files', () => {
		assert.deepStrictEqual({
			project: projectWorkspaceName(organization, cloud),
			organization: organizationWorkspaceName(organization),
			projectFile: projectWorkspaceSegments(organization, cloud),
			unsluggedFile: projectWorkspaceSegments(organization, site),
			organizationFile: organizationWorkspaceSegments(organization),
			unsafe: [fileNameSegment('a/b:c'), fileNameSegment(' .. '), fileNameSegment('')]
		}, {
			project: 'dotflow · dotflow-cloud',
			organization: 'dotflow',
			projectFile: ['dotflow', 'dotflow-cloud', 'dotflow · dotflow-cloud.code-workspace'],
			unsluggedFile: ['dotflow', 'Site', 'dotflow · Site.code-workspace'],
			organizationFile: ['dotflow', 'dotflow.code-workspace'],
			unsafe: ['a-b-c', '_', '_']
		});
	});

	test('lists folders relative to the workspace file', () => {
		const apps = [
			{ organization, project: cloud, app: { id: 'a1', name: 'dotflow-core' } },
			{ organization, project: site, app: { id: 'a2', name: 'web app' } }
		];

		assert.deepStrictEqual({
			project: projectWorkspaceFolders(apps.slice(0, 1)),
			organization: organizationWorkspaceFolders(apps),
			content: JSON.parse(workspaceFileContent(projectWorkspaceFolders(apps.slice(0, 1))))
		}, {
			project: [{ path: 'dotflow-core', name: 'dotflow-core' }],
			organization: [
				{ path: 'dotflow-cloud/dotflow-core', name: 'Dotflow Cloud / dotflow-core' },
				{ path: 'Site/web-app', name: 'Site / web app' }
			],
			content: { folders: [{ path: 'dotflow-core', name: 'dotflow-core' }], settings: {} }
		});
	});
});
