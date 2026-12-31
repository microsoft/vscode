/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { realpath, rm, stat } from 'fs/promises';
import { DeferredPromise, raceCancellationError, SequencerByKey, timeout } from '../../../base/common/async.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { isEqualOrParent } from '../../../base/common/extpath.js';
import { Disposable, DisposableMap, IDisposable } from '../../../base/common/lifecycle.js';
import { basename, dirname, join, normalize, posix, resolve, win32 } from '../../../base/common/path.js';
import { isLinux } from '../../../base/common/platform.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import { isGitObjectId } from '../common/gitObjectId.js';
import { IGitCommitOptions, IGitNetworkOptions, IGitPullOptions, ILocalGitRemote, ILocalGitService } from '../common/localGitService.js';

interface IActiveOperation extends IDisposable {
	depth: number;
	readonly cts: CancellationTokenSource;
	readonly processes: Set<cp.ChildProcess>;
}

type GitExecError = cp.ExecFileException & { stdout?: string; stderr?: string };

export class LocalGitService extends Disposable implements ILocalGitService {
	declare readonly _serviceBrand: undefined;

	private static readonly _maxLockRetries = 3;

	private readonly _repoSequencer = new SequencerByKey<string>();
	private readonly _activeOperations = this._register(new DisposableMap<string, IActiveOperation>());
	private _supportsAuthenticationEnvironment = false;
	private _resolvedGitExecutable: { readonly hintsKey: string; readonly path: string } | undefined;
	private _shellEnv: Promise<NodeJS.ProcessEnv> | undefined;

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService?: IConfigurationService,
		@INativeEnvironmentService private readonly _environmentService?: INativeEnvironmentService,
		private readonly _execFile: typeof cp.execFile = cp.execFile,
		private readonly _lockRetryDelayMs: number = 250,
		private readonly _platform: NodeJS.Platform = process.platform,
		private readonly _env: NodeJS.ProcessEnv = process.env,
	) {
		super();
	}

	override dispose(): void {
		for (const operation of this._activeOperations.values()) {
			operation.cts.cancel();
			for (const proc of operation.processes) {
				proc.kill();
			}
			operation.processes.clear();
		}
		super.dispose();
	}

	private async _runOperation<T>(operationId: string, fn: (operation: IActiveOperation) => Promise<T>): Promise<T> {
		let operation = this._activeOperations.get(operationId);
		if (operation) {
			operation.depth++;
		} else {
			const cts = new CancellationTokenSource();
			operation = {
				depth: 1,
				cts,
				processes: new Set(),
				dispose: () => cts.dispose(),
			};
			this._activeOperations.set(operationId, operation);
		}

		try {
			return await fn(operation);
		} finally {
			operation.depth--;
			if (operation.depth === 0 && this._activeOperations.get(operationId) === operation) {
				this._activeOperations.deleteAndDispose(operationId);
			}
		}
	}

	private _getConfiguredGitPaths(): readonly string[] {
		const value = this._configurationService?.getValue<unknown>('git.path');
		if (typeof value === 'string') {
			const trimmed = value.trim();
			return trimmed ? [trimmed] : [];
		}
		if (Array.isArray(value)) {
			return value
				.filter((entry): entry is string => typeof entry === 'string')
				.map(entry => entry.trim())
				.filter(Boolean);
		}
		return [];
	}

	private _getEnvValue(name: string): string | undefined {
		if (this._env[name] !== undefined) {
			return this._env[name];
		}
		const upper = name.toUpperCase();
		for (const [key, value] of Object.entries(this._env)) {
			if (key.toUpperCase() === upper) {
				return value;
			}
		}
		return undefined;
	}

	private _getPathEntries(): readonly string[] {
		const pathValue = this._getEnvValue('PATH');
		if (!pathValue) {
			return [];
		}
		const delimiter = this._platform === 'win32' ? ';' : ':';
		return pathValue
			.split(delimiter)
			.map(entry => {
				const trimmed = entry.trim();
				return this._platform === 'win32' ? trimmed.replace(/^"(.*)"$/, '$1').trim() : trimmed;
			})
			.filter(Boolean);
	}

	private _getGitExecutableCandidates(hints: readonly string[]): readonly string[] {
		const candidates: string[] = [];
		const seen = new Set<string>();
		const add = (candidate: string | undefined) => {
			if (!candidate) {
				return;
			}
			const key = this._platform === 'win32' ? win32.normalize(candidate).toLowerCase() : candidate;
			if (!seen.has(key)) {
				seen.add(key);
				candidates.push(candidate);
			}
		};

		for (const hint of hints) {
			add(hint);
		}

		if (this._platform === 'win32') {
			for (const base of [this._getEnvValue('ProgramW6432'), this._getEnvValue('ProgramFiles(x86)'), this._getEnvValue('ProgramFiles')]) {
				if (base) {
					add(win32.join(base, 'Git', 'cmd', 'git.exe'));
				}
			}
			const localAppData = this._getEnvValue('LocalAppData');
			if (localAppData) {
				add(win32.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'));
			}
			for (const entry of this._getPathEntries()) {
				if (win32.isAbsolute(entry)) {
					add(win32.join(entry, 'git.exe'));
				}
			}
			return candidates;
		}

		add('git');
		return candidates;
	}

	private _tryGetGitExecutableSync(): { readonly hintsKey: string; readonly hints: readonly string[]; readonly path?: string } {
		const hints = this._getConfiguredGitPaths();
		const hintsKey = JSON.stringify(hints);
		if (this._resolvedGitExecutable && this._resolvedGitExecutable.hintsKey === hintsKey) {
			return { hintsKey, hints, path: this._resolvedGitExecutable.path };
		}
		if (hints.length === 0 && this._platform !== 'win32') {
			if (this._resolvedGitExecutable && this._resolvedGitExecutable.path !== 'git') {
				this._supportsAuthenticationEnvironment = false;
			}
			this._resolvedGitExecutable = { hintsKey, path: 'git' };
			return { hintsKey, hints, path: 'git' };
		}
		return { hintsKey, hints };
	}

	private async _resolveGitExecutable(operationId: string, hintsKey: string, hints: readonly string[]): Promise<string> {
		const candidates = this._getGitExecutableCandidates(hints);
		let lastError: unknown;
		for (const candidate of candidates) {
			try {
				await this._execWithExecutable(operationId, candidate, ['--version'], undefined, { logErrors: false });
				if (this._resolvedGitExecutable && this._resolvedGitExecutable.path !== candidate) {
					this._supportsAuthenticationEnvironment = false;
				}
				this._resolvedGitExecutable = { hintsKey, path: candidate };
				return candidate;
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				lastError = error;
				this._logService.trace(`[LocalGitService] Unable to use git executable '${candidate}': ${(error as Error).message}`);
			}
		}

		throw lastError ?? new Error(localize('gitNotFound', "Git not found. Install it or configure it using the 'git.path' setting."));
	}

	private async _runSerialized<T>(repoPath: string, operationId: string, task: (operation: IActiveOperation) => Promise<T>): Promise<T> {
		return this._runOperation(operationId, async operation => {
			if (operation.cts.token.isCancellationRequested) {
				throw new CancellationError();
			}

			const repoKey = extUriBiasedIgnorePathCase.getComparisonKey(URI.file(resolve(repoPath)));
			const isIdle = !this._repoSequencer.peek(repoKey);
			const acquired = new DeferredPromise<void>();
			const done = new DeferredPromise<void>();

			void this._repoSequencer.queue(repoKey, () => {
				if (operation.cts.token.isCancellationRequested) {
					return Promise.resolve();
				}
				void acquired.complete();
				return done.p;
			});

			try {
				if (!isIdle) {
					await raceCancellationError(acquired.p, operation.cts.token);
				}
				if (operation.cts.token.isCancellationRequested) {
					throw new CancellationError();
				}
				return await task(operation);
			} finally {
				void done.complete();
			}
		});
	}

	private async _exec(operationId: string, args: string[], cwd?: string, options?: IGitNetworkOptions): Promise<string> {
		return this._runOperation(operationId, async operation => {
			if (operation.cts.token.isCancellationRequested) {
				throw new CancellationError();
			}

			const resolved = this._tryGetGitExecutableSync();
			const executable = resolved.path ?? await this._resolveGitExecutable(operationId, resolved.hintsKey, resolved.hints);

			if (options?.authentication && !this._supportsAuthenticationEnvironment) {
				const version = await this._execWithExecutable(operationId, executable, ['--version']);
				const match = /^git version (?<major>\d+)\.(?<minor>\d+)/.exec(version);
				const major = Number(match?.groups?.major);
				const minor = Number(match?.groups?.minor);
				if (!(major > 2 || (major === 2 && minor >= 31))) {
					throw new Error(localize('gitAuthenticationRequiresNewerGit', "VS Code GitHub authentication requires Git 2.31 or later. Update Git and retry."));
				}
				this._supportsAuthenticationEnvironment = true;
			}

			if (operation.cts.token.isCancellationRequested) {
				throw new CancellationError();
			}

			return this._execWithExecutable(operationId, executable, args, cwd, options);
		});
	}

	private async _execWithExecutable(operationId: string, executable: string, args: string[], cwd?: string, options?: IGitNetworkOptions): Promise<string> {
		return this._runOperation(operationId, async operation => {
			if (operation.cts.token.isCancellationRequested) {
				throw new CancellationError();
			}

			// Git helpers such as git-lfs are often only on the user's shell PATH.
			const shellEnv = await raceCancellationError(this._shellEnv ??= this._resolveShellEnv(), operation.cts.token);
			if (operation.cts.token.isCancellationRequested) {
				throw new CancellationError();
			}

			return new Promise((resolvePromise, rejectPromise) => {
				this._logService.trace(`[LocalGitService] ${executable} ${args.join(' ')}${cwd ? ` (cwd: ${cwd})` : ''}`);
				let settled = false;
				const proc = this._execFile(executable, args, { cwd, encoding: 'utf8', env: this._getEnvironment(shellEnv, options) }, (err, stdout, stderr) => {
					settled = true;
					operation.processes.delete(proc);
					if (operation.cts.token.isCancellationRequested) {
						rejectPromise(new CancellationError());
						return;
					}
					if (err) {
						const gitError = err as GitExecError;
						gitError.stdout ??= stdout;
						gitError.stderr ??= stderr;
						const header = options?.authentication?.authorizationHeader;
						if (header) {
							for (const secret of [header, header.replace(/^Authorization:\s*\S+\s+/i, '')]) {
								if (secret) {
									gitError.message = gitError.message.replaceAll(secret, '[redacted]');
									gitError.stdout = gitError.stdout.replaceAll(secret, '[redacted]');
									gitError.stderr = gitError.stderr.replaceAll(secret, '[redacted]');
									gitError.stack = gitError.stack?.replaceAll(secret, '[redacted]');
								}
							}
						}
						if (options?.logErrors !== false) {
							this._logGitError(args, gitError);
						}
						rejectPromise(err);
						return;
					}
					resolvePromise(stdout);
				});

				if (!settled) {
					operation.processes.add(proc);
				}
			});
		});
	}

	private async _execWithLockRetry(operationId: string, args: string[], cwd?: string, options?: IGitNetworkOptions): Promise<string> {
		return this._runOperation(operationId, async operation => {
			for (let attempt = 0; ; attempt++) {
				const isFinalAttempt = attempt >= LocalGitService._maxLockRetries;
				const attemptOptions: IGitNetworkOptions | undefined = !isFinalAttempt && options?.logErrors !== false
					? { ...options, logErrors: false }
					: options;
				try {
					return await this._exec(operationId, args, cwd, attemptOptions);
				} catch (err) {
					if (isFinalAttempt || !this._isLockFailure(err) || operation.cts.token.isCancellationRequested) {
						if (!isFinalAttempt && options?.logErrors !== false && !isCancellationError(err) && err instanceof Error) {
							this._logGitError(args, err as GitExecError);
						}
						throw err;
					}

					const delay = this._lockRetryDelayMs * (1 << attempt);
					this._logService.warn(`[LocalGitService] Retrying git ${args[0]} for ${cwd ?? ''} after lock contention (attempt ${attempt + 1}/${LocalGitService._maxLockRetries}):`, (err as Error)?.message ?? String(err));
					if (delay > 0) {
						await timeout(delay, operation.cts.token);
					}
				}
			}
		});
	}

	private _isLockFailure(err: unknown): err is GitExecError {
		const error = err as GitExecError | undefined;
		if (error?.code !== 1 && error?.code !== 128) {
			return false;
		}

		const details = `${error.stderr ?? ''}\n${error.message ?? ''}`;
		return /cannot lock ref\b|Unable to create '[^']*\.lock': File exists/i.test(details);
	}

	private _logGitError(args: string[], error: GitExecError): void {
		const command = args[0] === '-c' ? (args[2] ?? args[0]) : args[0];
		this._logService.error(`[LocalGitService] git ${command} failed:`, error.message, error.stderr ?? '');
	}

	protected async _resolveShellEnv(): Promise<NodeJS.ProcessEnv> {
		if (!this._configurationService || !this._environmentService) {
			return {};
		}
		try {
			return await getResolvedShellEnv(this._configurationService, this._logService, this._environmentService.args, this._env);
		} catch (error) {
			this._logService.error('[LocalGitService] Unable to resolve shell environment', error);
			return {};
		}
	}

	private _getEnvironment(shellEnv: NodeJS.ProcessEnv, options: IGitNetworkOptions | undefined): NodeJS.ProcessEnv {
		const environment: NodeJS.ProcessEnv = { ...this._env, ...shellEnv };
		for (const key of Object.keys(environment)) {
			const normalizedKey = key.toUpperCase();
			if (normalizedKey === 'LC_ALL' || normalizedKey === 'LANG' || normalizedKey === 'LANGUAGE') {
				delete environment[key];
			}
		}
		// Keep git's stderr/stdout messages in English so error-classification patterns match regardless of OS locale.
		environment.LC_ALL = 'C';
		environment.LANG = 'C';
		environment.LANGUAGE = 'C';

		const authentication = options?.authentication;
		if (!authentication) {
			return environment;
		}

		const environmentNames = new Map(Object.keys(environment).map(key => [key.toUpperCase(), key]));
		const configuredCountName = environmentNames.get('GIT_CONFIG_COUNT');
		const configuredCount = Number.parseInt(configuredCountName ? environment[configuredCountName] ?? '' : '', 10);
		const inheritedConfig: { key: string; value: string }[] = [];
		if (Number.isInteger(configuredCount) && configuredCount >= 0) {
			for (let index = 0; index < configuredCount; index++) {
				const keyName = environmentNames.get(`GIT_CONFIG_KEY_${index}`);
				const valueName = environmentNames.get(`GIT_CONFIG_VALUE_${index}`);
				const key = keyName ? environment[keyName] : undefined;
				const value = valueName ? environment[valueName] : undefined;
				if (key !== undefined && value !== undefined && !/^http\..+\.extraheader$/i.test(key)) {
					inheritedConfig.push({ key, value });
				}
			}
		}
		for (const key of Object.keys(environment)) {
			const normalizedKey = key.toUpperCase();
			if (
				normalizedKey.startsWith('GIT_TRACE')
				|| normalizedKey === 'GIT_CURL_VERBOSE'
				|| normalizedKey === 'GIT_CONFIG_PARAMETERS'
				|| normalizedKey === 'GIT_CONFIG_COUNT'
				|| /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(normalizedKey)
			) {
				delete environment[key];
			}
		}
		// Explicit values also override Trace2 targets configured outside the environment.
		environment.GIT_TRACE2 = '0';
		environment.GIT_TRACE2_EVENT = '0';
		environment.GIT_TRACE2_PERF = '0';
		environment.GIT_TRACE_REDACT = '1';
		for (const [index, entry] of inheritedConfig.entries()) {
			environment[`GIT_CONFIG_KEY_${index}`] = entry.key;
			environment[`GIT_CONFIG_VALUE_${index}`] = entry.value;
		}
		const index = inheritedConfig.length;
		environment.GIT_CONFIG_COUNT = String(index + 2);
		environment[`GIT_CONFIG_KEY_${index}`] = `http.${authentication.url}.extraHeader`;
		environment[`GIT_CONFIG_VALUE_${index}`] = '';
		environment[`GIT_CONFIG_KEY_${index + 1}`] = `http.${authentication.url}.extraHeader`;
		environment[`GIT_CONFIG_VALUE_${index + 1}`] = authentication.authorizationHeader;
		return environment;
	}

	async clone(operationId: string, cloneUrl: string, targetPath: string, ref?: string, options?: IGitNetworkOptions): Promise<void> {
		return this._runSerialized(targetPath, operationId, async () => {
			const args = ['clone', '--depth', '1'];
			if (this._platform === 'win32') {
				// Store this in the clone so the initial checkout and later updates can both write long paths.
				args.push('--config', 'core.longpaths=true');
			}
			const normalizedRef = ref?.trim().toLowerCase();
			const pinnedCommit = normalizedRef && isGitObjectId(normalizedRef) ? normalizedRef : undefined;
			if (pinnedCommit) {
				args.push('--no-checkout');
			} else if (ref) {
				args.push('--branch', ref);
			}
			args.push('--', cloneUrl, targetPath);
			await this._exec(operationId, args, undefined, options);
			if (pinnedCommit) {
				try {
					await this._execWithLockRetry(operationId, ['fetch', '--depth', '1', 'origin', pinnedCommit], targetPath, options);
					await this._checkoutCommit(operationId, targetPath, pinnedCommit);
				} catch (error) {
					try {
						await rm(targetPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
					} catch (cleanupError) {
						throw new AggregateError([error, cleanupError], localize('pluginsPinnedCloneCleanupFailed', "Failed to prepare and clean up the plugin repository at '{0}'.", targetPath));
					}
					throw error;
				}
			}
		});
	}

	async pull(operationId: string, repoPath: string, options?: IGitPullOptions): Promise<boolean> {
		return this._runSerialized(repoPath, operationId, async () => {
			if (options?.skipDetachedHead && (await this._exec(operationId, ['rev-parse', '--abbrev-ref', 'HEAD'], repoPath)).trim() === 'HEAD') {
				return false;
			}
			const before = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath)).trim();

			// Fetch and explicitly fast-forward to `@{u}` instead of using `git pull`
			// so concurrent or stale `FETCH_HEAD` writes cannot fail with
			// "Cannot fast-forward to multiple branches."
			await this._execWithLockRetry(operationId, ['fetch', '--prune'], repoPath, options);

			try {
				await this._execWithLockRetry(operationId, ['merge', '--ff-only', '@{u}'], repoPath, { logErrors: options?.logErrors });
			} catch (err) {
				if (!this._isFastForwardPullFailure(err) || !options?.allowHardResetOnDivergence) {
					throw err;
				}

				const upstream = await this._getSafeHardResetTarget(operationId, repoPath);
				if (!upstream) {
					throw err;
				}

				this._logService.warn(`[LocalGitService] Fast-forward merge failed for ${repoPath}. Performing hard reset to ${upstream}.`);
				await this._execWithLockRetry(operationId, ['reset', '--hard', upstream], repoPath);
			}

			const after = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath)).trim();
			return before !== after;
		});
	}

	private _isFastForwardPullFailure(err: unknown): err is GitExecError {
		const error = err as GitExecError | undefined;
		if (error?.code !== 128) {
			return false;
		}

		const details = `${error.stderr ?? ''}\n${error.message ?? ''}`;
		return /not possible to fast-forward|non-fast-forward|cannot fast-forward|refusing to merge unrelated histories/i.test(details);
	}

	private _isNotAGitRepositoryError(error: unknown): boolean {
		const candidate = error as GitExecError | undefined;
		const details = candidate?.stderr ?? '';
		return /not a git repository|must be run in a work tree/i.test(details);
	}

	private _isPathspecDidNotMatchError(error: unknown): boolean {
		const candidate = error as GitExecError | undefined;
		const details = candidate?.stderr ?? '';
		return /did not match any files/i.test(details);
	}

	private _isExpectedCommitNoOpError(error: unknown): boolean {
		const candidate = error as GitExecError | undefined;
		const details = `${candidate?.stdout ?? ''}\n${candidate?.stderr ?? ''}`;
		return /nothing to commit|no changes added to commit|nothing added to commit|did not match any files|not a git repository|must be run in a work tree/i.test(details);
	}

	private _isMissingDirectoryError(error: unknown): boolean {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		return code === 'ENOENT' || code === 'ENOTDIR';
	}

	private async _getSafeHardResetTarget(operationId: string, repoPath: string): Promise<string | undefined> {
		const status = (await this._exec(operationId, ['status', '--porcelain'], repoPath)).trim();
		if (status.length > 0) {
			return undefined;
		}

		let upstream: string;
		try {
			upstream = (await this._exec(operationId, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repoPath)).trim();
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			return undefined;
		}

		const behind = await this._revListCount(operationId, repoPath, 'HEAD', '@{u}');
		const ahead = await this._revListCount(operationId, repoPath, '@{u}', 'HEAD');
		if (ahead === undefined || behind === undefined || ahead <= 0 || behind <= 0) {
			return undefined;
		}

		return upstream;
	}

	private async _revListCount(operationId: string, repoPath: string, fromRef: string, toRef: string): Promise<number | undefined> {
		const result = await this._exec(operationId, ['rev-list', '--count', `${fromRef}..${toRef}`], repoPath);
		const parsed = Number(result.trim());
		if (!Number.isFinite(parsed)) {
			this._logService.warn(`[LocalGitService] Failed to parse rev-list count for ${fromRef}..${toRef} in ${repoPath}: ${result}`);
			return undefined;
		}

		return parsed;
	}

	async checkout(operationId: string, repoPath: string, treeish: string, detached?: boolean): Promise<void> {
		return this._runSerialized(repoPath, operationId, async () => {
			const args = detached
				? ['checkout', '--detach', treeish]
				: ['checkout', treeish];
			await this._execWithLockRetry(operationId, args, repoPath);
		});
	}

	async checkoutCommit(operationId: string, repoPath: string, commit: string): Promise<void> {
		return this._runSerialized(repoPath, operationId, () => this._checkoutCommit(operationId, repoPath, commit));
	}

	private async _checkoutCommit(operationId: string, repoPath: string, commit: string): Promise<void> {
		const expectedCommit = commit.trim().toLowerCase();
		if (!isGitObjectId(expectedCommit)) {
			throw new Error(localize('pluginsInvalidPinnedCommit', "Pinned plugin commit '{0}' is not a full commit hash.", commit));
		}

		const resolvedCommit = (await this._exec(operationId, ['rev-parse', `${expectedCommit}^{commit}`], repoPath)).trim().toLowerCase();
		if (resolvedCommit !== expectedCommit) {
			throw new Error(localize('pluginsPinnedCommitResolutionMismatch', "Pinned plugin commit '{0}' resolved to a different commit '{1}'.", commit, resolvedCommit));
		}

		await this._execWithLockRetry(operationId, ['checkout', '--detach', resolvedCommit], repoPath);
		const checkedOutCommit = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath)).trim().toLowerCase();
		if (checkedOutCommit !== expectedCommit) {
			throw new Error(localize('pluginsPinnedCommitCheckoutMismatch', "Pinned plugin commit '{0}' was not checked out. The repository is at commit '{1}'.", commit, checkedOutCommit));
		}
	}

	async revParse(repoPath: string, ref: string): Promise<string> {
		const operationId = generateUuid();
		return this._runSerialized(repoPath, operationId, async () =>
			(await this._exec(operationId, ['rev-parse', ref], repoPath)).trim());
	}

	async getRemoteUrl(operationId: string, repoPath: string, options?: IGitNetworkOptions): Promise<string> {
		return this._runSerialized(repoPath, operationId, async () =>
			(await this._exec(operationId, ['remote', 'get-url', 'origin'], repoPath, options)).trim());
	}

	async fetch(operationId: string, repoPath: string, options?: IGitNetworkOptions): Promise<void> {
		await this._runSerialized(repoPath, operationId, () =>
			this._execWithLockRetry(operationId, ['fetch'], repoPath, options));
	}

	async revListCount(repoPath: string, fromRef: string, toRef: string): Promise<number> {
		const operationId = generateUuid();
		return this._runSerialized(repoPath, operationId, async () => {
			const result = await this._exec(operationId, ['rev-list', '--count', `${fromRef}..${toRef}`], repoPath);
			return Number(result.trim()) || 0;
		});
	}

	private async _isExistingDirectory(dirPath: string): Promise<boolean> {
		try {
			return (await stat(dirPath)).isDirectory();
		} catch {
			return false;
		}
	}

	async getRepositoryRoot(operationId: string, dirPath: string): Promise<string | undefined> {
		return this._runOperation(operationId, async () => {
			try {
				const rawRoot = (await this._exec(operationId, ['rev-parse', '--show-toplevel'], dirPath, { logErrors: false })).replace(/[\r\n]+$/, '');
				if (!rawRoot) {
					return undefined;
				}
				const repositoryRootPath = normalize(rawRoot);
				const pathModule = this._platform === 'win32' ? win32 : posix;
				const ignoreCase = this._platform !== 'linux';
				const toComparisonPath = (value: string) => this._platform === 'win32' ? value.replace(/\\/g, '/') : value;
				const normalizedDirPath = pathModule.normalize(dirPath);
				const normalizedRepoRoot = pathModule.normalize(rawRoot);

				// Preserve the logical root when `dirPath` traverses a symlink (e.g. `/link/repo` -> `/real/repo`),
				// matching `extensions/git/src/git.ts`.
				if (
					!isEqualOrParent(toComparisonPath(normalizedDirPath), toComparisonPath(normalizedRepoRoot), ignoreCase, true)
					&& !isEqualOrParent(toComparisonPath(normalizedRepoRoot), toComparisonPath(normalizedDirPath), ignoreCase, true)
				) {
					try {
						const relativeRoot = (await this._exec(operationId, ['rev-parse', '--path-format=relative', '--show-toplevel'], dirPath, { logErrors: false })).replace(/[\r\n]+$/, '');
						if (relativeRoot) {
							const logicalRoot = pathModule.resolve(normalizedDirPath, relativeRoot);
							const [canonicalLogical, canonicalPhysical] = await Promise.all([
								realpath(logicalRoot).catch(() => undefined),
								realpath(repositoryRootPath).catch(() => undefined),
							]);
							const sameCanonicalRoot = !!canonicalLogical && !!canonicalPhysical
								&& isEqualOrParent(toComparisonPath(canonicalLogical), toComparisonPath(canonicalPhysical), ignoreCase, true)
								&& isEqualOrParent(toComparisonPath(canonicalPhysical), toComparisonPath(canonicalLogical), ignoreCase, true);
							if (sameCanonicalRoot || (!canonicalLogical && !canonicalPhysical)) {
								return normalize(logicalRoot);
							}
						}
					} catch (relativeError) {
						if (isCancellationError(relativeError)) {
							throw relativeError;
						}
						// Git < 2.31 does not support --path-format=relative; fall back to physical path.
					}
				}

				return repositoryRootPath;
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				if (this._isNotAGitRepositoryError(error)) {
					return undefined;
				}
				if (this._isMissingDirectoryError(error) && !(await this._isExistingDirectory(dirPath))) {
					return undefined;
				}
				throw error;
			}
		});
	}

	async getFetchRemotes(operationId: string, repoPath: string): Promise<readonly ILocalGitRemote[]> {
		return this._runSerialized(repoPath, operationId, async () => {
			const output = await this._exec(operationId, ['remote', '-v'], repoPath);
			const remotes: ILocalGitRemote[] = [];
			const seen = new Set<string>();
			for (const rawLine of output.split(/\r?\n/)) {
				// Partial clones append the object filter, e.g. `origin\t<url> (fetch) [blob:none]`.
				const match = /^(?<name>\S+)\s+(?<fetchUrl>.+?)\s+\(fetch\)(?:\s+\[[^\]]*\])?$/.exec(rawLine.trim());
				if (match?.groups && !seen.has(match.groups.name)) {
					seen.add(match.groups.name);
					remotes.push({ name: match.groups.name, fetchUrl: match.groups.fetchUrl });
				}
			}
			return remotes;
		});
	}

	async getUpstreamRemote(operationId: string, repoPath: string): Promise<string | undefined> {
		return this._runSerialized(repoPath, operationId, async () => {
			let headRef: string;
			try {
				headRef = (await this._exec(operationId, ['symbolic-ref', '--quiet', 'HEAD'], repoPath, { logErrors: false })).replace(/[\r\n]+$/, '');
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				return undefined;
			}
			if (!headRef.startsWith('refs/heads/')) {
				return undefined;
			}
			try {
				const remote = (await this._exec(operationId, ['for-each-ref', '--format=%(upstream:remotename)', headRef], repoPath, { logErrors: false })).replace(/[\r\n]+$/, '');
				return remote && remote !== '.' ? remote : undefined;
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				return undefined;
			}
		});
	}

	private async _canonicalizePath(targetPath: string): Promise<string> {
		let current = resolve(targetPath);
		const trailingSegments: string[] = [];
		while (true) {
			try {
				const canonical = await realpath(current);
				return trailingSegments.length > 0 ? join(canonical, ...trailingSegments.reverse()) : canonical;
			} catch {
				const parent = dirname(current);
				if (parent === current) {
					return resolve(targetPath);
				}
				trailingSegments.push(basename(current));
				current = parent;
			}
		}
	}

	/**
	 * Resolves ancestor symlink aliases (e.g. a symlinked repo root or `/var` -> `/private/var`)
	 * without dereferencing tracked symlinks inside `canonicalRepoRoot`.
	 */
	private async _resolvePathInRepository(targetPath: string, canonicalRepoRoot: string, ignoreCase: boolean): Promise<string> {
		let current = resolve(targetPath);
		const trailingSegments: string[] = [];
		let match: string | undefined;
		while (true) {
			if (isEqualOrParent(current, canonicalRepoRoot, ignoreCase)) {
				match = trailingSegments.length > 0 ? join(current, ...[...trailingSegments].reverse()) : current;
			} else {
				try {
					const canonical = await realpath(current);
					if (isEqualOrParent(canonical, canonicalRepoRoot, ignoreCase)) {
						match = trailingSegments.length > 0 ? join(canonical, ...[...trailingSegments].reverse()) : canonical;
					}
				} catch {
					// Path does not exist on disk (e.g. deleted file or folder); keep walking up.
				}
			}
			const parent = dirname(current);
			if (parent === current) {
				break;
			}
			trailingSegments.push(basename(current));
			current = parent;
		}
		return match ?? this._canonicalizePath(targetPath);
	}

	async commitFiles(operationId: string, repoPath: string, filePaths: readonly string[], message: string, options?: IGitCommitOptions): Promise<void> {
		if (filePaths.length === 0) {
			return;
		}

		return this._runOperation(operationId, async () => {
			const repoRoot = await this.getRepositoryRoot(operationId, repoPath);
			if (!repoRoot) {
				return;
			}

			return this._runSerialized(repoRoot, operationId, async () => {
				// Refuse to commit when unrelated staged changes exist in the index rather than
				// sweeping them into this commit. Use --no-renames so both source and target of
				// a staged rename are checked against the requested paths.
				const stagedOutput = await this._exec(operationId, ['diff', '--cached', '--no-renames', '--name-only', '-z'], repoRoot);
				const stagedRelativePaths = stagedOutput.split('\0').filter(Boolean);
				if (stagedRelativePaths.length > 0) {
					const ignoreCase = !isLinux;
					const canonicalRepoRoot = await this._canonicalizePath(repoRoot);
					const normalizedRepoPath = resolve(repoPath);
					const requestedPaths = await Promise.all(
						filePaths.map(filePath => this._resolvePathInRepository(resolve(normalizedRepoPath, filePath), canonicalRepoRoot, ignoreCase))
					);

					const unrelatedPaths = stagedRelativePaths
						.map(stagedPath => join(canonicalRepoRoot, stagedPath))
						.filter(stagedPath => !requestedPaths.some(requested => isEqualOrParent(stagedPath, requested, ignoreCase)));
					if (unrelatedPaths.length > 0) {
						throw new Error(`Cannot commit: ${unrelatedPaths.length} staged change(s) in the index are not part of the requested files.`);
					}
				}

				const addArgs = ['--literal-pathspecs', 'add', '--', ...filePaths];
				try {
					await this._exec(operationId, addArgs, repoPath, { logErrors: false });
				} catch (error) {
					if (isCancellationError(error)) {
						throw error;
					}
					if (this._isNotAGitRepositoryError(error)) {
						return;
					}
					if (!this._isPathspecDidNotMatchError(error)) {
						this._logGitError(addArgs, error as GitExecError);
						throw error;
					}

					// A pathspec miss can happen when one of the paths is an untracked missing file
					// or an already-staged deletion. Stage each path individually when multiple paths
					// were given so remaining paths still get staged, and still commit if anything is staged.
					let stagedAny = stagedRelativePaths.length > 0;
					if (filePaths.length > 1) {
						for (const filePath of filePaths) {
							const singleAddArgs = ['--literal-pathspecs', 'add', '--', filePath];
							try {
								await this._exec(operationId, singleAddArgs, repoPath, { logErrors: false });
								stagedAny = true;
							} catch (singleError) {
								if (isCancellationError(singleError)) {
									throw singleError;
								}
								if (this._isNotAGitRepositoryError(singleError)) {
									return;
								}
								if (!this._isPathspecDidNotMatchError(singleError)) {
									this._logGitError(singleAddArgs, singleError as GitExecError);
									throw singleError;
								}
							}
						}
					}
					if (!stagedAny) {
						return;
					}
				}

				const commitArgs = options?.requireUserConfig === false
					? ['commit']
					: ['-c', 'user.useConfigOnly=true', 'commit'];
				if (options?.noVerify) {
					commitArgs.push('--no-verify');
				}
				if (options?.signCommit === true) {
					commitArgs.push('-S');
				} else if (options?.signCommit === false) {
					commitArgs.push('--no-gpg-sign');
				}
				commitArgs.push('-m', message);

				try {
					await this._exec(operationId, commitArgs, repoRoot, { logErrors: false });
				} catch (error) {
					if (isCancellationError(error)) {
						throw error;
					}
					if (this._isExpectedCommitNoOpError(error)) {
						return;
					}
					this._logGitError(commitArgs, error as GitExecError);
					throw error;
				}
			});
		});
	}

	async cancel(operationId: string): Promise<void> {
		const operation = this._activeOperations.get(operationId);
		if (operation) {
			operation.cts.cancel();
			for (const proc of operation.processes) {
				proc.kill();
			}
			operation.processes.clear();
		}
	}
}
