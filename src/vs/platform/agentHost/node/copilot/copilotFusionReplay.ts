/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { SessionEvent, SessionEventPayload } from '@microsoft/copilot-sdk';
import { readToolCallMeta } from '../../common/meta/agentToolCallMeta.js';
import { ResponsePartKind, ToolCallStatus, type ResponsePart, type ToolCallResponsePart } from '../../common/state/sessionState.js';
import { CopilotFusionProgress, getFusionPhaseToolCallId, withoutFusionPassSavedOutput, type CopilotFusionEvent, type ICopilotFusionProgressUpdate } from './copilotFusionProgress.js';
import { CopilotFusionRequestCorrelation, getFusionEventKey, getFusionEventSdkTurnId, isSyntheticUserMessage } from './copilotFusionEventIdentity.js';

/** Owns replayed Fusion workflows across root turn boundaries, including routing before a user message. */
export class FusionReplayState {
	private readonly _progress = new CopilotFusionProgress();
	private readonly _eventTurns = new Map<string, number>();
	private readonly _rejectedEventKeys = new Set<string>();
	private readonly _updates: ICopilotFusionProgressUpdate[] = [];
	private readonly _requestIdsBySdkTurnId = new Map<string, string | undefined>();
	private readonly _ancestryRequestIds = new Map<string, string>();
	private readonly _seenRequestIds = new Set<string>();
	private readonly _cancelledRequestIds = new Set<string>();
	private _requestId: string | undefined;
	private _pendingRequestId: string | undefined;
	private _turn = 0;
	private _pendingTurn = false;
	private _requiresCorrelation = false;
	/** The pass rows of the current turn's runs, in order, when passes show inline. */
	private readonly _passRowIds: string[] = [];
	/** A run that committed its answer, so the answer can be placed under the pass it came from. */
	private _commit: { readonly fusionId: string; readonly finalSourcePhaseId: string } | undefined;
	/** The pass each stop cancelled, as it started, by the stop's event. */
	private readonly _passesCancelledByStop = new Map<string, SessionEventPayload<'assistant.fusion_phase_started'>>();
	/** The saved output each pass gave up under its row to the answer it committed, by row. */
	private readonly _committedPassOutputs = new Map<string, string>();

	/** Index durable request correlations before applying routing that precedes its user message. */
	constructor(events: readonly SessionEvent[] = [], options?: { readonly inlinePasses?: boolean }) {
		// Runs rebuilt from history show their passes the way the setting says now, each with its saved final output.
		this._progress.setInlinePasses(!!options?.inlinePasses);
		this._progress.setSavedOutput(true);
		const requestIdsByInteractionId = new Map<string, string>();
		const fusionRequests = new CopilotFusionRequestCorrelation();
		const seenFusions = new Set<string>();
		for (const event of events) {
			if (event.type === 'user.message' && !event.agentId && !isSyntheticUserMessage(event)) {
				const precedingResolution = fusionRequests.getPrecedingResolution(event);
				if (precedingResolution) {
					const key = `fusion:${precedingResolution.fusionId}`;
					if (!this._ancestryRequestIds.has(key)) {
						this._ancestryRequestIds.set(key, event.id);
					}
				}
				if (event.data.interactionId) {
					requestIdsByInteractionId.set(event.data.interactionId, event.id);
				}
				if (event.data.turnId) {
					this._recordSdkTurn(event.data.turnId, event.id);
				}
			}
			if (event.type === 'session.fusion_resolved' && !event.agentId) {
				fusionRequests.observe(event, seenFusions.has(event.data.fusionId));
				seenFusions.add(event.data.fusionId);
			} else {
				fusionRequests.observe(event);
			}
		}
		let requestId: string | undefined;
		for (const event of events) {
			if (event.agentId) {
				continue;
			}
			if (event.type === 'user.message' && !isSyntheticUserMessage(event)) {
				requestId = event.id;
			} else if (event.type === 'abort' || event.type === 'session.idle') {
				requestId = undefined;
			} else if (event.type === 'assistant.turn_start') {
				const interactionOwner = event.data.interactionId ? requestIdsByInteractionId.get(event.data.interactionId) : undefined;
				if (interactionOwner === undefined && this._requestIdsBySdkTurnId.has(event.data.turnId)) {
					continue;
				}
				const owner = interactionOwner ?? requestId;
				if (owner !== undefined) {
					this._recordSdkTurn(event.data.turnId, owner);
				}
			}
		}
		this._indexPassesCancelledByStop(events);
	}

	/**
	 * History keeps no event for a pass starting, and the runtime records the pass a stop cancelled just after the stop.
	 * So that the stop closes that pass as Stopped, as it did live, the replay starts it again right before the stop.
	 */
	private _indexPassesCancelledByStop(events: readonly SessionEvent[]): void {
		const patterns = new Map<string, SessionEventPayload<'session.fusion_resolved'>['data']['pattern']>();
		let stop: string | undefined;
		for (const event of events) {
			if (event.agentId) {
				continue;
			}
			if (event.type === 'session.fusion_resolved') {
				patterns.set(event.data.fusionId, event.data.pattern);
			} else if (event.type === 'abort') {
				stop = event.id;
			} else if (event.type === 'user.message' && !isSyntheticUserMessage(event)) {
				stop = undefined;
			} else if (stop !== undefined && event.type === 'assistant.fusion_phase_failed' && event.data.status === 'cancelled') {
				const d = event.data;
				const pattern = patterns.get(d.fusionId);
				const startedAt = Date.parse(event.timestamp) - (d.durationMs ?? 0);
				if (pattern && Number.isFinite(startedAt)) {
					this._passesCancelledByStop.set(stop, {
						type: 'assistant.fusion_phase_started',
						id: `${event.id}:started`,
						parentId: null,
						ephemeral: true,
						timestamp: new Date(startedAt).toISOString(),
						data: { fusionId: d.fusionId, phaseId: d.phaseId, phaseKind: d.phaseKind, role: d.role, conversationScope: d.conversationScope, model: d.model, pattern, ...(d.reasoningEffort ? { reasoningEffort: d.reasoningEffort } : {}) },
					});
				}
				stop = undefined;
			}
		}
	}

	private _recordSdkTurn(sdkTurnId: string, requestId: string): void {
		const previous = this._requestIdsBySdkTurnId.get(sdkTurnId);
		this._requestIdsBySdkTurnId.set(sdkTurnId, this._requestIdsBySdkTurnId.has(sdkTurnId) && previous !== requestId ? undefined : requestId);
	}

	observe(event: CopilotFusionEvent, context: { readonly requestActive: boolean; readonly hasTurn: boolean }): void {
		if (event.agentId) {
			return;
		}
		const routing = event.type === 'session.fusion_route_started' || event.type === 'session.fusion_route_failed';
		const key = getFusionEventKey(event);
		const eventTurn = this._eventTurns.get(key);
		if (this._rejectedEventKeys.has(key) || (eventTurn !== undefined && eventTurn !== this._turn)) {
			return;
		}
		if (eventTurn !== undefined && !this._pendingTurn && this._requestId !== undefined && this._cancelledRequestIds.has(this._requestId)) {
			return;
		}
		const sdkTurnId = getFusionEventSdkTurnId(event);
		let owner = sdkTurnId ? this._requestIdsBySdkTurnId.get(sdkTurnId) : undefined;
		// Ancestry recovers early routing, but cannot take a workflow from an active or established request.
		if (sdkTurnId && !this._requestIdsBySdkTurnId.has(sdkTurnId) && eventTurn === undefined && !context.requestActive) {
			owner = this._ancestryRequestIds.get(key);
		}
		if (owner !== undefined) {
			// Reject a cancelled/earlier owner or ownership conflicting with the pending request.
			if (this._cancelledRequestIds.has(owner) || (this._seenRequestIds.has(owner) && owner !== this._requestId)
				|| (this._pendingRequestId !== undefined && owner !== this._pendingRequestId)) {
				this._rejectedEventKeys.add(key);
				return;
			}
		} else if (eventTurn === undefined && this._requiresCorrelation) {
			// An active request still cannot claim an unowned event delayed across cancellation.
			return;
		}
		// Known future ownership distinguishes early routing from an earlier request's late event.
		const upcomingRequest = owner !== undefined && owner !== this._requestId && !this._seenRequestIds.has(owner);
		if (eventTurn === undefined && !this._pendingTurn
			&& (upcomingRequest || (!context.requestActive && owner === undefined
				&& (!context.hasTurn || routing || event.type === 'session.fusion_resolved')))) {
			this._advanceTurn();
			this._pendingTurn = true;
			this._pendingRequestId = owner;
		}
		if (this._pendingTurn && owner !== undefined) {
			this._pendingRequestId = owner;
		}
		this._eventTurns.set(key, this._turn);
		const update = this._progress.accept(event);
		if (event.type === 'session.fusion_completed' && event.data.finalSourcePhaseId && this._progress.inlinePasses) {
			this._commit = { fusionId: event.data.fusionId, finalSourcePhaseId: event.data.finalSourcePhaseId };
		}
		if (!event.ephemeral) {
			this._append(update);
		}
	}

	beginTurn(requestId: string): void {
		if (!this._pendingTurn || (this._pendingRequestId !== undefined && this._pendingRequestId !== requestId)) {
			this._advanceTurn();
		}
		this._requestId = requestId;
		this._seenRequestIds.add(requestId);
		this._pendingTurn = false;
		this._pendingRequestId = undefined;
	}

	interrupt(timestamp?: string, stopEventId?: string): void {
		this._requiresCorrelation = true;
		if (this._requestId !== undefined && !this._pendingTurn) {
			this._cancelledRequestIds.add(this._requestId);
		}
		const cancelled = stopEventId !== undefined && this._progress.inlinePasses && !this._progress.hasRunningPhase ? this._passesCancelledByStop.get(stopEventId) : undefined;
		if (cancelled) {
			this._progress.accept(cancelled);
		}
		this._append(this._progress.interrupt(timestamp));
	}

	/** Applies buffered progress only once its owning root turn has begun. */
	drain(parts: ResponsePart[]): boolean {
		if (this._pendingTurn) {
			return false;
		}
		let changed = false;
		const commit = this._commit;
		this._commit = undefined;
		// A run's own closing notices follow its answer and the passes after it.
		const notices: ResponsePart[] = [];
		for (const update of this._updates.splice(0)) {
			changed = true;
			if (update.part) {
				(commit ? notices : parts).push(update.part);
			}
			if (update.phase?.presentation === 'childChat' || update.phase?.presentation === 'pass') {
				const toolCall = update.phase.toolCall;
				const part: ResponsePart = { kind: ResponsePartKind.ToolCall, toolCall };
				const index = parts.findIndex(existing => existing.kind === ResponsePartKind.ToolCall && existing.toolCall.toolCallId === toolCall.toolCallId);
				if (index < 0) {
					parts.push(part);
				} else {
					parts[index] = part;
				}
				if (update.phase.presentation === 'pass' && !this._passRowIds.includes(toolCall.toolCallId)) {
					this._passRowIds.push(toolCall.toolCallId);
				}
			}
		}
		if (commit) {
			changed = this._placeCommittedAnswer(parts, commit) || changed;
		}
		parts.push(...notices);
		return changed;
	}

	/** The saved output a pass's row gave up to the answer the pass committed, which the pass's own chat still holds. */
	getCommittedPassOutput(toolCallId: string): string | undefined {
		return this._committedPassOutputs.get(toolCallId);
	}

	/**
	 * The runtime records a run's committed answer after every pass's outcome, so it is rebuilt below the last pass.
	 * It belongs under the pass it came from, as it showed live: passes that ran after that one, such as the review
	 * that approved it or a fix that failed, move below the answer, and the pass's saved output gives way to it under its row.
	 */
	private _placeCommittedAnswer(parts: ResponsePart[], commit: { readonly fusionId: string; readonly finalSourcePhaseId: string }): boolean {
		const answerId = getFusionPhaseToolCallId(commit.fusionId, commit.finalSourcePhaseId);
		const rowIndexes: number[] = [];
		parts.forEach((part, index) => {
			if (part.kind === ResponsePartKind.ToolCall && this._passRowIds.includes(part.toolCall.toolCallId)) {
				rowIndexes.push(index);
			}
		});
		const answerIndex = rowIndexes.find(index => (parts[index] as ToolCallResponsePart).toolCall.toolCallId === answerId);
		const lastRowIndex = rowIndexes.at(-1);
		this._passRowIds.length = 0;
		if (answerIndex === undefined || lastRowIndex === undefined || lastRowIndex === parts.length - 1) {
			return false;
		}
		const answer = parts.splice(lastRowIndex + 1);
		const later: ResponsePart[] = [];
		for (const index of rowIndexes.filter(index => index > answerIndex).reverse()) {
			later.unshift(...parts.splice(index, 1));
		}
		const answerRow = parts[answerIndex] as ToolCallResponsePart;
		if (answerRow.toolCall.status === ToolCallStatus.Completed || answerRow.toolCall.status === ToolCallStatus.Running) {
			const phase = readToolCallMeta(answerRow.toolCall).fusionPhase;
			if (phase?.outputSaved && phase.output) {
				this._committedPassOutputs.set(answerRow.toolCall.toolCallId, phase.output);
			}
			parts[answerIndex] = { ...answerRow, toolCall: withoutFusionPassSavedOutput(answerRow.toolCall) };
		}
		parts.push(...answer, ...later);
		return true;
	}

	private _append(update: ICopilotFusionProgressUpdate | undefined): void {
		if (update && (update.part || update.phase)) {
			this._updates.push(update);
		}
	}

	private _advanceTurn(): void {
		this._progress.reset();
		this._updates.length = 0;
		this._passRowIds.length = 0;
		this._commit = undefined;
		this._turn++;
	}
}
