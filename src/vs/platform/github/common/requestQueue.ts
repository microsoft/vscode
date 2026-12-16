/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { IRequestScheduler, systemRequestScheduler } from './scheduler.js';
import { IRequestQueueTelemetry, IRequestTiming, RequestAccount, RequestContext, RequestError, RequestOutcome, RequestPriority, RequestRateLimitError, RequestTimeoutError, compareRequestPriority, requestOutcome } from './types.js';

/** Hard admission/concurrency limits and reserved capacity for interactive callers. */
export interface RequestQueueOptions {
	/** Maximum active requests across the queue; excludes queued and cooldown-waiting requests. */
	readonly maximumConcurrency: number;
	/** Maximum active requests for one case-insensitive host, across accounts and callers. */
	readonly maximumHostConcurrency: number;
	/** Maximum active requests for one host/account pair, across callers and credentials. */
	readonly maximumAccountConcurrency: number;
	/** Maximum active requests for one caller, across hosts and accounts. */
	readonly maximumCallerConcurrency: number;
	/** Maximum retained requests across the queue, including active, queued, and cooldown-waiting requests. */
	readonly maximumRequests: number;
	/** Maximum active, queued, and cooldown-waiting requests for one host/account pair. */
	readonly maximumAccountRequests: number;
	/** Maximum active, queued, and cooldown-waiting requests for one caller, across hosts and accounts. */
	readonly maximumCallerRequests: number;
	/** Slots reserved for interactive, mutation, and mutation-reconciliation work in each retained-request limit, capped at one quarter of that limit. */
	readonly reservedInteractiveRequests: number;
}

const defaultOptions: RequestQueueOptions = {
	maximumConcurrency: 12,
	maximumHostConcurrency: 12,
	maximumAccountConcurrency: 10,
	maximumCallerConcurrency: 8,
	maximumRequests: 256,
	maximumAccountRequests: 64,
	maximumCallerRequests: 64,
	reservedInteractiveRequests: 8,
};

/** Retained admission state and completion callbacks for one pending or active operation. */
interface IQueuedRequest {
	readonly context: RequestContext;
	readonly accountKey: string;
	readonly host: string;
	readonly sequence: number;
	readonly timing: IRequestTiming | undefined;
	/** The highest of {@link priorities}, which orders the request. */
	priority: RequestPriority;
	/** Every priority callers asked for the request at, since a coalesced request serves all of them. */
	readonly priorities: Set<RequestPriority>;
	readonly run: () => void;
	readonly cancel: (reason: unknown) => void;
	readonly expire: () => void;
}

/** A request's context at each of `priorities`, optionally for another resource such as a redirect target. */
function contextsAt(context: RequestContext, priorities: Iterable<RequestPriority>, resource = context.resource): RequestContext[] {
	return [...priorities].map(priority => priority === context.priority && resource === context.resource ? context : { ...context, priority, resource });
}

/** Whether a running request may still be sent, for any caller it serves, by the delays the queue admitted it by. */
export interface IRequestAdmission {
	/** How long the request would have to wait before it may be sent to `resource`, by default its own. */
	getDelay(resource?: string): number;
	/** Whether a caller of the request may wait for that delay; one that may not fails instead. */
	mayWait(resource?: string): boolean;
}

/** Which requests may spend their delay queued, for delays that only some requests should wait for. */
export interface IRequestWaitPolicy {
	/** Whether the request may wait in the queue for its delay; one that may not fails with a {@link RequestRateLimitError}. */
	mayWait(context: RequestContext): boolean;
	/** Fires when delays may have changed, so that queued requests that may not wait for them fail at once. */
	readonly onDidChangeDelays: Event<void>;
}

/** Fair bounded admission with domain-provided quota delays and optional timing diagnostics. */
export class RequestQueue extends Disposable {

	private readonly _pending: IQueuedRequest[] = [];
	private readonly _active = new Set<IQueuedRequest>();
	private readonly _lastServed = new Map<string, number>();
	private readonly _wake = this._register(new MutableDisposable());
	private readonly _options: RequestQueueOptions;
	private _sequence = 0;
	private _dispatchSequence = 0;
	private _draining = false;

	constructor(
		private readonly _scheduler: IRequestScheduler = systemRequestScheduler,
		private readonly _getDelay: (context: RequestContext) => number = () => 0,
		options: Partial<RequestQueueOptions> = {},
		private readonly _telemetry?: IRequestQueueTelemetry,
		private readonly _waitPolicy?: IRequestWaitPolicy,
	) {
		super();
		this._options = { ...defaultOptions, ...options };
		for (const [key, value] of Object.entries(this._options)) {
			if (!Number.isSafeInteger(value) || value < (key === 'reservedInteractiveRequests' ? 0 : 1)) {
				throw new RequestError(`Invalid request queue option: ${key}`, 'validation');
			}
		}
		if (_waitPolicy) {
			this._register(_waitPolicy.onDidChangeDelays(() => this._drain()));
		}
	}

	/** Calls onAdmitted synchronously only after retaining a request slot. */
	enqueue<T>(context: RequestContext, task: (cancellationToken: CancellationToken, onDispatch: () => void, admission: IRequestAdmission) => Promise<T>, onAdmitted?: () => void): Promise<T> {
		if (context.cancellationToken.isCancellationRequested) {
			return Promise.reject(new CancellationError());
		}
		if (this._store.isDisposed) {
			return Promise.reject(new RequestError('Request queue was disposed', 'unknown'));
		}
		if (!context.caller || !Number.isFinite(context.deadline)) {
			return Promise.reject(new RequestError('Invalid Request context', 'validation'));
		}
		if (context.deadline <= this._scheduler.now()) {
			return Promise.reject(new RequestTimeoutError());
		}
		const priorities = new Set([context.priority, ...context.alsoServes ?? []]);
		if (this._waitPolicy && !this._mayWait(context, priorities)) {
			const delay = this._delay(context, priorities);
			if (delay > 0) {
				return Promise.reject(new RequestRateLimitError(delay));
			}
		}
		this._drain();
		const accountKey = RequestQueue.accountKey(context.account);
		const requests = [...this._pending, ...this._active];
		const limit = (maximum: number) => maximum - (compareRequestPriority(context.priority, 'interactive') <= 0
			? 0 : Math.min(this._options.reservedInteractiveRequests, Math.floor(maximum / 4)));
		const rejection = requests.length >= limit(this._options.maximumRequests) ? 'engine'
			: requests.filter(request => request.accountKey === accountKey).length >= limit(this._options.maximumAccountRequests) ? 'account'
				: requests.filter(request => request.context.caller === context.caller).length >= limit(this._options.maximumCallerRequests) ? 'caller'
					: undefined;
		if (rejection) {
			this._telemetry?.recordRejection(rejection, context.domain);
			return Promise.reject(new RequestError('Request capacity exceeded', 'overloaded'));
		}

		return new Promise<T>((resolve, reject) => {
			const store = new DisposableStore();
			const controller = store.add(new CancellationTokenSource());
			const timing = this._telemetry?.startQueue(context);
			let settled = false;
			let dispatched = false;
			const finish = (complete: () => void, outcome: RequestOutcome) => {
				if (settled) {
					return;
				}
				settled = true;
				timing?.finish(outcome);
				store.dispose();
				const index = this._pending.indexOf(request);
				if (index >= 0) {
					this._pending.splice(index, 1);
				}
				this._active.delete(request);
				if (![...this._pending, ...this._active].some(other => other.context.caller === context.caller)) {
					this._lastServed.delete(context.caller);
				}
				complete();
				this._drain();
			};
			const checkDeadline = () => {
				if (!settled && context.deadline <= this._scheduler.now()) {
					request.expire();
				}
			};
			const request: IQueuedRequest = {
				context,
				accountKey,
				host: context.account.host.toLowerCase(),
				priority: [...priorities].reduce((highest, candidate) => compareRequestPriority(candidate, highest) < 0 ? candidate : highest),
				priorities,
				sequence: this._sequence++,
				timing,
				run: () => {
					void Promise.resolve().then(() => {
						checkDeadline();
						CancellationToken.throwIfCanceled(controller.token);
						return task(controller.token, () => {
							checkDeadline();
							CancellationToken.throwIfCanceled(controller.token);
							dispatched = true;
						}, {
							getDelay: resource => this._delay(request.context, request.priorities, resource),
							mayWait: resource => this._mayWait(request.context, request.priorities, resource),
						});
					}).then(
						value => {
							checkDeadline();
							finish(() => resolve(value), 'success');
						},
						error => {
							checkDeadline();
							finish(() => reject(error), requestOutcome(error, controller.token.isCancellationRequested));
						},
					);
				},
				cancel: reason => {
					controller.cancel();
					finish(() => reject(reason), requestOutcome(reason, true));
				},
				expire: () => request.cancel(new RequestTimeoutError(dispatched)),
			};
			store.add(context.cancellationToken.onCancellationRequested(() => request.cancel(new CancellationError())));
			store.add(this._scheduler.schedule(
				request.expire,
				context.deadline - this._scheduler.now(),
			));
			this._pending.push(request);
			onAdmitted?.();
			this._telemetry?.recordQueueSize(this._active.size, this._pending.length);
			this._drain();
		});
	}

	/** Records that a caller waits for the request at `priority`, which raises its priority if that is higher. */
	promote(cancellationToken: CancellationToken, priority: RequestPriority): void {
		for (const request of [...this._pending, ...this._active]) {
			if (request.context.cancellationToken === cancellationToken) {
				request.priorities.add(priority);
				if (compareRequestPriority(priority, request.priority) < 0) {
					request.priority = priority;
				}
			}
		}
		this._drain();
	}

	isPending(cancellationToken: CancellationToken): boolean {
		return this._pending.some(request => request.context.cancellationToken === cancellationToken);
	}

	/** Whether the request is still queued or running; one that is neither has settled, though its caller may not know yet. */
	isRetained(cancellationToken: CancellationToken): boolean {
		return this.isPending(cancellationToken) || [...this._active].some(request => request.context.cancellationToken === cancellationToken);
	}

	cancelAccount(account: RequestAccount, reason: unknown = new RequestError('Request credential was invalidated', 'authentication'), owner?: object): void {
		const accountKey = RequestQueue.accountKey(account);
		for (const request of [...this._pending, ...this._active]) {
			if (request.accountKey === accountKey && (owner === undefined || request.context.owner === owner)) {
				request.cancel(reason);
			}
		}
	}

	cancelOwner(owner: object): void {
		for (const request of [...this._pending, ...this._active]) {
			if (request.context.owner === owner) {
				request.cancel(new RequestError('Request client was disposed', 'unknown'));
			}
		}
	}

	clear(): void {
		for (const request of [...this._pending, ...this._active]) {
			request.cancel(new RequestError('Request queue was cleared', 'unknown'));
		}
		this._wake.clear();
	}

	override dispose(): void {
		super.dispose();
		this.clear();
	}

	private _drain(): void {
		if (this._store.isDisposed || this._draining) {
			return;
		}
		this._draining = true;
		try {
			this._wake.clear();
			// Wall-clock deadlines can expire before their timers fire after suspend or a clock adjustment.
			for (const request of [...this._pending, ...this._active]) {
				if (request.context.deadline <= this._scheduler.now()) {
					request.expire();
				}
			}
			// Selection and wake-up scheduling must use the same cooldown sample.
			const cooldowns = new Map<IQueuedRequest, number>();
			const getDelay = (request: IQueuedRequest): number => {
				let delay = cooldowns.get(request);
				if (delay === undefined) {
					delay = this._delay(request.context, request.priorities);
					cooldowns.set(request, delay);
					request.timing?.updateCooldown(delay);
				}
				return delay;
			};
			// A wait that starts while a request is queued would otherwise hold its slot until the wait ends.
			if (this._waitPolicy) {
				for (const request of [...this._pending]) {
					if (!this._mayWait(request.context, request.priorities)) {
						const delay = getDelay(request);
						if (delay > 0) {
							request.cancel(new RequestRateLimitError(delay));
						}
					}
				}
			}
			while (this._active.size < this._options.maximumConcurrency) {
				const index = this._nextIndex(getDelay);
				if (index < 0) {
					break;
				}
				const request = this._pending.splice(index, 1)[0];
				this._active.add(request);
				this._lastServed.set(request.context.caller, this._dispatchSequence++);
				request.timing?.start(request.priority);
				request.run();
			}
			this._telemetry?.recordQueueSize(this._active.size, this._pending.length);
			let delay = Infinity;
			for (const request of this._pending) {
				const remaining = getDelay(request);
				if (remaining > 0) {
					delay = Math.min(delay, remaining);
				}
			}
			if (Number.isFinite(delay)) {
				this._wake.value = this._scheduler.schedule(() => this._drain(), delay);
			}
		} finally {
			this._draining = false;
		}
	}

	/** A request may be sent once it may be sent at one of the priorities it serves. */
	private _delay(context: RequestContext, priorities: Iterable<RequestPriority>, resource?: string): number {
		return Math.min(...contextsAt(context, priorities, resource).map(candidate => this._getDelay(candidate)));
	}

	private _mayWait(context: RequestContext, priorities: Iterable<RequestPriority>, resource?: string): boolean {
		const waitPolicy = this._waitPolicy;
		return !waitPolicy || contextsAt(context, priorities, resource).some(candidate => waitPolicy.mayWait(candidate));
	}

	private _nextIndex(getDelay: (request: IQueuedRequest) => number): number {
		let selected = -1;
		for (let index = 0; index < this._pending.length; index++) {
			const candidate = this._pending[index];
			if (candidate.context.deadline <= this._scheduler.now()) {
				candidate.expire();
				index--;
				continue;
			}
			const active = [...this._active];
			const delay = getDelay(candidate);
			if (delay > 0
				|| active.filter(request => request.accountKey === candidate.accountKey).length >= this._options.maximumAccountConcurrency
				|| active.filter(request => request.host === candidate.host).length >= this._options.maximumHostConcurrency
				|| active.filter(request => request.context.caller === candidate.context.caller).length >= this._options.maximumCallerConcurrency) {
				continue;
			}
			if (selected < 0 || this._compare(candidate, this._pending[selected]) < 0) {
				selected = index;
			}
		}
		return selected;
	}

	private _compare(left: IQueuedRequest, right: IQueuedRequest): number {
		return compareRequestPriority(left.priority, right.priority)
			|| (this._lastServed.get(left.context.caller) ?? -1) - (this._lastServed.get(right.context.caller) ?? -1)
			|| left.sequence - right.sequence;
	}

	static accountKey(account: RequestAccount): string {
		if (account.kind === 'anonymous') {
			return `anonymous\x00${account.origin}`;
		}
		if (account.kind === 'bootstrap' && account.accountId === undefined) {
			return `bootstrap\x00${account.origin}`;
		}
		return `${account.host.toLowerCase()}\x00${account.accountId}`;
	}
}
