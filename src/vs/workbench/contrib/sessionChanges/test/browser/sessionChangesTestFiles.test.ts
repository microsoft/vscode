/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable, derived } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { buildSessionChangesetUri } from '../../../../../platform/agentHost/common/changesetUri.js';
import { buildChatUri } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { GITHUB_REMOTE_FILE_SCHEME, IChat, ISession, ISessionChangeset, ISessionFileChange, ISessionWorkspace, SESSION_CHANGES_CHANGESET_ID, UNCOMMITTED_CHANGES_CHANGESET_ID } from '../../../../services/sessions/common/session.js';
import { DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS, SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING, toggleSessionChangesTestFilesSeparated } from '../../../sessions/common/changes.js';
import { getChangesetWorkingDirectories, SessionChangesTestFileSeparator } from '../../browser/sessionChangesTestFiles.js';

function changeOf(uri: URI): ISessionFileChange {
	return upcastPartial<ISessionFileChange>({ uri, modifiedUri: uri });
}

suite('SessionChangesTestFileSeparator', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('separates the default test file conventions relative to the working directory', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		toggleSessionChangesTestFilesSeparated(storageService);
		const separator = disposables.add(new SessionChangesTestFileSeparator(new TestConfigurationService(), storageService));
		const workingDirectory = URI.file('/test/repo');
		const changes = [
			'src/app.ts',
			'src/contest/rules.ts',
			'src/test-utils/index.ts',
			'docs/specs/api.md',
			'src/latest.java',
			'src/app.test.ts',
			'src/app.spec.tsx',
			'src/__tests__/app.ts',
			'test/helper.ts',
			'Tests/AppTests/Fixture.swift',
			'pkg/test_app.py',
			'pkg/app_test.py',
			'pkg/conftest.py',
			'cmd/main_test.go',
			'crates/core/lib_test.rs',
			'native/math_test.cpp',
			'spec/app_spec.rb',
			'App.Tests/Helper.cs',
			'App/AppTests.cs',
			'App/AppTests.swift',
			'src/AppTest.java',
			'src/AppTest.kt',
			'src/AppTest.php',
		].map(path => changeOf(URI.joinPath(workingDirectory, path)));

		const { files, testFiles } = derived(reader => separator.separate(changes, constObservable([workingDirectory]), reader)).get();

		const toPath = (change: ISessionFileChange) => change.modifiedUri!.path.slice(workingDirectory.path.length + 1);
		assert.deepStrictEqual({ files: files.map(toPath), testFiles: testFiles.map(toPath) }, {
			files: [
				'src/app.ts',
				'src/contest/rules.ts',
				'src/test-utils/index.ts',
				'docs/specs/api.md',
				'src/latest.java',
			],
			testFiles: [
				'src/app.test.ts',
				'src/app.spec.tsx',
				'src/__tests__/app.ts',
				'test/helper.ts',
				'Tests/AppTests/Fixture.swift',
				'pkg/test_app.py',
				'pkg/app_test.py',
				'pkg/conftest.py',
				'cmd/main_test.go',
				'crates/core/lib_test.rs',
				'native/math_test.cpp',
				'spec/app_spec.rb',
				'App.Tests/Helper.cs',
				'App/AppTests.cs',
				'App/AppTests.swift',
				'src/AppTest.java',
				'src/AppTest.kt',
				'src/AppTest.php',
			],
		});
	});

	test('respects disabled patterns, malformed config values, and live configuration updates', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const configurationService = new TestConfigurationService({
			[SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING]: {
				...DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS,
				'**/{test,tests,__tests__,Tests}/**': false,
				'**/*.ignored': { when: '$(basename).ts' },
				'e2e/**': true,
			},
		});
		const separator = disposables.add(new SessionChangesTestFileSeparator(configurationService, storageService));
		const workingDirectory = URI.file('/workspace');
		const changes = [
			'src/app.ts',
			'src/app.test.ts',
			'test/fixture.ts',
			'src/foo.ignored',
			'e2e/login.ts',
		].map(path => changeOf(URI.joinPath(workingDirectory, path)));
		const separate = () => {
			const { files, testFiles } = derived(reader => separator.separate(changes, constObservable([workingDirectory]), reader)).get();
			const toPath = (change: ISessionFileChange) => change.modifiedUri!.path.slice(workingDirectory.path.length + 1);
			return { files: files.map(toPath), testFiles: testFiles.map(toPath) };
		};

		const whileOff = separate();
		toggleSessionChangesTestFilesSeparated(storageService);
		const withCustom = separate();

		// Malformed non-object config falls back to the default patterns after invalidating cached matchers.
		await configurationService.setUserConfiguration(SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING, 'not-an-object');
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			affectsConfiguration: key => key === SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING,
		}));
		const withMalformed = separate();

		assert.deepStrictEqual({ whileOff, withCustom, withMalformed }, {
			whileOff: {
				files: ['src/app.ts', 'src/app.test.ts', 'test/fixture.ts', 'src/foo.ignored', 'e2e/login.ts'],
				testFiles: [],
			},
			withCustom: {
				files: ['src/app.ts', 'test/fixture.ts', 'src/foo.ignored'],
				testFiles: ['src/app.test.ts', 'e2e/login.ts'],
			},
			withMalformed: {
				files: ['src/app.ts', 'src/foo.ignored', 'e2e/login.ts'],
				testFiles: ['src/app.test.ts', 'test/fixture.ts'],
			},
		});
	});

	test('matches relative patterns on PR and GitHub remote URIs, including repo-folder overrides', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		toggleSessionChangesTestFilesSeparated(storageService);
		const remoteRoot = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/test/my-repo/HEAD' });
		const configurationService = new TestConfigurationService({
			[SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING]: DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS,
		});
		await configurationService.setUserConfiguration(SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING, {
			...DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS,
			'e2e/**': true,
		}, remoteRoot);
		const separator = disposables.add(new SessionChangesTestFileSeparator(configurationService, storageService));
		const prChanges = [
			changeOf(URI.from({ scheme: 'copilot-pr', path: '/src/app.ts' })),
			changeOf(URI.from({ scheme: 'copilot-pr', path: '/e2e/login.ts' })),
			changeOf(URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/test/my-repo/HEAD/src/app.ts' })),
			changeOf(URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/test/my-repo/HEAD/src/test/helper.ts' })),
		];

		const { files, testFiles } = derived(reader => separator.separate(prChanges, constObservable([remoteRoot]), reader)).get();

		assert.deepStrictEqual({
			files: files.map(c => c.modifiedUri!.toString()),
			testFiles: testFiles.map(c => c.modifiedUri!.toString()),
		}, {
			files: [
				'copilot-pr:/src/app.ts',
				'github-remote-file://github/test/my-repo/HEAD/src/app.ts',
			],
			testFiles: [
				'copilot-pr:/e2e/login.ts',
				'github-remote-file://github/test/my-repo/HEAD/src/test/helper.ts',
			],
		});
	});

	test('picks the deepest containing working directory regardless of folder order', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		toggleSessionChangesTestFilesSeparated(storageService);
		const configurationService = new TestConfigurationService({
			[SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING]: { 'e2e/**': true },
		});
		const separator = disposables.add(new SessionChangesTestFileSeparator(configurationService, storageService));
		const repoRoot = URI.file('/repo');
		const pkgRoot = URI.file('/repo/pkg');
		const changes = [
			changeOf(URI.file('/repo/pkg/src/app.ts')),
			changeOf(URI.file('/repo/pkg/e2e/login.ts')),
		];
		const run = (dirs: readonly URI[]) => {
			const { files, testFiles } = derived(reader => separator.separate(changes, constObservable(dirs), reader)).get();
			return { files: files.map(c => c.modifiedUri!.path), testFiles: testFiles.map(c => c.modifiedUri!.path) };
		};

		assert.deepStrictEqual({
			outerFirst: run([repoRoot, pkgRoot]),
			innerFirst: run([pkgRoot, repoRoot]),
		}, {
			outerFirst: { files: ['/repo/pkg/src/app.ts'], testFiles: ['/repo/pkg/e2e/login.ts'] },
			innerFirst: { files: ['/repo/pkg/src/app.ts'], testFiles: ['/repo/pkg/e2e/login.ts'] },
		});
	});

	test('getChangesetWorkingDirectories resolves session-owned and chat-owned changesets', () => {
		const sessionFolder = URI.file('/workspace');
		const worktreeFolder = URI.file('/test/worktree');
		const workspaceOf = (workingDirectory: URI) => upcastPartial<ISessionWorkspace>({ folders: [{ root: workingDirectory, workingDirectory, name: 'repo', description: undefined }] });
		const sessionUri = 'copilot:/session-1';
		const chatUri = buildChatUri(sessionUri, 'peer-chat');
		const session = upcastPartial<ISession>({ workspace: constObservable(workspaceOf(sessionFolder)) });
		const chat = upcastPartial<IChat>({ workspace: constObservable(workspaceOf(worktreeFolder)) });
		const changesetOf = (id: string, resource?: string) => upcastPartial<ISessionChangeset>({ id, resource: resource ? URI.parse(resource) : undefined });

		assert.deepStrictEqual({
			uncommitted: derived(reader => getChangesetWorkingDirectories(session, chat, changesetOf(UNCOMMITTED_CHANGES_CHANGESET_ID), reader)).get().map(u => u.path),
			sessionOwned: derived(reader => getChangesetWorkingDirectories(session, chat, changesetOf(SESSION_CHANGES_CHANGESET_ID, buildSessionChangesetUri(sessionUri)), reader)).get().map(u => u.path),
			peerChatOwned: derived(reader => getChangesetWorkingDirectories(session, chat, changesetOf(SESSION_CHANGES_CHANGESET_ID, buildSessionChangesetUri(chatUri)), reader)).get().map(u => u.path),
			withoutChatWorkspace: derived(reader => getChangesetWorkingDirectories(session, upcastPartial<IChat>({ workspace: constObservable(undefined) }), changesetOf(UNCOMMITTED_CHANGES_CHANGESET_ID), reader)).get().map(u => u.path),
		}, {
			uncommitted: ['/test/worktree'],
			sessionOwned: ['/workspace'],
			peerChatOwned: ['/test/worktree'],
			withoutChatWorkspace: ['/workspace'],
		});
	});
});
