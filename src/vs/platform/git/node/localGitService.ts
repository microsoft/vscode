/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { rm } from 'fs/promises';
import { DeferredPromise, raceCancellationError, SequencerByKey, timeout } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { resolve } from '../../../base/common/path.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { ILogService } from '../../log/common/log.js';
import { isGitObjectId } from '../common/gitObjectId.js';
import { IGitNetworkOptions, IGitPullOptions, ILocalGitService } from '../common/localGitService.js';

export class LocalGitService extends Disposable implements ILocalGitService {
	declare readonly _serviceBrand: undefined;

	private static readonly _maxLockRetries = 3;

	private readonly _repoSequencer = new SequencerByKey<string>();
	private readonly _activeOperations = this._register(new DisposableMap<string, CancellationTokenSource>());
	private readonly _runningProcesses = new Map<string, cp.ChildProcess>();
	private _supportsAuthenticationEnvironment = false;

	constructor(
		@ILogService private readonly _logService: ILogService,
		private readonly _execFile: typeof cp.execFile = cp.execFile,
		private readonly _lockRetryDelayMs: number = 250,
	) {
		super();
	}

	override dispose(): void {
		for (const cts of this._activeOperations.values()) {
			cts.cancel();
		}
		for (const proc of this._runningProcesses.values()) {
			proc.kill();
		}
		this._runningProcesses.clear();
		super.dispose();
	}

	private async _runSerialized<T>(repoPath: string, operationId: string, task: (token: CancellationToken) => Promise<T>): Promise<T> {
		const cts = new CancellationTokenSource();
		this._activeOperations.set(operationId, cts);

		const acquired = new DeferredPromise<void>();
		const done = new DeferredPromise<void>();

		void this._repoSequencer.queue(extUriBiasedIgnorePathCase.getComparisonKey(URI.file(resolve(repoPath))), () => {
			if (cts.token.isCancellationRequested) {
				return Promise.resolve();
			}
			void acquired.complete();
			return done.p;
		});

		const cleanupOperation = () => {
			if (this._activeOperations.get(operationId) === cts) {
				this._activeOperations.deleteAndDispose(operationId);
			} else {
				cts.dispose();
			}
		};

		try {
			await raceCancellationError(acquired.p, cts.token);
		} catch (err) {
			void done.complete();
			cleanupOperation();
			throw err;
		}

		try {
			return await task(cts.token);
		} finally {
			void done.complete();
			cleanupOperation();
		}
	}

	private async _exec(operationId: string, args: string[], cwd?: string, options?: IGitNetworkOptions, token?: CancellationToken): Promise<string> {
		if (token?.isCancellationRequested) {
			throw new CancellationError();
		}
		if (options?.authentication && !this._supportsAuthenticationEnvironment) {
			const version = await this._exec(operationId, ['--version'], undefined, undefined, token);
			if (token?.isCancellationRequested) {
				throw new CancellationError();
			}
			const match = /^git version (?<major>\d+)\.(?<minor>\d+)/.exec(version);
			const major = Number(match?.groups?.major);
			const minor = Number(match?.groups?.minor);
			if (!(major > 2 || (major === 2 && minor >= 31))) {
				throw new Error(localize('gitAuthenticationRequiresNewerGit', "VS Code GitHub authentication requires Git 2.31 or later. Update Git and retry."));
			}
			this._supportsAuthenticationEnvironment = true;
		}
		if (token?.isCancellationRequested) {
			throw new CancellationError();
		}
		return new Promise((resolve, reject) => {
			this._logService.trace(`[LocalGitService] git ${args.join(' ')}${cwd ? ` (cwd: ${cwd})` : ''}`);
			const proc = this._execFile('git', args, { cwd, encoding: 'utf8', env: this._getEnvironment(options) }, (err, stdout, stderr) => {
				if (!this._runningProcesses.delete(operationId) || token?.isCancellationRequested) {
					reject(new CancellationError());
					return;
				}
				if (err) {
					const gitError = err as cp.ExecFileException & { stderr?: string };
					gitError.stderr ??= stderr;
					const header = options?.authentication?.authorizationHeader;
					if (header) {
						for (const secret of [header, header.replace(/^Authorization:\s*\S+\s+/i, '')]) {
							if (secret) {
								gitError.message = gitError.message.replaceAll(secret, '[redacted]');
								gitError.stderr = gitError.stderr.replaceAll(secret, '[redacted]');
								gitError.stack = gitError.stack?.replaceAll(secret, '[redacted]');
							}
						}
					}
					if (options?.logErrors !== false) {
						this._logGitError(args, err);
					}
					reject(err);
					return;
				}
				resolve(stdout);
			});

			this._runningProcesses.set(operationId, proc);
		});
	}

	private async _execWithLockRetry(operationId: string, args: string[], cwd: string | undefined, options: IGitNetworkOptions | undefined, token: CancellationToken): Promise<string> {
		for (let attempt = 0; ; attempt++) {
			const isFinalAttempt = attempt >= LocalGitService._maxLockRetries;
			const attemptOptions: IGitNetworkOptions | undefined = !isFinalAttempt && options?.logErrors !== false
				? { ...options, logErrors: false }
				: options;
			try {
				return await this._exec(operationId, args, cwd, attemptOptions, token);
			} catch (err) {
				if (isFinalAttempt || !this._isLockFailure(err) || token.isCancellationRequested) {
					if (!isFinalAttempt && options?.logErrors !== false && !isCancellationError(err) && err instanceof Error) {
						this._logGitError(args, err as cp.ExecFileException & { stderr?: string });
					}
					throw err;
				}

				const delay = this._lockRetryDelayMs * (1 << attempt);
				this._logService.warn(`[LocalGitService] Retrying git ${args[0]} for ${cwd ?? ''} after lock contention (attempt ${attempt + 1}/${LocalGitService._maxLockRetries}):`, (err as Error)?.message ?? String(err));
				if (delay > 0) {
					await timeout(delay, token);
				}
			}
		}
	}

	private _isLockFailure(err: unknown): err is cp.ExecFileException & { stderr?: string } {
		const error = err as (cp.ExecFileException & { stderr?: string; message?: string }) | undefined;
		if (error?.code !== 1 && error?.code !== 128) {
			return false;
		}

		const details = `${error.stderr ?? ''}\n${error.message ?? ''}`;
		return /cannot lock ref\b|Unable to create '[^']*\.lock': File exists/i.test(details);
	}

	private _logGitError(args: string[], error: cp.ExecFileException & { stderr?: string }): void {
		this._logService.error(`[LocalGitService] git ${args[0]} failed:`, error.message, error.stderr ?? '');
	}

	private _getEnvironment(options: IGitNetworkOptions | undefined): NodeJS.ProcessEnv | undefined {
		const authentication = options?.authentication;
		if (!authentication) {
			return undefined;
		}

		const environment = { ...process.env };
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
		return this._runSerialized(targetPath, operationId, async token => {
			const args = ['clone', '--depth', '1'];
			const normalizedRef = ref?.trim().toLowerCase();
			const pinnedCommit = normalizedRef && isGitObjectId(normalizedRef) ? normalizedRef : undefined;
			if (pinnedCommit) {
				args.push('--no-checkout');
			} else if (ref) {
				args.push('--branch', ref);
			}
			args.push('--', cloneUrl, targetPath);
			await this._exec(operationId, args, undefined, options, token);
			if (pinnedCommit) {
				try {
					await this._execWithLockRetry(operationId, ['fetch', '--depth', '1', 'origin', pinnedCommit], targetPath, options, token);
					await this._checkoutCommit(operationId, targetPath, pinnedCommit, token);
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
		return this._runSerialized(repoPath, operationId, async token => {
			if (options?.skipDetachedHead && (await this._exec(operationId, ['rev-parse', '--abbrev-ref', 'HEAD'], repoPath, undefined, token)).trim() === 'HEAD') {
				return false;
			}
			const before = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath, undefined, token)).trim();

			// Fetch and explicitly fast-forward to `@{u}` instead of using `git pull`
			// so concurrent or stale `FETCH_HEAD` writes cannot fail with
			// "Cannot fast-forward to multiple branches."
			await this._execWithLockRetry(operationId, ['fetch', '--prune'], repoPath, options, token);

			try {
				await this._execWithLockRetry(operationId, ['merge', '--ff-only', '@{u}'], repoPath, { logErrors: options?.logErrors }, token);
			} catch (err) {
				if (!this._isFastForwardPullFailure(err) || !options?.allowHardResetOnDivergence) {
					throw err;
				}

				const upstream = await this._getSafeHardResetTarget(operationId, repoPath, token);
				if (!upstream) {
					throw err;
				}

				this._logService.warn(`[LocalGitService] Fast-forward merge failed for ${repoPath}. Performing hard reset to ${upstream}.`);
				await this._execWithLockRetry(operationId, ['reset', '--hard', upstream], repoPath, undefined, token);
			}

			const after = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath, undefined, token)).trim();
			return before !== after;
		});
	}

	private _isFastForwardPullFailure(err: unknown): err is cp.ExecFileException & { stderr?: string } {
		const error = err as (cp.ExecFileException & { stderr?: string; message?: string }) | undefined;
		if (error?.code !== 128) {
			return false;
		}

		const details = `${error.stderr ?? ''}\n${error.message ?? ''}`;
		return /not possible to fast-forward|non-fast-forward|cannot fast-forward|refusing to merge unrelated histories/i.test(details);
	}

	private async _getSafeHardResetTarget(operationId: string, repoPath: string, token: CancellationToken): Promise<string | undefined> {
		const status = (await this._exec(operationId, ['status', '--porcelain'], repoPath, undefined, token)).trim();
		if (status.length > 0) {
			return undefined;
		}

		let upstream: string;
		try {
			upstream = (await this._exec(operationId, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repoPath, undefined, token)).trim();
		} catch {
			return undefined;
		}

		const behind = await this._revListCount(operationId, repoPath, 'HEAD', '@{u}', token);
		const ahead = await this._revListCount(operationId, repoPath, '@{u}', 'HEAD', token);
		if (ahead === undefined || behind === undefined || ahead <= 0 || behind <= 0) {
			return undefined;
		}

		return upstream;
	}

	private async _revListCount(operationId: string, repoPath: string, fromRef: string, toRef: string, token: CancellationToken): Promise<number | undefined> {
		const result = await this._exec(operationId, ['rev-list', '--count', `${fromRef}..${toRef}`], repoPath, undefined, token);
		const parsed = Number(result.trim());
		if (!Number.isFinite(parsed)) {
			this._logService.warn(`[LocalGitService] Failed to parse rev-list count for ${fromRef}..${toRef} in ${repoPath}: ${result}`);
			return undefined;
		}

		return parsed;
	}

	async checkout(operationId: string, repoPath: string, treeish: string, detached?: boolean): Promise<void> {
		return this._runSerialized(repoPath, operationId, async token => {
			const args = detached
				? ['checkout', '--detach', treeish]
				: ['checkout', treeish];
			await this._execWithLockRetry(operationId, args, repoPath, undefined, token);
		});
	}

	async checkoutCommit(operationId: string, repoPath: string, commit: string): Promise<void> {
		return this._runSerialized(repoPath, operationId, token => this._checkoutCommit(operationId, repoPath, commit, token));
	}

	private async _checkoutCommit(operationId: string, repoPath: string, commit: string, token: CancellationToken): Promise<void> {
		const expectedCommit = commit.trim().toLowerCase();
		if (!isGitObjectId(expectedCommit)) {
			throw new Error(localize('pluginsInvalidPinnedCommit', "Pinned plugin commit '{0}' is not a full commit hash.", commit));
		}

		const resolvedCommit = (await this._exec(operationId, ['rev-parse', `${expectedCommit}^{commit}`], repoPath, undefined, token)).trim().toLowerCase();
		if (resolvedCommit !== expectedCommit) {
			throw new Error(localize('pluginsPinnedCommitResolutionMismatch', "Pinned plugin commit '{0}' resolved to a different commit '{1}'.", commit, resolvedCommit));
		}

		await this._execWithLockRetry(operationId, ['checkout', '--detach', resolvedCommit], repoPath, undefined, token);
		const checkedOutCommit = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath, undefined, token)).trim().toLowerCase();
		if (checkedOutCommit !== expectedCommit) {
			throw new Error(localize('pluginsPinnedCommitCheckoutMismatch', "Pinned plugin commit '{0}' was not checked out. The repository is at commit '{1}'.", commit, checkedOutCommit));
		}
	}

	async revParse(repoPath: string, ref: string): Promise<string> {
		const operationId = generateUuid();
		return this._runSerialized(repoPath, operationId, async token =>
			(await this._exec(operationId, ['rev-parse', ref], repoPath, undefined, token)).trim());
	}

	async getRemoteUrl(operationId: string, repoPath: string, options?: IGitNetworkOptions): Promise<string> {
		return this._runSerialized(repoPath, operationId, async token =>
			(await this._exec(operationId, ['remote', 'get-url', 'origin'], repoPath, options, token)).trim());
	}

	async fetch(operationId: string, repoPath: string, options?: IGitNetworkOptions): Promise<void> {
		await this._runSerialized(repoPath, operationId, token =>
			this._execWithLockRetry(operationId, ['fetch'], repoPath, options, token));
	}

	async revListCount(repoPath: string, fromRef: string, toRef: string): Promise<number> {
		const operationId = generateUuid();
		return this._runSerialized(repoPath, operationId, async token => {
			const result = await this._exec(operationId, ['rev-list', '--count', `${fromRef}..${toRef}`], repoPath, undefined, token);
			return Number(result.trim()) || 0;
		});
	}

	async cancel(operationId: string): Promise<void> {
		this._activeOperations.get(operationId)?.cancel();
		const proc = this._runningProcesses.get(operationId);
		if (proc) {
			this._runningProcesses.delete(operationId);
			proc.kill();
		}
	}
}
