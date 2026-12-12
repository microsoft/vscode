/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

export const ILocalGitService = createDecorator<ILocalGitService>('localGitService');

export interface IGitAuthentication {
	readonly url: string;
	readonly authorizationHeader: string;
}

export interface IGitNetworkOptions {
	readonly authentication?: IGitAuthentication;
	readonly logErrors?: boolean;
}

export interface IGitPullOptions extends IGitNetworkOptions {
	readonly allowHardResetOnDivergence?: boolean;
	/** Leaves tag and commit checkouts unchanged instead of pulling without a branch. */
	readonly skipDetachedHead?: boolean;
}

export interface ILocalGitRemote {
	readonly name: string;
	readonly fetchUrl: string;
}

export interface IGitCommitOptions {
	/** Skips the pre-commit and commit-msg hooks. */
	readonly noVerify?: boolean;
	/** Overrides whether the commit is signed. Leaves the user's signing configuration in effect when undefined. */
	readonly signCommit?: boolean;
	/** Requires Git `user.name` and `user.email` to be explicitly configured instead of guessed (`-c user.useConfigOnly=true`). Defaults to true. */
	readonly requireUserConfig?: boolean;
}

/**
 * Low-level service for executing git commands on the local machine.
 * Used in the shared process where Node.js APIs are available.
 * All path arguments are native file-system paths.
 */
export interface ILocalGitService {
	readonly _serviceBrand: undefined;

	clone(operationId: string, cloneUrl: string, targetPath: string, ref?: string, options?: IGitNetworkOptions): Promise<void>;
	pull(operationId: string, repoPath: string, options?: IGitPullOptions): Promise<boolean>;
	checkout(operationId: string, repoPath: string, treeish: string, detached?: boolean): Promise<void>;
	checkoutCommit(operationId: string, repoPath: string, commit: string): Promise<void>;
	revParse(repoPath: string, ref: string): Promise<string>;
	getRemoteUrl(operationId: string, repoPath: string, options?: IGitNetworkOptions): Promise<string>;
	fetch(operationId: string, repoPath: string, options?: IGitNetworkOptions): Promise<void>;
	revListCount(repoPath: string, fromRef: string, toRef: string): Promise<number>;
	/**
	 * Resolves the top-level repository root containing `dirPath`, or `undefined`
	 * if `dirPath` does not exist or is not inside a Git work tree.
	 */
	getRepositoryRoot(operationId: string, dirPath: string): Promise<string | undefined>;
	/**
	 * Returns the configured fetch remotes for `repoPath` in the order reported by `git remote -v`.
	 */
	getFetchRemotes(operationId: string, repoPath: string): Promise<readonly ILocalGitRemote[]>;
	/**
	 * Returns the upstream tracking remote name of the currently checked-out branch in `repoPath`,
	 * or `undefined` when HEAD is detached, unborn, or has no remote tracking branch.
	 */
	getUpstreamRemote(operationId: string, repoPath: string): Promise<string | undefined>;
	/**
	 * Stages the given files (including deleted files) and commits the index.
	 * Refuses to commit if unrelated files are already staged in the index.
	 * Resolves without committing when there is nothing to commit, `repoPath` is not a repository,
	 * or the requested paths are untracked and missing on disk.
	 */
	commitFiles(operationId: string, repoPath: string, filePaths: readonly string[], message: string, options?: IGitCommitOptions): Promise<void>;
	cancel(operationId: string): Promise<void>;
}

/**
 * Null implementation of {@link ILocalGitService} for browser contexts
 * where local git execution is not available.
 */
export class NullLocalGitService implements ILocalGitService {
	declare readonly _serviceBrand: undefined;

	async clone(): Promise<void> {
		throw new Error('Local git is not available in this environment.');
	}

	async pull(): Promise<boolean> {
		throw new Error('Local git is not available in this environment.');
	}

	async checkout(): Promise<void> {
		throw new Error('Local git is not available in this environment.');
	}

	async checkoutCommit(): Promise<void> {
		throw new Error('Local git is not available in this environment.');
	}

	async revParse(): Promise<string> {
		throw new Error('Local git is not available in this environment.');
	}

	async getRemoteUrl(): Promise<string> {
		throw new Error('Local git is not available in this environment.');
	}

	async fetch(): Promise<void> {
		throw new Error('Local git is not available in this environment.');
	}

	async revListCount(): Promise<number> {
		return 0;
	}

	async getRepositoryRoot(): Promise<string | undefined> {
		return undefined;
	}

	async getFetchRemotes(): Promise<readonly ILocalGitRemote[]> {
		return [];
	}

	async getUpstreamRemote(): Promise<string | undefined> {
		return undefined;
	}

	async commitFiles(): Promise<void> { }

	async cancel(): Promise<void> { }
}
