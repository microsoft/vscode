/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { GitHubCredential, IGitHubCredentials } from '../../common/githubCredentialService.js';
import { PullRequestCore, PullRequestFragment, PullRequestRef, PullRequestSubscriptionOptions } from '../../common/githubPullRequestService.js';
import { GitHubRateLimitCoordinator, createGitHubRequestQueue } from '../../common/githubRateLimitCoordinator.js';
import { GitHubTransport } from '../../common/githubTransport.js';
import { GitHubRequestError } from '../../common/githubTypes.js';
import { IPullRequestQuery, PullRequestFragmentResult } from '../../common/pullRequestQueryService.js';
import { PullRequestResourceService } from '../../common/pullRequestResourceService.js';
import { IRequestQueueTelemetry, IRequestTiming, RequestContext, RequestFetch } from '../../common/types.js';
import { FakeScheduler } from './fakeScheduler.js';

const origin = 'https://github.example.test';
const account = { host: 'github.example.test', accountId: '101' };
const hour = 3_600_000;
const graphQLLimit = 2_000;

type QuotaResource = 'graphql' | 'core';

interface IServedRequest {
	readonly at: number;
	readonly client: 'engine' | 'interactive' | 'elsewhere';
	readonly operation: string;
	readonly number?: number;
	readonly refused: boolean;
	/** The quota left before the request, as GitHub reports it to the next one. */
	readonly remaining: number;
}

/** A GitHub whose hourly quotas belong to the person, so every application they use draws from them. */
class FakeQuotaGitHub {

	readonly requests: IServedRequest[] = [];
	/** When each GraphQL quota window started. */
	readonly windowStarts: number[] = [];
	private readonly _windows = new Map<QuotaResource, { used: number; resetAt: number }>();

	constructor(
		private readonly _clock: FakeScheduler,
		private readonly _limits: Readonly<Record<QuotaResource, number>>,
	) { }

	/** Spends quota for another application of the same person, such as the GitHub CLI. */
	spendElsewhere(points: number): void {
		for (let index = 0; index < points; index++) {
			this._spend('graphql', 'elsewhere', 'elsewhere');
		}
	}

	readonly fetch: RequestFetch = async (input, init) => {
		const url = new URL(String(input));
		const resource: QuotaResource = url.pathname === '/graphql' ? 'graphql' : 'core';
		const body = resource === 'graphql' ? JSON.parse(String(init?.body)) as { query: string; variables: { number?: number } } : undefined;
		const operation = body ? /\bquery (?<name>\w+)/.exec(body.query)?.groups?.name ?? 'anonymous' : `GET ${url.pathname.replace(/\d+$/, 'N')}`;
		const number = body ? body.variables.number : Number(/\/(?<number>\d+)$/.exec(url.pathname)?.groups?.number);
		const { refused, window } = this._spend(resource, operation === 'Interactive' ? 'interactive' : 'engine', operation, number);
		const headers = {
			'x-ratelimit-resource': resource,
			'x-ratelimit-limit': String(this._limits[resource]),
			'x-ratelimit-remaining': String(this._limits[resource] - window.used),
			'x-ratelimit-used': String(window.used),
			'x-ratelimit-reset': String(Math.ceil(window.resetAt / 1000)),
		};
		if (!refused) {
			return Response.json(resource === 'graphql' ? { data: {} } : {}, { headers });
		}
		return resource === 'graphql'
			? Response.json({ errors: [{ type: 'RATE_LIMIT', code: 'graphql_rate_limit', message: 'API rate limit already exceeded for user ID 101.' }] }, { headers })
			: Response.json({ message: 'API rate limit exceeded for user ID 101.' }, { status: 403, headers });
	};

	private _spend(resource: QuotaResource, client: IServedRequest['client'], operation: string, number?: number): { readonly refused: boolean; readonly window: { readonly used: number; readonly resetAt: number } } {
		const at = this._clock.now();
		let window = this._windows.get(resource);
		// GitHub starts the next window with the first request after the reset.
		if (!window || at >= window.resetAt) {
			window = { used: 0, resetAt: at + hour };
			this._windows.set(resource, window);
			if (resource === 'graphql') {
				this.windowStarts.push(at);
			}
		}
		const remaining = this._limits[resource] - window.used;
		const refused = remaining <= 0;
		if (!refused) {
			window.used++;
		}
		this.requests.push({ at, client, operation, number, refused, remaining });
		return { refused, window };
	}
}

/** Reads each fragment with one request of the fragment's priority. */
class OneRequestQuery implements IPullRequestQuery {

	constructor(private readonly _transport: GitHubTransport) { }

	promote(cancellationToken: CancellationToken, priority: PullRequestSubscriptionOptions['priority']): void {
		this._transport.promote(cancellationToken, priority);
	}

	async fetch(
		fragment: PullRequestFragment,
		ref: PullRequestRef,
		_core: PullRequestCore | undefined,
		options: PullRequestSubscriptionOptions,
		credential: GitHubCredential,
		cancellationToken: CancellationToken,
	): Promise<PullRequestFragmentResult> {
		if (fragment === 'core' || fragment === 'topLevelComments' || fragment === 'submittedReviews') {
			await this._transport.rest(credential.account, credential.token, { method: 'GET', url: `${origin}/repos/octo/repo/pulls/${ref.number}`, priority: options.priority, etag: false }, cancellationToken);
			return fragment === 'core' ? { fragment, value: core(ref.number), complete: true } : { fragment, value: [], complete: true };
		}
		const { errors } = await this._transport.graphql(credential.account, credential.token, `${origin}/graphql`, `query ${fragment} { pullRequest { id } }`, { number: ref.number }, cancellationToken, options.priority);
		if (errors.length) {
			// As the pull request queries do, a GraphQL refusal fails the read.
			throw new GitHubRequestError('GitHub GraphQL request failed', errors.some(error => error.type === 'RATE_LIMIT') ? 'rateLimit' : 'server', 200, undefined, errors);
		}
		switch (fragment) {
			case 'reviewThreads':
				return { fragment, value: [], complete: true, headSha: 'head' };
			case 'checks':
				return { fragment, value: { headSha: 'head', checks: [], requirednessComplete: true, expectedSuites: [], expectedSuitesComplete: true }, complete: true, headSha: 'head' };
			case 'mergeability':
				return {
					fragment,
					value: {
						headSha: 'head', baseSha: 'base', mergeable: 'MERGEABLE', viewerCanUpdate: true, viewerCanMerge: true, viewerCanEnableAutoMerge: false,
						allowedMergeMethods: ['SQUASH'], autoMergeEnabled: false, mergeQueueRequired: false, queueRequirementKnown: true,
					},
					complete: true,
					headSha: 'head',
				};
		}
	}
}

/** Records the background requests that waited in the queue for a cooldown, and the longest queue. */
class QueueObserver implements IRequestQueueTelemetry {

	/** Background requests that were sent, or timed out, after waiting for a cooldown. */
	readonly backgroundRequestsThatWaited = new Set<RequestContext>();
	longestQueue = 0;

	startQueue(context: RequestContext): IRequestTiming {
		let waited = false;
		const record = () => {
			if (waited && context.priority === 'background') {
				this.backgroundRequestsThatWaited.add(context);
			}
		};
		return {
			updateCooldown: delay => waited ||= delay > 0,
			start: record,
			finish: outcome => outcome === 'timeout' && record(),
		};
	}

	recordRejection(): void { }

	recordQueueSize(_active: number, pending: number): void {
		this.longestQueue = Math.max(this.longestQueue, pending);
	}
}

/** A simulated clock whose jitter is uniform like the runtime scheduler's, from a fixed seed so that runs repeat. */
class SeededScheduler extends FakeScheduler {

	private _seed = 0x9e3779b9;

	override jitter(maximum: number): number {
		// Mulberry32.
		let value = this._seed = (this._seed + 0x6d2b79f5) | 0;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return Math.floor(((value ^ (value >>> 14)) >>> 0) / 4_294_967_296 * (Math.max(0, Math.floor(maximum)) + 1));
	}
}

function core(number: number): PullRequestCore {
	return {
		repositoryId: 'R_1',
		repositoryNameWithOwner: 'octo/repo',
		number,
		title: `PR ${number}`,
		url: `${origin}/octo/repo/pull/${number}`,
		state: 'open',
		draft: false,
		headSha: 'head',
		headRef: `feature-${number}`,
		baseSha: 'base',
		baseRef: 'main',
	};
}

suite('GitHub quota pacing', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	interface IScenario {
		readonly pullRequests: number;
		readonly hours: number;
		/** Points other applications spend every minute. */
		readonly elsewherePerMinute: number;
		/** Points other applications spend at once, at the given minute. */
		readonly elsewhereBurst?: { readonly minute: number; readonly points: number };
	}

	/**
	 * Background subscriptions to every fragment of many pull requests, as the agent host keeps for pull request
	 * artifacts, with the default polling policy and an interactive read every minute, on the simulated clock.
	 */
	async function simulate(scenario: IScenario): Promise<{ readonly scenario: IScenario; readonly github: FakeQuotaGitHub; readonly observer: QueueObserver; readonly interactive: readonly { readonly at: number; readonly ok: boolean; readonly waited: number }[] }> {
		const clock = new SeededScheduler({ now: 0 });
		const engine = disposables.add(new DisposableStore());
		const subscriptions = disposables.add(new DisposableStore());
		const github = new FakeQuotaGitHub(clock, { graphql: graphQLLimit, core: 15_000 });
		const observer = new QueueObserver();
		const rateLimits = engine.add(new GitHubRateLimitCoordinator(clock));
		const queue = engine.add(createGitHubRequestQueue(clock, rateLimits, undefined, observer));
		const transport = engine.add(new GitHubTransport(github.fetch, clock, false, undefined, { coordination: { queue, rateLimits } }));
		const credential: GitHubCredential = { account, token: 'token', generation: 1, cancellationToken: CancellationToken.None };
		const credentials: IGitHubCredentials = { onDidInvalidate: Event.None, getCredential: async () => credential, handleRequestError: () => { } };
		const service = engine.add(new PullRequestResourceService(clock, undefined, credentials, new OneRequestQuery(transport), new NullLogService(), rateLimits));
		for (let number = 1; number <= scenario.pullRequests; number++) {
			subscriptions.add(service.subscribePullRequest({ ...account, owner: 'octo', repo: 'repo', number }, {
				priority: 'background',
				core: true,
				conversation: { reviewThreads: true },
				checks: { includeOptional: true },
				mergeability: true,
			}));
		}
		const interactive: { at: number; ok: boolean; waited: number }[] = [];
		try {
			for (let second = 0; second < scenario.hours * 3600; second++) {
				if (second % 60 === 30) {
					const startedAt = clock.now();
					void transport.graphql(account, credential.token, `${origin}/graphql`, 'query Interactive { viewer { login } }', {}, CancellationToken.None, 'interactive').then(
						({ errors }) => interactive.push({ at: startedAt, ok: errors.length === 0, waited: clock.now() - startedAt }),
						() => interactive.push({ at: startedAt, ok: false, waited: clock.now() - startedAt }),
					);
				}
				if (second % 60 === 0) {
					github.spendElsewhere(scenario.elsewherePerMinute);
				}
				if (scenario.elsewhereBurst && second === scenario.elsewhereBurst.minute * 60) {
					github.spendElsewhere(scenario.elsewhereBurst.points);
				}
				clock.advanceBy(1000);
				await new Promise(resolve => setImmediate(resolve));
			}
		} finally {
			subscriptions.dispose();
			engine.dispose();
			clock.dispose();
		}
		return { scenario, github, observer, interactive };
	}

	function summarize({ scenario, github, observer, interactive }: Awaited<ReturnType<typeof simulate>>) {
		const polls = github.requests.filter(request => request.client === 'engine' && request.operation !== 'GET /repos/octo/repo/pulls/N');
		const checks = polls.filter(poll => poll.operation === 'checks' && poll.number === 1 && !poll.refused);
		const intervals = (from: number, to: number) => checks.slice(1).map((poll, index) => ({ at: poll.at, interval: poll.at - checks[index].at })).filter(({ at }) => at >= from && at < to).map(({ interval }) => interval);
		return {
			polls: polls.filter(poll => !poll.refused).length,
			pollsRefusedByGitHub: polls.filter(poll => poll.refused).length,
			pollsSentFromTheReserve: polls.filter(poll => !poll.refused && poll.remaining <= graphQLLimit * 0.1).length,
			backgroundRequestsThatWaited: observer.backgroundRequestsThatWaited.size,
			pollsInTheFirstTenSecondsAfterEachReset: github.windowStarts.slice(1).map(start => polls.filter(poll => !poll.refused && poll.at >= start && poll.at < start + 10_000).length),
			interactiveReadsThatSettled: interactive.length === scenario.hours * 60,
			interactiveFailed: interactive.filter(read => !read.ok).length,
			interactiveFailedAfterTheFirstReset: interactive.filter(read => !read.ok && read.at >= github.windowStarts[1]).length,
			interactiveLongestWait: Math.max(...interactive.map(read => read.waited)),
			longestCheckInterval: Math.max(...intervals(0, Infinity)),
			shortestCheckInterval: Math.min(...intervals(0, Infinity)),
			pollsPerHour: Array.from({ length: scenario.hours }, (_, index) => polls.filter(poll => !poll.refused && poll.at >= index * hour && poll.at < (index + 1) * hour).length),
		};
	}

	/** The properties pacing must keep, with bounds that hold however the default polling policy is tuned. */
	function invariants(summary: ReturnType<typeof summarize>) {
		return {
			pollsRefusedByGitHub: summary.pollsRefusedByGitHub,
			backgroundRequestsThatWaited: summary.backgroundRequestsThatWaited,
			interactiveReadsThatSettled: summary.interactiveReadsThatSettled,
			interactiveFailedAfterTheFirstReset: summary.interactiveFailedAfterTheFirstReset,
			// Only polls already on their way when the quota reached its reserve, at most one batch of active requests.
			pollsSentFromTheReserve: summary.pollsSentFromTheReserve <= 12,
			pollsSlowedWhileTheQuotaRanLow: summary.longestCheckInterval >= 2 * summary.shortestCheckInterval,
			pollsInEveryHourAfterTheFirst: summary.pollsPerHour.slice(1).every(polls => polls > graphQLLimit / 2),
			pollsResumedTogetherAfterAReset: summary.pollsInTheFirstTenSecondsAfterEachReset.some(polls => polls > 20),
		};
	}

	test('keeps polling within a quota it would otherwise run out of, without delaying interactive reads', async function () {
		this.timeout(60_000);
		// Each hour, the pull requests alone would poll more than the quota allows.
		const summary = summarize(await simulate({ pullRequests: 40, hours: 3, elsewherePerMinute: 5 }));
		assert.deepStrictEqual({ ...invariants(summary), interactiveFailed: summary.interactiveFailed, interactiveWaitedLongerThanOneStep: summary.interactiveLongestWait > 1000 }, {
			pollsRefusedByGitHub: 0,
			backgroundRequestsThatWaited: 0,
			interactiveReadsThatSettled: true,
			interactiveFailedAfterTheFirstReset: 0,
			pollsSentFromTheReserve: true,
			pollsSlowedWhileTheQuotaRanLow: true,
			pollsInEveryHourAfterTheFirst: true,
			pollsResumedTogetherAfterAReset: false,
			interactiveFailed: 0,
			interactiveWaitedLongerThanOneStep: false,
		});
	});

	test('stops background polling while other applications have spent the quota, and resumes it spread out after the reset', async function () {
		this.timeout(60_000);
		const summary = summarize(await simulate({ pullRequests: 40, hours: 3, elsewherePerMinute: 5, elsewhereBurst: { minute: 10, points: graphQLLimit } }));
		assert.deepStrictEqual({ ...invariants(summary), pollsRefusedByGitHub: summary.pollsRefusedByGitHub <= 12 }, {
			// Polls already on their way when GitHub first refused one; none follow until the reset.
			pollsRefusedByGitHub: true,
			backgroundRequestsThatWaited: 0,
			interactiveReadsThatSettled: true,
			interactiveFailedAfterTheFirstReset: 0,
			pollsSentFromTheReserve: true,
			pollsSlowedWhileTheQuotaRanLow: true,
			pollsInEveryHourAfterTheFirst: true,
			pollsResumedTogetherAfterAReset: false,
		});
	});
});
