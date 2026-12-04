/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../base/common/uuid.js';
import { ActionType } from '../common/state/sessionActions.js';
import { JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';
import { requireMaterializedTurn } from '../common/state/sessionState.js';
import type { ChatTurnsLoadedAction, ChatTurnsMaterializedAction } from '../common/state/protocol/actions.js';
import type { ActiveTurn, MaterializedTurn, Turn, TurnBase } from '../common/state/protocol/state.js';
import { DEFAULT_MAX_REASSEMBLY_BYTES } from '../common/webPubSub/chunking.js';

const pageBytes = 4 * 1024 * 1024;
// Includes room for the JSON-RPC envelope, sequence, and cursor.
const maximumBytes = DEFAULT_MAX_REASSEMBLY_BYTES - 1024;

function prompt(turn: Turn): TurnBase {
	const { responseParts: _omitted, ...rest } = requireMaterializedTurn(turn);
	return rest;
}

export class ChatSnapshotTooLargeError extends ProtocolError {
	constructor(message: string) {
		super(JsonRpcErrorCodes.InternalError, message);
	}
}

export function getChatTurnRange(turns: readonly Turn[], turnId: string, endTurnId: string | undefined, firstVisible = 0): [number, number] {
	const start = turns.findIndex(turn => turn.id === turnId);
	const end = endTurnId === undefined ? start : turns.findIndex(turn => turn.id === endTurnId);
	if (start < firstVisible || end < start) {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid deferred turn range');
	}
	return [start, end];
}

/** A connection's view of retained turns. Never stored in authoritative state. */
export class ChatHistoryView {
	private _deferred = new Set<string>();
	private _hidden = 0;
	private _boundary: Turn | undefined;
	private _cursor: string | undefined;
	private _length = 0;
	private _lastTurn: WeakRef<Turn> | undefined;
	private _lastDeferredPrompt: TurnBase | undefined;
	private _lastPrivateSeq = Infinity;
	private readonly _count: number;

	constructor(readonly requestedCount: number | undefined, private readonly _project: <T extends Turn>(turn: T) => T, readonly supportsDeferred: boolean) {
		const count = requestedCount === undefined ? 10 : requestedCount;
		if (!Number.isSafeInteger(count) || count < 0) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid chat view turn count');
		}
		this._count = Math.min(100, Math.max(1, count));
	}

	get hiddenCount(): number { return this._hidden; }

	recordPrivateDelivery(serverSeq: number): void {
		this._lastPrivateSeq = serverSeq;
	}

	resume(previous: ChatHistoryView, turns: readonly Turn[], lastSeen: number): boolean {
		if (lastSeen < previous._lastPrivateSeq || turns.length < previous._length || turns[previous._hidden - 1] !== previous._boundary
			|| turns[previous._length - 1] !== previous._lastTurn?.deref()) {
			return false;
		}
		this._lastPrivateSeq = previous._lastPrivateSeq;
		this._cursor = previous._cursor;
		this._hidden = previous._hidden;
		this._boundary = previous._boundary;
		this._deferred = new Set(previous._deferred);
		this.observeTurns(turns);
		return true;
	}

	baseline(turns: readonly Turn[], snapshotBytes: number) {
		this._deferred.clear();
		return this._page(turns, turns.length, snapshotBytes, 'snapshot');
	}

	fetch(turns: readonly Turn[], cursor: string | undefined, envelopeBytes: number) {
		if ((cursor !== undefined && cursor !== this._cursor) || turns[this._hidden - 1] !== this._boundary) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Unrecognized fetchTurns cursor; resubscribe to the chat');
		}
		return this._page(turns, this._hidden, envelopeBytes);
	}

	materialize(turns: readonly Turn[], turnId: string, endTurnId: string | undefined, envelopeBytes: number, send: (action: ChatTurnsMaterializedAction) => void): void {
		const [start, end] = getChatTurnRange(turns, turnId, endTurnId, this._hidden);
		let batch: MaterializedTurn[] = [];
		let bytes = envelopeBytes;
		const flush = () => {
			if (batch.length) {
				send({ type: ActionType.ChatTurnsMaterialized, turns: batch });
				for (const turn of batch) {
					this._deferred.delete(turn.id);
				}
				batch = [];
				bytes = envelopeBytes;
			}
		};
		for (let i = start; i <= end; i++) {
			const turn = turns[i];
			if (!this._deferred.has(turn.id)) {
				continue;
			}
			const { projected, turnBytes } = this._materializedTurn(requireMaterializedTurn(turn), envelopeBytes);
			if (bytes + turnBytes > pageBytes) {
				flush();
			}
			batch.push(projected);
			bytes += turnBytes;
		}
		flush();
	}

	/** Once the host resumes a turn, its responses live on the active turn rather than in history. */
	materializeBeforeResume(active: ActiveTurn, envelopeBytes: number): ChatTurnsMaterializedAction | undefined {
		if (this._lastDeferredPrompt?.id !== active.id || !this._deferred.has(active.id)) {
			return undefined;
		}
		const { projected } = this._materializedTurn({ ...this._lastDeferredPrompt, responseParts: active.responseParts }, envelopeBytes);
		this._deferred.delete(active.id);
		return { type: ActionType.ChatTurnsMaterialized, turns: [projected] };
	}

	private _materializedTurn(turn: MaterializedTurn, envelopeBytes: number) {
		const projected = this._project(turn);
		const turnBytes = Buffer.byteLength(JSON.stringify(projected)) + 1;
		if (turnBytes + envelopeBytes > maximumBytes) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Chat turn exceeds the transport message size limit');
		}
		return { projected, turnBytes };
	}

	/** Prepending retained history must not push an unbounded load, or create a gap in the displayed suffix. */
	prepend(turns: readonly Turn[], envelopeBytes: number) {
		return this._page(turns, this._hidden + turns.length - this._length, envelopeBytes, 'notification');
	}

	truncate(turns: readonly Turn[], target: string | undefined): boolean {
		this.observeTurns(turns);
		if (target === undefined) {
			this._setBoundary(turns, 0);
			this._deferred.clear();
		} else if (this._deferred.size) {
			this._deferred = new Set(turns.filter(turn => this._deferred.has(turn.id)).map(turn => turn.id));
		}
		return target !== undefined && turns.length <= this._hidden && turns.at(-1)?.id === target;
	}

	rebaseline(turns: readonly Turn[], envelopeBytes: number) {
		return this._page(turns, turns.length, envelopeBytes, 'notification');
	}

	observeTurns(turns: readonly Turn[]): void {
		const last = turns.at(-1);
		const deferred = !!last && this._deferred.has(last.id);
		if (last !== this._lastTurn?.deref() || deferred !== !!this._lastDeferredPrompt) {
			this._lastTurn = last && new WeakRef(last);
			this._lastDeferredPrompt = deferred ? prompt(last) : undefined;
		}
		this._length = turns.length;
	}

	private _setBoundary(turns: readonly Turn[], start: number): void {
		this._hidden = start;
		this._boundary = turns[start - 1];
		this._cursor = start > 0 ? generateUuid() : undefined;
		this.observeTurns(turns);
	}

	/** Reserve room for every prompt, then spend the remaining budget on the newest responses. */
	private _withDeferredTurns(turns: readonly Turn[], end: number, bytes: number): ChatTurnsLoadedAction | undefined {
		const page: Turn[] = [];
		for (let i = 0; i < end; i++) {
			const deferred = this._project({ ...prompt(turns[i]), isDeferred: true } as const);
			bytes += Buffer.byteLength(JSON.stringify(deferred)) + 1;
			if (bytes > maximumBytes) {
				return undefined;
			}
			page.push(deferred);
		}
		let start = end;
		while (start > Math.max(0, end - this._count)) {
			const full = this._project(turns[start - 1]);
			bytes += Buffer.byteLength(JSON.stringify(full)) - Buffer.byteLength(JSON.stringify(page[start - 1]));
			if (bytes > maximumBytes || (start < end && bytes > pageBytes)) {
				break;
			}
			page[--start] = full;
		}
		for (let i = 0; i < end; i++) {
			if (i < start) {
				this._deferred.add(turns[i].id);
			} else {
				this._deferred.delete(turns[i].id);
			}
		}
		this._setBoundary(turns, 0);
		return { type: ActionType.ChatTurnsLoaded, turns: page };
	}

	private _page(turns: readonly Turn[], end: number, bytes: number, kind: 'fetch' | 'snapshot' | 'notification' = 'fetch'): ChatTurnsLoadedAction {
		if (bytes > maximumBytes) {
			throw new ChatSnapshotTooLargeError('Chat snapshot exceeds the transport message size limit without history');
		}
		if (this.supportsDeferred && kind !== 'fetch') {
			const page = this._withDeferredTurns(turns, end, bytes);
			if (page) {
				return page;
			}
			if (kind === 'snapshot' && this.requestedCount === undefined) {
				throw new ChatSnapshotTooLargeError('Chat prompts exceed the transport message size limit; subscribe with view.turns');
			}
		}
		const page: Turn[] = [];
		let start = end;
		while (start > 0 && page.length < this._count) {
			const turn = this._project(turns[start - 1]);
			const turnBytes = Buffer.byteLength(JSON.stringify(turn)) + 1;
			if (page.length && bytes + turnBytes > pageBytes) {
				break;
			}
			if (bytes + turnBytes > maximumBytes) {
				if (kind === 'notification' || (kind === 'snapshot' && turnBytes <= maximumBytes)) {
					break;
				}
				throw new ChatSnapshotTooLargeError('Chat turn exceeds the transport message size limit');
			}
			page.push(turn);
			this._deferred.delete(turn.id);
			bytes += turnBytes;
			start--;
		}
		this._setBoundary(turns, start);
		return { type: ActionType.ChatTurnsLoaded as const, turns: page.reverse(), ...(this._cursor ? { turnsNextCursor: this._cursor } : {}) };
	}
}
