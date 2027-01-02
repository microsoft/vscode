/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Integration tests for {@link AgentHostGitService} that spawn real `git` against
 * temporary on-disk repositories. Kept out of the unit-test suite because they
 * require `git` on PATH and do real filesystem and process work — same split as
 * the git extension (pure parser tests in `git.test.ts`, on-disk tests in
 * `smoke.test.ts`).
 *
 * Run via `scripts/test-integration.sh`.
 */

import assert from 'assert';
import * as cp from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'fs';
import { rm } from 'fs/promises';
import { createServer, type Socket } from 'net';
import { tmpdir } from 'os';
import { NullLogService } from '../../../log/common/log.js';
import { join, relative } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { FileService } from '../../../files/common/fileService.js';
import { Schemas } from '../../../../base/common/network.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { CheckoutBlockedByLocalChangesError, GitRefType, type IAddWorktreeResult } from '../../common/agentHostGitService.js';
import type { ISessionGitState } from '../../common/state/sessionState.js';
import { AgentHostGitService, MAX_TEMP_INDEX_UNTRACKED_PATHS } from '../../node/agentHostGitService.js';
import { parseGitBlobUri } from '../../node/gitDiffContent.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { GitRepositoryRootsContribution } from '../../node/chatContributions/gitRepositoryRoots/gitRepositoryRootsContribution.js';
import type { IAgentHostChatContributionContext, ITurnEnd } from '../../common/agentHostChatContributionsService.js';

class TestLogService extends NullLogService {
	readonly warnings: string[] = [];
	readonly commands: string[] = [];
	repositoryRootLookups = 0;

	override trace(message: string): void {
		this.commands.push(message);
		if (message === '[agentHostGitService] > git rev-parse --show-toplevel') {
			this.repositoryRootLookups++;
		}
	}

	override warn(message: string): void {
		this.warnings.push(message);
	}
}

function createGitService(disposables: Pick<DisposableStore, 'add'>, logService: NullLogService = new NullLogService(), ctor: typeof AgentHostGitService = AgentHostGitService): AgentHostGitService {
	const fileService = disposables.add(new FileService(logService));
	disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(logService))));
	const env: Partial<INativeEnvironmentService> = { tmpDir: URI.file(tmpdir()) };
	return new ctor(fileService, env as INativeEnvironmentService, logService);
}

/** Times git commands out after 300ms by default, so that tests can observe the default timeout quickly. */
class ShortTimeoutGitService extends AgentHostGitService {
	protected override readonly _defaultTimeoutMs = 300;
}

/** Runs git as if the user's environment selected French, which translates the lock file message, unlike German. */
class FrenchLocaleGitService extends AgentHostGitService {
	protected override _spawnGit(workingDirectory: URI, args: readonly string[], options?: { readonly env?: Record<string, string> }): Promise<string | undefined> {
		return super._spawnGit(workingDirectory, args, { ...options, env: { LANGUAGE: 'fr', LC_ALL: 'fr_FR.UTF-8', ...options?.env } });
	}
}

async function rmDirWithRetry(path: string | undefined): Promise<void> {
	if (!path) {
		return;
	}
	try {
		// TODO(deepak1556): workaround till a Node.js version with fix for
		// https://github.com/nodejs/node/issues/64374.
		// Promise-based rm clears Windows read-only attributes, unlike rmSync
		// in Electron libc++ build.
		await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	} catch { /* best-effort temp cleanup */ }
}

/** Creates the repository `<root>/parent`, which checks out the repository `<root>/sub` as the submodule `lib`, and returns its path. */
function initRepositoryWithSubmodule(root: string): string {
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
	const run = (cwd: string, ...args: string[]) => cp.execFileSync('git', args, { cwd, env, stdio: 'pipe' });
	const sub = join(root, 'sub');
	const parent = join(root, 'parent');
	mkdirSync(sub);
	mkdirSync(parent);
	run(sub, 'init', '-q', '-b', 'main');
	writeFileSync(join(sub, 'lib.txt'), 'lib\n');
	mkdirSync(join(sub, 'old'));
	writeFileSync(join(sub, 'old', 'gone.txt'), 'gone\n');
	run(sub, 'add', '.');
	run(sub, '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'sub');
	run(parent, 'init', '-q', '-b', 'main');
	writeFileSync(join(parent, 'README.md'), 'readme\n');
	run(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'lib');
	run(parent, 'add', '.');
	run(parent, '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'init');
	return parent;
}

suite('AgentHostGitService - getRepositoryRoot (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string;
	let service: AgentHostGitService;
	let logService: TestLogService;

	setup(() => {
		tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-git-root-')));
		logService = new TestLogService();
		service = createGitService(disposables, logService);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	function initRepository(directory: string): string {
		cp.execFileSync('git', ['init', '-q'], { cwd: directory, stdio: 'pipe' });
		return URI.file(cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: directory, encoding: 'utf8' }).trim()).fsPath;
	}

	async function fillRootCache(prefix: string): Promise<void> {
		for (let index = 0; index < 110; index++) {
			const directory = join(tmpRoot, `${prefix}-${index}`);
			mkdirSync(directory);
			await service.getRepositoryRoot(URI.file(directory));
		}
	}

	(hasGit ? test : test.skip)('shares concurrent successful lookups and caches the root', async () => {
		const expectedRoot = initRepository(tmpRoot);
		const directory = URI.file(tmpRoot);
		const roots = await Promise.all(Array.from({ length: 20 }, () => service.getRepositoryRoot(directory)));
		const cachedRoot = await service.getRepositoryRoot(directory);

		assert.deepStrictEqual({
			roots: roots.map(root => root?.fsPath),
			cachedRoot: cachedRoot?.fsPath,
			lookups: logService.repositoryRootLookups,
		}, {
			roots: Array.from({ length: 20 }, () => expectedRoot),
			cachedRoot: expectedRoot,
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('shares concurrent lookups for a non-git directory', async () => {
		const roots = await Promise.all(Array.from({ length: 20 }, () => service.getRepositoryRoot(URI.file(tmpRoot))));

		assert.deepStrictEqual({ roots, lookups: logService.repositoryRootLookups }, {
			roots: Array.from({ length: 20 }, () => undefined),
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('caches a non-git directory after the previous lookup settles', async () => {
		const first = await service.getRepositoryRoot(URI.file(tmpRoot));
		const second = await service.getRepositoryRoot(URI.file(tmpRoot));

		assert.deepStrictEqual({ first, second, lookups: logService.repositoryRootLookups }, {
			first: undefined,
			second: undefined,
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('discovers a repository initialized after explicitly refreshing a negative lookup', async () => {
		const before = await service.getRepositoryRoot(URI.file(tmpRoot));
		const expectedRoot = initRepository(tmpRoot);
		const cached = await service.getRepositoryRoot(URI.file(tmpRoot));
		const refreshed = await service.getRepositoryRoot(URI.file(tmpRoot), { refreshIfNone: true });
		const after = await service.getRepositoryRoot(URI.file(tmpRoot));

		assert.deepStrictEqual({ before, cached, refreshed: refreshed?.fsPath, after: after?.fsPath, lookups: logService.repositoryRootLookups }, {
			before: undefined,
			cached: undefined,
			refreshed: expectedRoot,
			after: expectedRoot,
			lookups: 2,
		});
	});

	(hasGit ? test : test.skip)('discovery from a subdirectory replaces a negative cache entry for its repository root', async () => {
		const directory = URI.file(tmpRoot);
		const nestedPath = join(tmpRoot, 'nested');
		mkdirSync(nestedPath);
		const before = await service.getRepositoryRoot(directory);
		const expectedRoot = initRepository(tmpRoot);
		const nestedRoot = await service.getRepositoryRoot(URI.file(nestedPath));
		const root = await service.getRepositoryRoot(URI.file(expectedRoot));

		assert.deepStrictEqual({ before, nestedRoot: nestedRoot?.fsPath, root: root?.fsPath, lookups: logService.repositoryRootLookups }, {
			before: undefined,
			nestedRoot: expectedRoot,
			root: expectedRoot,
			lookups: 2,
		});
	});

	(hasGit ? test : test.skip)('does not cache failed lookups and retries after the directory is created', async () => {
		const directoryPath = join(tmpRoot, 'missing');
		const directory = URI.file(directoryPath);
		const before = await service.getRepositoryRoot(directory);
		mkdirSync(directoryPath);
		const expectedRoot = initRepository(directoryPath);
		const after = await service.getRepositoryRoot(directory);

		assert.deepStrictEqual({ before, after: after?.fsPath, lookups: logService.repositoryRootLookups }, {
			before: undefined,
			after: expectedRoot,
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('does not spawn git or warn for a missing directory, including with refreshIfNone', async () => {
		const directory = URI.file(join(tmpRoot, 'deleted-worktree'));
		const availability = service.hasGitRoot(directory);
		const results = [
			await service.getRepositoryRoot(directory),
			await service.getRepositoryRoot(directory, { refreshIfNone: true }),
			await service.getRepositoryRoot(directory, { refreshIfNone: true }),
		];

		assert.deepStrictEqual({ results, availability: availability.get(), lookups: logService.repositoryRootLookups, warnings: logService.warnings }, {
			results: [undefined, undefined, undefined],
			availability: undefined,
			lookups: 0,
			warnings: [],
		});
	});

	(hasGit ? test : test.skip)('treats a path below a regular file as missing', async () => {
		writeFileSync(join(tmpRoot, 'file'), '');
		const root = await service.getRepositoryRoot(URI.file(join(tmpRoot, 'file', 'nested')), { refreshIfNone: true });

		assert.deepStrictEqual({ root, lookups: logService.repositoryRootLookups, warnings: logService.warnings }, {
			root: undefined,
			lookups: 0,
			warnings: [],
		});
	});

	(hasGit ? test : test.skip)('picks up a worktree recreated at the same path after it was missing', async () => {
		const directoryPath = join(tmpRoot, 'recreated');
		const directory = URI.file(directoryPath);
		const whileMissing = await service.getRepositoryRoot(directory, { refreshIfNone: true });
		mkdirSync(directoryPath);
		const asPlainDirectory = await service.getRepositoryRoot(directory, { refreshIfNone: true });
		const expectedRoot = initRepository(directoryPath);
		const asRepository = await service.getRepositoryRoot(directory, { refreshIfNone: true });

		assert.deepStrictEqual({ whileMissing, asPlainDirectory, asRepository: asRepository?.fsPath, lookups: logService.repositoryRootLookups }, {
			whileMissing: undefined,
			asPlainDirectory: undefined,
			asRepository: expectedRoot,
			lookups: 2,
		});
	});

	(hasGit ? test : test.skip)('does not cache a missing directory as a non-repository', async () => {
		const directoryPath = join(tmpRoot, 'later-created');
		const directory = URI.file(directoryPath);
		const availability = service.hasGitRoot(directory);
		await service.getRepositoryRoot(directory, { refreshIfNone: true });
		mkdirSync(directoryPath);
		const expectedRoot = initRepository(directoryPath);
		const root = await service.getRepositoryRoot(directory);

		assert.deepStrictEqual({ root: root?.fsPath, availability: availability.get(), lookups: logService.repositoryRootLookups }, {
			root: expectedRoot,
			availability: true,
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('GitRepositoryRootsContribution only probes existing working directories', async () => {
		const repositoryPath = join(tmpRoot, 'repo');
		const plainPath = join(tmpRoot, 'plain');
		mkdirSync(repositoryPath);
		mkdirSync(plainPath);
		const expectedRoot = initRepository(repositoryPath);
		const directories = [
			URI.file(repositoryPath).toString(),
			URI.file(join(tmpRoot, 'missing-1')).toString(),
			URI.file(plainPath).toString(),
			URI.file(join(tmpRoot, 'missing-2')).toString(),
		];
		class TestConfigurationService extends mock<IAgentConfigurationService>() {
			override getEffectiveWorkingDirectories(): readonly string[] {
				return directories;
			}
		}
		const context: IAgentHostChatContributionContext = {
			contributionId: GitRepositoryRootsContribution.id,
			memento: () => { throw new Error('unused'); },
			deleteMemento: () => { throw new Error('unused'); },
		};
		const contribution = disposables.add(new GitRepositoryRootsContribution(context, service, new TestConfigurationService(), logService));

		const turnEnd: ITurnEnd = { session: 'agenthost:/session', channel: 'agenthost:/session', turnId: undefined, reason: { kind: 'success' } };
		contribution.onTurnEnd(turnEnd);
		contribution.onTurnEnd(turnEnd);
		const roots = await Promise.all(directories.map(directory => service.getRepositoryRoot(URI.parse(directory))));

		assert.deepStrictEqual({ roots: roots.map(root => root?.fsPath), lookups: logService.repositoryRootLookups, resolveFailures: logService.warnings.filter(warning => warning.includes('Failed to resolve repository root')) }, {
			roots: [expectedRoot, undefined, undefined, undefined],
			lookups: 2,
			resolveFailures: [],
		});
	});

	(hasGit ? test : test.skip)('observable availability distinguishes unknown, a non-repository, and git init', async () => {
		const directory = URI.file(tmpRoot);
		const availability = service.hasGitRoot(directory);
		const values: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => { values.push(availability.read(reader)); }));

		await service.getRepositoryRoot(directory);
		initRepository(tmpRoot);
		await service.getRepositoryRoot(directory, { refreshIfNone: true });
		await service.getRepositoryRoot(directory, { refreshIfNone: true });

		assert.deepStrictEqual({ values, current: availability.get(), lookups: logService.repositoryRootLookups }, {
			values: [undefined, false, true],
			current: true,
			lookups: 2,
		});
	});

	(hasGit ? test : test.skip)('uncached descendants observe a known ancestor root without another probe', async () => {
		const repositoryRoot = URI.file(initRepository(tmpRoot));
		const descendant = URI.joinPath(repositoryRoot, 'src', 'nested');
		const availability = service.hasGitRoot(descendant);
		const values: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => { values.push(availability.read(reader)); }));
		await service.getRepositoryRoot(URI.file(tmpRoot));

		assert.deepStrictEqual({ values, lookups: logService.repositoryRootLookups }, { values: [undefined, true], lookups: 1 });
	});

	(hasGit ? test : test.skip)('a cached negative ancestor does not classify an unqueried descendant as non-git', async () => {
		await service.getRepositoryRoot(URI.file(tmpRoot));

		assert.strictEqual(service.hasGitRoot(URI.file(join(tmpRoot, 'nested'))).get(), undefined);
	});

	(hasGit ? test : test.skip)('an exact non-worktree result takes precedence over an inferred ancestor root', async () => {
		const repositoryRoot = URI.file(initRepository(tmpRoot));
		await service.getRepositoryRoot(URI.file(tmpRoot));
		const gitDirectory = URI.joinPath(repositoryRoot, '.git');
		const before = service.hasGitRoot(gitDirectory).get();
		await service.getRepositoryRoot(gitDirectory);

		assert.deepStrictEqual({ before, after: service.hasGitRoot(gitDirectory).get() }, { before: true, after: false });
	});

	(hasGit ? test : test.skip)('an inconclusive probe leaves observable availability unknown and remains retryable', async () => {
		const directoryPath = join(tmpRoot, 'missing-observable');
		const directory = URI.file(directoryPath);
		const availability = service.hasGitRoot(directory);
		const values: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => { values.push(availability.read(reader)); }));

		await service.getRepositoryRoot(directory);
		mkdirSync(directoryPath);
		initRepository(directoryPath);
		await service.getRepositoryRoot(directory);

		assert.deepStrictEqual({ values, lookups: logService.repositoryRootLookups }, { values: [undefined, true], lookups: 1 });
	});

	(hasGit ? test : test.skip)('a failed negative refresh changes availability to unknown instead of retaining false', async () => {
		const directory = URI.file(tmpRoot);
		const availability = service.hasGitRoot(directory);
		const values: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => { values.push(availability.read(reader)); }));
		await service.getRepositoryRoot(directory);
		const fs = await import('fs/promises');
		await fs.writeFile(join(tmpRoot, '.git'), 'invalid gitfile\n');
		await service.getRepositoryRoot(directory, { refreshIfNone: true });
		await fs.unlink(join(tmpRoot, '.git'));
		initRepository(tmpRoot);
		await service.getRepositoryRoot(directory);

		assert.deepStrictEqual(values, [undefined, false, undefined, true]);
	});

	(hasGit ? test : test.skip)('reading unresolved derived availability does not populate or evict the cache', async () => {
		const directory = URI.file(tmpRoot);
		await service.getRepositoryRoot(directory);
		for (let index = 0; index < 200; index++) {
			service.hasGitRoot(URI.file(join(tmpRoot, `unknown-${index}`))).get();
		}
		await service.getRepositoryRoot(directory);

		assert.strictEqual(logService.repositoryRootLookups, 1);
	});

	(hasGit ? test : test.skip)('observed handles become unknown after cache eviction and recover on rediscovery', async () => {
		const directoryPath = join(tmpRoot, 'observed-root');
		mkdirSync(directoryPath);
		const directory = URI.file(directoryPath);
		const first = service.hasGitRoot(directory);
		const second = service.hasGitRoot(directory);
		const values: (boolean | undefined)[] = [];
		const firstObserver = disposables.add(autorun(reader => { values.push(first.read(reader)); }));
		const secondObserver = disposables.add(autorun(reader => { second.read(reader); }));
		await service.getRepositoryRoot(directory);
		await fillRootCache('unobserved');
		firstObserver.dispose();
		initRepository(directoryPath);
		await service.getRepositoryRoot(directory, { refreshIfNone: true });
		const whileObserved = second.get();
		secondObserver.dispose();
		await fillRootCache('evicted');

		assert.deepStrictEqual({
			values,
			whileObserved,
			afterEviction: first.get(),
		}, {
			values: [undefined, false, undefined],
			whileObserved: true,
			afterEviction: undefined,
		});
	}).timeout(30_000);

	(hasGit ? test : test.skip)('a handle resubscribed after cache eviction observes future discovery', async () => {
		const directory = URI.file(tmpRoot);
		const availability = service.hasGitRoot(directory);
		const firstObserver = disposables.add(autorun(reader => { availability.read(reader); }));
		await service.getRepositoryRoot(directory);
		firstObserver.dispose();
		await fillRootCache('handle');
		const values: (boolean | undefined)[] = [];
		disposables.add(autorun(reader => { values.push(availability.read(reader)); }));
		initRepository(tmpRoot);

		await service.getRepositoryRoot(directory);

		assert.deepStrictEqual(values, [undefined, true]);
	}).timeout(30_000);

	(hasGit ? test : test.skip)('shares a negative result with forced refreshes requested during an in-flight lookup', async () => {
		const directory = URI.file(tmpRoot);
		const first = service.getRepositoryRoot(directory);
		const refreshed = service.getRepositoryRoot(directory, { refreshIfNone: true });
		const subsequent = service.getRepositoryRoot(directory);
		const roots = await Promise.all([first, refreshed, subsequent]);

		assert.deepStrictEqual({ roots, lookups: logService.repositoryRootLookups }, {
			roots: [undefined, undefined, undefined],
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('does not cache malformed repository errors', async () => {
		const fs = await import('fs/promises');
		await fs.writeFile(join(tmpRoot, '.git'), 'invalid gitfile\n');
		const before = await service.getRepositoryRoot(URI.file(tmpRoot));
		await fs.unlink(join(tmpRoot, '.git'));
		const expectedRoot = initRepository(tmpRoot);
		const after = await service.getRepositoryRoot(URI.file(tmpRoot));

		assert.deepStrictEqual({ before, after: after?.fsPath, lookups: logService.repositoryRootLookups }, {
			before: undefined,
			after: expectedRoot,
			lookups: 2,
		});
	});

	(hasGit ? test : test.skip)('caches a bare repository as having no working-tree root', async () => {
		cp.execFileSync('git', ['init', '--bare', '-q', join(tmpRoot, '.git')], { stdio: 'pipe' });
		const first = await service.getRepositoryRoot(URI.file(tmpRoot));
		const second = await service.getRepositoryRoot(URI.file(tmpRoot));

		assert.deepStrictEqual({ first, second, lookups: logService.repositoryRootLookups }, {
			first: undefined,
			second: undefined,
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('refreshIfNone preserves a cached positive root even if the repository is removed', async () => {
		const expectedRoot = initRepository(tmpRoot);
		const directory = URI.file(tmpRoot);
		const before = await service.getRepositoryRoot(directory);
		await rmDirWithRetry(join(tmpRoot, '.git'));
		const refreshed = await service.getRepositoryRoot(directory, { refreshIfNone: true });
		const after = await service.getRepositoryRoot(directory);

		assert.deepStrictEqual({ before: before?.fsPath, refreshed: refreshed?.fsPath, after: after?.fsPath, lookups: logService.repositoryRootLookups }, {
			before: expectedRoot,
			refreshed: expectedRoot,
			after: expectedRoot,
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('concurrent refreshIfNone requests reuse a positive root discovered in flight', async () => {
		const expectedRoot = initRepository(tmpRoot);
		const directory = URI.file(tmpRoot);
		const roots = await Promise.all(Array.from({ length: 20 }, () => service.getRepositoryRoot(directory, { refreshIfNone: true })));

		assert.deepStrictEqual({ roots: roots.map(root => root?.fsPath), lookups: logService.repositoryRootLookups }, {
			roots: Array.from({ length: 20 }, () => expectedRoot),
			lookups: 1,
		});
	});

	(hasGit ? test : test.skip)('keeps concurrent lookups for different directories independent', async () => {
		const firstDirectory = join(tmpRoot, 'first');
		const secondDirectory = join(tmpRoot, 'second');
		mkdirSync(firstDirectory);
		mkdirSync(secondDirectory);
		const firstRoot = initRepository(firstDirectory);
		const secondRoot = initRepository(secondDirectory);
		const roots = await Promise.all([
			service.getRepositoryRoot(URI.file(firstDirectory)),
			service.getRepositoryRoot(URI.file(secondDirectory)),
			service.getRepositoryRoot(URI.file(firstDirectory)),
			service.getRepositoryRoot(URI.file(secondDirectory)),
		]);

		assert.deepStrictEqual({ roots: roots.map(root => root?.fsPath), lookups: logService.repositoryRootLookups }, {
			roots: [firstRoot, secondRoot, firstRoot, secondRoot],
			lookups: 2,
		});
	});
});

suite('AgentHostGitService - getSessionGitState (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	// Skip the on-disk git tests when `git` is not on PATH (e.g. minimal CI).
	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	let logService: TestLogService;

	setup(() => {
		tmpRoot = undefined;
		logService = new TestLogService();
		svc = createGitService(disposables, logService);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	function initRepo(opts?: { remote?: string; baseBranch?: string }): string {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-'));
		const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', opts?.baseBranch ?? 'main');
		run('commit', '-q', '--allow-empty', '-m', 'initial');
		if (opts?.remote) {
			run('remote', 'add', 'origin', opts.remote);
		}
		return tmpRoot!;
	}

	(hasGit ? test : test.skip)('returns undefined for a non-git directory', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-nongit-'));
		tmpRoot = dir;
		const result = await svc!.getSessionGitState(URI.file(dir));
		assert.strictEqual(result, undefined);
	});

	(hasGit ? test : test.skip)('getCurrentBranchName distinguishes a branch from detached HEAD with strict lookup', async () => {
		const dir = initRepo();
		const directory = URI.file(dir);
		const branch = await svc!.getCurrentBranchName(directory, { throwOnError: true });
		cp.execFileSync('git', ['checkout', '--detach', '-q'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual({
			branch,
			detached: await svc!.getCurrentBranchName(directory, { throwOnError: true }),
		}, { branch: 'main', detached: undefined });
	});

	(hasGit ? test : test.skip)('getHEAD resolves attached and detached HEAD', async () => {
		const dir = initRepo();
		const directory = URI.file(dir);
		const attached = await svc!.getHEAD(directory);
		const commit = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
		cp.execFileSync('git', ['checkout', '--detach', '-q'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual({
			attached,
			detached: await svc!.getHEAD(directory),
		}, {
			attached: {
				ref: 'refs/heads/main',
				name: 'main',
				upstream: undefined,
				kind: GitRefType.Head,
			},
			detached: {
				name: commit,
				kind: GitRefType.DetachedHead,
			},
		});
	});

	(hasGit ? test : test.skip)('name-only HEAD reads skip branch details and preserve detached commit names', async () => {
		const dir = initRepo();
		const directory = URI.file(dir);
		const attached = await svc!.getHEAD(directory, { nameOnly: true });
		const commit = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
		cp.execFileSync('git', ['checkout', '--detach', '-q'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual({ attached, detached: await svc!.getHEAD(directory, { nameOnly: true }), commands: logService.commands }, {
			attached: { ref: 'refs/heads/main', name: 'main', kind: GitRefType.Head },
			detached: { name: commit, kind: GitRefType.DetachedHead },
			commands: ['symbolic-ref HEAD', 'symbolic-ref HEAD', 'rev-parse HEAD'].map(command => `[agentHostGitService] > git ${command}`),
		});
	});

	(hasGit ? test : test.skip)('name-only HEAD reads do not treat non-branch symbolic refs as branches', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['tag', 'sample'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/tags/sample'], { cwd: dir, stdio: 'pipe' });
		const directory = URI.file(dir);

		assert.deepStrictEqual({
			full: await svc!.getHEAD(directory),
			nameOnly: await svc!.getHEAD(directory, { nameOnly: true }),
		}, { full: undefined, nameOnly: undefined });
	});

	(hasGit ? test : test.skip)('getHEAD returns undefined for an unborn HEAD', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-unborn-'));
		cp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: tmpRoot, stdio: 'pipe' });

		const directory = URI.file(tmpRoot);
		assert.deepStrictEqual({
			full: await svc!.getHEAD(directory),
			nameOnly: await svc!.getHEAD(directory, { nameOnly: true }),
			commands: logService.commands,
		}, {
			full: undefined,
			nameOnly: { ref: 'refs/heads/main', name: 'main', kind: GitRefType.Head },
			commands: ['symbolic-ref HEAD', 'for-each-ref --format=%(refname)%00%(upstream) refs/heads/main', 'symbolic-ref HEAD'].map(command => `[agentHostGitService] > git ${command}`),
		});
	});

	(hasGit ? test : test.skip)('getCurrentBranchName throws on failed strict lookup without changing best-effort callers', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-nongit-'));
		const directory = URI.file(tmpRoot);

		assert.strictEqual(await svc!.getCurrentBranchName(directory), undefined);
		await assert.rejects(() => svc!.getCurrentBranchName(directory, { throwOnError: true }), /not a git repository/);
	});

	(hasGit ? test : test.skip)('listRefNamesWithOids returns an empty result for a successful strict lookup without matches', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-'));
		cp.execFileSync('git', ['init', '-q'], { cwd: tmpRoot, stdio: 'pipe' });

		assert.deepStrictEqual(await svc!.listRefNamesWithOids(URI.file(tmpRoot), 'refs/agents/session*/reviewed', { throwOnError: true }), []);
	});

	(hasGit ? test : test.skip)('listRefNamesWithOids throws on failed strict lookup without changing best-effort callers', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-nongit-'));
		const directory = URI.file(tmpRoot);

		assert.deepStrictEqual(await svc!.listRefNamesWithOids(directory, 'refs/agents/session*/reviewed'), []);
		await assert.rejects(() => svc!.listRefNamesWithOids(directory, 'refs/agents/session*/reviewed', { throwOnError: true }), /not a git repository/);
	});

	(hasGit ? test : test.skip)('reports branch, github remote and clean state for a fresh repo', async () => {
		const dir = initRepo({ remote: 'https://github.com/owner/repo.git' });
		const result = await svc!.getSessionGitState(URI.file(dir));
		assert.ok(result, 'expected git state');
		assert.strictEqual(result.branchName, 'main');
		assert.strictEqual(result.hasGitRemote, true);
		assert.strictEqual(result.hasGitHubRemote, true);
		assert.strictEqual(result.uncommittedChanges, 0);
		// No upstream configured for the fresh local branch.
		assert.strictEqual(result.upstreamBranchName, undefined);
		assert.strictEqual(result.outgoingChanges, undefined);
		assert.strictEqual(result.incomingChanges, undefined);
	});

	(hasGit ? test : test.skip)('reports the GitHub owner of the branch upstream remote', async () => {
		const dir = initRepo({ remote: 'https://github.com/base-owner/repo.git' });
		cp.execFileSync('git', ['remote', 'add', 'fork', 'https://github.com/fork-owner/repo.git'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['update-ref', 'refs/remotes/fork/feature', 'HEAD'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['branch', '--set-upstream-to', 'fork/feature'], { cwd: dir, stdio: 'pipe' });

		const result = await svc!.getSessionGitState(URI.file(dir));
		const branch = await svc!.getBranch(URI.file(dir), 'feature');

		assert.deepStrictEqual({
			githubOwner: result?.githubOwner,
			githubHeadOwner: result?.githubHeadOwner,
			githubRepo: result?.githubRepo,
			upstreamBranchName: result?.upstreamBranchName,
			upstreamRef: branch?.kind === GitRefType.Head
				? branch.upstream?.name
				: undefined,
		}, {
			githubOwner: 'base-owner',
			githubHeadOwner: 'fork-owner',
			githubRepo: 'repo',
			upstreamBranchName: 'fork/feature',
			upstreamRef: 'fork/feature',
		});
	});

	(hasGit ? test : test.skip)('reports the GitHub owner of a branch push remote without an upstream', async () => {
		const dir = initRepo({ remote: 'https://github.com/base-owner/repo.git' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['config', 'branch.feature.remote', 'https://github.com/fork-owner/repo.git'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['config', 'branch.feature.pushremote', 'https://github.com/fork-owner/repo.git'], { cwd: dir, stdio: 'pipe' });

		const result = await svc!.getSessionGitState(URI.file(dir));

		assert.deepStrictEqual({
			githubOwner: result?.githubOwner,
			githubHeadOwner: result?.githubHeadOwner,
			githubRepo: result?.githubRepo,
			upstreamBranchName: result?.upstreamBranchName,
		}, {
			githubOwner: 'base-owner',
			githubHeadOwner: 'fork-owner',
			githubRepo: 'repo',
			upstreamBranchName: undefined,
		});
	});

	(hasGit ? test : test.skip)('resolves the default branch name and remote-tracking start point', async () => {
		const dir = initRepo({ remote: 'https://github.com/microsoft/vscode.git' });
		cp.execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'refs/heads/main'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual({
			legacy: await svc!.getDefaultBranch(URI.file(dir)),
			branch: await svc!.getDefaultBranch2(URI.file(dir)),
		}, {
			legacy: {
				name: 'main',
				startPoint: 'origin/main',
			},
			branch: {
				ref: 'refs/heads/main',
				name: 'main',
				upstream: undefined,
				kind: GitRefType.Head,
			},
		});
	});

	(hasGit ? test : test.skip)('resolves the default branch from a non-origin remote when origin is absent', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/microsoft/vscode.git'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['update-ref', 'refs/remotes/upstream/main', 'refs/heads/main'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['symbolic-ref', 'refs/remotes/upstream/HEAD', 'refs/remotes/upstream/main'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual(await svc!.getDefaultBranch2(URI.file(dir)), {
			ref: 'refs/heads/main',
			name: 'main',
			upstream: undefined,
			kind: GitRefType.Head,
		});
	});

	(hasGit ? test : test.skip)('falls back to the remote branch when the local default branch is missing', async () => {
		const dir = initRepo({ remote: 'https://github.com/microsoft/vscode.git' });
		cp.execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'refs/heads/main'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: dir, stdio: 'pipe' });
		cp.execFileSync('git', ['branch', '-D', 'main'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual(await svc!.getDefaultBranch2(URI.file(dir)), {
			ref: 'refs/remotes/origin/main',
			name: 'origin/main',
			remote: 'origin',
			kind: GitRefType.RemoteHead,
		});
	});

	(hasGit ? test : test.skip)('does not warn when the default remote-tracking ref is missing', async () => {
		const dir = initRepo();

		assert.deepStrictEqual({
			defaultBranch: await svc!.getDefaultBranch(URI.file(dir)),
			warnings: logService.warnings,
		}, {
			defaultBranch: undefined,
			warnings: [],
		});
	});

	(hasGit ? test : test.skip)('falls back to the local branch when the default remote-tracking ref is missing', async () => {
		const dir = initRepo({ remote: 'https://github.com/microsoft/vscode.git' });
		cp.execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: dir, stdio: 'pipe' });

		assert.deepStrictEqual({
			legacy: await svc!.getDefaultBranch(URI.file(dir)),
			branch: await svc!.getDefaultBranch2(URI.file(dir)),
		}, {
			legacy: {
				name: 'main',
				startPoint: 'main',
			},
			branch: {
				ref: 'refs/heads/main',
				name: 'main',
				upstream: undefined,
				kind: GitRefType.Head,
			},
		});
	});

	(hasGit ? test : test.skip)('reports the full ref of the base branch, and the default branch regardless of the configured base branch, in the session git state', async () => {
		const dir = initRepo({ remote: 'https://github.com/microsoft/vscode.git' });
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
		run('branch', 'release');
		run('update-ref', 'refs/remotes/origin/main', 'refs/heads/main');
		run('update-ref', 'refs/remotes/origin/release', 'refs/heads/main');
		run('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
		const defaultBranchFields = (state: ISessionGitState | undefined) => ({
			baseBranchName: state?.baseBranchName,
			baseBranchRef: state?.baseBranchRef,
			defaultBranchName: state?.defaultBranchName,
			defaultRemoteBranchName: state?.defaultRemoteBranchName,
		});

		const detected = defaultBranchFields(await svc!.getSessionGitState(URI.file(dir)));
		const configured = defaultBranchFields(await svc!.getSessionGitState(URI.file(dir), 'release'));
		const configuredRemote = defaultBranchFields(await svc!.getSessionGitState(URI.file(dir), 'origin/main'));
		const configuredRef = defaultBranchFields(await svc!.getSessionGitState(URI.file(dir), 'refs/remotes/origin/release'));
		const removedRemoteRef = defaultBranchFields(await svc!.getSessionGitState(URI.file(dir), 'refs/remotes/upstream/main'));
		// `origin/HEAD` outlives its target when the remote renames its default branch.
		run('update-ref', '-d', 'refs/remotes/origin/main');
		const dangling = defaultBranchFields(await svc!.getSessionGitState(URI.file(dir)));

		assert.deepStrictEqual({ detected, configured, configuredRemote, configuredRef, removedRemoteRef, dangling }, {
			detected: { baseBranchName: 'main', baseBranchRef: 'refs/remotes/origin/main', defaultBranchName: 'main', defaultRemoteBranchName: 'origin/main' },
			configured: { baseBranchName: 'release', baseBranchRef: 'refs/heads/release', defaultBranchName: 'main', defaultRemoteBranchName: 'origin/main' },
			configuredRemote: { baseBranchName: 'main', baseBranchRef: 'refs/remotes/origin/main', defaultBranchName: 'main', defaultRemoteBranchName: 'origin/main' },
			configuredRef: { baseBranchName: 'release', baseBranchRef: 'refs/remotes/origin/release', defaultBranchName: 'main', defaultRemoteBranchName: 'origin/main' },
			removedRemoteRef: { baseBranchName: undefined, baseBranchRef: 'refs/remotes/upstream/main', defaultBranchName: 'main', defaultRemoteBranchName: 'origin/main' },
			dangling: { baseBranchName: 'main', baseBranchRef: 'refs/heads/main', defaultBranchName: 'main', defaultRemoteBranchName: undefined },
		});
	});

	(hasGit ? test : test.skip)('resolves a recorded base branch the way git does, and the local branch Merge merges into', async () => {
		const dir = initRepo({ remote: 'https://github.com/microsoft/vscode.git' });
		const directory = URI.file(dir);
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
		run('remote', 'add', 'fork/me', 'https://github.com/me/vscode.git');
		run('update-ref', 'refs/remotes/origin/main', 'HEAD');
		run('update-ref', 'refs/remotes/fork/me/release/1.90', 'HEAD');
		const resolve = (baseBranch: string) => svc!.resolveBaseBranch(directory, baseBranch);
		const originMain = { kind: 'remote', ref: 'refs/remotes/origin/main', remote: 'origin', branch: 'main' } as const;
		const forkRelease = { kind: 'remote', ref: 'refs/remotes/fork/me/release/1.90', remote: 'fork/me', branch: 'release/1.90' } as const;

		const shortRemote = await resolve('origin/main');
		const shortLocal = await resolve('main');
		const fullRemote = await resolve('refs/remotes/fork/me/release/1.90');
		const pruned = await resolve('origin/gone');
		// `main` does not track `origin/main`, but has its name.
		const sameNamedTarget = await svc!.resolveMergeTargetBranch(directory, originMain);
		run('branch', '--no-track', 'dev');
		run('branch', '--set-upstream-to', 'origin/main', 'dev');
		const trackingTarget = await svc!.resolveMergeTargetBranch(directory, originMain);
		const missingTarget = await svc!.resolveMergeTargetBranch(directory, forkRelease);
		// Like git, a local branch shadows the remote-tracking branch of the same short name.
		run('update-ref', 'refs/heads/origin/main', 'HEAD');
		const ambiguous = await resolve('origin/main');

		assert.deepStrictEqual({ shortRemote, shortLocal, fullRemote, pruned, ambiguous, sameNamedTarget, trackingTarget, missingTarget }, {
			shortRemote: originMain,
			shortLocal: { kind: 'local', ref: 'refs/heads/main', branch: 'main' },
			fullRemote: forkRelease,
			pruned: { kind: 'remote', ref: 'refs/remotes/origin/gone', remote: 'origin', branch: 'gone' },
			ambiguous: { kind: 'local', ref: 'refs/heads/origin/main', branch: 'origin/main' },
			sameNamedTarget: 'main',
			trackingTarget: 'dev',
			missingTarget: undefined,
		});
	});

	(hasGit ? test : test.skip)('counts uncommitted changes', async () => {
		const dir = initRepo({ remote: 'git@gitlab.com:owner/repo.git' });
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'a.txt'), 'hello');
		await fs.writeFile(join(dir, 'b.txt'), 'world');
		const result = await svc!.getSessionGitState(URI.file(dir));
		assert.ok(result);
		assert.strictEqual(result.uncommittedChanges, 2);
		assert.strictEqual(result.hasGitRemote, true);
		assert.strictEqual(result.hasGitHubRemote, false);
	});

	(hasGit ? test : test.skip)('reports when a repository has no remote', async () => {
		const dir = initRepo();
		const result = await svc!.getSessionGitState(URI.file(dir));
		assert.ok(result);
		assert.strictEqual(result.hasGitRemote, false);
	});

	(hasGit ? test : test.skip)('reports no state at all when the status probe fails', async () => {
		const dir = initRepo({ remote: 'https://github.com/owner/repo.git' });
		const before = await svc!.getSessionGitState(URI.file(dir));
		// The repository root is cached from the call above, so the probes still
		// run against a repository that can no longer answer them — the same
		// shape a probe takes when it times out under load. A partial state
		// would be persisted over the branch this session still depends on.
		await rmDirWithRetry(join(dir, '.git'));

		const after = await svc!.getSessionGitState(URI.file(dir));

		assert.deepStrictEqual({ before: before?.branchName, after }, { before: 'main', after: undefined });
	});

	(hasGit ? test : test.skip)('reports outgoingChanges relative to base branch when local branch has no upstream', async () => {
		// Create a bare "remote" repo and set up the working repo so that
		// `refs/remotes/origin/HEAD` exists (required for baseBranchName parsing).
		const remoteDir = mkdtempSync(join(tmpdir(), 'agent-host-remote-'));
		const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
		try {
			cp.execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: remoteDir, env, stdio: 'pipe' });
			tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-'));
			const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
			run('init', '-q', '-b', 'main');
			run('config', 'commit.gpgSign', 'false');
			run('commit', '-q', '--allow-empty', '-m', 'initial');
			run('remote', 'add', 'origin', `https://github.com/owner/repo.git`);
			// Use a separate "upload" remote pointing at the bare repo to populate
			// the origin/main remote-tracking ref without changing the GitHub URL
			// we're testing for hasGitHubRemote detection.
			run('remote', 'add', 'tmp', remoteDir);
			run('push', '-q', 'tmp', 'main:main');
			// Create the origin/main ref locally without any network round-trip.
			run('update-ref', 'refs/remotes/origin/main', 'refs/heads/main');
			run('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

			// Branch off and add two commits without setting an upstream.
			run('checkout', '-q', '-b', 'feature', '--no-track');
			run('commit', '-q', '--allow-empty', '-m', 'one');
			run('commit', '-q', '--allow-empty', '-m', 'two');

			const result = await svc!.getSessionGitState(URI.file(tmpRoot!));
			assert.ok(result, 'expected git state');
			assert.strictEqual(result.branchName, 'feature');
			assert.strictEqual(result.baseBranchName, 'main');
			assert.strictEqual(result.upstreamBranchName, undefined);
			assert.strictEqual(result.outgoingChanges, 2);
			assert.strictEqual(result.hasBaseBranchChanges, true);
			assert.strictEqual(result.uncommittedChanges, 0);

			run('branch', '-D', 'main');
			const remoteOnlyResult = await svc!.getSessionGitState(URI.file(tmpRoot!));
			assert.strictEqual(remoteOnlyResult?.hasBaseBranchChanges, true);
		} finally {
			await rmDirWithRetry(remoteDir);
		}
	});

	(hasGit ? test : test.skip)('counts commits ahead of the recorded base while Merge availability follows the local base branch', async () => {
		const dir = initRepo({ remote: 'https://github.com/microsoft/vscode.git' });
		const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, stdio: 'pipe' });
		run('update-ref', 'refs/remotes/origin/main', 'HEAD');
		run('checkout', '-q', '-b', 'upstream');
		run('commit', '-q', '--allow-empty', '-m', 'upstream');
		run('update-ref', 'refs/remotes/origin/main', 'HEAD');
		// The feature branch starts from `origin/main`, which the local `main` lags behind, and has no upstream.
		run('checkout', '-q', '--no-track', '-b', 'feature', 'origin/main');
		run('commit', '-q', '--allow-empty', '-m', 'feature');
		const divergence = async (baseBranch: string) => {
			const state = await svc!.getSessionGitState(URI.file(dir), baseBranch);
			return { baseBranchName: state?.baseBranchName, outgoingChanges: state?.outgoingChanges, hasBaseBranchChanges: state?.hasBaseBranchChanges };
		};

		const originMain = await divergence('refs/remotes/origin/main');
		const main = await divergence('refs/heads/main');
		const legacyOriginMain = await divergence('origin/main');
		// What Merge does: the local `main` takes the feature commits while `origin/main` stays behind.
		run('branch', '-f', 'main', 'feature');
		const afterLocalMerge = await divergence('refs/remotes/origin/main');

		assert.deepStrictEqual({ originMain, main, legacyOriginMain, afterLocalMerge }, {
			originMain: { baseBranchName: 'main', outgoingChanges: 1, hasBaseBranchChanges: true },
			main: { baseBranchName: 'main', outgoingChanges: 2, hasBaseBranchChanges: true },
			legacyOriginMain: { baseBranchName: 'main', outgoingChanges: 1, hasBaseBranchChanges: true },
			afterLocalMerge: { baseBranchName: 'main', outgoingChanges: 1, hasBaseBranchChanges: false },
		});
	});
});

suite('AgentHostGitService - computeSessionFileDiffs (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	function initRepo(): { dir: string; run: (...args: string[]) => Buffer } {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-diff-'));
		const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		return { dir: tmpRoot!, run };
	}

	(hasGit ? test : test.skip)('returns undefined for a non-git directory', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-nongit-diff-'));
		tmpRoot = dir;
		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		assert.strictEqual(result, undefined);
	});

	(hasGit ? test : test.skip)('reports modified, added (untracked) and deleted files against HEAD', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'kept.txt'), 'one\ntwo\nthree\n');
		await fs.writeFile(join(dir, 'gone.txt'), 'bye\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		// Modify, add (untracked), delete.
		await fs.writeFile(join(dir, 'kept.txt'), 'one\ntwo\nthree\nfour\n');
		await fs.writeFile(join(dir, 'fresh.txt'), 'hello\n');
		await fs.unlink(join(dir, 'gone.txt'));

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		assert.ok(result, 'expected diffs');
		const byPath = new Map(result.map(d => [d.after?.uri ?? d.before?.uri, d]));

		// Find by basename to be robust against path normalization differences (e.g. macOS /private prefix).
		const findByBasename = (name: string) => result.find(d => {
			const u = d.after?.uri ?? d.before?.uri;
			return typeof u === 'string' && u.endsWith('/' + name);
		});

		const kept = findByBasename('kept.txt');
		assert.ok(kept?.before && kept.after, `modified file should have before+after; result=${JSON.stringify(result.map(d => ({ a: d.after?.uri, b: d.before?.uri })))}`);
		assert.deepStrictEqual(kept!.diff, { added: 1, removed: 0 });
		assert.strictEqual(URI.parse(kept!.before!.content.uri).scheme, 'git-blob', 'before content should be a git-blob: URI');

		const fresh = findByBasename('fresh.txt');
		assert.ok(fresh?.after && !fresh.before, 'untracked file should have only after');

		const gone = findByBasename('gone.txt');
		assert.ok(gone?.before && !gone.after, 'deleted file should have only before');
		void byPath;
	});

	(hasGit ? test : test.skip)('reports staged rename source when untracked files force temp-index staging', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'old.txt'), 'one\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		run('mv', 'old.txt', 'new.txt');
		await fs.writeFile(join(dir, 'fresh.txt'), 'fresh\n');

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		assert.ok(result, 'expected diffs');
		const rename = result.find(d => d.before?.uri.endsWith('/old.txt') && d.after?.uri.endsWith('/new.txt'));
		const fresh = result.find(d => !d.before && d.after?.uri.endsWith('/fresh.txt'));

		assert.deepStrictEqual({
			rename: rename && { before: URI.parse(rename.before!.uri).path.split('/').pop(), after: URI.parse(rename.after!.uri).path.split('/').pop() },
			fresh: fresh && URI.parse(fresh.after!.uri).path.split('/').pop(),
		}, {
			rename: { before: 'old.txt', after: 'new.txt' },
			fresh: 'fresh.txt',
		});
	});

	(hasGit ? test : test.skip)('ignores an index addition deleted from the worktree during temp-index staging', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'tracked.txt'), 'tracked\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		await fs.writeFile(join(dir, 'deleted-addition.txt'), 'temporary\n');
		run('add', 'deleted-addition.txt');
		await fs.unlink(join(dir, 'deleted-addition.txt'));
		await fs.writeFile(join(dir, 'fresh.txt'), 'fresh\n');

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });

		assert.deepStrictEqual(result?.map(diff => URI.parse(diff.after?.uri ?? diff.before!.uri).path.split('/').pop()), ['fresh.txt']);
	});

	(hasGit && !isWindows ? test : test.skip)('returns undefined when temp-index staging fails', async () => {
		const fs = await import('fs/promises');
		const { dir } = initRepo();
		const blockedPath = join(dir, 'blocked.txt');
		await fs.writeFile(blockedPath, 'blocked\n');
		await fs.chmod(blockedPath, 0);
		try {
			const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
			assert.strictEqual(result, undefined);
		} finally {
			await fs.chmod(blockedPath, 0o600);
		}
	});

	(hasGit ? test : test.skip)('skips temp-index staging when untracked files exceed MAX_TEMP_INDEX_UNTRACKED_PATHS', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'tracked.txt'), 'before\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		await fs.writeFile(join(dir, 'tracked.txt'), 'before\nafter\n');
		const untrackedDir = join(dir, 'untracked');
		await fs.mkdir(untrackedDir);
		const untrackedCount = MAX_TEMP_INDEX_UNTRACKED_PATHS + 1;
		await Promise.all(Array.from({ length: untrackedCount }, (_, i) => fs.writeFile(join(untrackedDir, `file-${i}.txt`), 'x\n')));

		const logService = new TestLogService();
		const counting = createGitService(disposables, logService);
		const start = logService.commands.length;
		const result = await counting.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		const commands = logService.commands.slice(start).filter(c => !c.includes(' failed: ')).map(c => c.replace('[agentHostGitService] > git ', '').split(' ')[0]);

		assert.ok(result, 'expected diffs');
		assert.strictEqual(result.length, untrackedCount + 1);
		assert.ok(!commands.includes('add'), `expected git add to be skipped, got commands: ${commands.join(', ')}`);
		assert.ok(!commands.includes('read-tree'), `expected git read-tree to be skipped, got commands: ${commands.join(', ')}`);
		const trackedDiff = result.find(d => d.after?.uri.endsWith('/tracked.txt'));
		assert.deepStrictEqual(trackedDiff?.diff, { added: 1, removed: 0 });
	});

	(hasGit ? test : test.skip)('anchors against the merge-base of the requested base branch', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'a.txt'), 'a\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		// Branch off, then advance main behind us so merge-base != HEAD.
		run('checkout', '-q', '-b', 'feature');
		await fs.writeFile(join(dir, 'b.txt'), 'b\n');
		run('add', '.');
		run('commit', '-q', '-m', 'add b on feature');

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s', baseBranch: 'main' });
		assert.ok(result, 'expected diffs');
		// `b.txt` was committed on `feature` after branching from `main`, so
		// it must show up in the merge-base diff even though there are no
		// uncommitted changes in the working tree.
		const paths = result.map(d => (d.after?.uri ?? d.before?.uri));
		assert.ok(paths.some(p => p?.endsWith('b.txt')), `expected b.txt in diff; got ${paths.join(', ')}`);
	});

	(hasGit ? test : test.skip)('diffs against the base branch exactly as recorded when its local and remote-tracking refs differ', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'shared.txt'), 'base\n');
		run('add', '.');
		run('commit', '-q', '-m', 'base');
		run('update-ref', 'refs/remotes/origin/main', 'HEAD');

		run('checkout', '-q', '-b', 'feature');
		run('checkout', '-q', '-b', 'upstream', 'main');
		await fs.writeFile(join(dir, 'upstream.txt'), 'upstream\n');
		run('add', '.');
		run('commit', '-q', '-m', 'upstream');
		run('update-ref', 'refs/remotes/origin/main', 'HEAD');

		run('checkout', '-q', 'feature');
		run('merge', '-q', '--no-ff', 'origin/main', '-m', 'merge origin/main');
		await fs.writeFile(join(dir, 'feature.txt'), 'feature\n');
		run('add', '.');
		run('commit', '-q', '-m', 'feature');

		const changedFiles = async (baseBranch: string) => (await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s', baseBranch }))
			?.map(diff => URI.parse(diff.after?.uri ?? diff.before!.uri).path.split('/').pop())
			.sort();
		// The local `main` is stale: it lacks the upstream commit that `origin/main` and the feature branch have.
		assert.deepStrictEqual({
			'origin/main': await changedFiles('origin/main'),
			main: await changedFiles('main'),
		}, {
			'origin/main': ['feature.txt'],
			main: ['feature.txt', 'upstream.txt'],
		});
	});

	(hasGit ? test : test.skip)('returns no diffs for a clean repo', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'a.txt'), 'a\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		assert.deepStrictEqual(result, []);
	});

	(hasGit ? test : test.skip)('handles an empty repo (no HEAD) by treating files as added', async () => {
		const fs = await import('fs/promises');
		const { dir } = initRepo();
		await fs.writeFile(join(dir, 'first.txt'), 'hello\n');

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		assert.ok(result, 'expected diffs');
		assert.strictEqual(result.length, 1);
		assert.ok(result[0].after && !result[0].before, 'untracked file in empty repo should be an addition');
	});

	(hasGit ? test : test.skip)('handles an empty SHA-256 repo (no HEAD) by treating files as added', async () => {
		const fs = await import('fs/promises');
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-diff-sha256-'));
		tmpRoot = dir;
		try {
			cp.execFileSync('git', ['init', '-q', '--object-format=sha256'], { cwd: dir, stdio: 'pipe' });
		} catch {
			return; // git predates SHA-256 repositories (added in 2.29)
		}
		await fs.writeFile(join(dir, 'first.txt'), 'hello\n');

		const result = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		assert.deepStrictEqual(result?.map(diff => ({ before: diff.before?.uri, after: diff.after && URI.parse(diff.after.uri).path.split('/').pop() })), [
			{ before: undefined, after: 'first.txt' }
		]);
	});

	(hasGit ? test : test.skip)('lists the files changed inside a submodule, with baselines read from the submodule', async () => {
		const fs = await import('fs/promises');
		// Not resolved, so that on macOS, like for Windows 8.3 short names, the folder isn't spelled like the root that Git reports.
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-diff-submodule-'));
		const dir = initRepositoryWithSubmodule(tmpRoot);
		await fs.appendFile(join(dir, 'README.md'), 'root edit\n');
		await fs.appendFile(join(dir, 'lib', 'lib.txt'), 'submodule edit\n');
		await fs.writeFile(join(dir, 'lib', 'new.txt'), 'new\n');
		await fs.rm(join(dir, 'lib', 'old'), { recursive: true });
		// Changed files are reported under the root as Git spells it.
		const root = (await svc!.getRepositoryRoot(URI.file(dir)))!.fsPath;

		const changes = async () => {
			const diffs = await svc!.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
			return Promise.all((diffs ?? []).map(async diff => {
				const file = URI.parse(diff.after?.uri ?? diff.before!.uri);
				const baseline = diff.before && parseGitBlobUri(diff.before.content.uri);
				const repository = await svc!.getSubmoduleRoot(URI.file(dir), file) ?? URI.file(dir);
				return {
					path: relative(root, file.fsPath),
					diff: diff.diff,
					baseline: baseline && (await svc!.showBlob(repository, baseline.sha, baseline.repoRelativePath))?.toString(),
				};
			}));
		};
		const tracked = await changes();
		// An untracked file in the parent makes the diff go through a temporary index.
		await fs.writeFile(join(dir, 'fresh.txt'), 'fresh\n');
		const withUntracked = await changes();

		const expected = [
			{ path: 'README.md', diff: { added: 1, removed: 0 }, baseline: 'readme\n' },
			{ path: join('lib', 'lib.txt'), diff: { added: 1, removed: 0 }, baseline: 'lib\n' },
			{ path: join('lib', 'new.txt'), diff: { added: 1, removed: 0 }, baseline: undefined },
			{ path: join('lib', 'old', 'gone.txt'), diff: { added: 0, removed: 1 }, baseline: 'gone\n' },
		];
		assert.deepStrictEqual({ tracked, withUntracked }, {
			tracked: expected,
			withUntracked: [
				{ path: 'README.md', diff: { added: 1, removed: 0 }, baseline: 'readme\n' },
				{ path: 'fresh.txt', diff: { added: 1, removed: 0 }, baseline: undefined },
				...expected.slice(1),
			],
		});
	});

	(hasGit && !isWindows ? test : test.skip)('does not resolve a registered submodule path that is a symlink to a repository outside', async () => {
		tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-diff-submodule-symlink-')));
		const dir = initRepositoryWithSubmodule(tmpRoot);
		rmSync(join(dir, 'lib'), { recursive: true, force: true });
		symlinkSync(join(tmpRoot, 'sub'), join(dir, 'lib'), 'dir');

		assert.strictEqual(await svc!.getSubmoduleRoot(URI.file(dir), URI.file(join(dir, 'lib', 'lib.txt'))), undefined);
	});

	(hasGit ? test : test.skip)('captureWorkingTreeAsTree stages scoped rename source and untracked paths', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'old.txt'), 'one\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		run('mv', 'old.txt', 'new.txt');
		await fs.writeFile(join(dir, 'fresh.txt'), 'fresh\n');

		const tree = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(tree, 'expected tree object');
		const treePaths = cp.execFileSync('git', ['ls-tree', '-r', '--name-only', tree], { cwd: dir, encoding: 'utf8' })
			.trim()
			.split(/\r?\n/g)
			.filter(Boolean)
			.sort();

		assert.deepStrictEqual(treePaths, ['fresh.txt', 'new.txt']);
	});

	(hasGit ? test : test.skip)('captureWorkingTreeAsTree returns the HEAD tree for a clean working tree and the repository empty tree for a clean unborn repo', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		const unbornTree = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		await fs.writeFile(join(dir, 'tracked.txt'), 'one\n');
		run('add', '.');
		run('-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'init');

		assert.deepStrictEqual({
			unbornTree,
			cleanTree: await svc!.captureWorkingTreeAsTree(URI.file(dir)),
		}, {
			unbornTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
			cleanTree: run('rev-parse', 'HEAD^{tree}').toString().trim(),
		});
	});

	(hasGit ? test : test.skip)('captureWorkingTreeAsTree returns the repository-native empty tree for a clean unborn SHA-256 repo', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-diff-sha256-'));
		tmpRoot = dir;
		try {
			cp.execFileSync('git', ['init', '-q', '--object-format=sha256'], { cwd: dir, stdio: 'pipe' });
		} catch {
			return; // git predates SHA-256 repositories (added in 2.29)
		}
		const expected = cp.execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], { cwd: dir, input: '', encoding: 'utf8' }).trim();

		assert.deepStrictEqual({ tree: await svc!.captureWorkingTreeAsTree(URI.file(dir)), isSha256: expected.length === 64 }, { tree: expected, isSha256: true });
	});

	for (const autoCrlf of [false, true]) {
		(hasGit ? test : test.skip)(`creates a populated clean worktree from an unborn repository snapshot (core.autocrlf=${autoCrlf})`, async () => {
			const fs = await import('fs/promises');
			const { dir, run } = initRepo();
			run('config', 'core.autocrlf', String(autoCrlf));
			const worktreePath = join(dir, '..', `unborn-worktree-${Date.now()}`);
			await fs.writeFile(join(dir, '.gitignore'), 'ignored.txt\n');
			await fs.writeFile(join(dir, 'project.txt'), 'initial\n');
			await fs.writeFile(join(dir, 'ignored.txt'), 'ignored\n');
			const tree = await svc!.captureWorkingTreeAsTree(URI.file(dir));
			assert.ok(tree, 'expected snapshot tree');
			const commit = await svc!.commitTree(URI.file(dir), tree, undefined, 'Initialize isolated worktree', { useInternalIdentity: true });
			assert.ok(commit, 'expected snapshot commit');

			try {
				await svc!.addWorktree(URI.file(dir), {
					path: URI.file(worktreePath),
					commitish: commit,
					newBranchName: 'agents/unborn-test',
					track: false,
				});

				let sourceHeadExists = true;
				try {
					run('rev-parse', '--verify', 'HEAD');
				} catch {
					sourceHeadExists = false;
				}
				assert.deepStrictEqual({
					sourceHeadExists,
					sourceBranch: run('branch', '--show-current').toString().trim(),
					worktreeBranch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: worktreePath, encoding: 'utf8' }).trim(),
					worktreeStatus: cp.execFileSync('git', ['status', '--porcelain'], { cwd: worktreePath, encoding: 'utf8' }),
					project: await fs.readFile(join(worktreePath, 'project.txt'), 'utf8'),
					ignoredExists: existsSync(join(worktreePath, 'ignored.txt')),
					author: cp.execFileSync('git', ['show', '-s', '--format=%an <%ae>', 'HEAD'], { cwd: worktreePath, encoding: 'utf8' }).trim(),
				}, {
					sourceHeadExists: false,
					sourceBranch: 'main',
					worktreeBranch: 'agents/unborn-test',
					worktreeStatus: '',
					project: autoCrlf ? 'initial\r\n' : 'initial\n',
					ignoredExists: false,
					author: 'VS Code <vscode@localhost>',
				});
			} finally {
				try { await svc!.removeWorktree(URI.file(dir), URI.file(worktreePath), { force: true }); } catch { /* best-effort cleanup */ }
				await rmDirWithRetry(worktreePath);
			}
		});
	}

	(hasGit ? test : test.skip)('captureWorkingTreeAsTree captures working tree content when the index differs from HEAD, including in linked worktrees', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'staged-then-edited.txt'), 'one\n');
		await fs.writeFile(join(dir, 'deleted.txt'), 'delete me\n');
		await fs.writeFile(join(dir, 'untouched.txt'), 'same\n');
		run('add', '.');
		run('-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'init');

		const worktreeRoot = mkdtempSync(join(tmpdir(), 'agent-host-diff-worktree-'));
		const worktreeDir = join(worktreeRoot, 'linked');
		run('worktree', 'add', '-q', worktreeDir);
		await fs.writeFile(join(worktreeDir, 'untouched.txt'), 'linked\n');

		const snapshot = async (repo: string) => {
			const tree = await svc!.captureWorkingTreeAsTree(URI.file(repo));
			assert.ok(tree, 'expected tree object');
			const paths = cp.execFileSync('git', ['ls-tree', '-r', '--name-only', tree], { cwd: repo, encoding: 'utf8' }).trim().split(/\r?\n/g).filter(Boolean).sort();
			return Object.fromEntries(paths.map(p => [p, cp.execFileSync('git', ['show', `${tree}:${p}`], { cwd: repo, encoding: 'utf8' })]));
		};
		try {
			// Statuses restaged onto a copy of the index: MM, AM, ' D', and untracked.
			await fs.writeFile(join(dir, 'staged-then-edited.txt'), 'two\n');
			run('add', 'staged-then-edited.txt');
			await fs.writeFile(join(dir, 'staged-then-edited.txt'), 'three\n');
			await fs.writeFile(join(dir, 'staged-new.txt'), 'staged\n');
			run('add', 'staged-new.txt');
			await fs.writeFile(join(dir, 'staged-new.txt'), 'edited\n');
			await fs.rm(join(dir, 'deleted.txt'));
			await fs.writeFile(join(dir, 'untracked.txt'), 'new\n');
			const indexCopy = await snapshot(dir);
			const linked = await snapshot(worktreeDir);

			// Statuses that fall back to seeding from HEAD: 'D ' kept on disk and AD.
			run('rm', '-q', '--cached', 'untouched.txt');
			await fs.writeFile(join(dir, 'added-then-removed.txt'), 'gone\n');
			run('add', 'added-then-removed.txt');
			await fs.rm(join(dir, 'added-then-removed.txt'));
			const fallback = await snapshot(dir);

			assert.deepStrictEqual({ indexCopy, linked, fallback }, {
				indexCopy: { 'staged-new.txt': 'edited\n', 'staged-then-edited.txt': 'three\n', 'untouched.txt': 'same\n', 'untracked.txt': 'new\n' },
				linked: { 'deleted.txt': 'delete me\n', 'staged-then-edited.txt': 'one\n', 'untouched.txt': 'linked\n' },
				fallback: { 'staged-new.txt': 'edited\n', 'staged-then-edited.txt': 'three\n', 'untouched.txt': 'same\n', 'untracked.txt': 'new\n' },
			});
		} finally {
			run('worktree', 'remove', '--force', worktreeDir);
			await rmDirWithRetry(worktreeRoot);
		}
	});

	(hasGit ? test : test.skip)('captureWorkingTreeAsTree captures racily clean same-size edits without changing the real index', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		run('config', 'core.checkStat', 'minimal');
		run('config', 'core.trustctime', 'false');
		const trackedFile = join(dir, 'tracked.txt');
		const indexFile = join(dir, '.git', 'index');
		const timestamp = new Date('2000-01-01T00:00:00.000Z');
		await fs.writeFile(trackedFile, 'one\n');
		await fs.utimes(trackedFile, timestamp, timestamp);
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		// Matching file/index timestamps force Git's racy-clean content check without sleeps.
		await fs.writeFile(trackedFile, 'two\n');
		await fs.utimes(trackedFile, timestamp, timestamp);
		await fs.utimes(indexFile, timestamp, timestamp);
		const indexBefore = await fs.readFile(indexFile);
		assert.strictEqual(run('--no-optional-locks', 'status', '--porcelain=v1').toString(), ' M tracked.txt\n');

		const tree = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(tree, 'expected a working-tree snapshot');
		assert.deepStrictEqual({
			content: run('show', `${tree}:tracked.txt`).toString(),
			indexUnchanged: indexBefore.equals(await fs.readFile(indexFile)),
			indexMtime: (await fs.stat(indexFile)).mtime.toISOString(),
		}, {
			content: 'two\n',
			indexUnchanged: true,
			indexMtime: timestamp.toISOString(),
		});
	});

	(hasGit ? test : test.skip)('captureWorkingTreeAsTree rehashes staged changes when working file metadata matches the index', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		run('config', 'core.checkStat', 'minimal');
		run('config', 'core.trustctime', 'false');
		await fs.writeFile(join(dir, 'modified.txt'), 'original\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		const timestamp = new Date('2000-01-01T00:00:00.000Z');
		for (const name of ['added.txt', 'modified.txt']) {
			const file = join(dir, name);
			await fs.writeFile(file, 'staged\n');
			await fs.utimes(file, timestamp, timestamp);
			run('add', name);
			await fs.writeFile(file, 'edited\n');
			await fs.utimes(file, timestamp, timestamp);
		}
		const indexPath = join(dir, '.git', 'index');
		const indexBefore = await fs.readFile(indexPath);
		const status = run('--no-optional-locks', 'status', '--porcelain=v1').toString();
		const tree = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(tree, 'expected a working-tree snapshot');

		assert.deepStrictEqual({
			status,
			added: run('show', `${tree}:added.txt`).toString(),
			modified: run('show', `${tree}:modified.txt`).toString(),
			indexUnchanged: indexBefore.equals(await fs.readFile(indexPath)),
		}, {
			status: 'A  added.txt\nM  modified.txt\n',
			added: 'edited\n',
			modified: 'edited\n',
			indexUnchanged: true,
		});
	});

	(hasGit ? test : test.skip)('computes bounded per-file patches from an immutable working-tree snapshot', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'tracked.txt'), 'before\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		const baseline = run('rev-parse', 'HEAD').toString().trim();

		await fs.writeFile(join(dir, 'tracked.txt'), 'after\n');
		await fs.writeFile(join(dir, 'untracked.txt'), 'new\n');
		const tree = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(tree);
		const fileDiffs = await svc!.computeFileDiffsBetweenRefs(URI.file(dir), { sessionUri: 'copilot:/s', fromRef: baseline, toRef: tree });
		assert.ok(fileDiffs);
		const snapshots = await Promise.all(fileDiffs.map(async fileDiff => {
			const before = fileDiff.before?.uri ? URI.parse(fileDiff.before.uri).path.split('/').pop() : undefined;
			const after = fileDiff.after?.uri ? URI.parse(fileDiff.after.uri).path.split('/').pop() : undefined;
			const paths = [before, after].filter((path): path is string => path !== undefined);
			const patch = await svc!.getDiffPatchBetweenRefs(URI.file(dir), { fromRef: baseline, toRef: tree, paths, maxBuffer: 900 * 1024 });
			return { before, after, patch };
		}));

		assert.deepStrictEqual(snapshots.map(snapshot => ({
			before: snapshot.before,
			after: snapshot.after,
			tooLarge: snapshot.patch?.tooLarge,
			containsExpectedContent: snapshot.after === 'tracked.txt'
				? snapshot.patch?.patch?.includes('-before\n+after')
				: snapshot.patch?.patch?.includes('+new'),
		})).sort((a, b) => (a.after ?? '').localeCompare(b.after ?? '')), [{
			before: 'tracked.txt',
			after: 'tracked.txt',
			tooLarge: false,
			containsExpectedContent: true,
		}, {
			before: undefined,
			after: 'untracked.txt',
			tooLarge: false,
			containsExpectedContent: true,
		}]);
	});

	(hasGit && !isWindows ? test : test.skip)('captureWorkingTreeAsTree returns undefined when staging fails', async () => {
		const fs = await import('fs/promises');
		const { dir } = initRepo();
		const blockedPath = join(dir, 'blocked.txt');
		await fs.writeFile(blockedPath, 'blocked\n');
		await fs.chmod(blockedPath, 0);
		try {
			const result = await svc!.captureWorkingTreeAsTree(URI.file(dir));
			assert.strictEqual(result, undefined);
		} finally {
			await fs.chmod(blockedPath, 0o600);
		}
	});

	(hasGit ? test : test.skip)('skips temp-index staging when untracked files exceed MAX_TEMP_INDEX_UNTRACKED_PATHS', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'tracked.txt'), 'before\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');

		await fs.writeFile(join(dir, 'tracked.txt'), 'before\nafter\n');
		const untrackedDir = join(dir, 'untracked');
		await fs.mkdir(untrackedDir);
		const untrackedCount = MAX_TEMP_INDEX_UNTRACKED_PATHS + 1;
		await Promise.all(Array.from({ length: untrackedCount }, (_, i) => fs.writeFile(join(untrackedDir, `file-${i}.txt`), 'x\n')));

		const logService = new TestLogService();
		const counting = createGitService(disposables, logService);
		const start = logService.commands.length;
		const result = await counting.computeSessionFileDiffs(URI.file(dir), { sessionUri: 'copilot:/s' });
		const commands = logService.commands.slice(start).filter(c => !c.includes(' failed: ')).map(c => c.replace('[agentHostGitService] > git ', '').split(' ')[0]);

		assert.ok(result, 'expected diffs');
		assert.strictEqual(result.length, untrackedCount + 1);
		assert.ok(!commands.includes('add'), `expected git add to be skipped, got commands: ${commands.join(', ')}`);
		assert.ok(!commands.includes('read-tree'), `expected git read-tree to be skipped, got commands: ${commands.join(', ')}`);
		const trackedDiff = result.find(d => d.after?.uri.endsWith('/tracked.txt'));
		assert.deepStrictEqual(trackedDiff?.diff, { added: 1, removed: 0 });
	});

	(hasGit ? test : test.skip)('showBlob retrieves committed content', async () => {
		const fs = await import('fs/promises');
		const { dir, run } = initRepo();
		await fs.writeFile(join(dir, 'a.txt'), 'original\n');
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		const ref = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
		await fs.writeFile(join(dir, 'a.txt'), 'changed\n');

		const blob = await svc!.showBlob(URI.file(dir), ref, 'a.txt');
		assert.ok(blob);
		assert.strictEqual(blob.toString(), 'original\n');
	});
});

suite('AgentHostGitService - worktree helpers (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	function initRepo(): string {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-wt-'));
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		run('config', 'user.name', 't');
		run('config', 'user.email', 't@t');
		run('config', 'commit.gpgSign', 'false');
		run('commit', '-q', '--allow-empty', '-m', 'initial');
		return tmpRoot!;
	}

	(hasGit ? test : test.skip)('branchExists reports true for HEAD branch and false for missing branches', async () => {
		const dir = initRepo();
		assert.strictEqual(await svc!.branchExists(URI.file(dir), 'main'), true);
		assert.strictEqual(await svc!.branchExists(URI.file(dir), 'does-not-exist'), false);
	});

	(hasGit ? test : test.skip)('branch creation sources include commit details for HEAD, branches, remotes and tags', async () => {
		const dir = initRepo();
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
		const commit = run('rev-parse', 'HEAD');
		const timestamp = Number(run('log', '-1', '--format=%ct')) * 1000;
		run('branch', 'dev');
		run('update-ref', 'refs/remotes/origin/main', commit);
		run('tag', 'lightweight');
		run('tag', '-a', 'annotated', '-m', 'tag message, not commit subject');
		const sources = await svc!.getBranchCreationSources(URI.file(dir));
		const details = { commit, author: 't', subject: 'initial', timestamp };
		assert.deepStrictEqual(sources, [
			{ ref: 'HEAD', name: 'main', kind: GitRefType.Head, ...details },
			{ ref: 'refs/heads/dev', name: 'dev', kind: GitRefType.Head, ...details },
			{ ref: 'refs/heads/main', name: 'main', kind: GitRefType.Head, ...details },
			{ ref: 'refs/remotes/origin/main', name: 'origin/main', kind: GitRefType.RemoteHead, ...details },
			{ ref: 'refs/tags/lightweight', name: 'lightweight', kind: GitRefType.Tag, ...details },
			{ ref: 'refs/tags/annotated', name: 'annotated', kind: GitRefType.Tag, ...details },
		]);
	});

	(hasGit ? test : test.skip)('branch creation sources identify detached HEAD and surface query failures', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['checkout', '-q', '--detach'], { cwd: dir, env, stdio: 'pipe' });
		const sources = await svc!.getBranchCreationSources(URI.file(dir));
		assert.deepStrictEqual({ ref: sources[0].ref, name: sources[0].name, kind: sources[0].kind }, {
			ref: 'HEAD', name: 'HEAD', kind: GitRefType.DetachedHead,
		});
		await assert.rejects(svc!.getBranchCreationSources(URI.file(join(dir, 'missing'))));
	});

	(hasGit ? test : test.skip)('branch creation sources and checkout support a branch without commits', async () => {
		const dir = initRepo();
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
		const commit = run('rev-parse', 'HEAD');
		const timestamp = Number(run('log', '-1', '--format=%ct')) * 1000;
		// Like a newly initialized repository, an orphan branch has no commits.
		run('checkout', '-q', '--orphan', 'draft');

		const sources = await svc!.getBranchCreationSources(URI.file(dir));
		await svc!.createBranch(URI.file(dir), 'feature/first', { checkout: true, startPoint: 'HEAD' });

		assert.deepStrictEqual({ sources, current: run('symbolic-ref', '--short', 'HEAD') }, {
			sources: [
				{ ref: 'HEAD', name: 'draft', kind: GitRefType.Head, unborn: true },
				{ ref: 'refs/heads/main', name: 'main', kind: GitRefType.Head, commit, author: 't', subject: 'initial', timestamp },
			],
			current: 'feature/first',
		});
	});

	(hasGit ? test : test.skip)('branch creation sources ignore signature display configured for signed commits', async () => {
		const dir = initRepo();
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
		const unsigned = run('cat-file', 'commit', 'HEAD');
		const signed = unsigned.replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n invalid\n -----END PGP SIGNATURE-----\n\n');
		const commit = cp.execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
			cwd: dir, env, input: signed, encoding: 'utf8',
		}).trim();
		run('update-ref', 'refs/heads/main', commit);
		run('config', 'log.showSignature', 'true');
		// Avoid consulting the user's signing tools or keyring for this synthetic signature.
		run('config', 'gpg.program', 'git');

		const sources = await svc!.getBranchCreationSources(URI.file(dir));
		const details = { commit, author: 't', subject: 'initial', timestamp: Number(run('log', '-1', '--no-show-signature', '--format=%ct', commit)) * 1000 };
		assert.deepStrictEqual(sources, [
			{ ref: 'HEAD', name: 'main', kind: GitRefType.Head, ...details },
			{ ref: 'refs/heads/main', name: 'main', kind: GitRefType.Head, ...details },
		]);
	});

	(hasGit ? test : test.skip)('inventories unusual worktree paths without bypassing registered dirty-worktree protection', async () => {
		const dir = initRepo();
		const wtPath = join(dir, isWindows ? 'checkout with spaces' : 'checkout with\n"quotes"');
		cp.execFileSync('git', ['worktree', 'add', '-b', 'agents/inventory', wtPath], { cwd: dir, env, stdio: 'pipe' });
		writeFileSync(join(wtPath, 'keep.txt'), 'uncommitted work');
		// Git expands Windows short paths that Node's realpathSync can preserve.
		const gitRoot = (cwd: string) => URI.file(cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, env, encoding: 'utf8' }).trim());
		const repository = gitRoot(dir);
		const worktree = gitRoot(wtPath);
		const inventory = await svc!.getWorktrees(repository);
		assert.deepStrictEqual({
			inventory: inventory.map(entry => ({ path: entry.path.toString(), branch: entry.branchName })),
			roots: (await svc!.getWorktreeRoots(repository)).map(root => root.toString()),
			registered: await svc!.isWorktreeRegistered(repository, worktree),
		}, {
			inventory: [{ path: repository.toString(), branch: 'main' }, { path: worktree.toString(), branch: 'agents/inventory' }],
			roots: [repository.toString(), worktree.toString()],
			registered: true,
		});
		await assert.rejects(svc!.removeWorktree(repository, worktree));
		assert.ok(existsSync(join(wtPath, 'keep.txt')));
	});

	(hasGit ? test : test.skip)('fastForwardBranch moves a branch up to a descendant, but not one with commits of its own or that a worktree has checked out', async () => {
		const dir = initRepo();
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
		run('branch', 'behind');
		run('branch', 'diverged');
		run('branch', 'checkedOut');
		run('commit', '-q', '--allow-empty', '-m', 'newer');
		const newer = run('rev-parse', 'main');
		run('update-ref', 'refs/heads/diverged', run('commit-tree', '-p', 'diverged', '-m', 'mine', run('rev-parse', 'diverged^{tree}')));
		const diverged = run('rev-parse', 'diverged');
		run('checkout', '-q', 'checkedOut');
		const checkedOut = run('rev-parse', 'checkedOut');

		const moved = {
			behind: await svc!.fastForwardBranch(URI.file(dir), 'behind', 'main'),
			diverged: await svc!.fastForwardBranch(URI.file(dir), 'diverged', 'main'),
			checkedOut: await svc!.fastForwardBranch(URI.file(dir), 'checkedOut', 'main'),
		};

		assert.deepStrictEqual({ moved, behind: run('rev-parse', 'behind'), diverged: run('rev-parse', 'diverged'), checkedOut: run('rev-parse', 'HEAD'), status: run('status', '--porcelain') }, {
			moved: { behind: true, diverged: false, checkedOut: false },
			behind: newer,
			diverged,
			checkedOut,
			status: '',
		});
	});

	(hasGit ? test : test.skip)('createBranch preserves dirty changes and leaves the base branch unchanged', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'dirty.txt'), 'session changes');
		const baseHead = cp.execFileSync('git', ['rev-parse', 'main'], { cwd: dir, env, encoding: 'utf8' }).trim();

		await svc!.createBranch(URI.file(dir), 'agents/session', { checkout: true });

		const branchName = cp.execFileSync('git', ['branch', '--show-current'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const currentHead = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		assert.deepStrictEqual({ branchName, currentHead, baseHead, status }, {
			branchName: 'agents/session',
			currentHead: baseHead,
			baseHead,
			status: '?? dirty.txt',
		});
	});

	(hasGit ? test : test.skip)('createBranch uses the selected start point without changing the checkout', async () => {
		const dir = initRepo();
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
		const base = run('rev-parse', 'HEAD');
		run('checkout', '-q', '-b', 'dev');
		run('commit', '-q', '--allow-empty', '-m', 'dev');
		await svc!.createBranch(URI.file(dir), 'feature/new', { startPoint: 'main' });
		assert.deepStrictEqual({
			current: run('branch', '--show-current'),
			created: run('rev-parse', 'feature/new'),
		}, { current: 'dev', created: base });
	});

	(hasGit ? test : test.skip)('createBranch rejects invalid and existing names without changing the checkout', async () => {
		const dir = initRepo();
		for (const name of ['main', '-option', 'HEAD', 'a..b', 'a.lock', 'a b', '@{-1}']) {
			await assert.rejects(svc!.createBranch(URI.file(dir), name, { checkout: true, startPoint: 'main' }));
		}
		assert.strictEqual(cp.execFileSync('git', ['branch', '--show-current'], { cwd: dir, env, encoding: 'utf8' }).trim(), 'main');
	});

	(hasGit ? test : test.skip)('checkout switches a clean working directory to an existing branch', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['branch', 'dev'], { cwd: dir, env, stdio: 'pipe' });

		await svc!.checkout(URI.file(dir), 'dev');

		assert.strictEqual(cp.execFileSync('git', ['branch', '--show-current'], { cwd: dir, env, encoding: 'utf8' }).trim(), 'dev');
	});

	(hasGit ? test : test.skip)('checkout identifies local changes that would be overwritten', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'tracked.txt'), 'main');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'dev'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'tracked.txt'), 'dev');
		cp.execFileSync('git', ['commit', '-q', '-am', 'change tracked'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'tracked.txt'), 'local');

		await assert.rejects(
			svc!.checkout(URI.file(dir), 'dev'),
			error => error instanceof CheckoutBlockedByLocalChangesError,
		);

		assert.deepStrictEqual({
			branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: dir, env, encoding: 'utf8' }).trim(),
			content: await fs.readFile(join(dir, 'tracked.txt'), 'utf8'),
		}, {
			branch: 'main',
			content: 'local',
		});
	});

	(hasGit ? test : test.skip)('hasUncommittedChanges flips with untracked and committed work', async () => {
		const dir = initRepo();
		assert.strictEqual(await svc!.hasUncommittedChanges(URI.file(dir)), false);
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'a.txt'), 'hello');
		assert.strictEqual(await svc!.hasUncommittedChanges(URI.file(dir)), true);
		cp.execFileSync('git', ['add', 'a.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add a'], { cwd: dir, env, stdio: 'pipe' });
		assert.strictEqual(await svc!.hasUncommittedChanges(URI.file(dir)), false);
	});

	(hasGit ? test : test.skip)('hasUncommittedChanges with strict also reports untracked files Git hides and a working tree it cannot read', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: dir, env, stdio: 'pipe' });
		writeFileSync(join(dir, 'hidden.txt'), 'hidden');
		const notRepository = mkdtempSync(join(tmpdir(), 'agent-host-git-status-none-'));
		try {
			assert.deepStrictEqual({
				hiddenUntracked: [await svc!.hasUncommittedChanges(URI.file(dir)), await svc!.hasUncommittedChanges(URI.file(dir), { strict: true })],
				notRepository: [await svc!.hasUncommittedChanges(URI.file(notRepository)), await svc!.hasUncommittedChanges(URI.file(notRepository), { strict: true })],
			}, {
				hiddenUntracked: [false, true],
				notRepository: [false, true],
			});
		} finally {
			rmSync(notRepository, { recursive: true, force: true });
		}
	});

	(hasGit && !isWindows ? test : test.skip)('status probes do not acquire optional index locks', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		const trackedFile = join(dir, 'tracked.txt');
		await fs.writeFile(trackedFile, 'tracked');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });

		const marker = join(dir, '.git', 'status-index-refreshed');
		const hook = join(dir, '.git', 'hooks', 'post-index-change');
		await fs.writeFile(hook, '#!/bin/sh\nprintf refreshed > .git/status-index-refreshed\n');
		await fs.chmod(hook, 0o755);
		const future = new Date(Date.now() + 10_000);
		await fs.utimes(trackedFile, future, future);

		const hasChanges = await svc!.hasUncommittedChanges(URI.file(dir));

		assert.deepStrictEqual({ hasChanges, refreshedIndex: existsSync(marker) }, { hasChanges: false, refreshedIndex: false });
	});

	(hasGit ? test : test.skip)('commitAll stages tracked, staged and untracked changes and creates a commit', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'tracked.txt'), 'before');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });

		await fs.writeFile(join(dir, 'tracked.txt'), 'after');
		await fs.writeFile(join(dir, 'staged.txt'), 'staged');
		cp.execFileSync('git', ['add', 'staged.txt'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'untracked.txt'), 'untracked');

		await svc!.commitAll(URI.file(dir), 'commit all changes');

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const lastMessage = cp.execFileSync('git', ['log', '-1', '--format=%s'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const committedFiles = cp.execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], { cwd: dir, env, encoding: 'utf8' }).trim().split(/\r?\n/g).sort();

		assert.deepStrictEqual({ status, lastMessage, committedFiles }, {
			status: '',
			lastMessage: 'commit all changes',
			committedFiles: ['staged.txt', 'tracked.txt', 'untracked.txt'],
		});
	});

	(hasGit ? test : test.skip)('commit with all stages tracked, staged and untracked changes', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'tracked.txt'), 'before');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });

		await fs.writeFile(join(dir, 'tracked.txt'), 'after');
		await fs.writeFile(join(dir, 'staged.txt'), 'staged');
		cp.execFileSync('git', ['add', 'staged.txt'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'untracked.txt'), 'untracked');

		await svc!.commit(URI.file(dir), 'commit all changes', { all: true });

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const lastMessage = cp.execFileSync('git', ['log', '-1', '--format=%s'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const committedFiles = cp.execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], { cwd: dir, env, encoding: 'utf8' }).trim().split(/\r?\n/g).sort();

		assert.deepStrictEqual({ status, lastMessage, committedFiles }, {
			status: '',
			lastMessage: 'commit all changes',
			committedFiles: ['staged.txt', 'tracked.txt', 'untracked.txt'],
		});
	});

	(hasGit ? test : test.skip)('commit with all: tracked leaves untracked files out of the commit', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'tracked.txt'), 'before');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });

		await fs.writeFile(join(dir, 'tracked.txt'), 'after');
		await fs.writeFile(join(dir, 'untracked.txt'), 'untracked');

		await svc!.commit(URI.file(dir), 'commit tracked changes', { all: 'tracked' });

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const committedFiles = cp.execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], { cwd: dir, env, encoding: 'utf8' }).trim().split(/\r?\n/g);

		assert.deepStrictEqual({ status, committedFiles }, { status: '?? untracked.txt', committedFiles: ['tracked.txt'] });
	});

	(hasGit ? test : test.skip)('commit with signCommit false does not sign even when commit.gpgSign is enabled', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		cp.execFileSync('git', ['config', 'commit.gpgSign', 'true'], { cwd: dir, env, stdio: 'pipe' });
		// Any signing attempt fails, as when a background passphrase prompt is dismissed.
		cp.execFileSync('git', ['config', 'gpg.program', join(dir, 'missing-gpg')], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'work.txt'), 'work');

		await svc!.commit(URI.file(dir), 'preserve work', { all: true, signCommit: false });

		const [lastMessage, signatureStatus] = cp.execFileSync('git', ['log', '-1', '--format=%s%n%G?'], { cwd: dir, env, encoding: 'utf8' }).trim().split(/\r?\n/g);
		assert.deepStrictEqual({ lastMessage, signatureStatus }, { lastMessage: 'preserve work', signatureStatus: 'N' });
	});

	(hasGit ? test : test.skip)('createStash stashes tracked, staged and untracked changes', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'tracked.txt'), 'before');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });

		await fs.writeFile(join(dir, 'tracked.txt'), 'after');
		await fs.writeFile(join(dir, 'staged.txt'), 'staged');
		cp.execFileSync('git', ['add', 'staged.txt'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'untracked.txt'), 'untracked');

		await svc!.createStash(URI.file(dir), { message: 'stash all changes', includeUntracked: true });

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const stash = cp.execFileSync('git', ['stash', 'list', '--format=%s'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const stashedFiles = cp.execFileSync('git', ['stash', 'show', '--name-only', '--include-untracked', 'stash@{0}'], { cwd: dir, env, encoding: 'utf8' }).trim().split(/\r?\n/g).sort();

		assert.deepStrictEqual({ status, stash, stashedFiles }, {
			status: '',
			stash: 'On main: stash all changes',
			stashedFiles: ['staged.txt', 'tracked.txt', 'untracked.txt'],
		});
	});

	(hasGit ? test : test.skip)('createStash can stash only staged changes', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'tracked.txt'), 'before');
		cp.execFileSync('git', ['add', 'tracked.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });

		await fs.writeFile(join(dir, 'tracked.txt'), 'after');
		await fs.writeFile(join(dir, 'staged.txt'), 'staged');
		cp.execFileSync('git', ['add', 'staged.txt'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'untracked.txt'), 'untracked');

		await svc!.createStash(URI.file(dir), { message: 'staged changes', staged: true });

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trimEnd().split(/\r?\n/g).sort();
		const stash = cp.execFileSync('git', ['stash', 'list', '--format=%s'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const stashedFiles = cp.execFileSync('git', ['stash', 'show', '--name-only', 'stash@{0}'], { cwd: dir, env, encoding: 'utf8' }).trim().split(/\r?\n/g).sort();

		assert.deepStrictEqual({ status, stash, stashedFiles }, {
			status: [' M tracked.txt', '?? untracked.txt'],
			stash: 'On main: staged changes',
			stashedFiles: ['staged.txt'],
		});
	});

	(hasGit ? test : test.skip)('mergeBranch merges into the current branch', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		cp.execFileSync('git', ['checkout', '-q', '-b', 'agents/session'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'session.txt'), 'session changes');
		cp.execFileSync('git', ['add', 'session.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'session changes'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });

		await svc!.mergeBranch(URI.file(dir), 'agents/session');

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const head = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const source = cp.execFileSync('git', ['rev-parse', 'agents/session'], { cwd: dir, env, encoding: 'utf8' }).trim();
		assert.deepStrictEqual({ status, headMatchesSource: head === source }, { status: '', headMatchesSource: true });
	});

	(hasGit ? test : test.skip)('mergeBranch aborts a conflicted merge', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'shared.txt'), 'base');
		cp.execFileSync('git', ['add', 'shared.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add shared'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'agents/session'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'shared.txt'), 'session');
		cp.execFileSync('git', ['commit', '-q', '-am', 'session changes'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'shared.txt'), 'main');
		cp.execFileSync('git', ['commit', '-q', '-am', 'main changes'], { cwd: dir, env, stdio: 'pipe' });

		let mergeFailed = false;
		try {
			await svc!.mergeBranch(URI.file(dir), 'agents/session');
		} catch {
			mergeFailed = true;
		}

		const status = cp.execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const contents = await fs.readFile(join(dir, 'shared.txt'), 'utf8');
		let mergeHeadExists = true;
		try {
			cp.execFileSync('git', ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd: dir, env, stdio: 'ignore' });
		} catch {
			mergeHeadExists = false;
		}
		assert.deepStrictEqual({ mergeFailed, status, contents, mergeHeadExists }, {
			mergeFailed: true,
			status: '',
			contents: 'main',
			mergeHeadExists: false,
		});
	});

	(hasGit ? test : test.skip)('mergeBranch preserves a pre-existing merge', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		await fs.writeFile(join(dir, 'shared.txt'), 'base');
		cp.execFileSync('git', ['add', 'shared.txt'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add shared'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'agents/session'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'shared.txt'), 'session');
		cp.execFileSync('git', ['commit', '-q', '-am', 'session changes'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'shared.txt'), 'main');
		cp.execFileSync('git', ['commit', '-q', '-am', 'main changes'], { cwd: dir, env, stdio: 'pipe' });
		try {
			cp.execFileSync('git', ['merge', '--no-edit', 'agents/session'], { cwd: dir, env, stdio: 'pipe' });
		} catch {
			// The conflict is the pre-existing merge state under test.
		}

		let errorMessage: string | undefined;
		try {
			await svc!.mergeBranch(URI.file(dir), 'agents/session');
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : String(error);
		}
		let mergeHeadExists = true;
		try {
			cp.execFileSync('git', ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd: dir, env, stdio: 'ignore' });
		} catch {
			mergeHeadExists = false;
		} finally {
			cp.execFileSync('git', ['merge', '--abort'], { cwd: dir, env, stdio: 'pipe' });
		}

		assert.deepStrictEqual({
			rejectedExistingMerge: errorMessage?.includes('another merge is already in progress') === true,
			mergeHeadExists,
		}, {
			rejectedExistingMerge: true,
			mergeHeadExists: true,
		});
	});

	(hasGit ? test : test.skip)('addExistingWorktree attaches a worktree for an existing branch (no -b)', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['branch', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addExistingWorktree(URI.file(dir), URI.file(wtPath), 'feature');
			const fs = await import('fs/promises');
			const stat = await fs.stat(wtPath);
			assert.ok(stat.isDirectory(), 'worktree directory should exist');
		} finally {
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('addWorktree attaches a worktree without creating a new branch', async () => {
		const dir = initRepo();
		cp.execFileSync('git', ['branch', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			const result = await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'feature',
				track: false,
			});

			assert.deepStrictEqual({
				result,
				branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
			}, {
				result: { gitLfsPointerFiles: false },
				branch: 'feature',
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('addWorktree explains a file path that is too long for the file system', async () => {
		const dir = initRepo();
		const run = (args: string[], input?: string) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', input }).trim();
		// A local setting overrides a global one, so Git for Windows also rejects the path.
		run(['config', 'core.longpaths', 'false']);
		// One path component longer than any platform allows.
		const tree = run(['mktree'], `100644 blob ${run(['hash-object', '-w', '--stdin'], 'x\n')}\t${'x'.repeat(300)}\n`);
		run(['update-ref', 'refs/heads/main', run(['commit-tree', tree, '-p', 'main', '-m', 'long path'])]);
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await assert.rejects(svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/long-path', track: false }), {
				message: isWindows
					? 'A file path in the worktree is too long for Windows. If the full path is longer than 260 characters, run `git config --global core.longpaths true` to allow long paths in Git. If a file or folder name is longer than 255 characters, shorten it in the repository.'
					: 'A file path in the worktree is too long for the file system.',
			});
		} finally {
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('addWorktree explains a lock file when the user locale translates git messages', async () => {
		const dir = initRepo();
		mkdirSync(join(dir, '.git', 'refs', 'heads', 'agents'), { recursive: true });
		writeFileSync(join(dir, '.git', 'refs', 'heads', 'agents', 'locked.lock'), '');
		const git = createGitService(disposables, undefined, FrenchLocaleGitService);
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await assert.rejects(
				git.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/locked', track: false }),
				/Another Git process is using the repository\. If no Git process is running, delete the lock file '[^']+[\\/]refs[\\/]heads[\\/]agents[\\/]locked\.lock'\./,
			);
		} finally {
			await rmDirWithRetry(wtPath);
		}
	});

	/** A repository whose `*.bin` files need Git LFS, which can't be run, as on a machine where `git-lfs` is missing. */
	function initRepoWithMissingGitLfs(): { readonly dir: string; readonly pointer: string } {
		const dir = initRepo();
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });
		const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize 1\n`;
		writeFileSync(join(dir, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
		writeFileSync(join(dir, 'large.bin'), pointer);
		run('-c', 'filter.lfs.process=', '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.required=false', 'add', '.');
		run('commit', '-q', '-m', 'add Git LFS pointer');
		run('config', 'filter.lfs.process', '/agent-host-missing-git-lfs/git-lfs filter-process');
		run('config', 'filter.lfs.required', 'true');
		writeFileSync(join(dir, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nprintf >&2 "\\n%s\\n\\n" "This repository is configured for Git LFS but \'git-lfs\' was not found on your path."\nexit 2\n', { mode: 0o755 });
		return { dir, pointer };
	}

	(hasGit ? test : test.skip)('worktree creation and recreation keep Git LFS pointer files when git-lfs is missing', async () => {
		const { dir, pointer } = initRepoWithMissingGitLfs();
		const wtPath = join(dir, '..', `wt-lfs-${Date.now()}`);
		const readWorktree = (result: IAddWorktreeResult) => ({
			result,
			pointer: readFileSync(join(wtPath, 'large.bin'), 'utf8'),
			status: cp.execFileSync('git', ['status', '--porcelain'], { cwd: wtPath, env, encoding: 'utf8' }),
		});

		try {
			const created = readWorktree(await svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/lfs', track: false }));
			await rmDirWithRetry(wtPath);
			const recreated = readWorktree(await svc!.addExistingWorktree(URI.file(dir), URI.file(wtPath), 'agents/lfs'));

			assert.deepStrictEqual({ created, recreated }, {
				created: { result: { gitLfsPointerFiles: true }, pointer, status: '' },
				recreated: { result: { gitLfsPointerFiles: true }, pointer, status: '' },
			});
		} finally {
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('worktree creation with Git LFS pointer files waits for another git process to release index.lock, and reports a lock that stays', async () => {
		const { dir } = initRepoWithMissingGitLfs();
		const lockIndexOnRefresh = (releaseAfterMs: number | undefined) => createGitService(disposables, undefined, class extends AgentHostGitService {
			private _locked = false;
			protected override _spawnGit(workingDirectory: URI, args: readonly string[], options?: { readonly env?: Record<string, string> }): Promise<string | undefined> {
				if (!this._locked && args.includes('update-index')) {
					this._locked = true;
					const gitDir = readFileSync(join(workingDirectory.fsPath, '.git'), 'utf8').replace(/^gitdir: /, '').trim();
					const lock = join(gitDir, 'index.lock');
					writeFileSync(lock, '');
					if (releaseAfterMs !== undefined) {
						setTimeout(() => rmSync(lock, { force: true }), releaseAfterMs);
					}
				}
				return super._spawnGit(workingDirectory, args, options);
			}
		});
		const released = join(dir, '..', `wt-lfs-released-${Date.now()}`);
		const held = join(dir, '..', `wt-lfs-held-${Date.now()}`);

		try {
			const result = await lockIndexOnRefresh(300).addWorktree(URI.file(dir), { path: URI.file(released), commitish: 'main', newBranchName: 'agents/released', track: false });
			const heldError = await lockIndexOnRefresh(undefined).addWorktree(URI.file(dir), { path: URI.file(held), commitish: 'main', newBranchName: 'agents/held', track: false }).then(() => '', (error: Error) => error.message);

			assert.deepStrictEqual({
				released: { result, status: cp.execFileSync('git', ['status', '--porcelain'], { cwd: released, env, encoding: 'utf8' }) },
				heldReportsLock: /^Another Git process is using the repository\. If no Git process is running, delete the lock file '[^']+[\\/]index\.lock'\.$/.test(heldError),
			}, {
				released: { result: { gitLfsPointerFiles: true }, status: '' },
				heldReportsLock: true,
			});
		} finally {
			await rmDirWithRetry(released);
			await rmDirWithRetry(held);
		}
	});

	(hasGit ? test : test.skip)('addWorktree preserves tracking when attaching an existing branch', async () => {
		const dir = initRepo();
		const remotePath = join(dir, 'remote.git');
		cp.execFileSync('git', ['init', '--bare', '-q', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['branch', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['push', '-q', '--set-upstream', 'origin', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'feature',
				track: true,
			});

			assert.deepStrictEqual({
				branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
				upstream: cp.execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
			}, {
				branch: 'feature',
				upstream: 'origin/feature',
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('push sets the upstream on the only remote when it is not origin', async () => {
		const dir = initRepo();
		const remotePath = join(dir, 'remote.git');
		cp.execFileSync('git', ['init', '--bare', '-q', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['remote', 'add', 'upstream', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'agents/session'], { cwd: dir, env, stdio: 'pipe' });

		await svc!.push(URI.file(dir), { ref: 'agents/session', setUpstream: true });

		assert.strictEqual(cp.execFileSync('git', ['rev-parse', '--abbrev-ref', 'agents/session@{upstream}'], { cwd: dir, env, encoding: 'utf8' }).trim(), 'upstream/agents/session');
	});

	(hasGit ? test : test.skip)('addWorktree tracks an explicitly selected remote when creating its local branch', async () => {
		const dir = initRepo();
		const remotePath = join(dir, 'remote.git');
		cp.execFileSync('git', ['init', '--bare', '-q', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['push', '-q', 'origin', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['branch', '-D', 'feature'], { cwd: dir, env, stdio: 'pipe' });
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'origin/feature',
				newBranchName: 'feature',
				track: true,
			});

			assert.deepStrictEqual({
				branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
				upstream: cp.execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
			}, {
				branch: 'feature',
				upstream: 'origin/feature',
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('addWorktree tracks a differently named remote branch so a session branch follows a pull request', async () => {
		const dir = initRepo();
		const remotePath = join(dir, 'remote.git');
		cp.execFileSync('git', ['init', '--bare', '-q', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'feature/pr'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'pull request'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['push', '-q', 'origin', 'feature/pr'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });
		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'origin/feature/pr',
				newBranchName: 'agents/pr-42-session',
				track: true,
			});

			assert.deepStrictEqual({
				branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
				upstream: cp.execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
				localPullRequestBranch: cp.execFileSync('git', ['rev-parse', 'feature/pr'], { cwd: dir, env, encoding: 'utf8' }).trim() === cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
			}, {
				branch: 'agents/pr-42-session',
				upstream: 'origin/feature/pr',
				localPullRequestBranch: true,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/pr-42-session'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('fetch updates the selected remote branch with a narrowed fetch refspec', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		const remotePath = join(dir, 'remote.git');
		const remoteName = 'team/origin';
		const publisherPath = join(dir, 'publisher');
		cp.execFileSync('git', ['init', '--bare', '-q', remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['remote', 'add', remoteName, remotePath], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['branch', 'release'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['push', '-q', remoteName, 'main', 'release'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['fetch', '-q', remoteName, `refs/heads/main:refs/remotes/${remoteName}/main`], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['config', '--replace-all', `remote.${remoteName}.fetch`, `+refs/heads/release:refs/remotes/${remoteName}/release`], { cwd: dir, env, stdio: 'pipe' });
		const staleRemoteCommit = cp.execFileSync('git', ['rev-parse', `${remoteName}/main`], { cwd: dir, env, encoding: 'utf8' }).trim();

		cp.execFileSync('git', ['clone', '-q', '--branch', 'main', remotePath, publisherPath], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(publisherPath, 'remote-latest.txt'), 'latest');
		cp.execFileSync('git', ['add', 'remote-latest.txt'], { cwd: publisherPath, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'remote latest'], { cwd: publisherPath, env, stdio: 'pipe' });
		cp.execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: publisherPath, env, stdio: 'pipe' });
		const latestRemoteCommit = cp.execFileSync('git', ['--git-dir', remotePath, 'rev-parse', 'refs/heads/main'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const branch = await svc!.getBranch(URI.file(dir), `${remoteName}/main`);
		if (branch?.kind !== GitRefType.RemoteHead) {
			throw new Error(`Expected ${remoteName}/main to resolve to a remote branch`);
		}

		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.fetch(URI.file(dir), branch);
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: `${remoteName}/main`,
				newBranchName: 'agents/test-remote-start-point',
				track: false,
			});

			assert.deepStrictEqual({
				resolvedBranch: branch,
				remoteWasAhead: staleRemoteCommit !== latestRemoteCommit,
				fetchedRemoteCommit: cp.execFileSync('git', ['rev-parse', `${remoteName}/main`], { cwd: dir, env, encoding: 'utf8' }).trim(),
				worktreeCommit: cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
				hasLatestFile: existsSync(join(wtPath, 'remote-latest.txt')),
			}, {
				resolvedBranch: {
					ref: `refs/remotes/${remoteName}/main`,
					name: `${remoteName}/main`,
					remote: remoteName,
					kind: GitRefType.RemoteHead,
				},
				remoteWasAhead: true,
				fetchedRemoteCommit: latestRemoteCommit,
				worktreeCommit: latestRemoteCommit,
				hasLatestFile: true,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('fetch bounds an unresponsive remote to the default git timeout unless its caller overrides the timeout', async function () {
		const dir = initRepo();
		const sockets = new Set<Socket>();
		const server = createServer(socket => {
			sockets.add(socket);
			// Terminating git fetch can reset its TCP connection on Windows.
			socket.on('error', (error: NodeJS.ErrnoException) => assert.strictEqual(error.code, 'ECONNRESET'));
			socket.on('close', () => sockets.delete(socket));
		});
		disposables.add(toDisposable(() => {
			for (const socket of sockets) {
				socket.destroy();
			}
			server.close();
		}));
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		const address = server.address();
		assert.ok(address && typeof address !== 'string');
		cp.execFileSync('git', ['remote', 'add', 'unresponsive', `git://127.0.0.1:${address.port}/repo`], { cwd: dir, env, stdio: 'pipe' });
		const branch = { kind: GitRefType.RemoteHead as const, remote: 'unresponsive', name: 'unresponsive/main', ref: 'refs/remotes/unresponsive/main' };

		// Waiting for the real 30 second default would make this the slowest node.js integration test, so a
		// service with a shorter default observes that fetch uses the default timeout.
		const shortTimeoutSvc = createGitService(disposables, undefined, ShortTimeoutGitService);
		await assert.rejects(shortTimeoutSvc.fetch(URI.file(dir), branch), /git fetch timed out after 300ms/);
		await assert.rejects(shortTimeoutSvc.fetch(URI.file(dir), branch, { timeout: 100 }), /git fetch timed out after 100ms/);
	});

	(hasGit ? test : test.skip)('removeWorktree preserves dirty work unless forced', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		const wtPath = join(dir, '..', `wt-dirty-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/dirty-worktree',
				track: false,
			});
			await fs.writeFile(join(wtPath, 'untracked.txt'), 'keep me');

			let safeRemovalFailed = false;
			try {
				await svc!.removeWorktree(URI.file(dir), URI.file(wtPath));
			} catch {
				safeRemovalFailed = true;
			}
			const existsAfterSafeRemoval = existsSync(wtPath);

			await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true });

			assert.deepStrictEqual({
				safeRemovalFailed,
				existsAfterSafeRemoval,
				existsAfterForcedRemoval: existsSync(wtPath),
			}, {
				safeRemovalFailed: true,
				existsAfterSafeRemoval: true,
				existsAfterForcedRemoval: false,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/dirty-worktree'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('removeWorktree forgets the cached repository roots of the removed worktree', async () => {
		const dir = initRepo();
		const wtPath = join(dir, '..', `wt-root-cache-${Date.now()}`);
		const worktree = URI.file(wtPath);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: worktree,
				commitish: 'main',
				newBranchName: 'agents/root-cache-worktree',
				track: false,
			});
			mkdirSync(join(wtPath, 'nested'));
			// Git reports the canonical path, which differs from `wtPath` where the temp directory is a symlink (macOS).
			const canonicalRoot = URI.file(cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: wtPath, env, encoding: 'utf8' }).trim());
			const directories = [worktree, URI.file(join(wtPath, 'nested')), canonicalRoot];
			const before = await Promise.all(directories.map(directory => svc!.getRepositoryRoot(directory)));

			await svc!.removeWorktree(URI.file(dir), worktree);

			const after = await Promise.all(directories.map(directory => svc!.getRepositoryRoot(directory)));
			assert.deepStrictEqual({
				before: before.map(root => root?.fsPath),
				after,
				hasGitRoot: svc!.hasGitRoot(worktree).get(),
			}, {
				before: [canonicalRoot.fsPath, canonicalRoot.fsPath, canonicalRoot.fsPath],
				after: [undefined, undefined, undefined],
				hasGitRoot: undefined,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), worktree, { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/root-cache-worktree'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('removeWorktree forgets the canonical root when only a descendant was looked up through a symlinked parent', async () => {
		const dir = initRepo();
		const parent = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-git-wt-parent-')));
		const linkedParent = `${parent}-link`;
		const worktree = URI.file(join(linkedParent, 'wt'));
		try {
			// A junction on Windows, which needs no symlink privilege; the type is ignored elsewhere.
			symlinkSync(parent, linkedParent, 'junction');
			await svc!.addWorktree(URI.file(dir), {
				path: worktree,
				commitish: 'main',
				newBranchName: 'agents/symlinked-parent-worktree',
				track: false,
			});
			mkdirSync(join(parent, 'wt', 'nested'));
			const nested = URI.file(join(linkedParent, 'wt', 'nested'));
			const canonicalRoot = URI.file(cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: join(parent, 'wt'), env, encoding: 'utf8' }).trim());
			const before = await svc!.getRepositoryRoot(nested);

			await svc!.removeWorktree(URI.file(dir), worktree);

			assert.deepStrictEqual({
				before: before?.fsPath,
				after: [await svc!.getRepositoryRoot(nested), await svc!.getRepositoryRoot(canonicalRoot)],
				hasGitRoot: svc!.hasGitRoot(canonicalRoot).get(),
			}, {
				before: canonicalRoot.fsPath,
				after: [undefined, undefined],
				hasGitRoot: undefined,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), worktree, { force: true }); } catch { /* best-effort cleanup */ }
			// `rmSync` treats a Windows junction as a directory; `rmdirSync` removes the junction without following it.
			try { (isWindows ? rmdirSync : unlinkSync)(linkedParent); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(parent);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/symlinked-parent-worktree'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('removeWorktree prunes a lingering admin entry when the working tree is already gone', async () => {
		const dir = initRepo();
		const suffix = `wt-prune-${Date.now()}`;
		const wtPath = join(dir, '..', suffix);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/prune-worktree',
				track: false,
			});
			// Reproduce the CI teardown race: the working tree directory is gone
			// but git still holds the `.git/worktrees/<id>` admin entry, so a plain
			// `git worktree remove` fails — removeWorktree must fall back to prune.
			rmSync(wtPath, { recursive: true, force: true });
			const listedBefore = cp.execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, env, encoding: 'utf8' });

			await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true });

			const listedAfter = cp.execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, env, encoding: 'utf8' });
			assert.deepStrictEqual({
				registeredBefore: listedBefore.includes(suffix),
				registeredAfter: listedAfter.includes(suffix),
			}, {
				registeredBefore: true,
				registeredAfter: false,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/prune-worktree'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('removeWorktree rejects instead of falsely succeeding when the admin entry cannot be deleted', async () => {
		const dir = initRepo();
		const suffix = `wt-leak-${Date.now()}`;
		const wtPath = join(dir, '..', suffix);
		let worktreeLocked = false;
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/leak-worktree',
				track: false,
			});
			cp.execFileSync('git', ['worktree', 'lock', wtPath], { cwd: dir, env, stdio: 'pipe' });
			worktreeLocked = true;
			// A locked missing worktree makes prune exit 0 while retaining the admin entry on every OS.
			rmSync(wtPath, { recursive: true, force: true });

			await assert.rejects(
				svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }),
				'removeWorktree must reject when the worktree stays registered, not report a false success',
			);

			const listed = cp.execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, env, encoding: 'utf8' });
			assert.ok(listed.includes(suffix), 'the still-registered worktree must surface as a leak, not be masked');
		} finally {
			if (worktreeLocked) {
				try { cp.execFileSync('git', ['worktree', 'unlock', wtPath], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
			}
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/leak-worktree'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('forced removal preserves dirty non-ignored work in a recovery ref', async () => {
		const dir = initRepo();
		const wtPath = join(dir, 'checkout');
		await svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/preserve', track: false });
		writeFileSync(join(wtPath, 'untracked.txt'), 'recover this work');
		const head = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wtPath, env, encoding: 'utf8' }).trim();

		await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true });

		const refs = cp.execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/vscode-preserved-worktrees/'], { cwd: dir, env, encoding: 'utf8' }).trim().split('\n');
		assert.deepStrictEqual({
			exists: existsSync(wtPath),
			refs: refs.length,
			preserved: cp.execFileSync('git', ['show', `${refs[0]}:untracked.txt`], { cwd: dir, env, encoding: 'utf8' }),
			author: cp.execFileSync('git', ['log', '-1', '--format=%ae', refs[0]], { cwd: dir, env, encoding: 'utf8' }).trim(),
			branchHead: cp.execFileSync('git', ['rev-parse', 'agents/preserve'], { cwd: dir, env, encoding: 'utf8' }).trim(),
		}, { exists: false, refs: 1, preserved: 'recover this work', author: cp.execFileSync('git', ['config', 'user.email'], { cwd: dir, encoding: 'utf8' }).trim(), branchHead: head });
	});

	(hasGit ? test : test.skip)('forced removal preserves dirty work when the repository has no Git identity', async () => {
		const dir = initRepo();
		const wtPath = join(dir, 'checkout');
		await svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/no-identity', track: false });
		writeFileSync(join(wtPath, 'untracked.txt'), 'recover this work');
		cp.execFileSync('git', ['config', '--unset', 'user.email'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['config', 'user.useConfigOnly', 'true'], { cwd: dir, env, stdio: 'pipe' });
		const emptyGlobalConfig = join(dir, '.git', 'empty-global.gitconfig');
		writeFileSync(emptyGlobalConfig, '');
		// Hide every identity source: global/system config, config injected through the environment, and identity variables.
		const overrides: Record<string, string | undefined> = { GIT_CONFIG_GLOBAL: emptyGlobalConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: undefined, GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined };
		const saved = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
		const apply = (values: Record<string, string | undefined>) => {
			for (const [key, value] of Object.entries(values)) {
				if (value === undefined) {
					delete process.env[key];
				} else {
					process.env[key] = value;
				}
			}
		};
		apply(overrides);
		try {
			await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true });
			const refs = cp.execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/vscode-preserved-worktrees/'], { cwd: dir, env, encoding: 'utf8' }).trim().split('\n');
			assert.deepStrictEqual({
				exists: existsSync(wtPath),
				preserved: cp.execFileSync('git', ['show', `${refs[0]}:untracked.txt`], { cwd: dir, env, encoding: 'utf8' }),
				author: cp.execFileSync('git', ['log', '-1', '--format=%ae', refs[0]], { cwd: dir, env, encoding: 'utf8' }).trim(),
			}, { exists: false, preserved: 'recover this work', author: 'vscode@localhost' });
		} finally {
			apply(saved);
		}
	});

	(hasGit ? test : test.skip)('explicit discard removes dirty work without a recovery ref and retains committed history', async () => {
		const dir = initRepo();
		const wtPath = join(dir, '..', `wt-discard-${Date.now()}`);
		const fs = await import('fs/promises');
		try {
			await svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/discard', track: false });
			const head = cp.execFileSync('git', ['rev-parse', 'agents/discard'], { cwd: dir, env, encoding: 'utf8' }).trim();
			await fs.writeFile(join(wtPath, 'untracked.txt'), 'discard this work');
			await fs.writeFile(join(wtPath, '.gitignore'), 'ignored.txt\n');
			await fs.writeFile(join(wtPath, 'ignored.txt'), 'discard ignored work');
			await assert.rejects(svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { discardChanges: true }), /requires forced removal/);
			await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true, discardChanges: true });
			assert.deepStrictEqual({
				exists: existsSync(wtPath),
				recoveryRefs: cp.execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/vscode-preserved-worktrees/'], { cwd: dir, env, encoding: 'utf8' }).trim(),
				branchHead: cp.execFileSync('git', ['rev-parse', 'agents/discard'], { cwd: dir, env, encoding: 'utf8' }).trim(),
			}, { exists: false, recoveryRefs: '', branchHead: head });
		} finally {
			await rmDirWithRetry(wtPath);
		}
	});

	(hasGit ? test : test.skip)('forced removal aborts when preservation cannot capture the worktree', async () => {
		const dir = initRepo();
		const wtPath = join(dir, 'checkout');
		await svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/preserve-failure', track: false });
		writeFileSync(join(wtPath, 'untracked.txt'), 'keep this work');
		const capture = svc!.captureWorkingTreeAsTree;
		svc!.captureWorkingTreeAsTree = async () => undefined;
		try {
			await assert.rejects(svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }), /Cannot preserve worktree/);
			assert.deepStrictEqual({ exists: existsSync(wtPath), registered: await svc!.isWorktreeRegistered(URI.file(dir), URI.file(wtPath)) }, { exists: true, registered: true });
		} finally {
			svc!.captureWorkingTreeAsTree = capture;
		}
	});

	(hasGit ? test : test.skip)('forced removal keeps registered leftover files when missing metadata prevents preservation', async () => {
		const dir = initRepo();
		const wtPath = join(dir, 'checkout');
		await svc!.addWorktree(URI.file(dir), { path: URI.file(wtPath), commitish: 'main', newBranchName: 'agents/partial', track: false });
		rmSync(join(wtPath, '.git'));
		writeFileSync(join(wtPath, 'leftover.txt'), 'partial deletion');
		await assert.rejects(svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }), /its .git file is missing/);
		assert.deepStrictEqual({ exists: existsSync(wtPath), registered: await svc!.isWorktreeRegistered(URI.file(dir), URI.file(wtPath)) }, { exists: true, registered: true });
	});

	(hasGit ? test : test.skip)('forced residue cleanup rejects a replacement symlink', async () => {
		const dir = initRepo();
		const outside = join(dir, 'keep');
		mkdirSync(outside);
		writeFileSync(join(outside, 'keep.txt'), 'keep');
		const residue = join(dir, 'residue');
		await (await import('fs/promises')).symlink(outside, residue, 'dir');
		await assert.rejects(svc!.removeWorktree(URI.file(dir), URI.file(residue), { force: true }), /unsafe worktree residue/);
		assert.strictEqual(existsSync(join(outside, 'keep.txt')), true);
	});

	// Residual case of #329982: git can de-register a worktree while leaving its directory behind.
	(hasGit ? test : test.skip)('removeWorktree deletes a de-registered residual directory only when forced', async () => {
		const dir = initRepo();
		const suffix = `wt-orphan-${Date.now()}`;
		const wtPath = join(dir, '..', suffix);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/orphan-worktree',
				track: false,
			});
			// De-register the worktree (delete git's admin entries) while leaving the working-tree directory in place.
			const adminRoot = join(dir, '.git', 'worktrees');
			for (const entry of readdirSync(adminRoot)) {
				rmSync(join(adminRoot, entry), { recursive: true, force: true });
			}
			// Pin the precondition so the test cannot silently rot into the prune/verify path.
			const listed = cp.execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, env, encoding: 'utf8' });
			assert.deepStrictEqual({
				dirPresent: existsSync(wtPath),
				stillRegistered: listed.includes(suffix),
			}, {
				dirPresent: true,
				stillRegistered: false,
			});

			let unforcedRemovalFailed = false;
			try {
				await svc!.removeWorktree(URI.file(dir), URI.file(wtPath));
			} catch {
				unforcedRemovalFailed = true;
			}
			const existsAfterUnforcedRemoval = existsSync(wtPath);
			await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true });

			assert.deepStrictEqual({
				unforcedRemovalFailed,
				existsAfterUnforcedRemoval,
				existsAfterForcedRemoval: existsSync(wtPath),
			}, {
				unforcedRemovalFailed: true,
				existsAfterUnforcedRemoval: true,
				existsAfterForcedRemoval: false,
			});
		} finally {
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/orphan-worktree'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	// Fail-closed guard: when git cannot confirm the worktree is unregistered (e.g.
	// the repository is gone), a failed removal must propagate rather than be
	// silently reported as success.
	(hasGit ? test : test.skip)('removeWorktree refuses deletion when git cannot confirm registration', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-nonrepo-'));
		const wtPath = join(tmpRoot, 'wt');
		mkdirSync(wtPath); // exists -> deterministic `git worktree remove` branch
		await assert.rejects(
			svc!.removeWorktree(URI.file(tmpRoot), URI.file(wtPath), { force: true }),
			/Cannot preserve registered worktree/,
		);
	});

	(hasGit ? test : test.skip)('addWorktree uses the selected local branch when its origin ref is newer', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');
		cp.execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', '-b', 'upstream', 'main'], { cwd: dir, env, stdio: 'pipe' });
		await fs.writeFile(join(dir, 'upstream.txt'), 'upstream');
		cp.execFileSync('git', ['add', '.'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'upstream'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir, env, stdio: 'pipe' });

		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/test-local-start-point',
				track: false,
			});
			assert.deepStrictEqual({
				worktreeCommit: cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wtPath, env, encoding: 'utf8' }).trim(),
				hasUpstreamFile: existsSync(join(wtPath, 'upstream.txt')),
			}, {
				worktreeCommit: cp.execFileSync('git', ['rev-parse', 'main'], { cwd: dir, env, encoding: 'utf8' }).trim(),
				hasUpstreamFile: false,
			});
			assert.throws(() => cp.execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { cwd: wtPath, env, stdio: 'pipe' }), /fatal:/);
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/test-local-start-point'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('copyWorktreeIncludeFiles copies matched git-ignored files, collapsing wholly-ignored folders', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');

		await fs.writeFile(join(dir, '.gitignore'), '.env\nsecrets/\nbuild/\npartial/\n*.local\n');

		// Matched root file.
		await fs.writeFile(join(dir, '.env'), 'SECRET=1');
		// Wholly-ignored dir, fully matched by `secrets/**` -> collapsed to one recursive copy.
		await fs.mkdir(join(dir, 'secrets', 'nested'), { recursive: true });
		await fs.writeFile(join(dir, 'secrets', 'key.txt'), 'key');
		await fs.writeFile(join(dir, 'secrets', 'nested', 'deep.txt'), 'deep');
		// Wholly-ignored dir that no glob matches -> must be skipped entirely.
		await fs.mkdir(join(dir, 'build'), { recursive: true });
		await fs.writeFile(join(dir, 'build', 'output.txt'), 'artifact');
		// Wholly-ignored dir only partially matched by `partial/*.txt` -> must NOT
		// collapse; only the matched file is copied, its sibling is left behind.
		await fs.mkdir(join(dir, 'partial'), { recursive: true });
		await fs.writeFile(join(dir, 'partial', 'keep.txt'), 'keep');
		await fs.writeFile(join(dir, 'partial', 'skip.bin'), 'skip');
		// Partially-tracked dir: an ignored file is matched by `app/**`, but the
		// tracked sibling must never be copied/clobbered even though it too is
		// under `app/` (it is not a git-ignored file, so it is not a candidate).
		await fs.mkdir(join(dir, 'app'), { recursive: true });
		await fs.writeFile(join(dir, 'app', 'main.ts'), 'committed');
		await fs.writeFile(join(dir, 'app', 'config.local'), 'local');
		cp.execFileSync('git', ['add', 'app/main.ts'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add tracked'], { cwd: dir, env, stdio: 'pipe' });
		// Uncommitted change to the tracked file: if the folder were wrongly
		// collapsed/copied, the worktree checkout would be overwritten with this.
		await fs.writeFile(join(dir, 'app', 'main.ts'), 'MODIFIED');

		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/include-files',
				track: false,
			});
			const progress: { filesDone: number; filesTotal: number }[] = [];
			await svc!.copyWorktreeIncludeFiles(URI.file(dir), URI.file(wtPath), ['.env', 'secrets/**', 'partial/*.txt', 'app/**'], 'include-files-session', sample => progress.push(sample));

			const read = async (relativePath: string) => {
				try { return await fs.readFile(join(wtPath, relativePath), 'utf8'); } catch { return undefined; }
			};

			assert.deepStrictEqual({
				env: await read('.env'),
				secretKey: await read(join('secrets', 'key.txt')),
				secretDeep: await read(join('secrets', 'nested', 'deep.txt')),
				buildArtifact: await read(join('build', 'output.txt')),
				partialKeep: await read(join('partial', 'keep.txt')),
				partialSkip: await read(join('partial', 'skip.bin')),
				appConfig: await read(join('app', 'config.local')),
				appTracked: await read(join('app', 'main.ts')),
				// One sample per copied entry (`secrets/` collapsed, plus three
				// standalone files), but counted in the 5 files they cover so
				// the collapsed directory isn't under-weighted. Completion order
				// is nondeterministic, so only the totals are asserted.
				progressSamples: progress.length,
				progressTotals: [...new Set(progress.map(sample => sample.filesTotal))],
				progressDone: progress.at(-1)?.filesDone,
			}, {
				env: 'SECRET=1',
				secretKey: 'key',
				secretDeep: 'deep',
				buildArtifact: undefined,
				partialKeep: 'keep',
				partialSkip: undefined,
				appConfig: 'local',
				appTracked: 'committed',
				progressSamples: 4,
				progressTotals: [5],
				progressDone: 5,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/include-files'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('symlinkWorktreeFolders symlinks only matching wholly-ignored folders', async () => {
		const dir = initRepo();
		const fs = await import('fs/promises');

		await fs.writeFile(join(dir, '.gitignore'), 'node_modules/\ncache/\n.cache/\nshared/\ntracked-cache/\npartial-cache/*\n!partial-cache/keep/\n!partial-cache/keep/data\n');
		await fs.mkdir(join(dir, 'node_modules', 'a'), { recursive: true });
		await fs.writeFile(join(dir, 'node_modules', 'a', 'index.js'), 'module');
		await fs.mkdir(join(dir, 'packages', 'a', 'cache'), { recursive: true });
		await fs.writeFile(join(dir, 'packages', 'a', 'cache', 'data'), 'cache');
		await fs.mkdir(join(dir, 'generated'), { recursive: true });
		await fs.writeFile(join(dir, 'generated', 'data'), 'generated');
		await fs.mkdir(join(dir, 'shared'), { recursive: true });
		await fs.writeFile(join(dir, 'shared', 'data'), 'shared');
		await fs.mkdir(join(dir, '.cache', 'deps'), { recursive: true });
		await fs.writeFile(join(dir, '.cache', 'deps', 'package'), 'dependency');
		await fs.writeFile(join(dir, '.cache', 'config.json'), 'config');
		await fs.mkdir(join(dir, 'tracked-cache'), { recursive: true });
		await fs.writeFile(join(dir, 'tracked-cache', 'tracked'), 'tracked');
		await fs.writeFile(join(dir, 'tracked-cache', 'ignored'), 'ignored');
		await fs.mkdir(join(dir, 'partial-cache', 'drop'), { recursive: true });
		await fs.writeFile(join(dir, 'partial-cache', 'drop', 'data'), 'drop');
		await fs.mkdir(join(dir, 'partial-cache', 'keep'), { recursive: true });
		await fs.writeFile(join(dir, 'partial-cache', 'keep', 'data'), 'keep');
		cp.execFileSync('git', ['add', '.gitignore'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['add', '-f', 'tracked-cache/tracked'], { cwd: dir, env, stdio: 'pipe' });
		cp.execFileSync('git', ['commit', '-q', '-m', 'add ignore rules'], { cwd: dir, env, stdio: 'pipe' });

		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		try {
			await svc!.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/symlink-folders',
				track: false,
			});
			const symlinkedFolders = await svc!.symlinkWorktreeFolders(URI.file(dir), URI.file(wtPath), [
				'node_modules/**',
				'packages/**',
				'.cache/deps/**',
				'generated/**',
				'shared/**',
				'tracked-cache/**',
				'partial-cache/**',
			], 'symlink-folders-session');
			await svc!.copyWorktreeIncludeFiles(URI.file(dir), URI.file(wtPath), ['shared/**', '.cache/**'], 'symlink-folders-include-session', undefined, symlinkedFolders);

			const nodeModules = join(wtPath, 'node_modules');
			const packageCache = join(wtPath, 'packages', 'a', 'cache');
			const shared = join(wtPath, 'shared');
			const nestedCache = join(wtPath, '.cache', 'deps');
			assert.deepStrictEqual({
				nodeModulesIsSymlink: (await fs.lstat(nodeModules)).isSymbolicLink(),
				nodeModulesTarget: await fs.realpath(nodeModules),
				packageCacheIsSymlink: (await fs.lstat(packageCache)).isSymbolicLink(),
				packageCacheTarget: await fs.realpath(packageCache),
				nestedCacheIsSymlink: (await fs.lstat(nestedCache)).isSymbolicLink(),
				nestedCacheTarget: await fs.realpath(nestedCache),
				cacheConfig: await fs.readFile(join(wtPath, '.cache', 'config.json'), 'utf8'),
				sharedIsSymlinkAfterIncludeCopy: (await fs.lstat(shared)).isSymbolicLink(),
				generatedExists: existsSync(join(wtPath, 'generated')),
				trackedCacheIsSymlink: (await fs.lstat(join(wtPath, 'tracked-cache'))).isSymbolicLink(),
				partialCacheIsSymlink: (await fs.lstat(join(wtPath, 'partial-cache'))).isSymbolicLink(),
				partialCacheDropIsSymlink: (await fs.lstat(join(wtPath, 'partial-cache', 'drop'))).isSymbolicLink(),
				partialCacheKeepExists: existsSync(join(wtPath, 'partial-cache', 'keep')),
			}, {
				nodeModulesIsSymlink: true,
				nodeModulesTarget: await fs.realpath(join(dir, 'node_modules')),
				packageCacheIsSymlink: true,
				packageCacheTarget: await fs.realpath(join(dir, 'packages', 'a', 'cache')),
				nestedCacheIsSymlink: true,
				nestedCacheTarget: await fs.realpath(join(dir, '.cache', 'deps')),
				cacheConfig: 'config',
				sharedIsSymlinkAfterIncludeCopy: true,
				generatedExists: false,
				trackedCacheIsSymlink: false,
				partialCacheIsSymlink: false,
				partialCacheDropIsSymlink: true,
				partialCacheKeepExists: false,
			});
		} finally {
			try { await svc!.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/symlink-folders'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});

	(hasGit ? test : test.skip)('copyWorktreeIncludeFiles matches patterns with .gitignore semantics', async () => {
		const dir = initRepo();
		const logService = new TestLogService();
		const service = createGitService(disposables, logService);
		const fs = await import('fs/promises');
		// Pin case sensitivity so the result does not depend on the platform default.
		cp.execFileSync('git', ['config', 'core.ignorecase', 'false'], { cwd: dir, env, stdio: 'pipe' });

		await fs.writeFile(join(dir, '.gitignore'), '.env\n*.local\nnode_modules\nlogs/\n*.json\n\\#notes\n');
		const ignoredFiles = ['.env', 'app/.env', 'root.local', 'app/root.local', 'node_modules/a/index.js', 'pkg/node_modules/b/index.js', 'logs/keep.log', 'logs/skip.log', 'a.json', '{a,b}.json', '#notes'];
		for (const file of ignoredFiles) {
			await fs.mkdir(join(dir, file, '..'), { recursive: true });
			await fs.writeFile(join(dir, file), file);
		}

		const wtPath = join(dir, '..', `wt-${Date.now()}`);
		// Characters that are unsafe in a file name must not let the temporary
		// patterns directory escape `tmpDir`.
		const sessionId = '../include-files/session';
		try {
			await service.addWorktree(URI.file(dir), {
				path: URI.file(wtPath),
				commitish: 'main',
				newBranchName: 'agents/include-files-gitignore',
				track: false,
			});
			await service.copyWorktreeIncludeFiles(URI.file(dir), URI.file(wtPath), [
				'.env', // unanchored: matches at any depth
				'/root.local', // anchored to the repository root
				'node_modules', // no trailing slash: matches the directory contents
				'logs/*',
				'!logs/skip.log', // negation
				'{a,b}.json', // no brace expansion: matches the literal file name
				'#notes', // comment: matches nothing
				'a.json\n!x', // line break: dropped
			], sessionId);

			const copied = ignoredFiles.filter(file => existsSync(join(wtPath, file))).sort();

			assert.deepStrictEqual({
				copied,
				lineBreakWarning: logService.warnings.some(warning => warning.includes('Ignoring 1 pattern(s) containing line breaks')),
				tempDirectoryRemoved: !existsSync(join(tmpdir(), 'agent-host-worktree-include-.._include-files_session')),
			}, {
				copied: [
					'.env',
					'app/.env',
					'logs/keep.log',
					'node_modules/a/index.js',
					'pkg/node_modules/b/index.js',
					'root.local',
					'{a,b}.json',
				],
				lineBreakWarning: true,
				tempDirectoryRemoved: true,
			});
		} finally {
			try { await service.removeWorktree(URI.file(dir), URI.file(wtPath), { force: true }); } catch { /* best-effort cleanup */ }
			await rmDirWithRetry(wtPath);
			try { cp.execFileSync('git', ['branch', '-D', 'agents/include-files-gitignore'], { cwd: dir, env, stdio: 'ignore' }); } catch { /* best-effort cleanup */ }
		}
	});
});

suite('AgentHostGitService - restore (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	async function initRepoWithFiles(files: Record<string, string>): Promise<string> {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-restore-'));
		const fs = await import('fs/promises');
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		for (const [name, content] of Object.entries(files)) {
			await fs.writeFile(join(tmpRoot!, name), content);
		}
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		return tmpRoot!;
	}

	(hasGit ? test : test.skip)('reverts a modified working-tree file to the committed content', async () => {
		const fs = await import('fs/promises');
		const dir = await initRepoWithFiles({ 'a.txt': 'original' });
		await fs.writeFile(join(dir, 'a.txt'), 'changed');

		await svc!.restore(URI.file(dir), ['a.txt']);

		assert.strictEqual(await fs.readFile(join(dir, 'a.txt'), 'utf8'), 'original');
	});

	(hasGit ? test : test.skip)('with `staged: true` un-stages a file without touching the working tree', async () => {
		const fs = await import('fs/promises');
		const dir = await initRepoWithFiles({ 'a.txt': 'original' });
		await fs.writeFile(join(dir, 'a.txt'), 'changed');
		cp.execFileSync('git', ['add', 'a.txt'], { cwd: dir, env, stdio: 'pipe' });

		await svc!.restore(URI.file(dir), ['a.txt'], { staged: true });

		const stagedDiff = cp.execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, env, encoding: 'utf8' }).trim();
		const workingTree = await fs.readFile(join(dir, 'a.txt'), 'utf8');
		assert.deepStrictEqual({ stagedDiff, workingTree }, { stagedDiff: '', workingTree: 'changed' });
	});

	(hasGit ? test : test.skip)('with `ref` restores content from a specific commit', async () => {
		const fs = await import('fs/promises');
		const dir = await initRepoWithFiles({ 'a.txt': 'v1' });
		const v1Sha = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, env, encoding: 'utf8' }).trim();
		await fs.writeFile(join(dir, 'a.txt'), 'v2');
		cp.execFileSync('git', ['commit', '-q', '-am', 'v2'], { cwd: dir, env, stdio: 'pipe' });

		await svc!.restore(URI.file(dir), ['a.txt'], { ref: v1Sha });

		assert.strictEqual(await fs.readFile(join(dir, 'a.txt'), 'utf8'), 'v1');
	});

	(hasGit ? test : test.skip)('with no paths restores every modified file in the working tree', async () => {
		const fs = await import('fs/promises');
		const dir = await initRepoWithFiles({ 'a.txt': 'one', 'b.txt': 'two' });
		await fs.writeFile(join(dir, 'a.txt'), 'mutated-a');
		await fs.writeFile(join(dir, 'b.txt'), 'mutated-b');

		await svc!.restore(URI.file(dir), []);

		const [a, b] = await Promise.all([
			fs.readFile(join(dir, 'a.txt'), 'utf8'),
			fs.readFile(join(dir, 'b.txt'), 'utf8'),
		]);
		assert.deepStrictEqual({ a, b }, { a: 'one', b: 'two' });
	});

	(hasGit ? test : test.skip)('rejects when run against a non-git directory', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-nongit-restore-'));
		tmpRoot = dir;
		await assert.rejects(() => svc!.restore(URI.file(dir), ['a.txt']));
	});
});

suite('AgentHostGitService - overlayPathIntoTree (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	async function initRepoWithFiles(files: Record<string, string>): Promise<{ dir: string; run: (...args: string[]) => Buffer }> {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-overlay-'));
		const fs = await import('fs/promises');
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		for (const [name, content] of Object.entries(files)) {
			await fs.writeFile(join(tmpRoot!, name), content);
		}
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		return { dir: tmpRoot!, run };
	}

	const headTree = (dir: string) => cp.execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: dir, env, encoding: 'utf8' }).trim();
	const lsTree = (dir: string, tree: string) => cp.execFileSync('git', ['ls-tree', '-r', '--name-only', tree], { cwd: dir, env, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
	const blobAt = (dir: string, tree: string, path: string) => cp.execFileSync('git', ['cat-file', 'blob', `${tree}:${path}`], { cwd: dir, env, encoding: 'utf8' });

	(hasGit ? test : test.skip)('overlays a modified path from the source tree, leaving other paths untouched', async () => {
		const fs = await import('fs/promises');
		const { dir } = await initRepoWithFiles({ 'a.txt': 'a-v1\n', 'b.txt': 'b-v1\n' });
		const base = headTree(dir);

		// Change the size too so Git detects the edit even when filesystem timestamps collide.
		await fs.writeFile(join(dir, 'a.txt'), 'a-v2-modified\n');
		const source = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(source, 'expected a working-tree snapshot');

		const result = await svc!.overlayPathIntoTree(URI.file(dir), base, 'a.txt', source!);
		assert.ok(result, 'expected a result tree');

		assert.deepStrictEqual(
			{
				files: lsTree(dir, result!),
				aContent: blobAt(dir, result!, 'a.txt'),
				bContent: blobAt(dir, result!, 'b.txt'),
			},
			{
				files: ['a.txt', 'b.txt'],
				aContent: 'a-v2-modified\n', // overlaid from the source tree
				bContent: 'b-v1\n', // copied verbatim from the base tree
			});
	});

	(hasGit ? test : test.skip)('overlays an added path from the source tree', async () => {
		const fs = await import('fs/promises');
		const { dir } = await initRepoWithFiles({ 'a.txt': 'a-v1\n' });
		const base = headTree(dir);

		// Working tree adds an untracked file; capture it as the source tree.
		await fs.writeFile(join(dir, 'fresh.txt'), 'fresh\n');
		const source = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(source, 'expected a working-tree snapshot');

		const result = await svc!.overlayPathIntoTree(URI.file(dir), base, 'fresh.txt', source!);
		assert.ok(result, 'expected a result tree');

		assert.deepStrictEqual(
			{ files: lsTree(dir, result!), freshContent: blobAt(dir, result!, 'fresh.txt') },
			{ files: ['a.txt', 'fresh.txt'], freshContent: 'fresh\n' });
	});

	(hasGit ? test : test.skip)('removes a path absent from the source tree', async () => {
		const fs = await import('fs/promises');
		const { dir } = await initRepoWithFiles({ 'a.txt': 'a-v1\n', 'b.txt': 'b-v1\n' });

		// Base = working tree that includes an untracked file; source = HEAD tree
		// (which lacks it). Overlaying that path removes it from the base.
		await fs.writeFile(join(dir, 'fresh.txt'), 'fresh\n');
		const base = await svc!.captureWorkingTreeAsTree(URI.file(dir));
		assert.ok(base, 'expected a working-tree snapshot');
		const source = headTree(dir);

		const result = await svc!.overlayPathIntoTree(URI.file(dir), base!, 'fresh.txt', source);
		assert.ok(result, 'expected a result tree');

		assert.deepStrictEqual(lsTree(dir, result!), ['a.txt', 'b.txt']);
	});

	(hasGit ? test : test.skip)('returns undefined for a non-git directory', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-nongit-overlay-'));
		tmpRoot = dir;
		const result = await svc!.overlayPathIntoTree(URI.file(dir), 'HEAD', 'a.txt', 'HEAD');
		assert.strictEqual(result, undefined);
	});
});

suite('AgentHostGitService - resolveBranchBaselineCommit (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	function initRepo(): (...args: string[]) => Buffer {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-baseline-'));
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		return run;
	}

	(hasGit ? test : test.skip)('returns the merge-base of HEAD and the base branch', async () => {
		const fs = await import('fs/promises');
		const run = initRepo();
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'base\n');
		run('add', '.');
		run('commit', '-q', '-m', 'base');
		const baseCommit = run('rev-parse', 'HEAD').toString().trim();

		// Diverge onto a feature branch with an extra commit.
		run('checkout', '-q', '-b', 'feature');
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'feature\n');
		run('commit', '-q', '-am', 'feature');

		const result = await svc!.resolveBranchBaselineCommit(URI.file(tmpRoot!), 'main');
		assert.strictEqual(result, baseCommit);
	});

	(hasGit ? test : test.skip)('falls back to HEAD when no base branch is given', async () => {
		const fs = await import('fs/promises');
		const run = initRepo();
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'base\n');
		run('add', '.');
		run('commit', '-q', '-m', 'base');
		const headCommit = run('rev-parse', 'HEAD').toString().trim();

		const result = await svc!.resolveBranchBaselineCommit(URI.file(tmpRoot!));
		assert.strictEqual(result, headCommit);
	});

	(hasGit ? test : test.skip)('falls back to the empty tree for a repo with no commits', async () => {
		initRepo();
		const result = await svc!.resolveBranchBaselineCommit(URI.file(tmpRoot!));
		assert.strictEqual(result, '4b825dc642cb6eb9a060e54bf8d69288fbee4904');
	});

	(hasGit ? test : test.skip)('falls back to the SHA-256 empty tree for a SHA-256 repo with no commits', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-baseline-sha256-'));
		try {
			cp.execFileSync('git', ['init', '-q', '--object-format=sha256'], { cwd: tmpRoot, stdio: 'pipe' });
		} catch {
			return; // git predates SHA-256 repositories (added in 2.29)
		}
		const result = await svc!.resolveBranchBaselineCommit(URI.file(tmpRoot));
		assert.strictEqual(result, '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321');
	});

	(hasGit ? test : test.skip)('returns undefined for a non-git directory', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-host-nongit-baseline-'));
		tmpRoot = dir;
		const result = await svc!.resolveBranchBaselineCommit(URI.file(dir), 'main');
		assert.strictEqual(result, undefined);
	});
});

suite('AgentHostGitService - getBranchDiffFingerprint (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	function initRepo(): (...args: string[]) => Buffer {
		tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-git-fingerprint-')));
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: tmpRoot!, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		return run;
	}

	(hasGit ? test : test.skip)('changes with edits, including to a file that is already modified, commits and the base branch used, and with nothing else', async () => {
		const fs = await import('fs/promises');
		const run = initRepo();
		const directory = URI.file(tmpRoot!);
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'base\n');
		run('add', '.');
		run('commit', '-q', '-m', 'base');
		run('checkout', '-q', '-b', 'feature');
		const fingerprint = () => svc!.getBranchDiffFingerprint(directory, 'main');
		const steps: Record<string, string | undefined> = { clean: await fingerprint() };
		const unchanged = await fingerprint() === steps.clean;

		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'one\n');
		steps.modified = await fingerprint();
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'two\n');
		steps.modifiedAgain = await fingerprint();
		await fs.writeFile(join(tmpRoot!, 'untracked.txt'), 'new\n');
		steps.untracked = await fingerprint();
		run('add', '.');
		run('commit', '-q', '-m', 'feature');
		steps.committed = await fingerprint();
		run('checkout', '-q', 'main');
		await fs.writeFile(join(tmpRoot!, 'b.txt'), 'main\n');
		run('add', '.');
		run('commit', '-q', '-m', 'main moves');
		run('checkout', '-q', 'feature');
		// The base branch moving on leaves the merge base, and with it the diff, as it was.
		const baseMovedOn = await fingerprint() === steps.committed;
		steps.noBaseBranch = await svc!.getBranchDiffFingerprint(directory);
		const settled = baseMovedOn && await fingerprint() === steps.committed;

		assert.deepStrictEqual({
			unchanged,
			settled,
			defined: Object.values(steps).every(value => value !== undefined),
			distinct: new Set(Object.values(steps)).size,
		}, {
			unchanged: true,
			settled: true,
			defined: true,
			distinct: Object.keys(steps).length,
		});
	});

	(hasGit ? test : test.skip)('changes with each edit to a file inside a submodule', async () => {
		const fs = await import('fs/promises');
		tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-git-fingerprint-submodule-')));
		const directory = URI.file(initRepositoryWithSubmodule(tmpRoot));
		const file = join(directory.fsPath, 'lib', 'lib.txt');
		await fs.appendFile(file, 'one\n');
		const modified = await svc!.getBranchDiffFingerprint(directory);
		await fs.appendFile(file, 'two\n');

		assert.notStrictEqual(await svc!.getBranchDiffFingerprint(directory), modified);
	});

	(hasGit ? test : test.skip)('is defined when a submodule that is not checked out changes', async () => {
		tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-git-fingerprint-submodule-')));
		const directory = initRepositoryWithSubmodule(tmpRoot);
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: directory, env, stdio: 'pipe' });
		run('submodule', 'deinit', '-q', '-f', 'lib');
		run('update-index', '--cacheinfo', `160000,${run('rev-parse', 'HEAD').toString().trim()},lib`);

		assert.strictEqual(typeof await svc!.getBranchDiffFingerprint(URI.file(directory)), 'string');
	});

	(hasGit ? test : test.skip)('is undefined outside a repository', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-fingerprint-none-'));
		assert.strictEqual(await svc!.getBranchDiffFingerprint(URI.file(tmpRoot), 'main'), undefined);
	});

	(hasGit ? test : test.skip)('lets computeSessionFileDiffs reuse its merge base and status', async () => {
		const fs = await import('fs/promises');
		const run = initRepo();
		const directory = URI.file(tmpRoot!);
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'base\n');
		run('add', '.');
		run('commit', '-q', '-m', 'base');
		run('checkout', '-q', '-b', 'feature');
		await fs.writeFile(join(tmpRoot!, 'b.txt'), 'committed\n');
		run('add', '.');
		run('commit', '-q', '-m', 'feature');
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'modified\n');
		await fs.writeFile(join(tmpRoot!, 'untracked.txt'), 'new\n');

		const logService = new TestLogService();
		const counting = createGitService(disposables, logService);
		const options = { sessionUri: 'copilot:/s', baseBranch: 'main' };
		const commandsOf = async (compute: () => Promise<unknown>) => {
			const start = logService.commands.length;
			const result = await compute();
			// A failing command is logged a second time, with its error.
			return { result, commands: logService.commands.slice(start).filter(command => !command.includes(' failed: ')).map(command => command.replace('[agentHostGitService] > git ', '').split(' ')[0]) };
		};

		await counting.getRepositoryRoot(directory);
		const withoutFingerprint = await commandsOf(() => counting.computeSessionFileDiffs(directory, options));
		const fingerprint = await counting.getBranchDiffFingerprint(directory, 'main');
		const withFingerprint = await commandsOf(() => counting.computeSessionFileDiffs(directory, { ...options, fingerprint }));
		const otherBaseBranch = await commandsOf(() => counting.computeSessionFileDiffs(directory, { sessionUri: 'copilot:/s', fingerprint }));

		assert.deepStrictEqual({
			sameDiffs: JSON.stringify(withFingerprint.result) === JSON.stringify(withoutFingerprint.result),
			withoutFingerprint: withoutFingerprint.commands,
			withFingerprint: withFingerprint.commands,
			otherBaseBranch: otherBaseBranch.commands,
		}, {
			sameDiffs: true,
			withoutFingerprint: ['merge-base', 'status', 'read-tree', 'add', 'diff'],
			// The merge base and status come from the fingerprint.
			withFingerprint: ['read-tree', 'add', 'diff'],
			// A fingerprint taken for another base branch is not reused.
			otherBaseBranch: ['rev-parse', 'status', 'read-tree', 'add', 'diff'],
		});
	});

	(hasGit ? test : test.skip)('returns a coarse reusable fingerprint when changed paths exceed MAX_FINGERPRINTED_CHANGED_PATHS', async () => {
		const fs = await import('fs/promises');
		const run = initRepo();
		const directory = URI.file(tmpRoot!);
		await fs.writeFile(join(tmpRoot!, 'a.txt'), 'base\n');
		run('add', '.');
		run('commit', '-q', '-m', 'base');

		const bulkDir = join(tmpRoot!, 'bulk');
		await fs.mkdir(bulkDir);
		await Promise.all(Array.from({ length: 2001 }, (_, i) => fs.writeFile(join(bulkDir, `u-${i}.txt`), 'x\n')));

		const first = await svc!.getBranchDiffFingerprint(directory, 'main');
		assert.strictEqual(typeof first, 'string');
		assert.strictEqual(await svc!.getBranchDiffFingerprint(directory, 'main'), first);

		await fs.writeFile(join(bulkDir, 'u-extra.txt'), 'y\n');
		assert.notStrictEqual(await svc!.getBranchDiffFingerprint(directory, 'main'), first);
	});
});

suite('AgentHostGitService - hasUnignoredPaths (real git)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hasGit = (() => {
		try { cp.execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
	})();

	let tmpRoot: string | undefined;
	let svc: AgentHostGitService | undefined;
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

	setup(() => {
		tmpRoot = undefined;
		svc = createGitService(disposables);
	});

	teardown(async () => {
		await rmDirWithRetry(tmpRoot);
	});

	(hasGit ? test : test.skip)('tells ignored build output from changes that can affect what Git reports', async () => {
		const fs = await import('fs/promises');
		tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-host-git-ignored-')));
		const root = tmpRoot;
		const run = (...args: string[]) => cp.execFileSync('git', args, { cwd: root, env, stdio: 'pipe' });
		run('init', '-q', '-b', 'main');
		await fs.mkdir(join(root, 'out'));
		await fs.mkdir(join(root, 'dist'));
		await fs.writeFile(join(root, '.gitignore'), 'out/\n');
		await fs.writeFile(join(root, 'dist', 'bundle.js'), '1');
		run('add', '.');
		run('commit', '-q', '-m', 'init');
		const directory = URI.file(root);
		const check = (...relativePaths: string[]) => svc!.hasUnignoredPaths(directory, relativePaths.map(relativePath => URI.file(join(root, relativePath))));

		assert.deepStrictEqual({
			ignoredOnly: await check('out/a.js', 'out/nested/b.js'),
			deletedIgnored: await check('out/gone.js'),
			untracked: await check('src/new.ts'),
			mixed: await check('out/a.js', 'src/new.ts'),
			tracked: await check('dist/bundle.js'),
			gitMetadata: await check('.git/HEAD'),
		}, {
			ignoredOnly: false,
			deletedIgnored: false,
			untracked: true,
			mixed: true,
			tracked: true,
			gitMetadata: true,
		});
	});

	(hasGit ? test : test.skip)('is undefined outside a repository', async () => {
		tmpRoot = mkdtempSync(join(tmpdir(), 'agent-host-git-ignored-none-'));
		assert.strictEqual(await svc!.hasUnignoredPaths(URI.file(tmpRoot), [URI.file(join(tmpRoot, 'a'))]), undefined);
	});
});
