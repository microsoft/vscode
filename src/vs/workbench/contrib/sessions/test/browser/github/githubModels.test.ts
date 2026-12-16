/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { IGitHubAccountClient } from '../../../../../../platform/github/common/account/account.js';
import { ApiRequestOptions } from '../../../../../../platform/github/common/client/request.js';
import { IDisposable } from '../../../../../../base/common/lifecycle.js';
import { RequestError, RequestPriority } from '../../../../../../platform/github/common/types.js';
import { GitHubRequestRateLimitError } from '../../../../../../platform/github/common/githubTypes.js';
import { Issue } from '../../../../../../platform/github/common/core/issues.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { NullLogService, ILogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { GitHubPullRequestModel } from '../../../browser/github/models/githubPullRequestModel.js';
import { GitHubPullRequestReviewThreadsModel } from '../../../browser/github/models/githubPullRequestReviewThreadsModel.js';
import { GitHubPullRequestCIModel, GitHubPullRequestCIModelReferenceCollection, parseWorkflowRunId } from '../../../browser/github/models/githubPullRequestCIModel.js';
import { GitHubIssueModelReferenceCollection, MIN_REFRESH_INTERVAL_MS } from '../../../browser/github/models/githubIssueModel.js';
import { GitHubApiClient } from '../../../../../services/github/browser/githubApiClient.js';
import { GitHubPRFetcher } from '../../../browser/github/fetchers/githubPRFetcher.js';
import { GitHubPRCIFetcher } from '../../../browser/github/fetchers/githubPRCIFetcher.js';
import { IPullRequestChecksSource } from '../../../browser/github/fetchers/githubPRChecksSource.js';
import { PullRequestCheck, PullRequestChecks } from '../../../../../../platform/github/common/githubPullRequestService.js';
import { constObservable, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { computePullRequestIcon, GitHubCIOverallStatus, GitHubCheckConclusion, GitHubCheckStatus, GitHubIssueState, GitHubPullRequestState, IGitHubCICheck, IGitHubPRComment, IGitHubPullRequestReview, IGitHubPullRequest, IGitHubPullRequestReviewThread } from '../../../common/github/types.js';
import { getHighestPriorityPullRequestIcon } from '../../../../../services/sessions/common/session.js';
import { PullRequestIconCache } from '../../../browser/github/pullRequestIconCache.js';
import { getStaggeredPollDelay } from '../../../browser/github/models/pollDelay.js';

//#region Mock Fetchers

class MockPRFetcher extends mock<GitHubPRFetcher>() {
	override readonly client = upcastPartial<GitHubApiClient>({ onDidChange: Event.None, generation: 0 });
	readonly priorities: RequestPriority[] = [];
	nextPR: IGitHubPullRequest | undefined;
	nextReviews: IGitHubPullRequestReview[] = [];
	nextThreads: IGitHubPullRequestReviewThread[] = [];
	getPullRequestCalls = 0;
	getReviewsCalls = 0;
	getReviewThreadsCalls = 0;
	getPullRequestGate: DeferredPromise<void> | undefined;
	getReviewThreadsGate: DeferredPromise<void> | undefined;
	/** Fails pull request and review thread reads, as GitHub's rate limits do. */
	refusal: Error | undefined;
	postReviewCommentCalls: { body: string; inReplyTo: number }[] = [];
	postPullRequestReviewCommentCalls: { body: string; commitId: string; path: string; startLine: number | undefined; line: number }[] = [];
	postIssueCommentCalls: { body: string }[] = [];
	resolveThreadCalls: { threadId: string }[] = [];

	override async getPullRequest(_owner: string, _repo: string, _prNumber: number, _token?: CancellationToken, options?: ApiRequestOptions): Promise<IGitHubPullRequest> {
		this.getPullRequestCalls++;
		this.priorities.push(options?.priority ?? 'interactive');
		const refusal = this.refusal;
		const result = this.nextPR;
		await this.getPullRequestGate?.p;
		if (refusal) {
			throw refusal;
		}
		if (!result) {
			throw new Error('No mock PR');
		}
		return result;
	}

	override async getReviews(_owner: string, _repo: string, _prNumber: number, _token?: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubPullRequestReview[]> {
		this.getReviewsCalls++;
		this.priorities.push(options?.priority ?? 'interactive');
		return this.nextReviews;
	}

	override async getReviewThreads(_owner: string, _repo: string, _prNumber: number, _token?: CancellationToken, options?: ApiRequestOptions): Promise<IGitHubPullRequestReviewThread[]> {
		this.getReviewThreadsCalls++;
		this.priorities.push(options?.priority ?? 'interactive');
		if (this.refusal) {
			throw this.refusal;
		}
		const result = this.nextThreads;
		await this.getReviewThreadsGate?.p;
		return result;
	}

	override async postReviewComment(_owner: string, _repo: string, _prNumber: number, body: string, inReplyTo: number): Promise<IGitHubPRComment> {
		this.postReviewCommentCalls.push({ body, inReplyTo });
		return makeComment(999, body);
	}

	override async postPullRequestReviewComment(_owner: string, _repo: string, _prNumber: number, body: string, commitId: string, path: string, line: number, startLine: number | undefined): Promise<void> {
		this.postPullRequestReviewCommentCalls.push({ body, commitId, path, startLine, line });
	}

	override async postIssueComment(_owner: string, _repo: string, _prNumber: number, body: string): Promise<IGitHubPRComment> {
		this.postIssueCommentCalls.push({ body });
		return makeComment(998, body);
	}

	override async resolveThread(_owner: string, _repo: string, threadId: string): Promise<void> {
		this.resolveThreadCalls.push({ threadId });
	}
}

class MockCIFetcher extends mock<GitHubPRCIFetcher>() {
	override readonly client = upcastPartial<GitHubApiClient>({ onDidChange: Event.None, generation: 0 });
	readonly priorities: RequestPriority[] = [];
	nextChecks: IGitHubCICheck[] = [];
	getCheckRunsCalls = 0;
	getCheckRunsGate: DeferredPromise<void> | undefined;
	/** Fails check run reads, as GitHub's rate limits do. */
	refusal: Error | undefined;

	override async getCheckRuns(_owner: string, _repo: string, _ref: string, _token?: CancellationToken, options?: ApiRequestOptions): Promise<readonly IGitHubCICheck[]> {
		this.getCheckRunsCalls++;
		this.priorities.push(options?.priority ?? 'interactive');
		if (this.refusal) {
			throw this.refusal;
		}
		const result = this.nextChecks;
		await this.getCheckRunsGate?.p;
		return result;
	}

	override async rerunFailedJobs(_owner: string, _repo: string, _runId: number): Promise<void> { }

	override async getCheckRunAnnotations(_owner: string, _repo: string, _checkRunId: number): Promise<string> {
		return 'mock annotations';
	}
}

class RecordingLogService extends NullLogService {
	readonly errors: string[] = [];

	override error(message: string | Error): void {
		this.errors.push(String(message));
	}
}

/** How long GitHub's rate limits refuse the models' automatic refreshes in tests. */
const rateLimitWait = 30 * 60_000;

/** A GitHub client whose account changes on `change`, as signing in to another account does. */
function createSwitchableClient(onDidChange: Emitter<void>): { readonly client: GitHubApiClient; change(): void } {
	let generation = 0;
	return {
		client: upcastPartial<GitHubApiClient>({ onDidChange: onDidChange.event, get generation() { return generation; } }),
		change: () => {
			generation++;
			onDidChange.fire();
		},
	};
}

/** A model whose reads GitHub's rate limits can refuse for {@link rateLimitWait}. */
interface IRefusableModel {
	/** The model's default poll interval. */
	readonly intervalMs: number;
	readonly log: RecordingLogService;
	/** A background refresh, as the Agents window issues before it starts polling. */
	refresh(): Promise<void>;
	startPolling(intervalMs: number): IDisposable;
	/** How often the model read from GitHub. */
	reads(): number;
	refuse(refusing: boolean): void;
	changeAccount(): void;
}

/** What {@link readsWhileRefused} observes for a model that waits out every refusal and reads again soon after it lifts. */
const readsOfAModelThatWaitsOutRefusals = {
	polling: { refused: 1, beforeLift: 1, afterLift: 2 },
	afterARefusedRefresh: { beforeLift: 1, afterLift: 2 },
	afterARefusedRefreshPollingDidNotWaitFor: { beforeLift: 1, afterLift: 2 },
	afterASuccessfulRefresh: { refused: 1, refreshed: 2, polledAgain: 3 },
	afterAnAccountChange: { refused: 1, afterChange: 2 },
	errors: new Array<string>(),
};

/**
 * Counts a model's reads while GitHub's rate limits refuse them: when its polling is refused, when a refused refresh
 * precedes its polling, whether polling waits for that refresh or not as in the Agents window, when a refresh succeeds
 * while polls wait, and when its account changes while they wait. Models refused together spread their next polls over
 * half an interval.
 */
async function readsWhileRefused(create: () => IRefusableModel): Promise<typeof readsOfAModelThatWaitsOutRefusals> {
	const readsAfter = async (model: IRefusableModel, ms: number) => {
		await timeout(ms);
		return model.reads();
	};

	const polled = create();
	polled.refuse(true);
	let polling = polled.startPolling(10);
	const refused = await readsAfter(polled, 15);
	polled.refuse(false);
	const beforeLift = await readsAfter(polled, rateLimitWait - 15);
	const pollingReads = { refused, beforeLift, afterLift: await readsAfter(polled, polled.intervalMs / 2 + 15) };
	polling.dispose();

	const refreshed = create();
	refreshed.refuse(true);
	await refreshed.refresh();
	polling = refreshed.startPolling(10);
	refreshed.refuse(false);
	const afterARefusedRefresh = { beforeLift: await readsAfter(refreshed, rateLimitWait - 15), afterLift: await readsAfter(refreshed, refreshed.intervalMs / 2 + 15) };
	polling.dispose();

	const unawaited = create();
	unawaited.refuse(true);
	const refresh = unawaited.refresh();
	polling = unawaited.startPolling(10);
	await refresh;
	unawaited.refuse(false);
	const afterARefusedRefreshPollingDidNotWaitFor = { beforeLift: await readsAfter(unawaited, rateLimitWait - 15), afterLift: await readsAfter(unawaited, unawaited.intervalMs / 2 + 15) };
	polling.dispose();

	const recovered = create();
	recovered.refuse(true);
	polling = recovered.startPolling(10);
	const refusedBeforeRefresh = await readsAfter(recovered, 15);
	recovered.refuse(false);
	await recovered.refresh();
	const afterASuccessfulRefresh = { refused: refusedBeforeRefresh, refreshed: recovered.reads(), polledAgain: await readsAfter(recovered, recovered.intervalMs * 1.5 + 15) };
	polling.dispose();

	const switched = create();
	switched.refuse(true);
	polling = switched.startPolling(10);
	const refusedBeforeChange = await readsAfter(switched, 15);
	switched.refuse(false);
	switched.changeAccount();
	const afterAnAccountChange = { refused: refusedBeforeChange, afterChange: await readsAfter(switched, switched.intervalMs * 1.5 + 15) };
	polling.dispose();

	return {
		polling: pollingReads, afterARefusedRefresh, afterARefusedRefreshPollingDidNotWaitFor, afterASuccessfulRefresh, afterAnAccountChange,
		errors: [polled, refreshed, unawaited, recovered, switched].flatMap(model => model.log.errors),
	};
}

//#endregion

suite('Pull Request Icons', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses the highest-priority icon across pull requests', () => {
		const closed = computePullRequestIcon(GitHubPullRequestState.Closed);
		const merged = computePullRequestIcon(GitHubPullRequestState.Merged);
		const draft = computePullRequestIcon('draft');
		const open = computePullRequestIcon(GitHubPullRequestState.Open);
		const comments = computePullRequestIcon(GitHubPullRequestState.Open, { hasUnresolvedComments: true });
		const failing = computePullRequestIcon(GitHubPullRequestState.Open, { hasFailingChecks: true });

		assert.deepStrictEqual([
			getHighestPriorityPullRequestIcon([closed, merged]),
			getHighestPriorityPullRequestIcon([draft, merged, closed]),
			getHighestPriorityPullRequestIcon([open, draft]),
			getHighestPriorityPullRequestIcon([comments, open]),
			getHighestPriorityPullRequestIcon([comments, failing, open]),
			getHighestPriorityPullRequestIcon([merged, undefined]),
		], [merged, draft, open, comments, failing, merged]);
	});
});

suite('GitHubPullRequestModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let mockFetcher: MockPRFetcher;
	const logService = new NullLogService();
	let iconCache: PullRequestIconCache;

	setup(() => {
		mockFetcher = new MockPRFetcher();
		iconCache = new PullRequestIconCache(store.add(new TestStorageService()));
	});

	test('foreground refresh upgrades background work without publishing an older response', async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher, logService, iconCache));
		const gate = new DeferredPromise<void>();
		mockFetcher.nextPR = { ...makePR(), title: 'Older' };
		mockFetcher.getPullRequestGate = gate;
		const background = model.refresh({ priority: 'background' });
		mockFetcher.getPullRequestGate = undefined;
		mockFetcher.nextPR = { ...makePR(), title: 'Foreground' };
		const foreground = model.refresh();
		const joined = model.refresh({ priority: 'visible' });
		await foreground;
		await gate.complete();
		await background;
		assert.deepStrictEqual({ shared: joined === foreground, title: model.pullRequest.get()?.title, priorities: mockFetcher.priorities }, {
			shared: true, title: 'Foreground', priorities: ['background', 'background', 'interactive', 'interactive'],
		});
	});

	test('polls only once GitHub\'s rate limits let it, without logging refusals as errors', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		assert.deepStrictEqual(await readsWhileRefused(() => {
			const account = createSwitchableClient(store.add(new Emitter<void>()));
			const fetcher = new class extends MockPRFetcher {
				override readonly client = account.client;
			}();
			fetcher.nextPR = makePR();
			const log = new RecordingLogService();
			const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, fetcher, log, iconCache));
			return {
				intervalMs: 60_000, log,
				refresh: () => model.refresh({ priority: 'background' }),
				startPolling: intervalMs => model.startPolling(intervalMs),
				reads: () => fetcher.getPullRequestCalls,
				refuse: refusing => fetcher.refusal = refusing ? new GitHubRequestRateLimitError(rateLimitWait) : undefined,
				changeAccount: account.change,
			};
		}), readsOfAModelThatWaitsOutRefusals);
	}));

	test('does not defer polling for the refusal of a refresh that a newer one replaced', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const log = new RecordingLogService();
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher, log, iconCache));
		mockFetcher.nextPR = makePR();
		const gate = mockFetcher.getPullRequestGate = new DeferredPromise<void>();
		mockFetcher.refusal = new GitHubRequestRateLimitError(rateLimitWait);
		const background = model.refresh({ priority: 'background' });
		mockFetcher.getPullRequestGate = undefined;
		mockFetcher.refusal = undefined;
		await model.refresh();
		await gate.complete();
		await background;
		store.add(model.startPolling(10));
		await timeout(15);
		assert.deepStrictEqual({ reads: mockFetcher.getPullRequestCalls, errors: log.errors }, { reads: 3, errors: [] });
	}));

	test('periodic PR refreshes use background priority', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher, logService, iconCache));
		mockFetcher.nextPR = makePR();
		await model.refresh({ priority: 'visible' });
		store.add(model.startPolling(10));
		await timeout(15);
		assert.deepStrictEqual(mockFetcher.priorities, ['visible', 'visible', 'background', 'background']);
	}));

	test('initial state has empty observables', () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));
		assert.strictEqual(model.pullRequest.get(), undefined);
		assert.strictEqual(model.mergeability.get(), undefined);
	});

	test('records successful PR state without requiring a presentation observer', async () => {
		const storage = store.add(new TestStorageService());
		const cache = new PullRequestIconCache(storage);
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher, logService, cache));
		mockFetcher.nextPR = { ...makePR(), state: GitHubPullRequestState.Merged };
		await model.refresh();
		const restored = new PullRequestIconCache(storage);
		assert.deepStrictEqual({
			state: restored.getState('https://github.com/owner/repo/pull/1')?.state,
			icon: restored.get('https://github.com/owner/repo/pull/1'),
		}, { state: GitHubPullRequestState.Merged, icon: computePullRequestIcon(GitHubPullRequestState.Merged) });
	});

	test('does not publish an open response for an observed merged PR after restart', async () => {
		iconCache.setState('https://github.com/owner/repo/pull/1', { state: GitHubPullRequestState.Merged, isDraft: false });
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher, logService, iconCache));
		mockFetcher.nextPR = makePR();
		await model.refresh();
		assert.deepStrictEqual({
			liveState: model.pullRequest.get(),
			cachedState: iconCache.getState('https://github.com/owner/repo/pull/1')?.state,
		}, { liveState: undefined, cachedState: GitHubPullRequestState.Merged });
	});

	test('refreshes immediately on client restoration and discards the previous account response', async () => {
		const changed = store.add(new Emitter<void>());
		let generation = 0;
		const fetcher = new class extends MockPRFetcher {
			override readonly client = upcastPartial<GitHubApiClient>({ onDidChange: changed.event, get generation() { return generation; } });
		}();
		const gate = new DeferredPromise<void>();
		fetcher.nextPR = makePR();
		fetcher.getPullRequestGate = gate;
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, fetcher, logService, iconCache));
		const previous = model.refresh({ priority: 'background' });
		fetcher.getPullRequestGate = undefined;
		fetcher.nextPR = { ...makePR(), state: GitHubPullRequestState.Merged };
		generation++;
		changed.fire();
		await model.refresh({ priority: 'background' });
		await gate.complete();
		await previous;
		assert.deepStrictEqual({
			requests: fetcher.getPullRequestCalls, state: model.pullRequest.get()?.state,
			cachedState: iconCache.getState('https://github.com/owner/repo/pull/1')?.state,
		}, { requests: 2, state: GitHubPullRequestState.Merged, cachedState: GitHubPullRequestState.Merged });
	});

	test('refresh populates pull request and mergeability without fetching review threads', async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));
		mockFetcher.nextPR = makePR();
		mockFetcher.nextReviews = [];
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts')];

		await model.refresh();

		assert.deepStrictEqual({
			prNumber: model.pullRequest.get()?.number,
			canMerge: model.mergeability.get()?.canMerge,
			getPullRequestCalls: mockFetcher.getPullRequestCalls,
			getReviewsCalls: mockFetcher.getReviewsCalls,
			getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
		}, {
			prNumber: 1,
			canMerge: true,
			getPullRequestCalls: 1,
			getReviewsCalls: 1,
			getReviewThreadsCalls: 0,
		});
	});

	test('refresh shares an in-progress request', async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));
		mockFetcher.nextPR = makePR();
		mockFetcher.nextReviews = [];
		mockFetcher.getPullRequestGate = new DeferredPromise<void>();

		const firstRefresh = model.refresh();
		const secondRefresh = model.refresh();

		try {
			assert.deepStrictEqual({
				samePromise: firstRefresh === secondRefresh,
				getPullRequestCalls: mockFetcher.getPullRequestCalls,
				getReviewsCalls: mockFetcher.getReviewsCalls,
			}, {
				samePromise: true,
				getPullRequestCalls: 1,
				getReviewsCalls: 1,
			});
		} finally {
			await mockFetcher.getPullRequestGate.complete(undefined);
		}

		await firstRefresh;
		assert.deepStrictEqual({
			prNumber: model.pullRequest.get()?.number,
			getPullRequestCalls: mockFetcher.getPullRequestCalls,
			getReviewsCalls: mockFetcher.getReviewsCalls,
		}, {
			prNumber: 1,
			getPullRequestCalls: 1,
			getReviewsCalls: 1,
		});
	});

	test('postIssueComment calls fetcher', async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));

		const comment = await model.postIssueComment('Great work!');
		assert.strictEqual(comment.body, 'Great work!');
		assert.strictEqual(mockFetcher.postIssueCommentCalls.length, 1);
	});

	test('postReviewComment uses the pull request head and selected line', async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));
		mockFetcher.nextPR = makePR();
		mockFetcher.nextReviews = [];

		await model.postReviewComment('Please update this.', 'abc123', 'src/a.ts', 12, 10);

		assert.deepStrictEqual(mockFetcher.postPullRequestReviewCommentCalls, [
			{ body: 'Please update this.', commitId: 'abc123', path: 'src/a.ts', startLine: 10, line: 12 }
		]);
	});

	test('polling can be started and stopped', () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));
		// Just ensure no errors; actual polling behavior is timer-based
		const polling = model.startPolling(60_000);
		polling.dispose();
		polling.dispose();
	});

	test('polling stops when the last client stops polling', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const model = store.add(new GitHubPullRequestModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService, iconCache));
		mockFetcher.nextPR = makePR();
		mockFetcher.nextReviews = [];
		mockFetcher.getPullRequestGate = new DeferredPromise<void>();

		const firstPolling = model.startPolling(10);
		const secondPolling = model.startPolling(1_000);
		firstPolling.dispose();

		await timeout(15);
		assert.deepStrictEqual({
			getPullRequestCalls: mockFetcher.getPullRequestCalls,
			getReviewsCalls: mockFetcher.getReviewsCalls,
		}, {
			getPullRequestCalls: 1,
			getReviewsCalls: 1,
		});

		await mockFetcher.getPullRequestGate.complete(undefined);
		await timeout(0);
		await timeout(90_000);
		assert.deepStrictEqual({
			getPullRequestCalls: mockFetcher.getPullRequestCalls,
			getReviewsCalls: mockFetcher.getReviewsCalls,
		}, {
			getPullRequestCalls: 2,
			getReviewsCalls: 2,
		});

		secondPolling.dispose();
		await timeout(90_000);

		assert.deepStrictEqual({
			getPullRequestCalls: mockFetcher.getPullRequestCalls,
			getReviewsCalls: mockFetcher.getReviewsCalls,
		}, {
			getPullRequestCalls: 2,
			getReviewsCalls: 2,
		});
	}));
});

suite('GitHubPullRequestReviewThreadsModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let mockFetcher: MockPRFetcher;
	const logService = new NullLogService();

	setup(() => {
		mockFetcher = new MockPRFetcher();
	});

	test('foreground thread refresh upgrades a poll and ignores its late response', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher, logService));
		const gate = new DeferredPromise<void>();
		mockFetcher.nextThreads = [makeThread('older', 'old.ts')];
		mockFetcher.getReviewThreadsGate = gate;
		const background = model.refresh(false, { priority: 'background' });
		mockFetcher.getReviewThreadsGate = undefined;
		mockFetcher.nextThreads = [makeThread('foreground', 'new.ts')];
		const foreground = model.refresh();
		const joined = model.refresh(false, { priority: 'visible' });
		await foreground;
		await gate.complete();
		await background;
		assert.deepStrictEqual({ shared: joined === foreground, threads: model.reviewThreads.get().map(thread => thread.id), priorities: mockFetcher.priorities }, {
			shared: true, threads: ['foreground'], priorities: ['background', 'interactive'],
		});
	});

	test('polls only once GitHub\'s rate limits let it, without logging refusals as errors', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		assert.deepStrictEqual(await readsWhileRefused(() => {
			const account = createSwitchableClient(store.add(new Emitter<void>()));
			const fetcher = new class extends MockPRFetcher {
				override readonly client = account.client;
			}();
			const log = new RecordingLogService();
			const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, fetcher, log));
			return {
				intervalMs: 60_000, log,
				refresh: () => model.refresh(false, { priority: 'background' }),
				startPolling: intervalMs => model.startPolling(intervalMs),
				reads: () => fetcher.getReviewThreadsCalls,
				refuse: refusing => fetcher.refusal = refusing ? new GitHubRequestRateLimitError(rateLimitWait) : undefined,
				changeAccount: account.change,
			};
		}), readsOfAModelThatWaitsOutRefusals);
	}));

	test('periodic thread refreshes use background priority', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher, logService));
		await model.refresh(false, { priority: 'visible' });
		store.add(model.startPolling(10));
		await timeout(15);
		assert.deepStrictEqual(mockFetcher.priorities, ['visible', 'background']);
	}));

	test('initial state is empty', () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		assert.deepStrictEqual(model.reviewThreads.get(), []);
	});

	test('refresh updates only review threads', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts'), makeThread('thread-200', 'src/b.ts')];

		await model.refresh();

		assert.deepStrictEqual({
			threads: model.reviewThreads.get().map(thread => thread.id),
			getPullRequestCalls: mockFetcher.getPullRequestCalls,
			getReviewsCalls: mockFetcher.getReviewsCalls,
			getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
		}, {
			threads: ['thread-100', 'thread-200'],
			getPullRequestCalls: 0,
			getReviewsCalls: 0,
			getReviewThreadsCalls: 1,
		});
	});

	test('refresh shares an in-progress request', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts')];
		mockFetcher.getReviewThreadsGate = new DeferredPromise<void>();

		const firstRefresh = model.refresh();
		const secondRefresh = model.refresh();

		try {
			assert.deepStrictEqual({
				samePromise: firstRefresh === secondRefresh,
				getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
			}, {
				samePromise: true,
				getReviewThreadsCalls: 1,
			});
		} finally {
			await mockFetcher.getReviewThreadsGate.complete(undefined);
		}

		await firstRefresh;
		assert.deepStrictEqual({
			threads: model.reviewThreads.get().map(thread => thread.id),
			getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
		}, {
			threads: ['thread-100'],
			getReviewThreadsCalls: 1,
		});
	});

	test('postReviewComment calls fetcher and refreshes threads', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts')];

		const comment = await model.postReviewComment('LGTM', 100);

		assert.deepStrictEqual({
			commentBody: comment.body,
			postReviewCommentCalls: mockFetcher.postReviewCommentCalls,
			threads: model.reviewThreads.get().map(thread => thread.id),
		}, {
			commentBody: 'LGTM',
			postReviewCommentCalls: [{ body: 'LGTM', inReplyTo: 100 }],
			threads: ['thread-100'],
		});
	});

	test('postReviewComment refreshes after an in-progress refresh completes', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts')];
		mockFetcher.getReviewThreadsGate = new DeferredPromise<void>();

		const inProgressRefresh = model.refresh(false, { priority: 'background' });
		mockFetcher.nextThreads = [makeThread('thread-200', 'src/b.ts')];
		const comment = model.postReviewComment('LGTM', 100);

		await mockFetcher.getReviewThreadsGate.complete(undefined);
		await inProgressRefresh;
		await comment;

		assert.deepStrictEqual({
			postReviewCommentCalls: mockFetcher.postReviewCommentCalls,
			threads: model.reviewThreads.get().map(thread => thread.id),
			getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
			priorities: mockFetcher.priorities,
		}, {
			postReviewCommentCalls: [{ body: 'LGTM', inReplyTo: 100 }],
			threads: ['thread-200'],
			getReviewThreadsCalls: 3,
			priorities: ['background', 'interactive', 'interactive'],
		});
	});

	test('background polling joins a forced foreground refresh', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher, logService));
		mockFetcher.nextThreads = [makeThread('fresh', 'src/a.ts')];
		mockFetcher.getReviewThreadsGate = new DeferredPromise<void>();
		const forced = model.refresh(true);
		mockFetcher.nextThreads = [];
		const poll = model.refresh(false, { priority: 'background' });
		await mockFetcher.getReviewThreadsGate.complete();
		await Promise.all([forced, poll]);
		assert.deepStrictEqual({
			shared: forced === poll,
			priorities: mockFetcher.priorities,
			threads: model.reviewThreads.get().map(thread => thread.id),
		}, {
			shared: true,
			priorities: ['interactive'],
			threads: ['fresh'],
		});
	});

	test('resolveThread calls fetcher and refreshes threads', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [];

		await model.resolveThread('thread-100');

		assert.deepStrictEqual({
			resolveThreadCalls: mockFetcher.resolveThreadCalls,
			getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
			threads: model.reviewThreads.get(),
		}, {
			resolveThreadCalls: [{ threadId: 'thread-100' }],
			getReviewThreadsCalls: 1,
			threads: [],
		});
	});

	test('resolveThread refreshes after an in-progress refresh completes', async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts')];
		mockFetcher.getReviewThreadsGate = new DeferredPromise<void>();

		const inProgressRefresh = model.refresh();
		mockFetcher.nextThreads = [];
		const resolveThread = model.resolveThread('thread-100');

		await mockFetcher.getReviewThreadsGate.complete(undefined);
		await inProgressRefresh;
		await resolveThread;

		assert.deepStrictEqual({
			resolveThreadCalls: mockFetcher.resolveThreadCalls,
			threads: model.reviewThreads.get().map(thread => thread.id),
			getReviewThreadsCalls: mockFetcher.getReviewThreadsCalls,
		}, {
			resolveThreadCalls: [{ threadId: 'thread-100' }],
			threads: [],
			getReviewThreadsCalls: 2,
		});
	});

	test('polling can be started and stopped', () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		const polling = model.startPolling(60_000);
		polling.dispose();
		polling.dispose();
	});

	test('polling stops when the last client stops polling', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const model = store.add(new GitHubPullRequestReviewThreadsModel('owner', 'repo', 1, mockFetcher as unknown as GitHubPRFetcher, logService));
		mockFetcher.nextThreads = [makeThread('thread-100', 'src/a.ts')];
		mockFetcher.getReviewThreadsGate = new DeferredPromise<void>();

		const firstPolling = model.startPolling(10);
		const secondPolling = model.startPolling(1_000);
		firstPolling.dispose();

		await timeout(15);
		assert.strictEqual(mockFetcher.getReviewThreadsCalls, 1);

		await mockFetcher.getReviewThreadsGate.complete(undefined);
		await timeout(0);
		await timeout(90_000);
		assert.strictEqual(mockFetcher.getReviewThreadsCalls, 2);

		secondPolling.dispose();
		await timeout(90_000);

		assert.strictEqual(mockFetcher.getReviewThreadsCalls, 2);
	}));
});

suite('GitHubPullRequestCIModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let mockFetcher: MockCIFetcher;
	let collection: TestCIReferenceCollection;
	let storageService: TestStorageService;
	const logService = new NullLogService();

	function acquireModel(owner: string = 'owner', repo: string = 'repo', prNumber: number = 1, headSha: string = 'abc'): GitHubPullRequestCIModel {
		const ref = collection.acquire(`${owner}/${repo}/${prNumber}/${headSha}`, owner, repo, prNumber, headSha);
		store.add(ref);
		return ref.object;
	}

	setup(() => {
		mockFetcher = new MockCIFetcher();
		storageService = store.add(new TestStorageService());
		collection = new TestCIReferenceCollection(mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService);
	});

	test('foreground CI refresh upgrades a poll and ignores its late response', async () => {
		const model = acquireModel();
		const gate = new DeferredPromise<void>();
		mockFetcher.nextChecks = [{
			id: 1, name: 'Build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Failure,
			startedAt: undefined, completedAt: undefined, detailsUrl: undefined,
		}];
		mockFetcher.getCheckRunsGate = gate;
		const background = model.refresh(false, { priority: 'background' });
		mockFetcher.getCheckRunsGate = undefined;
		mockFetcher.nextChecks = [];
		const foreground = model.refresh();
		const joined = model.refresh(false, { priority: 'visible' });
		await foreground;
		await gate.complete();
		await background;
		assert.deepStrictEqual({ shared: joined === foreground, checks: model.checks.get(), priorities: mockFetcher.priorities }, {
			shared: true, checks: [], priorities: ['background', 'interactive'],
		});
	});

	test('polls only once GitHub\'s rate limits let it, without logging refusals as errors', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		assert.deepStrictEqual(await readsWhileRefused(() => {
			const account = createSwitchableClient(store.add(new Emitter<void>()));
			const fetcher = new class extends MockCIFetcher {
				override readonly client = account.client;
			}();
			const log = new RecordingLogService();
			const model = store.add(new TestCIReferenceCollection(fetcher as unknown as GitHubPRCIFetcher, log, storageService).acquire('owner/repo/1/abc', 'owner', 'repo', 1, 'abc')).object;
			return {
				intervalMs: 60_000, log,
				refresh: () => model.refresh(false, { priority: 'background' }),
				startPolling: intervalMs => model.startPolling(intervalMs),
				reads: () => fetcher.getCheckRunsCalls,
				refuse: refusing => fetcher.refusal = refusing ? new GitHubRequestRateLimitError(rateLimitWait) : undefined,
				changeAccount: account.change,
			};
		}), readsOfAModelThatWaitsOutRefusals);
	}));

	test('periodic CI refreshes use background priority', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const model = acquireModel();
		await model.refresh(false, { priority: 'visible' });
		store.add(model.startPolling(10));
		await timeout(15);
		assert.deepStrictEqual(mockFetcher.priorities, ['visible', 'background']);
	}));

	test('initial state is loading', () => {
		const model = acquireModel();
		assert.deepStrictEqual({ checks: model.checks.get(), status: model.overallStatus.get() }, { checks: [], status: GitHubCIOverallStatus.Loading });
	});

	test('acquiring with the same key returns the same model', () => {
		const first = acquireModel();
		const second = acquireModel();
		assert.strictEqual(first, second);
	});

	test('fixRequested is remembered per PR head commit', () => {
		const model = acquireModel('owner', 'repo', 1, 'sha-1');
		assert.strictEqual(model.fixRequested.get(), false);

		model.markFixRequested();
		assert.strictEqual(model.fixRequested.get(), true);

		// A brand-new model instance for the same PR head commit reloads the
		// remembered fix from storage (construct directly to bypass the
		// reference collection's instance cache).
		const reloadedSameCommit = store.add(new GitHubPullRequestCIModel('owner', 'repo', 1, 'sha-1', mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService, checksSource()));
		assert.strictEqual(reloadedSameCommit.fixRequested.get(), true);

		// A new commit on the same PR: the fix should no longer be remembered.
		const newCommit = store.add(new GitHubPullRequestCIModel('owner', 'repo', 1, 'sha-2', mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService, checksSource()));
		assert.strictEqual(newCommit.fixRequested.get(), false);
	});

	test('refresh populates the check runs, whose state stays loading until it is known which of them count', async () => {
		const model = acquireModel();
		mockFetcher.nextChecks = [
			{ id: 1, name: 'build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Success, startedAt: undefined, completedAt: undefined, detailsUrl: undefined },
			{ id: 2, name: 'test', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Failure, startedAt: undefined, completedAt: undefined, detailsUrl: undefined },
		];

		await model.refresh();
		assert.deepStrictEqual({ checks: model.checks.get().length, status: model.overallStatus.get() }, { checks: 2, status: GitHubCIOverallStatus.Loading });
	});

	test('counts only required checks and the checks an unreported required check waits for, once they are known', async () => {
		const pullRequestChecks = observableValue<PullRequestChecks | undefined>('pullRequestChecks', undefined);
		const requiredRefreshes: boolean[] = [];
		const model = store.add(new GitHubPullRequestCIModel('owner', 'repo', 1, 'abc', mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService, checksSource(pullRequestChecks, requiredRefreshes)));
		const ciCheck = (id: number, name: string, conclusion: GitHubCheckConclusion): IGitHubCICheck => ({ id, name, status: GitHubCheckStatus.Completed, conclusion, startedAt: undefined, completedAt: undefined, detailsUrl: undefined });
		mockFetcher.nextChecks = [ciCheck(1, 'Compile', GitHubCheckConclusion.Failure), ciCheck(2, 'Optional', GitHubCheckConclusion.Failure), ciCheck(3, 'license/cla', GitHubCheckConclusion.Success)];
		await model.refresh();
		await timeout(0);
		const summarize = () => {
			const required = model.requiredChecks.get();
			return { status: model.overallStatus.get(), failed: required?.failed.map(check => check.name), counted: required?.checks.map(check => check.name) };
		};
		const loading = summarize();
		const checks = (headSha: string, gate: PullRequestCheck[]): PullRequestChecks => ({
			headSha, requirednessComplete: true, requiredContexts: ['PR Gate', 'license/cla'], expectedSuites: [], expectedSuitesComplete: true,
			checks: [
				{ id: '1', type: 'checkRun', name: 'Compile', status: 'COMPLETED', conclusion: 'FAILURE', required: false, ...(gate.length ? {} : { requiredBy: ['PR Gate'] }) },
				{ id: '2', type: 'checkRun', name: 'Optional', status: 'COMPLETED', conclusion: 'FAILURE', required: false },
				{ id: '3', type: 'checkRun', name: 'license/cla', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
				...gate,
			],
		});
		pullRequestChecks.set(checks('abc', []), undefined);
		const gateNotReported = summarize();
		pullRequestChecks.set(checks('abc', [{ id: '4', type: 'checkRun', name: 'PR Gate', status: 'COMPLETED', conclusion: 'SUCCESS', required: true }]), undefined);
		const gatePassed = summarize();
		pullRequestChecks.set(checks('newer-head', []), undefined);
		const otherHead = summarize();
		await model.refresh(true);

		assert.deepStrictEqual({ loading, gateNotReported, gatePassed, otherHead, requiredRefreshes }, {
			// The failed check runs alone tell nothing until it is known which checks count.
			loading: { status: GitHubCIOverallStatus.Loading, failed: undefined, counted: undefined },
			gateNotReported: { status: GitHubCIOverallStatus.Failure, failed: ['Compile'], counted: ['Compile', 'license/cla'] },
			gatePassed: { status: GitHubCIOverallStatus.Success, failed: [], counted: ['license/cla', 'PR Gate'] },
			otherHead: { status: GitHubCIOverallStatus.Loading, failed: undefined, counted: undefined },
			requiredRefreshes: [false, true],
		});
	});

	test('fails on a cancelled check run or a failed commit status, which Fix Checks then repairs', async () => {
		const model = store.add(new GitHubPullRequestCIModel('owner', 'repo', 1, 'abc', mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService, checksSource(constObservable<PullRequestChecks>({
			headSha: 'abc', requirednessComplete: true, requiredContexts: ['Build', 'license/cla'], expectedSuites: [], expectedSuitesComplete: true,
			checks: [
				{ id: '1', type: 'checkRun', name: 'Build', status: 'COMPLETED', conclusion: 'CANCELLED', required: true },
				{ id: 'SC_1', type: 'statusContext', name: 'license/cla', status: 'FAILURE', required: true },
			],
		}))));
		await model.refresh();
		await timeout(0);

		assert.deepStrictEqual({ status: model.overallStatus.get(), failed: model.requiredChecks.get()?.failed.map(check => check.name) }, {
			status: GitHubCIOverallStatus.Failure,
			failed: ['Build', 'license/cla'],
		});
	});

	test('rereads which checks count when the reported checks change', async () => {
		const requiredRefreshes: boolean[] = [];
		const model = store.add(new GitHubPullRequestCIModel('owner', 'repo', 1, 'abc', mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService, checksSource(undefined, requiredRefreshes)));
		const ciCheck = (id: number, status: GitHubCheckStatus, conclusion: GitHubCheckConclusion | undefined): IGitHubCICheck => ({ id, name: 'Compile', status, conclusion, startedAt: undefined, completedAt: undefined, detailsUrl: undefined });
		mockFetcher.nextChecks = [ciCheck(1, GitHubCheckStatus.Completed, GitHubCheckConclusion.Failure)];
		await model.refresh();
		await timeout(0);
		await model.refresh(false, { priority: 'background' });
		const unchanged = [...requiredRefreshes];
		mockFetcher.nextChecks = [ciCheck(2, GitHubCheckStatus.InProgress, undefined)];
		await model.refresh(false, { priority: 'background' });

		assert.deepStrictEqual({ unchanged, rerun: requiredRefreshes }, { unchanged: [false], rerun: [false, false] });
	});

	test('subscribes again on the next refresh when reading which checks count failed', async () => {
		const pullRequestChecks: PullRequestChecks = {
			headSha: 'abc', requirednessComplete: true, requiredContexts: ['Build'], expectedSuites: [], expectedSuitesComplete: true,
			checks: [{ id: '1', type: 'checkRun', name: 'Build', status: 'COMPLETED', conclusion: 'FAILURE', required: true }],
		};
		let subscriptions = 0;
		const source: IPullRequestChecksSource = {
			subscribe: async () => {
				if (subscriptions++ === 0) {
					throw new Error('offline');
				}
				return { checks: constObservable(pullRequestChecks), refresh: async () => { }, dispose: () => { } };
			},
		};
		const model = store.add(new GitHubPullRequestCIModel('owner', 'repo', 1, 'abc', mockFetcher as unknown as GitHubPRCIFetcher, logService, storageService, source));
		await model.refresh();
		await timeout(0);
		const afterFailure = model.overallStatus.get();
		await model.refresh(false, { priority: 'background' });
		await timeout(0);

		assert.deepStrictEqual({ afterFailure, afterRetry: model.overallStatus.get(), subscriptions }, {
			afterFailure: GitHubCIOverallStatus.Loading,
			afterRetry: GitHubCIOverallStatus.Failure,
			subscriptions: 2,
		});
	});

	test('refresh shares an in-progress request', async () => {
		const model = acquireModel();
		mockFetcher.nextChecks = [
			{ id: 1, name: 'build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Success, startedAt: undefined, completedAt: undefined, detailsUrl: undefined },
		];
		mockFetcher.getCheckRunsGate = new DeferredPromise<void>();

		const firstRefresh = model.refresh();
		const secondRefresh = model.refresh();

		try {
			assert.deepStrictEqual({
				samePromise: firstRefresh === secondRefresh,
				getCheckRunsCalls: mockFetcher.getCheckRunsCalls,
			}, {
				samePromise: true,
				getCheckRunsCalls: 1,
			});
		} finally {
			await mockFetcher.getCheckRunsGate.complete(undefined);
		}

		await firstRefresh;
		assert.deepStrictEqual({
			checks: model.checks.get().map(check => check.id),
			getCheckRunsCalls: mockFetcher.getCheckRunsCalls,
		}, {
			checks: [1],
			getCheckRunsCalls: 1,
		});
	});

	test('getCheckRunAnnotations delegates to fetcher', async () => {
		const model = acquireModel();
		const result = await model.getCheckRunAnnotations(1);
		assert.strictEqual(result, 'mock annotations');
	});

	test('rerunFailedCheck refreshes after an in-progress refresh completes', async () => {
		const model = acquireModel();
		mockFetcher.nextChecks = [
			{ id: 1, name: 'build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Failure, startedAt: undefined, completedAt: undefined, detailsUrl: 'https://github.com/owner/repo/actions/runs/12345/job/67890' },
		];
		mockFetcher.getCheckRunsGate = new DeferredPromise<void>();

		const inProgressRefresh = model.refresh(false, { priority: 'background' });
		mockFetcher.nextChecks = [
			{ id: 1, name: 'build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Success, startedAt: undefined, completedAt: undefined, detailsUrl: 'https://github.com/owner/repo/actions/runs/12345/job/67890' },
		];
		const rerun = model.rerunFailedCheck({ id: 1, name: 'build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Failure, startedAt: undefined, completedAt: undefined, detailsUrl: 'https://github.com/owner/repo/actions/runs/12345/job/67890' });

		await mockFetcher.getCheckRunsGate.complete(undefined);
		await inProgressRefresh;
		await rerun;

		assert.deepStrictEqual({
			checks: model.checks.get().map(check => check.conclusion),
			getCheckRunsCalls: mockFetcher.getCheckRunsCalls,
			priorities: mockFetcher.priorities,
		}, {
			checks: [GitHubCheckConclusion.Success],
			getCheckRunsCalls: 3,
			priorities: ['background', 'interactive', 'interactive'],
		});
	});

	test('background polling joins a forced foreground refresh', async () => {
		const model = acquireModel();
		mockFetcher.getCheckRunsGate = new DeferredPromise<void>();
		const forced = model.refresh(true);
		const poll = model.refresh(false, { priority: 'background' });
		await mockFetcher.getCheckRunsGate.complete();
		await Promise.all([forced, poll]);
		assert.deepStrictEqual({ shared: forced === poll, priorities: mockFetcher.priorities }, {
			shared: true,
			priorities: ['interactive'],
		});
	});

	test('polling stops when the last client stops polling', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const model = acquireModel();
		mockFetcher.nextChecks = [
			{ id: 1, name: 'build', status: GitHubCheckStatus.Completed, conclusion: GitHubCheckConclusion.Success, startedAt: undefined, completedAt: undefined, detailsUrl: undefined },
		];
		mockFetcher.getCheckRunsGate = new DeferredPromise<void>();

		const firstPolling = model.startPolling(10);
		const secondPolling = model.startPolling(1_000);
		firstPolling.dispose();

		await timeout(15);
		assert.strictEqual(mockFetcher.getCheckRunsCalls, 1);

		await mockFetcher.getCheckRunsGate.complete(undefined);
		await timeout(0);
		await timeout(90_000);
		assert.strictEqual(mockFetcher.getCheckRunsCalls, 2);

		secondPolling.dispose();
		await timeout(90_000);

		assert.strictEqual(mockFetcher.getCheckRunsCalls, 2);
	}));
});

suite('GitHubIssueModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const logService = new NullLogService();

	class MockGitHubApiClient extends mock<GitHubApiClient>() {
		constructor(override readonly onDidChange = Event.None) { super(); }
		currentGeneration = 0;
		override get generation() { return this.currentGeneration; }
		calls = 0;
		readonly responses: Issue[] = [];
		readonly priorities: RequestPriority[] = [];
		gate: DeferredPromise<void> | undefined;
		/** Fails issue reads, as GitHub's rate limits do. */
		refusal: Error | undefined;
		private previous: Issue | undefined;

		override async withClient<T>(task: (client: IGitHubAccountClient, cancellationToken: CancellationToken) => Promise<T>): Promise<T> {
			const issues = upcastPartial<IGitHubAccountClient['issues']>({
				get: async (_repository, _number, _signal, options) => {
					this.calls++;
					this.priorities.push(options?.priority ?? 'interactive');
					if (this.refusal) {
						throw this.refusal;
					}
					this.previous = this.responses.shift() ?? this.previous;
					assert.ok(this.previous);
					const response = this.previous;
					await this.gate?.p;
					return response;
				},
			});
			return task(upcastPartial<IGitHubAccountClient>({ issues }), CancellationToken.None);
		}
	}

	function issueResponse(state: 'open' | 'closed', title: string) {
		return upcastPartial<Issue>({
			number: 7,
			title,
			body: 'body',
			state,
			state_reason: state === 'closed' ? 'completed' : null,
			user: null,
			created_at: '2026-01-01T00:00:00Z',
			updated_at: '2026-01-02T00:00:00Z',
			closed_at: null,
		});
	}

	function createCollection(client: MockGitHubApiClient) {
		return store.add(new GitHubIssueModelReferenceCollection(client, logService));
	}

	test('foreground issue refresh upgrades background work without publishing its late response', async () => {
		const client = new MockGitHubApiClient();
		client.responses.push(issueResponse('open', 'Older'), issueResponse('closed', 'Foreground'));
		const model = store.add(createCollection(client).acquire('owner/repo/issues/7', 'owner', 'repo', 7)).object;
		const gate = client.gate = new DeferredPromise<void>();
		const background = model.refresh({ priority: 'background' });
		client.gate = undefined;
		const foreground = model.refresh();
		const joined = model.refresh({ priority: 'visible' });
		await foreground;
		await gate.complete();
		await background;
		assert.deepStrictEqual({ shared: joined === foreground, title: model.issue.get()?.title, priorities: client.priorities }, {
			shared: true, title: 'Foreground', priorities: ['background', 'interactive'],
		});
	});

	test('polls only once GitHub\'s rate limits let it, without logging refusals as errors', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		assert.deepStrictEqual(await readsWhileRefused(() => {
			const accountChanged = store.add(new Emitter<void>());
			const client = new MockGitHubApiClient(accountChanged.event);
			client.responses.push(issueResponse('open', 'Issue'));
			const log = new RecordingLogService();
			const model = store.add(store.add(new GitHubIssueModelReferenceCollection(client, log)).acquire('owner/repo/issues/7', 'owner', 'repo', 7)).object;
			return {
				intervalMs: 900_000, log,
				refresh: () => model.refresh({ priority: 'background' }),
				startPolling: intervalMs => model.startPolling(intervalMs),
				reads: () => client.calls,
				refuse: refusing => client.refusal = refusing ? new GitHubRequestRateLimitError(rateLimitWait) : undefined,
				changeAccount: () => {
					client.currentGeneration++;
					accountChanged.fire();
				},
			};
		}), readsOfAModelThatWaitsOutRefusals);
	}));

	test('periodic issue refreshes use background priority', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const client = new MockGitHubApiClient();
		client.responses.push(issueResponse('open', 'Issue'));
		const model = store.add(createCollection(client).acquire('owner/repo/issues/7', 'owner', 'repo', 7)).object;
		await model.refresh({ priority: 'visible' });
		store.add(model.startPolling(10));
		await timeout(10);
		assert.deepStrictEqual(client.priorities, ['visible', 'background']);
	}));

	test('revalidates after the freshness interval and preserves unchanged display data', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const client = new MockGitHubApiClient();
		client.responses.push(issueResponse('open', 'Original'));
		const collection = createCollection(client);
		const reference = store.add(collection.acquire('owner/repo/issues/7', 'owner', 'repo', 7));

		await reference.object.refresh();
		await timeout(MIN_REFRESH_INTERVAL_MS);
		await reference.object.refresh();

		assert.deepStrictEqual({
			calls: client.calls,
			title: reference.object.issue.get()?.title,
		}, {
			calls: 2,
			title: 'Original',
		});
	}));

	test('on-demand refreshes inside the debounce window collapse into one request', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const client = new MockGitHubApiClient();
		client.responses.push(issueResponse('open', 'Original'));
		const collection = createCollection(client);
		const reference = store.add(collection.acquire('owner/repo/issues/7', 'owner', 'repo', 7));

		await reference.object.refresh();
		await timeout(MIN_REFRESH_INTERVAL_MS - 1);
		await reference.object.refresh();

		assert.strictEqual(client.calls, 1);
	}));

	test('a re-created model starts from the previous display state and freshness', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const client = new MockGitHubApiClient();
		client.responses.push(issueResponse('open', 'Original'));
		client.responses.push(issueResponse('closed', 'Original'));
		const collection = createCollection(client);

		const first = collection.acquire('owner/repo/issues/7', 'owner', 'repo', 7);
		await first.object.refresh();
		first.dispose();

		const second = store.add(collection.acquire('owner/repo/issues/7', 'owner', 'repo', 7));
		const restoredState = second.object.issue.get()?.state;
		await timeout(MIN_REFRESH_INTERVAL_MS);
		await second.object.refresh();

		assert.deepStrictEqual({
			restoredState,
			calls: client.calls,
			state: second.object.issue.get()?.state,
		}, {
			restoredState: GitHubIssueState.Open,
			calls: 2,
			state: GitHubIssueState.Closed,
		});
	}));

	test('account changes discard cached issue snapshots', async () => {
		const changed = store.add(new Emitter<void>());
		const client = new MockGitHubApiClient(changed.event);
		client.responses.push(issueResponse('open', 'Previous account'));
		const collection = createCollection(client);
		const first = collection.acquire('owner/repo/issues/7', 'owner', 'repo', 7);
		await first.object.refresh();
		first.dispose();
		changed.fire();
		const next = store.add(collection.acquire('owner/repo/issues/7', 'owner', 'repo', 7));
		assert.strictEqual(next.object.issue.get(), undefined);
	});
});

suite('parseWorkflowRunId', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('extracts run ID from GitHub Actions URL', () => {
		assert.strictEqual(
			parseWorkflowRunId('https://github.com/microsoft/vscode/actions/runs/12345/job/67890'),
			12345,
		);
	});

	test('extracts run ID from URL without job segment', () => {
		assert.strictEqual(
			parseWorkflowRunId('https://github.com/owner/repo/actions/runs/99999'),
			99999,
		);
	});

	test('returns undefined for non-Actions URL', () => {
		assert.strictEqual(parseWorkflowRunId('https://example.com/check/1'), undefined);
	});

	test('returns undefined for undefined input', () => {
		assert.strictEqual(parseWorkflowRunId(undefined), undefined);
	});
});


//#region Test Helpers

class TestCIReferenceCollection extends GitHubPullRequestCIModelReferenceCollection {
	constructor(
		private readonly _testFetcher: GitHubPRCIFetcher,
		logService: ILogService,
		private readonly _testStorageService: IStorageService,
	) {
		// The base constructor instantiates a fetcher from the apiClient; pass a
		// dummy because we override createReferencedObject below to inject the
		// test fetcher instead.
		super(undefined as never, checksSource(), logService, _testStorageService);
	}

	protected override createReferencedObject(_key: string, owner: string, repo: string, prNumber: number, headSha: string): GitHubPullRequestCIModel {
		return new GitHubPullRequestCIModel(owner, repo, prNumber, headSha, this._testFetcher, new NullLogService(), this._testStorageService, checksSource());
	}
}

/** A source of the shared checks of a pull request, which reads none unless given some, recording each refresh. */
function checksSource(checks: IObservable<PullRequestChecks | undefined> = constObservable(undefined), refreshes: boolean[] = []): IPullRequestChecksSource {
	return {
		subscribe: async () => ({ checks, refresh: async authoritative => { refreshes.push(authoritative); }, dispose: () => { } }),
	};
}

function makePR(): IGitHubPullRequest {
	return {
		number: 1,
		title: 'Test PR',
		body: 'Test body',
		state: GitHubPullRequestState.Open,
		author: { login: 'author', avatarUrl: '' },
		headRef: 'feature',
		headSha: 'abc123',
		baseRef: 'main',
		baseSha: 'base123',
		isDraft: false,
		createdAt: '2024-01-01T00:00:00Z',
		updatedAt: '2024-01-02T00:00:00Z',
		mergedAt: undefined,
		mergeable: true,
		mergeableState: 'clean',
	};
}

function makeThread(id: string, path: string): IGitHubPullRequestReviewThread {
	return {
		id,
		isResolved: false,
		path,
		startLine: undefined,
		line: 10,
		comments: [makeComment(100, `Comment on ${path}`, id)],
	};
}

function makeComment(id: number, body: string, threadId: string = String(id)): IGitHubPRComment {
	return {
		id,
		body,
		author: { login: 'reviewer', avatarUrl: '' },
		createdAt: '2024-01-01T00:00:00Z',
		updatedAt: '2024-01-01T00:00:00Z',
		path: undefined,
		line: undefined,
		threadId,
		inReplyToId: undefined,
	};
}

//#endregion

suite('getStaggeredPollDelay', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('spreads the polls of many pull requests over half an interval', () => {
		const delays = Array.from({ length: 100 }, (_, i) => getStaggeredPollDelay(`microsoft/vscode#${346000 + i}`, 60_000));
		const secondsWithPolls = new Set(delays.map(delay => Math.floor((delay - 60_000) / 1000)));
		assert.deepStrictEqual({
			inRange: delays.every(delay => delay >= 60_000 && delay < 90_000),
			stable: getStaggeredPollDelay('microsoft/vscode#346000', 60_000) === delays[0],
			spread: secondsWithPolls.size >= 20,
		}, { inRange: true, stable: true, spread: true });
	});

	test('waits at least a rate-limit wait, keeping the same offset', () => {
		const key = 'microsoft/vscode#346000';
		const offset = getStaggeredPollDelay(key, 60_000) - 60_000;
		assert.deepStrictEqual({
			shorterWait: getStaggeredPollDelay(key, 60_000, 30_000),
			longerWait: getStaggeredPollDelay(key, 60_000, 600_000),
		}, { shorterWait: 60_000 + offset, longerWait: 600_000 + offset });
	});
});

suite('GitHubPullRequestModel polling capacity', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Mimics the shared request queue: it rejects requests while too many are retained. */
	class CapacityLimitedFetcher extends MockPRFetcher {
		inFlight = 0;
		rejected = 0;

		private async _request<T>(result: T): Promise<T> {
			if (this.inFlight >= 56) {
				this.rejected++;
				throw new RequestError('Request capacity exceeded', 'overloaded');
			}
			this.inFlight++;
			try {
				await timeout(100);
			} finally {
				this.inFlight--;
			}
			return result;
		}

		override async getPullRequest(): Promise<IGitHubPullRequest> {
			return this._request(makePR());
		}

		override async getReviews(): Promise<readonly IGitHubPullRequestReview[]> {
			return this._request([]);
		}
	}

	test('keeps the offset when polling again', () => runWithFakedTimers<void>({ useFakeTimers: true }, async () => {
		const mockFetcher = new MockPRFetcher();
		mockFetcher.nextPR = makePR();
		mockFetcher.nextReviews = [];
		const model = store.add(new GitHubPullRequestModel('microsoft', 'vscode', 346010, mockFetcher as unknown as GitHubPRFetcher, new NullLogService(), new PullRequestIconCache(store.add(new TestStorageService()))));
		const delay = getStaggeredPollDelay('microsoft/vscode#346010', 60_000);
		const polling = model.startPolling();

		await timeout(delay + 1);
		const afterFirstPoll = mockFetcher.getPullRequestCalls;
		await timeout(60_000);
		const beforeSecondPoll = mockFetcher.getPullRequestCalls;
		await timeout(delay);
		const afterSecondPoll = mockFetcher.getPullRequestCalls;
		polling.dispose();

		assert.deepStrictEqual({ delayAbovePlainInterval: delay > 60_500, afterFirstPoll, beforeSecondPoll, afterSecondPoll }, { delayAbovePlainInterval: true, afterFirstPoll: 1, beforeSecondPoll: 1, afterSecondPoll: 2 });
	}));

	test('polling many pull requests does not exceed the request capacity', () => runWithFakedTimers<void>({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const fetcher = new CapacityLimitedFetcher();
		const iconCache = new PullRequestIconCache(store.add(new TestStorageService()));
		const polling: IDisposable[] = [];
		for (let i = 0; i < 100; i++) {
			const model = store.add(new GitHubPullRequestModel('microsoft', 'vscode', 346000 + i, fetcher, new NullLogService(), iconCache));
			polling.push(model.startPolling(60_000));
		}
		await timeout(180_000);
		polling.forEach(p => p.dispose());
		await timeout(1_000);
		assert.strictEqual(fetcher.rejected, 0);
	}));
});
