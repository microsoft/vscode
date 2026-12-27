/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { Sequencer, SequencerByKey } from '../../../base/common/async.js';
import type { Database, RunResult } from '@vscode/sqlite3';
import { MAX_TERMINAL_OUTPUT_BYTES, MAX_TOOL_RESULT_RESOURCE_BYTES, type IFileEditContent, type IFileEditRecord, type IPersistedTurnRecord, type IReviewedFileRecord, type ISessionCatalogSyncAcknowledgement, type ISessionCatalogSyncPendingSnapshot, type ISessionCatalogSyncSnapshot, type ISessionDatabase, type ISessionRowsWatermark, type IToolResultResource, type SessionCatalogSyncTransitionResult, type SessionCatalogSyncWriteResult, type SessionCatalogSyncWriteValidator, SESSION_FOREIGN_TURN_IDS_METADATA_KEY, SESSION_ROW_OWNER_CHAT_METADATA_KEY, type ITurnCheckpointRecord, type StoredAssistantResponsePart } from '../common/sessionDataService.js';
import { dirname } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY, ResponsePartKind, type Message } from '../common/state/sessionState.js';
import { configureSqliteJournal } from './agentHostSqliteJournal.js';

/**
 * Turn ids kept for older builds on behalf of other chats, read from the persisted metadata inside
 * each statement that filters them. A database without them runs its statements unfiltered.
 */
const FOREIGN_TURN_IDS_SQL = `(SELECT value FROM json_each(COALESCE((SELECT value FROM session_metadata WHERE key = '${SESSION_FOREIGN_TURN_IDS_METADATA_KEY}' AND turn_id IS NULL), '[]')))`;
const ROW_OWNER_CHAT_SQL = `(SELECT value FROM session_metadata WHERE key = '${SESSION_ROW_OWNER_CHAT_METADATA_KEY}' AND turn_id IS NULL)`;

/**
 * SQL clause restricting `turns` to own rows: ` AND <column> is not foreign`, or nothing for a
 * database without foreign rows, which then runs the unfiltered statement.
 */
function andOwnTurn(column: string, foreign: boolean): string {
	return foreign ? ` AND (${column} NOT IN ${FOREIGN_TURN_IDS_SQL})` : '';
}

/** Like {@link andOwnTurn}, as the statement's `WHERE` clause. */
function whereOwnTurn(column: string, foreign: boolean): string {
	return foreign ? ` WHERE (${column} NOT IN ${FOREIGN_TURN_IDS_SQL})` : '';
}

/** Whether a stored foreign-turn id list names at least one turn. */
function hasForeignTurnIds(value: unknown): boolean {
	if (typeof value !== 'string') {
		return false;
	}
	try {
		const parsed: unknown = JSON.parse(value);
		return !Array.isArray(parsed) || parsed.length > 0;
	} catch {
		// Unparseable: keep filtering, as the statements' own json_each read decides.
		return true;
	}
}

/** SQL condition: the `local_turns` chat column belongs to the database's row owner (always true without one). */
function ownPersistedTurn(column: string): string {
	return `(${ROW_OWNER_CHAT_SQL} IS NULL OR ${column} = ${ROW_OWNER_CHAT_SQL})`;
}

/**
 * SQL subquery: rowid of the own turn addressed by `?1`, its live id or the SDK
 * event id a restored turn is keyed by. A row with that exact id wins, as in the
 * fork remap, so the event id only resolves turns no row is keyed by.
 */
function ownTurnRowidSql(foreign: boolean): string {
	return `(SELECT rowid FROM turns WHERE (id = ?1 OR event_id = ?1)${andOwnTurn('id', foreign)} ORDER BY (id = ?1) DESC, rowid LIMIT 1)`;
}

/**
 * A single numbered migration. Migrations are applied in order of
 * {@link version} and tracked via `PRAGMA user_version`.
 */
export interface ISessionDatabaseMigration {
	/** Monotonically-increasing version number (1-based). */
	readonly version: number;
	/** SQL to execute for this migration. */
	readonly sql: string;
}

/**
 * The set of migrations that define the current session database schema.
 * New migrations should be **appended** to this array with the next version
 * number. Never reorder or mutate existing entries.
 */
export const sessionDatabaseMigrations: readonly ISessionDatabaseMigration[] = [
	{
		version: 1,
		sql: [
			`CREATE TABLE IF NOT EXISTS turns (
				id TEXT PRIMARY KEY NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS file_edits (
				turn_id        TEXT    NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
				tool_call_id   TEXT    NOT NULL,
				file_path      TEXT    NOT NULL,
				before_content BLOB   NOT NULL,
				after_content  BLOB   NOT NULL,
				added_lines    INTEGER,
				removed_lines  INTEGER,
				PRIMARY KEY (tool_call_id, file_path)
			)`,
		].join(';\n'),
	},
	{
		version: 2,
		sql: `CREATE TABLE IF NOT EXISTS session_metadata (
			key   TEXT PRIMARY KEY NOT NULL,
			value TEXT NOT NULL
		)`,
	},
	{
		version: 3,
		sql: [
			// Recreate file_edits with new columns: edit_type, original_path,
			// and nullable before_content/after_content.
			`CREATE TABLE file_edits_v3 (
				turn_id        TEXT    NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
				tool_call_id   TEXT    NOT NULL,
				file_path      TEXT    NOT NULL,
				edit_type      TEXT    NOT NULL DEFAULT 'edit',
				original_path  TEXT,
				before_content BLOB,
				after_content  BLOB,
				added_lines    INTEGER,
				removed_lines  INTEGER,
				PRIMARY KEY (tool_call_id, file_path)
			)`,
			`INSERT INTO file_edits_v3 (turn_id, tool_call_id, file_path, edit_type, before_content, after_content, added_lines, removed_lines)
				SELECT turn_id, tool_call_id, file_path, 'edit', before_content, after_content, added_lines, removed_lines FROM file_edits`,
			`DROP TABLE file_edits`,
			`ALTER TABLE file_edits_v3 RENAME TO file_edits`,
		].join(';\n'),
	},
	{
		version: 4,
		sql: [
			`ALTER TABLE turns ADD COLUMN event_id TEXT`,
			`CREATE INDEX IF NOT EXISTS idx_turns_event_id ON turns(event_id)`,
		].join(';\n'),
	},
	{
		version: 5,
		sql: `ALTER TABLE turns ADD COLUMN checkpoint_ref TEXT`,
	},
	{
		version: 6,
		sql: `CREATE TABLE IF NOT EXISTS chat_drafts (
			chat_uri TEXT PRIMARY KEY NOT NULL,
			draft    TEXT NOT NULL
		)`,
	},
	{
		version: 7,
		sql: `CREATE TABLE IF NOT EXISTS reviewed_files (
			uri   TEXT NOT NULL,
			nonce TEXT NOT NULL,
			PRIMARY KEY (uri, nonce)
		)`,
	},
	{
		version: 8,
		sql: `CREATE TABLE IF NOT EXISTS local_turns (
			turn_id        TEXT PRIMARY KEY NOT NULL,
			chat_uri       TEXT NOT NULL,
			anchor_turn_id TEXT,
			seq            INTEGER NOT NULL,
			payload        TEXT NOT NULL
		)`,
	},
	{
		version: 9,
		// `turn_usage` is a child of `turns` so every prune path (`deleteTurn`,
		// `truncateFromTurn`, `deleteTurnsAfter`, `deleteAllTurns`, and the fork
		// remap) reaches it by cascade and the table cannot grow unbounded.
		//
		// The foreign key forces `setTurnUsage` to `INSERT OR IGNORE` a parent row,
		// and rows created that way carry `event_id IS NULL`. That is safe here:
		// `getFirstTurnEventId` / `getNextTurnEventId` scan by rowid and are read
		// only by the Copilot agent (Claude resolves fork/truncate boundaries from
		// its own persisted mapping), and in a Copilot database `setTurnEventId`
		// runs on `user.message` — before any usage is reported — so the parent row
		// already exists and the insert is a no-op. Were usage ever to land first,
		// `setTurnEventId` fills the existing row in (`UPDATE … WHERE event_id IS
		// NULL`) and the position is still correct, since a turn's usage precedes
		// the next turn. Each peer chat gets its own database (see
		// `SessionDataService`), so a peer turn cannot interleave with another
		// chat's turns either.
		sql: `CREATE TABLE IF NOT EXISTS turn_usage (
			turn_id TEXT PRIMARY KEY NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			usage   TEXT NOT NULL
		)`,
	},
	{
		version: 10,
		sql: `CREATE TABLE IF NOT EXISTS turn_delegation (
			turn_id    TEXT PRIMARY KEY NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			delegation TEXT NOT NULL
		)`,
	},
	{
		version: 11,
		// Workspace-transition boundaries are host-owned turn data. Keeping
		// them as children of `turns` makes every truncate/delete path bound
		// their lifetime to the provider history they enrich.
		sql: `CREATE TABLE IF NOT EXISTS turn_workspace_transition (
			turn_id    TEXT PRIMARY KEY NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			transition TEXT NOT NULL
		)`,
	},
	{
		version: 12,
		// Repeat the table creation so pre-release databases that used v11 for
		// catalog synchronization converge before the marker backfill.
		sql: [`CREATE TABLE IF NOT EXISTS turn_workspace_transition (
			turn_id    TEXT PRIMARY KEY NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			transition TEXT NOT NULL
		)`,
			`INSERT OR REPLACE INTO session_metadata (key, value)
			SELECT '${AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY}', 'true'
			WHERE EXISTS (SELECT 1 FROM turn_workspace_transition)`].join(';\n'),
	},
	{
		version: 13,
		// Pre-release builds used v10 for catalog synchronization, while the
		// released v10 owns turn delegation. Recreate both tables so either
		// schema converges after the workspace-transition migrations.
		sql: [`CREATE TABLE IF NOT EXISTS turn_delegation (
			turn_id    TEXT PRIMARY KEY NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			delegation TEXT NOT NULL
		)`,
			`CREATE TABLE IF NOT EXISTS catalog_sync_snapshot (
			singleton_id       INTEGER PRIMARY KEY NOT NULL CHECK (singleton_id = 1),
			session_generation TEXT NOT NULL CHECK (length(session_generation) > 0),
			source_revision    INTEGER NOT NULL CHECK (source_revision >= 0),
			projection_version INTEGER NOT NULL CHECK (projection_version >= 0),
			acknowledged_hash  TEXT,
			pending_hash       TEXT,
			pending_payload    TEXT,
			CHECK (acknowledged_hash IS NULL OR length(acknowledged_hash) > 0),
			CHECK (
				(pending_hash IS NULL AND pending_payload IS NULL)
				OR (length(pending_hash) > 0 AND pending_payload IS NOT NULL)
			),
			CHECK (acknowledged_hash IS NOT NULL OR pending_hash IS NOT NULL)
		)`].join(';\n'),
	},
	{
		version: 14,
		sql: `CREATE TABLE IF NOT EXISTS terminal_outputs (
			tool_call_id TEXT PRIMARY KEY NOT NULL,
			turn_id      TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			output       BLOB NOT NULL
		)`,
	},
	{
		version: 15,
		sql: `ALTER TABLE local_turns ADD COLUMN kind TEXT NOT NULL DEFAULT 'local'`,
	},
	{
		version: 16,
		sql: `CREATE TABLE IF NOT EXISTS tool_result_resources (
			tool_call_id TEXT    NOT NULL,
			ordinal      INTEGER NOT NULL,
			turn_id      TEXT    NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			kind         TEXT    NOT NULL,
			name         TEXT    NOT NULL,
			mime_type    TEXT,
			uri          TEXT    NOT NULL,
			size         INTEGER,
			content      BLOB,
			PRIMARY KEY (tool_call_id, ordinal)
		)`,
	},
	{
		version: 17,
		sql: `CREATE TABLE IF NOT EXISTS reasoning_timing (
			response_id TEXT PRIMARY KEY NOT NULL,
			turn_id      TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			started_at   TEXT NOT NULL,
			duration     INTEGER NOT NULL CHECK(duration >= 0)
		)`,
	},
	{
		version: 18,
		sql: `CREATE TABLE IF NOT EXISTS assistant_response_parts (
			response_id TEXT PRIMARY KEY NOT NULL,
			turn_id      TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
			parts        TEXT NOT NULL
		)`,
	},
	{
		version: 19,
		sql: `CREATE TABLE IF NOT EXISTS turn_completion_references (
			turn_id               TEXT PRIMARY KEY NOT NULL REFERENCES turns(id) ON DELETE CASCADE ON UPDATE CASCADE,
			completion_references TEXT NOT NULL
		);
		INSERT OR REPLACE INTO turn_completion_references (turn_id, completion_references)
			SELECT t.id, m.value FROM turns t JOIN session_metadata m
				ON m.key = 'copilot.completionReferences.' || t.event_id;
		DELETE FROM session_metadata WHERE key GLOB 'copilot.completionReferences.*'`,
	},
	{
		version: 20,
		sql: [
			`CREATE TABLE session_metadata_v20 (
				key     TEXT NOT NULL,
				value   TEXT NOT NULL,
				turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE ON UPDATE CASCADE
			)`,
			`INSERT INTO session_metadata_v20 (key, value)
				SELECT key, value FROM session_metadata`,
			`INSERT INTO session_metadata_v20 (key, value, turn_id)
				SELECT 'copilot.completionReferences', completion_references, turn_id FROM turn_completion_references`,
			`DROP TABLE session_metadata`,
			`ALTER TABLE session_metadata_v20 RENAME TO session_metadata`,
			`CREATE UNIQUE INDEX idx_session_metadata_global_key ON session_metadata(key) WHERE turn_id IS NULL`,
			`CREATE UNIQUE INDEX idx_session_metadata_turn_key ON session_metadata(turn_id, key) WHERE turn_id IS NOT NULL`,
			`DROP TABLE turn_completion_references`,
		].join(';\n'),
	},
];

function isStoredAssistantResponsePart(part: unknown): part is StoredAssistantResponsePart {
	if (!part || typeof part !== 'object' || !('kind' in part)) {
		return false;
	}
	if (part.kind === ResponsePartKind.ToolCall) {
		return 'toolCallId' in part && typeof part.toolCallId === 'string';
	}
	if ((part.kind !== ResponsePartKind.Markdown && part.kind !== ResponsePartKind.Reasoning)
		|| !('id' in part) || typeof part.id !== 'string' || !('content' in part) || typeof part.content !== 'string') {
		return false;
	}
	return part.kind === ResponsePartKind.Markdown
		|| ((!('startedAt' in part) || part.startedAt === undefined || (typeof part.startedAt === 'string' && Number.isFinite(Date.parse(part.startedAt))))
			&& (!('duration' in part) || part.duration === undefined || (typeof part.duration === 'number' && Number.isSafeInteger(part.duration) && part.duration >= 0)));
}

// ---- Promise wrappers around callback-based @vscode/sqlite3 API -----------

function dbExec(db: Database, sql: string): Promise<void> {
	return new Promise((resolve, reject) => {
		db.exec(sql, err => err ? reject(err) : resolve());
	});
}

function dbRun(db: Database, sql: string, params: unknown[]): Promise<{ changes: number; lastID: number }> {
	return new Promise((resolve, reject) => {
		db.run(sql, params, function (this: RunResult, err: Error | null) {
			if (err) {
				return reject(err);
			}
			resolve({ changes: this.changes, lastID: this.lastID });
		});
	});
}

function dbGet(db: Database, sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> {
	return new Promise((resolve, reject) => {
		db.get(sql, params, (err: Error | null, row: Record<string, unknown> | undefined) => {
			if (err) {
				return reject(err);
			}
			resolve(row);
		});
	});
}

function dbAll(db: Database, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> {
	return new Promise((resolve, reject) => {
		db.all(sql, params, (err: Error | null, rows: Record<string, unknown>[]) => {
			if (err) {
				return reject(err);
			}
			resolve(rows);
		});
	});
}

function dbClose(db: Database): Promise<void> {
	return new Promise((resolve, reject) => {
		db.close(err => err ? reject(err) : resolve());
	});
}

function dbOpen(path: string): Promise<Database> {
	return new Promise((resolve, reject) => {
		import('@vscode/sqlite3').then(sqlite3 => {
			const db = new sqlite3.default.Database(path, (err: Error | null) => {
				if (err) {
					return reject(err);
				}
				resolve(db);
			});
		}, reject);
	});
}

async function insertFileEdit(db: Database, edit: IFileEditRecord & IFileEditContent): Promise<void> {
	// Ensure the turn exists — lazily insert since the turn record
	// may not have been created by an explicit createTurn() call.
	await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [edit.turnId]);
	await dbRun(
		db,
		`INSERT OR REPLACE INTO file_edits
			(turn_id, tool_call_id, file_path, edit_type, original_path, before_content, after_content, added_lines, removed_lines)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		[
			edit.turnId,
			edit.toolCallId,
			edit.filePath,
			edit.kind,
			edit.originalPath ?? null,
			edit.beforeContent ? Buffer.from(edit.beforeContent) : null,
			edit.afterContent ? Buffer.from(edit.afterContent) : null,
			edit.addedLines ?? null,
			edit.removedLines ?? null,
		],
	);
}

function validateCatalogSyncInteger(name: string, value: number): void {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new Error(`Catalog sync ${name} must be a non-negative safe integer`);
	}
}

function validateCatalogSyncIdentity(name: string, value: unknown): asserts value is string {
	if (typeof value !== 'string' || value.length === 0) {
		throw new Error(`Catalog sync ${name} must be nonempty`);
	}
}

function validateCatalogSyncSnapshot(snapshot: ISessionCatalogSyncPendingSnapshot): void {
	validateCatalogSyncIdentity('sessionGeneration', snapshot.sessionGeneration);
	validateCatalogSyncInteger('sourceRevision', snapshot.sourceRevision);
	validateCatalogSyncInteger('projectionVersion', snapshot.projectionVersion);
	validateCatalogSyncIdentity('payload', snapshot.payload);
	validateCatalogSyncIdentity('payloadHash', snapshot.payloadHash);
}

function validateCatalogSyncAcknowledgement(acknowledgement: ISessionCatalogSyncAcknowledgement): void {
	validateCatalogSyncIdentity('sessionGeneration', acknowledgement.sessionGeneration);
	validateCatalogSyncInteger('sourceRevision', acknowledgement.sourceRevision);
	validateCatalogSyncInteger('projectionVersion', acknowledgement.projectionVersion);
	validateCatalogSyncIdentity('payloadHash', acknowledgement.payloadHash);
}

class SessionDatabaseWriteCancelledError extends Error { }

function validateCatalogSyncWriteBoundary(validate?: SessionCatalogSyncWriteValidator): void {
	if (validate && !validate()) {
		throw new SessionDatabaseWriteCancelledError();
	}
}

function toCatalogSyncSnapshot(row: Record<string, unknown>): ISessionCatalogSyncSnapshot {
	validateCatalogSyncIdentity('sessionGeneration', row.session_generation);
	validateCatalogSyncInteger('sourceRevision', row.source_revision as number);
	validateCatalogSyncInteger('projectionVersion', row.projection_version as number);
	const acknowledgedHash = row.acknowledged_hash;
	let validatedAcknowledgedHash: string | undefined;
	if (acknowledgedHash !== null) {
		validateCatalogSyncIdentity('acknowledgedHash', acknowledgedHash);
		validatedAcknowledgedHash = acknowledgedHash;
	}
	if (row.pending_hash !== null) {
		validateCatalogSyncIdentity('pendingHash', row.pending_hash);
		if (typeof row.pending_payload !== 'string') {
			throw new Error('Catalog sync pending payload must be a string');
		}
		return {
			sessionGeneration: row.session_generation,
			sourceRevision: row.source_revision as number,
			projectionVersion: row.projection_version as number,
			payload: row.pending_payload,
			payloadHash: row.pending_hash,
			acknowledgedHash: validatedAcknowledgedHash,
			state: 'pending',
		};
	}
	validateCatalogSyncIdentity('acknowledgedHash', acknowledgedHash);
	return {
		sessionGeneration: row.session_generation,
		sourceRevision: row.source_revision as number,
		projectionVersion: row.projection_version as number,
		payload: undefined,
		payloadHash: acknowledgedHash,
		acknowledgedHash,
		state: 'acknowledged',
	};
}

/**
 * Applies any pending {@link ISessionDatabaseMigration migrations} to a
 * database. Migrations whose version is greater than the current
 * `PRAGMA user_version` are run inside a serialized transaction. After all
 * migrations complete the pragma is updated to the highest applied version.
 */
export async function runMigrations(db: Database, migrations: readonly ISessionDatabaseMigration[]): Promise<void> {
	// Enable foreign key enforcement — must be set outside a transaction
	// and every time a connection is opened.
	await dbExec(db, 'PRAGMA foreign_keys = ON');

	const row = await dbGet(db, 'PRAGMA user_version', []);
	const currentVersion = (row?.user_version as number | undefined) ?? 0;

	const pending = migrations
		.filter(m => m.version > currentVersion)
		.sort((a, b) => a.version - b.version);

	if (pending.length === 0) {
		return;
	}

	await dbExec(db, 'BEGIN TRANSACTION');
	try {
		for (const migration of pending) {
			await dbExec(db, migration.sql);
			// PRAGMA cannot be parameterized; the version is a trusted literal.
			await dbExec(db, `PRAGMA user_version = ${migration.version}`);
		}
		await dbExec(db, 'COMMIT');
	} catch (err) {
		await dbExec(db, 'ROLLBACK');
		throw err;
	}
}

/**
 * A wrapper around a `@vscode/sqlite3` {@link Database} instance with
 * lazy initialisation.
 *
 * The underlying connection is opened on the first async method call
 * (not at construction time), allowing the object to be created
 * synchronously and shared via a {@link ReferenceCollection}.
 *
 * Calling {@link dispose} closes the connection.
 */
export class SessionDatabase implements ISessionDatabase {

	protected _dbPromise: Promise<Database> | undefined;
	protected _closed: Promise<void> | true | undefined;
	private readonly _fileEditSequencer = new SequencerByKey<string>();

	private readonly _metadataSequencer = new Sequencer();
	private readonly _mutationSequencer = new Sequencer();

	/**
	 * Serializes turn-child writes, prunes, fork remaps, and restore reads.
	 * `@vscode/sqlite3` runs in parallelized mode (see {@link _metadataSequencer}), so a
	 * fire-and-forget child write submitted before a truncation can otherwise complete *after*
	 * it and resurrect a row the truncation was meant to remove, and a read can otherwise overtake
	 * a write it was submitted after. Mutations must go through {@link _mutateTurnUsage} rather
	 * than queueing on this directly, so they are tracked for {@link whenIdle}.
	 */
	private readonly _turnUsageSequencer = new Sequencer();

	/**
	 * Whether this database may hold rows kept for other chats (`undefined` until read). Conservative:
	 * set before foreign ids are written and cleared only once none can be committed, so a statement
	 * skips the foreign-row filter only when the database has none; a database without them runs the
	 * unfiltered statement. This connection is the only writer of the list.
	 */
	private _foreignTurns: boolean | undefined;
	private _foreignTurnsGeneration = 0;

	private async _mayHaveForeignTurns(db: Database): Promise<boolean> {
		if (this._foreignTurns !== undefined) {
			return this._foreignTurns;
		}
		const generation = this._foreignTurnsGeneration;
		const row = await dbGet(db, 'SELECT value FROM session_metadata WHERE key = ? AND turn_id IS NULL', [SESSION_FOREIGN_TURN_IDS_METADATA_KEY]);
		const foreign = hasForeignTurnIds(row?.value);
		if (generation === this._foreignTurnsGeneration) {
			this._foreignTurns = foreign;
			return foreign;
		}
		// A write changed the list while this read ran: take its value, else keep filtering.
		return this._foreignTurns ?? true;
	}

	private _noteForeignTurns(foreign: boolean): void {
		this._foreignTurnsGeneration++;
		this._foreignTurns = foreign;
	}

	/** After a committed removal of the list, unless a later write noted foreign rows since. */
	private _clearForeignTurnsIfUnchanged(cleared: number | undefined): void {
		if (cleared !== undefined && cleared === this._foreignTurnsGeneration) {
			this._noteForeignTurns(false);
		}
	}

	private _queueOperation<T>(operation: (db: Database) => Promise<T>): Promise<T> {
		return this._mutationSequencer.queue(async () => operation(await this._ensureDb()));
	}

	/**
	 * Queues a mutation on the shared connection. Transaction bodies call
	 * their statements directly after acquiring this sequencer to avoid
	 * reentrant acquisition.
	 */
	protected _queueMutation<T>(operation: (db: Database) => Promise<T>): Promise<T> {
		return this._queueOperation(operation);
	}

	private _mutate<T>(operation: (db: Database) => Promise<T>): Promise<T> {
		return this._track(() => this._queueMutation(operation));
	}

	private _queueTransaction<T>(operation: (db: Database) => Promise<T>): Promise<T> {
		return this._queueMutation(async db => {
			await dbExec(db, 'BEGIN TRANSACTION');
			try {
				const result = await operation(db);
				await dbExec(db, 'COMMIT');
				return result;
			} catch (err) {
				await dbExec(db, 'ROLLBACK');
				throw err;
			}
		});
	}

	/**
	 * Runs a mutation that touches sequenced turn data, tracked for
	 * {@link whenIdle} and serialized against every other such mutation.
	 */
	private _mutateTurnUsage(operation: (db: Database) => Promise<void>): Promise<void> {
		return this._track(() => this._turnUsageSequencer.queue(() => this._queueMutation(operation)));
	}

	private _queueTurnData<T>(operation: (db: Database) => Promise<T>): Promise<T> {
		return this._turnUsageSequencer.queue(() => this._queueOperation(operation));
	}

	/**
	 * Runs an atomic mutation touching metadata and sequenced turn data.
	 * Always acquire sequencers in metadata, turn-data, mutation order.
	 */
	protected _mutateMetadataAndTurnUsage(operation: (db: Database) => Promise<void>): Promise<void> {
		return this._track(() => this._metadataSequencer.queue(() =>
			this._turnUsageSequencer.queue(() =>
				this._queueTransaction(operation)
			)
		));
	}

	private _mutateMetadata<T>(operation: (db: Database) => Promise<T>, turnId?: string): Promise<T> {
		return this._track(() => this._metadataSequencer.queue(() =>
			turnId !== undefined
				? this._turnUsageSequencer.queue(() => this._queueTransaction(operation))
				: this._queueTransaction(operation)
		));
	}

	private async _deleteWorkspaceTransitionMarkerIfEmpty(db: Database): Promise<void> {
		await dbRun(
			db,
			`DELETE FROM session_metadata
				WHERE key = ? AND turn_id IS NULL
				AND NOT EXISTS (SELECT 1 FROM turn_workspace_transition)`,
			[AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY],
		);
	}

	/**
	 * In-flight write operations. Tracked so {@link whenIdle} can await them
	 * before the process exits — without this, a `SIGTERM` arriving between
	 * a fire-and-forget mutating call (e.g. `setMetadata`) being invoked and
	 * its underlying SQLite query completing would silently drop the write.
	 * Every public mutating method routes its returned promise through
	 * {@link _track}; reads (`getMetadata`, `getFileEdits`, ...) skip
	 * tracking since shutdown does not need to wait for them.
	 */
	private readonly _pendingWrites = new Set<Promise<unknown>>();

	constructor(
		private readonly _path: string,
		private readonly _migrations: readonly ISessionDatabaseMigration[] = sessionDatabaseMigrations,
		private readonly _onDidRunStatement?: (sql: string) => Promise<void>,
	) { }

	/**
	 * Opens (or creates) a SQLite database at {@link path} and applies
	 * any pending migrations. Only used in tests where synchronous
	 * construction + immediate readiness is desired.
	 */
	static async open(path: string, migrations: readonly ISessionDatabaseMigration[] = sessionDatabaseMigrations): Promise<SessionDatabase> {
		const inst = new SessionDatabase(path, migrations);
		await inst._ensureDb();
		return inst;
	}

	protected _ensureDb(): Promise<Database> {
		if (this._closed) {
			return Promise.reject(new Error('SessionDatabase has been disposed'));
		}
		if (!this._dbPromise) {
			this._dbPromise = (async () => {
				// Ensure the parent directory exists before SQLite tries to
				// create the database file.
				await fs.promises.mkdir(dirname(this._path), { recursive: true });
				const db = await dbOpen(this._path);
				try {
					await configureSqliteJournal(db, this._path);
					await runMigrations(db, this._migrations);
				} catch (err) {
					await dbClose(db);
					this._dbPromise = undefined;
					throw err;
				}
				// If dispose() was called while we were opening, close immediately.
				if (this._closed) {
					await dbClose(db);
					throw new Error('SessionDatabase has been disposed');
				}
				return db;
			})().catch(err => {
				this._dbPromise = undefined;
				throw err;
			});
		}
		return this._dbPromise;
	}

	/**
	 * Returns the names of all user-created tables in the database.
	 * Useful for testing migration behavior.
	 */
	async getAllTables(): Promise<string[]> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`, []);
		return rows.map(r => r.name as string);
	}

	// ---- Turns ----------------------------------------------------------

	createTurn(turnId: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
		});
	}

	deleteTurn(turnId: string): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			// Turn-owned file edits, usage, and workspace transitions cascade-delete.
			await dbRun(db, 'DELETE FROM local_turns WHERE turn_id = ?', [turnId]);
			await dbRun(db, 'DELETE FROM turns WHERE id = ?', [turnId]);
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		});
	}

	setTurnEventId(turnId: string, eventId: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			// Only set the event ID if not already set — steering messages
			// trigger additional user.message events within the same turn,
			// and we must preserve the first (boundary) event ID.
			await dbRun(db, 'UPDATE turns SET event_id = ? WHERE id = ? AND event_id IS NULL', [eventId, turnId]);
		});
	}

	getTurnEventId(turnId: string): Promise<string | undefined> {
		return this._queueOperation(async db => {
			const row = await dbGet(db, 'SELECT event_id FROM turns WHERE id = ?1 OR event_id = ?1 LIMIT 1', [turnId]);
			return row?.event_id as string | undefined ?? undefined;
		});
	}

	getNextTurnEventId(turnId: string): Promise<string | undefined> {
		return this._queueOperation(async db => {
			// `turns.id` is the canonical turn key — either a live `request_xxx`
			// dispatched by the client or, for sessions restored from disk, the
			// SDK envelope id surfaced by `mapSessionEvents`. The `event_id`
			// fallback covers the case where the caller asks about a turn that
			// was set up live (id=`request_xxx`) but is now being referenced
			// via the SDK event id, or vice versa.
			const foreign = await this._mayHaveForeignTurns(db);
			const row = await dbGet(
				db,
				`SELECT event_id FROM turns
					WHERE rowid > ${ownTurnRowidSql(foreign)}${andOwnTurn('id', foreign)}
					ORDER BY rowid LIMIT 1`,
				[turnId],
			);
			return row?.event_id as string | undefined ?? undefined;
		});
	}

	getFirstTurnEventId(): Promise<string | undefined> {
		return this._queueOperation(async db => {
			const row = await dbGet(db, `SELECT event_id FROM turns${whereOwnTurn('id', await this._mayHaveForeignTurns(db))} ORDER BY rowid LIMIT 1`, []);
			return row?.event_id as string | undefined ?? undefined;
		});
	}

	hasConversationTurns(): Promise<boolean> {
		return this._queueOperation(async db => {
			const foreign = await this._mayHaveForeignTurns(db);
			const row = await dbGet(db, `SELECT
				EXISTS(SELECT 1 FROM turns${whereOwnTurn('id', foreign)} LIMIT 1) AS has_turns,
				EXISTS(SELECT 1 FROM local_turns WHERE ${ownPersistedTurn('chat_uri')} LIMIT 1) AS has_persisted_turns`, []);
			return !!row?.has_turns || !!row?.has_persisted_turns;
		});
	}

	setTurnUsage(turnId: string, usage: string): Promise<void> {
		return this._mutateTurnUsage(async db => {
			// Ensure the turn exists — lazily insert since the turn record may not
			// have been created by an explicit createTurn() call. This is what makes
			// the row reachable by the cascade on every prune path; see migration 9
			// for why creating it cannot perturb turn ordering.
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			await dbRun(db, 'INSERT OR REPLACE INTO turn_usage (turn_id, usage) VALUES (?, ?)', [turnId, usage]);
		});
	}

	async getTurnUsages(): Promise<Map<string, string>> {
		// Queued on the same sequencer as the writes, not run directly: `setTurnUsage` is
		// fire-and-forget and `@vscode/sqlite3` is parallelized, so a restore that reads straight
		// through can miss a write submitted before it and permanently rebuild that turn without
		// its cost. Read-after-write ordering is what makes the overlay deterministic.
		return this._turnUsageSequencer.queue(async () => {
			const db = await this._ensureDb();
			// Left-join `turns` so a usage row recorded against a live request id is
			// also reachable by the SDK event id a restored turn is keyed by.
			const rows = await dbAll(
				db,
				`SELECT u.turn_id AS turn_id, t.event_id AS event_id, u.usage AS usage
				FROM turn_usage u LEFT JOIN turns t ON t.id = u.turn_id`,
				[],
			);
			const result = new Map<string, string>();
			for (const row of rows) {
				const usage = row.usage as string;
				result.set(row.turn_id as string, usage);
				const eventId = row.event_id as string | null;
				if (eventId) {
					result.set(eventId, usage);
				}
			}
			return result;
		});
	}

	setAssistantResponseParts(turnId: string, responseId: string, parts: readonly StoredAssistantResponsePart[]): Promise<void> {
		const valid = parts.every(isStoredAssistantResponsePart);
		const serialized = JSON.stringify(parts);
		return this._mutate(async db => {
			if (!valid) {
				throw new Error('Invalid assistant response parts');
			}
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			await dbRun(db, 'INSERT OR REPLACE INTO assistant_response_parts (response_id, turn_id, parts) VALUES (?, ?, ?)',
				[responseId, turnId, serialized]);
		});
	}

	async getAssistantResponseParts(): Promise<Map<string, readonly StoredAssistantResponsePart[]>> {
		await this.whenIdle();
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT response_id, parts FROM assistant_response_parts', []);
		const result = new Map<string, readonly StoredAssistantResponsePart[]>();
		for (const row of rows) {
			if (typeof row.response_id !== 'string' || typeof row.parts !== 'string') {
				throw new Error('Invalid persisted assistant response parts');
			}
			const parts: unknown = JSON.parse(row.parts);
			if (!Array.isArray(parts) || !parts.every(isStoredAssistantResponsePart)) {
				throw new Error(`Invalid persisted assistant response parts for ${row.response_id}`);
			}
			result.set(row.response_id, parts);
		}
		return result;
	}

	setTurnDelegation(turnId: string, delegation: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			await dbRun(db, 'INSERT OR REPLACE INTO turn_delegation (turn_id, delegation) VALUES (?, ?)', [turnId, delegation]);
		});
	}

	async getTurnDelegations(): Promise<Map<string, string>> {
		await this.whenIdle();
		const db = await this._ensureDb();
		const rows = await dbAll(
			db,
			`SELECT d.turn_id AS turn_id, t.event_id AS event_id, d.delegation AS delegation
			FROM turn_delegation d LEFT JOIN turns t ON t.id = d.turn_id`,
			[],
		);
		const result = new Map<string, string>();
		for (const row of rows) {
			const delegation = row.delegation as string;
			result.set(row.turn_id as string, delegation);
			const eventId = row.event_id as string | null;
			if (eventId) {
				result.set(eventId, delegation);
			}
		}
		return result;
	}

	setTurnWorkspaceTransition(turnId: string, transition: string): Promise<void> {
		return this.setWorkspaceConversion(turnId, transition, {});
	}

	setWorkspaceConversion(turnId: string, transition: string, metadata: Readonly<Record<string, string>>): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			await dbRun(db, 'INSERT OR REPLACE INTO turn_workspace_transition (turn_id, transition) VALUES (?, ?)', [turnId, transition]);
			for (const [key, value] of Object.entries({ ...metadata, [AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY]: 'true' })) {
				await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, NULL)', [key, value]);
			}
		});
	}

	deleteTurnWorkspaceTransition(turnId: string): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			await dbRun(db, 'DELETE FROM turn_workspace_transition WHERE turn_id = ?', [turnId]);
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		});
	}

	async getTurnWorkspaceTransitions(): Promise<Map<string, string>> {
		return this._turnUsageSequencer.queue(() => this._queueMutation(async db => {
			const rows = await dbAll(
				db,
				`SELECT w.turn_id AS turn_id, t.event_id AS event_id, w.transition AS transition
				FROM turn_workspace_transition w LEFT JOIN turns t ON t.id = w.turn_id`,
				[],
			);
			const result = new Map<string, string>();
			for (const row of rows) {
				const transition = row.transition as string;
				result.set(row.turn_id as string, transition);
				const eventId = row.event_id as string | null;
				if (eventId) {
					result.set(eventId, transition);
				}
			}
			return result;
		}));
	}

	setTurnCheckpointRef(turnId: string, ref: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			await dbRun(db, 'UPDATE turns SET checkpoint_ref = ? WHERE id = ?', [ref, turnId]);
		});
	}

	async getTurnCheckpointRef(turnId: string): Promise<string | undefined> {
		const db = await this._ensureDb();
		const row = await dbGet(db, `SELECT checkpoint_ref FROM turns WHERE (id = ?1 OR event_id = ?1)${andOwnTurn('id', await this._mayHaveForeignTurns(db))} LIMIT 1`, [turnId]);
		return row?.checkpoint_ref as string | undefined ?? undefined;
	}

	async getPreviousCheckpointRef(turnId: string): Promise<string | undefined> {
		const db = await this._ensureDb();
		const foreign = await this._mayHaveForeignTurns(db);
		const row = await dbGet(
			db,
			`SELECT checkpoint_ref FROM turns
				WHERE rowid < ${ownTurnRowidSql(foreign)}
					AND checkpoint_ref IS NOT NULL${andOwnTurn('id', foreign)}
				ORDER BY rowid DESC LIMIT 1`,
			[turnId],
		);
		return row?.checkpoint_ref as string | undefined ?? undefined;
	}

	async getAllCheckpointRefs(): Promise<string[]> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT checkpoint_ref FROM turns WHERE checkpoint_ref IS NOT NULL ORDER BY rowid', []);
		return rows.map(r => r.checkpoint_ref as string);
	}

	async getTurnsWithCheckpointRefs(): Promise<ITurnCheckpointRecord[]> {
		const db = await this._ensureDb();
		const foreign = await this._mayHaveForeignTurns(db);
		const rows = await dbAll(db, `SELECT id, event_id, checkpoint_ref, ${foreign ? `(id IN ${FOREIGN_TURN_IDS_SQL})` : '0'} AS is_foreign
			FROM turns WHERE checkpoint_ref IS NOT NULL ORDER BY rowid`, []);
		return rows.map(row => ({
			turnId: row.id as string,
			eventId: (row.event_id as string | null) ?? undefined,
			checkpointRef: row.checkpoint_ref as string,
			foreign: row.is_foreign === 1,
		}));
	}

	async getMaxTurnRowid(): Promise<number> {
		const db = await this._ensureDb();
		const row = await dbGet(db, 'SELECT COALESCE(MAX(rowid), 0) AS max_rowid FROM turns', []);
		return row?.max_rowid as number;
	}

	async getRowsWatermark(): Promise<ISessionRowsWatermark> {
		const db = await this._ensureDb();
		// One statement: a single row without a draft when there are none.
		const rows = await dbAll(db, `SELECT (SELECT COALESCE(MAX(rowid), 0) FROM turns) AS max_rowid, d.chat_uri, d.draft
			FROM (SELECT 1) LEFT JOIN chat_drafts d ON 1 = 1`, []);
		const drafts = new Map<string, Message>();
		for (const row of rows) {
			if (typeof row.chat_uri === 'string' && typeof row.draft === 'string') {
				try {
					drafts.set(row.chat_uri, JSON.parse(row.draft) as Message);
				} catch {
					// A malformed draft reads as none, as getChatDraft reads it.
				}
			}
		}
		return { maxTurnRowid: rows[0].max_rowid as number, drafts };
	}

	setForeignRows(ownerChat: string, turnIds: readonly string[]): Promise<void> {
		let cleared: number | undefined;
		return this._mutateMetadataAndTurnUsage(async db => {
			// Before the write: a statement racing it filters rather than missing committed foreign rows.
			this._noteForeignTurns(true);
			await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, NULL)', [SESSION_ROW_OWNER_CHAT_METADATA_KEY, ownerChat]);
			await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, NULL)', [SESSION_FOREIGN_TURN_IDS_METADATA_KEY, JSON.stringify([...new Set(turnIds)])]);
			if (turnIds.length === 0) {
				cleared = this._foreignTurnsGeneration;
			}
		}).then(() => this._clearForeignTurnsIfUnchanged(cleared));
	}

	truncateFromTurn(turnId: string): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			// Delete the target turn and all turns inserted after it (by rowid order).
			// Turn-owned child records cascade-delete via their foreign keys.
			// The target resolves as in `getNextTurnEventId`, so a restored turn
			// addressed by its SDK event id prunes the turns the SDK removed.
			const foreign = await this._mayHaveForeignTurns(db);
			await dbRun(db,
				`DELETE FROM local_turns WHERE ${ownPersistedTurn('chat_uri')} AND turn_id IN (
					SELECT id FROM turns WHERE rowid >= ${ownTurnRowidSql(foreign)}${andOwnTurn('id', foreign)}
				)`,
				[turnId],
			);
			await dbRun(db,
				`DELETE FROM turns WHERE rowid >= ${ownTurnRowidSql(foreign)}${andOwnTurn('id', foreign)}`,
				[turnId],
			);
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		});
	}

	deleteTurnsAfter(turnId: string): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			// Delete all turns inserted after the given turn (by rowid order),
			// keeping the given turn itself. Turn-owned child records cascade-delete.
			// The given turn resolves as in `getNextTurnEventId`, so a restored turn
			// addressed by its SDK event id prunes the turns the SDK removed.
			const foreign = await this._mayHaveForeignTurns(db);
			await dbRun(db,
				`DELETE FROM local_turns WHERE ${ownPersistedTurn('chat_uri')} AND turn_id IN (
					SELECT id FROM turns WHERE rowid > ${ownTurnRowidSql(foreign)}${andOwnTurn('id', foreign)}
				)`,
				[turnId],
			);
			await dbRun(db,
				`DELETE FROM turns WHERE rowid > ${ownTurnRowidSql(foreign)}${andOwnTurn('id', foreign)}`,
				[turnId],
			);
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		});
	}

	deleteAllTurns(): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			// Turn-owned child records cascade-delete via their foreign keys.
			await dbExec(db, `DELETE FROM turns${whereOwnTurn('id', await this._mayHaveForeignTurns(db))}`);
			await dbExec(db, `DELETE FROM local_turns WHERE ${ownPersistedTurn('chat_uri')}`);
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		});
	}

	deleteProviderTurns(providerTurnIds: readonly string[], afterHostTurnId?: string): Promise<void> {
		return this._mutateMetadataAndTurnUsage(async db => {
			const foreign = await this._mayHaveForeignTurns(db);
			await dbRun(db,
				`DELETE FROM turns
					WHERE (id IN (SELECT value FROM json_each(?1)) OR event_id IN (SELECT value FROM json_each(?1))
						OR (rowid > (SELECT rowid FROM turns WHERE id = ?2${andOwnTurn('id', foreign)})
							AND event_id = (SELECT event_id FROM turns WHERE id = ?2${andOwnTurn('id', foreign)})))
						AND id NOT IN (SELECT turn_id FROM local_turns)${andOwnTurn('id', foreign)}`,
				[JSON.stringify(providerTurnIds), afterHostTurnId ?? null],
			);
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		});
	}

	// ---- Host-persisted turns -------------------------------------------

	insertPersistedTurn(record: IPersistedTurnRecord): Promise<void> {
		return this._mutate(async db => {
			if (record.kind === 'failed') {
				await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [record.turnId]);
			}
			await dbRun(db,
				`INSERT OR REPLACE INTO local_turns (turn_id, chat_uri, anchor_turn_id, seq, payload, kind)
				VALUES (?, ?, ?, COALESCE(?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM local_turns)), ?, ?)`,
				[record.turnId, record.chatUri, record.anchorTurnId ?? null, record.seq ?? null, record.payload, record.kind],
			);
		});
	}

	async getPersistedTurns(): Promise<Array<IPersistedTurnRecord & { seq: number }>> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT turn_id, chat_uri, anchor_turn_id, seq, payload, kind FROM local_turns ORDER BY seq', []);
		return rows.map(toPersistedTurnRecord);
	}

	async getPersistedTurnsForChat(chatUri: string): Promise<Array<IPersistedTurnRecord & { seq: number }>> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT turn_id, chat_uri, anchor_turn_id, seq, payload, kind FROM local_turns WHERE chat_uri = ? ORDER BY seq', [chatUri]);
		return rows.map(toPersistedTurnRecord);
	}

	deletePersistedTurns(turnIds: readonly string[]): Promise<void> {
		return this._track(() => {
			if (turnIds.length === 0) {
				return Promise.resolve();
			}
			return this._queueMutation(async db => {
				const placeholders = turnIds.map(() => '?').join(',');
				await dbRun(db, `DELETE FROM local_turns WHERE turn_id IN (${placeholders})`, [...turnIds]);
			});
		});
	}

	// ---- File edits -----------------------------------------------------

	storeFileEdit(edit: IFileEditRecord & IFileEditContent): Promise<void> {
		return this._track(() => this._fileEditSequencer.queue(edit.filePath, () => this._queueMutation(db => insertFileEdit(db, edit))));
	}

	storeFileEdits(edits: readonly (IFileEditRecord & IFileEditContent)[], beforeCommit?: (readContent: ISessionDatabase['readFileEditContent']) => Promise<void> | void): Promise<void> {
		if (edits.length === 0) {
			return Promise.resolve();
		}
		const filePath = edits[0].filePath;
		if (edits.some(edit => edit.filePath !== filePath)) {
			return Promise.reject(new Error('storeFileEdits requires edits of a single file'));
		}
		return this._track(() => this._fileEditSequencer.queue(filePath, () => this._queueTransaction(async db => {
			for (const edit of edits) {
				await insertFileEdit(db, edit);
			}
			await beforeCommit?.((toolCallId, path) => this._readFileEditContent(db, toolCallId, path));
		})));
	}

	async getFileEdits(toolCallIds: string[]): Promise<IFileEditRecord[]> {
		if (toolCallIds.length === 0) {
			return [];
		}
		const db = await this._ensureDb();
		const placeholders = toolCallIds.map(() => '?').join(',');
		const rows = await dbAll(
			db,
			`SELECT turn_id, tool_call_id, file_path, edit_type, original_path, added_lines, removed_lines
				FROM file_edits
				WHERE tool_call_id IN (${placeholders})
				ORDER BY rowid`,
			toolCallIds,
		);
		return rows.map(row => ({
			turnId: row.turn_id as string,
			toolCallId: row.tool_call_id as string,
			filePath: row.file_path as string,
			kind: (row.edit_type as IFileEditRecord['kind']) ?? 'edit',
			originalPath: row.original_path as string | undefined ?? undefined,
			addedLines: row.added_lines as number | undefined ?? undefined,
			removedLines: row.removed_lines as number | undefined ?? undefined,
		}));
	}

	async getAllFileEdits(): Promise<IFileEditRecord[]> {
		const db = await this._ensureDb();
		const rows = await dbAll(
			db,
			`SELECT turn_id, tool_call_id, file_path, edit_type, original_path, added_lines, removed_lines
				FROM file_edits
				ORDER BY rowid`,
			[],
		);
		return rows.map(row => ({
			turnId: row.turn_id as string,
			toolCallId: row.tool_call_id as string,
			filePath: row.file_path as string,
			kind: (row.edit_type as IFileEditRecord['kind']) ?? 'edit',
			originalPath: row.original_path as string | undefined ?? undefined,
			addedLines: row.added_lines as number | undefined ?? undefined,
			removedLines: row.removed_lines as number | undefined ?? undefined,
		}));
	}

	async getFileEditsByTurn(turnId: string): Promise<IFileEditRecord[]> {
		const db = await this._ensureDb();
		const foreign = await this._mayHaveForeignTurns(db);
		const rows = await dbAll(
			db,
			`SELECT turn_id, tool_call_id, file_path, edit_type, original_path, added_lines, removed_lines
				FROM file_edits
				WHERE turn_id IN (
					SELECT id FROM turns WHERE (id = ?1 OR (event_id = ?1 AND NOT EXISTS (
						SELECT 1 FROM turns WHERE id = ?1${andOwnTurn('id', foreign)}
					)))${andOwnTurn('id', foreign)}
				)
				ORDER BY rowid`,
			[turnId],
		);
		return rows.map(row => ({
			turnId: row.turn_id as string,
			toolCallId: row.tool_call_id as string,
			filePath: row.file_path as string,
			kind: (row.edit_type as IFileEditRecord['kind']) ?? 'edit',
			originalPath: row.original_path as string | undefined ?? undefined,
			addedLines: row.added_lines as number | undefined ?? undefined,
			removedLines: row.removed_lines as number | undefined ?? undefined,
		}));
	}

	async readFileEditContent(toolCallId: string, filePath: string): Promise<IFileEditContent | undefined> {
		return this._fileEditSequencer.queue(filePath, async () => this._readFileEditContent(await this._ensureDb(), toolCallId, filePath));
	}

	private async _readFileEditContent(db: Database, toolCallId: string, filePath: string): Promise<IFileEditContent | undefined> {
		const row = await dbGet(
			db,
			`SELECT before_content, after_content
				FROM file_edits
				WHERE tool_call_id = ? AND file_path = ?`,
			[toolCallId, filePath],
		);
		if (!row) {
			return undefined;
		}
		return {
			beforeContent: row.before_content ? toUint8Array(row.before_content) : undefined,
			afterContent: row.after_content ? toUint8Array(row.after_content) : undefined,
		};
	}

	// ---- Terminal outputs -----------------------------------------------

	storeTerminalOutput(turnId: string, toolCallId: string, content: Uint8Array): Promise<void> {
		if (content.byteLength > MAX_TERMINAL_OUTPUT_BYTES) {
			return Promise.reject(new Error(`Terminal output exceeds the ${MAX_TERMINAL_OUTPUT_BYTES}-byte limit`));
		}
		return this._mutateTurnUsage(async db => {
			const result = await dbRun(
				db,
				`INSERT INTO terminal_outputs (tool_call_id, turn_id, output)
					SELECT ?, ?, ?
					WHERE EXISTS (SELECT 1 FROM turns WHERE id = ?)
					ON CONFLICT(tool_call_id) DO UPDATE SET
						turn_id = excluded.turn_id,
						output = excluded.output`,
				[toolCallId, turnId, Buffer.from(content), turnId],
			);
			if (result.changes === 0) {
				throw new Error(`Cannot store terminal output for missing turn '${turnId}'`);
			}
		});
	}

	deleteTerminalOutput(toolCallId: string): Promise<void> {
		return this._mutateTurnUsage(async db => {
			await dbRun(db, 'DELETE FROM terminal_outputs WHERE tool_call_id = ?', [toolCallId]);
		});
	}

	getTerminalOutputSize(toolCallId: string): Promise<number | undefined> {
		return this._queueTurnData(async db => {
			const row = await dbGet(db, 'SELECT length(output) AS size FROM terminal_outputs WHERE tool_call_id = ?', [toolCallId]);
			return row?.size as number | undefined ?? undefined;
		});
	}

	getTerminalOutputSizes(toolCallIds: readonly string[]): Promise<Map<string, number>> {
		return this._queueTurnData(async db => {
			const result = new Map<string, number>();
			if (toolCallIds.length === 0) {
				return result;
			}
			// Bind the ids as one JSON array so large sessions stay within SQLite's bound-parameter limit.
			const rows = await dbAll(db,
				'SELECT tool_call_id, length(output) AS size FROM terminal_outputs WHERE tool_call_id IN (SELECT value FROM json_each(?))',
				[JSON.stringify(toolCallIds)],
			);
			for (const row of rows) {
				result.set(row.tool_call_id as string, row.size as number);
			}
			return result;
		});
	}

	readTerminalOutput(toolCallId: string): Promise<Uint8Array | undefined> {
		return this._queueTurnData(async db => {
			const sizeRow = await dbGet(db, 'SELECT length(output) AS size FROM terminal_outputs WHERE tool_call_id = ?', [toolCallId]);
			if (!sizeRow) {
				return undefined;
			}
			const size = sizeRow.size as number;
			if (size > MAX_TERMINAL_OUTPUT_BYTES) {
				throw new Error(`Stored terminal output exceeds the ${MAX_TERMINAL_OUTPUT_BYTES}-byte limit`);
			}
			const row = await dbGet(db, 'SELECT output FROM terminal_outputs WHERE tool_call_id = ?', [toolCallId]);
			return row ? toUint8Array(row.output) : undefined;
		});
	}

	// ---- Tool result resources ------------------------------------------

	storeToolResultResources(turnId: string, toolCallId: string, rows: readonly (IToolResultResource & { content?: Uint8Array })[]): Promise<void> {
		if (rows.some(row => row.kind === 'embedded' && row.content && row.content.byteLength > MAX_TOOL_RESULT_RESOURCE_BYTES)) {
			return Promise.reject(new Error(`Tool result resource exceeds the ${MAX_TOOL_RESULT_RESOURCE_BYTES}-byte limit`));
		}
		return this._track(() => this._turnUsageSequencer.queue(() => this._queueTransaction(async db => {
			if (!await dbGet(db, 'SELECT 1 FROM turns WHERE id = ?', [turnId])) {
				throw new Error(`Cannot store tool result resources for missing turn '${turnId}'`);
			}
			await dbRun(db, 'DELETE FROM tool_result_resources WHERE tool_call_id = ?', [toolCallId]);
			for (const row of rows) {
				await dbRun(db,
					`INSERT INTO tool_result_resources (tool_call_id, ordinal, turn_id, kind, name, mime_type, uri, size, content)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					[toolCallId, row.ordinal, turnId, row.kind, row.name, row.mimeType ?? null, row.uri, row.size ?? null,
						row.kind === 'embedded' && row.content ? Buffer.from(row.content) : null],
				);
			}
		})));
	}

	getToolResultResources(toolCallIds: string[]): Promise<Map<string, IToolResultResource[]>> {
		return this._queueTurnData(async db => {
			const result = new Map<string, IToolResultResource[]>();
			if (toolCallIds.length === 0) {
				return result;
			}
			const placeholders = toolCallIds.map(() => '?').join(',');
			const rows = await dbAll(db,
				`SELECT tool_call_id, ordinal, kind, name, mime_type, uri, size FROM tool_result_resources
					WHERE tool_call_id IN (${placeholders}) ORDER BY ordinal`,
				toolCallIds,
			);
			for (const row of rows) {
				const toolCallId = row.tool_call_id as string;
				let resources = result.get(toolCallId);
				if (!resources) {
					resources = [];
					result.set(toolCallId, resources);
				}
				resources.push({
					ordinal: row.ordinal as number,
					kind: row.kind as IToolResultResource['kind'],
					name: row.name as string,
					mimeType: row.mime_type as string | null ?? undefined,
					uri: row.uri as string,
					size: row.size as number | null ?? undefined,
				});
			}
			return result;
		});
	}

	readToolResultResourceContent(toolCallId: string, ordinal: number): Promise<{ content: Uint8Array; mimeType?: string } | undefined> {
		return this._queueTurnData(async db => {
			const sizeRow = await dbGet(db, `SELECT length(content) AS size FROM tool_result_resources WHERE tool_call_id = ? AND ordinal = ? AND kind = 'embedded'`, [toolCallId, ordinal]);
			if (!sizeRow || sizeRow.size === null) {
				return undefined;
			}
			if ((sizeRow.size as number) > MAX_TOOL_RESULT_RESOURCE_BYTES) {
				throw new Error(`Stored tool result resource exceeds the ${MAX_TOOL_RESULT_RESOURCE_BYTES}-byte limit`);
			}
			const row = await dbGet(db, 'SELECT content, mime_type FROM tool_result_resources WHERE tool_call_id = ? AND ordinal = ?', [toolCallId, ordinal]);
			return row ? { content: toUint8Array(row.content), mimeType: row.mime_type as string | null ?? undefined } : undefined;
		});
	}

	// ---- Session metadata -----------------------------------------------

	async getTurnMetadata(key: string, turnOrEventId?: string): Promise<Map<string, string>> {
		await this.whenIdle();
		return this._queueTurnData(async db => {
			const rows = await dbAll(db,
				`SELECT m.turn_id, t.event_id, m.value
				FROM session_metadata m JOIN turns t ON t.id = m.turn_id
				WHERE m.key = ?1${turnOrEventId === undefined ? '' : ' AND m.turn_id IN (SELECT id FROM turns WHERE id = ?2 OR event_id = ?2)'}${andOwnTurn('t.id', await this._mayHaveForeignTurns(db))}
				ORDER BY t.rowid`,
				turnOrEventId === undefined ? [key] : [key, turnOrEventId],
			);
			const result = new Map<string, string>();
			for (const row of rows) {
				const value = row.value as string;
				result.set(row.turn_id as string, value);
				const eventId = row.event_id as string | null;
				if (eventId !== null) {
					result.set(eventId, value);
				}
			}
			return result;
		});
	}

	async getMetadata(key: string, turnId?: string): Promise<string | undefined> {
		const db = await this._ensureDb();
		const row = await dbGet(db, 'SELECT value FROM session_metadata WHERE key = ? AND turn_id IS ?', [key, turnId ?? null]);
		return row?.value as string | undefined;
	}

	async getMetadataObject<T extends Record<string, unknown>>(obj: T, turnId?: string): Promise<{ [K in keyof T]: string | undefined }> {
		const keys = Object.keys(obj) as (keyof T & string)[];
		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		const result = {} as { [K in keyof T]: string | undefined };
		if (keys.length === 0) {
			return result;
		}
		const db = await this._ensureDb();
		const placeholders = keys.map(() => '?').join(',');
		const rows = await dbAll(db, `SELECT key, value FROM session_metadata WHERE key IN (${placeholders}) AND turn_id IS ?`, [...keys, turnId ?? null]);
		for (const key of keys) {
			result[key] = undefined;
		}
		for (const row of rows) {
			result[row.key as keyof T] = row.value as string;
		}
		return result;
	}

	async getMetadataByPrefix(prefix: string, turnId?: string): Promise<Record<string, string>> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT key, value FROM session_metadata WHERE substr(key, 1, length(?1)) = ?1 AND turn_id IS ?2 ORDER BY key', [prefix, turnId ?? null]);
		return Object.fromEntries(rows.map(row => [row.key as string, row.value as string]));
	}

	applyMetadataChanges(set: Readonly<Record<string, string>>, remove: readonly string[], turnId?: string): Promise<void> {
		return this._applyMetadataChanges(set, remove, turnId);
	}

	private _applyMetadataChanges(set: Readonly<Record<string, string>>, remove: readonly string[], turnId?: string): Promise<void> {
		return this._mutateMetadata(async db => {
			const entries = Object.entries(set);
			if (turnId !== undefined && entries.length > 0) {
				await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			}
			for (const [key, value] of entries) {
				await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, ?)', [key, value, turnId ?? null]);
			}
			if (remove.length > 0) {
				await dbRun(db, `DELETE FROM session_metadata WHERE key IN (${remove.map(() => '?').join(',')}) AND turn_id IS ?`, [...remove, turnId ?? null]);
			}
		}, turnId);
	}

	setMetadata(key: string, value: string, turnId?: string): Promise<void> {
		return this._applyMetadataChanges({ [key]: value }, [], turnId);
	}

	updateMetadata(key: string, update: (value: string | undefined) => string, turnId?: string): Promise<void> {
		return this._mutateMetadata(async db => {
			const row = await dbGet(db, 'SELECT value FROM session_metadata WHERE key = ? AND turn_id IS ?', [key, turnId ?? null]);
			const value = update(row?.value as string | undefined);
			if (turnId !== undefined) {
				await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			}
			await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, ?)', [key, value, turnId ?? null]);
		}, turnId);
	}

	setMetadataValues(values: Readonly<Record<string, string>>, turnId?: string): Promise<void> {
		return this._applyMetadataChanges(values, [], turnId);
	}

	deleteMetadata(keys: readonly string[], turnId?: string): Promise<void> {
		if (keys.length === 0) {
			return Promise.resolve();
		}
		return this._applyMetadataChanges({}, keys, turnId);
	}

	async setMetadataValuesAndCatalogSyncSnapshot(values: Readonly<Record<string, string>>, snapshot: ISessionCatalogSyncPendingSnapshot, validate?: SessionCatalogSyncWriteValidator): Promise<SessionCatalogSyncWriteResult> {
		validateCatalogSyncSnapshot(snapshot);
		return this._track(() => this._metadataSequencer.queue(async () => {
			const db = await this._ensureDb();
			return this._mutationSequencer.queue(async () => {
				await dbExec(db, 'BEGIN TRANSACTION');
				try {
					const existingRow = await dbGet(db, 'SELECT session_generation, source_revision, projection_version, acknowledged_hash, pending_hash, pending_payload FROM catalog_sync_snapshot WHERE singleton_id = 1', []);
					const existing = existingRow ? toCatalogSyncSnapshot(existingRow) : undefined;
					if (existing && snapshot.sessionGeneration !== existing.sessionGeneration) {
						throw new Error(`Catalog sync snapshot generation ${snapshot.sessionGeneration} does not match stored generation ${existing.sessionGeneration}`);
					}
					if (existing && snapshot.sourceRevision < existing.sourceRevision) {
						throw new Error(`Catalog sync snapshot revision ${snapshot.sourceRevision} is stale; current revision is ${existing.sourceRevision}`);
					}
					if (existing && snapshot.sourceRevision === existing.sourceRevision) {
						const isExactReplay = snapshot.sessionGeneration === existing.sessionGeneration
							&& snapshot.projectionVersion === existing.projectionVersion
							&& snapshot.payloadHash === existing.payloadHash
							&& (existing.state === 'acknowledged' || snapshot.payload === existing.payload);
						if (!isExactReplay) {
							throw new Error(`Catalog sync snapshot revision ${snapshot.sourceRevision} conflicts with the stored snapshot`);
						}
					}

					validateCatalogSyncWriteBoundary(validate);
					const result: SessionCatalogSyncWriteResult = existing?.sourceRevision === snapshot.sourceRevision ? 'replayed' : 'applied';
					if (result === 'replayed') {
						await dbExec(db, 'COMMIT');
						return result;
					}
					for (const [key, value] of Object.entries(values)) {
						await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, NULL)', [key, value]);
					}
					await this._writeCatalogSyncSnapshot(db, snapshot, existing?.acknowledgedHash);
					validateCatalogSyncWriteBoundary(validate);
					await dbExec(db, 'COMMIT');
					return result;
				} catch (err) {
					await dbExec(db, 'ROLLBACK');
					if (err instanceof SessionDatabaseWriteCancelledError) {
						return 'cancelled';
					}
					throw err;
				}
			});
		}));
	}

	async transitionMetadataValuesAndCatalogSyncSnapshot(values: Readonly<Record<string, string>>, expectedSessionGeneration: string, snapshot: ISessionCatalogSyncPendingSnapshot, validate?: SessionCatalogSyncWriteValidator): Promise<SessionCatalogSyncTransitionResult> {
		validateCatalogSyncIdentity('expectedSessionGeneration', expectedSessionGeneration);
		validateCatalogSyncSnapshot(snapshot);
		if (snapshot.sessionGeneration === expectedSessionGeneration) {
			throw new Error(`Catalog sync generation transition must change the session generation`);
		}
		return this._track(() => this._metadataSequencer.queue(async () => {
			const db = await this._ensureDb();
			return this._mutationSequencer.queue(async () => {
				await dbExec(db, 'BEGIN TRANSACTION');
				try {
					const existingRow = await dbGet(db, 'SELECT session_generation, source_revision, projection_version, acknowledged_hash, pending_hash, pending_payload FROM catalog_sync_snapshot WHERE singleton_id = 1', []);
					const existing = existingRow ? toCatalogSyncSnapshot(existingRow) : undefined;
					validateCatalogSyncWriteBoundary(validate);
					if (!existing || existing.sessionGeneration !== expectedSessionGeneration) {
						await dbExec(db, 'COMMIT');
						return 'generationMismatch';
					}
					for (const [key, value] of Object.entries(values)) {
						await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, NULL)', [key, value]);
					}
					await this._writeCatalogSyncSnapshot(db, snapshot, undefined);
					validateCatalogSyncWriteBoundary(validate);
					await dbExec(db, 'COMMIT');
					return 'applied';
				} catch (err) {
					await dbExec(db, 'ROLLBACK');
					if (err instanceof SessionDatabaseWriteCancelledError) {
						return 'cancelled';
					}
					throw err;
				}
			});
		}));
	}

	setMetadataValuesIfAbsent(key: string, values: Readonly<Record<string, string>>, copies: Readonly<Record<string, string>> = {}, turnId?: string): Promise<boolean> {
		return this._mutateMetadata(async db => {
			const existing = await dbGet(db, 'SELECT 1 FROM session_metadata WHERE key = ? AND turn_id IS ?', [key, turnId ?? null]);
			if (existing) {
				return false;
			}
			if (turnId !== undefined && Object.keys(values).length > 0) {
				await dbRun(db, 'INSERT OR IGNORE INTO turns (id) VALUES (?)', [turnId]);
			}
			for (const [targetKey, value] of Object.entries(values)) {
				await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) VALUES (?, ?, ?)', [targetKey, value, turnId ?? null]);
			}
			for (const [targetKey, sourceKey] of Object.entries(copies)) {
				await dbRun(db, 'INSERT OR REPLACE INTO session_metadata (key, value, turn_id) SELECT ?, value, turn_id FROM session_metadata WHERE key = ? AND turn_id IS ?', [targetKey, sourceKey, turnId ?? null]);
			}
			return true;
		}, turnId);
	}

	getCatalogSyncSnapshot(): Promise<ISessionCatalogSyncSnapshot | undefined> {
		return this._metadataSequencer.queue(async () => {
			const db = await this._ensureDb();
			const row = await dbGet(db, 'SELECT session_generation, source_revision, projection_version, acknowledged_hash, pending_hash, pending_payload FROM catalog_sync_snapshot WHERE singleton_id = 1', []);
			return row ? toCatalogSyncSnapshot(row) : undefined;
		});
	}

	async acknowledgeCatalogSyncSnapshot(acknowledgement: ISessionCatalogSyncAcknowledgement): Promise<boolean> {
		validateCatalogSyncAcknowledgement(acknowledgement);
		return this._track(() => this._metadataSequencer.queue(async () => {
			const db = await this._ensureDb();
			return this._mutationSequencer.queue(async () => {
				const result = await dbRun(db, `UPDATE catalog_sync_snapshot
					SET acknowledged_hash = pending_hash,
						pending_hash = NULL,
						pending_payload = NULL
					WHERE singleton_id = 1
						AND session_generation = ?
						AND source_revision = ?
						AND projection_version = ?
						AND pending_hash = ?`, [
					acknowledgement.sessionGeneration,
					acknowledgement.sourceRevision,
					acknowledgement.projectionVersion,
					acknowledgement.payloadHash,
				]);
				return result.changes === 1;
			});
		}));
	}

	private async _writeCatalogSyncSnapshot(db: Database, snapshot: ISessionCatalogSyncPendingSnapshot, acknowledgedHash: string | undefined): Promise<void> {
		const sql = `INSERT INTO catalog_sync_snapshot (
			singleton_id, session_generation, source_revision, projection_version, acknowledged_hash, pending_hash, pending_payload
		) VALUES (1, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(singleton_id) DO UPDATE SET
			session_generation = excluded.session_generation,
			source_revision = excluded.source_revision,
			projection_version = excluded.projection_version,
			acknowledged_hash = excluded.acknowledged_hash,
			pending_hash = excluded.pending_hash,
			pending_payload = excluded.pending_payload`;
		await dbRun(db, sql, [
			snapshot.sessionGeneration,
			snapshot.sourceRevision,
			snapshot.projectionVersion,
			acknowledgedHash,
			snapshot.payloadHash,
			snapshot.payload,
		]);
		await this._onDidRunStatement?.(sql);
	}

	setChatDraft(chat: URI, draft: Message | undefined): Promise<void> {
		const chatUri = chat.toString();
		return this._mutate(async db => {
			if (!draft) {
				await dbRun(db, 'DELETE FROM chat_drafts WHERE chat_uri = ?', [chatUri]);
				return;
			}
			await dbRun(db, 'INSERT OR REPLACE INTO chat_drafts (chat_uri, draft) VALUES (?, ?)', [chatUri, JSON.stringify(draft)]);
		});
	}

	async getChatDraft(chat: URI): Promise<Message | undefined> {
		const db = await this._ensureDb();
		const row = await dbGet(db, 'SELECT draft FROM chat_drafts WHERE chat_uri = ?', [chat.toString()]);
		if (typeof row?.draft !== 'string') {
			return undefined;
		}
		try {
			return JSON.parse(row.draft) as Message;
		} catch {
			return undefined;
		}
	}

	// ---- Reviewed files -------------------------------------------------

	markFileReviewed(uri: URI, nonce: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'INSERT OR IGNORE INTO reviewed_files (uri, nonce) VALUES (?, ?)', [uri.toString(), nonce]);
		});
	}

	unmarkFileReviewed(uri: URI, nonce: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'DELETE FROM reviewed_files WHERE uri = ? AND nonce = ?', [uri.toString(), nonce]);
		});
	}

	async getReviewedFiles(): Promise<IReviewedFileRecord[]> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT uri, nonce FROM reviewed_files ORDER BY rowid', []);
		return rows.map(toReviewedFileRecord);
	}

	async getReviewedFilesForUri(uri: URI): Promise<IReviewedFileRecord[]> {
		const db = await this._ensureDb();
		const rows = await dbAll(db, 'SELECT uri, nonce FROM reviewed_files WHERE uri = ? ORDER BY rowid', [uri.toString()]);
		return rows.map(toReviewedFileRecord);
	}

	async isFileReviewed(uri: URI, nonce: string): Promise<boolean> {
		const db = await this._ensureDb();
		const row = await dbGet(db, 'SELECT 1 FROM reviewed_files WHERE uri = ? AND nonce = ? LIMIT 1', [uri.toString(), nonce]);
		return !!row;
	}

	remapTurnIds(mapping: ReadonlyMap<string, string>, eventIds?: ReadonlyMap<string, string>): Promise<void> {
		// Mutates turn-owned child data, so it must serialize with every other
		// such mutation or a write racing the fork transaction could land
		// against either the old or the new turn id unpredictably.
		let cleared: number | undefined;
		return this._mutateMetadataAndTurnUsage(async db => {
			// Defer FK checks to commit time so we can update turns.id and
			// file_edits.turn_id in any order without mid-statement violations.
			// This pragma auto-resets after the transaction ends.
			await dbExec(db, 'PRAGMA defer_foreign_keys = ON');
			// The copy becomes another chat's database: rows the source kept for
			// other chats do not belong to it, and the copy is not a session's.
			if (await this._mayHaveForeignTurns(db)) {
				await dbExec(db, `DELETE FROM turns WHERE id IN ${FOREIGN_TURN_IDS_SQL}`);
			}
			await dbExec(db, `DELETE FROM local_turns WHERE NOT ${ownPersistedTurn('chat_uri')}`);
			await dbRun(db, 'DELETE FROM session_metadata WHERE key IN (?, ?) AND turn_id IS NULL', [SESSION_ROW_OWNER_CHAT_METADATA_KEY, SESSION_FOREIGN_TURN_IDS_METADATA_KEY]);
			cleared = this._foreignTurnsGeneration;
			const normalizedMapping = new Map<string, string>();
			for (const [oldId, newId] of mapping) {
				const row = await dbGet(db,
					'SELECT id FROM turns WHERE id = ?1 OR event_id = ?1 ORDER BY (id = ?1) DESC, rowid LIMIT 1',
					[oldId],
				);
				const storedId = row?.id as string | undefined ?? oldId;
				normalizedMapping.set(storedId, mapping.get(storedId) ?? newId);
			}
			// Delete turns not present in the mapping (e.g. turns beyond
			// the fork point). File edits cascade-delete via FK.
			const oldIds = [...normalizedMapping.keys()];
			if (oldIds.length > 0) {
				const placeholders = oldIds.map(() => '?').join(',');
				await dbRun(db,
					`DELETE FROM turns WHERE id NOT IN (${placeholders})`,
					oldIds,
				);
			}
			const failedTurns = oldIds.length === 0
				? []
				: await dbAll(db, `SELECT turn_id, anchor_turn_id, payload FROM local_turns WHERE kind = 'failed'`, []);

			// Remap the remaining turn IDs to their new values
			for (const [oldId, newId] of normalizedMapping) {
				await dbRun(db, 'UPDATE turns SET id = ? WHERE id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE file_edits SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE terminal_outputs SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE tool_result_resources SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
			}
			for (const [turnId, eventId] of eventIds ?? []) {
				await dbRun(db, 'UPDATE turns SET event_id = ? WHERE id = ?', [eventId, turnId]);
			}

			if (oldIds.length > 0) {
				const placeholders = oldIds.map(() => '?').join(',');
				await dbRun(db,
					`DELETE FROM local_turns WHERE turn_id NOT IN (${placeholders})`,
					oldIds,
				);
			}
			for (const [oldId, newId] of normalizedMapping) {
				await dbRun(db, 'UPDATE local_turns SET turn_id = ? WHERE turn_id = ? AND kind = ?', [newId, oldId, 'local']);
				await dbRun(db, 'UPDATE local_turns SET anchor_turn_id = ? WHERE anchor_turn_id = ? AND kind = ?', [newId, oldId, 'local']);
			}

			// Rows past the fork point were already removed by the `turns`
			// delete above, via the same cascade as file edits. The surviving
			// ids still need remapping (the FK cascades deletes, not updates),
			// or the forked session would restore with no gauge and zero cost.
			for (const [oldId, newId] of normalizedMapping) {
				await dbRun(db, 'UPDATE turn_usage SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE reasoning_timing SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE assistant_response_parts SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE turn_delegation SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
				await dbRun(db, 'UPDATE turn_workspace_transition SET turn_id = ? WHERE turn_id = ?', [newId, oldId]);
			}
			for (const failedTurn of failedTurns) {
				const oldId = failedTurn.turn_id as string;
				const newId = normalizedMapping.get(oldId);
				if (!newId) {
					continue;
				}
				const payload = remapPersistedTurnPayload(failedTurn.payload as string, oldId, newId);
				const anchorTurnId = failedTurn.anchor_turn_id as string | null;
				await dbRun(db,
					`UPDATE local_turns SET turn_id = ?, anchor_turn_id = ?, payload = ?
					WHERE turn_id = ? AND kind = 'failed'`,
					[newId, anchorTurnId === null ? null : normalizedMapping.get(anchorTurnId) ?? null, payload, oldId],
				);
			}
			await this._deleteWorkspaceTransitionMarkerIfEmpty(db);
		}).then(() => this._clearForeignTurnsIfUnchanged(cleared));
	}

	/**
	 * Resolves once all currently in-flight write operations have settled.
	 * Used by graceful shutdown to flush pending fire-and-forget writes
	 * before the process exits. Should be called from a path where no
	 * further writes are expected; loops until idle to also drain any
	 * writes that get queued while we're awaiting.
	 */
	async whenIdle(): Promise<void> {
		while (this._pendingWrites.size > 0) {
			await Promise.allSettled([...this._pendingWrites]);
		}
	}

	vacuumInto(targetPath: string): Promise<void> {
		return this._mutate(async db => {
			await dbRun(db, 'VACUUM INTO ?', [targetPath]);
		});
	}

	/**
	 * Wrap a mutating operation's promise so {@link whenIdle} can await it.
	 * Invoke at the **outermost** layer of every public mutating method so
	 * that any internal awaits (notably `_ensureDb()`) are covered too —
	 * tracking only the leaf `dbRun`/`dbExec` would miss the window
	 * between the method being called and the query actually being queued.
	 */
	private _track<T>(fn: () => Promise<T>): Promise<T> {
		const p = fn();
		this._pendingWrites.add(p);
		const untrack = () => { this._pendingWrites.delete(p); };
		p.then(untrack, untrack);
		return p;
	}

	async close() {
		await (this._closed ??= this._dbPromise?.then(db => dbClose(db)).catch(() => { }) || true);
	}

	dispose(): void {
		this.close();
	}
}

function remapPersistedTurnPayload(payload: string, oldId: string, newId: string): string {
	let value: unknown;
	try {
		value = JSON.parse(payload);
	} catch {
		throw new Error(`Cannot remap persisted turn ${oldId}: invalid JSON`);
	}
	if (!isRecord(value) || value.id !== oldId) {
		throw new Error(`Cannot remap persisted turn ${oldId}: payload id does not match record id`);
	}
	return JSON.stringify({ ...value, id: newId });
}

function toPersistedTurnRecord(row: Record<string, unknown>): IPersistedTurnRecord & { seq: number } {
	return {
		kind: row.kind as IPersistedTurnRecord['kind'],
		turnId: row.turn_id as string,
		chatUri: row.chat_uri as string,
		anchorTurnId: (row.anchor_turn_id as string | null) ?? undefined,
		seq: row.seq as number,
		payload: row.payload as string,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toReviewedFileRecord(row: Record<string, unknown>): IReviewedFileRecord {
	return {
		uri: URI.parse(row.uri as string),
		nonce: row.nonce as string,
	};
}

function toUint8Array(value: unknown): Uint8Array {
	if (value instanceof Buffer) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	if (value instanceof Uint8Array) {
		return value;
	}
	if (typeof value === 'string') {
		return new TextEncoder().encode(value);
	}
	return new Uint8Array(0);
}
