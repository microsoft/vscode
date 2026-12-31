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
import { join, normalize } from '../../../../base/common/path.js';
import { isLinux } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { LocalGitService } from '../../node/localGitService.js';

interface IExecFileExpectation {
	command?: string;
	args: string[];
	environment?: Record<string, string>;
	absentEnvironment?: string[];
	stdout?: string;
	stderr?: string;
	error?: cp.ExecFileException;
}

function createExecFile(expectations: IExecFileExpectation[]): typeof cp.execFile {
	return ((command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
		const expectation = expectations.shift();
		assert.ok(expectation, `Unexpected git call: ${command} ${(args as string[]).join(' ')}`);
		assert.strictEqual(command, expectation.command ?? 'git');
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

function createMockService(
	expectations: IExecFileExpectation[],
	options?: {
		readonly logService?: ILogService;
		readonly configurationService?: IConfigurationService;
		readonly lockRetryDelayMs?: number;
		readonly platform?: NodeJS.Platform;
		readonly env?: NodeJS.ProcessEnv;
	},
): LocalGitService {
	return new LocalGitService(
		options?.logService ?? new NullLogService(),
		options?.configurationService,
		undefined,
		createExecFile(expectations),
		options?.lockRetryDelayMs ?? 250,
		options?.platform ?? 'linux',
		options?.env ?? process.env,
	);
}

function createGitPathConfig(getPath: () => string | string[] | null | undefined): IConfigurationService {
	return upcastPartial<IConfigurationService>({
		getValue: (<T>(key?: string): T => (key === 'git.path' ? getPath() : undefined) as T) as IConfigurationService['getValue'],
	});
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
		const service = store.add(createMockService(expectations));

		await service.clone('test-op', 'https://github.com/test/private.git', '/tmp/private', undefined, {
			authentication: {
				url: 'https://github.com/test/private.git',
				authorizationHeader: 'Authorization: Basic secret',
			},
		});

		assert.strictEqual(expectations.length, 0);
	});

	test('clone enables long paths in the new Windows repository', async () => {
		const command = 'C:\\Git\\cmd\\git.exe';
		const target = 'C:\\cache\\repo';
		const url = 'https://github.com/test/repo.git';
		const expectations: IExecFileExpectation[] = [
			{ command, args: ['--version'], stdout: 'git version 2.45.0.windows.1\n' },
			{ command, args: ['clone', '--depth', '1', '--config', 'core.longpaths=true', '--', url, target] },
		];
		const service = store.add(createMockService(expectations, { platform: 'win32', env: { Path: 'C:\\Git\\cmd' } }));

		await service.clone('clone-op', url, target);
		assert.strictEqual(expectations.length, 0);
	});

	for (const ref of [undefined, 'main', 'v1.0.0']) {
		test(`clone limits history for ${ref ?? 'the default branch'}`, async () => {
			const expectations: IExecFileExpectation[] = [{
				args: ['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', 'https://github.com/test/repo.git', '/tmp/repo'],
			}];
			const service = store.add(createMockService(expectations));

			await service.clone('test-op', 'https://github.com/test/repo.git', '/tmp/repo', ref);

			assert.strictEqual(expectations.length, 0);
		});
	}

	test('runs Git with the resolved shell environment, resolving it once', async () => {
		let resolveCount = 0;
		class ShellEnvLocalGitService extends LocalGitService {
			protected override async _resolveShellEnv(): Promise<NodeJS.ProcessEnv> {
				resolveCount++;
				return { PATH: '/opt/homebrew/bin:/usr/bin:/bin' };
			}
		}
		const environment = { PATH: '/opt/homebrew/bin:/usr/bin:/bin' };
		const expectations: IExecFileExpectation[] = [
			{ args: ['clone', '--depth', '1', '--', 'https://github.com/test/repo.git', '/tmp/repo'], environment },
			{ args: ['checkout', 'main'], environment },
		];
		const service = store.add(new ShellEnvLocalGitService(new NullLogService(), undefined, undefined, createExecFile(expectations), 250, 'darwin', { PATH: '/usr/bin:/bin' }));

		await service.clone('clone', 'https://github.com/test/repo.git', '/tmp/repo');
		await service.checkout('checkout', '/tmp/repo', 'main');

		assert.deepStrictEqual({ remaining: expectations.length, resolveCount }, { remaining: 0, resolveCount: 1 });
	});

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));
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
		const service = store.add(new LocalGitService(new NullLogService(), undefined, undefined, ((command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
			assert.strictEqual(command, 'git');
			calledArgs.push([...args]);
			void versionStarted.complete();
			void versionRelease.p.then(() => callback(null, 'git version 2.31.0\n', ''));
			return { kill: () => { void versionRelease.complete(); return true; } } as cp.ChildProcess;
		}) as typeof cp.execFile, 250, 'linux'));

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
		const service = store.add(new LocalGitService(new NullLogService(), undefined, undefined, ((command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
			assert.strictEqual(command, 'git');
			calledArgs.push([...args]);
			if (calledArgs.length === 1) {
				void firstStarted.complete();
				void firstRelease.p.then(() => callback(null, '', ''));
			} else {
				queueMicrotask(() => callback(null, '', ''));
			}
			return { kill: () => true } as cp.ChildProcess;
		}) as typeof cp.execFile, 250, 'linux'));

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

		const service = store.add(new LocalGitService(new NullLogService(), undefined, undefined, ((_command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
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
		}) as typeof cp.execFile, 250, 'linux'));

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
		const service = store.add(createMockService([{ args: ['--version'], stdout: 'git version 2.31.0\n' }, {
			args: ['fetch'],
			error,
		}], { logService }));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

		const changed = await service.pull('test-op', 'C:\\repo');

		assert.strictEqual(changed, true);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull skips an immutable detached checkout when requested', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'HEAD\n' },
		];
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations, { lockRetryDelayMs: 0 }));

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
		const service = store.add(createMockService(expectations, { lockRetryDelayMs: 0 }));

		await assert.rejects(() => service.fetch('test-op', '/tmp/repo'), /Command failed: git fetch/);
		assert.strictEqual(expectations.length, 0);
	});

	test('pull without hard-reset option does not attempt destructive recovery', async () => {
		const expectations: IExecFileExpectation[] = [
			{ args: ['rev-parse', 'HEAD'], stdout: 'aaaa\n' },
			{ args: ['fetch', '--prune'] },
			{ args: ['merge', '--ff-only', '@{u}'], error: createDivergedPullError() },
		];
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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
		const service = store.add(createMockService(expectations));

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

	suite('getRepositoryRoot', () => {
		test('resolves root for repo root, subfolder, and worktree, and returns undefined for non-repo or missing path', async () => {
			const parent = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-root-'));
			temporaryDirectories.push(parent);
			const nonRepoPath = join(parent, 'not-a-repo');
			const repoPath = join(parent, 'repo');
			const subPath = join(repoPath, 'nested', 'dir');
			const worktreePath = join(parent, 'worktree');
			await fs.mkdir(nonRepoPath);
			await fs.mkdir(subPath, { recursive: true });

			const runGit = async (cwd: string, ...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', cwd, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};
			await runGit(repoPath, 'init', '--initial-branch=main');
			await fs.writeFile(join(repoPath, 'a.txt'), 'init');
			await runGit(repoPath, 'add', 'a.txt');
			await runGit(repoPath, '-c', 'user.name=VS Code Test', '-c', 'user.email=vscode-test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init');
			await runGit(repoPath, 'worktree', 'add', '-b', 'wt-branch', worktreePath);

			const loggedErrors: string[] = [];
			const logService = new class extends NullLogService {
				override error(message: string | Error, ...args: unknown[]): void {
					loggedErrors.push([message, ...args].join(' '));
				}
			}();
			const service = store.add(new LocalGitService(logService));

			const expectedRepo = normalize(repoPath);
			const expectedWorktree = normalize(worktreePath);
			assert.deepStrictEqual({
				fromRoot: await service.getRepositoryRoot('op-root', repoPath),
				fromSubfolder: await service.getRepositoryRoot('op-sub', subPath),
				fromWorktree: await service.getRepositoryRoot('op-wt', worktreePath),
				fromNonRepo: await service.getRepositoryRoot('op-non-repo', nonRepoPath),
				fromMissing: await service.getRepositoryRoot('op-missing', join(parent, 'does-not-exist')),
				loggedErrors,
			}, {
				fromRoot: expectedRepo,
				fromSubfolder: expectedRepo,
				fromWorktree: expectedWorktree,
				fromNonRepo: undefined,
				fromMissing: undefined,
				loggedErrors: [],
			});
		}).timeout(20_000);

		test('preserves logical repository root for symlinked workspaces and subfolders', async () => {
			const parent = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-symlink-root-'));
			temporaryDirectories.push(parent);
			const canonicalParent = await fs.realpath(parent);
			const realRepo = join(canonicalParent, 'real', 'repo');
			const realSub = join(realRepo, 'src');
			const linkContainer = join(canonicalParent, 'link');
			const linkedRepo = join(linkContainer, 'repo');
			const outsideContainer = join(canonicalParent, 'outside');
			const linkedSub = join(outsideContainer, 'sublink');
			await fs.mkdir(realSub, { recursive: true });
			await fs.mkdir(linkContainer, { recursive: true });
			await fs.mkdir(outsideContainer, { recursive: true });
			try {
				await fs.symlink(realRepo, linkedRepo, 'junction');
				await fs.symlink(realSub, linkedSub, 'junction');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'EPERM') {
					return; // Symlink creation requires elevated privileges on some Windows setups
				}
				throw error;
			}

			await execFile('git', ['-C', realRepo, 'init', '--initial-branch=main'], { encoding: 'utf8' });
			const service = store.add(new LocalGitService(new NullLogService()));

			assert.deepStrictEqual({
				fromLinkedRoot: await service.getRepositoryRoot('op-link-root', linkedRepo),
				fromLinkedSubfolder: await service.getRepositoryRoot('op-link-sub', join(linkedRepo, 'src')),
				fromOutsideSublink: await service.getRepositoryRoot('op-outside-sub', linkedSub),
			}, {
				fromLinkedRoot: normalize(linkedRepo),
				fromLinkedSubfolder: normalize(linkedRepo),
				fromOutsideSublink: normalize(realRepo),
			});
		}).timeout(20_000);

		test('preserves trailing spaces in directory names while stripping trailing line breaks', async () => {
			const expectations: IExecFileExpectation[] = [{
				args: ['rev-parse', '--show-toplevel'],
				stdout: '/tmp/repo with trailing space \r\n',
			}];
			const service = store.add(createMockService(expectations));

			assert.strictEqual(await service.getRepositoryRoot('op-space', '/tmp/repo with trailing space '), normalize('/tmp/repo with trailing space '));
			assert.strictEqual(expectations.length, 0);
		});

		test('forces C locale so error classification works regardless of inherited OS locale', async () => {
			const inherited = {
				LC_ALL: 'de_DE.UTF-8',
				LANG: 'de_DE.UTF-8',
				LANGUAGE: 'de',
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

			const expectations: IExecFileExpectation[] = [{
				args: ['rev-parse', '--show-toplevel'],
				environment: { LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' },
				stdout: '/repo\n',
			}];
			const mockService = store.add(createMockService(expectations));
			assert.strictEqual(await mockService.getRepositoryRoot('op-locale-env', '/repo'), normalize('/repo'));
			assert.strictEqual(expectations.length, 0);

			const nonRepoDir = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-locale-'));
			temporaryDirectories.push(nonRepoDir);
			const realService = store.add(new LocalGitService(new NullLogService()));
			assert.strictEqual(await realService.getRepositoryRoot('op-locale-real', nonRepoDir), undefined);
		}).timeout(20_000);

		test('rethrows ENOENT when directory exists and git executable is missing', async () => {
			const existingDir = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-enoent-'));
			temporaryDirectories.push(existingDir);
			const enoent = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) as cp.ExecFileException;
			const expectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], error: enoent },
				{ args: ['rev-parse', '--show-toplevel'], error: enoent },
			];
			const service = store.add(createMockService(expectations));

			await assert.rejects(() => service.getRepositoryRoot('missing-git', existingDir), err => err === enoent);
			assert.strictEqual(await service.getRepositoryRoot('missing-dir', join(existingDir, 'does-not-exist')), undefined);
			assert.strictEqual(expectations.length, 0);
		});

		test('rethrows cancellation errors', async () => {
			const expectations: IExecFileExpectation[] = [{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' }];
			const service = store.add(createMockService(expectations));
			const operation = service.getRepositoryRoot('cancelled-root', '/repo');
			const rejected = assert.rejects(operation, isCancellationError);
			await service.cancel('cancelled-root');
			await rejected;
			assert.strictEqual(expectations.length, 1, 'git should not be spawned after cancellation');
		});
	});

	suite('git executable discovery', () => {
		test('uses configured git.path string or array hints and re-resolves when configuration changes', async () => {
			let configuredPath: string | string[] | null | undefined = ['/missing/git', '/custom/bin/git'];
			const enoent = Object.assign(new Error('spawn /missing/git ENOENT'), { code: 'ENOENT' }) as cp.ExecFileException;
			const expectations: IExecFileExpectation[] = [
				{ command: '/missing/git', args: ['--version'], error: enoent },
				{ command: '/custom/bin/git', args: ['--version'], stdout: 'git version 2.45.0\n' },
				{ command: '/custom/bin/git', args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				// Cached for same config value
				{ command: '/custom/bin/git', args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				// Re-resolved when git.path changes
				{ command: '/other/git', args: ['--version'], stdout: 'git version 2.46.0\n' },
				{ command: '/other/git', args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
			];
			const service = store.add(createMockService(expectations, {
				configurationService: createGitPathConfig(() => configuredPath),
			}));

			assert.strictEqual(await service.getRepositoryRoot('op-1', '/repo'), normalize('/repo'));
			assert.strictEqual(await service.getRepositoryRoot('op-2', '/repo'), normalize('/repo'));
			configuredPath = '/other/git';
			assert.strictEqual(await service.getRepositoryRoot('op-3', '/repo'), normalize('/repo'));
			assert.strictEqual(expectations.length, 0);
		});

		test('discovers Git from standard Windows installation directories when git is not on PATH', async () => {
			const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) as cp.ExecFileException;
			const winEnv: NodeJS.ProcessEnv = {
				ProgramW6432: 'C:\\Program Files',
				'ProgramFiles(x86)': 'C:\\Program Files (x86)',
				ProgramFiles: 'C:\\Program Files',
				LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
			};
			const expectations: IExecFileExpectation[] = [
				{ command: 'C:\\Program Files\\Git\\cmd\\git.exe', args: ['--version'], error: enoent },
				{ command: 'C:\\Program Files (x86)\\Git\\cmd\\git.exe', args: ['--version'], error: enoent },
				{ command: 'C:\\Users\\dev\\AppData\\Local\\Programs\\Git\\cmd\\git.exe', args: ['--version'], stdout: 'git version 2.45.0.windows.1\n' },
				{ command: 'C:\\Users\\dev\\AppData\\Local\\Programs\\Git\\cmd\\git.exe', args: ['rev-parse', '--show-toplevel'], stdout: 'C:/repo\n' },
			];
			const service = store.add(createMockService(expectations, {
				platform: 'win32',
				env: winEnv,
			}));

			assert.strictEqual(await service.getRepositoryRoot('win-discover', 'C:\\repo'), normalize('C:/repo'));
			assert.strictEqual(expectations.length, 0);
		});

		test('resolves Git to an absolute path from PATH on Windows without falling back to bare git', async () => {
			const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) as cp.ExecFileException;
			const winEnv: NodeJS.ProcessEnv = {
				ProgramFiles: 'C:\\Program Files',
				Path: '.;.\\bin;c:\\program files\\git\\cmd\\;"C:\\Custom Tools\\Git\\cmd"',
			};
			const expectations: IExecFileExpectation[] = [
				{ command: 'C:\\Program Files\\Git\\cmd\\git.exe', args: ['--version'], error: enoent },
				{ command: 'C:\\Custom Tools\\Git\\cmd\\git.exe', args: ['--version'], stdout: 'git version 2.45.0.windows.1\n' },
				{ command: 'C:\\Custom Tools\\Git\\cmd\\git.exe', args: ['rev-parse', '--show-toplevel'], stdout: 'C:/repo\n' },
			];
			const service = store.add(createMockService(expectations, {
				platform: 'win32',
				env: winEnv,
			}));

			assert.strictEqual(await service.getRepositoryRoot('win-path', 'C:\\repo'), normalize('C:/repo'));
			assert.strictEqual(expectations.length, 0);

			// When Git is absent from standard directories and PATH, reject without invoking bare 'git'
			const missingExpectations: IExecFileExpectation[] = [
				{ command: 'C:\\Program Files\\Git\\cmd\\git.exe', args: ['--version'], error: enoent },
				{ command: 'C:\\Custom Tools\\Git\\cmd\\git.exe', args: ['--version'], error: enoent },
			];
			const missingService = store.add(createMockService(missingExpectations, {
				platform: 'win32',
				env: winEnv,
			}));
			await assert.rejects(() => missingService.getFetchRemotes('win-missing', 'C:\\repo'), /ENOENT/);
			assert.strictEqual(missingExpectations.length, 0);
		});

		test('executes commitFiles with real Git configured via git.path when PATH is empty', async () => {
			const repoPath = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-outside-path-'));
			temporaryDirectories.push(repoPath);
			const runGit = async (...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', repoPath, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};
			const realGitPath = await (async () => {
				const lookup = process.platform === 'win32' ? 'where' : 'which';
				const { stdout } = await execFile(lookup, ['git'], { encoding: 'utf8' });
				return stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean)!;
			})();

			await runGit('init', '--initial-branch=main');
			await runGit('config', 'user.name', 'VS Code Test');
			await runGit('config', 'user.email', 'vscode-test@example.com');
			await runGit('config', 'commit.gpgsign', 'false');
			await fs.writeFile(join(repoPath, 'custom.md'), 'hello');

			const emptyPathEnv: NodeJS.ProcessEnv = { ...process.env, PATH: '', Path: '' };
			const serviceWithoutGitPath = store.add(new LocalGitService(new NullLogService(), undefined, undefined, cp.execFile, 250, 'linux', emptyPathEnv));
			await assert.rejects(() => serviceWithoutGitPath.commitFiles('no-path', repoPath, [join(repoPath, 'custom.md')], 'should fail'));

			const serviceWithGitPath = store.add(new LocalGitService(
				new NullLogService(),
				createGitPathConfig(() => realGitPath),
				undefined,
				cp.execFile,
				250,
				'linux',
				emptyPathEnv,
			));
			await serviceWithGitPath.commitFiles('with-git-path', repoPath, [join(repoPath, 'custom.md')], 'Commit via git.path', { noVerify: true, signCommit: false });

			assert.deepStrictEqual({
				subject: await runGit('log', '-1', '--pretty=%s'),
				files: (await runGit('show', '--pretty=', '--name-status', 'HEAD')).split(/\r?\n/),
			}, {
				subject: 'Commit via git.path',
				files: ['A\tcustom.md'],
			});
		}).timeout(20_000);
	});

	suite('getFetchRemotes', () => {
		test('parses multiple fetch remotes, ignores push entries, strips filter suffixes, and deduplicates by name', async () => {
			const expectations: IExecFileExpectation[] = [{
				args: ['remote', '-v'],
				stdout: [
					'origin\thttps://github.com/microsoft/vscode.git (fetch) [blob:none]',
					'origin\thttps://github.com/microsoft/vscode.git (push)',
					'origin\thttps://github.com/microsoft/vscode-mirror.git (fetch)',
					'upstream\tgit@github.com:upstream/vscode.git (fetch)',
					'upstream\tgit@github.com:upstream/vscode.git (push)',
					'local\t/Users/dev/my project/repo (2).git (fetch)',
					'tabbed\tfile:///path/with\ttab/repo.git (fetch)',
				].join('\n') + '\n',
			}];
			const service = store.add(createMockService(expectations));

			const remotes = await service.getFetchRemotes('remotes-op', '/repo');

			assert.deepStrictEqual(remotes, [
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' },
				{ name: 'upstream', fetchUrl: 'git@github.com:upstream/vscode.git' },
				{ name: 'local', fetchUrl: '/Users/dev/my project/repo (2).git' },
				{ name: 'tabbed', fetchUrl: 'file:///path/with\ttab/repo.git' },
			]);
			assert.strictEqual(expectations.length, 0);
		});

		test('returns an empty list when no remotes are configured', async () => {
			const expectations: IExecFileExpectation[] = [{ args: ['remote', '-v'], stdout: '' }];
			const service = store.add(createMockService(expectations));

			assert.deepStrictEqual(await service.getFetchRemotes('remotes-empty', '/repo'), []);
			assert.strictEqual(expectations.length, 0);
		});
	});

	suite('getUpstreamRemote', () => {
		test('returns the tracked upstream remote, ignoring local "." tracking and detached HEAD', async () => {
			const trackedExpectations: IExecFileExpectation[] = [
				{ args: ['symbolic-ref', '--quiet', 'HEAD'], stdout: 'refs/heads/feature/x\n' },
				{ args: ['for-each-ref', '--format=%(upstream:remotename)', 'refs/heads/feature/x'], stdout: 'team/upstream\n' },
			];
			const localTrackingExpectations: IExecFileExpectation[] = [
				{ args: ['symbolic-ref', '--quiet', 'HEAD'], stdout: 'refs/heads/topic\n' },
				{ args: ['for-each-ref', '--format=%(upstream:remotename)', 'refs/heads/topic'], stdout: '.\n' },
			];
			const noUpstreamExpectations: IExecFileExpectation[] = [
				{ args: ['symbolic-ref', '--quiet', 'HEAD'], stdout: 'refs/heads/local-only\n' },
				{ args: ['for-each-ref', '--format=%(upstream:remotename)', 'refs/heads/local-only'], stdout: '\n' },
			];
			const detachedExpectations: IExecFileExpectation[] = [
				{ args: ['symbolic-ref', '--quiet', 'HEAD'], error: createPullError('detached', '', 1) },
			];

			assert.deepStrictEqual({
				tracked: await store.add(createMockService(trackedExpectations)).getUpstreamRemote('op-1', '/repo'),
				localTracking: await store.add(createMockService(localTrackingExpectations)).getUpstreamRemote('op-2', '/repo'),
				noUpstream: await store.add(createMockService(noUpstreamExpectations)).getUpstreamRemote('op-3', '/repo'),
				detached: await store.add(createMockService(detachedExpectations)).getUpstreamRemote('op-4', '/repo'),
				remaining: [trackedExpectations.length, localTrackingExpectations.length, noUpstreamExpectations.length, detachedExpectations.length],
			}, {
				tracked: 'team/upstream',
				localTracking: undefined,
				noUpstream: undefined,
				detached: undefined,
				remaining: [0, 0, 0, 0],
			});
		});

		test('resolves upstream remote in a real repository and returns undefined when detached or untracked', async () => {
			const parent = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-upstream-'));
			temporaryDirectories.push(parent);
			const remotePath = join(parent, 'upstream.git');
			const repoPath = join(parent, 'repo');
			await fs.mkdir(remotePath);
			await fs.mkdir(repoPath);
			const runGit = async (cwd: string, ...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', cwd, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};
			await runGit(remotePath, 'init', '--bare', '--initial-branch=main');
			await runGit(repoPath, 'init', '--initial-branch=main');
			await runGit(repoPath, 'config', 'user.name', 'VS Code Test');
			await runGit(repoPath, 'config', 'user.email', 'vscode-test@example.com');
			await runGit(repoPath, 'config', 'commit.gpgsign', 'false');
			await fs.writeFile(join(repoPath, 'a.txt'), 'init');
			await runGit(repoPath, 'add', 'a.txt');
			await runGit(repoPath, 'commit', '-m', 'init');
			await runGit(repoPath, 'remote', 'add', 'origin', 'https://github.com/fork/vscode.git');
			await runGit(repoPath, 'remote', 'add', 'upstream', pathToFileURL(remotePath).toString());
			await runGit(repoPath, 'push', '-u', 'upstream', 'main');

			const service = store.add(new LocalGitService(new NullLogService()));
			const tracked = await service.getUpstreamRemote('op-tracked', repoPath);
			await runGit(repoPath, 'checkout', '-b', 'untracked');
			const untracked = await service.getUpstreamRemote('op-untracked', repoPath);
			await runGit(repoPath, 'checkout', '--detach', 'HEAD');
			const detached = await service.getUpstreamRemote('op-detached', repoPath);

			assert.deepStrictEqual({ tracked, untracked, detached }, {
				tracked: 'upstream',
				untracked: undefined,
				detached: undefined,
			});
		}).timeout(20_000);
	});

	suite('commitFiles', () => {
		test('is a no-op when filePaths is empty', async () => {
			const expectations: IExecFileExpectation[] = [];
			const service = store.add(createMockService(expectations));

			await service.commitFiles('empty-op', '/repo', [], 'Empty commit');

			assert.strictEqual(expectations.length, 0);
		});

		test('honors noVerify, signCommit, and requireUserConfig options', async () => {
			for (const { options, expectedCommitArgs } of [
				{
					options: { noVerify: true, signCommit: false },
					expectedCommitArgs: ['-c', 'user.useConfigOnly=true', 'commit', '--no-verify', '--no-gpg-sign', '-m', 'Update file'],
				},
				{
					options: { noVerify: false, signCommit: true, requireUserConfig: true },
					expectedCommitArgs: ['-c', 'user.useConfigOnly=true', 'commit', '-S', '-m', 'Update file'],
				},
				{
					options: { requireUserConfig: false },
					expectedCommitArgs: ['commit', '-m', 'Update file'],
				},
				{
					options: undefined,
					expectedCommitArgs: ['-c', 'user.useConfigOnly=true', 'commit', '-m', 'Update file'],
				},
			]) {
				const expectations: IExecFileExpectation[] = [
					{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
					{ args: ['diff', '--cached', '--no-renames', '--name-only', '-z'], stdout: '' },
					{ args: ['--literal-pathspecs', 'add', '--', '/repo/a.md'] },
					{ args: expectedCommitArgs },
				];
				const service = store.add(createMockService(expectations));

				await service.commitFiles('opts-op', '/repo', ['/repo/a.md'], 'Update file', options);

				assert.strictEqual(expectations.length, 0);
			}
		});

		test('rejects commits when Git user identity is unconfigured and requireUserConfig defaults to true', async () => {
			const parent = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-user-config-'));
			temporaryDirectories.push(parent);
			const repoPath = join(parent, 'repo');
			const emptyGlobalConfig = join(parent, 'empty-gitconfig');
			await fs.mkdir(repoPath);
			await fs.writeFile(emptyGlobalConfig, '');
			await fs.writeFile(join(repoPath, 'a.md'), 'hello');

			const isolatedEnv: NodeJS.ProcessEnv = {
				...process.env,
				GIT_CONFIG_GLOBAL: emptyGlobalConfig,
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_AUTHOR_NAME: undefined,
				GIT_AUTHOR_EMAIL: undefined,
				GIT_COMMITTER_NAME: undefined,
				GIT_COMMITTER_EMAIL: undefined,
			};
			delete isolatedEnv.GIT_AUTHOR_NAME;
			delete isolatedEnv.GIT_AUTHOR_EMAIL;
			delete isolatedEnv.GIT_COMMITTER_NAME;
			delete isolatedEnv.GIT_COMMITTER_EMAIL;

			await execFile('git', ['-C', repoPath, 'init', '--initial-branch=main'], { encoding: 'utf8', env: isolatedEnv });

			const service = store.add(new LocalGitService(new NullLogService(), undefined, undefined, cp.execFile, 250, process.platform, isolatedEnv));
			await assert.rejects(
				() => service.commitFiles('unconfigured-user', repoPath, [join(repoPath, 'a.md')], 'Should require user config', { noVerify: true, signCommit: false }),
				/tell me who you are|no email was given|unable to auto-detect|empty ident name/i,
			);
		}).timeout(20_000);

		test('refuses to commit when unrelated files or partial renames are staged in the index', async () => {
			const expectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				{ args: ['diff', '--cached', '--no-renames', '--name-only', '-z'], stdout: 'src/unrelated.ts\0.github/instructions/a.md\0' },
			];
			const service = store.add(createMockService(expectations));

			await assert.rejects(
				() => service.commitFiles('unrelated-op', '/repo', ['/repo/.github/instructions/a.md'], 'Update'),
				/Cannot commit: 1 staged change\(s\) in the index are not part of the requested files\./
			);
			assert.strictEqual(expectations.length, 0);
		});

		test('allows already-staged files that match or are inside requested paths', async () => {
			const stagedName = isLinux ? '.github/instructions/a.md' : '.github/Instructions/A.md';
			const expectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				{
					args: ['diff', '--cached', '--no-renames', '--name-only', '-z'],
					stdout: `${stagedName}\0.github/skills/my-skill/SKILL.md\0`,
				},
				{ args: ['--literal-pathspecs', 'add', '--', '.github/instructions/a.md', '/repo/.github/skills/my-skill'] },
				{ args: ['-c', 'user.useConfigOnly=true', 'commit', '--no-verify', '--no-gpg-sign', '-m', 'Update'] },
			];
			const service = store.add(createMockService(expectations));

			await service.commitFiles(
				'allowed-staged-op',
				'/repo',
				['.github/instructions/a.md', '/repo/.github/skills/my-skill'],
				'Update',
				{ noVerify: true, signCommit: false },
			);

			assert.strictEqual(expectations.length, 0);
		});

		test('rethrows cancellation errors during commitFiles', async () => {
			const expectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
			];
			const service = store.add(createMockService(expectations));
			const operation = service.commitFiles('cancel-commit', '/repo', ['/repo/a.md'], 'Update');
			const rejected = assert.rejects(operation, isCancellationError);
			await service.cancel('cancel-commit');
			await rejected;
			assert.strictEqual(expectations.length, 1, 'git should not be spawned after cancellation');
		});

		test('treats non-repo, missing untracked path, and nothing-to-commit as no-ops', async () => {
			const notRepoExpectations: IExecFileExpectation[] = [{
				args: ['rev-parse', '--show-toplevel'],
				error: createPullError('fatal: not a git repository', 'fatal: not a git repository (or any of the parent directories): .git'),
			}];
			const missingPathExpectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				{ args: ['diff', '--cached', '--no-renames', '--name-only', '-z'], stdout: '' },
				{
					args: ['--literal-pathspecs', 'add', '--', '/repo/missing.md'],
					error: createPullError('add failed', 'fatal: pathspec \'/repo/missing.md\' did not match any files'),
				},
			];
			const nothingToCommitExpectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				{ args: ['diff', '--cached', '--no-renames', '--name-only', '-z'], stdout: '' },
				{ args: ['--literal-pathspecs', 'add', '--', '/repo/a.md'] },
				{
					args: ['-c', 'user.useConfigOnly=true', 'commit', '-m', 'No changes'],
					stdout: 'On branch main\nnothing to commit, working tree clean\n',
					error: createPullError('Command failed: git commit', '', 1),
				},
			];

			await store.add(createMockService(notRepoExpectations)).commitFiles('op-1', '/non-repo', ['/non-repo/a.md'], 'msg');
			await store.add(createMockService(missingPathExpectations)).commitFiles('op-2', '/repo', ['/repo/missing.md'], 'msg');
			await store.add(createMockService(nothingToCommitExpectations)).commitFiles('op-3', '/repo', ['/repo/a.md'], 'No changes');

			assert.deepStrictEqual({
				notRepoRemaining: notRepoExpectations.length,
				missingPathRemaining: missingPathExpectations.length,
				nothingToCommitRemaining: nothingToCommitExpectations.length,
			}, {
				notRepoRemaining: 0,
				missingPathRemaining: 0,
				nothingToCommitRemaining: 0,
			});
		});

		test('rethrows real git failures such as index.lock', async () => {
			const lockError = createPullError('Unable to create index.lock', 'fatal: Unable to create \'/repo/.git/index.lock\': File exists.');
			const expectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				{ args: ['diff', '--cached', '--no-renames', '--name-only', '-z'], stdout: '' },
				{ args: ['--literal-pathspecs', 'add', '--', '/repo/a.md'] },
				{ args: ['-c', 'user.useConfigOnly=true', 'commit', '-m', 'Update'], error: lockError },
			];
			const service = store.add(createMockService(expectations));

			await assert.rejects(() => service.commitFiles('lock-op', '/repo', ['/repo/a.md'], 'Update'), /index\.lock/);
			assert.strictEqual(expectations.length, 0);
		});

		test('does not swallow real commit failures when the commit message contains a no-op phrase', async () => {
			const commitMessage = 'Fix nothing to commit handling';
			const signingError = createPullError(
				`Command failed: git commit -m ${commitMessage}`,
				'error: gpg failed to sign the data\nfatal: failed to write commit object',
				128,
			);
			const expectations: IExecFileExpectation[] = [
				{ args: ['rev-parse', '--show-toplevel'], stdout: '/repo\n' },
				{ args: ['diff', '--cached', '--no-renames', '--name-only', '-z'], stdout: '' },
				{ args: ['--literal-pathspecs', 'add', '--', '/repo/a.md'] },
				{ args: ['-c', 'user.useConfigOnly=true', 'commit', '-m', commitMessage], error: signingError },
			];
			const service = store.add(createMockService(expectations));

			await assert.rejects(() => service.commitFiles('sign-fail-op', '/repo', ['/repo/a.md'], commitMessage), signingError);
			assert.strictEqual(expectations.length, 0);
		});

		test('stages and commits new, modified, folder, and deleted files in a real repository', async () => {
			const repoPath = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-commit-'));
			temporaryDirectories.push(repoPath);
			const runGit = async (...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', repoPath, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};

			await runGit('init', '--initial-branch=main');
			await runGit('config', 'user.name', 'VS Code Test');
			await runGit('config', 'user.email', 'vscode-test@example.com');
			await runGit('config', 'commit.gpgsign', 'false');

			await fs.writeFile(join(repoPath, 'keep.txt'), 'v1');
			await fs.writeFile(join(repoPath, 'delete-me.txt'), 'bye');
			await fs.writeFile(join(repoPath, 'unrelated.txt'), 'base');
			await runGit('add', '.');
			await runGit('commit', '-m', 'initial');

			const service = store.add(new LocalGitService(new NullLogService()));

			// Stage unrelated change -> commitFiles must refuse without committing
			await fs.writeFile(join(repoPath, 'unrelated.txt'), 'staged unrelated');
			await runGit('add', 'unrelated.txt');
			await fs.writeFile(join(repoPath, 'keep.txt'), 'v2');
			await assert.rejects(
				() => service.commitFiles('op-refuse', repoPath, [join(repoPath, 'keep.txt')], 'should fail', { noVerify: true, signCommit: false }),
				/Cannot commit: 1 staged change\(s\)/
			);

			// Unstage unrelated file (leave it modified in working tree) -> commitFiles commits only requested files
			await runGit('reset', 'HEAD', '--', 'unrelated.txt');
			const skillDir = join(repoPath, '.github', 'skills', 's1');
			await fs.mkdir(skillDir, { recursive: true });
			await fs.writeFile(join(skillDir, 'SKILL.md'), 'skill content');
			await fs.unlink(join(repoPath, 'delete-me.txt'));

			await service.commitFiles(
				'op-commit',
				repoPath,
				[join(repoPath, 'keep.txt'), skillDir, join(repoPath, 'delete-me.txt')],
				'Update files',
				{ noVerify: true, signCommit: false },
			);

			// Calling again with unchanged files while unrelated.txt still has unstaged changes is a no-op
			const headAfterCommit = await runGit('rev-parse', 'HEAD');
			await service.commitFiles('op-noop', repoPath, [join(repoPath, 'keep.txt')], 'No-op commit', { noVerify: true, signCommit: false });

			// Staged rename where only destination is requested must be refused
			await runGit('mv', 'keep.txt', 'renamed.txt');
			await assert.rejects(
				() => service.commitFiles('op-rename-refuse', repoPath, [join(repoPath, 'renamed.txt')], 'Partial rename', { noVerify: true, signCommit: false }),
				/Cannot commit: 1 staged change\(s\)/
			);

			assert.deepStrictEqual({
				headUnchangedOnNoOp: await runGit('rev-parse', 'HEAD') === headAfterCommit,
				lastSubject: await runGit('log', '-1', '--pretty=%s'),
				committedFiles: (await runGit('show', '--pretty=', '--name-status', headAfterCommit)).split(/\r?\n/).sort(),
			}, {
				headUnchangedOnNoOp: true,
				lastSubject: 'Update files',
				committedFiles: [
					'A\t.github/skills/s1/SKILL.md',
					'D\tdelete-me.txt',
					'M\tkeep.txt',
				],
			});
		}).timeout(20_000);

		test('recognizes already-staged modified and deleted files passed via a symlinked prefix when repoPath is canonical', async () => {
			const parent = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-symlink-'));
			temporaryDirectories.push(parent);
			const canonicalParent = await fs.realpath(parent);
			const realRepo = join(canonicalParent, 'real-repo');
			const symRepo = join(canonicalParent, 'sym-repo');
			await fs.mkdir(realRepo);
			try {
				await fs.symlink(realRepo, symRepo, 'junction');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'EPERM') {
					return; // Symlink creation requires elevated privileges on some Windows setups
				}
				throw error;
			}

			const runGit = async (...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', realRepo, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};
			await runGit('init', '--initial-branch=main');
			await runGit('config', 'user.name', 'VS Code Test');
			await runGit('config', 'user.email', 'vscode-test@example.com');
			await runGit('config', 'commit.gpgsign', 'false');

			await fs.writeFile(join(realRepo, 'keep.txt'), 'v1');
			await fs.mkdir(join(realRepo, 'nested'));
			await fs.writeFile(join(realRepo, 'nested', 'delete-me.txt'), 'bye');
			await runGit('add', '.');
			await runGit('commit', '-m', 'initial');

			// Pre-stage both a modified file and a deleted file (in a deleted nested folder)
			await fs.writeFile(join(realRepo, 'keep.txt'), 'v2');
			await fs.rm(join(realRepo, 'nested'), { recursive: true, force: true });
			await runGit('add', '-A');

			const service = store.add(new LocalGitService(new NullLogService()));
			await service.commitFiles(
				'op-symlink-staged',
				realRepo,
				[join(symRepo, 'keep.txt'), join(symRepo, 'nested', 'delete-me.txt')],
				'Commit via symlinked paths',
				{ noVerify: true, signCommit: false },
			);

			assert.deepStrictEqual({
				lastSubject: await runGit('log', '-1', '--pretty=%s'),
				committedFiles: (await runGit('show', '--pretty=', '--name-status', 'HEAD')).split(/\r?\n/).sort(),
			}, {
				lastSubject: 'Commit via symlinked paths',
				committedFiles: [
					'D\tnested/delete-me.txt',
					'M\tkeep.txt',
				],
			});
		}).timeout(20_000);

		test('preserves tracked symlink identity when checking staged files', async () => {
			const parent = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-tracked-symlink-'));
			temporaryDirectories.push(parent);
			const canonicalParent = await fs.realpath(parent);
			const realRepo = join(canonicalParent, 'real-repo');
			const symRepo = join(canonicalParent, 'sym-repo');
			await fs.mkdir(realRepo);
			try {
				await fs.symlink(realRepo, symRepo, 'junction');
				await fs.writeFile(join(realRepo, 'target.txt'), 'v1');
				await fs.writeFile(join(realRepo, 'other.txt'), 'other');
				await fs.symlink('target.txt', join(realRepo, 'link.txt'));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'EPERM') {
					return; // Symlink creation requires elevated privileges on some Windows setups
				}
				throw error;
			}

			const runGit = async (...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', realRepo, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};
			await runGit('init', '--initial-branch=main');
			await runGit('config', 'user.name', 'VS Code Test');
			await runGit('config', 'user.email', 'vscode-test@example.com');
			await runGit('config', 'commit.gpgsign', 'false');
			await runGit('add', '.');
			await runGit('commit', '-m', 'initial');

			const service = store.add(new LocalGitService(new NullLogService()));

			// Only target.txt is staged -> requesting link.txt must refuse (both canonical and symlinked repo alias)
			await fs.writeFile(join(realRepo, 'target.txt'), 'v2');
			await runGit('add', 'target.txt');
			await assert.rejects(
				() => service.commitFiles('op-link-refuse-real', realRepo, [join(realRepo, 'link.txt')], 'should fail', { noVerify: true, signCommit: false }),
				/Cannot commit: 1 staged change\(s\)/
			);
			await assert.rejects(
				() => service.commitFiles('op-link-refuse-sym', realRepo, [join(symRepo, 'link.txt')], 'should fail', { noVerify: true, signCommit: false }),
				/Cannot commit: 1 staged change\(s\)/
			);

			// Unstage target.txt and stage a change to link.txt itself -> requesting link.txt must succeed
			await runGit('reset', 'HEAD', '--', 'target.txt');
			await fs.unlink(join(realRepo, 'link.txt'));
			await fs.symlink('other.txt', join(realRepo, 'link.txt'));
			await runGit('add', 'link.txt');

			await service.commitFiles(
				'op-link-commit',
				realRepo,
				[join(symRepo, 'link.txt')],
				'Update tracked symlink',
				{ noVerify: true, signCommit: false },
			);

			assert.deepStrictEqual({
				lastSubject: await runGit('log', '-1', '--pretty=%s'),
				committedFiles: (await runGit('show', '--pretty=', '--name-status', 'HEAD')).split(/\r?\n/),
			}, {
				lastSubject: 'Update tracked symlink',
				committedFiles: ['M\tlink.txt'],
			});
		}).timeout(20_000);

		test('treats pathspec metacharacters literally when staging files', async () => {
			const repoPath = await fs.mkdtemp(join(tmpdir(), 'vscode-local-git-literal-'));
			temporaryDirectories.push(repoPath);
			const runGit = async (...args: string[]): Promise<string> => {
				const { stdout } = await execFile('git', ['-C', repoPath, ...args], { encoding: 'utf8' });
				return stdout.trim();
			};

			await runGit('init', '--initial-branch=main');
			await runGit('config', 'user.name', 'VS Code Test');
			await runGit('config', 'user.email', 'vscode-test@example.com');
			await runGit('config', 'commit.gpgsign', 'false');

			await fs.writeFile(join(repoPath, 'a.md'), 'v1');
			await runGit('add', 'a.md');
			await runGit('commit', '-m', 'initial');
			const initialHead = await runGit('rev-parse', 'HEAD');

			// Modify a.md and request missing literal "[ab].md" -> must be a no-op and leave a.md unstaged
			await fs.writeFile(join(repoPath, 'a.md'), 'v2');
			const service = store.add(new LocalGitService(new NullLogService()));
			await service.commitFiles('op-missing-meta', repoPath, [join(repoPath, '[ab].md')], 'Should not commit a.md', { noVerify: true, signCommit: false });
			const headAfterMissing = await runGit('rev-parse', 'HEAD');
			const stagedAfterMissing = await runGit('diff', '--cached', '--name-only');

			// Request missing literal "[ab].md" alongside a real file -> per-path retry must also stay literal and leave a.md unstaged
			await fs.writeFile(join(repoPath, 'other.md'), 'other');
			await service.commitFiles('op-retry-meta', repoPath, [join(repoPath, '[ab].md'), join(repoPath, 'other.md')], 'Add other without matching glob', { noVerify: true, signCommit: false });
			const retryCommittedFiles = (await runGit('show', '--pretty=', '--name-status', 'HEAD')).split(/\r?\n/);

			// Create literal "[ab].md" -> must stage and commit only "[ab].md", leaving a.md modified in working tree
			await fs.writeFile(join(repoPath, '[ab].md'), 'literal file');
			await service.commitFiles('op-literal-meta', repoPath, [join(repoPath, '[ab].md')], 'Add literal metacharacter file', { noVerify: true, signCommit: false });

			assert.deepStrictEqual({
				headUnchangedOnMissing: headAfterMissing === initialHead,
				stagedAfterMissing,
				retryCommittedFiles,
				lastSubject: await runGit('log', '-1', '--pretty=%s'),
				committedFiles: (await runGit('show', '--pretty=', '--name-status', 'HEAD')).split(/\r?\n/),
				unstagedFiles: (await runGit('diff', '--name-only')).split(/\r?\n/),
			}, {
				headUnchangedOnMissing: true,
				stagedAfterMissing: '',
				retryCommittedFiles: ['A\tother.md'],
				lastSubject: 'Add literal metacharacter file',
				committedFiles: ['A\t[ab].md'],
				unstagedFiles: ['a.md'],
			});
		}).timeout(20_000);

		test('cancelling a multi-step operation between steps aborts without launching the next git command', async () => {
			let stepCount = 0;
			const execFileStub = ((_command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				stepCount++;
				assert.deepStrictEqual(args, ['rev-parse', '--show-toplevel']);
				queueMicrotask(() => {
					callback(null, '/repo\n', '');
					// Cancel immediately after step 1 resolves, before step 2 spawns
					void service.cancel('cancel-between-steps');
				});
				return { kill: () => true } as cp.ChildProcess;
			}) as typeof cp.execFile;

			const service = store.add(new LocalGitService(new NullLogService(), undefined, undefined, execFileStub, 250, 'linux'));

			await assert.rejects(() => service.commitFiles('cancel-between-steps', '/repo', ['/repo/a.md'], 'Update'), isCancellationError);
			assert.strictEqual(stepCount, 1);
		});
	});
});
