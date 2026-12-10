/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { LRUCache } from '../../../../base/common/map.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import type { IAgentTelemetryContext } from '../../common/agent.js';

const DEFAULT_TIMEOUT_MS = 100;
const DEFAULT_CACHE_LIMIT = 1000;

export type ModelCallTurnCorrelationOutcome = 'mappingAvailable' | 'mappingWaited' | 'waitExpired' | 'responseAlreadyForwarded';

export interface IModelCallChatIdentity {
	readonly agentSessionId: string;
	readonly chatSessionId?: string;
}

export interface IModelCallTurnCorrelationResult {
	readonly turnId: string | undefined;
	readonly outcome: ModelCallTurnCorrelationOutcome;
	readonly waitMs?: number;
	readonly agentSessionId?: string;
	readonly chatSessionId?: string;
}
export type ModelCallTurnCorrelationRecordStatus = 'recorded' | 'late' | 'duplicate' | 'conflict';

interface IRecordedModelCallOwner {
	readonly turnId: string;
	readonly chatIdentity?: IModelCallChatIdentity;
}

/** Correlates model-call response telemetry with host-remapped Agent Host turns. */
export class ModelCallTurnCorrelation {
	private readonly _turnIdsByModelCallId: LRUCache<string, IRecordedModelCallOwner>;
	private readonly _recordedTurnIdsByModelCallId: LRUCache<string, string>;
	private readonly _pendingTurnIdsByModelCallId = new Map<string, DeferredPromise<IRecordedModelCallOwner>>();
	private readonly _forwardedModelCallIdsAwaitingCorrelation: LRUCache<string, true>;
	private readonly _telemetryByModelCallId: LRUCache<string, IAgentTelemetryContext>;
	private readonly _chatIdentityByModelCallId: LRUCache<string, IModelCallChatIdentity>;
	private readonly _timeoutMs: number;

	constructor(options: { readonly timeoutMs?: number; readonly cacheLimit?: number } = {}) {
		this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const cacheLimit = options.cacheLimit ?? DEFAULT_CACHE_LIMIT;
		this._turnIdsByModelCallId = new LRUCache<string, IRecordedModelCallOwner>(cacheLimit);
		this._recordedTurnIdsByModelCallId = new LRUCache<string, string>(cacheLimit);
		this._forwardedModelCallIdsAwaitingCorrelation = new LRUCache<string, true>(cacheLimit);
		this._telemetryByModelCallId = new LRUCache<string, IAgentTelemetryContext>(cacheLimit);
		this._chatIdentityByModelCallId = new LRUCache<string, IModelCallChatIdentity>(cacheLimit);
	}

	recordTelemetryContext(modelCallId: string, context: IAgentTelemetryContext | undefined): void {
		if (context && !this._telemetryByModelCallId.has(modelCallId)) {
			this._telemetryByModelCallId.set(modelCallId, context);
		}
	}

	getTelemetryContext(modelCallId: string): IAgentTelemetryContext | undefined {
		return this._telemetryByModelCallId.get(modelCallId);
	}

	getChatIdentity(modelCallId: string): IModelCallChatIdentity | undefined {
		return this._chatIdentityByModelCallId.get(modelCallId);
	}

	clearTelemetryContexts(): void {
		this._telemetryByModelCallId.clear();
	}

	record(modelCallId: string, turnId: string, chatIdentity?: IModelCallChatIdentity): ModelCallTurnCorrelationRecordStatus {
		const recordedTurnId = this._recordedTurnIdsByModelCallId.get(modelCallId);
		if (recordedTurnId !== undefined) {
			return recordedTurnId === turnId ? 'duplicate' : 'conflict';
		}
		this._recordedTurnIdsByModelCallId.set(modelCallId, turnId);
		if (this._forwardedModelCallIdsAwaitingCorrelation.has(modelCallId)) {
			return 'late';
		}
		if (chatIdentity) {
			this._chatIdentityByModelCallId.set(modelCallId, chatIdentity);
		}
		const owner: IRecordedModelCallOwner = chatIdentity ? { turnId, chatIdentity } : { turnId };
		const pending = this._pendingTurnIdsByModelCallId.get(modelCallId);
		if (pending) {
			pending.complete(owner);
			return 'recorded';
		}
		this._turnIdsByModelCallId.set(modelCallId, owner);
		return 'recorded';
	}

	take(modelCallId: string): string | undefined {
		const owner = this._turnIdsByModelCallId.get(modelCallId);
		if (owner !== undefined) {
			this.markResponseForwarded(modelCallId);
		}
		return owner?.turnId;
	}

	getRecordedTurnId(modelCallId: string): string | undefined {
		return this._recordedTurnIdsByModelCallId.get(modelCallId);
	}

	markResponseForwarded(modelCallId: string): void {
		this._turnIdsByModelCallId.delete(modelCallId);
		this._forwardedModelCallIdsAwaitingCorrelation.set(modelCallId, true);
	}

	async wait(modelCallId: string): Promise<IModelCallTurnCorrelationResult> {
		const existing = this._turnIdsByModelCallId.get(modelCallId);
		if (existing) {
			this.markResponseForwarded(modelCallId);
			return {
				turnId: existing.turnId,
				outcome: 'mappingAvailable',
				...(existing.chatIdentity?.agentSessionId ? { agentSessionId: existing.chatIdentity.agentSessionId } : {}),
				...(existing.chatIdentity?.chatSessionId ? { chatSessionId: existing.chatIdentity.chatSessionId } : {}),
			};
		}
		if (this._forwardedModelCallIdsAwaitingCorrelation.has(modelCallId)) {
			return { turnId: undefined, outcome: 'responseAlreadyForwarded' };
		}
		let pending = this._pendingTurnIdsByModelCallId.get(modelCallId);
		if (!pending) {
			pending = new DeferredPromise<IRecordedModelCallOwner>();
			this._pendingTurnIdsByModelCallId.set(modelCallId, pending);
		}
		const stopwatch = StopWatch.create();
		const owner = await raceTimeout(pending.p, this._timeoutMs);
		const waitMs = stopwatch.elapsed();
		if (this._pendingTurnIdsByModelCallId.get(modelCallId) === pending) {
			this._pendingTurnIdsByModelCallId.delete(modelCallId);
		}
		this.markResponseForwarded(modelCallId);
		return {
			turnId: owner?.turnId,
			outcome: owner === undefined ? 'waitExpired' : 'mappingWaited',
			waitMs,
			...(owner?.chatIdentity?.agentSessionId ? { agentSessionId: owner.chatIdentity.agentSessionId } : {}),
			...(owner?.chatIdentity?.chatSessionId ? { chatSessionId: owner.chatIdentity.chatSessionId } : {}),
		};
	}
}
