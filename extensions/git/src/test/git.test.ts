/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findGit, Git, GitError, GitStatusParser, parseGitCommits, parseGitFileLog, parseGitmodules, parseLsTree, parseLsFiles, parseGitRemotes, parseCoAuthors, getWorktreePathFromGitdir, stripCommitMessageComments, Repository } from '../git';
import { GitErrorCodes, RefType } from '../api/git.constants';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LogOutputChannel, window } from 'vscode';
import { getGitErrorHint, isGitHubFileSizeLimitError } from '../notification';
import { fromNow, isDescendant, pathEquals, relativePathWithNoFallback, splitInChunks } from '../util';

suite('git', () => {
	suite('isGitHubFileSizeLimitError', () => {
		test('recognizes GitHub large file rejections with or without GH001', () => {
			const errors = [
				'remote: error: Trace: abc123\r\nremote: \x1b[31merror:\x1b[0m GH001: Large files detected. You may want to try Git Large File Storage.',
				'remote: error: File my archive.zip is 125.00 MB; this exceeds GitHub\'s file size limit of 100.00 MB'
			];
			for (const error of errors) {
				assert.ok(isGitHubFileSizeLimitError(`${error}\n ! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs to origin`), error);
			}
		});

		test('ignores divergence, other hook rejections and large file warnings', () => {
			const errors = [
				' ! [rejected] main -> main (non-fast-forward)',
				'remote: error: GH006: Protected branch update failed for refs/heads/main.',
				'remote: warning: File data.bin is 60.00 MB; this is larger than GitHub\'s recommended maximum file size of 50.00 MB\n ! [rejected] main -> main (fetch first)'
			];
			for (const error of errors) {
				assert.strictEqual(isGitHubFileSizeLimitError(`${error}\nerror: failed to push some refs to origin`), false, error);
			}
		});
	});

	suite('getGitErrorHint', () => {
		test('reports the failing check even when Git options precede the commit command', () => {
			const error = { gitCommand: '-c', stdout: '', stderr: 'Passed: lint\nFailed: tests\n' };
			assert.strictEqual(getGitErrorHint('git.commit', error), 'Failed: tests');
		});

		test('prefers a colored failure over a wrapper or an earlier exit code', () => {
			const stderr = '> husky - pre-commit (exit code: 1)\nPassed: lint\n- exit code: 1\n\x1b[31mFailed: tests\x1b[0m\n';
			assert.strictEqual(getGitErrorHint('git.commit', { stderr }), 'Failed: tests');
		});

		test('finds failures between hook noise and trailing summaries', () => {
			const outputs = [
				'> husky - pre-commit\r\nSkipped: docs\r\nno files to check\r\nFailed: tests\r\n2 checks run\r\n',
				'Lint........Passed\nTests.......Failed\n- hook id: tests\n- exit code: 1\n',
				'Running checks\nerror: invalid commit message\nDone',
				'Running checks\n- exit code: 0\n- exit code: 2\nDone',
			];
			assert.deepStrictEqual(outputs.map(stderr => getGitErrorHint('git.commitStaged', { stderr })), [
				'Failed: tests', 'Tests.......Failed', 'invalid commit message', '- exit code: 2'
			]);
		});

		test('keeps the existing hint for unrelated commands and other Git errors', () => {
			const error = { stderr: 'cannot update refs\nFailed: tests\n' };
			assert.deepStrictEqual([
				getGitErrorHint('git.push', error),
				getGitErrorHint('git.commitMessageAccept', error),
				getGitErrorHint('git.commit', { stderr: 'gpg: signing failed: No secret key\nfatal: failed to write commit object\n' }),
			], ['cannot update refs', 'cannot update refs', 'gpg: signing failed: No secret key']);
		});

		test('preserves the fallback for unrecognized hook output, stdout and empty hints', () => {
			assert.deepStrictEqual([
				getGitErrorHint('git.commit', { stderr: '> husky - pre-commit (exit code: 1)\nCheck the logs\n0 failed\n' }),
				getGitErrorHint('git.commit', { stdout: 'First line\nLast line\n' }),
				getGitErrorHint('git.commit', { stdout: 'Details', stderr: 'error: cannot update index\nLast diagnostic\n' }),
				getGitErrorHint('git.commit', { stderr: '> husky - pre-commit\n' }),
			], ['Check the logs', 'Last line', 'Last diagnostic', undefined]);
		});
	});

	suite('Git process input', () => {
		let git: Git;
		let logger: LogOutputChannel;

		suiteSetup(async () => {
			logger = window.createOutputChannel('git process input test', { log: true });
			const foundGit = await findGit(['git'], () => true, logger);
			git = new Git({ gitPath: foundGit.path, userAgent: 'git-process-input-test', version: foundGit.version });
		});

		suiteTeardown(() => {
			logger?.dispose();
		});

		test('clone treats the repository and derived destination as positional arguments', async () => {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-clone-'));
			try {
				await git.exec(directory, ['init', '--bare', './--example.git']);
				await git.clone('--example.git', { parentPath: directory, recursive: true, progress: { report: () => { } } });

				const origin = await git.exec(path.join(directory, '--example'), ['config', '--get', 'remote.origin.url']);
				assert.strictEqual(path.basename(origin.stdout.trim()), '--example.git');
			} finally {
				await fs.promises.rm(directory, { recursive: true, force: true });
			}
		});

		test('does not raise an uncaught error when git exits before reading its input', async () => {
			// The input exceeds the pipe buffer, so the write fails with EPIPE once git exits.
			const result = await git.exec2(['--version'], { input: 'x'.repeat(8 * 1024 * 1024) });
			assert.match(result.stdout, /^git version /);
		});

		test('clones a local path with spaces and preserves a literal %20 in the folder name', async () => {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-clone-'));
			try {
				const source = path.join(directory, 'Application Support', 'repo%20name');
				await fs.promises.mkdir(source, { recursive: true });
				await git.init(source);

				const clone = await git.clone(source, { parentPath: directory, progress: { report: () => { } } });
				assert.strictEqual(path.basename(await git.getRepositoryRoot(clone)), 'repo%20name');
			} finally {
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		});

		test('ignores an inherited GIT_INDEX_FILE but honors explicitly provided ones', async () => {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-index-file-'));
			// Environment variable names are case-insensitive on Windows, so use a different casing there.
			const inheritedKey = process.platform === 'win32' ? 'git_index_file' : 'GIT_INDEX_FILE';
			const originalValue = process.env[inheritedKey];
			try {
				await git.init(directory, { defaultBranch: 'main' });
				await git.exec(directory, ['config', 'user.name', 'Index Tester']);
				await git.exec(directory, ['config', 'user.email', 'index@example.com']);
				await git.exec(directory, ['config', 'commit.gpgsign', 'false']);
				for (const file of ['a.txt', 'b.txt', 'c.txt']) {
					await fs.promises.writeFile(path.join(directory, file), `${file}\n`);
				}
				await git.exec(directory, ['add', 'a.txt']);
				await git.exec(directory, ['commit', '-m', 'initial']);

				const constructorIndex = path.join(directory, '.git', 'constructor-index');
				const perCallIndex = path.join(directory, '.git', 'per-call-index');
				await git.exec(directory, ['add', 'c.txt'], { env: { GIT_INDEX_FILE: constructorIndex } });
				await git.exec(directory, ['add', 'b.txt'], { env: { GIT_INDEX_FILE: perCallIndex } });
				const constructorGit = new Git({ gitPath: git.path, userAgent: git.userAgent, version: git.version, env: { GIT_INDEX_FILE: constructorIndex } });

				// Simulate VS Code being launched by git, which exports a temporary index file.
				const inheritedIndex = path.join(directory, '.git', 'next-index-1234.lock');
				process.env[inheritedKey] = inheritedIndex;

				const lsFiles = async (target: Git, env?: { [key: string]: string }) => (await target.exec(directory, ['ls-files'], { env })).stdout.trim().split('\n').filter(Boolean);
				assert.deepStrictEqual({
					inherited: await lsFiles(git),
					constructor: await lsFiles(constructorGit),
					perCall: await lsFiles(constructorGit, { GIT_INDEX_FILE: perCallIndex }),
					parentEnv: process.env[inheritedKey]
				}, {
					inherited: ['a.txt'],
					constructor: ['c.txt'],
					perCall: ['b.txt'],
					parentEnv: inheritedIndex
				});
			} finally {
				if (originalValue === undefined) {
					delete process.env[inheritedKey];
				} else {
					process.env[inheritedKey] = originalValue;
				}
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		});

		async function withStashRepository(run: (repository: Repository) => Promise<void>): Promise<void> {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-stash-'));
			try {
				await git.init(directory, { defaultBranch: 'main' });
				await git.exec(directory, ['config', 'user.name', 'Stash Tester']);
				await git.exec(directory, ['config', 'user.email', 'stash@example.com']);
				await git.exec(directory, ['config', 'commit.gpgsign', 'false']);
				await git.exec(directory, ['commit', '--allow-empty', '-m', 'initial']);
				await fs.promises.writeFile(path.join(directory, 'file.txt'), 'sample\n');
				await git.exec(directory, ['add', 'file.txt']);
				const dotGit = await git.getRepositoryDotGit(directory);
				await run(git.open(directory, undefined, dotGit, logger));
			} finally {
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		}

		async function withCommitErrorRepository(env: { [key: string]: string }, run: (repository: Repository) => Promise<void>, hookScript = '#!/bin/sh\necho HOOK_FAILED >&2\nexit 1\n'): Promise<void> {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-commit-error-'));
			const hookDirectory = path.join(directory, 'hooks');
			const hook = path.join(hookDirectory, 'pre-commit');
			const gitConfig = path.join(directory, 'empty.gitconfig');
			const fullEnv = {
				GIT_CONFIG_GLOBAL: gitConfig,
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_CONFIG_COUNT: '0',
				...env
			};
			const commitGit = new Git({ gitPath: git.path, userAgent: 'git-commit-error-test', version: git.version, env: fullEnv });
			const identityKeys = new Set(['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']);
			const savedEnv = new Map<string, string>();
			for (const key of Object.keys(process.env)) {
				if (identityKeys.has(key.toUpperCase()) && process.env[key] !== undefined) {
					savedEnv.set(key, process.env[key]!);
					delete process.env[key];
				}
			}

			try {
				await fs.promises.mkdir(hookDirectory);
				await fs.promises.writeFile(gitConfig, '');
				await fs.promises.writeFile(hook, hookScript);
				await fs.promises.chmod(hook, 0o755);
				await commitGit.init(directory, { defaultBranch: 'main' });
				await commitGit.exec(directory, ['config', 'core.hooksPath', hookDirectory]);
				await fs.promises.writeFile(path.join(directory, 'file.txt'), 'change\n');
				await commitGit.exec(directory, ['add', 'file.txt']);

				const dotGit = await commitGit.getRepositoryDotGit(directory);
				await run(commitGit.open(directory, undefined, dotGit, logger));
			} finally {
				for (const [key, value] of savedEnv) {
					process.env[key] = value;
				}
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		}

		const environmentIdentity = {
			GIT_AUTHOR_NAME: 'Test User',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'Test User',
			GIT_COMMITTER_EMAIL: 'test@example.com'
		};

		test('commit keeps hook failures when the identity comes from environment variables', async () => {
			await withCommitErrorRepository(environmentIdentity, async repository => {
				await assert.rejects(
					() => repository.commit('test', { requireUserConfig: false }),
					(err: unknown) => {
						assert.ok(err instanceof GitError);
						assert.notStrictEqual(err.gitErrorCode, GitErrorCodes.NoUserNameConfigured);
						assert.strictEqual(err.gitErrorCode, undefined);
						assert.match(err.stderr ?? '', /HOOK_FAILED/);
						return true;
					}
				);
			});
		});

		test('commit keeps hook output that resembles an identity error', async () => {
			await withCommitErrorRepository(environmentIdentity, async repository => {
				await assert.rejects(
					() => repository.commit('test', { requireUserConfig: false }),
					(err: unknown) => {
						assert.ok(err instanceof GitError);
						assert.strictEqual(err.gitErrorCode, undefined);
						assert.match(err.stderr ?? '', /Please tell me who you are/);
						assert.match(err.stderr ?? '', /HOOK_FAILED/);
						return true;
					}
				);
			}, '#!/bin/sh\necho "Please tell me who you are" >&2\necho HOOK_FAILED >&2\nexit 1\n');
		});

		test('commit reports a missing identity when Git cannot determine one', async () => {
			await withCommitErrorRepository({}, async repository => {
				await assert.rejects(
					() => repository.commit('test', { requireUserConfig: true }),
					(err: unknown) => {
						assert.ok(err instanceof GitError);
						assert.strictEqual(err.gitErrorCode, GitErrorCodes.NoUserNameConfigured);
						return true;
					}
				);
			});
		});

		test('commit reports a missing identity for an empty name', async () => {
			await withCommitErrorRepository({
				...environmentIdentity,
				GIT_AUTHOR_NAME: ''
			}, async repository => {
				await assert.rejects(
					() => repository.commit('test', { requireUserConfig: true }),
					(err: unknown) => {
						assert.ok(err instanceof GitError);
						assert.strictEqual(err.gitErrorCode, GitErrorCodes.NoUserNameConfigured);
						return true;
					}
				);
			});
		});

		test('reads stash messages as UTF-8 when i18n.logOutputEncoding is set', async () => {
			await withStashRepository(async repository => {
				await repository.exec(['config', 'i18n.logOutputEncoding', 'EUC-JP']);
				await repository.exec(['stash', 'push', '-m', 'テスト stash']);

				const stashes = await repository.getStashes();
				assert.deepStrictEqual(stashes.map(stash => stash.description), ['テスト stash']);
			});
		});

		test('lists stashes stored without a branch prefix alongside regular stashes', async () => {
			await withStashRepository(async repository => {
				const { stdout } = await repository.exec(['stash', 'create']);
				await repository.exec(['stash', 'store', '-m', 'autostash', stdout.trim()]);
				await repository.exec(['stash', 'push', '-m', 'regular stash']);

				const stashes = await repository.getStashes();
				assert.deepStrictEqual(stashes.map(({ index, branchName, description }) => ({ index, branchName, description })), [
					{ index: 0, branchName: 'main', description: 'regular stash' },
					{ index: 1, branchName: undefined, description: 'autostash' }
				]);
			});
		});

		test('stages and unstages a file whose name contains glob characters without matching other files', async () => {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-pathspec-'));
			try {
				await git.init(directory, { defaultBranch: 'main' });
				await git.exec(directory, ['config', 'user.name', 'Pathspec Tester']);
				await git.exec(directory, ['config', 'user.email', 'pathspec@example.com']);
				await git.exec(directory, ['config', 'commit.gpgsign', 'false']);
				// As a glob, `[target].md` also matches `t.md`. Unlike `*`, brackets are valid in file names on Windows.
				await fs.promises.writeFile(path.join(directory, 't.md'), 'one\n');
				await fs.promises.writeFile(path.join(directory, '[target].md'), 'one\n');
				await git.exec(directory, ['add', '--', 't.md', ':(literal)[target].md']);
				await git.exec(directory, ['commit', '-m', 'initial']);
				await fs.promises.writeFile(path.join(directory, 't.md'), 'two\n');
				await fs.promises.writeFile(path.join(directory, '[target].md'), 'two\n');

				const dotGit = await git.getRepositoryDotGit(directory);
				const repository = git.open(directory, undefined, dotGit, logger);
				const getStaged = async () => (await git.exec(directory, ['diff', '--cached', '--name-only'])).stdout.trim().split('\n').filter(Boolean);
				const globFile = path.join(directory, '[target].md');

				await repository.add([globFile], { update: true });
				const stagedAfterAdd = await getStaged();

				await repository.add([path.join(directory, 't.md')], { update: true });
				await repository.revert('HEAD', [globFile]);
				const stagedAfterRevert = await getStaged();

				await repository.add([globFile], { update: true });
				await repository.restore([globFile], { staged: true });
				const stagedAfterRestore = await getStaged();

				assert.deepStrictEqual({ stagedAfterAdd, stagedAfterRevert, stagedAfterRestore }, {
					stagedAfterAdd: ['[target].md'],
					stagedAfterRevert: ['t.md'],
					stagedAfterRestore: ['t.md']
				});
			} finally {
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		});

		test('cleans only the selected untracked file when its name contains glob characters', async () => {
			const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-clean-'));
			try {
				await git.init(directory, { defaultBranch: 'main' });
				const folder = path.join(directory, 'folder with spaces');
				await fs.promises.mkdir(folder);
				// Windows disallows `*` in file names, but `[target].md` also matches `t.md`.
				const globFile = path.join(folder, process.platform === 'win32' ? '[target].md' : '*');
				await fs.promises.writeFile(globFile, 'discard\n');
				await fs.promises.writeFile(path.join(folder, 't.md'), 'keep\n');

				const dotGit = await git.getRepositoryDotGit(directory);
				const repository = git.open(directory, undefined, dotGit, logger);
				await repository.clean([globFile]);

				assert.deepStrictEqual(await fs.promises.readdir(folder), ['t.md']);
			} finally {
				await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		});
	});

	suite('GitStatusParser', () => {
		test('empty parser', () => {
			const parser = new GitStatusParser();
			assert.deepStrictEqual(parser.status, []);
		});

		test('empty parser 2', () => {
			const parser = new GitStatusParser();
			parser.update('');
			assert.deepStrictEqual(parser.status, []);
		});

		test('simple', () => {
			const parser = new GitStatusParser();
			parser.update('?? file.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('simple 2', () => {
			const parser = new GitStatusParser();
			parser.update('?? file.txt\0');
			parser.update('?? file2.txt\0');
			parser.update('?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('empty lines', () => {
			const parser = new GitStatusParser();
			parser.update('');
			parser.update('?? file.txt\0');
			parser.update('');
			parser.update('');
			parser.update('?? file2.txt\0');
			parser.update('');
			parser.update('?? file3.txt\0');
			parser.update('');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('combined', () => {
			const parser = new GitStatusParser();
			parser.update('?? file.txt\0?? file2.txt\0?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('split 1', () => {
			const parser = new GitStatusParser();
			parser.update('?? file.txt\0?? file2');
			parser.update('.txt\0?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('split 2', () => {
			const parser = new GitStatusParser();
			parser.update('?? file.txt');
			parser.update('\0?? file2.txt\0?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('split 3', () => {
			const parser = new GitStatusParser();
			parser.update('?? file.txt\0?? file2.txt\0?? file3.txt');
			parser.update('\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('rename', () => {
			const parser = new GitStatusParser();
			parser.update('R  newfile.txt\0file.txt\0?? file2.txt\0?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: 'newfile.txt', x: 'R', y: ' ' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('rename split', () => {
			const parser = new GitStatusParser();
			parser.update('R  newfile.txt\0fil');
			parser.update('e.txt\0?? file2.txt\0?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file.txt', rename: 'newfile.txt', x: 'R', y: ' ' },
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});

		test('rename split 3', () => {
			const parser = new GitStatusParser();
			parser.update('?? file2.txt\0R  new');
			parser.update('file.txt\0fil');
			parser.update('e.txt\0?? file3.txt\0');
			assert.deepStrictEqual(parser.status, [
				{ path: 'file2.txt', rename: undefined, x: '?', y: '?' },
				{ path: 'file.txt', rename: 'newfile.txt', x: 'R', y: ' ' },
				{ path: 'file3.txt', rename: undefined, x: '?', y: '?' }
			]);
		});
	});

	suite('parseGitmodules', () => {
		test('empty', () => {
			assert.deepStrictEqual(parseGitmodules(''), []);
		});

		test('sample', () => {
			const sample = `[submodule "deps/spdlog"]
	path = deps/spdlog
	url = https://github.com/gabime/spdlog.git
`;

			assert.deepStrictEqual(parseGitmodules(sample), [
				{ name: 'deps/spdlog', path: 'deps/spdlog', url: 'https://github.com/gabime/spdlog.git' }
			]);
		});

		test('big', () => {
			const sample = `[submodule "deps/spdlog"]
	path = deps/spdlog
	url = https://github.com/gabime/spdlog.git
[submodule "deps/spdlog2"]
	path = deps/spdlog2
	url = https://github.com/gabime/spdlog.git
[submodule "deps/spdlog3"]
	path = deps/spdlog3
	url = https://github.com/gabime/spdlog.git
[submodule "deps/spdlog4"]
	path = deps/spdlog4
	url = https://github.com/gabime/spdlog4.git
`;

			assert.deepStrictEqual(parseGitmodules(sample), [
				{ name: 'deps/spdlog', path: 'deps/spdlog', url: 'https://github.com/gabime/spdlog.git' },
				{ name: 'deps/spdlog2', path: 'deps/spdlog2', url: 'https://github.com/gabime/spdlog.git' },
				{ name: 'deps/spdlog3', path: 'deps/spdlog3', url: 'https://github.com/gabime/spdlog.git' },
				{ name: 'deps/spdlog4', path: 'deps/spdlog4', url: 'https://github.com/gabime/spdlog4.git' }
			]);
		});

		test('whitespace #74844', () => {
			const sample = `[submodule "deps/spdlog"]
	path = deps/spdlog
	url  = https://github.com/gabime/spdlog.git
`;

			assert.deepStrictEqual(parseGitmodules(sample), [
				{ name: 'deps/spdlog', path: 'deps/spdlog', url: 'https://github.com/gabime/spdlog.git' }
			]);
		});

		test('whitespace again #108371', () => {
			const sample = `[submodule "deps/spdlog"]
	path= deps/spdlog
	url=https://github.com/gabime/spdlog.git
`;

			assert.deepStrictEqual(parseGitmodules(sample), [
				{ name: 'deps/spdlog', path: 'deps/spdlog', url: 'https://github.com/gabime/spdlog.git' }
			]);
		});
	});

	suite('parseGitRemotes', () => {
		test('empty', () => {
			assert.deepStrictEqual(parseGitRemotes(''), []);
		});

		test('single remote', () => {
			const sample = `[remote "origin"]
	url = https://github.com/microsoft/vscode.git
	fetch = +refs/heads/*:refs/remotes/origin/*
`;

			assert.deepStrictEqual(parseGitRemotes(sample), [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git', pushUrl: 'https://github.com/microsoft/vscode.git', isReadOnly: false }
			]);
		});

		test('single remote (multiple urls)', () => {
			const sample = `[remote "origin"]
	url = https://github.com/microsoft/vscode.git
	url = https://github.com/microsoft/vscode2.git
	fetch = +refs/heads/*:refs/remotes/origin/*
`;

			assert.deepStrictEqual(parseGitRemotes(sample), [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git', pushUrl: 'https://github.com/microsoft/vscode.git', isReadOnly: false }
			]);
		});

		test('multiple remotes', () => {
			const sample = `[remote "origin"]
	url = https://github.com/microsoft/vscode.git
	pushurl = https://github.com/microsoft/vscode1.git
	fetch = +refs/heads/*:refs/remotes/origin/*
[remote "remote2"]
	url = https://github.com/microsoft/vscode2.git
	fetch = +refs/heads/*:refs/remotes/origin/*
`;

			assert.deepStrictEqual(parseGitRemotes(sample), [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git', pushUrl: 'https://github.com/microsoft/vscode1.git', isReadOnly: false },
				{ name: 'remote2', fetchUrl: 'https://github.com/microsoft/vscode2.git', pushUrl: 'https://github.com/microsoft/vscode2.git', isReadOnly: false }
			]);
		});

		test('remotes (white space)', () => {
			const sample = ` [remote "origin"]
	url  =  https://github.com/microsoft/vscode.git
	pushurl=https://github.com/microsoft/vscode1.git
	fetch = +refs/heads/*:refs/remotes/origin/*
[ remote"remote2"]
	url = https://github.com/microsoft/vscode2.git
	fetch = +refs/heads/*:refs/remotes/origin/*
`;

			assert.deepStrictEqual(parseGitRemotes(sample), [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git', pushUrl: 'https://github.com/microsoft/vscode1.git', isReadOnly: false },
				{ name: 'remote2', fetchUrl: 'https://github.com/microsoft/vscode2.git', pushUrl: 'https://github.com/microsoft/vscode2.git', isReadOnly: false }
			]);
		});

		test('remotes (invalid section)', () => {
			const sample = `[remote "origin"
	url = https://github.com/microsoft/vscode.git
	pushurl = https://github.com/microsoft/vscode1.git
	fetch = +refs/heads/*:refs/remotes/origin/*
`;

			assert.deepStrictEqual(parseGitRemotes(sample), []);
		});
	});

	suite('parseGitCommit', () => {
		test('single parent commit', function () {
			const GIT_OUTPUT_SINGLE_PARENT =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554\n' +
				'main,branch\n' +
				'This is a commit message.\x00';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_SINGLE_PARENT), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385554'],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main', 'branch'],
				shortStat: undefined,
				coAuthors: []
			}]);
		});

		test('multiple parent commits', function () {
			const GIT_OUTPUT_MULTIPLE_PARENTS =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554 df27d8c75b129ab9b178b386077da2822101b217\n' +
				'main\n' +
				'This is a commit message.\x00';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_MULTIPLE_PARENTS), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385554', 'df27d8c75b129ab9b178b386077da2822101b217'],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main'],
				shortStat: undefined,
				coAuthors: []
			}]);
		});

		test('no parent commits', function () {
			const GIT_OUTPUT_NO_PARENTS =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'\n' +
				'main\n' +
				'This is a commit message.\x00';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_NO_PARENTS), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: [],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main'],
				shortStat: undefined,
				coAuthors: []
			}]);
		});

		test('commit with shortstat', function () {
			const GIT_OUTPUT_SINGLE_PARENT =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554\n' +
				'main,branch\n' +
				'This is a commit message.\x00\n' +
				' 1 file changed, 2 insertions(+), 3 deletion(-)';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_SINGLE_PARENT), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385554'],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main', 'branch'],
				shortStat: {
					deletions: 3,
					files: 1,
					insertions: 2
				},
				coAuthors: []
			}]);
		});

		test('commit with shortstat (no insertions)', function () {
			const GIT_OUTPUT_SINGLE_PARENT =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554\n' +
				'main,branch\n' +
				'This is a commit message.\x00\n' +
				' 1 file changed, 3 deletion(-)';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_SINGLE_PARENT), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385554'],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main', 'branch'],
				shortStat: {
					deletions: 3,
					files: 1,
					insertions: 0
				},
				coAuthors: []
			}]);
		});

		test('commit with shortstat (no deletions)', function () {
			const GIT_OUTPUT_SINGLE_PARENT =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554\n' +
				'main,branch\n' +
				'This is a commit message.\x00\n' +
				' 1 file changed, 2 insertions(+)';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_SINGLE_PARENT), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385554'],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main', 'branch'],
				shortStat: {
					deletions: 0,
					files: 1,
					insertions: 2
				},
				coAuthors: []
			}]);
		});

		test('commit list', function () {
			const GIT_OUTPUT_SINGLE_PARENT =
				'52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554\n' +
				'main,branch\n' +
				'This is a commit message.\x00\n' +
				'52c293a05038d865604c2284aa8698bd087915a2\n' +
				'Jane Doe\n' +
				'jane.doe@mail.com\n' +
				'1580811032\n' +
				'1580811033\n' +
				'8e5a374372b8393906c7e380dbb09349c5385555\n' +
				'main,branch\n' +
				'This is another commit message.\x00';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_SINGLE_PARENT), [
				{
					hash: '52c293a05038d865604c2284aa8698bd087915a1',
					message: 'This is a commit message.',
					parents: ['8e5a374372b8393906c7e380dbb09349c5385554'],
					authorDate: new Date(1580811030000),
					authorName: 'John Doe',
					authorEmail: 'john.doe@mail.com',
					commitDate: new Date(1580811031000),
					refNames: ['main', 'branch'],
					shortStat: undefined,
					coAuthors: []
				},
				{
					hash: '52c293a05038d865604c2284aa8698bd087915a2',
					message: 'This is another commit message.',
					parents: ['8e5a374372b8393906c7e380dbb09349c5385555'],
					authorDate: new Date(1580811032000),
					authorName: 'Jane Doe',
					authorEmail: 'jane.doe@mail.com',
					commitDate: new Date(1580811033000),
					refNames: ['main', 'branch'],
					shortStat: undefined,
					coAuthors: []
				},
			]);
		});

		test('commit list with shortstat', function () {
			const GIT_OUTPUT_SINGLE_PARENT = '52c293a05038d865604c2284aa8698bd087915a1\n' +
				'John Doe\n' +
				'john.doe@mail.com\n' +
				'1580811030\n' +
				'1580811031\n' +
				'8e5a374372b8393906c7e380dbb09349c5385554\n' +
				'main,branch\n' +
				'This is a commit message.\x00\n' +
				' 5 file changed, 12 insertions(+), 13 deletion(-)\n' +
				'52c293a05038d865604c2284aa8698bd087915a2\n' +
				'Jane Doe\n' +
				'jane.doe@mail.com\n' +
				'1580811032\n' +
				'1580811033\n' +
				'8e5a374372b8393906c7e380dbb09349c5385555\n' +
				'main,branch\n' +
				'This is another commit message.\x00\n' +
				' 6 file changed, 22 insertions(+), 23 deletion(-)';

			assert.deepStrictEqual(parseGitCommits(GIT_OUTPUT_SINGLE_PARENT), [{
				hash: '52c293a05038d865604c2284aa8698bd087915a1',
				message: 'This is a commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385554'],
				authorDate: new Date(1580811030000),
				authorName: 'John Doe',
				authorEmail: 'john.doe@mail.com',
				commitDate: new Date(1580811031000),
				refNames: ['main', 'branch'],
				shortStat: {
					deletions: 13,
					files: 5,
					insertions: 12
				},
				coAuthors: []
			},
			{
				hash: '52c293a05038d865604c2284aa8698bd087915a2',
				message: 'This is another commit message.',
				parents: ['8e5a374372b8393906c7e380dbb09349c5385555'],
				authorDate: new Date(1580811032000),
				authorName: 'Jane Doe',
				authorEmail: 'jane.doe@mail.com',
				commitDate: new Date(1580811033000),
				refNames: ['main', 'branch'],
				shortStat: {
					deletions: 23,
					files: 6,
					insertions: 22
				},
				coAuthors: []
			}]);
		});
	});

	suite('parseGitFileLog', () => {
		const header = (hash: string, date: number, parent: string, refNames: string, message: string) =>
			`${hash}\nJohn Doe\njohn@doe.com\n${date}\n${date}\n${parent}\n${refNames}\n${message}\n\x00\n`;
		const commits = [
			header('3d54fbf697580e1c5984306761039cf7e39d5e10', 1767398400, 'd0eecfaa720105f947e2d1aa2754bb2142e391bc', 'HEAD -> main', 'Make binary'),
			header('d0eecfaa720105f947e2d1aa2754bb2142e391bc', 1767312000, '428a48b6308ea84d416f21edd625c1729df96e3b', '', 'Rename file'),
			header('428a48b6308ea84d416f21edd625c1729df96e3b', 1767225600, '', '', 'Add file'),
		];
		const shortStats = [
			' 1 file changed, 0 insertions(+), 0 deletions(-)\n',
			' 1 file changed, 0 insertions(+), 0 deletions(-)\n',
			' 1 file changed, 1 insertion(+)\n',
		];

		test('resolves the path of a followed file at each commit', () => {
			// `git log --format=... -z --shortstat --numstat --follow -- new.txt` for a binary change, a rename and an add
			const numStats = ['-\t-\tnew.txt\x00', '0\t0\t\x00old name.txt\x00new.txt\x00', '1\t0\told name.txt\x00'];
			const output = commits.map((commit, index) => commit + numStats[index] + shortStats[index]).join('');
			const withoutNumStats = commits.map((commit, index) => commit + shortStats[index]).join('');

			assert.deepStrictEqual(
				parseGitFileLog(output),
				parseGitCommits(withoutNumStats).map((commit, index) => ({ ...commit, filePath: ['new.txt', 'new.txt', 'old name.txt'][index] }))
			);
		});

		test('leaves the path unset for commits without changes to the file', () => {
			const output = commits[0] + shortStats[0] + commits[1] + '0\t0\tnew.txt\x00' + shortStats[1];
			assert.deepStrictEqual(parseGitFileLog(output).map(commit => commit.filePath), [undefined, 'new.txt']);
		});
	});

	suite('SHA-256 object IDs', () => {
		// Output of git in a SHA-256 repository with two commits, an annotated tag and a stash
		const head = '97c133cfdfb53abc791d4c5c2186bce8b51c7b9f1b63acc2d6c1a1544589175d';
		const root = '979d257866c87f0356f20aa79fdc44f9c1867f22dafdc59c406b039d2f4e0aa9';
		const tagObject = '77c541ac584bfdabd8fe4fdd62df1ba822b8dfee903c33aa307fa7bce52019e1';
		const stash = 'c8fdc398daf18798c276b85b19cacacf2b776fb6fe506076ddd9d15a3d0d824a';
		const stashIndex = '71a02ddd04b06f248f71e0b0de22c698aba5977de67c5e55ce222056ed450ffc';

		const commit = (hash: string, date: number, parents: string, refNames: string, message: string) =>
			`${hash}\nJohn Doe\njohn@doe.com\n${date}\n${date}\n${parents}\n${refNames}\n${message}\n\x00`;
		const headCommit = commit(head, 1767312000, root, 'HEAD -> main, tag: v1', 'Change file');
		const rootCommit = commit(root, 1767225600, '', '', 'Add file');

		let git: Git;
		let logger: LogOutputChannel;

		suiteSetup(() => {
			logger = window.createOutputChannel('git SHA-256 object IDs test', { log: true });
			git = new Git({ gitPath: 'git', userAgent: 'git-sha256-object-ids-test', version: '2.54.0' });
		});

		suiteTeardown(() => {
			logger?.dispose();
		});

		function repositoryWithOutput(stdout: string): Repository {
			const repository = new Repository(git, '', undefined, { path: '', isBare: false }, logger);
			repository.exec = async () => ({ stdout, stderr: '', exitCode: 0 });
			return repository;
		}

		test('parses commits', () => {
			assert.deepStrictEqual(parseGitCommits(headCommit + rootCommit).map(c => ({ hash: c.hash, parents: c.parents })), [
				{ hash: head, parents: [root] },
				{ hash: root, parents: [] }
			]);
		});

		test('parses the file log', () => {
			const output = headCommit + '\n1\t0\tf.txt\x00' + rootCommit + '\n1\t0\tf.txt\x00';
			assert.deepStrictEqual(parseGitFileLog(output).map(c => ({ hash: c.hash, filePath: c.filePath })), [
				{ hash: head, filePath: 'f.txt' },
				{ hash: root, filePath: 'f.txt' }
			]);
		});

		test('parses refs', async () => {
			const repository = repositoryWithOutput(`refs/heads/main\0${head}\0\nrefs/stash\0${stash}\0\nrefs/tags/v1\0${tagObject}\0${head}\n`);
			assert.deepStrictEqual((await repository.getRefs({})).map(ref => ({ name: ref.name, commit: ref.commit, type: ref.type })), [
				{ name: 'main', commit: head, type: RefType.Head },
				{ name: 'v1', commit: head, type: RefType.Tag }
			]);
		});

		test('parses stashes', async () => {
			const repository = repositoryWithOutput(`${stash}\n${head} ${stashIndex}\nstash@{0}\nWIP on main: 97c133c Change file\n1767312000\n1767312000\x00`);
			assert.deepStrictEqual((await repository.getStashes()).map(s => ({ hash: s.hash, parents: s.parents })), [
				{ hash: stash, parents: [head, stashIndex] }
			]);
		});

		test('parses blame information', async () => {
			const repository = repositoryWithOutput([
				`${head} 2 2 1`, 'author John Doe', 'author-mail <john@doe.com>', 'author-time 1767312000', 'committer-time 1767398400', 'summary Change file', `previous ${root} f.txt`, 'filename f.txt',
				`${root} 1 1 1`, 'author John Doe', 'author-mail <john@doe.com>', 'author-time 1767225600', 'summary Add file', 'filename f.txt'
			].join('\n'));
			assert.deepStrictEqual((await repository.blame2('f.txt'))?.map(({ hash, authorDate, committerDate, ranges }) => ({ hash, authorDate, committerDate, ranges })), [
				{ hash: head, authorDate: 1767312000000, committerDate: 1767398400000, ranges: [{ startLineNumber: 2, endLineNumber: 2 }] },
				{ hash: root, authorDate: 1767225600000, committerDate: undefined, ranges: [{ startLineNumber: 1, endLineNumber: 1 }] }
			]);
		});
	});

	suite('parseLsTree', function () {
		test('sample', function () {
			const input = `040000 tree 0274a81f8ee9ca3669295dc40f510bd2021d0043       -	.vscode
100644 blob 1d487c1817262e4f20efbfa1d04c18f51b0046f6  491570	Screen Shot 2018-06-01 at 14.48.05.png
100644 blob 686c16e4f019b734655a2576ce8b98749a9ffdb9  764420	Screen Shot 2018-06-07 at 20.04.59.png
100644 blob 257cc5642cb1a054f08cc83f2d943e56fd3ebe99       4	boom.txt
100644 blob 86dc360dd25f13fa50ffdc8259e9653921f4f2b7      11	boomcaboom.txt
100644 blob a68b14060589b16d7ac75f67b905c918c03c06eb      24	file.js
100644 blob f7bcfb05af46850d780f88c069edcd57481d822d     201	file.md
100644 blob ab8b86114a051f6490f1ec5e3141b9a632fb46b5       8	hello.js
100644 blob 257cc5642cb1a054f08cc83f2d943e56fd3ebe99       4	what.js
100644 blob be859e3f412fa86513cd8bebe8189d1ea1a3e46d      24	what.txt
100644 blob 56ec42c9dc6fcf4534788f0fe34b36e09f37d085  261186	what.txt2`;

			const output = parseLsTree(input);

			assert.deepStrictEqual(output, [
				{ mode: '040000', type: 'tree', object: '0274a81f8ee9ca3669295dc40f510bd2021d0043', size: '-', file: '.vscode' },
				{ mode: '100644', type: 'blob', object: '1d487c1817262e4f20efbfa1d04c18f51b0046f6', size: '491570', file: 'Screen Shot 2018-06-01 at 14.48.05.png' },
				{ mode: '100644', type: 'blob', object: '686c16e4f019b734655a2576ce8b98749a9ffdb9', size: '764420', file: 'Screen Shot 2018-06-07 at 20.04.59.png' },
				{ mode: '100644', type: 'blob', object: '257cc5642cb1a054f08cc83f2d943e56fd3ebe99', size: '4', file: 'boom.txt' },
				{ mode: '100644', type: 'blob', object: '86dc360dd25f13fa50ffdc8259e9653921f4f2b7', size: '11', file: 'boomcaboom.txt' },
				{ mode: '100644', type: 'blob', object: 'a68b14060589b16d7ac75f67b905c918c03c06eb', size: '24', file: 'file.js' },
				{ mode: '100644', type: 'blob', object: 'f7bcfb05af46850d780f88c069edcd57481d822d', size: '201', file: 'file.md' },
				{ mode: '100644', type: 'blob', object: 'ab8b86114a051f6490f1ec5e3141b9a632fb46b5', size: '8', file: 'hello.js' },
				{ mode: '100644', type: 'blob', object: '257cc5642cb1a054f08cc83f2d943e56fd3ebe99', size: '4', file: 'what.js' },
				{ mode: '100644', type: 'blob', object: 'be859e3f412fa86513cd8bebe8189d1ea1a3e46d', size: '24', file: 'what.txt' },
				{ mode: '100644', type: 'blob', object: '56ec42c9dc6fcf4534788f0fe34b36e09f37d085', size: '261186', file: 'what.txt2' }
			]);
		});
	});

	suite('parseLsFiles', function () {
		test('sample', function () {
			const input = `100644 7a73a41bfdf76d6f793007240d80983a52f15f97 0	.vscode/settings.json
100644 1d487c1817262e4f20efbfa1d04c18f51b0046f6 0	Screen Shot 2018-06-01 at 14.48.05.png
100644 686c16e4f019b734655a2576ce8b98749a9ffdb9 0	Screen Shot 2018-06-07 at 20.04.59.png
100644 257cc5642cb1a054f08cc83f2d943e56fd3ebe99 0	boom.txt
100644 86dc360dd25f13fa50ffdc8259e9653921f4f2b7 0	boomcaboom.txt
100644 a68b14060589b16d7ac75f67b905c918c03c06eb 0	file.js
100644 f7bcfb05af46850d780f88c069edcd57481d822d 0	file.md
100644 ab8b86114a051f6490f1ec5e3141b9a632fb46b5 0	hello.js
100644 257cc5642cb1a054f08cc83f2d943e56fd3ebe99 0	what.js
100644 be859e3f412fa86513cd8bebe8189d1ea1a3e46d 0	what.txt
100644 56ec42c9dc6fcf4534788f0fe34b36e09f37d085 0	what.txt2`;

			const output = parseLsFiles(input);

			assert.deepStrictEqual(output, [
				{ mode: '100644', object: '7a73a41bfdf76d6f793007240d80983a52f15f97', stage: '0', file: '.vscode/settings.json' },
				{ mode: '100644', object: '1d487c1817262e4f20efbfa1d04c18f51b0046f6', stage: '0', file: 'Screen Shot 2018-06-01 at 14.48.05.png' },
				{ mode: '100644', object: '686c16e4f019b734655a2576ce8b98749a9ffdb9', stage: '0', file: 'Screen Shot 2018-06-07 at 20.04.59.png' },
				{ mode: '100644', object: '257cc5642cb1a054f08cc83f2d943e56fd3ebe99', stage: '0', file: 'boom.txt' },
				{ mode: '100644', object: '86dc360dd25f13fa50ffdc8259e9653921f4f2b7', stage: '0', file: 'boomcaboom.txt' },
				{ mode: '100644', object: 'a68b14060589b16d7ac75f67b905c918c03c06eb', stage: '0', file: 'file.js' },
				{ mode: '100644', object: 'f7bcfb05af46850d780f88c069edcd57481d822d', stage: '0', file: 'file.md' },
				{ mode: '100644', object: 'ab8b86114a051f6490f1ec5e3141b9a632fb46b5', stage: '0', file: 'hello.js' },
				{ mode: '100644', object: '257cc5642cb1a054f08cc83f2d943e56fd3ebe99', stage: '0', file: 'what.js' },
				{ mode: '100644', object: 'be859e3f412fa86513cd8bebe8189d1ea1a3e46d', stage: '0', file: 'what.txt' },
				{ mode: '100644', object: '56ec42c9dc6fcf4534788f0fe34b36e09f37d085', stage: '0', file: 'what.txt2' },
			]);
		});
	});

	suite('getWorktreePathFromGitdir', () => {
		test('absolute and relative gitdir', function () {
			const worktreeGitDirPath = path.resolve('/repo/.git/worktrees/feature');

			assert.deepStrictEqual([
				getWorktreePathFromGitdir(worktreeGitDirPath, '/worktrees/feature/.git'),
				getWorktreePathFromGitdir(worktreeGitDirPath, '../../../../worktrees/feature/.git')
			], [
				'/worktrees/feature',
				path.resolve('/worktrees/feature')
			]);
		});
	});

	suite('parseCoAuthors', () => {
		test('no co-authors', function () {
			assert.deepStrictEqual(parseCoAuthors('This is a commit message.'), []);
		});

		test('single co-author', function () {
			assert.deepStrictEqual(
				parseCoAuthors('Fix bug\n\nCo-authored-by: Jane Doe <jane@example.com>'),
				[{ name: 'Jane Doe', email: 'jane@example.com' }]
			);
		});

		test('multiple co-authors', function () {
			assert.deepStrictEqual(
				parseCoAuthors('Fix bug\n\nCo-authored-by: Jane Doe <jane@example.com>\nCo-authored-by: Bob Smith <bob@example.com>'),
				[
					{ name: 'Jane Doe', email: 'jane@example.com' },
					{ name: 'Bob Smith', email: 'bob@example.com' }
				]
			);
		});

		test('case insensitive', function () {
			assert.deepStrictEqual(
				parseCoAuthors('Fix bug\n\nco-authored-by: Jane Doe <jane@example.com>'),
				[{ name: 'Jane Doe', email: 'jane@example.com' }]
			);
		});

		test('AI co-author (Copilot)', function () {
			assert.deepStrictEqual(
				parseCoAuthors('Fix bug\n\nCo-authored-by: Copilot <copilot@github.com>'),
				[{ name: 'Copilot', email: 'copilot@github.com' }]
			);
		});

		test('mixed with other trailers', function () {
			assert.deepStrictEqual(
				parseCoAuthors('Fix bug\n\nSigned-off-by: Admin <admin@corp.com>\nCo-authored-by: Jane Doe <jane@example.com>'),
				[{ name: 'Jane Doe', email: 'jane@example.com' }]
			);
		});

		test('duplicate co-authors (squash merge)', function () {
			assert.deepStrictEqual(
				parseCoAuthors([
					'Fix bug (#123)',
					'',
					'* First change',
					'',
					'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
					'',
					'* Second change',
					'',
					'Co-authored-by: Jane Doe <jane@example.com>',
					'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
					'',
					'---------',
					'',
					'Co-authored-by: Copilot <223556219+copilot@users.noreply.github.com>',
					'Co-authored-by: Jane <JANE@example.com>'
				].join('\n')),
				[
					{ name: 'Copilot', email: '223556219+Copilot@users.noreply.github.com' },
					{ name: 'Jane Doe', email: 'jane@example.com' }
				]
			);
		});
	});

	suite('stripCommitMessageComments', () => {
		test('keeps the blank lines of a commit template', () => {
			const template = [
				'# Instruction for summary format',
				'<summary>',
				'# Leave the next line blank',
				'',
				'# Optional, additional stuff to add instructions..',
				'',
				'# Instructions for issue link',
				'Issue-Link:',
				''
			].join('\n');

			assert.deepStrictEqual(
				[stripCommitMessageComments(template), stripCommitMessageComments(template.replace(/\n/g, '\r\n'))],
				['<summary>\n\nIssue-Link:', '<summary>\n\nIssue-Link:']
			);
		});

		test('removes comments of a merge message and keeps indented lines', () => {
			assert.deepStrictEqual(
				stripCommitMessageComments('Merge branch \'x\'\n\n  - indented\n \n\n# Conflicts:\n#\ta.txt\n'),
				'Merge branch \'x\'\n\n  - indented'
			);
		});
	});

	suite('fromNow', () => {
		test('rounds relative commit dates to the nearest unit', () => {
			const minute = 60 * 1000;
			const hour = 60 * minute;
			const day = 24 * hour;
			const now = Date.now();
			const ages = [hour + 15 * minute, hour + 55 * minute, 20 * day + 21 * hour];

			assert.deepStrictEqual(ages.map(age => fromNow(now - age, true, true)), ['1 hour ago', '2 hours ago', '3 weeks ago']);
		});
	});

	suite('splitInChunks', () => {
		test('unit tests', function () {
			assert.deepStrictEqual(
				[...splitInChunks(['hello', 'there', 'cool', 'stuff'], 6)],
				[['hello'], ['there'], ['cool'], ['stuff']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['hello', 'there', 'cool', 'stuff'], 10)],
				[['hello', 'there'], ['cool', 'stuff']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['hello', 'there', 'cool', 'stuff'], 12)],
				[['hello', 'there'], ['cool', 'stuff']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['hello', 'there', 'cool', 'stuff'], 14)],
				[['hello', 'there', 'cool'], ['stuff']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['hello', 'there', 'cool', 'stuff'], 2000)],
				[['hello', 'there', 'cool', 'stuff']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 1)],
				[['0'], ['01'], ['012'], ['0'], ['01'], ['012'], ['0'], ['01'], ['012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 2)],
				[['0'], ['01'], ['012'], ['0'], ['01'], ['012'], ['0'], ['01'], ['012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 3)],
				[['0', '01'], ['012'], ['0', '01'], ['012'], ['0', '01'], ['012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 4)],
				[['0', '01'], ['012', '0'], ['01'], ['012', '0'], ['01'], ['012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 5)],
				[['0', '01'], ['012', '0'], ['01', '012'], ['0', '01'], ['012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 6)],
				[['0', '01', '012'], ['0', '01', '012'], ['0', '01', '012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 7)],
				[['0', '01', '012', '0'], ['01', '012', '0'], ['01', '012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 8)],
				[['0', '01', '012', '0'], ['01', '012', '0', '01'], ['012']]
			);

			assert.deepStrictEqual(
				[...splitInChunks(['0', '01', '012', '0', '01', '012', '0', '01', '012'], 9)],
				[['0', '01', '012', '0', '01'], ['012', '0', '01', '012']]
			);
		});
	});

	suite('path helpers', () => {
		test('file system root contains its descendants', () => {
			// "C:\" on Windows, "/" on macOS and Linux
			const root = path.parse(os.tmpdir()).root;
			const folder = path.join(root, 'repo');
			const file = path.join(folder, 'file.txt');

			assert.deepStrictEqual(
				[isDescendant(root, file), relativePathWithNoFallback(root, file), pathEquals(`${folder}/`, folder)],
				[true, path.join('repo', 'file.txt'), true]
			);
		});
	});
});
