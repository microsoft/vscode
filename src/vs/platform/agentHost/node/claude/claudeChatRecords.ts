/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { dispose, DisposableMap, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { type IAgentChatOwnerRef } from '../../common/agent.js';
import { type ModelSelection } from '../../common/state/protocol/state.js';

/**
 * Provider-owned data that identifies one Claude SDK conversation.
 * It deliberately contains no Agent Host membership or persistence scope.
 *
 * Every chat (a session's primary chat, a fork, a side chat, a restored legacy chat) resolves through exactly
 * one backing, so nothing about a chat is ever recovered from URI shape or from a provider-private
 * classification. The SDK id is a stored fact of the chat, never derived from the chat URI.
 */
export interface IClaudeChatBacking {
	/** The SDK conversation this chat addresses. */
	readonly sdkSessionId: string;
	/** Model override recorded at creation or by a later `IAgentChats.changeModel`. */
	readonly model?: ModelSelection;
}

/**
 * A chat's exact configuration/persistence-resource pair, recorded whenever the chat is created or
 * (re-)materialized, so a later fork naming this chat as its source can resolve both without deriving either
 * from URI shape or from the destination's own context. It is the only state a fork or side-chat source's scope
 * is resolved from: never the destination chat's scope, never a sibling catalog grouped by session.
 */
export interface IChatScopeBinding {
	/** The session that owns the chat, read at each use. */
	readonly owner: IAgentChatOwnerRef;
	/** This exact chat's own persistence resource (`IAgentChatContext.resource`) — the key its overlay is written under. */
	readonly resource: URI;
}

/** What Claude knows about one chat. A record that knows nothing is removed. */
class ClaudeChatRecord<TClient extends IDisposable> implements IDisposable {
	backing?: IClaudeChatBacking;
	scope?: IChatScopeBinding;
	readonly clients = new DisposableMap<string, TClient>();
	/** An index for abort only: each send's queue callback disposes its own token. */
	readonly waiting = new Set<CancellationTokenSource>();

	get isEmpty(): boolean {
		return !this.backing && !this.scope && !this.clients.size && !this.waiting.size;
	}

	dispose(): void {
		this.clients.dispose();
	}
}

/**
 * What Claude knows about each chat the host told it about, keyed by the exact host-supplied chat URI.
 *
 * This is not a chat catalog: the host decides which chats exist, and nothing here can list them. A chat has a
 * record only while it has a backing, a scope binding, an active client or a send waiting for its queue. Writers
 * create the record; readers never do; removing the last fact removes the record.
 *
 * - A backing survives release, so a released chat resolves uniformly on its next cold resume-on-send.
 *   {@link forget} drops it.
 * - Active clients are keyed by client id within the chat, one independent handle per exact (chat, client)
 *   pair: a client contributing to several chats of a session holds one handle per chat. They are disposed
 *   when removed, when their chat is forgotten, and when this collection is disposed.
 * - Waiting sends are the sends still queued for a chat, so an abort of that chat can cancel the ones that have
 *   not started. Forgetting a chat leaves them waiting: each dequeues, finds no backing and fails.
 */
export class ClaudeChatRecords<TClient extends IDisposable> implements IDisposable {
	private readonly _records = new DisposableMap<string, ClaudeChatRecord<TClient>>();

	//#region Backing

	/** The backing recorded for `chat`, if any. Never creates a record. */
	getBacking(chat: string): IClaudeChatBacking | undefined {
		return this._records.get(chat)?.backing;
	}

	/** Records `chat`'s backing, replacing any previous one. */
	setBacking(chat: string, backing: IClaudeChatBacking): void {
		this._record(chat).backing = backing;
	}

	//#endregion

	//#region Scope binding

	/** The scope binding recorded for `chat`, if any. Never creates a record. */
	getScope(chat: string): IChatScopeBinding | undefined {
		return this._records.get(chat)?.scope;
	}

	/** Records `chat`'s scope binding, replacing any previous one. */
	setScope(chat: string, scope: IChatScopeBinding): void {
		this._record(chat).scope = scope;
	}

	//#endregion

	//#region Active clients

	/** The handle `clientId` holds for `chat`, if any. Never creates a record. */
	getClient(chat: string, clientId: string): TClient | undefined {
		return this._records.get(chat)?.clients.get(clientId);
	}

	/** Adds `client` for `chat`, disposing any client it replaces. */
	setClient(chat: string, clientId: string, client: TClient): void {
		this._record(chat).clients.set(clientId, client);
	}

	/** Removes and disposes the client. Returns whether there was one. */
	deleteClient(chat: string, clientId: string): boolean {
		const clients = this._records.get(chat)?.clients;
		if (!clients?.has(clientId)) {
			return false;
		}
		clients.deleteAndDispose(clientId);
		this._pruneIfEmpty(chat);
		return true;
	}

	/** Every handle held for `chat`, empty when it has none. Never creates a record. */
	clients(chat: string): Iterable<TClient> {
		return this._records.get(chat)?.clients.values() ?? [];
	}

	//#endregion

	//#region Waiting sends

	/** Records a send queued for `chat`, so an abort of `chat` can cancel it. The caller still owns `waiting`. */
	addWaitingSend(chat: string, waiting: CancellationTokenSource): void {
		this._record(chat).waiting.add(waiting);
	}

	/** Removes a send that has dequeued, dropping `chat`'s record when that was its last fact. Does not dispose `waiting`. */
	deleteWaitingSend(chat: string, waiting: CancellationTokenSource): void {
		this._records.get(chat)?.waiting.delete(waiting);
		this._pruneIfEmpty(chat);
	}

	/** Cancels every send still queued for `chat`, including after `chat` was forgotten. Never creates a record. */
	cancelWaitingSends(chat: string): void {
		for (const waiting of this._records.get(chat)?.waiting ?? []) {
			waiting.cancel();
		}
	}

	//#endregion

	//#region Forgetting

	/**
	 * Forgets `chat`'s backing and scope binding and disposes its clients. Sends still waiting for its queue stay
	 * cancellable until they dequeue.
	 */
	forget(chat: string): void {
		const record = this._records.get(chat);
		if (!record?.waiting.size) {
			// Removed before it is disposed, so the chat is forgotten even if a client's disposal throws.
			this._records.deleteAndLeak(chat)?.dispose();
			return;
		}
		// Sends still waiting keep the record, so an abort of this chat can cancel them until they dequeue.
		record.backing = undefined;
		record.scope = undefined;
		record.clients.clearAndDisposeAll();
	}

	/** Forgets every chat, attempting each one even if another throws. */
	forgetAll(): void {
		dispose([...this._records.keys()].map(chat => toDisposable(() => this.forget(chat))));
	}

	/** Disposes every record and the clients they hold. A write after this warns and leaks the record it creates. */
	dispose(): void {
		this._records.dispose();
	}

	//#endregion

	//#region Records

	private _record(chat: string): ClaudeChatRecord<TClient> {
		let record = this._records.get(chat);
		if (!record) {
			record = new ClaudeChatRecord<TClient>();
			this._records.set(chat, record);
		}
		return record;
	}

	private _pruneIfEmpty(chat: string): void {
		if (this._records.get(chat)?.isEmpty) {
			this._records.deleteAndLeak(chat)?.dispose();
		}
	}

	//#endregion
}
