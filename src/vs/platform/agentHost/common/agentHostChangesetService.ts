/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IAgentHostClientTelemetryContext } from './agentHostTelemetry.js';
import type { ISessionDatabase } from './sessionDataService.js';
import type { ChangesSummary } from './state/protocol/state.js';
import type { ISessionFileDiff, URI as ProtocolURI } from './state/sessionState.js';

/** Cached aggregate from Branch Changes for worktree sessions, otherwise Session Changes. */
export const META_CHANGES_SUMMARY = 'agentHost.changes';

/**
 * Returns the containing-session metadata key for one chat's cached Session
 * Changes aggregate, which session lists read without subscribing to the chat.
 */
export function getChatChangesSummaryMetadataKey(chat: string): string {
	return `${META_CHANGES_SUMMARY}:${chat}`;
}

/** Reads the persisted summary aggregate, the only changeset state stored in the session database. */
export const CHANGES_SUMMARY_METADATA_KEYS: Record<string, true> = {
	[META_CHANGES_SUMMARY]: true,
};

/** The two static changeset kinds we publish by default. */
export type StaticChangesetKind = 'branch' | 'session';

/** Selects Git-first computation with fallback, Git only, or tracked file edits only. */
export type ChangesetDiffStrategy = 'auto' | 'git' | 'fileEditTracker';

/**
 * The database holding a turn's tracked edits, opened by
 * {@link IAgentHostChangesetService.openTrackedTurnDatabase}. Dispose it to
 * release the database.
 */
export interface ITrackedTurnDatabase extends IDisposable {
	readonly db: ISessionDatabase;
	/** Folders the turn's changeset is limited to, or `undefined` when it isn't limited. */
	readonly folderScope: readonly URI[] | undefined;
	/**
	 * Databases of the session's other chats, whose edits its Session Changes
	 * combine with {@link db}'s. They aren't ordered by time across databases,
	 * so a discard can't be reconciled with another chat's edits to the file.
	 */
	readonly otherChatDatabases: readonly ISessionDatabase[];
}

/** A database holding tracked edits, and the chat whose turns recorded them. */
export interface ITrackedEditSource {
	/** Chat whose turns recorded the edits in {@link db}. */
	readonly chat: ProtocolURI;
	/** Storage resource of {@link db}, which the content URIs of its edits address. */
	readonly storage: ProtocolURI;
	readonly db: ISessionDatabase;
}

/**
 * The databases holding the tracked edits of a Session Changes changeset,
 * opened by {@link IAgentHostChangesetService.openTrackedSessionDatabases}.
 * Dispose it to release the databases.
 */
export interface ITrackedSessionDatabases extends IDisposable {
	/** Databases the changeset is computed from: a chat's own, or for a session its own and every peer chat's. */
	readonly sources: readonly ITrackedEditSource[];
	/**
	 * Databases of the session's other chats, whose edits its Session Changes
	 * combine with {@link sources}'. Empty for a session's changeset, whose
	 * sources already include every chat's.
	 */
	readonly otherChatDatabases: readonly ISessionDatabase[];
	/** Working directories the changeset covers. */
	readonly workingDirectories: readonly ProtocolURI[] | undefined;
	/** Folders the changeset is limited to, or `undefined` when it isn't limited. */
	readonly folderScope: readonly URI[] | undefined;
}

export const IAgentHostChangesetService = createDecorator<IAgentHostChangesetService>('agentHostChangesetService');

/** Options for {@link IAgentHostChangesetService.refreshBranchChangeset}. */
export interface IRefreshBranchChangesetOptions {
	/**
	 * Recompute even when the repository, base branch and working tree are as they were at the last computation. Set it
	 * when something the Branch changeset shows changed without them, such as a file's review state.
	 */
	readonly force?: boolean;
}

/**
 * Owns the lifecycle of static and per-turn changesets for the agent host:
 * registers the `<session>/changeset/{uncommitted,session,turn/<id>}` URIs
 * on the state manager, runs git-driven and edit-tracker-driven diff
 * computations, debounces mid-turn recomputes, publishes file lists
 * (`changeset/fileSet` / `changeset/fileRemoved`) and aggregate counts
 * (`session/summaryChanged`), and persists results to the session DB so
 * restarts can rehydrate without recomputing.
 *
 * Created locally by `AgentService` (not via `registerSingleton`) and
 * added to the local `ServiceCollection` so `AgentSideEffects` can
 * resolve it via `@IAgentHostChangesetService`. `AgentHostStateManager`
 * is passed as a plain ctor argument (it has no decorator today); the
 * git / log / session-data services are DI-injected.
 */
export interface IAgentHostChangesetService {
	readonly _serviceBrand: undefined;

	/**
	 * Registers static repository changesets for any owner and the cumulative
	 * Session Changes resource for session owners, initially in `Computing`.
	 *
	 * Idempotent; safe to call on every create and restore path, and does not
	 * modify catalogue entries.
	 */
	registerStaticChangesets(session: ProtocolURI): void;

	/**
	 * Seeds a static changeset from a file list. Idempotently registers the changeset URI
	 * on the state manager, fans the files out as
	 * `changeset/fileSet` actions, and transitions the status to `Ready`.
	 * Session Changes are restored only for session owners.
	 */
	restoreStaticChangeset(session: ProtocolURI, kind: StaticChangesetKind, diffs: readonly ISessionFileDiff[]): void;

	/**
	 * Fire-and-forget persistence of the `summary.changes` aggregate to the
	 * session DB under {@link META_CHANGES_SUMMARY}. Changeset file lists are never persisted;
	 * only this aggregate is. Errors are logged, not thrown.
	 */
	persistChangesSummary(sessionUri: ProtocolURI, summary: ChangesSummary): void;

	/**
	 * Returns the session-DB metadata keys to merge into a batched read for
	 * `sessionUri` (so the session-list overlay can synthesise the `changes`
	 * aggregate), OR `undefined` when live state already answers the
	 * aggregate-counts question (a loaded session, or a ready live changeset
	 * state the summary is derived from) so the caller can skip
	 * reading the persisted aggregate.
	 */
	getListMetadataKeys(sessionUri: ProtocolURI): Record<string, true> | undefined;

	/**
	 * Computes the `summary.changes` aggregate (additions / deletions / files
	 * for the session-wide changeset) for a single session-list entry, using
	 * the already-batched DB `metadata` read. Returns `undefined` when no
	 * aggregate should be advertised (loaded session whose `summary.changes`
	 * the caller already projected, or no live/persisted source).
	 *
	 * Prefers live or persisted summary counts, falling back to the isolation-selected changeset.
	 * Existing caches are refreshed from that changeset when opened.
	 *
	 * `persistMigration` writes a freshly derived summary back to the session
	 * state; the catalog migration passes `false` because the catalog sync it
	 * feeds persists the summary itself, and a separate write would supersede it.
	 */
	computeListEntryChanges(sessionUri: ProtocolURI, metadata: Record<string, string | undefined>, persistMigration: boolean): ChangesSummary | undefined;

	/**
	 * Returns true when the static changeset identified by `changesetUri` is
	 * currently being recomputed. Used by cache eviction to avoid dropping a
	 * slot while its producer is mid-flight.
	 */
	isStaticChangesetComputeActive(changesetUri: ProtocolURI): boolean;

	/**
	 * Refreshes the list of changesets for the given session.
	 */
	refreshChangesetCatalog(session: ProtocolURI): void;

	/**
	 * Lazy refresh of the branch changeset, kicked off when a client
	 * first subscribes to a folder-scoped Branch Changes resource. Skips computation while
	 * the working directory is unavailable; {@link onWorkingDirectoryAvailable}
	 * recomputes the current subscriptions after materialization or restore.
	 * Git-only; does not accept a strategy or fall back to tracked edits.
	 * A computation whose inputs equal those of the last one is skipped unless forced.
	 */
	refreshBranchChangeset(session: ProtocolURI, options?: IRefreshBranchChangesetOptions): void;

	/**
	 * Refreshes the session changeset once its working directory is available.
	 * The strategy defaults to `fileEditTracker`; overrides apply only to this computation.
	 */
	refreshSessionChangeset(session: ProtocolURI, strategy?: ChangesetDiffStrategy): void;

	/**
	 * Recomputes the Working Set changeset of a session or chat `owner` while a
	 * client observes it and its working directory is available. It is computed
	 * from the tracked edits that {@link openTrackedSessionDatabases} opens,
	 * starting each file at the content the user last accepted.
	 */
	refreshWorkingSetChangeset(owner: ProtocolURI): void;

	/**
	 * Recomputes every changeset currently subscribed when a session is
	 * materialized or restored.
	 */
	onWorkingDirectoryAvailable(session: ProtocolURI): void;

	/**
	 * Recomputes every changeset currently subscribed for `session`, read
	 * from the shared changeset subscription service. Each subscribed changeset
	 * is dispatched to its kind-specific recompute (branch / session / uncommitted
	 * / turn); the individual recomputes skip when the working directory is
	 * not yet known. Used as the session-level refresh entry point after
	 * materialization. A git-state refresh recomputes only the Branch and
	 * Uncommitted Changes of the refreshed folder instead.
	 */
	recomputeSubscribedChangesets(session: ProtocolURI): void;

	/**
	 * Computes and publishes the per-turn changeset for `turnId` on `session`.
	 * A subscription starts this computation without waiting for the result;
	 * the snapshot has `Computing` or `Recomputing` status until publication.
	 * Per-turn changesets are not persisted.
	 * The strategy defaults to `auto`; overrides apply only to this computation.
	 */
	computeTurnChangeset(session: ProtocolURI, turnId: string, strategy?: ChangesetDiffStrategy): Promise<ProtocolURI>;

	/**
	 * Computes and publishes the compare-turns changeset between
	 * `originalTurnId` (the "from" endpoint) and `modifiedTurnId` (the
	 * "to" endpoint) on `session`. Diff direction is
	 * `originalTurnId.current → modifiedTurnId.current` — endpoint-to-
	 * endpoint, so it captures what differs between the two turn states.
	 *
	 * Implemented via git: both refs come from the per-turn checkpoint
	 * captured at the end of each turn. When either checkpoint is missing
	 * (non-git session, baseline never captured, capture failure), the
	 * changeset transitions to `status: Error` instead of rejecting; no
	 * SDK edit-tracker fallback exists.
	 *
	 * Compare-turns changesets are not persisted and are computed once
	 * on subscribe (no live recompute).
	 */
	computeCompareTurnsChangeset(session: ProtocolURI, originalTurnId: string, modifiedTurnId: string): Promise<ProtocolURI>;

	/**
	 * Computes and publishes the Agent Merge changeset of `chat`: the tracked
	 * file edits of its turns after `originalTurnId` (the last user turn) up to
	 * and including `modifiedTurnId` (the last Agent Merge turn). Edits made
	 * outside file edit tools are not included. The changeset transitions to
	 * `status: Error` instead of rejecting when the chat has no such range of
	 * turns.
	 *
	 * Agent Merge changesets are not persisted and are computed once on
	 * subscribe; the range changes, and with it the URI, when a turn ends.
	 */
	computeAgentMergeChangeset(chat: ProtocolURI, originalTurnId: string, modifiedTurnId: string): Promise<ProtocolURI>;

	/**
	 * Computes and publishes the uncommitted changeset for `session`
	 * directly via git (`git status` against HEAD), without a strategy parameter. The uncommitted slot
	 * has no SDK edit-tracker fallback — the aggregator answers a different
	 * question than `git status` and would silently rebrand SDK-tracked
	 * edits as uncommitted git changes. When the session has no working
	 * directory, the working directory isn't a git work tree, or the git
	 * command fails, the changeset transitions to `status: Error`.
	 *
	 * Uncommitted changesets are not persisted; callers schedule recomputes
	 * (e.g. on turn complete, post-commit, working-tree watcher event)
	 * directly via this method.
	 */
	computeUncommittedChangeset(session: ProtocolURI): Promise<ProtocolURI>;

	/**
	 * Hook called by `AgentSideEffects` after a tool call that produced
	 * file edits completes. Schedules a debounced session-changeset recompute.
	 */
	onToolCallEditsApplied(session: ProtocolURI, turnId: string, clientContext?: IAgentHostClientTelemetryContext): void;

	/**
	 * Hook called by `AgentSideEffects` when a turn completes. Cancels any
	 * pending mid-turn debounce, then schedules a final session + uncommitted
	 * recompute. Ordering matters — see implementation.
	 */
	onTurnComplete(session: ProtocolURI, turnId: string | undefined, clientContext?: IAgentHostClientTelemetryContext): void;

	/**
	 * Hook called by `AgentSideEffects` when a session is truncated (turns
	 * removed). Recomputes the session changeset from scratch (no
	 * `changedTurnId`, no incremental reuse).
	 */
	onSessionTruncated(session: ProtocolURI): void;

	/**
	 * Opens the database holding the tracked edits that the per-turn changeset
	 * of `turnId` on `owner` is computed from, together with that changeset's
	 * folder scope. Returns `undefined` when the turn id is shared by more than
	 * one chat, because its edits can't be attributed to one database.
	 */
	openTrackedTurnDatabase(owner: ProtocolURI, turnId: string): ITrackedTurnDatabase | undefined;

	/**
	 * Opens the databases holding the tracked edits that the Session Changes
	 * changeset of `owner` is computed from, together with that changeset's
	 * working directories and folder scope: a chat's own database, or for a
	 * session its database and every peer chat's. For a chat, also opens the
	 * session's other databases, whose edits the session's Session Changes
	 * combine with the chat's.
	 */
	openTrackedSessionDatabases(owner: ProtocolURI): ITrackedSessionDatabases;

	/**
	 * Hook called after edits of `turnIds` on `owner` were discarded. Recomputes
	 * those turns' changesets and Session Changes from scratch, plus Uncommitted
	 * Changes, Branch Changes, and the chat's changes summary.
	 */
	onFileEditsDiscarded(owner: ProtocolURI, turnIds: readonly string[]): void;

	/**
	 * Hook called after the changes of a file in the tracked edits of `chat`
	 * were accepted. Recomputes the Working Set changesets of the chat and its
	 * session; the other changesets don't show acceptance.
	 */
	onFileEditsAccepted(chat: ProtocolURI): void;

	/** Cancels pending changeset work after a chat or folder owner is removed. */
	onChangesetOwnerRemoved?(owner: ProtocolURI): void;

	/**
	 * Aggregates the session's Branch summary from the Branch changesets of its current summary owners.
	 * Runs no Git: use it when the set of owners changed and the changesets of the retained ones are current.
	 */
	refreshBranchSummary?(session: ProtocolURI): void;

	/**
	 * Computes the chat's Session Changes aggregate when the chat has turns
	 * but no aggregate yet, e.g. a chat restored from a build that did not
	 * record per-chat aggregates.
	 */
	ensureChatChangesSummary(chat: ProtocolURI): void;

	/** Recomputes a chat's Session Changes aggregate after its folder scope changes. */
	refreshChatChangesSummary(chat: ProtocolURI): void;
}
