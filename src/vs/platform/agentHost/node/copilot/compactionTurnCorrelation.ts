/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { LRUCache } from '../../../../base/common/map.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';

const DEFAULT_TIMEOUT_MS = 100;
const DEFAULT_CACHE_LIMIT = 200;

/** `requestKind` the runtime stamps on `response.*` telemetry for compaction summarization calls. */
export const COMPACTION_REQUEST_KIND = 'conversation-compaction';

/** Whether a forwarded SDK telemetry kind describes a compaction attempt. */
export function isCompactionTelemetryKind(kind: string): boolean {
	return kind === 'session_compaction_start' || kind === 'session_compaction_complete';
}

export type CompactionTurnCorrelationOutcome = 'mappingAvailable' | 'mappingWaited' | 'waitExpired' | 'noOwningTurn';

export interface ICompactionChatIdentity {
	readonly agentSessionId: string;
	readonly chatSessionId?: string;
}

export interface ICompactionTurnCorrelationResult {
	readonly turnId: string | undefined;
	readonly outcome: CompactionTurnCorrelationOutcome;
	readonly waitMs?: number;
	readonly agentSessionId?: string;
	readonly chatSessionId?: string;
}

/** A forwarded compaction row's correlation, including the outcomes decided before the correlator is consulted. */
export interface IForwardedCompactionCorrelation {
	readonly turnId: string | undefined;
	readonly outcome: CompactionTurnCorrelationOutcome | 'missingAttemptId' | 'sessionNotFound';
	readonly waitMs?: number;
}

interface IRecordedCompactionOwner {
	readonly turnId: string | null;
	readonly chatIdentity?: ICompactionChatIdentity;
}

interface IPendingCompactionOwner {
	readonly deferred: DeferredPromise<IRecordedCompactionOwner>;
	waiters: number;
}

/**
 * Correlates forwarded compaction telemetry with the Agent Host turn that owned
 * the compaction, keyed by the SDK's `compactionAttemptId`.
 *
 * The owner is recorded from the session's `session.compaction_start` event,
 * which travels on a different channel than the runtime's telemetry, so a
 * telemetry row may briefly arrive first and waits for it. The start and
 * completion rows of one attempt can wait together, each with its own budget,
 * so the shared pending entry outlives any one waiter that gives up: an owner
 * recorded within a remaining waiter's budget must still reach it.
 */
export class CompactionTurnCorrelation {
	/** `turnId: null` records a compaction that no turn owned, e.g. one that ran between turns. */
	private readonly _ownersByAttemptId: LRUCache<string, IRecordedCompactionOwner>;
	private readonly _pendingByAttemptId = new Map<string, IPendingCompactionOwner>();
	private readonly _timeoutMs: number;

	constructor(options: { readonly timeoutMs?: number; readonly cacheLimit?: number } = {}) {
		this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this._ownersByAttemptId = new LRUCache<string, IRecordedCompactionOwner>(options.cacheLimit ?? DEFAULT_CACHE_LIMIT);
	}

	/** Records the owner of a compaction attempt. The first owner recorded is retained. */
	record(attemptId: string, turnId: string | undefined, chatIdentity?: ICompactionChatIdentity): void {
		// `get` also refreshes the attempt's recency, so a later record keeps it from eviction.
		if (this._ownersByAttemptId.get(attemptId) !== undefined) {
			return;
		}
		const owner: IRecordedCompactionOwner = chatIdentity ? { turnId: turnId ?? null, chatIdentity } : { turnId: turnId ?? null };
		this._ownersByAttemptId.set(attemptId, owner);
		const pending = this._pendingByAttemptId.get(attemptId);
		if (pending) {
			this._pendingByAttemptId.delete(attemptId);
			pending.deferred.complete(owner);
		}
	}

	async resolve(attemptId: string): Promise<ICompactionTurnCorrelationResult> {
		const recorded = this._ownersByAttemptId.get(attemptId);
		if (recorded !== undefined) {
			const identity = {
				...(recorded.chatIdentity?.agentSessionId ? { agentSessionId: recorded.chatIdentity.agentSessionId } : {}),
				...(recorded.chatIdentity?.chatSessionId ? { chatSessionId: recorded.chatIdentity.chatSessionId } : {}),
			};
			return recorded.turnId === null
				? { turnId: undefined, outcome: 'noOwningTurn', ...identity }
				: { turnId: recorded.turnId, outcome: 'mappingAvailable', ...identity };
		}
		let pending = this._pendingByAttemptId.get(attemptId);
		if (!pending) {
			pending = { deferred: new DeferredPromise<IRecordedCompactionOwner>(), waiters: 0 };
			this._pendingByAttemptId.set(attemptId, pending);
		}
		pending.waiters++;
		const stopwatch = StopWatch.create();
		const owner = await raceTimeout(pending.deferred.p, this._timeoutMs);
		const waitMs = stopwatch.elapsed();
		if (--pending.waiters === 0 && this._pendingByAttemptId.get(attemptId) === pending) {
			this._pendingByAttemptId.delete(attemptId);
		}
		if (owner === undefined) {
			return { turnId: undefined, outcome: 'waitExpired', waitMs };
		}
		const identity = {
			...(owner.chatIdentity?.agentSessionId ? { agentSessionId: owner.chatIdentity.agentSessionId } : {}),
			...(owner.chatIdentity?.chatSessionId ? { chatSessionId: owner.chatIdentity.chatSessionId } : {}),
		};
		return owner.turnId === null
			? { turnId: undefined, outcome: 'noOwningTurn', waitMs, ...identity }
			: { turnId: owner.turnId, outcome: 'mappingWaited', waitMs, ...identity };
	}
}
