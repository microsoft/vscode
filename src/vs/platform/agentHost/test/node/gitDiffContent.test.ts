/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildGitBlobUri, parseGitBlobUri } from '../../node/gitDiffContent.js';

suite('gitDiffContent', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('round-trips simple inputs', () => {
		const sessionUri = 'copilot:/abc-123';
		const sha = 'deadbeef0123456789abcdef0123456789abcdef';
		const repoRelativePath = 'src/foo/bar.ts';
		const absolutePath = '/Users/me/repo/src/foo/bar.ts';
		const built = buildGitBlobUri(sessionUri, sha, repoRelativePath, absolutePath);
		const parsed = parseGitBlobUri(built);
		assert.deepStrictEqual(parsed, { sessionUri, sha, repoRelativePath, absolutePath });
		assert.strictEqual(URI.parse(built).path, absolutePath);
	});

	test('round-trips paths with spaces, unicode and slashes', () => {
		const sessionUri = 'copilot:/sess/with space?q=1';
		const sha = '1234567890abcdef1234567890abcdef12345678';
		const repoRelativePath = 'a folder/файл.txt';
		const absolutePath = '/Users/me/a repo/a folder/файл.txt';
		const built = buildGitBlobUri(sessionUri, sha, repoRelativePath, absolutePath);
		const parsed = parseGitBlobUri(built);
		assert.deepStrictEqual(parsed, { sessionUri, sha, repoRelativePath, absolutePath });
		assert.strictEqual(URI.parse(built).path, absolutePath);
	});

	test('uses the absolute path for display and the query for repo path', () => {
		const built = buildGitBlobUri('copilot:/abc', 'cafe1234', 'src/app.ts', '/work/repo/src/app.ts');
		const parsed = URI.parse(built);
		assert.deepStrictEqual({
			path: parsed.path,
			parsed: parseGitBlobUri(built),
		}, {
			path: '/work/repo/src/app.ts',
			parsed: { sessionUri: 'copilot:/abc', sha: 'cafe1234', repoRelativePath: 'src/app.ts', absolutePath: '/work/repo/src/app.ts' },
		});
	});

	test('returns undefined when the query is missing or incomplete', () => {
		const noQuery = URI.from({ scheme: 'git-blob', path: '/src/app.ts' }).toString();
		const partialQuery = URI.from({
			scheme: 'git-blob',
			path: '/src/app.ts',
			query: JSON.stringify({ sessionUri: 'copilot:/abc', sha: 'cafe1234' }),
		}).toString();
		assert.strictEqual(parseGitBlobUri(noQuery), undefined);
		assert.strictEqual(parseGitBlobUri(partialQuery), undefined);
	});

	test('returns undefined for non git-blob URIs', () => {
		assert.strictEqual(parseGitBlobUri('file:///foo/bar.ts'), undefined);
		assert.strictEqual(parseGitBlobUri('session-db://abc/def/before/x'), undefined);
		assert.strictEqual(parseGitBlobUri('not a uri at all'), undefined);
	});

	test('surfaces an empty absolute path for legacy URIs that carry no path', () => {
		// Older persisted git-blob URIs may lack a usable working-tree path; the
		// resolver relies on `absolutePath` being empty to fall back to the
		// session's primary directory.
		const legacy = URI.from({
			scheme: 'git-blob',
			query: JSON.stringify({ sessionUri: 'copilot:/abc', sha: 'cafe1234', repoRelativePath: 'src/app.ts' }),
		}).toString();
		assert.deepStrictEqual(parseGitBlobUri(legacy), { sessionUri: 'copilot:/abc', sha: 'cafe1234', repoRelativePath: 'src/app.ts', absolutePath: '' });
	});

	test('rejects option-like or malformed sha values in git-blob URIs', () => {
		for (const badSha of ['', '-p', '--output=/tmp/out', 'HEAD:file', 'HEAD\n--output=x', 'HEAD\0', 'HEAD main']) {
			const raw = URI.from({
				scheme: 'git-blob',
				path: '/work/repo/src/app.ts',
				query: JSON.stringify({ sessionUri: 'copilot:/abc', sha: badSha, repoRelativePath: 'src/app.ts' }),
			}).toString();
			assert.strictEqual(parseGitBlobUri(raw), undefined, `Expected sha ${JSON.stringify(badSha)} to be rejected`);
		}
		const nulPath = URI.from({
			scheme: 'git-blob',
			path: '/work/repo/src/app.ts',
			query: JSON.stringify({ sessionUri: 'copilot:/abc', sha: 'cafe1234', repoRelativePath: 'src/app.ts\0' }),
		}).toString();
		assert.strictEqual(parseGitBlobUri(nulPath), undefined);
	});
});
