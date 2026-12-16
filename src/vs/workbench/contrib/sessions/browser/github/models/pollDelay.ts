/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { stringHash } from '../../../../../../base/common/hash.js';
import { GitHubRequestRateLimitError } from '../../../../../../platform/github/common/githubTypes.js';

/**
 * Returns the delay between two polls of one model, at least `minimumMs`, such as a rate-limit wait. The key adds a
 * stable offset of up to half the interval so that the many models polled at the same time, or refused by the same
 * rate limit, do not all issue their requests in the same instant and overflow the request queue.
 */
export function getStaggeredPollDelay(key: string, intervalMs: number, minimumMs = 0): number {
	const delay = Math.max(intervalMs, minimumMs);
	const spread = Math.floor(intervalMs / 2);
	if (spread <= 0) {
		return delay;
	}
	// Keys that differ in a trailing digit hash to adjacent values, so mix the bits (murmur3 finalizer).
	let hash = stringHash(key, 0);
	hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
	hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
	hash ^= hash >>> 16;
	return delay + (hash >>> 0) % spread;
}

/**
 * Schedules a model's automatic polls, which wait while GitHub's rate limits refuse its refreshes. The wait is a deadline:
 * a refusal defers a poll that is already scheduled, polling that starts or restarts meanwhile keeps it, and a successful
 * refresh or reading for another client returns a deferred poll to the model's cadence.
 */
export class RateLimitedPolling {

	private _notBefore = 0;

	constructor(
		private readonly _timer: RunOnceScheduler,
		/** Staggers the polls of models polled together. */
		private readonly _key: string,
		private readonly _intervalMs: number,
		/** Whether polls are staggered while no refusal defers them; models that poll rarely need not be. */
		private readonly _staggered = true,
	) { }

	/** Schedules the next poll after `intervalMs`, by default the model's interval, and no sooner than a refusal lifts. */
	schedule(intervalMs = this._intervalMs): void {
		const wait = Math.max(0, this._notBefore - Date.now());
		this._timer.schedule(wait > 0 || this._staggered ? getStaggeredPollDelay(this._key, intervalMs, wait) : intervalMs);
	}

	/**
	 * Handles a failed refresh. Returns how long GitHub's rate limits refuse it, which defers automatic polls if the refresh
	 * is still `current`, or `undefined` for any other failure.
	 */
	refused(error: unknown, current: boolean): number | undefined {
		if (!(error instanceof GitHubRequestRateLimitError)) {
			return undefined;
		}
		if (current) {
			this._notBefore = Date.now() + error.retryAfterMs;
			// Polling may have been scheduled before the refusal arrived, for example right after a refresh it did not wait for.
			if (this._timer.isScheduled()) {
				this.schedule();
			}
		}
		return error.retryAfterMs;
	}

	/** Ends a wait, after a successful refresh or once the model reads for another client. */
	reset(): void {
		const deferred = this._notBefore > Date.now();
		this._notBefore = 0;
		if (deferred && this._timer.isScheduled()) {
			this.schedule();
		}
	}
}
