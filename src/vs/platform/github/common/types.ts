/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellableFetch } from '../../../base/parts/request/common/fetch.js';


/** Host-supplied fetch implementation for one request attempt and its response body. */
export type RequestFetch = CancellableFetch;

/** Fixed API domains for request attribution, independent of callers and quota identities. */
export const gitHubRequestDomains = [
	'actions', 'automations', 'capabilities', 'checks', 'connectors', 'content', 'credentials', 'environments',
	'gists', 'issues', 'models', 'notifications', 'organizations', 'pullRequests', 'repositories', 'reviews',
	'search', 'tasks', 'users', 'other',
] as const;

export type GitHubRequestDomain = typeof gitHubRequestDomains[number];

/** Stable account quota identity at a service host, independent of its credential. */
export interface AccountHandle {
	readonly kind?: 'authenticated';
	readonly host: string;
	readonly accountId: string;
}

/** Anonymous quota identity shared by an API origin and the owning executor. */
export interface AnonymousAccount {
	readonly kind: 'anonymous';
	readonly host: string;
	readonly origin: string;
}

/** Explicit credential quota identity available before authentication has been published. */
export interface BootstrapAccount {
	readonly kind: 'bootstrap';
	readonly host: string;
	readonly origin: string;
	readonly accountId?: string;
}

/** Quota accounting identity; never a credential or authorization grant. */
export type RequestAccount = AccountHandle | AnonymousAccount | BootstrapAccount;

/** Internal scheduling lanes, ordered independently from caller authentication. */
export type RequestPriority = 'mutationReconciliation' | 'mutation' | 'interactive' | 'mergeGate' | 'visible' | 'background' | 'enrichment';

const priorityOrder: Record<RequestPriority, number> = {
	mutationReconciliation: 0,
	mutation: 1,
	interactive: 2,
	mergeGate: 3,
	visible: 4,
	background: 5,
	enrichment: 6,
};

/** Compares scheduling lanes from highest to lowest priority. */
export function compareRequestPriority(left: RequestPriority, right: RequestPriority): number {
	return priorityOrder[left] - priorityOrder[right];
}

/** Content-free transport and admission failure categories shared by API services. */
export type RequestErrorKind = 'authentication' | 'authorization' | 'notFound' | 'validation' | 'schema' | 'rateLimit' | 'network' | 'server' | 'overloaded' | 'timeout' | 'responseTooLarge' | 'malformedResponse' | 'unknown';

/** Caller attribution and an optional tighter absolute request deadline. */
export interface RequestOptions {
	readonly caller?: string;
	readonly deadline?: number;
}

/** Immutable admission context for one governed operation and its owning consumer. */
export interface RequestContext {
	readonly account: RequestAccount;
	readonly caller: string;
	readonly domain?: GitHubRequestDomain;
	readonly resource: string;
	readonly priority: RequestPriority;
	/** Further priorities the request is also sent for, such as earlier promotions of its operation; it is admitted as soon as one of them may be. */
	readonly alsoServes?: readonly RequestPriority[];
	readonly deadline: number;
	readonly cancellationToken: CancellationToken;
	readonly owner?: object;
}

/** Transport failure details without a service-specific response schema. */
export class RequestError extends Error {
	constructor(
		message: string,
		readonly kind: RequestErrorKind,
		readonly statusCode?: number,
		readonly responseBody?: string,
		readonly statusText?: string,
	) {
		super(message);
		this.name = 'RequestError';
	}

	public static isNotFound(error: unknown): boolean {
		return error instanceof RequestError && error.statusCode === 404;
	}

	public static isForbidden(error: unknown): boolean {
		return error instanceof RequestError && error.statusCode === 403;
	}

	public static isResponseTooLarge(error: unknown): boolean {
		return error instanceof RequestError && error.kind === 'responseTooLarge';
	}

	public static isRateLimited(error: unknown): boolean {
		return error instanceof RequestError && error.kind === 'rateLimit';
	}
}

/** Deadline failure that records whether a physical request may have been dispatched. */
export class RequestTimeoutError extends RequestError {
	constructor(readonly requestDispatched = false) {
		super('Request timed out', 'timeout');
	}
}

/** A rate-limit wait the request may not spend: one that exceeds its deadline, or one that automatic work does not wait for. */
export class RequestRateLimitError extends RequestError {
	constructor(readonly retryAfterMs: number) {
		super(`GitHub rate limits allow this request again in ${Math.ceil(retryAfterMs / 1000)}s`, 'rateLimit', 429);
	}
}

/** Stable completion categories for service-owned telemetry adapters. */
export type RequestOutcome = Exclude<RequestErrorKind, 'unknown'> | 'success' | 'cancelled' | 'other';

/** Timing callbacks attached only to admitted operations. */
export interface IRequestTiming {
	updateCooldown(delay: number): void;
	start(priority?: RequestPriority): void;
	finish(outcome: RequestOutcome): void;
}

/** Optional diagnostics supplied by the domain owning a request queue. */
export interface IRequestQueueTelemetry {
	startQueue(context: RequestContext): IRequestTiming | undefined;
	recordRejection(reason: 'engine' | 'account' | 'caller' | 'waiter', domain?: GitHubRequestDomain): void;
	recordQueueSize(active: number, pending: number): void;
}

export function requestOutcome(error: unknown, cancelled: boolean): RequestOutcome {
	if (error instanceof RequestError && error.kind !== 'unknown') {
		return error.kind;
	}
	return cancelled ? 'cancelled' : 'other';
}
