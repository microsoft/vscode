/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { LRUCache } from '../../../../base/common/map.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import type { IAgentTelemetryContext } from '../../common/agent.js';
import type { ITelemetryChatIdentity } from '../../common/agentTelemetryCorrelation.js';

const DEFAULT_TIMEOUT_MS = 100;
const DEFAULT_CACHE_LIMIT = 1000;

export type ModelCallTurnCorrelationOutcome = 'mappingAvailable' | 'mappingWaited' | 'waitExpired' | 'responseAlreadyForwarded';

export interface IModelCallTurnOwner {
	readonly turnId: string;
	readonly chatIdentity?: ITelemetryChatIdentity;
}

export interface IModelCallTurnCorrelationResult {
	readonly turnId: string | undefined;
	readonly outcome: ModelCallTurnCorrelationOutcome;
	readonly waitMs?: number;
	readonly chatIdentity?: ITelemetryChatIdentity;
}
export type ModelCallTurnCorrelationRecordStatus = 'recorded' | 'late' | 'duplicate' | 'conflict';

/** Correlates model-call response telemetry with host-remapped Agent Host turns. */
export class ModelCallTurnCorrelation {
	private readonly _ownersByModelCallId: LRUCache<string, IModelCallTurnOwner>;
	private readonly _recordedTurnIdsByModelCallId: LRUCache<string, string>;
	private readonly _pendingOwnersByModelCallId = new Map<string, DeferredPromise<IModelCallTurnOwner>>();
	private readonly _forwardedModelCallIdsAwaitingCorrelation: LRUCache<string, true>;
	private readonly _telemetryByModelCallId: LRUCache<string, IAgentTelemetryContext>;
	private readonly _timeoutMs: number;

	constructor(options: { readonly timeoutMs?: number; readonly cacheLimit?: number } = {}) {
		this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const cacheLimit = options.cacheLimit ?? DEFAULT_CACHE_LIMIT;
		this._ownersByModelCallId = new LRUCache<string, IModelCallTurnOwner>(cacheLimit);
		this._recordedTurnIdsByModelCallId = new LRUCache<string, string>(cacheLimit);
		this._forwardedModelCallIdsAwaitingCorrelation = new LRUCache<string, true>(cacheLimit);
		this._telemetryByModelCallId = new LRUCache<string, IAgentTelemetryContext>(cacheLimit);
	}

	recordTelemetryContext(modelCallId: string, context: IAgentTelemetryContext | undefined): void {
		if (context && !this._telemetryByModelCallId.has(modelCallId)) {
			this._telemetryByModelCallId.set(modelCallId, context);
		}
	}

	getTelemetryContext(modelCallId: string): IAgentTelemetryContext | undefined {
		return this._telemetryByModelCallId.get(modelCallId);
	}

	clearTelemetryContexts(): void {
		this._telemetryByModelCallId.clear();
	}

	record(modelCallId: string, turnId: string, chatIdentity?: ITelemetryChatIdentity): ModelCallTurnCorrelationRecordStatus {
		const recordedTurnId = this._recordedTurnIdsByModelCallId.get(modelCallId);
		if (recordedTurnId !== undefined) {
			return recordedTurnId === turnId ? 'duplicate' : 'conflict';
		}
		this._recordedTurnIdsByModelCallId.set(modelCallId, turnId);
		if (this._forwardedModelCallIdsAwaitingCorrelation.has(modelCallId)) {
			return 'late';
		}
		const owner: IModelCallTurnOwner = chatIdentity ? { turnId, chatIdentity } : { turnId };
		const pending = this._pendingOwnersByModelCallId.get(modelCallId);
		if (pending) {
			pending.complete(owner);
			return 'recorded';
		}
		this._ownersByModelCallId.set(modelCallId, owner);
		return 'recorded';
	}

	take(modelCallId: string): IModelCallTurnOwner | undefined {
		const owner = this._ownersByModelCallId.get(modelCallId);
		if (owner !== undefined) {
			this.markResponseForwarded(modelCallId);
		}
		return owner;
	}

	getRecordedTurnId(modelCallId: string): string | undefined {
		return this._recordedTurnIdsByModelCallId.get(modelCallId);
	}

	markResponseForwarded(modelCallId: string): void {
		this._ownersByModelCallId.delete(modelCallId);
		this._forwardedModelCallIdsAwaitingCorrelation.set(modelCallId, true);
	}

	async wait(modelCallId: string): Promise<IModelCallTurnCorrelationResult> {
		const existing = this.take(modelCallId);
		if (existing) {
			return {
				turnId: existing.turnId,
				outcome: 'mappingAvailable',
				...(existing.chatIdentity ? { chatIdentity: existing.chatIdentity } : {}),
			};
		}
		if (this._forwardedModelCallIdsAwaitingCorrelation.has(modelCallId)) {
			return { turnId: undefined, outcome: 'responseAlreadyForwarded' };
		}
		let pending = this._pendingOwnersByModelCallId.get(modelCallId);
		if (!pending) {
			pending = new DeferredPromise<IModelCallTurnOwner>();
			this._pendingOwnersByModelCallId.set(modelCallId, pending);
		}
		const stopwatch = StopWatch.create();
		const owner = await raceTimeout(pending.p, this._timeoutMs);
		const waitMs = stopwatch.elapsed();
		if (this._pendingOwnersByModelCallId.get(modelCallId) === pending) {
			this._pendingOwnersByModelCallId.delete(modelCallId);
		}
		this.markResponseForwarded(modelCallId);
		return {
			turnId: owner?.turnId,
			outcome: owner === undefined ? 'waitExpired' : 'mappingWaited',
			waitMs,
			...(owner?.chatIdentity ? { chatIdentity: owner.chatIdentity } : {}),
		};
	}
}
