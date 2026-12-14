/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { publishedReleases, releaseNotes, scopeName, sortScopes } from '../../common/actionPlatformDelivery.js';

suite('ActionPlatform deployments and releases', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('names and sorts deployment scopes', () => {
		const scopes = sortScopes([
			{ target: 'k8s', stage: 'prod', version: '1.2.0', status: 'succeeded' },
			{ target: 'pypi', version: '1.1.0', status: 'failed' },
			{ target: 'k8s', stage: 'dev', version: '1.3.0-rc.1', status: 'running' }
		]);

		assert.deepStrictEqual(scopes.map(scopeName), ['dev · k8s', 'prod · k8s', 'pypi']);
	});

	test('lists the newest published releases with their notes', () => {
		const release = (tag: string, published: string, draft = false) => ({ id: tag, tag, prerelease: false, draft, published_at: published });
		const releases = publishedReleases([release('v1.0.0', '2026-01-01'), release('v1.2.0', '2026-03-01'), release('v1.3.0', '2026-04-01', true), release('v1.1.0', '2026-02-01')], 2);

		assert.deepStrictEqual({
			tags: releases.map(r => r.tag),
			notes: releaseNotes({ ...releases[0], name: 'Spring', body: ' Fixes \n' }),
			empty: releaseNotes(releases[1])
		}, {
			tags: ['v1.2.0', 'v1.1.0'],
			notes: '# Spring\n\nFixes\n',
			empty: '# v1.1.0\n\n_No release notes._\n'
		});
	});
});
