/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import type { Database } from '@vscode/sqlite3';
import { disposableTimeout, Sequencer, Throttler } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { type IMatch, matchesContiguousSubString, matchesWords } from '../../../base/common/filters.js';
import { Disposable, IDisposable } from '../../../base/common/lifecycle.js';
import { dirname } from '../../../base/common/path.js';
import { ILogService } from '../../log/common/log.js';
import type { IAgentSessionMetadata } from '../common/agent.js';
import type { IAgentHostConnectionChannel, IAgentHostConnectionChannelAction, IAgentHostConnectionChannelProvider } from '../common/agentHostConnectionChannel.js';
import type { SearchAction } from '../common/state/protocol/action-origin.generated.js';
import { ActionType } from '../common/state/protocol/actions.js';
import type { CreateSearchParams } from '../common/state/protocol/channels-search/commands.js';
import { searchReducer } from '../common/state/protocol/reducers.js';
import { SearchCompletionReason, SearchLifecycleStatus, SearchResultKind, SearchTargetKind, type SearchHighlight, type SearchMatch, type SearchQuery, type SearchState, type SessionSearchResult } from '../common/state/protocol/state.js';
import { AhpErrorCodes, JsonRpcErrorCodes, ProtocolError } from '../common/state/sessionProtocol.js';

/** The scheme of the protocol's search channels, `ahp-search:/<id>`. */
export const SearchChannelScheme = 'ahp-search';

/** Where a session search reads the sessions and their messages. */
export interface ISessionSearchSource {
	listSessions(): Promise<readonly IAgentSessionMetadata[]>;
	/** The text of the user's messages in `session`, or `undefined` when its provider can't supply them. */
	getUserMessages(session: IAgentSessionMetadata, token: CancellationToken): Promise<readonly string[] | undefined>;
}

const SUBSCRIBE_TIMEOUT = 30_000;
const BACKFILL_DELAY = 15_000;
const MAX_SEARCHES_PER_CLIENT = 8;
const DEFAULT_MAX_RESULTS = 50;
const MAX_RESULTS = 200;
const MAX_TERMS = 10;
const MAX_INDEXED_TEXT = 200_000;
const READ_CONCURRENCY = 4;
/** Every title match ranks above every match in messages alone. */
const TITLE_SCORE = 1000;
// Private-use characters that mark matches in FTS snippets; they are removed from the indexed text.
const MATCH_START = '\uE000';
const MATCH_END = '\uE001';

/**
 * Serves `ahp-search:` channels that search the host's sessions: their titles in memory, and the user's messages
 * through a full-text index kept in a cache database.
 */
export class AgentHostSessionSearch extends Disposable implements IAgentHostConnectionChannelProvider {

	private readonly _searches = new Map<string, { readonly clientId: string; readonly search: SessionSearchChannel; opened: boolean; readonly expiry: IDisposable }>();
	private readonly _index: SessionMessageIndex;

	constructor(
		private readonly _source: ISessionSearchSource,
		databasePath: string,
		private readonly _logService: ILogService,
	) {
		super();
		this._index = this._register(new SessionMessageIndex(databasePath, _source, _logService));
		// Warms the index in the background, so the first search rarely waits for it.
		this._register(disposableTimeout(() => {
			_source.listSessions().then(sessions => this._index.refresh(sessions), error => this._logService.warn('[SessionSearch] Failed to list sessions', error));
		}, BACKFILL_DELAY));
		this._register({ dispose: () => this._releaseAll() });
	}

	/** Starts a search for `clientId`, which then opens it by subscribing to its channel. */
	createSearch(params: CreateSearchParams, clientId: string): void {
		if (typeof params.channel !== 'string' || !params.channel.startsWith(`${SearchChannelScheme}:`)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, `A search channel is an ${SearchChannelScheme}: URI`);
		}
		const invalid = validateQuery(params.query);
		if (invalid) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, invalid);
		}
		if (this._searches.has(params.channel)) {
			throw new ProtocolError(AhpErrorCodes.AlreadyExists, `Search channel already in use: ${params.channel}`);
		}
		if ([...this._searches.values()].filter(entry => entry.clientId === clientId).length >= MAX_SEARCHES_PER_CLIENT) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Too many searches');
		}
		const channel = params.channel;
		const search = new SessionSearchChannel(params.query, this._source, this._index, () => this._release(channel));
		const expiry = disposableTimeout(() => {
			if (!this._searches.get(channel)?.opened) {
				search.dispose();
			}
		}, SUBSCRIBE_TIMEOUT);
		this._searches.set(channel, { clientId, search, opened: false, expiry });
	}

	open(channel: string, clientId: string): IAgentHostConnectionChannel {
		const entry = this._searches.get(channel);
		// A search opens once, for the client that created it: closing the channel releases it.
		if (!entry || entry.opened || entry.clientId !== clientId) {
			throw new ProtocolError(AhpErrorCodes.NotFound, `No search on ${channel}`);
		}
		entry.opened = true;
		entry.expiry.dispose();
		entry.search.start();
		return entry.search;
	}

	private _release(channel: string): void {
		const entry = this._searches.get(channel);
		if (entry) {
			this._searches.delete(channel);
			entry.expiry.dispose();
		}
	}

	private _releaseAll(): void {
		for (const { search } of [...this._searches.values()]) {
			search.dispose();
		}
	}
}

/** One search: its state, and the query it runs. */
class SessionSearchChannel extends Disposable implements IAgentHostConnectionChannel {

	private readonly _onDidAction = this._register(new Emitter<IAgentHostConnectionChannelAction>());
	readonly onDidAction = this._onDidAction.event;

	private _state: SearchState;
	private _run: CancellationTokenSource | undefined;
	/** Read once per search, so that each keystroke only ranks them again. */
	private _sessions: Promise<readonly IAgentSessionMetadata[]> | undefined;
	/** Brings the index up to date once per search. */
	private _indexRefresh: Promise<void> | undefined;
	private _indexCurrent = false;

	constructor(
		query: SearchQuery,
		private readonly _source: ISessionSearchSource,
		private readonly _index: SessionMessageIndex,
		onDispose: () => void,
	) {
		super();
		this._state = { query, results: [], lifecycle: { status: SearchLifecycleStatus.Running } };
		this._register({ dispose: () => { this._run?.dispose(true); onDispose(); } });
	}

	get state(): SearchState {
		return this._state;
	}

	start(): void {
		this._restart();
	}

	dispatch(action: IAgentHostConnectionChannelAction): void {
		if (action.type !== ActionType.SearchQueryChanged) {
			return;
		}
		// The client applied the action itself: the host does not echo it on a connection channel.
		const invalid = validateQuery(action.query);
		if (invalid) {
			this._run?.dispose(true);
			this._fail('invalidQuery', invalid);
			return;
		}
		this._state = searchReducer(this._state, { type: ActionType.SearchQueryChanged, query: action.query as SearchQuery });
		this._restart();
	}

	private _restart(): void {
		this._run?.dispose(true);
		const run = this._run = new CancellationTokenSource();
		this._search(this._state.query, run.token).catch(error => {
			this._sessions = undefined;
			if (!run.token.isCancellationRequested) {
				this._fail('searchFailed', String(error));
			}
		});
	}

	private _fail(errorType: string, message: string): void {
		this._emit({ type: ActionType.SearchResultsChanged, results: [], replace: true });
		this._emit({ type: ActionType.SearchLifecycleChanged, lifecycle: { status: SearchLifecycleStatus.Failed, error: { errorType, message } } });
	}

	private async _search(query: SearchQuery, token: CancellationToken): Promise<void> {
		const terms = query.text.split(/\s+/).filter(term => term.length > 0).slice(0, MAX_TERMS);
		const limit = Math.min(query.maxResults ?? DEFAULT_MAX_RESULTS, MAX_RESULTS);
		if (terms.length === 0) {
			this._complete([], false);
			return;
		}
		const sessions = await (this._sessions ??= this._source.listSessions());
		if (token.isCancellationRequested) {
			return;
		}
		const titleMatches = new Map<string, ITitleMatch>();
		for (const session of sessions) {
			const match = matchTitle(session.summary ?? '', terms, !!query.fuzzy);
			if (match) {
				titleMatches.set(session.session.toString(), match);
			}
		}
		const rank = (messageMatches: readonly IMessageMatch[]) => rankResults(sessions, titleMatches, messageMatches);
		this._emit({ type: ActionType.SearchResultsChanged, results: rank([]).slice(0, limit), replace: true });

		this._indexRefresh ??= this._index.refresh(sessions).then(() => { this._indexCurrent = true; });
		let results = rank(await this._index.query(terms, limit + 1));
		if (!this._indexCurrent && !token.isCancellationRequested) {
			// The index is still catching up: show what it has, and search it again once it is current.
			this._emit({ type: ActionType.SearchResultsChanged, results: results.slice(0, limit), replace: true });
			await this._indexRefresh;
			results = rank(await this._index.query(terms, limit + 1));
		}
		if (!token.isCancellationRequested) {
			this._complete(results.slice(0, limit), results.length > limit);
		}
	}

	private _complete(results: SessionSearchResult[], limitReached: boolean): void {
		this._emit({ type: ActionType.SearchResultsChanged, results, replace: true });
		this._emit({ type: ActionType.SearchLifecycleChanged, lifecycle: { status: SearchLifecycleStatus.Completed, reason: limitReached ? SearchCompletionReason.LimitReached : SearchCompletionReason.Exhausted } });
	}

	private _emit(action: SearchAction): void {
		this._state = searchReducer(this._state, action);
		this._onDidAction.fire(action as unknown as IAgentHostConnectionChannelAction);
	}
}

interface ITitleMatch {
	readonly score: number;
	readonly highlights: SearchHighlight[];
}

interface IMessageMatch {
	readonly session: string;
	readonly score: number;
	readonly match: SearchMatch;
}

/** Matches every term at the start of a word in `title`, or anywhere in it when `fuzzy`. */
function matchTitle(title: string, terms: readonly string[], fuzzy: boolean): ITitleMatch | undefined {
	let score = TITLE_SCORE;
	const matches: IMatch[] = [];
	for (const term of terms) {
		const wordStart = matchesWords(term, title, true);
		const match = wordStart ?? (fuzzy ? matchesContiguousSubString(term, title) : null);
		if (!match) {
			return undefined;
		}
		score += wordStart ? 10 : 5;
		matches.push(...match);
	}
	return { score, highlights: toHighlights(matches) };
}

/** Sorted spans that don't overlap, as the protocol requires. */
function toHighlights(matches: IMatch[]): SearchHighlight[] {
	const highlights: SearchHighlight[] = [];
	for (const { start, end } of matches.sort((a, b) => a.start - b.start)) {
		const last = highlights.at(-1);
		if (last && start <= last.rangeEnd) {
			last.rangeEnd = Math.max(last.rangeEnd, end);
		} else if (end > start) {
			highlights.push({ rangeStart: start, rangeEnd: end });
		}
	}
	return highlights;
}

/** One result per session, the best first; a title match shows the title, otherwise the message that matched. */
function rankResults(sessions: readonly IAgentSessionMetadata[], titleMatches: ReadonlyMap<string, ITitleMatch>, messageMatches: readonly IMessageMatch[]): SessionSearchResult[] {
	const messages = new Map(messageMatches.map(match => [match.session, match]));
	const ranked: { readonly result: SessionSearchResult; readonly score: number; readonly modified: number }[] = [];
	for (const session of sessions) {
		const resource = session.session.toString();
		const title = titleMatches.get(resource);
		const message = messages.get(resource);
		const titleText = session.summary ?? '';
		const match = title ? { text: titleText, highlights: title.highlights } : message?.match;
		if (match) {
			const score = (title?.score ?? 0) + (message?.score ?? 0);
			ranked.push({ result: { kind: SearchResultKind.Session, resource, title: titleText, match, score }, score, modified: session.modifiedTime });
		}
	}
	return ranked.sort((a, b) => b.score - a.score || b.modified - a.modified).map(entry => entry.result);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/** Why `query` is not a valid session search, or `undefined`. */
function validateQuery(query: unknown): string | undefined {
	if (!isObject(query) || typeof query.text !== 'string') {
		return 'A query has a text';
	}
	if (!Array.isArray(query.targets) || query.targets.length === 0) {
		return 'A query has at least one target';
	}
	if (!query.targets.every(target => isObject(target) && target.kind === SearchTargetKind.Sessions)) {
		return 'Only sessions can be searched';
	}
	if (query.maxResults !== undefined && (!Number.isInteger(query.maxResults) || (query.maxResults as number) < 1)) {
		return 'maxResults is a positive integer';
	}
	if (query.matchCase === true) {
		return 'Sessions are not searched case-sensitively';
	}
	// A fuzzy query may ignore these, as the protocol allows.
	if (query.fuzzy !== true && (query.isRegex === true || query.wholeWord === true)) {
		return 'Sessions are searched by word prefix, not by regular expression or whole word';
	}
	return undefined;
}

/**
 * A full-text index of the user's messages, one row per session, in a cache database that can be deleted at any
 * time. Sessions are read again only when they changed since they were indexed. Without the database, sessions are
 * searched by title only.
 */
class SessionMessageIndex extends Disposable {

	private _database: Promise<Database | undefined> | undefined;
	private readonly _refreshes = this._register(new Throttler());
	private readonly _writes = new Sequencer();

	constructor(
		private readonly _path: string,
		private readonly _source: ISessionSearchSource,
		private readonly _logService: ILogService,
	) {
		super();
		this._register({ dispose: () => this._database?.then(database => database?.close()) });
	}

	/** Indexes the sessions that changed since they were indexed, and forgets the ones no longer listed. */
	refresh(sessions: readonly IAgentSessionMetadata[]): Promise<void> {
		return this._refreshes.queue(token => this._refresh(sessions, token)).catch(error => {
			if (!this._store.isDisposed) {
				this._logService.warn('[SessionSearch] Failed to index session messages', error);
			}
		});
	}

	private async _refresh(sessions: readonly IAgentSessionMetadata[], token: CancellationToken): Promise<void> {
		const database = await this._open();
		if (!database) {
			return;
		}
		const indexed = new Map((await all(database, 'SELECT session, modified FROM indexed', [])).map(row => [row.session as string, row.modified as number]));
		const listed = new Set(sessions.map(session => session.session.toString()));
		for (const session of indexed.keys()) {
			if (!listed.has(session)) {
				await this._write(database, session, undefined);
			}
		}
		const stale = sessions.filter(session => (indexed.get(session.session.toString()) ?? -1) < session.modifiedTime)
			.sort((a, b) => b.modifiedTime - a.modifiedTime);
		let next = 0;
		await Promise.all(Array.from({ length: READ_CONCURRENCY }, async () => {
			while (next < stale.length && !token.isCancellationRequested) {
				const session = stale[next++];
				let messages: readonly string[] | undefined;
				try {
					messages = await this._source.getUserMessages(session, token);
				} catch (error) {
					// Not recorded, so the next search tries again.
					this._logService.trace(`[SessionSearch] Failed to read the messages of ${session.session.toString()}`, error);
					continue;
				}
				const text = (messages ?? []).join('\n').replace(/[\uE000\uE001]/g, '').slice(0, MAX_INDEXED_TEXT);
				await this._write(database, session.session.toString(), { modified: session.modifiedTime, text });
			}
		}));
	}

	/** Replaces, or with `undefined` removes, the indexed messages of `session`. */
	private _write(database: Database, session: string, entry: { readonly modified: number; readonly text: string } | undefined): Promise<void> {
		return this._writes.queue(async () => {
			await exec(database, 'BEGIN');
			try {
				await run(database, 'DELETE FROM messages WHERE rowid = (SELECT rowid FROM indexed WHERE session = ?)', [session]);
				if (entry) {
					await run(database, 'INSERT INTO indexed (session, modified) VALUES (?, ?) ON CONFLICT (session) DO UPDATE SET modified = excluded.modified', [session, entry.modified]);
					await run(database, 'INSERT INTO messages (rowid, text) SELECT rowid, ? FROM indexed WHERE session = ?', [entry.text, session]);
				} else {
					await run(database, 'DELETE FROM indexed WHERE session = ?', [session]);
				}
				await exec(database, 'COMMIT');
			} catch (error) {
				await exec(database, 'ROLLBACK');
				throw error;
			}
		});
	}

	/** The sessions whose messages contain words starting with every term, the best first. */
	async query(terms: readonly string[], limit: number): Promise<IMessageMatch[]> {
		// Each term is a quoted prefix phrase, so FTS5 operators and punctuation in it have no meaning.
		const match = terms.filter(term => /[\p{L}\p{N}]/u.test(term)).map(term => `"${term.replace(/"/g, ' ')}"*`).join(' AND ');
		const database = match ? await this._open() : undefined;
		if (!database) {
			return [];
		}
		try {
			const rows = await all(database, `SELECT indexed.session AS session, bm25(messages) AS rank, snippet(messages, 0, ?, ?, ?, 12) AS snippet
				FROM messages JOIN indexed ON indexed.rowid = messages.rowid WHERE messages MATCH ? ORDER BY rank, indexed.modified DESC LIMIT ?`, [MATCH_START, MATCH_END, '\u2026', match, limit]);
			return rows.map(row => ({ session: row.session as string, score: -(row.rank as number), match: parseSnippet(row.snippet as string) }));
		} catch (error) {
			this._logService.warn('[SessionSearch] Failed to search session messages', error);
			return [];
		}
	}

	private _open(): Promise<Database | undefined> {
		return this._database ??= this._openDatabase().catch(async error => {
			// A cache: when it can't be read, start over.
			this._logService.warn('[SessionSearch] Failed to open the search index, recreating it', error);
			await fs.promises.rm(this._path, { force: true });
			return this._openDatabase();
		}).catch(error => {
			this._logService.error('[SessionSearch] Search index unavailable, searching titles only', error);
			return undefined;
		});
	}

	private async _openDatabase(): Promise<Database> {
		const path = this._path;
		if (path !== ':memory:') {
			await fs.promises.mkdir(dirname(path), { recursive: true });
		}
		const sqlite3 = await import('@vscode/sqlite3');
		const database = await new Promise<Database>((resolve, reject) => {
			const opened: Database = new sqlite3.default.Database(path, error => error ? reject(error) : resolve(opened));
		});
		try {
			await exec(database, `
				PRAGMA journal_mode = WAL;
				PRAGMA synchronous = NORMAL;
				CREATE TABLE IF NOT EXISTS indexed (session TEXT PRIMARY KEY, modified INTEGER NOT NULL);
				CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');
			`);
		} catch (error) {
			database.close();
			throw error;
		}
		return database;
	}
}

/** Moves the match markers of an FTS snippet into highlights. */
function parseSnippet(snippet: string): SearchMatch {
	let text = '';
	const highlights: SearchHighlight[] = [];
	for (const char of snippet.replace(/\s+/g, ' ')) {
		if (char === MATCH_START) {
			highlights.push({ rangeStart: text.length, rangeEnd: text.length });
		} else if (char === MATCH_END) {
			const last = highlights.at(-1);
			if (last) {
				last.rangeEnd = text.length;
			}
		} else {
			text += char;
		}
	}
	return { text, highlights: highlights.filter(highlight => highlight.rangeEnd > highlight.rangeStart) };
}

function exec(database: Database, sql: string): Promise<void> {
	return new Promise((resolve, reject) => database.exec(sql, error => error ? reject(error) : resolve()));
}

function run(database: Database, sql: string, parameters: readonly unknown[]): Promise<void> {
	return new Promise((resolve, reject) => database.run(sql, parameters, error => error ? reject(error) : resolve()));
}

function all(database: Database, sql: string, parameters: readonly unknown[]): Promise<Record<string, unknown>[]> {
	return new Promise((resolve, reject) => database.all(sql, parameters, (error: Error | null, rows: Record<string, unknown>[]) => error ? reject(error) : resolve(rows)));
}
