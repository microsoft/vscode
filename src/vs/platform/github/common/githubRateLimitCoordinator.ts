/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseHeaderNumber, parseRetryAfter } from './client/headers.js';
import { spreadWait } from './backoff.js';
import { CooldownState, RateLimitState } from './cooldownState.js';
import { IRequestWaitPolicy, RequestQueue, RequestQueueOptions } from './requestQueue.js';
import { IRequestScheduler } from './scheduler.js';
import { IRequestQueueTelemetry, RequestAccount, RequestPriority } from './types.js';
import { isRetryableMissionControlError, parseMissionControlError } from './missionControl/missionControlError.js';

/** GitHub's documented floor for retrying a rate limit it gave no reset hint for. */
const unhintedRateLimitCooldown = 60_000;
const unclassifiedRestResource = '<unclassified-rest>';

/** Below this share of a quota, polling slows in proportion to how little of it is left. */
const pollingSlowdownShare = 0.5;
const maximumPollingSlowdown = 8;
/** The share of a quota kept for requests someone waits for; automatic refreshes wait for the reset instead. */
const backgroundRequestReserveShare = 0.1;

/** GitHub's per-user primary quotas, which every client of the user, including other applications, draws from. */
export type GitHubPollingQuotaResource = 'graphql' | 'core';

/** Stretches automatic polling while the GitHub quota it draws from runs low. */
export interface IGitHubPollingQuota {
	getPollingDelay(account: RequestAccount, resource: GitHubPollingQuotaResource, delay: number): number;
}

/**
 * Whether a quota observation of the current window is down to the share kept for requests someone waits for. A spent
 * quota is not: it lasts as long as the cooldown it causes, which a Retry-After can end before the reset.
 */
function isWithinReserve(state: RateLimitState): state is RateLimitState & { readonly resetAt: number } {
	return !!state.limit && state.remaining !== undefined && state.resetAt !== undefined && state.remaining > 0 && state.remaining <= state.limit * backgroundRequestReserveShare;
}

/** Whether a response counted in the window that resets at `resetAt` was sent before the known window started. */
function isFromResetWindow(known: RateLimitState | undefined, resetAt: number | undefined, now: number): boolean {
	return known?.resetAt !== undefined && resetAt !== undefined && resetAt < known.resetAt && resetAt <= now;
}

type QuotaCounters = Pick<RateLimitState, 'limit' | 'remaining' | 'used' | 'resetAt'>;

/**
 * Merges observed quota counters into the window known so far. Quota only drains within a window, so counters that report
 * more of it left in the same window, or that were counted in a window that has reset since, come from a response GitHub
 * sent before one already observed. Counters without a reset belong to the known window, and a new window starts without
 * the previous one's counters. A spent quota lasts as long as the cooldown it causes: its zero is kept while that cooldown
 * lasts and replaced by the next observation after it, so a zero recorded for a shorter cooldown cannot outlast it.
 */
function mergeQuotaCounters(previous: RateLimitState | undefined, observed: QuotaCounters, now: number): QuotaCounters {
	const known = (state: RateLimitState): QuotaCounters => ({ limit: state.limit, remaining: state.remaining, used: state.used, resetAt: state.resetAt });
	if (previous && isFromResetWindow(previous, observed.resetAt, now)) {
		return known(previous);
	}
	const sameWindow = observed.resetAt === undefined || observed.resetAt === previous?.resetAt;
	const remaining = observed.remaining ?? (sameWindow ? previous?.remaining : undefined);
	const keepsLowerCounter = previous?.remaining !== undefined && (previous.remaining > 0 || previous.blockedUntil !== undefined && previous.blockedUntil > now);
	if (previous?.remaining !== undefined && sameWindow && keepsLowerCounter && remaining !== undefined && remaining > previous.remaining) {
		return known(previous);
	}
	return {
		limit: observed.limit ?? previous?.limit,
		remaining,
		used: observed.used ?? (sameWindow ? previous?.used : undefined),
		resetAt: observed.resetAt ?? previous?.resetAt,
	};
}

/** Interprets GitHub quota headers and GraphQL feedback using shared cooldown storage. */
export class GitHubRateLimitCoordinator extends CooldownState implements IGitHubPollingQuota {

	/** Adds REST admission waits without changing the bucket-specific identity cooldown checks. */
	getRequestDelay(account: RequestAccount, resource: string): number {
		let delay = super.getDelay(account, resource);
		if (resource.startsWith('agents:')) {
			delay = Math.max(delay, super.getDelay(account, 'agents'));
		} else if (resource !== 'graphql' && resource !== 'agents') {
			delay = Math.max(delay, super.getDelay(account, unclassifiedRestResource));
			for (const alias of restResourceAliases(resource)) {
				delay = Math.max(delay, super.getDelay(account, alias));
			}
		}
		return delay;
	}

	/**
	 * Whether a request may wait in the queue for its cooldown. Automatic refreshes that draw from the GitHub API
	 * quotas fail instead, so that they neither hold queue capacity nor are all sent when the quota resets. Mission
	 * Control and identity checks keep their own pacing.
	 */
	mayWaitForCooldown(account: RequestAccount, resource: string, priority: RequestPriority): boolean {
		return priority !== 'background' || account.kind === 'bootstrap' || resource.startsWith('agents');
	}

	/**
	 * Adds the wait of automatic refreshes while a quota is down to its reserve, so the rest of it stays available to
	 * requests someone waits for until it resets.
	 */
	getAdmissionDelay(account: RequestAccount, resource: string, priority: RequestPriority): number {
		const delay = this.getRequestDelay(account, resource);
		if (this.mayWaitForCooldown(account, resource, priority)) {
			return delay;
		}
		const now = this._scheduler.now();
		let reserveDelay = 0;
		for (const name of [resource, ...restResourceAliases(resource)]) {
			const state = this.getState(account, name);
			if (state && isWithinReserve(state)) {
				reserveDelay = Math.max(reserveDelay, state.resetAt - now);
			}
		}
		return Math.max(delay, reserveDelay);
	}

	/**
	 * Stretches a poll interval while the quota the poll draws from runs low, without waiting past its reset by more
	 * than a jittered interval, so that pollers do not all resume when the quota refills.
	 */
	getPollingDelay(account: RequestAccount, resource: GitHubPollingQuotaResource, delay: number): number {
		const cooldown = this.getRequestDelay(account, resource);
		if (cooldown > 0) {
			return Math.max(delay, spreadWait(this._scheduler, cooldown, delay));
		}
		const now = this._scheduler.now();
		const state = this.getState(account, resource);
		if (!state?.limit || state.remaining === undefined || state.resetAt === undefined || state.resetAt <= now) {
			return delay;
		}
		const share = state.remaining / state.limit;
		if (share >= pollingSlowdownShare) {
			return delay;
		}
		const slowdown = Math.min(maximumPollingSlowdown, pollingSlowdownShare / Math.max(share, Number.EPSILON));
		return Math.max(delay, Math.min(delay * slowdown, spreadWait(this._scheduler, state.resetAt - now, delay)));
	}

	/** Keeps a quota down to its reserve after its last client, so that the next client does not spend the reserve. */
	protected override _retainedUntil(state: RateLimitState): number {
		return Math.max(super._retainedUntil(state), isWithinReserve(state) ? state.resetAt : 0);
	}

	/** Preserves a transient identity response's REST-only wait on its resolved account. */
	preserveRestFallback(source: RequestAccount, target: RequestAccount): number {
		const delay = Math.max(0, (this.getState(source, unclassifiedRestResource)?.blockedUntil ?? 0) - this._scheduler.now());
		this.preserveCooldown(target, unclassifiedRestResource, delay);
		return delay;
	}

	updateFromResponse(account: RequestAccount, response: Response, responseBody?: string, fallbackResource?: string): void {
		const reportedResource = response.headers.get('x-ratelimit-resource') ?? fallbackResource ?? 'core';
		const resource = fallbackResource !== undefined && fallbackResource !== 'graphql'
			&& reportedResource !== fallbackResource && !restResourceAliases(fallbackResource).includes(reportedResource)
			? unclassifiedRestResource : reportedResource;
		const isGraphQL = resource === 'graphql';
		const key = this._key(account, resource);
		const previous = this._states.get(key);
		const previousBlockedUntil = previous?.blockedUntil ?? (previous?.remaining === 0 ? previous.resetAt : undefined);
		const now = this._scheduler.now();
		const retryAfter = parseRetryAfter(response.headers.get('retry-after'), now);
		const resetSeconds = parseHeaderNumber(response.headers.get('x-ratelimit-reset'));
		const remaining = parseHeaderNumber(response.headers.get('x-ratelimit-remaining'));
		const rateLimit = classifyGitHubHttpRateLimit(response, responseBody);
		const secondaryLimited = rateLimit === 'secondary';
		// The primary quota a response sent before the current window started reports on has reset since.
		const fromResetWindow = isFromResetWindow(previous, resetSeconds !== undefined ? resetSeconds * 1000 : undefined, now);
		// A secondary limit can report an unspent primary quota window.
		const hinted = retryAfter !== undefined
			? now + retryAfter * 1000
			: remaining === 0 && resetSeconds !== undefined ? resetSeconds * 1000 : undefined;
		// Expired hints must not let a rate-limited refusal retry immediately.
		const refusedUntil = hinted !== undefined && hinted > now ? hinted : now + unhintedRateLimitCooldown;
		const blockedUntil = secondaryLimited || fromResetWindow
			? undefined
			: rateLimit !== undefined || (isGraphQL && remaining === 0)
				? refusedUntil
				: hinted;
		if (secondaryLimited) {
			const accountKey = RequestQueue.accountKey(account);
			this._accountBlockedUntil.set(accountKey, Math.max(refusedUntil, this._accountBlockedUntil.get(accountKey) ?? 0));
		}
		this._states.set(key, {
			...(resource === unclassifiedRestResource ? {} : mergeQuotaCounters(previous, {
				limit: parseHeaderNumber(response.headers.get('x-ratelimit-limit')),
				remaining,
				used: parseHeaderNumber(response.headers.get('x-ratelimit-used')),
				resetAt: resetSeconds !== undefined ? resetSeconds * 1000 : undefined,
			}, now)),
			blockedUntil: previousBlockedUntil !== undefined && previousBlockedUntil > now
				? Math.max(previousBlockedUntil, blockedUntil ?? 0) : blockedUntil,
		});
		this._onDidChange.fire();
	}

	/** Mission Control uses refusal/service hints, not GitHub REST counters or successful polling hints. */
	updateFromAgentsResponse(account: RequestAccount, response: Response, responseBody?: string): void {
		const retryAfter = parseRetryAfter(response.headers.get('retry-after'), this._scheduler.now());
		const metadata = parseMissionControlError(responseBody);
		if (metadata.code === 'rate_limit_exceeded'
			|| (metadata.code === undefined || isRetryableMissionControlError(response.status, metadata.code)) && classifyGitHubHttpRateLimit(response, responseBody)) {
			const resource = metadata.limitedResource === 'sandbox' || metadata.limitedResource === 'token_mint' ? `agents:${metadata.limitedResource}` : 'agents';
			this.updateCooldown(account, resource, retryAfter !== undefined && retryAfter > 0 ? retryAfter * 1000 : 5_000);
		} else if (response.status >= 500 && retryAfter !== undefined && isRetryableMissionControlError(response.status, metadata.code)) {
			this.updateCooldown(account, 'agents', retryAfter * 1000);
		}
	}

	updateFromGraphQL(account: RequestAccount, rateLimit: { readonly limit?: number; readonly remaining?: number; readonly used?: number; readonly resetAt?: string } | undefined): void {
		if (!rateLimit) {
			return;
		}
		const resetAt = typeof rateLimit.resetAt === 'string' ? Date.parse(rateLimit.resetAt) : undefined;
		this._updateGraphQLCounters(account, { limit: rateLimit.limit, remaining: rateLimit.remaining, used: rateLimit.used, resetAt: resetAt !== undefined && Number.isFinite(resetAt) ? resetAt : undefined });
	}

	private _updateGraphQLCounters(account: RequestAccount, counters: QuotaCounters): void {
		const key = this._key(account, 'graphql');
		const previous = this._states.get(key);
		const blockedUntil = previous?.blockedUntil ?? (previous?.remaining === 0 ? previous.resetAt : undefined);
		this._states.set(key, {
			...mergeQuotaCounters(previous, counters, this._scheduler.now()),
			...(blockedUntil !== undefined && blockedUntil > this._scheduler.now() ? { blockedUntil } : {}),
		});
		this._onDidChange.fire();
	}

	/**
	 * Interprets the quota feedback of a GraphQL response, after its headers: the counters its body reports, and whether it
	 * reports the quota spent. Both describe the response's window, its body's reset if valid or else its header's, and
	 * neither applies once that window has reset since the known one started.
	 */
	updateFromGraphQLResponse(account: RequestAccount, response: Response, rateLimit: { readonly limit?: number; readonly remaining?: number; readonly used?: number; readonly resetAt?: string } | undefined, quotaSpent: boolean): void {
		const bodyResetAt = typeof rateLimit?.resetAt === 'string' ? Date.parse(rateLimit.resetAt) : NaN;
		const headerReset = parseHeaderNumber(response.headers.get('x-ratelimit-reset'));
		const resetAt = Number.isFinite(bodyResetAt) ? bodyResetAt : headerReset !== undefined ? headerReset * 1000 : undefined;
		if (isFromResetWindow(this._states.get(this._key(account, 'graphql')), resetAt, this._scheduler.now())) {
			return;
		}
		if (rateLimit) {
			this._updateGraphQLCounters(account, { limit: rateLimit.limit, remaining: rateLimit.remaining, used: rateLimit.used, resetAt });
		}
		if (quotaSpent || rateLimit?.remaining === 0) {
			this.markGraphQLRateLimited(account, response.headers.get('retry-after'));
		}
	}

	/** Records primary GraphQL exhaustion without shortening an existing server cooldown. */
	markGraphQLRateLimited(account: RequestAccount, retryAfter: string | null = null): void {
		const key = this._key(account, 'graphql');
		const previous = this._states.get(key);
		const now = this._scheduler.now();
		const retryAfterSeconds = parseRetryAfter(retryAfter, now);
		const hinted = retryAfterSeconds !== undefined ? now + retryAfterSeconds * 1000 : previous?.resetAt;
		const blockedUntil = hinted !== undefined && hinted > now ? hinted : now + unhintedRateLimitCooldown;
		this._states.set(key, {
			...previous,
			remaining: 0,
			blockedUntil: Math.max(previous?.blockedUntil ?? 0, blockedUntil),
		});
		this._onDidChange.fire();
	}
}

/** A request queue that admits requests by the coordinator's cooldowns, reserve and waiting policy. */
export function createGitHubRequestQueue(scheduler: IRequestScheduler, rateLimits: GitHubRateLimitCoordinator, options?: Partial<RequestQueueOptions>, telemetry?: IRequestQueueTelemetry): RequestQueue {
	const waitPolicy: IRequestWaitPolicy = {
		mayWait: context => rateLimits.mayWaitForCooldown(context.account, context.resource, context.priority),
		onDidChangeDelays: rateLimits.onDidChange,
	};
	return new RequestQueue(scheduler, context => rateLimits.getAdmissionDelay(context.account, context.resource, context.priority), options, telemetry, waitPolicy);
}

export function getGitHubRestResource(url: string): string {
	const target = new URL(url);
	const path = target.pathname.replace(/^\/api\/v3(?=\/)/, '');
	if (/^\/(?:repos\/[^/]+\/[^/]+|repositories\/[^/]+)\/(?:commits\/.+\/)?check-(?:runs|suites)(?:\/|$)/.test(path)) {
		return 'checks';
	}
	if (/^\/search\/code\/?$/.test(path)) {
		return 'code_search';
	}
	if (/^\/search\/issues\/?$/.test(path) && ['semantic', 'hybrid'].includes(target.searchParams.get('search_type') ?? '')) {
		return 'semantic_search';
	}
	return path.startsWith('/search/') ? 'search' : 'core';
}

function restResourceAliases(resource: string): readonly string[] {
	switch (resource) {
		case 'checks': return ['core'];
		case 'code_search': return ['search', 'code_search_expanded'];
		case 'semantic_search': return ['search'];
		default: return [];
	}
}

/** A generic "Rate Limit Exceeded" message can also accompany non-quota 403 denials. */
export function classifyGitHubHttpRateLimit(response: Pick<Response, 'status' | 'headers'>, body?: string): 'primary' | 'secondary' | undefined {
	if (response.status !== 403 && response.status !== 429) {
		return undefined;
	}
	if (response.headers.get('x-github-secondary-rate-limited')?.toLowerCase() === 'true'
		|| /\bsecondary rate limit\b|\babuse detection mechanism\b/i.test(body ?? '')) {
		return 'secondary';
	}
	const remaining = parseHeaderNumber(response.headers.get('x-ratelimit-remaining'));
	if (response.status === 429 || remaining === 0
		|| parseRetryAfter(response.headers.get('retry-after'), 0) !== undefined
		|| remaining === undefined && /\bAPI rate limit exceeded\b/i.test(body ?? '')) {
		return 'primary';
	}
	return undefined;
}
