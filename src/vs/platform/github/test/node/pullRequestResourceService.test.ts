/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { GitHubCredential, GitHubCredentialInvalidation, IGitHubCredentials } from '../../common/githubCredentialService.js';
import { PullRequestCore, PullRequestFragment, PullRequestRef, PullRequestSubscriptionOptions } from '../../common/githubPullRequestService.js';
import { GitHubRequestError } from '../../common/githubTransport.js';
import { GitHubRequestRateLimitError } from '../../common/githubTypes.js';
import { IGitHubPollingQuota } from '../../common/githubRateLimitCoordinator.js';
import { IPullRequestQuery, PullRequestFragmentResult } from '../../common/pullRequestQueryService.js';
import { PullRequestPollingPolicy, PullRequestResourceService } from '../../common/pullRequestResourceService.js';
import { FakeScheduler } from './fakeScheduler.js';


const account = { host: 'github.example.test', accountId: '101' };
const ref: PullRequestRef = { ...account, owner: 'old-owner', repo: 'old-repo', number: 7 };

const policy: PullRequestPollingPolicy = {
	dormantGrace: 20,
	fragmentBodyGrace: 5,
	maximumDormantEntries: 2,
	coreVisible: 1_000,
	coreBackground: 2_000,
	conversationVisible: 10,
	conversationBackground: 100,
	checksPendingVisible: 5,
	checksPendingBackground: 50,
	checksBackstop: 500,
	mergeabilityVisible: 20,
	mergeabilityBackground: 200,
	mergeQueueVisible: 15,
	mergeQueueBackground: 150,
	failureBackoff: { immediateRetries: 0, base: 5, maximum: 20, jitter: 0 },
	jitter: 0,
};

function core(headSha: string, repositoryNameWithOwner = 'new-owner/new-repo'): PullRequestCore {
	return {
		id: 'PR_7',
		repositoryId: 'R_1',
		repositoryNameWithOwner,
		number: 7,
		title: 'PR',
		url: 'https://github.example.test/new-owner/new-repo/pull/7',
		state: 'open',
		draft: false,
		headSha,
		headRef: 'feature',
		baseSha: 'base',
		baseRef: 'main',
	};
}

interface IQueryCall {
	readonly fragment: PullRequestFragment;
	readonly ref: PullRequestRef;
	readonly options: PullRequestSubscriptionOptions;
	readonly cancellationToken: CancellationToken;
}

class TestPullRequestQueryService implements IPullRequestQuery {

	readonly calls: IQueryCall[] = [];
	readonly promotions: { readonly cancellationToken: CancellationToken; readonly priority: PullRequestSubscriptionOptions['priority'] }[] = [];
	readonly handlers = new Map<PullRequestFragment, (call: IQueryCall) => Promise<PullRequestFragmentResult> | PullRequestFragmentResult>();
	headSha = 'head-1';

	promote(cancellationToken: CancellationToken, priority: PullRequestSubscriptionOptions['priority']): void {
		this.promotions.push({ cancellationToken, priority });
	}

	async fetch(
		fragment: PullRequestFragment,
		requestRef: PullRequestRef,
		_core: PullRequestCore | undefined,
		options: PullRequestSubscriptionOptions,
		_credential: GitHubCredential,
		cancellationToken: CancellationToken,
	): Promise<PullRequestFragmentResult> {
		const call = { fragment, ref: requestRef, options: { ...options }, cancellationToken };
		this.calls.push(call);
		const handler = this.handlers.get(fragment);
		if (handler) {
			return handler(call);
		}
		switch (fragment) {
			case 'core': return { fragment, value: core(this.headSha), complete: true };
			case 'topLevelComments': return { fragment, value: [{ id: 'C1', body: options.conversation?.includeBodies ? 'body' : undefined }], complete: true };
			case 'submittedReviews': return { fragment, value: [], complete: true };
			case 'reviewThreads': return { fragment, value: [], complete: true, headSha: this.headSha };
			case 'checks': return {
				fragment,
				value: {
					headSha: this.headSha,
					requirednessComplete: true,
					expectedSuites: [],
					expectedSuitesComplete: true,
					checks: [{ id: 'check', type: 'checkRun', name: 'CI', status: 'IN_PROGRESS', required: true }],
				},
				complete: true,
				headSha: this.headSha,
			};
			case 'mergeability': return {
				fragment,
				value: {
					headSha: this.headSha,
					baseSha: 'base',
					mergeable: 'MERGEABLE',
					viewerCanUpdate: true,
					viewerCanMerge: true,
					viewerCanEnableAutoMerge: true,
					allowedMergeMethods: ['SQUASH'],
					autoMergeEnabled: false,
					mergeQueueRequired: false,
					queueRequirementKnown: true,
				},
				complete: true,
				headSha: this.headSha,
			};
		}
	}
}

class TestGitHubCredentialService implements IGitHubCredentials {

	private readonly _onDidInvalidate = new Emitter<GitHubCredentialInvalidation>();
	readonly onDidInvalidate = this._onDidInvalidate.event;
	private readonly _controller = new CancellationTokenSource();
	readonly credential: GitHubCredential = { account, token: 'token', generation: 1, cancellationToken: this._controller.token };

	async getCredential(cancellationToken: CancellationToken): Promise<GitHubCredential> {
		if (cancellationToken.isCancellationRequested) {
			throw new CancellationError();
		}
		return this.credential;
	}

	handleRequestError(): void { }

	invalidate(reason: GitHubCredentialInvalidation['reason']): void {
		this._controller.cancel();
		this._onDidInvalidate.fire({ credential: this.credential, reason });
	}

	reauthorize(): void {
		this._onDidInvalidate.fire({ credential: this.credential, reason: 'reauthorization' });
	}

	dispose(): void {
		this._onDidInvalidate.dispose();
	}
}

suite('PullRequestResourceService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(quota?: IGitHubPollingQuota): {
		readonly clock: FakeScheduler;
		readonly credentials: TestGitHubCredentialService;
		readonly queries: TestPullRequestQueryService;
		readonly service: PullRequestResourceService;
	} {
		const clock = new FakeScheduler({ now: 0 });
		const credentials = disposables.add(new TestGitHubCredentialService());
		const queries = new TestPullRequestQueryService();
		const service = disposables.add(new PullRequestResourceService(clock, policy, credentials, queries, new NullLogService(), quota));
		return { clock, credentials, queries, service };
	}

	for (const phase of ['credentials', 'query'] as const) {
		test(`preserves interactive promotion while waiting for ${phase}`, async () => {
			const { credentials, queries, service } = setup();
			const credentialReady = new DeferredPromise<void>();
			const response = new DeferredPromise<PullRequestFragmentResult>();
			if (phase === 'credentials') {
				credentials.getCredential = async () => {
					await credentialReady.p;
					return credentials.credential;
				};
			}
			queries.handlers.set('core', () => response.p);
			const subscription = service.subscribePullRequest(ref, { priority: 'background', core: true });
			const pending = subscription.refresh('core');
			await timeout(0);
			subscription.update({ priority: 'interactive', core: true });
			credentialReady.complete();
			await timeout(0);
			const duringFetch = {
				calls: queries.calls.map(call => ({ fragment: call.fragment, priority: call.options.priority })),
				promotions: queries.promotions.map(promotion => ({
					priority: promotion.priority,
					matchesRequest: promotion.cancellationToken === queries.calls[0]?.cancellationToken,
				})),
			};
			response.complete({ fragment: 'core', value: core('head-1'), complete: true });
			await pending;
			subscription.dispose();
			assert.deepStrictEqual(duringFetch, {
				calls: [{ fragment: 'core', priority: phase === 'credentials' ? 'interactive' : 'background' }],
				promotions: phase === 'query' ? [{ priority: 'interactive', matchesRequest: true }] : [],
			});
		});
	}

	test('shares resources while keeping fragment priority and polling independent', async () => {
		const { clock, queries, service } = setup();
		const comments = service.subscribePullRequest(ref, {
			priority: 'visible',
			conversation: { topLevelComments: true, includeBodies: true },
		});
		await comments.refresh();
		queries.calls.length = 0;
		const checks = service.subscribePullRequest({ ...ref, owner: 'OLD-OWNER', repo: 'OLD-REPO' }, {
			priority: 'background',
			checks: { required: true },
		});

		assert.strictEqual(comments.resource, checks.resource);
		await checks.refresh('checks');
		assert.deepStrictEqual(queries.calls.map(call => call.fragment), ['checks']);
		queries.calls.length = 0;

		const canonical = service.subscribePullRequest({ ...ref, owner: 'new-owner', repo: 'new-repo' }, { priority: 'background' });
		assert.strictEqual(canonical.resource, comments.resource);
		assert.deepStrictEqual({
			snapshot: comments.resource.snapshot.get(),
		}, {
			snapshot: {
				ref: { ...ref, owner: 'new-owner', repo: 'new-repo' },
				generation: 2,
				headGeneration: 1,
				core: {
					value: core('head-1'),
					status: 'ready',
					complete: true,
					observedAt: new Date(0).toISOString(),
					attemptedAt: new Date(0).toISOString(),
				},
				topLevelComments: {
					value: [{ id: 'C1', body: 'body' }],
					status: 'ready',
					complete: true,
					observedAt: new Date(0).toISOString(),
					attemptedAt: new Date(0).toISOString(),
					headSha: undefined,
				},
				submittedReviews: { status: 'missing', complete: false },
				reviewThreads: { status: 'missing', complete: false },
				checks: {
					value: {
						headSha: 'head-1',
						requirednessComplete: true,
						expectedSuites: [],
						expectedSuitesComplete: true,
						checks: [{ id: 'check', type: 'checkRun', name: 'CI', status: 'IN_PROGRESS', required: true }],
					},
					status: 'ready',
					complete: true,
					observedAt: new Date(0).toISOString(),
					attemptedAt: new Date(0).toISOString(),
					headSha: 'head-1',
				},
				mergeability: { status: 'missing', complete: false },
			},
		});

		comments.update({
			priority: 'background',
			conversation: { topLevelComments: true, includeBodies: false },
		});
		queries.calls.length = 0;
		clock.advanceBy(10);
		await flushAsync();
		assert.deepStrictEqual(comments.resource.snapshot.get().topLevelComments.value, [{ id: 'C1' }]);
		assert.strictEqual(queries.calls.length, 0);

		checks.dispose();
		queries.calls.length = 0;
		clock.advanceBy(90);
		await flushAsync();
		assert.deepStrictEqual(queries.calls.map(call => call.fragment), ['topLevelComments']);

		comments.dispose();
		canonical.dispose();
		queries.calls.length = 0;
		clock.advanceBy(10_000);
		await flushAsync();
		assert.deepStrictEqual(queries.calls, []);
	});

	test('retains dormant identity briefly, then expires it', async () => {
		const { clock, service } = setup();
		const first = service.subscribePullRequest(ref, { priority: 'background' });
		await first.refresh('core');
		const resource = first.resource;
		first.dispose();

		clock.advanceBy(19);
		const resumed = service.subscribePullRequest(ref, { priority: 'background' });
		assert.strictEqual(resumed.resource, resource);
		resumed.dispose();

		clock.advanceBy(20);
		const replaced = service.subscribePullRequest(ref, { priority: 'background' });
		assert.notStrictEqual(replaced.resource, resource);
		replaced.dispose();
	});

	test('converges colliding canonical aliases onto shared state and scheduling', async () => {
		const { clock, queries, service } = setup();
		const canonical = service.subscribePullRequest({
			...ref,
			owner: 'new-owner',
			repo: 'new-repo',
		}, {
			priority: 'visible',
			conversation: { topLevelComments: true },
		});
		const renamed = service.subscribePullRequest(ref, {
			priority: 'background',
			checks: { required: true },
		});
		await renamed.refresh('checks');
		await canonical.refresh('topLevelComments');

		assert.deepStrictEqual({
			distinctResources: canonical.resource !== renamed.resource,
			sharedSnapshot: canonical.resource.snapshot.get() === renamed.resource.snapshot.get(),
			ref: renamed.resource.ref,
			generation: renamed.resource.snapshot.get().generation,
			fragments: queries.calls.map(call => call.fragment),
			comments: renamed.resource.snapshot.get().topLevelComments.value,
			checks: canonical.resource.snapshot.get().checks.value?.checks,
		}, {
			distinctResources: true,
			sharedSnapshot: true,
			ref: { ...ref, owner: 'new-owner', repo: 'new-repo' },
			generation: 2,
			fragments: ['core', 'checks', 'topLevelComments'],
			comments: [{ id: 'C1', body: undefined }],
			checks: [{ id: 'check', type: 'checkRun', name: 'CI', status: 'IN_PROGRESS', required: true }],
		});
		canonical.dispose();
		renamed.dispose();
		queries.calls.length = 0;
		clock.advanceBy(10_000);
		await flushAsync();
		assert.deepStrictEqual(queries.calls, []);
	});

	test('continues a full refresh on the canonical entry after merging', async () => {
		const { queries, service } = setup();
		let coreCall = 0;
		queries.handlers.set('core', () => ({
			fragment: 'core',
			value: core('head-1', coreCall++ === 0 ? 'old-owner/old-repo' : 'new-owner/new-repo'),
			complete: true,
		}));
		const renamed = service.subscribePullRequest(ref, {
			priority: 'visible',
			conversation: { topLevelComments: true },
		});
		await renamed.refresh();
		const canonical = service.subscribePullRequest({
			...ref,
			owner: 'new-owner',
			repo: 'new-repo',
		}, { priority: 'background' });
		queries.calls.length = 0;

		await renamed.refresh();

		assert.deepStrictEqual({
			distinctResources: canonical.resource !== renamed.resource,
			sharedSnapshot: canonical.resource.snapshot.get() === renamed.resource.snapshot.get(),
			calls: queries.calls.map(call => call.fragment),
			comments: canonical.resource.snapshot.get().topLevelComments,
		}, {
			distinctResources: true,
			sharedSnapshot: true,
			calls: ['core', 'topLevelComments'],
			comments: {
				value: [{ id: 'C1', body: undefined }],
				status: 'ready',
				complete: true,
				observedAt: new Date(0).toISOString(),
				attemptedAt: new Date(0).toISOString(),
				headSha: undefined,
			},
		});
		canonical.dispose();
		renamed.dispose();
	});

	test('detaches one cancelled refresh waiter without cancelling shared work', async () => {
		const { queries, service } = setup();
		const release = new DeferredPromise<void>();
		const started = new DeferredPromise<void>();
		queries.handlers.set('core', async call => {
			await started.complete();
			await release.p;
			assert.strictEqual(call.cancellationToken.isCancellationRequested, false);
			return { fragment: 'core', value: core('head-1'), complete: true };
		});
		const first = service.subscribePullRequest(ref, { priority: 'interactive' });
		const second = service.subscribePullRequest(ref, { priority: 'interactive' });
		const cancellation = disposables.add(new CancellationTokenSource());

		const cancelled = first.refresh('core', cancellation.token);
		const shared = second.refresh('core');
		await started.p;
		cancellation.cancel();
		await assert.rejects(() => cancelled);
		await release.complete();
		await shared;

		assert.deepStrictEqual({
			callCount: queries.calls.length,
			status: first.resource.snapshot.get().core.status,
		}, {
			callCount: 1,
			status: 'ready',
		});
		first.dispose();
		second.dispose();
	});

	test('authoritative refresh and typed invalidation supersede older work', async () => {
		const { clock, queries, service } = setup();
		const subscription = service.subscribePullRequest(ref, {
			priority: 'interactive',
			checks: { required: true },
		});
		await subscription.refresh('core');
		await subscription.refresh('checks');

		const authoritativeStarted = new DeferredPromise<void>();
		const releaseAuthoritativeOld = new DeferredPromise<void>();
		let authoritativeCall = 0;
		let authoritativeOldSignal: CancellationToken | undefined;
		queries.handlers.set('checks', async call => {
			authoritativeCall++;
			if (authoritativeCall === 1) {
				authoritativeOldSignal = call.cancellationToken;
				await authoritativeStarted.complete();
				await releaseAuthoritativeOld.p;
				return checksResult('old');
			}
			return checksResult('authoritative');
		});
		const oldRefresh = subscription.refresh('checks');
		await authoritativeStarted.p;
		const authoritative = subscription.refresh('checks', CancellationToken.None, { authoritative: true });
		await authoritative;
		await releaseAuthoritativeOld.complete();
		await oldRefresh;

		assert.deepStrictEqual({
			oldAborted: authoritativeOldSignal?.isCancellationRequested,
			checkId: subscription.resource.snapshot.get().checks.value?.checks[0]?.id,
			callCount: authoritativeCall,
		}, {
			oldAborted: true,
			checkId: 'authoritative',
			callCount: 2,
		});

		const invalidationStarted = new DeferredPromise<void>();
		const releaseInvalidationOld = new DeferredPromise<void>();
		let invalidationCall = 0;
		let invalidationOldSignal: CancellationToken | undefined;
		queries.handlers.set('checks', async call => {
			invalidationCall++;
			if (invalidationCall === 1) {
				invalidationOldSignal = call.cancellationToken;
				await invalidationStarted.complete();
				await releaseInvalidationOld.p;
				return checksResult('stale');
			}
			return checksResult('fresh');
		});
		const invalidatedRefresh = subscription.refresh('checks');
		await invalidationStarted.p;
		service.invalidatePullRequest(ref, ['checks']);
		assert.deepStrictEqual({
			oldAborted: invalidationOldSignal?.isCancellationRequested,
			status: subscription.resource.snapshot.get().checks.status,
			complete: subscription.resource.snapshot.get().checks.complete,
		}, {
			oldAborted: true,
			status: 'stale',
			complete: false,
		});
		clock.flushDue();
		await flushAsync();
		await releaseInvalidationOld.complete();
		await invalidatedRefresh;

		assert.deepStrictEqual({
			checkId: subscription.resource.snapshot.get().checks.value?.checks[0]?.id,
			callCount: invalidationCall,
		}, {
			checkId: 'fresh',
			callCount: 2,
		});

		subscription.update({ priority: 'background' });
		queries.calls.length = 0;
		service.invalidatePullRequest(ref, ['checks']);
		clock.flushDue();
		await flushAsync();
		assert.strictEqual(queries.calls.length, 0);
		subscription.dispose();
	});

	test('reauthorization retries only the fragments the credential failed', async () => {
		const { clock, credentials, queries, service } = setup();
		const subscription = service.subscribePullRequest(ref, { priority: 'interactive', core: true, checks: { required: true } });
		await subscription.refresh('core');
		queries.handlers.set('checks', () => { throw new GitHubRequestError('Resource protected by organization SAML enforcement.', 'authorization', 403); });
		await assert.rejects(subscription.refresh('checks'));
		queries.handlers.delete('checks');
		queries.calls.length = 0;

		credentials.reauthorize();
		clock.flushDue();
		await flushAsync();

		const snapshot = subscription.resource.snapshot.get();
		assert.deepStrictEqual({
			calls: queries.calls.map(call => call.fragment),
			core: snapshot.core.status,
			checks: { status: snapshot.checks.status, error: snapshot.checks.error },
			credentialAborted: credentials.credential.cancellationToken.isCancellationRequested,
		}, {
			calls: ['checks'],
			core: 'ready',
			checks: { status: 'ready', error: undefined },
			credentialAborted: false,
		});
		subscription.dispose();
	});

	test('retries a credential refusal of a request sent before reauthorization without refreshing healthy fragments', async () => {
		const { credentials, queries, service } = setup();
		const subscription = service.subscribePullRequest(ref, { priority: 'interactive', core: true, checks: { required: true } });
		await subscription.refresh('core');
		queries.calls.length = 0;
		const started = new DeferredPromise<void>();
		const refuse = new DeferredPromise<void>();
		let attempts = 0;
		queries.handlers.set('checks', async () => {
			if (++attempts === 1) {
				await started.complete();
				await refuse.p;
				throw new GitHubRequestError('Resource protected by organization SAML enforcement.', 'authorization', 403);
			}
			return checksResult('reauthorized');
		});
		const pending = subscription.refresh('checks');
		await started.p;
		credentials.reauthorize();
		await refuse.complete();
		await pending;

		const checks = subscription.resource.snapshot.get().checks;
		assert.deepStrictEqual({
			calls: queries.calls.map(call => call.fragment),
			status: checks.status,
			error: checks.error,
			checkId: checks.value?.checks[0]?.id,
		}, {
			calls: ['checks', 'checks'],
			status: 'ready',
			error: undefined,
			checkId: 'reauthorized',
		});
		subscription.dispose();
	});

	test('supersedes in-flight work when a subscriber expands the data shape', async () => {
		const { queries, service } = setup();
		const firstStarted = new DeferredPromise<void>();
		const releaseFirst = new DeferredPromise<void>();
		let call = 0;
		queries.handlers.set('topLevelComments', async queryCall => {
			call++;
			if (call === 1) {
				await firstStarted.complete();
				await releaseFirst.p;
			}
			return {
				fragment: 'topLevelComments',
				value: [{ id: `C${call}`, body: queryCall.options.conversation?.includeBodies ? 'body' : undefined }],
				complete: true,
			};
		});
		const topology = service.subscribePullRequest(ref, {
			priority: 'background',
			conversation: { topLevelComments: true },
		});
		await topology.refresh('core');
		const first = topology.refresh('topLevelComments');
		await firstStarted.p;

		const bodies = service.subscribePullRequest(ref, {
			priority: 'visible',
			conversation: { topLevelComments: true, includeBodies: true },
		});
		await bodies.refresh('topLevelComments');
		await releaseFirst.complete();
		await first;

		assert.deepStrictEqual({
			callCount: call,
			comments: bodies.resource.snapshot.get().topLevelComments.value,
		}, {
			callCount: 2,
			comments: [{ id: 'C2', body: 'body' }],
		});
		topology.dispose();
		bodies.dispose();
	});

	test('retries transient failures with bounded scheduled backoff', async () => {
		const { clock, queries, service } = setup();
		let commentsCall = 0;
		queries.handlers.set('topLevelComments', () => {
			commentsCall++;
			if (commentsCall === 1) {
				throw new GitHubRequestError('temporary', 'server', 502);
			}
			return { fragment: 'topLevelComments', value: [{ id: 'C1' }], complete: true };
		});
		const subscription = service.subscribePullRequest(ref, {
			priority: 'visible',
			conversation: { topLevelComments: true },
		});
		await subscription.refresh('core');
		await assert.rejects(() => subscription.refresh('topLevelComments'), /temporary/);

		clock.advanceBy(4);
		await flushAsync();
		assert.strictEqual(commentsCall, 1);
		clock.advanceBy(1);
		await flushAsync();

		assert.deepStrictEqual({
			commentsCall,
			state: subscription.resource.snapshot.get().topLevelComments,
		}, {
			commentsCall: 2,
			state: {
				value: [{ id: 'C1' }],
				status: 'ready',
				complete: true,
				observedAt: new Date(5).toISOString(),
				attemptedAt: new Date(5).toISOString(),
				headSha: undefined,
			},
		});
		subscription.dispose();
	});

	test('rejects old-head and invalidated credential results', async () => {
		const { credentials, queries, service } = setup();
		let coreCall = 0;
		queries.handlers.set('core', () => {
			coreCall++;
			return { fragment: 'core', value: core(coreCall === 1 ? 'head-1' : 'head-2'), complete: true };
		});
		const checksStarted = new DeferredPromise<void>();
		const releaseChecks = new DeferredPromise<void>();
		let checksCall = 0;
		queries.handlers.set('checks', async () => {
			checksCall++;
			if (checksCall === 1) {
				await checksStarted.complete();
				await releaseChecks.p;
				return {
					fragment: 'checks',
					value: { headSha: 'head-1', checks: [], requirednessComplete: true, expectedSuites: [], expectedSuitesComplete: true },
					complete: true,
					headSha: 'head-1',
				};
			}
			return {
				fragment: 'checks',
				value: { headSha: 'head-2', checks: [], requirednessComplete: true, expectedSuites: [], expectedSuitesComplete: true },
				complete: true,
				headSha: 'head-2',
			};
		});
		const subscription = service.subscribePullRequest(ref, { priority: 'interactive', checks: { required: true } });
		await subscription.refresh('core');
		const oldChecks = subscription.refresh('checks');
		await checksStarted.p;
		queries.headSha = 'head-2';
		await subscription.refresh('core');
		await releaseChecks.complete();
		await oldChecks;

		assert.deepStrictEqual({
			status: subscription.resource.snapshot.get().checks.status,
			complete: subscription.resource.snapshot.get().checks.complete,
		}, {
			status: 'missing',
			complete: false,
		});
		await subscription.refresh('checks');
		assert.strictEqual(subscription.resource.snapshot.get().checks.headSha, 'head-2');
		assert.deepStrictEqual({
			generation: subscription.resource.snapshot.get().generation,
			headGeneration: subscription.resource.snapshot.get().headGeneration,
		}, {
			generation: 2,
			headGeneration: 2,
		});

		const oldResource = subscription.resource;
		credentials.invalidate('account');
		await assert.rejects(() => subscription.refresh('core'), /no longer active/);
		const replacement = service.subscribePullRequest(ref, { priority: 'interactive' });
		assert.notStrictEqual(replacement.resource, oldResource);
		replacement.dispose();
		subscription.dispose();
	});

	test('rejects review thread results after the core head changes', async () => {
		const { queries, service } = setup();
		const threadsStarted = new DeferredPromise<void>();
		const releaseThreads = new DeferredPromise<void>();
		let threadsCall = 0;
		queries.handlers.set('reviewThreads', async () => {
			threadsCall++;
			if (threadsCall === 1) {
				await threadsStarted.complete();
				await releaseThreads.p;
				return { fragment: 'reviewThreads', value: [], complete: true, headSha: 'head-1' };
			}
			return { fragment: 'reviewThreads', value: [], complete: true, headSha: 'head-2' };
		});
		const subscription = service.subscribePullRequest(ref, {
			priority: 'interactive',
			conversation: { reviewThreads: true },
		});
		await subscription.refresh('core');
		const oldThreads = subscription.refresh('reviewThreads');
		await threadsStarted.p;
		queries.headSha = 'head-2';
		await subscription.refresh('core');
		await releaseThreads.complete();
		await oldThreads;

		assert.deepStrictEqual(subscription.resource.snapshot.get().reviewThreads, {
			status: 'missing',
			complete: false,
			attemptedAt: new Date(0).toISOString(),
			headSha: undefined,
			error: undefined,
		});
		await subscription.refresh('reviewThreads');
		assert.strictEqual(subscription.resource.snapshot.get().reviewThreads.headSha, 'head-2');
		subscription.dispose();
	});

	test('stops polling terminal pull requests and keeps failed fragments incomplete', async () => {
		const { clock, queries, service } = setup();
		queries.handlers.set('core', () => ({
			fragment: 'core',
			value: { ...core('head-1'), state: 'merged', mergedAt: '2026-08-12T00:00:00.000Z' },
			complete: true,
		}));
		queries.handlers.set('topLevelComments', () => {
			throw new GitHubRequestError('comments failed', 'server', 500);
		});
		const subscription = service.subscribePullRequest(ref, {
			priority: 'visible',
			conversation: { topLevelComments: true },
		});

		await subscription.refresh('core');
		await assert.rejects(() => subscription.refresh('topLevelComments'), /comments failed/);
		assert.deepStrictEqual({
			coreState: subscription.resource.snapshot.get().core.value?.state,
			commentsStatus: subscription.resource.snapshot.get().topLevelComments.status,
			commentsComplete: subscription.resource.snapshot.get().topLevelComments.complete,
		}, {
			coreState: 'merged',
			commentsStatus: 'error',
			commentsComplete: false,
		});

		queries.calls.length = 0;
		clock.advanceBy(10_000);
		await flushAsync();
		assert.deepStrictEqual(queries.calls, []);
		subscription.dispose();
	});

	for (const [state, refusal] of [
		['merged', new GitHubRequestError('Forbidden', 'authorization', 403, undefined, undefined, undefined, { ssoAuthorizationUrl: 'https://github.example.test/orgs/octo/sso?authorization_request=example' })],
		['closed', new GitHubRequestError('Resource protected by organization SAML enforcement.', 'authorization', 200)],
	] as const) {
		test(`retries an SSO refusal for a ${state} pull request and stops after access returns`, async () => {
			const { clock, queries, service } = setup();
			queries.handlers.set('core', () => ({ fragment: 'core', value: { ...core('head-1'), state }, complete: true }));
			const subscription = disposables.add(service.subscribePullRequest(ref, { priority: 'visible', checks: { required: true } }));
			await subscription.refresh('core');
			queries.handlers.set('checks', () => { throw refusal; });
			await assert.rejects(subscription.refresh('checks'), refusal);
			queries.calls.length = 0;
			queries.handlers.delete('checks');

			clock.advanceBy(policy.failureBackoff.base - 1);
			await flushAsync();
			const beforeRetry = subscription.resource.snapshot.get().checks.status;
			clock.advanceBy(1);
			await flushAsync();
			const afterRetry = subscription.resource.snapshot.get().checks.status;
			clock.advanceBy(policy.coreBackground);
			await flushAsync();
			assert.deepStrictEqual({ beforeRetry, afterRetry, calls: queries.calls.map(call => call.fragment) }, {
				beforeRetry: 'error', afterRetry: 'ready', calls: ['checks'],
			});
		});
	}

	test('polls less often while the quota runs low and waits out rate-limit refusals', async () => {
		let slowdown = 3;
		const { clock, queries, service } = setup({ getPollingDelay: (_account, _resource, delay) => delay * slowdown });
		const refusal = new GitHubRequestRateLimitError(10 * policy.coreBackground);
		queries.handlers.set('core', () => { throw refusal; });
		const subscription = disposables.add(service.subscribePullRequest(ref, { priority: 'background', core: true }));
		await assert.rejects(subscription.refresh('core'), refusal);
		// Nothing polls a pull request whose state is not known yet, so the first read is retried once the refusal lifts.
		const firstReadRetryIn = clock.nextDueTime! - clock.now();
		queries.handlers.delete('core');
		await subscription.refresh('core');
		const stretchedPollIn = clock.nextDueTime! - clock.now();
		slowdown = 1;
		queries.handlers.set('core', () => { throw refusal; });
		await assert.rejects(subscription.refresh('core'), refusal);
		// Pull requests refused together resume spread over one poll interval after the refusal lifts.
		const resumesAfterRefusal = (delay: number) => delay > refusal.retryAfterMs && delay <= refusal.retryAfterMs + policy.coreBackground;
		assert.deepStrictEqual({ firstReadRetry: resumesAfterRefusal(firstReadRetryIn), stretchedPollIn, refusalRetry: resumesAfterRefusal(clock.nextDueTime! - clock.now()) }, {
			firstReadRetry: true,
			stretchedPollIn: 3 * policy.coreBackground,
			refusalRetry: true,
		});
	});

	test('resumes fragments that waited for a refused pull request read once the read succeeds', async () => {
		const { clock, queries, service } = setup();
		const subscription = disposables.add(service.subscribePullRequest(ref, { priority: 'background', checks: { required: true }, mergeability: true }));
		await subscription.refresh('core');
		const refusal = new GitHubRequestRateLimitError(10 * policy.coreBackground);
		queries.handlers.set('core', () => { throw refusal; });
		await assert.rejects(subscription.refresh('core'), refusal);
		// The fragments need the pull request's current state, so they wait for it instead of polling on their own.
		await assert.rejects(subscription.refresh('checks'), refusal);
		await assert.rejects(subscription.refresh('mergeability'), refusal);
		queries.handlers.delete('core');
		queries.calls.length = 0;
		clock.advanceBy(10 * policy.coreBackground + policy.coreBackground);
		await flushAsync();
		clock.flushDue();
		await flushAsync();
		const snapshot = subscription.resource.snapshot.get();
		assert.deepStrictEqual({ calls: queries.calls.map(call => call.fragment), checks: snapshot.checks.status, mergeability: snapshot.mergeability.status }, {
			calls: ['core', 'checks', 'mergeability'], checks: 'ready', mergeability: 'ready',
		});
	});

	test('leaves a refused pull request read to its own retry while the fragments that need it poll', async () => {
		const { clock, queries, service } = setup();
		const subscription = disposables.add(service.subscribePullRequest(ref, { priority: 'background', checks: { required: true }, mergeability: true }));
		for (const fragment of ['core', 'checks', 'mergeability'] as const) {
			await subscription.refresh(fragment);
		}
		const refusal = new GitHubRequestRateLimitError(100 * policy.coreBackground);
		queries.handlers.set('core', () => { throw refusal; });
		await assert.rejects(subscription.refresh('core'), refusal);
		queries.calls.length = 0;
		clock.advanceBy(50 * policy.coreBackground);
		await flushAsync();
		const whileRefused = queries.calls.map(call => call.fragment);
		queries.handlers.delete('core');
		clock.advanceBy(51 * policy.coreBackground + policy.coreBackground);
		await flushAsync();
		clock.flushDue();
		await flushAsync();
		const snapshot = subscription.resource.snapshot.get();
		assert.deepStrictEqual({ whileRefused, afterRefusal: [...new Set(queries.calls.map(call => call.fragment))].sort(), checks: snapshot.checks.status, mergeability: snapshot.mergeability.status }, {
			whileRefused: [], afterRefusal: ['checks', 'core', 'mergeability'], checks: 'ready', mergeability: 'ready',
		});
	});

	test('retries a fragment that rate limits refused at once when an interactive subscriber joins, but not other failures', async () => {
		const { clock, queries, service } = setup();
		const refusal = new GitHubRequestRateLimitError(10 * policy.coreBackground);
		const unavailable = { ...ref, number: 8 };
		queries.handlers.set('core', call => {
			throw call.ref.number === unavailable.number ? new GitHubRequestError('Bad gateway', 'server', 502) : refusal;
		});
		for (const target of [ref, unavailable]) {
			const background = disposables.add(service.subscribePullRequest(target, { priority: 'background', core: true }));
			await assert.rejects(background.refresh('core'));
		}
		queries.handlers.delete('core');
		const refused = disposables.add(service.subscribePullRequest(ref, { priority: 'interactive', core: true }));
		const failed = disposables.add(service.subscribePullRequest(unavailable, { priority: 'interactive', core: true }));
		clock.flushDue();
		await flushAsync();
		assert.deepStrictEqual({
			elapsed: clock.now(),
			refused: refused.resource.snapshot.get().core.status,
			failed: failed.resource.snapshot.get().core.status,
			calls: queries.calls.map(call => `#${call.ref.number} ${call.options.priority}`),
		}, {
			elapsed: 0, refused: 'ready', failed: 'error', calls: ['#7 background', '#8 background', '#7 interactive'],
		});
	});

	test('reads a fragment again at a subscriber\'s priority when the queue refused it just before they joined', async () => {
		const { queries, service } = setup();
		const refuse = new DeferredPromise<void>();
		queries.handlers.set('core', async () => {
			if (queries.calls.length === 1) {
				await refuse.p;
				throw new GitHubRequestRateLimitError(10 * policy.coreBackground);
			}
			return { fragment: 'core', value: core('head-1', 'old-owner/old-repo'), complete: true };
		});
		const background = disposables.add(service.subscribePullRequest(ref, { priority: 'background', core: true }));
		const automatic = background.refresh('core');
		await flushAsync();
		const interactive = disposables.add(service.subscribePullRequest(ref, { priority: 'interactive', core: true }));
		const joined = interactive.refresh('core');
		await refuse.complete();
		await Promise.all([automatic, joined]);
		assert.deepStrictEqual({ calls: queries.calls.map(call => call.options.priority), core: interactive.resource.snapshot.get().core.status }, {
			calls: ['background', 'interactive'], core: 'ready',
		});
	});

	test('paces each fragment by the quota it draws from, and still stops polling a pull request that was not found', async () => {
		const resources: string[] = [];
		const { clock, queries, service } = setup({ getPollingDelay: (_account, resource, delay) => { resources.push(resource); return delay; } });
		const subscription = disposables.add(service.subscribePullRequest(ref, {
			priority: 'background', core: true, conversation: { topLevelComments: true, submittedReviews: true, reviewThreads: true }, checks: { required: true }, mergeability: true,
		}));
		for (const fragment of ['core', 'topLevelComments', 'submittedReviews', 'reviewThreads', 'checks', 'mergeability'] as const) {
			await subscription.refresh(fragment);
		}
		const pacedBy = [...resources];
		const missing = disposables.add(service.subscribePullRequest({ ...ref, number: 8 }, { priority: 'background', core: true }));
		queries.handlers.set('core', call => {
			if (call.ref.number === 8) {
				throw new GitHubRequestError('Not Found', 'notFound', 404);
			}
			return { fragment: 'core', value: core('head-1'), complete: true };
		});
		await assert.rejects(missing.refresh('core'), { kind: 'notFound' });
		queries.calls.length = 0;
		clock.advanceBy(10 * policy.coreBackground);
		await flushAsync();
		assert.deepStrictEqual({ pacedBy, missingPolls: queries.calls.filter(call => call.ref.number === 8).length }, {
			pacedBy: ['core', 'core', 'core', 'graphql', 'graphql', 'graphql'],
			missingPolls: 0,
		});
	});

	test('polls checks soon while a required check has not reported', async () => {
		const { clock, queries, service } = setup();
		queries.handlers.set('checks', () => ({
			fragment: 'checks',
			value: { headSha: 'head-1', requirednessComplete: true, requiredContexts: ['PR Gate'], expectedSuites: [], expectedSuitesComplete: true, checks: [] },
			complete: true,
			headSha: 'head-1',
		}));
		const subscription = service.subscribePullRequest(ref, { priority: 'background', core: true, checks: { required: true } });
		await subscription.refresh('core');
		await subscription.refresh('checks');

		queries.calls.length = 0;
		clock.advanceBy(policy.checksPendingBackground);
		await flushAsync();
		assert.deepStrictEqual(queries.calls.map(call => call.fragment), ['checks']);
		subscription.dispose();
	});

	test('polls a queued pull request on the merge queue interval and reads core at once when it leaves the queue', async () => {
		const { clock, queries, service } = setup();
		let queued = true;
		let merged = false;
		queries.handlers.set('core', () => ({ fragment: 'core', value: { ...core('head-1'), state: merged ? 'merged' : 'open' }, complete: true }));
		queries.handlers.set('mergeability', () => ({
			fragment: 'mergeability',
			value: {
				headSha: 'head-1', baseSha: 'base', mergeable: queued ? 'UNKNOWN' : 'MERGEABLE', viewerCanUpdate: true, viewerCanMerge: true, viewerCanEnableAutoMerge: false,
				allowedMergeMethods: ['SQUASH'], autoMergeEnabled: false, mergeQueueRequired: true, queueRequirementKnown: true,
				...queued ? { mergeQueueEntryId: 'MQE1', mergeQueueEntryState: 'AWAITING_CHECKS' as const, mergeQueuePosition: 1 } : {},
			},
			complete: !queued,
			headSha: 'head-1',
		}));
		const subscription = service.subscribePullRequest(ref, { priority: 'background', core: true, mergeability: true });
		await subscription.refresh('core');
		await subscription.refresh('mergeability');

		queries.calls.length = 0;
		clock.advanceBy(policy.mergeQueueBackground);
		await flushAsync();
		const whileQueued = queries.calls.map(call => call.fragment).sort();

		queued = false;
		merged = true;
		queries.calls.length = 0;
		await subscription.refresh('mergeability');
		clock.advanceBy(0);
		await flushAsync();
		assert.deepStrictEqual({
			whileQueued,
			afterLeaving: queries.calls.map(call => call.fragment),
			state: subscription.resource.snapshot.get().core.value?.state,
		}, {
			whileQueued: ['core', 'mergeability'],
			afterLeaving: ['mergeability', 'core'],
			state: 'merged',
		});
		subscription.dispose();
	});
});

function checksResult(id: string): PullRequestFragmentResult {
	return {
		fragment: 'checks',
		value: {
			headSha: 'head-1',
			requirednessComplete: true,
			expectedSuites: [],
			expectedSuitesComplete: true,
			checks: [{ id, type: 'checkRun', name: id, status: 'COMPLETED' }],
		},
		complete: true,
		headSha: 'head-1',
	};
}

async function flushAsync(): Promise<void> {
	for (let index = 0; index < 10; index++) {
		await Promise.resolve();
	}
}
