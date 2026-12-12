/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, IDisposable, IReference } from '../../../../../base/common/lifecycle.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IGitHubChangedFile, IGitHubPullRequestChanges, IGitHubPullRequestContext, IGitHubPullRequestSummary, IGitHubPullRequestsPage, IGitHubRepository } from '../../common/github/types.js';
import { GitHubApiClient } from '../../../../services/github/browser/githubApiClient.js';
import { GitHubPullRequestModel, GitHubPullRequestModelReferenceCollection } from './models/githubPullRequestModel.js';
import { GitHubPullRequestReviewThreadsModel, GitHubPullRequestReviewThreadsModelReferenceCollection } from './models/githubPullRequestReviewThreadsModel.js';
import { GitHubPullRequestCIModel, GitHubPullRequestCIModelReferenceCollection } from './models/githubPullRequestCIModel.js';
import { GitHubIssueModel, GitHubIssueModelReferenceCollection } from './models/githubIssueModel.js';
import { GitHubChangesFetcher } from './fetchers/githubChangesFetcher.js';
import { GitHubPRFetcher } from './fetchers/githubPRFetcher.js';
import { GitHubRecentUserWorkFetcher, IGitHubRecentIssue, IGitHubRecentPullRequest, IGitHubRecentPullRequestReviewThread } from './fetchers/githubRecentUserWorkFetcher.js';
import { GitHubPullRequestsFetcher } from './fetchers/githubPullRequestsFetcher.js';
import { GitHubPullRequestContextFetcher } from './fetchers/githubPullRequestContextFetcher.js';
import { GitHubRepositoryFetcher } from './fetchers/githubRepositoryFetcher.js';
import { PullRequestChecksSource } from './fetchers/githubPRChecksSource.js';
import { getPullRequestKey } from '../../common/github/utils.js';
import { autorun, derived, derivedOpts, IObservable } from '../../../../../base/common/observable.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { decodeBase64 } from '../../../../../base/common/buffer.js';
import { ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import type { IChangesRepository } from '../../common/changesRepositories.js';
import { GitHubCommit } from '../../../../../platform/github/common/githubQueryService.js';
import { GitHubRequestError } from '../../../../../platform/github/common/githubTypes.js';
import { ApiRequestOptions } from '../../../../../platform/github/common/client/request.js';
import { URI } from '../../../../../base/common/uri.js';

/**
 * Shared trace prefix for the pull-request polling/fetching pipeline that feeds
 * the session PR status icons. Filter the logs on this token to follow the
 * whole flow end-to-end (lookup -> fetch -> poll -> icon).
 */
const TRACE_PREFIX = '[PR-ICON-TRACE]';

/** Whether a reference can be resolved by the currently configured GitHub service. */
export function isGitHubReferenceSupported(uri: URI, enterpriseHost: string | undefined): boolean {
	return uri.scheme === 'https' && uri.authority.toLowerCase() === (enterpriseHost ?? 'github.com').toLowerCase();
}

/** Observable pull request models for one session. */
export interface IGitHubSessionPullRequestObservables {
	readonly pullRequestObs: IObservable<GitHubPullRequestModel | undefined>;
	readonly pullRequestCIObs: IObservable<GitHubPullRequestCIModel | undefined>;
	readonly pullRequestReviewThreadsObs: IObservable<GitHubPullRequestReviewThreadsModel | undefined>;
}

export interface IGitHubService {
	readonly _serviceBrand: undefined;
	readonly enterpriseHost: string | undefined;

	/**
	 * Creates the pull request observables for the given session; the `activeSession*` observables are this over the active
	 * session. They are of the session folder's pull request, or, while `repositoryObs` has a repository, such as the one
	 * the Changes show of a session of several, of that repository's.
	 */
	getSessionPullRequest(sessionObs: IObservable<ISession | undefined>, repositoryObs?: IObservable<IChangesRepository | undefined>): IGitHubSessionPullRequestObservables;

	activeSessionPullRequestObs: IObservable<GitHubPullRequestModel | undefined>;
	activeSessionPullRequestCIObs: IObservable<GitHubPullRequestCIModel | undefined>;
	activeSessionPullRequestReviewThreadsObs: IObservable<GitHubPullRequestReviewThreadsModel | undefined>;

	/**
	 * Refreshes and polls, until disposed, the pull request, its checks and its review threads that the observables
	 * currently resolve to, following them as they change: as the pull request's head commit moves, its checks follow.
	 */
	keepSessionPullRequestCurrent(pullRequest: IGitHubSessionPullRequestObservables): IDisposable;

	/** Obtain repository access before opening the repository picker. */
	authenticateForRepositoryAccess(token: CancellationToken): Promise<void>;

	/** Silently search up to 100 repositories, or list the user's most recently updated accessible repositories for an empty query. */
	getRepositories(query: string, token: CancellationToken): Promise<readonly IGitHubRepository[]>;

	/**
	 * Get a reference to a reactive model for a GitHub pull request.
	 */
	createPullRequestModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestModel>;

	/**
	 * Get a reference to a reactive model for review threads on a GitHub pull request.
	 */
	createPullRequestReviewThreadsModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestReviewThreadsModel>;

	/**
	 * Get a reference to a reactive model for CI checks on a pull request head SHA.
	 */
	createPullRequestCIModelReference(owner: string, repo: string, prNumber: number, headSha: string): IReference<GitHubPullRequestCIModel>;

	/**
	 * Get a reference to a reactive model for a GitHub issue.
	 */
	createIssueModelReference(owner: string, repo: string, issueNumber: number): IReference<GitHubIssueModel>;
	getCommit(owner: string, repo: string, sha: string, token: CancellationToken): Promise<GitHubCommit>;

	/**
	 * List files changed between two refs using the GitHub compare API.
	 */
	getChangedFiles(owner: string, repo: string, base: string, head: string): Promise<readonly IGitHubChangedFile[]>;
	getPullRequestChangedFiles(owner: string, repo: string, pullRequestNumber: number): Promise<readonly IGitHubChangedFile[]>;
	/**
	 * List the files a pull request changes along with its current title and
	 * the merge base and head commits that bound its diff.
	 */
	getPullRequestChanges(owner: string, repo: string, pullRequestNumber: number): Promise<IGitHubPullRequestChanges>;
	getFileContent(owner: string, repo: string, path: string, ref: string): Promise<string>;

	/** List one page of open pull requests, ordered by most recently updated, of `first` (100 by default) at most. */
	getPullRequests(owner: string, repo: string, cursor?: string, first?: number): Promise<IGitHubPullRequestsPage>;
	/** List the first open pull requests waiting for the viewer's review, `first` (100 by default) at most. */
	getPullRequestsWaitingForReview(owner: string, repo: string, first?: number): Promise<readonly IGitHubPullRequestSummary[]>;
	/** List the first open pull requests assigned to the viewer, `first` (100 by default) at most. */
	getPullRequestsAssignedToViewer(owner: string, repo: string, first?: number): Promise<readonly IGitHubPullRequestSummary[]>;
	getPullRequestContext(owner: string, repo: string, number: number): Promise<IGitHubPullRequestContext>;

	/**
	 * Find the most recently updated pull request whose head branch is
	 * `branch` in `owner/repo`. Returns `undefined` if no PR exists.
	 *
	 * Successful numeric results are cached per `(owner, repo, branch)`
	 * for the lifetime of the service (PR number is monotonic per
	 * branch lifetime). Transient failures and `undefined` results are
	 * not cached, so a later retry can succeed once a PR is created.
	 */
	findPullRequestNumberByHeadBranch(owner: string, repo: string, branch: string): Promise<number | undefined>;

	getRecentAssignedIssues(owner: string, repo: string, token: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubRecentIssue[]>;
	getRecentAuthoredPullRequests(owner: string, repo: string, token: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubRecentPullRequest[]>;
	getPullRequestReviewThreads(owner: string, repo: string, pullRequestNumber: number, token: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubRecentPullRequestReviewThread[]>;
	getIssuesWithLinkedPullRequests(owner: string, repo: string, issueNumbers: readonly number[], token: CancellationToken, options?: ApiRequestOptions): Promise<ReadonlySet<number>>;
}

export const IGitHubService = createDecorator<IGitHubService>('sessionsGitHubService');

export class GitHubService extends Disposable implements IGitHubService {

	declare readonly _serviceBrand: undefined;

	readonly activeSessionPullRequestObs: IObservable<GitHubPullRequestModel | undefined>;
	readonly activeSessionPullRequestCIObs: IObservable<GitHubPullRequestCIModel | undefined>;
	readonly activeSessionPullRequestReviewThreadsObs: IObservable<GitHubPullRequestReviewThreadsModel | undefined>;

	private readonly _changesFetcher: GitHubChangesFetcher;
	private readonly _recentUserWorkFetcher: GitHubRecentUserWorkFetcher;
	private readonly _pullRequestsFetcher: GitHubPullRequestsFetcher;
	private readonly _pullRequestFetcher: GitHubPRFetcher;
	private readonly _pullRequestContextFetcher: GitHubPullRequestContextFetcher;
	private readonly _repositoryFetcher: GitHubRepositoryFetcher;
	private readonly _pullRequestReferences: GitHubPullRequestModelReferenceCollection;
	private readonly _pullRequestReviewThreadsReferences: GitHubPullRequestReviewThreadsModelReferenceCollection;
	private readonly _pullRequestCIReferences: GitHubPullRequestCIModelReferenceCollection;
	private readonly _issueReferences: GitHubIssueModelReferenceCollection;
	private readonly _apiClient: GitHubApiClient;

	get enterpriseHost(): string | undefined {
		return this._apiClient.enterpriseHost;
	}

	/**
	 * Cache of in-flight / resolved `findPullRequestNumberByHeadBranch`
	 * lookups, keyed by `${owner}/${repo}#${branch}`. Promises are kept
	 * indefinitely — PR-number assignment is monotonic for the lifetime of
	 * a branch, and live PR state (open/closed/draft, CI) is refreshed via
	 * `createPullRequestModelReference` once we know the number.
	 */
	private readonly _findPRByBranchCache = new Map<string, Promise<number | undefined>>();

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionHostService sessionHostService: ISessionHostService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		const apiClient = this._register(instantiationService.createInstance(GitHubApiClient));
		this._apiClient = apiClient;

		this._changesFetcher = new GitHubChangesFetcher(apiClient);
		this._recentUserWorkFetcher = new GitHubRecentUserWorkFetcher(apiClient);
		this._pullRequestsFetcher = new GitHubPullRequestsFetcher(apiClient);
		this._pullRequestFetcher = new GitHubPRFetcher(apiClient);
		this._pullRequestContextFetcher = new GitHubPullRequestContextFetcher(apiClient);
		this._repositoryFetcher = new GitHubRepositoryFetcher(apiClient);

		this._pullRequestReferences = instantiationService.createInstance(GitHubPullRequestModelReferenceCollection, apiClient);
		this._pullRequestReviewThreadsReferences = instantiationService.createInstance(GitHubPullRequestReviewThreadsModelReferenceCollection, apiClient);
		this._pullRequestCIReferences = instantiationService.createInstance(GitHubPullRequestCIModelReferenceCollection, apiClient, instantiationService.createInstance(PullRequestChecksSource));
		this._issueReferences = this._register(instantiationService.createInstance(GitHubIssueModelReferenceCollection, apiClient));
		this._register(apiClient.onDidChange(() => this._findPRByBranchCache.clear()));

		// The session the main window shows, whose Changes view, checks and details these feed, also while another window,
		// with a session of its own, has focus.
		const active = this.getSessionPullRequest(derived(reader => sessionHostService.getHostOfWindow(mainWindow.vscodeWindowId, reader)?.session.read(reader)));
		this.activeSessionPullRequestObs = active.pullRequestObs;
		this.activeSessionPullRequestCIObs = active.pullRequestCIObs;
		this.activeSessionPullRequestReviewThreadsObs = active.pullRequestReviewThreadsObs;
	}

	getSessionPullRequest(sessionObs: IObservable<ISession | undefined>, repositoryObs?: IObservable<IChangesRepository | undefined>): IGitHubSessionPullRequestObservables {
		const gitHubInfoObs = derivedOpts<{ owner: string; repo: string; pullRequestNumber: number } | undefined>({ equalsFn: structuralEquals },
			reader => {
				const repository = repositoryObs?.read(reader);
				const gitRepository = repository ? repository.gitRepository : sessionObs.read(reader)?.workspace.read(reader)?.folders[0]?.gitRepository;
				const gitHubInfo = gitRepository?.gitHubInfo.read(reader);

				if (!gitHubInfo?.pullRequest || !isGitHubReferenceSupported(gitHubInfo.pullRequest.uri, this.enterpriseHost)) {
					return undefined;
				}

				return {
					owner: gitHubInfo.owner,
					repo: gitHubInfo.repo,
					pullRequestNumber: gitHubInfo.pullRequest.number
				};
			});

		const pullRequestObs = derived(reader => {
			const gitHubInfo = gitHubInfoObs.read(reader);
			if (!gitHubInfo) {
				return undefined;
			}

			const prModelRef = this.createPullRequestModelReference(gitHubInfo.owner, gitHubInfo.repo, gitHubInfo.pullRequestNumber);
			reader.store.add(prModelRef);

			return prModelRef.object;
		});

		const pullRequestInfoObs = derivedOpts<{ owner: string; repo: string; prNumber: number; headSha: string } | undefined>({ equalsFn: structuralEquals },
			reader => {
				const pullRequest = pullRequestObs.read(reader);
				const pullRequestDetails = pullRequest?.pullRequest.read(reader);

				if (!pullRequest || !pullRequestDetails) {
					return undefined;
				}

				return {
					owner: pullRequest.owner,
					repo: pullRequest.repo,
					prNumber: pullRequest.prNumber,
					headSha: pullRequestDetails.headSha
				};
			});

		const pullRequestCIObs = derived(reader => {
			const pullRequestInfo = pullRequestInfoObs.read(reader);
			if (!pullRequestInfo) {
				return undefined;
			}

			const prModelRef = this.createPullRequestCIModelReference(pullRequestInfo.owner, pullRequestInfo.repo, pullRequestInfo.prNumber, pullRequestInfo.headSha);
			reader.store.add(prModelRef);

			return prModelRef.object;
		});

		const pullRequestReviewThreadsObs = derived(reader => {
			const gitHubInfo = gitHubInfoObs.read(reader);
			if (!gitHubInfo) {
				return undefined;
			}

			const reviewThreadsModelRef = this.createPullRequestReviewThreadsModelReference(gitHubInfo.owner, gitHubInfo.repo, gitHubInfo.pullRequestNumber);
			reader.store.add(reviewThreadsModelRef);

			return reviewThreadsModelRef.object;
		});

		return { pullRequestObs, pullRequestCIObs, pullRequestReviewThreadsObs };
	}

	keepSessionPullRequestCurrent(pullRequest: IGitHubSessionPullRequestObservables): IDisposable {
		const store = new DisposableStore();
		store.add(autorun(reader => {
			const model = pullRequest.pullRequestObs.read(reader);
			if (model) {
				void model.refresh({ priority: 'visible' });
				reader.store.add(model.startPolling());
			}
		}));
		store.add(autorun(reader => {
			const model = pullRequest.pullRequestCIObs.read(reader);
			if (model) {
				void model.refresh(false, { priority: 'visible' });
				reader.store.add(model.startPolling());
			}
		}));
		store.add(autorun(reader => {
			const model = pullRequest.pullRequestReviewThreadsObs.read(reader);
			if (model) {
				void model.refresh(false, { priority: 'visible' });
				reader.store.add(model.startPolling());
			}
		}));
		return store;
	}

	authenticateForRepositoryAccess(token: CancellationToken): Promise<void> {
		return this._apiClient.authenticate(['repo'], token);
	}

	getRepositories(query: string, token: CancellationToken): Promise<readonly IGitHubRepository[]> {
		return this._repositoryFetcher.getRepositories(query, token);
	}

	createPullRequestModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestModel> {
		return this._pullRequestReferences.acquire(getPullRequestKey(owner, repo, prNumber), owner, repo, prNumber);
	}

	createPullRequestReviewThreadsModelReference(owner: string, repo: string, prNumber: number): IReference<GitHubPullRequestReviewThreadsModel> {
		return this._pullRequestReviewThreadsReferences.acquire(getPullRequestKey(owner, repo, prNumber), owner, repo, prNumber);
	}

	createPullRequestCIModelReference(owner: string, repo: string, prNumber: number, headSha: string): IReference<GitHubPullRequestCIModel> {
		return this._pullRequestCIReferences.acquire(`${getPullRequestKey(owner, repo, prNumber)}/${headSha}`, owner, repo, prNumber, headSha);
	}

	createIssueModelReference(owner: string, repo: string, issueNumber: number): IReference<GitHubIssueModel> {
		return this._issueReferences.acquire(`${owner}/${repo}/issues/${issueNumber}`, owner, repo, issueNumber);
	}

	async getCommit(owner: string, repo: string, sha: string, token: CancellationToken): Promise<GitHubCommit> {
		return this._apiClient.withClient(async (client, cancellationToken) => {
			const commit = await client.repositories.getCommit({ owner, repo }, sha, cancellationToken, { caller: 'sessions.github', priority: 'enrichment' });
			const committedAt = commit.commit.author?.date;
			if (!committedAt) {
				throw new GitHubRequestError('GitHub commit did not include its author date', 'malformedResponse');
			}
			return {
				sha: commit.sha,
				message: commit.commit.message,
				url: commit.html_url,
				author: { login: commit.author?.login ?? commit.commit.author?.name ?? 'ghost' },
				committedAt,
			};
		}, token);
	}

	getRecentAssignedIssues(owner: string, repo: string, token: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubRecentIssue[]> {
		return this._recentUserWorkFetcher.getRecentAssignedIssues(owner, repo, token, options);
	}

	getRecentAuthoredPullRequests(owner: string, repo: string, token: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubRecentPullRequest[]> {
		return this._recentUserWorkFetcher.getRecentAuthoredPullRequests(owner, repo, token, options);
	}

	getPullRequestReviewThreads(owner: string, repo: string, pullRequestNumber: number, token: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubRecentPullRequestReviewThread[]> {
		return this._recentUserWorkFetcher.getPullRequestReviewThreads(owner, repo, pullRequestNumber, token, options);
	}

	getIssuesWithLinkedPullRequests(owner: string, repo: string, issueNumbers: readonly number[], token: CancellationToken, options?: ApiRequestOptions): Promise<ReadonlySet<number>> {
		return this._recentUserWorkFetcher.getIssuesWithLinkedPullRequests(owner, repo, issueNumbers, token, options);
	}

	getChangedFiles(owner: string, repo: string, base: string, head: string): Promise<readonly IGitHubChangedFile[]> {
		return this._changesFetcher.getChangedFiles(owner, repo, base, head);
	}

	getPullRequestChangedFiles(owner: string, repo: string, pullRequestNumber: number): Promise<readonly IGitHubChangedFile[]> {
		return this._pullRequestFetcher.getChangedFiles(owner, repo, pullRequestNumber);
	}

	getPullRequestChanges(owner: string, repo: string, pullRequestNumber: number): Promise<IGitHubPullRequestChanges> {
		return this._pullRequestFetcher.getChanges(owner, repo, pullRequestNumber);
	}

	async getFileContent(owner: string, repo: string, path: string, ref: string): Promise<string> {
		return this._apiClient.withClient(async (client, cancellationToken) => {
			const content = await client.content.getContent({ owner, repo }, path, cancellationToken, { caller: 'sessions.github', query: { ref } });
			if (content.type !== 'file' || content.encoding !== 'base64') {
				throw new Error(`GitHub file content not found: ${owner}/${repo}/${path}@${ref}`);
			}
			return decodeBase64(content.content.replace(/\s/g, '')).toString();
		});
	}

	getPullRequests(owner: string, repo: string, cursor?: string, first?: number): Promise<IGitHubPullRequestsPage> {
		return this._pullRequestsFetcher.getPullRequests(owner, repo, cursor, first);
	}

	getPullRequestsWaitingForReview(owner: string, repo: string, first?: number): Promise<readonly IGitHubPullRequestSummary[]> {
		return this._pullRequestsFetcher.getPullRequestsWaitingForReview(owner, repo, first);
	}

	getPullRequestsAssignedToViewer(owner: string, repo: string, first?: number): Promise<readonly IGitHubPullRequestSummary[]> {
		return this._pullRequestsFetcher.getPullRequestsAssignedToViewer(owner, repo, first);
	}

	getPullRequestContext(owner: string, repo: string, number: number): Promise<IGitHubPullRequestContext> {
		return this._pullRequestContextFetcher.getPullRequestContext(owner, repo, number);
	}

	findPullRequestNumberByHeadBranch(owner: string, repo: string, branch: string): Promise<number | undefined> {
		const key = `${owner}/${repo}#${branch}`;
		let promise = this._findPRByBranchCache.get(key);
		if (!promise) {
			this._logService.trace(`${TRACE_PREFIX} [GitHubService] findPullRequestNumberByHeadBranch cache MISS for ${key}; starting lookup`);
			promise = this._fetchPullRequestNumberByHeadBranch(owner, repo, branch);
			this._findPRByBranchCache.set(key, promise);
			// Only cache successful, numeric results indefinitely; the PR number
			// for a given (owner, repo, branch) is monotonic for that branch's
			// lifetime so it's safe to cache forever. For transient failures and
			// "no PR yet" results, drop the cache entry so the next call retries.
			promise.then(
				value => {
					if (typeof value !== 'number' && this._findPRByBranchCache.get(key) === promise) {
						this._logService.trace(`${TRACE_PREFIX} [GitHubService] findPullRequestNumberByHeadBranch for ${key} resolved with NO pr number; dropping cache entry so a later call retries`);
						this._findPRByBranchCache.delete(key);
					} else if (typeof value === 'number') {
						this._logService.trace(`${TRACE_PREFIX} [GitHubService] findPullRequestNumberByHeadBranch for ${key} resolved PR #${value}; caching indefinitely`);
					}
				},
				err => {
					this._logService.trace(`${TRACE_PREFIX} [GitHubService] findPullRequestNumberByHeadBranch for ${key} FAILED; dropping cache entry.`, err);
					if (this._findPRByBranchCache.get(key) === promise) {
						this._findPRByBranchCache.delete(key);
					}
				},
			);
		} else {
			this._logService.trace(`${TRACE_PREFIX} [GitHubService] findPullRequestNumberByHeadBranch cache HIT for ${key}`);
		}
		return promise.catch(() => undefined);
	}

	private async _fetchPullRequestNumberByHeadBranch(owner: string, repo: string, branch: string): Promise<number | undefined> {
		return this._apiClient.withClient(async (client, cancellationToken) => {
			const pullRequests = await client.pullRequests.list({ owner, repo }, cancellationToken, {
				caller: 'sessions.github',
				priority: 'background',
				query: { head: `${owner}:${branch}`, state: 'all', sort: 'updated', direction: 'desc', per_page: 1 },
			});
			const number = pullRequests[0]?.number;
			this._logService.trace(`${TRACE_PREFIX} [GitHubService] PR number lookup for ${owner}:${branch} -> ${number ?? 'no match'}`);
			return number;
		});
	}
}
