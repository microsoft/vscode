/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as cp from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { isLinux } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { LocalGitService } from '../../node/localGitService.js';

interface IExecFileExpectation {
	args: string[];
	environment?: Record<string, string>;
	absentEnvironment?: string[];
	stdout?: string;
	stderr?: string;
	error?: cp.ExecFileException;
}

function createExecFile(expectations: IExecFileExpectation[]): typeof cp.execFile {
	return ((command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
		assert.strictEqual(command, 'git');

		const expectation = expectations.shift();
		assert.ok(expectation, `Unexpected git call: ${(args as string[]).join(' ')}`);
		assert.deepStrictEqual(args, expectation.args);
		for (const [key, value] of Object.entries(expectation.environment ?? {})) {
			assert.strictEqual(options.env?.[key], value);
		}
		for (const key of expectation.absentEnvironment ?? []) {
			assert.strictEqual(options.env?.[key], undefined);
		}

		queueMicrotask(() => callback(expectation.error ?? null, expectation.stdout ?? '', expectation.stderr ?? ''));

		return { kill: () => true } as cp.ChildProcess;
	}) as typeof cp.execFile;
}

function createDivergedPullError(): cp.ExecFileException {
	const error = new Error('fatal: Not possible to fast-forward, aborting.') as cp.ExecFileException & { stderr: string };
	error.code = 128;
	error.stderr = 'fatal: Not possible to fast-forward, aborting.';
	return error;
}

function createPullError(message: string, stderr: string, code = 128): cp.ExecFileException {
	const error = new Error(message) as cp.ExecFileException & { stderr: string };
	error.code = code;
	error.stderr = stderr;
	return error;
}

suite('LocalGitService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const temporaryDirectories: string[] = [];
	const execFile = promisify(cp.execFile);

	teardown(async () => {
		await Promise.all(temporaryDirectories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true })));
	});

	test('clone passes scoped HTTP authentication through Git config environment variables', async () => {
		const environmentNames = new Map(Object.keys(process.env).map(key => [key.toUpperCase(), key]));
		const configuredCountName = environmentNames.get('GIT_CONFIG_COUNT');
		const configuredCount = Number.parseInt(configuredCountName ? process.env[configuredCountName] ?? '' : '', 10);
		let index = 0;
		if (Number.isInteger(configuredCount) && configuredCount >= 0) {
			for (let inheritedIndex = 0; inheritedIndex < configuredCount; inheritedIndex++) {
				const keyName = environmentNames.get(`GIT_CONFIG_KEY_${inheritedIndex}`);
				const key = keyName ? process.env[keyName] : undefined;
				if (key !== undefined && !/^http\..+\.extraheader$/i.test(key)) {
					index++;
				}
			}
		}
		const expectations: IExecFileExpectation[] = [{ args: ['--version'], stdout: 'git version 2.31.0\n' }, {
			args: ['clone', '--depth', '1', '--', 'https://github.com/test/private.git', '/tmp/private'],
			environment: {
				GIT_TRACE2: '0',
				GIT_TRACE2_EVENT: '0',
				GIT_TRACE2_PERF: '0',
				GIT_TRACE_REDACT: '1',
				GIT_CONFIG_COUNT: String(index + 2),
				[`GIT_CONFIG_KEY_${index}`]: 'http.https://github.com/test/private.git.extraHeader',
				[`GIT_CONFIG_VALUE_${index}`]: '',
				[`GIT_CONFIG_KEY_${index + 1}`]: 'http.https://github.com/test/private.git.extraHeader',
				[`GIT_CONFIG_VALUE_${index + 1}`]: 'Authorization: Basic secret',
			},
		}];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await service.clone('test-op', 'https://github.com/test/private.git', '/tmp/private', undefined, {
			authentication: {
				url: 'https://github.com/test/private.git',
				authorizationHeader: 'Authorization: Basic secret',
			},
		});

		assert.strictEqual(expectations.length, 0);
	});

	for (const ref of [undefined, 'main', 'v1.0.0']) {
		test(`clone limits history for ${ref ?? 'the default branch'}`, async () => {
			const expectations: IExecFileExpectation[] = [{
				args: ['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', 'https://github.com/test/repo.git', '/tmp/repo'],
			}];
			const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

			await service.clone('test-op', 'https://github.com/test/repo.git', '/tmp/repo', ref);

			assert.strictEqual(expectations.length, 0);
		});
	}

	test('clone shallowly fetches and checks out a full commit SHA', async () => {
		const commit = 'AABBCCDDEEFF00112233445566778899AABBCCDD';
		const normalizedCommit = commit.toLowerCase();
		const expectations: IExecFileExpectation[] = [
			{ args: ['clone', '--depth', '1', '--no-checkout', '--', 'https://github.com/test/repo.git', '/tmp/repo'] },
			{ args: ['fetch', '--depth', '1', 'origin', normalizedCommit] },
			{ args: ['rev-parse', `${normalizedCommit}^{commit}`], stdout: `${normalizedCommit}\n` },
			{ args: ['checkout', '--detach', normalizedCommit] },
			{ args: ['rev-parse', 'HEAD'], stdout: `${normalizedCommit}\n` },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await service.clone('test-op', 'https://github.com/test/repo.git', '/tmp/repo', commit);

		assert.strictEqual(expectations.length, 0);
	});

	test('clone removes a full-SHA repository when checkout fails', async () => {
		const commit = 'aabbccddeeff00112233445566778899aabbccdd';
		const parentPath = await fs.mkdtemp(join(tmpdir(), 'vscode-plugin-git-clone-'));
		temporaryDirectories.push(parentPath);
		const targetPath = join(parentPath, 'repo');
		await fs.mkdir(targetPath);
		const checkoutError = new Error('Commit is unavailable');
		const expectations: IExecFileExpectation[] = [
			{ args: ['clone', '--depth', '1', '--no-checkout', '--', 'https://github.com/test/repo.git', targetPath] },
			{ args: ['fetch', '--depth', '1', 'origin', commit] },
			{ args: ['rev-parse', `${commit}^{commit}`], error: checkoutError },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(service.clone('test-op', 'https://github.com/test/repo.git', targetPath, commit), checkoutError);
		await assert.rejects(fs.stat(targetPath), error => (error as NodeJS.ErrnoException).code === 'ENOENT');
		assert.strictEqual(expectations.length, 0);
	});

	test('clone removes a full-SHA repository when pinning is cancelled', async () => {
		const commit = 'aabbccddeeff00112233445566778899aabbccdd';
		const parentPath = await fs.mkdtemp(join(tmpdir(), 'vscode-plugin-git-clone-'));
		temporaryDirectories.push(parentPath);
		const targetPath = join(parentPath, 'repo');
		await fs.mkdir(targetPath);
		const expectations: IExecFileExpectation[] = [
			{ args: ['clone', '--depth', '1', '--no-checkout', '--', 'https://github.com/test/repo.git', targetPath] },
			{ args: ['fetch', '--depth', '1', 'origin', commit], error: new CancellationError() },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(service.clone('test-op', 'https://github.com/test/repo.git', targetPath, commit), isCancellationError);
		await assert.rejects(fs.stat(targetPath), error => (error as NodeJS.ErrnoException).code === 'ENOENT');
		assert.strictEqual(expectations.length, 0);
	});

	suite('shallow repositories', () => {
		let remotePath: string;
		let repoPath: string;
		let pinnedCommit: string;
		let latestCommit: string;
		let service: LocalGitService;

		async function runGit(cwd: string, ...args: string[]): Promise<string> {
			const { stdout } = await execFile('git', ['-C', cwd, ...args], { encoding: 'utf8' });
			return stdout.trim();
		}

		async function commit(content: string, repository = remotePath): Promise<string> {
			await fs.writeFile(join(repository, 'payload.txt'), content);
			await runGit(repository, 'add', 'payload.txt');
			await runGit(repository, '-c', 'user.name=VS Code Test', '-c', 'user.email=vscode-test@example.com', 'commit', '-m', content);
			return runGit(repository, 'rev-parse', 'HEAD');
		}

		setup(async () => {
			service = store.add(new LocalGitService(new NullLogService()));
			const root = await fs.mkdtemp(join(tmpdir(), 'vscode-plugin-git-shallow-'));
			temporaryDirectories.push(root);
			remotePath = join(root, 'remote');
			repoPath = join(root, 'clone');
			await fs.mkdir(remotePath);
			await runGit(remotePath, 'init', '--initial-branch=main');
			pinnedCommit = await commit('pinned content');
			await runGit(remotePath, '-c', 'user.name=VS Code Test', '-c', 'user.email=vscode-test@example.com', 'tag', '-a', 'v1.0.0', '-m', 'release');
			await commit('intermediate content');
			latestCommit = await commit('latest content');
		});

		for (const ref of [undefined, 'main', 'v1.0.0']) {
			test(`clones ${ref ?? 'the default branch'} without its history`, async () => {
				await service.clone('clone-op', pathToFileURL(remotePath).toString(), repoPath, ref);

				assert.deepStrictEqual({
					head: await service.revParse(repoPath, 'HEAD'),
					count: await runGit(repoPath, 'rev-list', '--all', '--count'),
					shallow: await runGit(repoPath, 'rev-parse', '--is-shallow-repository'),
				}, {
					head: ref === 'v1.0.0' ? pinnedCommit : latestCommit,
					count: '1',
					shallow: 'true',
				});

				if (ref === 'v1.0.0') {
					assert.strictEqual(await service.pull('pull-op', repoPath, { skipDetachedHead: true }), false);
				} else {
					const nextCommit = await commit('updated content');
					await service.fetch('fetch-op', repoPath);
					assert.strictEqual(await service.revListCount(repoPath, 'HEAD', '@{u}'), 1);
					const changed = await service.pull('pull-op', repoPath, { skipDetachedHead: true });
					assert.deepStrictEqual({
						changed,
						head: await service.revParse(repoPath, 'HEAD'),
						content: await fs.readFile(join(repoPath, 'payload.txt'), 'utf8'),
					}, { changed: true, head: nextCommit, content: 'updated content' });
				}
			}).timeout(20_000);
		}

		test('fetches an older pinned commit outside the shallow history', async () => {
			await service.clone('clone-op', pathToFileURL(remotePath).toString(), repoPath, pinnedCommit.toUpperCase());

			assert.deepStrictEqual({
				head: await service.revParse(repoPath, 'HEAD'),
				count: await runGit(repoPath, 'rev-list', 'HEAD', '--count'),
				shallow: await runGit(repoPath, 'rev-parse', '--is-shallow-repository'),
				branch: await runGit(repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'),
				content: await fs.readFile(join(repoPath, 'payload.txt'), 'utf8'),
			}, { head: pinnedCommit, count: '1', shallow: 'true', branch: 'HEAD', content: 'pinned content' });
		}).timeout(20_000);

		test('fetches a pinned commit of a SHA-256 repository', async () => {
			const sha256RemotePath = join(remotePath, '..', 'remote-sha256');
			await fs.mkdir(sha256RemotePath);
			try {
				await runGit(sha256RemotePath, 'init', '--initial-branch=main', '--object-format=sha256');
			} catch {
				return; // git predates SHA-256 repositories (added in 2.29)
			}
			const sha256PinnedCommit = await commit('pinned content', sha256RemotePath);
			await commit('latest content', sha256RemotePath);

			await service.clone('clone-op', pathToFileURL(sha256RemotePath).toString(), repoPath, sha256PinnedCommit);

			assert.deepStrictEqual({
				head: await service.revParse(repoPath, 'HEAD'),
				content: await fs.readFile(join(repoPath, 'payload.txt'), 'utf8'),
			}, { head: sha256PinnedCommit, content: 'pinned content' });
		}).timeout(20_000);

		test('pull recovers when FETCH_HEAD contains multiple branches', async () => {
			await service.clone('clone-op', pathToFileURL(remotePath).toString(), repoPath);
			const nextCommit = await commit('updated content');
			const corruptFetchHead = [
				`${latestCommit}\t\tbranch 'main' of ${pathToFileURL(remotePath).toString()}`,
				`${nextCommit}\t\tbranch 'main' of ${pathToFileURL(remotePath).toString()}`,
				'',
			].join('\n');
			await fs.writeFile(join(repoPath, '.git', 'FETCH_HEAD'), corruptFetchHead);

			const changed = await service.pull('pull-op', repoPath, { allowHardResetOnDivergence: true, skipDetachedHead: true });

			assert.deepStrictEqual({
				changed,
				head: await service.revParse(repoPath, 'HEAD'),
				content: await fs.readFile(join(repoPath, 'payload.txt'), 'utf8'),
			}, { changed: true, head: nextCommit, content: 'updated content' });
		}).timeout(20_000);

		test('pull recovers when upstream force-pushes beyond the shallow boundary', async () => {
			await service.clone('clone-op', pathToFileURL(remotePath).toString(), repoPath);
			await runGit(remotePath, 'reset', '--hard', pinnedCommit);
			const divergedCommit = await commit('diverged content');

			const changed = await service.pull('pull-op', repoPath, { allowHardResetOnDivergence: true, skipDetachedHead: true });

			assert.deepStrictEqual({
				changed,
				head: await service.revParse(repoPath, 'HEAD'),
				content: await fs.readFile(join(repoPath, 'payload.txt'), 'utf8'),
			}, { changed: true, head: divergedCommit, content: 'diverged content' });
		}).timeout(20_000);

		test('concurrent fetch and pull on the same repository serialize cleanly', async () => {
			await service.clone('clone-op', pathToFileURL(remotePath).toString(), repoPath);
			const nextCommit = await commit('concurrent update');

			const results = await Promise.all([
				service.fetch('fetch-1', repoPath),
				service.fetch('fetch-2', repoPath),
				service.pull('pull-1', repoPath, { allowHardResetOnDivergence: true, skipDetachedHead: true }),
				service.pull('pull-2', repoPath, { allowHardResetOnDivergence: true, skipDetachedHead: true }),
			]);

			assert.deepStrictEqual({
				pulledOnce: results[2] !== results[3],
				head: await service.revParse(repoPath, 'HEAD'),
				content: await fs.readFile(join(repoPath, 'payload.txt'), 'utf8'),
			}, { pulledOnce: true, head: nextCommit, content: 'concurrent update' });
		}).timeout(20_000);
	});

	test('authenticated Git removes tracing variables case-insensitively', async () => {
		const inherited = {
			git_trace_curl: '1',
			Git_Curl_Verbose: '1',
			git_trace2_event: '/tmp/git-trace.json',
		};
		const previous = Object.fromEntries(Object.keys(inherited).map(key => [key, process.env[key]]));
		Object.assign(process.env, inherited);
		store.add(toDisposable(() => {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) {
					delete process.env[key];
				} else {
					process.env[key] = value;
				}
			}
		}));
		const expectations: IExecFileExpectation[] = [{ args: ['--version'], stdout: 'git version 2.31.0\n' }, {
			args: ['clone', '--depth', '1', '--', 'https://github.com/test/private.git', '/tmp/private'],
			absentEnvironment: Object.keys(inherited),
		}];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await service.clone('test-op', 'https://github.com/test/private.git', '/tmp/private', undefined, {
			authentication: {
				url: 'https://github.com/test/private.git',
				authorizationHeader: 'Authorization: Basic secret',
			},
		});

		assert.strictEqual(expectations.length, 0);
	});

	test('authenticated Git removes inherited extra headers and preserves other indexed config', async () => {
		const configEnvironmentPattern = /^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/i;
		const previous = Object.fromEntries(Object.entries(process.env).filter(([key]) => configEnvironmentPattern.test(key)));
		for (const key of Object.keys(previous)) {
			delete process.env[key];
		}
		Object.assign(process.env, {
			git_config_count: '3',
			git_config_key_0: 'http.https://github.com/test/.extraHeader',
			git_config_value_0: 'Authorization: Basic inherited',
			GIT_CONFIG_KEY_1: 'http.proxy',
			GIT_CONFIG_VALUE_1: 'http://proxy.test',
			GIT_CONFIG_KEY_2: 'http.https://example.com/.extraHeader',
			GIT_CONFIG_VALUE_2: 'Authorization: Basic unrelated',
			GIT_CONFIG_PARAMETERS: `'http.https://github.com/.extraHeader=Authorization: Basic parameter'`,
		});
		store.add(toDisposable(() => {
			for (const key of Object.keys(process.env)) {
				if (configEnvironmentPattern.test(key)) {
					delete process.env[key];
				}
			}
			Object.assign(process.env, previous);
		}));
		const expectations: IExecFileExpectation[] = [{ args: ['--version'], stdout: 'git version 2.31.0\n' }, {
			args: ['clone', '--depth', '1', '--', 'https://github.com/test/private.git', '/tmp/private'],
			environment: {
				GIT_CONFIG_COUNT: '3',
				GIT_CONFIG_KEY_0: 'http.proxy',
				GIT_CONFIG_VALUE_0: 'http://proxy.test',
				GIT_CONFIG_KEY_1: 'http.https://github.com/test/private.git.extraHeader',
				GIT_CONFIG_VALUE_1: '',
				GIT_CONFIG_KEY_2: 'http.https://github.com/test/private.git.extraHeader',
				GIT_CONFIG_VALUE_2: 'Authorization: Basic editor',
			},
			absentEnvironment: [
				'git_config_count',
				'git_config_key_0',
				'git_config_value_0',
				'GIT_CONFIG_PARAMETERS',
			],
		}];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await service.clone('test-op', 'https://github.com/test/private.git', '/tmp/private', undefined, {
			authentication: {
				url: 'https://github.com/test/private.git',
				authorizationHeader: 'Authorization: Basic editor',
			},
		});

		assert.strictEqual(expectations.length, 0);
	});

	test('authenticated Git rejects old versions and rechecks after an upgrade', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['--version'], stdout: 'git version 2.30.9\n' },
			{ args: ['--version'], stdout: 'git version 2.31.0\n' },
			{ args: ['fetch'] },
			{ args: ['fetch'] },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));
		const options = { authentication: { url: 'https://github.com/test/private.git', authorizationHeader: 'Authorization: Basic secret' } };

		await assert.rejects(service.fetch('old-git', '/tmp/private', options), /requires Git 2\.31 or later/);
		await service.fetch('upgraded-git', '/tmp/private', options);
		await service.fetch('cached-version', '/tmp/private', options);

		assert.strictEqual(expectations.length, 0);
	});

	test('cancelling the authentication version check does not launch a network operation', async () => {
		const versionStarted = new DeferredPromise<void>();
		const versionRelease = new DeferredPromise<void>();
		const calledArgs: string[][] = [];
		const service = store.add(new LocalGitService(new NullLogService(), ((command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
			assert.strictEqual(command, 'git');
			calledArgs.push([...args]);
			void versionStarted.complete();
			void versionRelease.p.then(() => callback(null, 'git version 2.31.0\n', ''));
			return { kill: () => { void versionRelease.complete(); return true; } } as cp.ChildProcess;
		}) as typeof cp.execFile));

		const operation = service.fetch('cancelled', '/tmp/private', {
			authentication: { url: 'https://github.com/test/private.git', authorizationHeader: 'Authorization: Basic secret' },
		});
		const rejected = assert.rejects(operation, isCancellationError);
		await versionStarted.p;
		await service.cancel('cancelled');
		await rejected;

		assert.deepStrictEqual(calledArgs, [['--version']]);
	});

	test('cancelling a queued operation rejects immediately without spawning git', async () => {
		const firstStarted = new DeferredPromise<void>();
		const firstRelease = new DeferredPromise<void>();
		const calledArgs: string[][] = [];
		const service = store.add(new LocalGitService(new NullLogService(), ((command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
			assert.strictEqual(command, 'git');
			calledArgs.push([...args]);
			if (calledArgs.length === 1) {
				void firstStarted.complete();
				void firstRelease.p.then(() => callback(null, '', ''));
			} else {
				queueMicrotask(() => callback(null, '', ''));
			}
			return { kill: () => true } as cp.ChildProcess;
		}) as typeof cp.execFile));

		const first = service.fetch('op-1', '/tmp/repo');
		await firstStarted.p;
		const second = service.fetch('op-2', '/tmp/repo');
		const third = service.checkout('op-3', '/tmp/repo', 'main');

		const secondRejected = assert.rejects(second, isCancellationError);
		await service.cancel('op-2');
		await secondRejected;

		void firstRelease.complete();
		await Promise.all([first, third]);

		assert.deepStrictEqual(calledArgs, [['fetch'], ['checkout', 'main']]);
	});

	test('serializes operations on the same repository while allowing distinct repositories in parallel', async () => {
		const repoAFirstStarted = new DeferredPromise<void>();
		const repoAFirstRelease = new DeferredPromise<void>();
		const repoBStarted = new DeferredPromise<void>();
		const events: string[] = [];

		const service = store.add(new LocalGitService(new NullLogService(), ((_command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
			const label = `${options.cwd}:${args.join(' ')}`;
			events.push(`start:${label}`);
			if (options.cwd === '/tmp/repo-a' && args[0] === 'fetch') {
				void repoAFirstStarted.complete();
				void repoAFirstRelease.p.then(() => {
					events.push(`end:${label}`);
					callback(null, '', '');
				});
			} else if (options.cwd === '/tmp/repo-b') {
				void repoBStarted.complete();
				queueMicrotask(() => {
					events.push(`end:${label}`);
					callback(null, '', '');
				});
			} else {
				queueMicrotask(() => {
					events.push(`end:${label}`);
					callback(null, '', '');
				});
			}
			return { kill: () => true } as cp.ChildProcess;
		}) as typeof cp.execFile));

		const opA1 = service.fetch('a1', '/tmp/repo-a');
		await repoAFirstStarted.p;
		// Trailing slash (and different casing on case-insensitive platforms) resolves to the same repository key as '/tmp/repo-a'.
		const sameRepoPath = isLinux ? '/tmp/repo-a/' : '/tmp/REPO-A/';
		const opA2 = service.checkout('a2', sameRepoPath, 'main');
		const opB = service.fetch('b1', '/tmp/repo-b');

		// Repo B runs without waiting for repo A to finish.
		await repoBStarted.p;
		await opB;
		assert.ok(!events.some(e => e.includes('checkout main')));

		void repoAFirstRelease.complete();
		await Promise.all([opA1, opA2]);

		assert.ok(events.indexOf('end:/tmp/repo-a:fetch') < events.indexOf(`start:${sameRepoPath}:checkout main`));
	});

	test('authenticated failures redact credentials before logging and rejecting', async () => {
		const logged: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error, ...args: unknown[]): void {
				logged.push([message, ...args].join(' '));
			}
		}();
		const error = createPullError('Authorization: Basic dummy-credential', 'Trace2: dummy-credential');
		const service = store.add(new LocalGitService(logService, createExecFile([{ args: ['--version'], stdout: 'git version 2.31.0\n' }, {
			args: ['fetch'],
			error,
		}])));

		await assert.rejects(service.fetch('test-op', '/tmp/private', {
			authentication: { url: 'https://github.com/test/private.git', authorizationHeader: 'Authorization: Basic dummy-credential' },
		}), error);
		assert.deepStrictEqual({
			message: error.message,
			stderr: (error as cp.ExecFileException & { stderr: string }).stderr,
			stackContainsCredential: error.stack?.includes('dummy-credential'),
			logContainsCredential: logged.join('\n').includes('dummy-credential'),
		}, {
			message: '[redacted]',
			stderr: 'Trace2: [redacted]',
			stackContainsCredential: false,
			logContainsCredential: false,
		});
	});

	test('getRemoteUrl returns the origin URL', async () => {
		const expectations: IExecFileExpectation[] = [{
			args: ['remote', 'get-url', 'origin'],
			stdout: 'https://github.com/test/private.git\n',
		}];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		assert.strictEqual(await service.getRemoteUrl('test-op', '/tmp/private'), 'https://github.com/test/private.git');
		assert.strictEqual(expectations.length, 0);
	});

	test('pull fetches and fast-forwards to upstream for normal updates', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'] },
			{ args: ['rev-parse', 'HEAD'], stdout: 'bbbb\n' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		const changed = await service.pull('test-op', 'C:\\repo');

		assert.strictEqual(changed, true);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull skips an immutable detached checkout when requested', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'HEAD\n' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		const changed = await service.pull('test-op', '/tmp/repo', { skipDetachedHead: true });

		assert.deepStrictEqual({ changed, remaining: expectations.length }, { changed: false, remaining: 0 });
	});

	test('pull still updates tracked branches when detached checkouts are skipped', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'main\n' },
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'] },
			{ args: ['rev-parse', 'HEAD'], stdout: 'bbbb\n' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		const changed = await service.pull('test-op', '/tmp/repo', { skipDetachedHead: true });

		assert.deepStrictEqual({ changed, remaining: expectations.length }, { changed: true, remaining: 0 });
	});

	test('pull recovers from diverged history by resetting to upstream', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'], error: createDivergedPullError() },
			{ args: ['status', '--porcelain'], stdout: '' },
			{ args: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], stdout: 'origin/main\n' },
			{ args: ['rev-list', '--count', 'HEAD..@{u}'], stdout: '2\n' },
			{ args: ['rev-list', '--count', '@{u}..HEAD'], stdout: '1\n' },
			{ args: ['reset', '--hard', 'origin/main'] },
			{ args: ['rev-parse', 'HEAD'], stdout: 'bbbb\n' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		const changed = await service.pull('test-op', 'C:\\repo', { allowHardResetOnDivergence: true });

		assert.strictEqual(changed, true);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull rejects hard reset recovery when working tree is dirty', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'], error: createDivergedPullError() },
			{ args: ['status', '--porcelain'], stdout: ' M package.json\n' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(
			() => service.pull('test-op', 'C:\\repo', { allowHardResetOnDivergence: true }),
			/Not possible to fast-forward/
		);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull rethrows non-fast-forward errors without hard resetting', async () => {
		const fetchError = createPullError('fatal: Failed to fetch', 'fatal: Authentication failed');
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'], error: fetchError, stderr: 'fatal: Authentication failed' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(
			() => service.pull('test-op', 'C:\\repo', { allowHardResetOnDivergence: true }),
			/Failed to fetch/
		);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull retries transient ref lock contention during fetch and merge', async () => {
		const refLockError = createPullError(
			'Command failed: git fetch --prune',
			`error: cannot lock ref 'refs/remotes/origin/main': is at cc5af65 but expected 0e06bc3`,
			1,
		);
		const indexLockError = createPullError(
			'Command failed: git merge --ff-only @{u}',
			`error: Unable to create '/tmp/repo/.git/index.lock': File exists.`,
			1,
		);
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'], error: refLockError },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'], error: indexLockError },
			{ args: ['merge', '--ff-only', '@{u}'] },
			{ args: ['rev-parse', 'HEAD'], stdout: 'bbbb\n' },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations), 0));

		const changed = await service.pull('test-op', '/tmp/repo');

		assert.deepStrictEqual({ changed, remaining: expectations.length }, { changed: true, remaining: 0 });
	});

	test('fetch stops retrying lock contention after exhausting retries', async () => {
		const refLockError = createPullError(
			'Command failed: git fetch',
			`error: cannot lock ref 'refs/remotes/origin/main': Unable to create '/tmp/repo/.git/refs/remotes/origin/main.lock': File exists.`,
			1,
		);
		const expectations: IExecFileExpectation[] = [
			{ args: ['fetch'], error: refLockError },
			{ args: ['fetch'], error: refLockError },
			{ args: ['fetch'], error: refLockError },
			{ args: ['fetch'], error: refLockError },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations), 0));

		await assert.rejects(() => service.fetch('test-op', '/tmp/repo'), /Command failed: git fetch/);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull without hard-reset option does not attempt destructive recovery', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'], error: createDivergedPullError() },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(
			() => service.pull('test-op', 'C:\\repo'),
			/Not possible to fast-forward/
		);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull rethrows when upstream cannot be resolved during recovery', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'], error: createDivergedPullError() },
			{ args: ['status', '--porcelain'], stdout: '' },
			{ args: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], error: new Error('no upstream configured') as cp.ExecFileException },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(
			() => service.pull('test-op', 'C:\\repo', { allowHardResetOnDivergence: true }),
			/Not possible to fast-forward/
		);
		assert.strictEqual(expectations.length, 0);
	});

	test('checkoutCommit accepts uppercase SHA and verifies HEAD', async () => {
		const expectedCommit = 'AABBCCDDEEFF00112233445566778899AABBCCDD';
		const normalizedCommit = expectedCommit.toLowerCase();
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', `${normalizedCommit}^{commit}`], stdout: `${normalizedCommit}\n` },
			{ args: ['checkout', '--detach', normalizedCommit] },
			{ args: ['rev-parse', 'HEAD'], stdout: `${normalizedCommit}\n` },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await service.checkoutCommit('test-op', 'C:\\repo', expectedCommit);

		assert.strictEqual(expectations.length, 0);
	});

	test('checkoutCommit rejects when HEAD differs after checkout', async () => {
		const expectedCommit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		const checkedOutCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', `${expectedCommit}^{commit}`], stdout: `${expectedCommit}\n` },
			{ args: ['checkout', '--detach', expectedCommit] },
			{ args: ['rev-parse', 'HEAD'], stdout: `${checkedOutCommit}\n` },
		];
		const service = store.add(new LocalGitService(new NullLogService(), createExecFile(expectations)));

		await assert.rejects(() => service.checkoutCommit('test-op', 'C:\\repo', expectedCommit), /was not checked out/);
		assert.strictEqual(expectations.length, 0);
	});

	test('checkoutCommit rejects a real SHA-shaped branch that points to another commit', async () => {
		const repoPath = await fs.mkdtemp(join(tmpdir(), 'vscode-plugin-git-'));
		temporaryDirectories.push(repoPath);
		const runGit = async (...args: string[]): Promise<string> => {
			const { stdout } = await execFile('git', ['-C', repoPath, ...args], { encoding: 'utf8' });
			return stdout.trim();
		};

		await runGit('init');
		await fs.writeFile(join(repoPath, 'payload.txt'), 'branch content');
		await runGit('add', 'payload.txt');
		await runGit('-c', 'user.name=VS Code Test', '-c', 'user.email=vscode-test@example.com', 'commit', '-m', 'branch commit');
		const initialCommit = await runGit('rev-parse', 'HEAD');
		const pinnedCommit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		await runGit('branch', pinnedCommit);

		const service = store.add(new LocalGitService(new NullLogService()));
		await assert.rejects(() => service.checkoutCommit('test-op', repoPath, pinnedCommit));

		assert.strictEqual(await runGit('rev-parse', 'HEAD'), initialCommit);
	}).timeout(20_000);
});
