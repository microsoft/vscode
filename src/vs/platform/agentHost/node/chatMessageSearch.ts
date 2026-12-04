/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fork, type ChildProcess } from 'child_process';
import { disposableTimeout, raceCancellationError, raceTimeout, RunOnceScheduler, Throttler } from '../../../base/common/async.js';
import { cancelOnDispose, type CancellationToken } from '../../../base/common/cancellation.js';
import { canceledName, CancellationError } from '../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { FileAccess } from '../../../base/common/network.js';
import { createRegExp, truncate } from '../../../base/common/strings.js';
import { hasKey, isObject } from '../../../base/common/types.js';
import { readAgentMessagePresentation } from '../common/meta/agentMessageMeta.js';
import { readErrorDetail, readForwardedChatErrorFetchType } from '../common/meta/errorMeta.js';
import type { SearchAction } from '../common/state/protocol/action-origin.generated.js';
import { searchReducer } from '../common/state/protocol/channels-search/reducer.js';
import { SearchCompletionReason, SearchLifecycleStatus, SearchResultKind, SearchTargetKind, type ChatMessageSearchResult, type SearchQuery, type SearchState } from '../common/state/protocol/channels-search/state.js';
import { ActionType, type ActionOrigin } from '../common/state/sessionActions.js';
import { AhpErrorCodes, JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';
import { getErrorResponsePart, getTurnError, isAhpChatChannel, MessageKind, ResponsePartKind, type ActiveTurn, type ErrorInfo, type MaterializedTurn } from '../common/state/sessionState.js';
import type { IRetainedChatState } from './agentHostStateManager.js';
import type { IChatSearchHit, IChatSearchText, IChatSearchWork } from './chatMessageSearchWorker.js';

const maxResults = 500;
const maxChats = 128;
const maxUriLength = 2048;

/** Search channels and work in flight share limits across connections to the same host. */
export class ChatSearchBudget {
	private readonly _channels = new Map<string, string>();
	private readonly _work = new Map<string, number>();
	private _totalWork = 0;

	claim(channel: string, clientId: string): void {
		if (typeof channel !== 'string' || channel.length > maxUriLength || !/^ahp-search:\/[^/?#][^?#]*$/.test(channel)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid search channel');
		}
		if (this._channels.has(channel)) {
			throw new ProtocolError(AhpErrorCodes.AlreadyExists, 'Search channel already exists');
		}
		if (this._channels.size >= 64 || [...this._channels.values()].filter(owner => owner === clientId).length >= 4) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Too many open searches');
		}
		this._channels.set(channel, clientId);
	}

	release(channel: string): void {
		this._channels.delete(channel);
	}

	async run<T>(clientId: string, task: () => Promise<T>): Promise<T> {
		const count = this._work.get(clientId) ?? 0;
		if (count >= 4 || this._totalWork >= 12) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Chat search is busy');
		}
		this._work.set(clientId, count + 1);
		this._totalWork++;
		try {
			return await task();
		} finally {
			this._totalWork--;
			const remaining = this._work.get(clientId)! - 1;
			if (remaining) {
				this._work.set(clientId, remaining);
			} else {
				this._work.delete(clientId);
			}
		}
	}
}

export function isChatSearchChannel(channel: string): boolean {
	return channel.startsWith('ahp-search:');
}

function validateQuery(query: SearchQuery): string[] {
	const invalid = () => new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid chat search query');
	if (typeof query?.text !== 'string' || query.text.length > 4096 || !Array.isArray(query.targets) || !query.targets.length || query.targets.length > maxChats
		|| [query.isRegex, query.matchCase, query.wholeWord, query.fuzzy].some(flag => flag !== undefined && typeof flag !== 'boolean')
		|| (query.maxResults !== undefined && (!Number.isSafeInteger(query.maxResults) || query.maxResults < 1))) {
		throw invalid();
	}
	const chats = new Set<string>();
	let count = 0;
	for (const target of query.targets) {
		if (target?.kind !== SearchTargetKind.ChatMessages || !Array.isArray(target.chats) || !target.chats.length || (count += target.chats.length) > maxChats) {
			throw invalid();
		}
		for (const chat of target.chats) {
			if (typeof chat !== 'string' || chat.length > maxUriLength || !isAhpChatChannel(chat)) {
				throw invalid();
			}
			chats.add(chat);
		}
	}
	if (query.isRegex && query.text) {
		try {
			// Syntax only; never execute the supplied pattern in the host process.
			createRegExp(query.text, true, { matchCase: query.matchCase, wholeWord: query.wholeWord, unicode: true });
		} catch {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid regular expression');
		}
	}
	return [...chats];
}

function checkQuerySize(query: SearchQuery): void {
	if (!query || JSON.stringify(query).length > 256 * 1024) {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid chat search query size');
	}
}

interface IChatSearchHost {
	authorize(chats: readonly string[]): Promise<() => void>;
	withChat(chat: string, token: CancellationToken, check: () => void, read: (state: IRetainedChatState, checkChat: () => void) => Promise<void>): Promise<void>;
	send(action: SearchAction, origin?: ActionOrigin): number;
}

/** Only error text displayed by the history adapter, not its diagnostic payload or client-generated notices. */
function visibleErrorText(error: ErrorInfo, fetchType: string | undefined): Pick<IChatSearchText, 'text' | 'markdown'> | undefined {
	const detail = readErrorDetail(error);
	if (error.errorType === 'CodexThreadInUse' || fetchType === 'quotaExceeded' || fetchType === 'rateLimited'
		|| (detail?.kind === 'diagnostic' && (error.errorType === 'quota' || error.errorType === 'rate_limit' || detail.statusCode === 429))) {
		return undefined;
	}
	if (error.errorType === 'policyResolutionFailed' || error.errorType === 'executionInterrupted') {
		return { text: error.message, markdown: true };
	}
	if (detail?.kind === 'fetch') {
		const fetch = detail.value.fetchError;
		const reason = isObject(fetch) ? (fetch as { reason?: unknown }).reason : undefined;
		// In these variants the client renders `reason` as markdown; the raw message and other fields are not interchangeable with it.
		if ((fetchType === 'failed' || fetchType === 'badRequest' || fetchType === 'networkError' || fetchType === 'agent_failed_dependency')
			&& typeof reason === 'string') {
			return { text: reason, markdown: true };
		}
		return undefined;
	}
	if (detail?.kind === 'diagnostic') {
		return { text: error.message, markdown: false };
	}
	return { text: `Error: (${error.errorType}) ${error.message}`, markdown: true };
}

function* visibleParts(turn: MaterializedTurn | ActiveTurn): Iterable<IChatSearchText> {
	const { hiddenFromTranscript, requestHiddenFromTranscript } = readAgentMessagePresentation(turn.message);
	if (hiddenFromTranscript) {
		return;
	}
	if (!requestHiddenFromTranscript && turn.message.origin.kind !== MessageKind.SystemNotification && turn.message.text) {
		yield { turnId: turn.id, text: turn.message.text, markdown: false };
	}
	const turnError = hasKey(turn, { state: true }) ? getTurnError(turn) : undefined;
	const error = turnError ?? getErrorResponsePart(turn)?.error;
	const fetchType = error && readForwardedChatErrorFetchType(error);
	if (fetchType === 'filtered' || fetchType === 'promptFiltered' || fetchType === 'filteredRetry') {
		return;
	}
	if (turnError) {
		const visible = visibleErrorText(turnError, fetchType);
		if (visible?.text && visible.text !== canceledName) {
			yield { turnId: turn.id, ...visible };
		}
	}
	for (const part of turn.responseParts) {
		if (part.kind === ResponsePartKind.Markdown && part.content) {
			yield { turnId: turn.id, text: part.content, markdown: true };
		}
	}
}

/** One outstanding, bounded IPC request at a time; a stuck native regex is killed with the process. */
async function findMatches(worker: ChildProcess, work: IChatSearchWork, token: CancellationToken): Promise<IChatSearchHit[]> {
	const pending = new DisposableStore();
	try {
		const result = await raceTimeout(raceCancellationError(new Promise<IChatSearchHit[]>((resolve, reject) => {
			const stopped = () => reject(new Error('Chat search worker stopped'));
			worker.once('message', resolve);
			worker.once('exit', stopped);
			worker.once('error', stopped);
			pending.add({ dispose() { worker.off('message', resolve).off('exit', stopped).off('error', stopped); } });
			worker.send(work, error => { if (error) { stopped(); } });
		}), token), 3000);
		if (!result) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Chat search exceeded its time budget');
		}
		return result;
	} finally {
		pending.dispose();
	}
}

export class ChatMessageSearch extends Disposable {
	private _state: SearchState;
	private _checkTargets?: () => void;
	private _subscribed = false;
	private readonly _lifetime = cancelOnDispose(this._store);
	private readonly _run = this._register(new MutableDisposable<DisposableStore>());
	private readonly _throttler = this._register(new Throttler());
	private readonly _start = this._register(new RunOnceScheduler(() => this._queueSearch(), 0));
	private readonly _expiry = this._register(new MutableDisposable());

	constructor(query: SearchQuery, private readonly _clientId: string, private readonly _budget: ChatSearchBudget, private readonly _host: IChatSearchHost, expire: () => void, release: () => void) {
		super();
		this._register(toDisposable(release));
		this._state = { query, results: [], lifecycle: { status: SearchLifecycleStatus.Running } };
		this._expiry.value = disposableTimeout(expire, 30_000);
	}

	async prepare(): Promise<void> {
		checkQuerySize(this._state.query);
		const chats = validateQuery(this._state.query);
		this._checkTargets = await this._budget.run(this._clientId, () => this._host.authorize(chats));
		if (this._lifetime.isCancellationRequested) {
			throw new CancellationError();
		}
		this._checkTargets();
	}

	subscribe(): SearchState {
		if (!this._checkTargets || this._lifetime.isCancellationRequested) {
			throw new ProtocolError(AhpErrorCodes.NotFound, 'Search not found');
		}
		this._checkTargets();
		if (!this._subscribed) {
			this._subscribed = true;
			this._expiry.clear();
			this._start.schedule();
		}
		return this._state;
	}

	changeQuery(query: SearchQuery, origin: ActionOrigin): number {
		if (!this._subscribed) {
			throw new ProtocolError(AhpErrorCodes.NotFound, 'Search not subscribed');
		}
		checkQuerySize(query);
		this._start.cancel();
		this._run.clear();
		const seq = this._apply({ type: ActionType.SearchQueryChanged, query }, origin);
		this._apply({ type: ActionType.SearchResultsChanged, results: [], replace: true });
		this._checkTargets = () => { };
		this._start.schedule();
		return seq;
	}

	private _apply(action: SearchAction, origin?: ActionOrigin): number {
		this._state = searchReducer(this._state, action);
		return this._host.send(action, origin);
	}

	private _queueSearch(): void {
		const run = this._run.value = new DisposableStore();
		const token = cancelOnDispose(run);
		const query = this._state.query;
		void this._throttler.queue(async () => {
			if (token.isCancellationRequested) {
				return;
			}
			const deadline = disposableTimeout(() => {
				if (!token.isCancellationRequested) {
					run.clear();
					this._failed('Chat search exceeded its time budget');
				}
			}, 30_000, run);
			try {
				await this._budget.run(this._clientId, async () => {
					const chats = validateQuery(query);
					const checkTargets = await this._host.authorize(chats);
					const check = () => {
						if (token.isCancellationRequested) {
							throw new CancellationError();
						}
						checkTargets();
					};
					check();
					this._checkTargets = checkTargets;
					const reason = query.text ? await this._search(query, chats, token, check) : SearchCompletionReason.Exhausted;
					check();
					this._apply({ type: ActionType.SearchLifecycleChanged, lifecycle: { status: SearchLifecycleStatus.Completed, reason } });
				});
			} catch (error) {
				if (!token.isCancellationRequested) {
					this._failed(error instanceof ProtocolError && error.code === JsonRpcErrorCodes.InvalidParams ? error.message : 'Chat search could not be completed');
				}
			} finally {
				deadline.dispose();
			}
		});
	}

	private _failed(message: string): void {
		this._apply({ type: ActionType.SearchLifecycleChanged, lifecycle: { status: SearchLifecycleStatus.Failed, error: { errorType: 'searchFailed', message } } });
	}

	private async _search(query: SearchQuery, chats: readonly string[], token: CancellationToken, check: () => void): Promise<SearchCompletionReason> {
		const limit = Math.min(query.maxResults ?? maxResults, maxResults);
		const deadline = Date.now() + 30_000;
		const worker = fork(FileAccess.asFileUri('vs/platform/agentHost/node/chatMessageSearchWorker.js').fsPath, [], {
			execArgv: ['--max-old-space-size=96'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: undefined },
			stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
		});
		const closed = new Promise<void>(resolve => worker.once('close', () => resolve()));
		worker.on('error', () => { }); // A spawn failure can precede the first request.
		const cancellation = token.onCancellationRequested(() => worker.kill('SIGKILL'));
		let found = 0;
		let totalChars = 0;
		let totalParts = 0;
		try {
			for (const chat of chats) {
				check();
				await this._host.withChat(chat, token, check, async (state, checkChat) => {
					let parts: IChatSearchText[] = [];
					let chars = 0;
					const flush = async () => {
						checkChat();
						if (Date.now() > deadline) {
							throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Chat search exceeded its time budget');
						}
						const { text, matchCase, wholeWord, isRegex } = query;
						const hits = await findMatches(worker, { pattern: { text, matchCase, wholeWord, isRegex }, parts, limit: limit - found }, token);
						checkChat();
						parts = [];
						chars = 0;
						const title = truncate(state.title, 256);
						for (let i = 0; i < hits.length; i += 16) {
							checkChat();
							const results: ChatMessageSearchResult[] = hits.slice(i, i + 16).map(hit => ({ kind: SearchResultKind.ChatMessage, resource: chat, title, ...hit }));
							this._apply({ type: ActionType.SearchResultsChanged, results });
							found += results.length;
						}
					};
					for (let i = 0; i <= state.turns.length; i++) {
						const turn = state.turns[i] ?? state.activeTurn;
						if (!turn) {
							break;
						}
						totalParts += 1 + turn.responseParts.length;
						if (totalParts > 500_000) {
							throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Chat search exceeded its work limit');
						}
						for (const part of visibleParts(turn)) {
							totalChars += part.text.length;
							if (totalChars > 128 * 1024 * 1024) {
								throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Chat search exceeded its work limit');
							}
							if (part.text.length > 8 * 1024 * 1024 || part.turnId.length > maxUriLength) {
								throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Chat message exceeds the search size limit');
							}
							if (parts.length && (parts.length >= 128 || chars + part.text.length > 512 * 1024)) {
								await flush();
								if (found === limit) {
									return;
								}
							}
							parts.push(part);
							chars += part.text.length;
						}
					}
					if (parts.length) {
						await flush();
					}
				});
				if (found === limit) {
					return SearchCompletionReason.LimitReached;
				}
			}
			return SearchCompletionReason.Exhausted;
		} finally {
			cancellation.dispose();
			worker.kill('SIGKILL');
			await closed;
		}
	}
}
