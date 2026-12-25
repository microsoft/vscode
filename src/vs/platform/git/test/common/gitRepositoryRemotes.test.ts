/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileContent, IFileService, IFileStatWithMetadata } from '../../../files/common/files.js';
import { findGitConfig, parseGitConfigRemotes, resolveGitRepositoryRemotes } from '../../common/gitRepositoryRemotes.js';
import { ILocalGitRemote, ILocalGitService, NullLocalGitService } from '../../common/localGitService.js';

function createFileService(entries: Record<string, string | boolean>, hasProvider = true): IFileService {
	return upcastPartial<IFileService>({
		hasProvider: () => hasProvider,
		stat: async (resource: URI) => {
			const entry = entries[resource.path];
			if (entry === undefined) {
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			return upcastPartial<IFileStatWithMetadata>({ isDirectory: entry === true });
		},
		readFile: async (resource: URI) => {
			const entry = entries[resource.path];
			if (typeof entry !== 'string') {
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			return upcastPartial<IFileContent>({ value: VSBuffer.fromString(entry) });
		},
	});
}

suite('gitRepositoryRemotes', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('parseGitConfigRemotes', () => {
		test('preserves order, deduplicates by remote name, and ignores non-remote sections', () => {
			const config = [
				'[core]',
				'\tbare = false',
				'\turl = https://github.com/ignored/core.git',
				'[remote "upstream"]',
				'\turl = https://github.com/microsoft/vscode.git',
				'\turl = https://github.com/microsoft/second-upstream.git',
				'\tpushurl = git@github.com:microsoft/push-only.git',
				'[branch "main"]',
				'\tremote = origin',
				'[remote "origin"]',
				'\tfetch = +refs/heads/*:refs/remotes/origin/*',
				'\turl = git@github.com:user/vscode.git',
				'[remote "upstream"]',
				'\turl = https://github.com/duplicate/section.git',
			].join('\n');

			assert.deepStrictEqual(parseGitConfigRemotes(config), [
				{ name: 'upstream', fetchUrl: 'https://github.com/microsoft/vscode.git' },
				{ name: 'origin', fetchUrl: 'git@github.com:user/vscode.git' },
			]);
		});

		test('handles quotes, escapes, and inline comments', () => {
			const config = [
				'[remote "origin"] # section hash comment',
				'\turl = "https://github.com/microsoft/vscode.git" ; trailing semicolon comment',
				'[remote "fork"] ; section semicolon comment',
				'\turl = https://github.com/user/vscode.git # trailing hash comment',
				'[remote "quoted-hash"]',
				'\turl = "https://example.com/org/repo#1.git" # comment after quoted hash',
				'[remote "escaped\\"name"]',
				'\turl = "https://example.com/a\\"b\\\\c.git"',
				'[remote "empty-comment"]',
				'\turl = # only a comment',
				'\turl = https://github.com/fallback/repo.git',
			].join('\n');

			assert.deepStrictEqual(parseGitConfigRemotes(config), [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' },
				{ name: 'fork', fetchUrl: 'https://github.com/user/vscode.git' },
				{ name: 'quoted-hash', fetchUrl: 'https://example.com/org/repo#1.git' },
				{ name: 'escaped"name', fetchUrl: 'https://example.com/a"b\\c.git' },
				{ name: 'empty-comment', fetchUrl: 'https://github.com/fallback/repo.git' },
			]);
		});

		test('joins backslash-newline continuations in remote URLs without merging comments or escaped backslashes', () => {
			const config = [
				'[remote "origin"]',
				'\turl = https://github.com/microsoft/\\',
				'vscode.git',
				'[remote "quoted-crlf"]',
				'\turl = "https://github.com/microsoft/\\\r\ntypescript.git" # trailing comment \\',
				'[remote "after-comment"]',
				'\turl = https://github.com/microsoft/monaco-editor.git',
				'[remote "escaped-backslash"]',
				'\turl = "https://example.com/a\\\\"',
				'[remote "next"]',
				'\turl = https://github.com/microsoft/playwright.git',
			].join('\n');

			assert.deepStrictEqual(parseGitConfigRemotes(config), [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' },
				{ name: 'quoted-crlf', fetchUrl: 'https://github.com/microsoft/typescript.git' },
				{ name: 'after-comment', fetchUrl: 'https://github.com/microsoft/monaco-editor.git' },
				{ name: 'escaped-backslash', fetchUrl: 'https://example.com/a\\' },
				{ name: 'next', fetchUrl: 'https://github.com/microsoft/playwright.git' },
			]);
		});
	});

	suite('findGitConfig', () => {
		test('finds .git/config in a directory or ancestor directory', async () => {
			const fileService = createFileService({
				'/work/repo/.git': true,
			});

			const result = await findGitConfig(fileService, URI.file('/work/repo/packages/app'));
			assert.deepStrictEqual(result && { root: result.rootUri.path, config: result.configUri.path }, {
				root: '/work/repo',
				config: '/work/repo/.git/config',
			});
		});

		test('resolves worktree gitdir with commondir and submodule gitdir without commondir', async () => {
			const fileService = createFileService({
				'/work/wt/.git': 'gitdir: /work/main/.git/worktrees/wt\n',
				'/work/main/.git/worktrees/wt/commondir': '../..\n',
				'/work/sub/.git': 'gitdir: ../main/.git/modules/sub\n',
				'/C:/work/wt/.git': 'gitdir: C:\\work\\main\\.git\\worktrees\\wt\n',
				'/C:/work/main/.git/worktrees/wt/commondir': '../..\n',
			});

			const worktree = await findGitConfig(fileService, URI.file('/work/wt/src'));
			const submodule = await findGitConfig(fileService, URI.file('/work/sub'));
			const remoteWinWorktree = await findGitConfig(fileService, URI.parse('vscode-remote://ssh-remote+winhost/C:/work/wt/src'));
			assert.deepStrictEqual({
				worktree: worktree && { root: worktree.rootUri.path, config: worktree.configUri.path },
				submodule: submodule && { root: submodule.rootUri.path, config: submodule.configUri.path },
				remoteWinWorktree: remoteWinWorktree && { root: remoteWinWorktree.rootUri.toString(), config: remoteWinWorktree.configUri.toString() },
			}, {
				worktree: { root: '/work/wt', config: '/work/main/.git/config' },
				submodule: { root: '/work/sub', config: '/work/main/.git/modules/sub/config' },
				remoteWinWorktree: {
					root: URI.parse('vscode-remote://ssh-remote+winhost/C:/work/wt').toString(),
					config: URI.parse('vscode-remote://ssh-remote+winhost/C:/work/main/.git/config').toString(),
				},
			});
		});

		test('returns undefined for a non-repository folder or cancelled token', async () => {
			const fileService = createFileService({
				'/work/repo/.git': true,
			});
			const cts = store.add(new CancellationTokenSource());
			cts.cancel();

			assert.deepStrictEqual({
				nonRepo: await findGitConfig(fileService, URI.file('/work/plain')),
				cancelled: await findGitConfig(fileService, URI.file('/work/repo'), cts.token),
			}, {
				nonRepo: undefined,
				cancelled: undefined,
			});
		});
	});

	suite('resolveGitRepositoryRemotes', () => {
		test('uses ILocalGitService for file URIs including upstream remote', async () => {
			const rootPath = URI.file('/work/repo').fsPath;
			const calls: string[] = [];
			const localGitService = new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(_operationId: string, dirPath: string): Promise<string | undefined> {
					calls.push(`root:${dirPath}`);
					return rootPath;
				}
				override async getFetchRemotes(_operationId: string, repoPath: string): Promise<readonly ILocalGitRemote[]> {
					calls.push(`remotes:${repoPath}`);
					return [
						{ name: 'origin', fetchUrl: 'https://github.com/fork/vscode.git' },
						{ name: 'upstream', fetchUrl: 'https://github.com/microsoft/vscode.git' },
					];
				}
				override async getUpstreamRemote(_operationId: string, repoPath: string): Promise<string | undefined> {
					calls.push(`upstream:${repoPath}`);
					return 'upstream';
				}
			}();
			const fileService = upcastPartial<IFileService>({
				hasProvider: () => { throw new Error('fileService should not be called'); },
			});

			const result = await resolveGitRepositoryRemotes(URI.file('/work/repo/sub'), localGitService, fileService);
			assert.deepStrictEqual({
				calls,
				rootPath: result?.rootUri.fsPath,
				configUri: result?.configUri,
				upstreamRemote: result?.upstreamRemote,
				remotes: result?.remotes,
			}, {
				calls: [`root:${URI.file('/work/repo/sub').fsPath}`, `remotes:${rootPath}`, `upstream:${rootPath}`],
				rootPath,
				configUri: undefined,
				upstreamRemote: 'upstream',
				remotes: [
					{ name: 'origin', fetchUrl: 'https://github.com/fork/vscode.git' },
					{ name: 'upstream', fetchUrl: 'https://github.com/microsoft/vscode.git' },
				],
			});
		});

		test('skips upstream remote lookup when includeUpstreamRemote is false', async () => {
			const rootPath = URI.file('/work/repo').fsPath;
			let upstreamCalled = false;
			const localGitService = new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(): Promise<string | undefined> {
					return rootPath;
				}
				override async getFetchRemotes(): Promise<readonly ILocalGitRemote[]> {
					return [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }];
				}
				override async getUpstreamRemote(): Promise<string | undefined> {
					upstreamCalled = true;
					return 'upstream';
				}
			}();

			const readPaths: string[] = [];
			const remoteFileService = upcastPartial<IFileService>({
				hasProvider: () => true,
				stat: async (resource: URI) => {
					if (resource.path === '/remote/repo/.git') {
						return upcastPartial<IFileStatWithMetadata>({ isDirectory: true });
					}
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				},
				readFile: async (resource: URI) => {
					readPaths.push(resource.path);
					if (resource.path === '/remote/repo/.git/config') {
						return upcastPartial<IFileContent>({ value: VSBuffer.fromString('[remote "origin"]\n\turl = https://github.com/microsoft/vscode.git\n') });
					}
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				},
			});

			const local = await resolveGitRepositoryRemotes(URI.file('/work/repo'), localGitService, createFileService({}), undefined, { includeUpstreamRemote: false });
			const remote = await resolveGitRepositoryRemotes(URI.parse('vscode-remote://ssh-remote+host/remote/repo'), new NullLocalGitService(), remoteFileService, undefined, { includeUpstreamRemote: false });

			assert.deepStrictEqual({
				upstreamCalled,
				localUpstream: local?.upstreamRemote,
				remoteUpstream: remote?.upstreamRemote,
				readPaths,
			}, {
				upstreamCalled: false,
				localUpstream: undefined,
				remoteUpstream: undefined,
				readPaths: ['/remote/repo/.git/config'],
			});
		});

		test('propagates unexpected errors from ILocalGitService', async () => {
			const localGitService = new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(): Promise<string | undefined> {
					throw new Error('git executable failed');
				}
			}();

			await assert.rejects(
				resolveGitRepositoryRemotes(URI.file('/work/repo'), localGitService, createFileService({})),
				/git executable failed/,
			);
		});

		test('does not fall back to fileService when a non-null ILocalGitService reports a non-repository', async () => {
			const nonRepoLocalGit = new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(): Promise<string | undefined> {
					return undefined;
				}
			}();
			let fileServiceCalled = false;
			const fileService = upcastPartial<IFileService>({
				hasProvider: () => {
					fileServiceCalled = true;
					return true;
				},
			});

			const result = await resolveGitRepositoryRemotes(URI.file('/work/plain'), nonRepoLocalGit, fileService);
			assert.deepStrictEqual({ result, fileServiceCalled }, { result: undefined, fileServiceCalled: false });
		});

		test('falls back to .git/config for remote URIs and NullLocalGitService', async () => {
			const gitConfig = '[remote "origin"]\n\turl = https://github.com/microsoft/vscode.git\n';
			const fileService = createFileService({
				'/remote/repo/.git': true,
				'/remote/repo/.git/config': gitConfig,
				'/local/repo/.git': true,
				'/local/repo/.git/config': gitConfig,
				'/local/no-config/.git': true,
			});

			let localGitCalledForRemote = false;
			const throwingLocalGit = new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(): Promise<string | undefined> {
					localGitCalledForRemote = true;
					return undefined;
				}
			}();

			const remoteResult = await resolveGitRepositoryRemotes(
				URI.parse('vscode-remote://ssh-remote+host/remote/repo/src'),
				throwingLocalGit,
				fileService,
			);
			const nullLocalResult = await resolveGitRepositoryRemotes(
				URI.file('/local/repo'),
				new NullLocalGitService(),
				fileService,
			);
			const missingConfigResult = await resolveGitRepositoryRemotes(
				URI.file('/local/no-config'),
				new NullLocalGitService(),
				fileService,
			);
			const noProviderResult = await resolveGitRepositoryRemotes(
				URI.parse('vscode-remote://ssh-remote+host/remote/repo'),
				new NullLocalGitService(),
				createFileService({}, false),
			);

			assert.deepStrictEqual({
				localGitCalledForRemote,
				remoteResult: remoteResult && { root: remoteResult.rootUri.toString(), config: remoteResult.configUri?.toString(), upstreamRemote: remoteResult.upstreamRemote, remotes: remoteResult.remotes },
				nullLocalResult: nullLocalResult && { root: nullLocalResult.rootUri.path, config: nullLocalResult.configUri?.path, upstreamRemote: nullLocalResult.upstreamRemote, remotes: nullLocalResult.remotes },
				missingConfigResult: missingConfigResult && { root: missingConfigResult.rootUri.path, config: missingConfigResult.configUri?.path, upstreamRemote: missingConfigResult.upstreamRemote, remotes: missingConfigResult.remotes },
				noProviderResult,
			}, {
				localGitCalledForRemote: false,
				remoteResult: {
					root: 'vscode-remote://ssh-remote%2Bhost/remote/repo',
					config: 'vscode-remote://ssh-remote%2Bhost/remote/repo/.git/config',
					upstreamRemote: undefined,
					remotes: [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }],
				},
				nullLocalResult: {
					root: '/local/repo',
					config: '/local/repo/.git/config',
					upstreamRemote: undefined,
					remotes: [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }],
				},
				missingConfigResult: {
					root: '/local/no-config',
					config: '/local/no-config/.git/config',
					upstreamRemote: undefined,
					remotes: [],
				},
				noProviderResult: undefined,
			});
		});

		test('resolves upstreamRemote from HEAD and .git/config including worktrees', async () => {
			const sharedConfig = [
				'[remote "origin"]',
				'\turl = https://github.com/fork/vscode.git',
				'[remote "upstream"]',
				'\turl = https://github.com/microsoft/vscode.git',
				'[branch "main"]',
				'\tremote = upstream',
				'\tmerge = refs/heads/main',
				'[branch "local-only"]',
				'\tremote = .',
				'\tmerge = refs/heads/main',
			].join('\n');
			const fileService = createFileService({
				'/work/main/.git': true,
				'/work/main/.git/config': sharedConfig,
				'/work/main/.git/HEAD': 'ref: refs/heads/local-only\n',
				'/work/wt/.git': 'gitdir: /work/main/.git/worktrees/wt\n',
				'/work/main/.git/worktrees/wt/commondir': '../..\n',
				'/work/main/.git/worktrees/wt/HEAD': 'ref: refs/heads/main\n',
				'/work/detached/.git': true,
				'/work/detached/.git/config': sharedConfig,
				'/work/detached/.git/HEAD': '0123456789abcdef0123456789abcdef01234567\n',
			});

			const worktree = await resolveGitRepositoryRemotes(URI.parse('vscode-remote://ssh-remote+host/work/wt'), new NullLocalGitService(), fileService);
			const localTracking = await resolveGitRepositoryRemotes(URI.parse('vscode-remote://ssh-remote+host/work/main'), new NullLocalGitService(), fileService);
			const detached = await resolveGitRepositoryRemotes(URI.parse('vscode-remote://ssh-remote+host/work/detached'), new NullLocalGitService(), fileService);

			assert.deepStrictEqual({
				worktree: worktree?.upstreamRemote,
				localTracking: localTracking?.upstreamRemote,
				detached: detached?.upstreamRemote,
			}, {
				worktree: 'upstream',
				localTracking: undefined,
				detached: undefined,
			});
		});

		test('handles pre-cancelled tokens and forwards mid-flight cancellation to ILocalGitService', async () => {
			assert.strictEqual(
				await resolveGitRepositoryRemotes(URI.file('/work/repo'), new NullLocalGitService(), createFileService({}), CancellationToken.Cancelled),
				undefined,
			);

			const cts = store.add(new CancellationTokenSource());
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<string | undefined>();
			const cancelledIds: string[] = [];
			let activeOperationId: string | undefined;

			const localGitService = new class extends mock<ILocalGitService>() {
				override async getRepositoryRoot(operationId: string): Promise<string | undefined> {
					activeOperationId = operationId;
					started.complete();
					return pending.p;
				}
				override async cancel(operationId: string): Promise<void> {
					cancelledIds.push(operationId);
					pending.error(new CancellationError());
				}
			}();

			const promise = resolveGitRepositoryRemotes(URI.file('/work/repo'), localGitService, createFileService({}), cts.token);
			await started.p;
			cts.cancel();

			await assert.rejects(promise, error => error instanceof CancellationError);
			assert.deepStrictEqual(cancelledIds, [activeOperationId]);
		});
	});
});
