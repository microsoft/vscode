/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs/promises';
import { Limiter, RunOnceScheduler } from '../../../base/common/async.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import { ResourceSet } from '../../../base/common/map.js';
import { extUriBiasedIgnorePathCase, isEqual, isEqualOrParent, joinPath, relativePath } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { hasKey } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { AgentSession } from '../common/agent.js';
import { type IAgentHostManagedWorktree, type IAgentHostWorktreeCleanupStatus } from '../common/agentHostWorktreeCleanup.js';
import { IAgentHostGitService } from '../common/agentHostGitService.js';
import { AGENT_BRANCH_PREFIX, getWorktreesRoot, isAgentWorktreeBranch, isWorktreeUnderRepository } from '../common/worktreePaths.js';
import { decodeAgentHostCatalogPayloadData } from './agentHostCatalogProjection.js';
import { IAgentHostDatabase } from './agentHostDatabase.js';
import { coOwnedWorktreeRemovalOwner, type IPendingWorktreeRemoval, type IWorktreeCoOwner, type IWorktreeCoOwnerState, type IWorktreeRemovalRequest, type WorktreeRemovalMode } from './agentHostWorktreeRemovalDatabase.js';
import { parseSessionWorkingDirectories, SESSION_WORKING_DIRECTORIES_KEY } from './shared/persistSessionMetadata.js';
import { ADDITIONAL_WORKTREES_METADATA_KEY, parseSessionAdditionalWorktrees } from './shared/sessionAdditionalWorktrees.js';
import { DetachedWorktreeRemovalGuard, IAgentHostWorktreeIsolation, IRecordedWorktree } from './shared/worktreeIsolation.js';

export const IAgentHostWorktreeCleanupService = createDecorator<IAgentHostWorktreeCleanupService>('agentHostWorktreeCleanupService');

/**
 * Removes the worktree folders of archived and deleted sessions, and of
 * archived and deleted detached (Dev Container) worktrees, in the background.
 *
 * Archive and delete only record the intent in agent-host.db, without Git.
 * A pass, debounced after each request, run once startup settled and repeated
 * while removals remain, takes each due removal under its worktree's lock:
 * it drops a removal whose owner was unarchived since, keeps one whose folder
 * another non-archived session or chat still uses, and otherwise runs the
 * removal's Git work. Failures are retried with backoff.
 *
 * A worktree shared since a chat moved (Block 5) is removed by reference: each
 * co-owner's archive or deletion records its own `coOwned` removal, every live
 * co-owner keeps the folder in use, and a deletion of a folder that was ever
 * shared commits its changes first (`commit`, never `delete`).
 */
export interface IAgentHostWorktreeCleanupService {
	readonly _serviceBrand: undefined;
	/** Archive: records that the session's worktree is to be removed. */
	requestSessionWorktreeRemoval(session: URI, mode: Extract<WorktreeRemovalMode, 'commit' | 'synced'>): Promise<void>;
	/** Validates all roots and persists recovery metadata without archiving or scheduling removal. */
	prepareSessionWorktreeCleanup(session: URI): Promise<void>;
	/** Retries archived session worktrees; explicit force discards changes and overrides other usage references. */
	sessionWorktreeCleanup(session: URI, retry: boolean, force?: boolean): Promise<IAgentHostWorktreeCleanupStatus>;
	/** Includes registered managed worktrees and existing residue covered by durable removal requests. */
	listManagedWorktrees(repositories: readonly URI[]): Promise<IAgentHostManagedWorktree[]>;
	cleanupManagedWorktree(repository: URI, worktree: URI, branch: string, force?: boolean): Promise<void>;
	/** Unarchive: drops the session's pending removal and recreates its folder when missing. */
	restoreSessionWorktree(session: URI): Promise<void>;
	/**
	 * Archives or unarchives a detached worktree. `strictCleanup` removes an
	 * archived folder only while its branch is synced. `ownerSession` is the
	 * session that uses it, if known.
	 */
	setDetachedWorktreeArchived(handle: string, archived: boolean, strictCleanup?: boolean, ownerSession?: URI): Promise<void>;
	/** Claims a detached worktree; a handle pending deletion is unknown. */
	claimDetachedWorktree(handle: string): Promise<void>;
	/** Reconciles a client's detached worktrees; it never removes one that is in use or pending clean-up. */
	reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void>;
	/** Deletes a detached worktree: its folder and its record. */
	deleteDetachedWorktree(handle: string): Promise<void>;
	/**
	 * The removal requests for a deleted session's worktree and its detached
	 * worktrees, for the caller to record in the same transaction as the
	 * session's tombstone. Reads no Git. `predecessorWorktree` is the worktree a
	 * predecessor recorded for a session the host has no worktree record of.
	 */
	prepareSessionDeletion(session: URI, detachedWorktreeHandles: readonly string[], mode: Extract<WorktreeRemovalMode, 'delete' | 'synced'>, predecessorWorktree?: IRecordedWorktree): Promise<readonly IWorktreeRemovalRequest[]>;
	/** Schedules a debounced pass, after removal requests were recorded or a session that may keep a worktree in use was archived or deleted. */
	schedule(): void;
	/** Starts clean-up once startup settled: reconciles unclaimed detached worktrees, then runs a pass. */
	start(): void;
	/** Runs a pass now and resolves when it completes. */
	runPass(): Promise<void>;
	/** Marks a scratch folder's allocation as in flight, so no pass reclaims it, until the result is disposed. */
	trackScratchAllocation(folder: string): IDisposable;
}

export interface IAgentHostWorktreeCleanupOptions {
	/** Delay of the pass after a removal request. */
	readonly debounceMs?: number;
	/** Delay of the next pass while removals remain, so worktrees kept in use are re-checked. */
	readonly periodicMs?: number;
	/** Delay of the first retry after a failure; doubles per attempt up to {@link maxBackoffMs}. */
	readonly backoffMs?: number;
	readonly maxBackoffMs?: number;
	readonly now?: () => number;
	/** Removes a scratch folder; tests inject a failing one so failures don't depend on OS file semantics. */
	readonly removeScratchFolder?: (path: string) => Promise<void>;
}

const DEFAULT_DEBOUNCE_MS = 3_000;
const DEFAULT_PERIODIC_MS = 5 * 60 * 1000;
const DEFAULT_BACKOFF_MS = 30 * 1000;
const DEFAULT_MAX_BACKOFF_MS = 60 * 60 * 1000;
/** Attempts after which a failing removal is logged as a warning. */
const WARN_AFTER_ATTEMPTS = 5;

export class AgentHostWorktreeCleanupService extends Disposable implements IAgentHostWorktreeCleanupService {
	declare readonly _serviceBrand: undefined;

	private readonly _debounceMs: number;
	private readonly _periodicMs: number;
	private readonly _backoffMs: number;
	private readonly _maxBackoffMs: number;
	private readonly _now: () => number;
	private readonly _removeScratchFolder: (path: string) => Promise<void>;
	private readonly _scheduler: RunOnceScheduler;
	private _started = false;
	private _lastRequestedAt = 0;
	private _pass: Promise<void> | undefined;
	private _passAgain = false;
	private readonly _scratchAllocationsInFlight = new Set<string>();
	private readonly _removalStatuses = new Map<string, { readonly requestedAt: number; readonly mode: WorktreeRemovalMode; readonly status: IAgentHostWorktreeCleanupStatus }>();

	constructor(
		options: IAgentHostWorktreeCleanupOptions | undefined,
		@IAgentHostDatabase private readonly _database: IAgentHostDatabase,
		@IAgentHostWorktreeIsolation private readonly _worktree: IAgentHostWorktreeIsolation,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
	) {
		super();
		this._debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
		this._periodicMs = options?.periodicMs ?? DEFAULT_PERIODIC_MS;
		this._backoffMs = options?.backoffMs ?? DEFAULT_BACKOFF_MS;
		this._maxBackoffMs = options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
		this._now = options?.now ?? Date.now;
		this._removeScratchFolder = options?.removeScratchFolder ?? (path => fs.rm(path, { recursive: true, force: true }));
		this._scheduler = this._register(new RunOnceScheduler(() => void this.runPass(), this._debounceMs));
	}

	async listManagedWorktrees(repositories: readonly URI[]): Promise<IAgentHostManagedWorktree[]> {
		const result: IAgentHostManagedWorktree[] = [];
		const detachedPaths = await this._worktree.getDetachedWorktreePaths();
		const removals = await this._database.listPendingWorktreeRemovals();
		const ownedPaths = await this._getOwnedWorktreePaths(detachedPaths, removals);
		const seen = new Set<string>();
		const limiter = new Limiter<void>(2);
		try {
			for (const repository of repositories) {
				if (repository.scheme !== 'file') {
					throw new Error('Worktree inventory requires a host-local repository.');
				}
				const checkout = await this._gitService.getRepositoryRoot(repository, { refreshIfNone: true });
				if (!checkout) {
					continue;
				}
				const entries = await this._gitService.getWorktrees(checkout);
				const primary = entries[0]?.path;
				if (!primary || seen.has(primary.toString())) {
					continue;
				}
				seen.add(primary.toString());
				const candidates: { worktree: URI; branch: string | undefined; removal?: IPendingWorktreeRemoval }[] = entries.slice(1).map(entry => ({ worktree: entry.path, branch: entry.branchName }));
				for (const removal of removals) {
					const worktree = URI.parse(removal.worktreePath);
					if (isEqual(URI.parse(removal.repositoryRoot), primary) && !candidates.some(candidate => isEqual(candidate.worktree, worktree))) {
						candidates.push({ worktree, branch: removal.branch, removal });
					}
				}
				await Promise.all(candidates.map(({ worktree, branch, removal }) => limiter.queue(async () => {
					if (!ownedPaths.has(worktree) || !branch || !isAgentWorktreeBranch(branch, worktree, primary) || !await this._isManagedWorktree(primary, worktree)) {
						return;
					}
					if (removal) {
						try {
							await this._assertManagedWorktree(primary, worktree, branch, false, false, removal);
						} catch {
							return;
						}
					}
					const pending = removal ?? await this._database.readPendingWorktreeRemoval('detached', this._managedRemovalOwner(worktree));
					const known = pending && this._removalStatuses.get(this._removalKey(pending));
					const cleanupStatus: IAgentHostWorktreeCleanupStatus = detachedPaths.some(path => isEqual(path, worktree)) || await this._database.isWorktreeInUse(worktree.toString(), undefined)
						? { state: 'inUse' }
						: pending ? known?.requestedAt === pending.requestedAt && known.mode === pending.mode
							? known.status
							: pending.lastAttempt ?? { state: pending.attempts > 0 ? 'unknown' : 'pending' }
							: { state: 'unknown' };
					result.push({ repository: primary.toString(), worktree: worktree.toString(), branch, cleanupStatus });
				})));
			}
		} finally {
			limiter.dispose();
		}
		return result.sort((a, b) => a.worktree.localeCompare(b.worktree));
	}

	async cleanupManagedWorktree(repository: URI, worktree: URI, branch: string, force = false): Promise<void> {
		const removal = await this._worktree.runExclusive(worktree.toString(), async () => {
			const owner = this._managedRemovalOwner(worktree);
			const pending = await this._database.readPendingWorktreeRemoval('detached', owner)
				?? (await this._database.listPendingWorktreeRemovals()).find(removal =>
					isEqual(URI.parse(removal.repositoryRoot), repository) && isEqual(URI.parse(removal.worktreePath), worktree) && removal.branch === branch);
			const currentBranch = await this._assertManagedWorktree(repository, worktree, branch, false, force, pending);
			const ownedPaths = await this._getOwnedWorktreePaths(await this._worktree.getDetachedWorktreePaths(), await this._database.listPendingWorktreeRemovals());
			if (!ownedPaths.has(worktree)) {
				throw new Error(localize('worktreeCleanup.unknownOwner', "This host does not own this worktree. It may belong to another agent host on this machine."));
			}
			if (!force && await this._isManagedWorktreeInUse(worktree)) {
				throw new Error('A session, chat, or detached worktree record is still using this worktree.');
			}
			// Explicit ownerless cleanup uses the durable detached-removal queue, not a fabricated session owner.
			if (!force || !pending || !isEqual(URI.parse(pending.repositoryRoot), repository) || pending.branch !== currentBranch) {
				await this._database.upsertPendingWorktreeRemoval(this._request('detached', owner, undefined, { repositoryRoot: repository, worktree, branchName: currentBranch }, 'commit', false));
				this._removalStatuses.delete(`detached:${owner}`);
				return this._database.readPendingWorktreeRemoval('detached', owner);
			}
			return pending;
		});
		this.schedule();
		if (force && removal) {
			await this._process(removal, this._now(), true);
			const remaining = await this._database.readPendingWorktreeRemoval(removal.kind, removal.owner);
			if (remaining) {
				throw new Error(remaining.lastAttempt?.message ?? 'The worktree could not be forcibly removed.');
			}
		}
	}

	private _managedRemovalOwner(worktree: URI): string {
		return `managed:${worktree.toString()}`;
	}

	private async _getOwnedWorktreePaths(detachedPaths: readonly URI[], removals: readonly IPendingWorktreeRemoval[]): Promise<ResourceSet> {
		// A shared directory and an agents/ branch do not establish ownership by this host.
		const paths = new ResourceSet([...detachedPaths, ...removals.map(removal => URI.parse(removal.worktreePath))], resource => extUriBiasedIgnorePathCase.getComparisonKey(resource));
		const sessions = new Set([...(await this._database.listSessions()), ...(await this._database.listSessionV2Registrations())].map(session => session.session));
		for (const session of sessions) {
			const recorded = await this._worktree.readSessionWorktreeForRemoval(URI.parse(session));
			if (recorded) {
				paths.add(recorded.worktree);
			}
		}
		return paths;
	}

	private async _isManagedWorktreeInUse(worktree: URI): Promise<boolean> {
		return await this._database.isWorktreeInUse(worktree.toString(), undefined)
			|| (await this._worktree.getDetachedWorktreePaths()).some(path => isEqual(path, worktree));
	}

	private async _assertManagedWorktree(repository: URI, worktree: URI, branch: string, allowMissing = false, allowBranchChange = false, removal?: IPendingWorktreeRemoval): Promise<string> {
		const entries = await this._gitService.getWorktrees(repository);
		if (!entries[0] || !isEqual(entries[0].path, repository) || !await this._isManagedWorktree(repository, worktree, allowMissing)) {
			throw new Error('The worktree is no longer registered in the managed worktree directory.');
		}
		const registered = entries.slice(1).find(entry => isEqual(entry.path, worktree));
		const currentBranch = allowBranchChange && registered ? registered.branchName : branch;
		if (!currentBranch || !isAgentWorktreeBranch(currentBranch, worktree, repository)
			|| (registered && (!registered.branchName || !isAgentWorktreeBranch(registered.branchName, worktree, repository)))) {
			throw new Error(localize('worktreeCleanup.branchNamespace', "Only worktrees on agent-managed branches can be cleaned up."));
		}
		if (allowMissing) {
			try {
				await fs.lstat(worktree.fsPath);
			} catch (error) {
				if (typeof error === 'object' && error !== null && hasKey(error, { code: true }) && error.code === 'ENOENT') {
					return currentBranch;
				}
				throw error;
			}
		}
		if (!registered) {
			const current = removal && await this._database.readPendingWorktreeRemoval(removal.kind, removal.owner);
			if (!removal || !current || current.requestedAt !== removal.requestedAt || current.mode !== removal.mode
				|| !isEqual(URI.parse(current.repositoryRoot), repository) || !isEqual(URI.parse(current.worktreePath), worktree) || current.branch !== branch) {
				throw new Error('The worktree registration changed. Refresh the worktree inventory before cleanup.');
			}
		}
		if (!allowBranchChange && registered && registered.branchName !== branch) {
			throw new Error('The worktree branch changed. Refresh the worktree inventory before cleanup.');
		}
		const canonicalWorktree = URI.file(await fs.realpath(worktree.fsPath));
		const otherEntries = entries.slice(1).filter(entry => !isEqual(entry.path, worktree));
		const otherRegistrations = [
			...otherEntries.map(entry => entry.path),
			...await Promise.all(otherEntries.map(async entry => {
				try {
					return URI.file(await fs.realpath(entry.path.fsPath));
				} catch (error) {
					if (typeof error === 'object' && error !== null && hasKey(error, { code: true }) && error.code === 'ENOENT') {
						return entry.path;
					}
					throw error;
				}
			})),
		];
		if (otherRegistrations.some(path => isEqualOrParent(path, worktree) || isEqualOrParent(path, canonicalWorktree))) {
			throw new Error('This worktree contains another registered worktree. Clean up the nested worktree first.');
		}
		if (otherRegistrations.some(path => isEqualOrParent(worktree, path) || isEqualOrParent(canonicalWorktree, path))) {
			throw new Error(localize('worktreeCleanup.conflictingRegistration', "This worktree is inside another registered worktree."));
		}
		return currentBranch;
	}

	private async _isManagedWorktree(repository: URI, worktree: URI, allowMissing = false): Promise<boolean> {
		if (repository.scheme !== 'file' || worktree.scheme !== 'file') {
			return false;
		}
		// Persisted file URIs lowercase drive letters, unlike URIs constructed from Git paths.
		if (!isWorktreeUnderRepository(URI.file(worktree.fsPath), URI.file(repository.fsPath))) {
			return false;
		}
		const primary = URI.file(await fs.realpath(repository.fsPath));
		try {
			const root = URI.file(await fs.realpath(getWorktreesRoot(repository).fsPath));
			if (!isEqual(root, getWorktreesRoot(primary))) {
				return false;
			}
			const stat = await fs.lstat(worktree.fsPath);
			const path = relativePath(getWorktreesRoot(repository), worktree);
			return stat.isDirectory() && !stat.isSymbolicLink() && path !== undefined
				&& isEqual(URI.file(await fs.realpath(worktree.fsPath)), joinPath(root, path));
		} catch (error) {
			if (typeof error === 'object' && error !== null && hasKey(error, { code: true }) && error.code === 'ENOENT') {
				return allowMissing;
			}
			throw error;
		}
	}

	async requestSessionWorktreeRemoval(session: URI, mode: Extract<WorktreeRemovalMode, 'commit' | 'synced'>): Promise<void> {
		const own = await this._worktree.runExclusive(AgentSession.id(session), async () => {
			const worktree = await this._worktree.readSessionWorktreeForRemoval(session);
			if (worktree) {
				const request = this._request('session', session.toString(), session, worktree, mode, false);
				await this._database.upsertPendingWorktreeRemoval(request);
				this._removalStatuses.delete(this._removalKey(request));
			}
			return worktree;
		});
		const coOwned = await this._database.listWorktreeCoOwnersOfSession(session.toString());
		const recorded = coOwned.length > 0 ? await this._recordedWorktreeFolders(session, own) : [];
		for (const coOwner of coOwned) {
			// One removal per folder: the removal of a worktree the session records itself (its own, or an additional one,
			// which its archive removes by handle) already covers its share of it.
			if (!recorded.some(folder => isEqual(folder, URI.parse(coOwner.worktreePath)))) {
				await this._worktree.runExclusive(coOwner.worktreePath, async () => {
					const request = this._coOwnedRequest(session, coOwner, mode, false);
					await this._database.upsertPendingWorktreeRemoval(request);
					this._removalStatuses.delete(this._removalKey(request));
				});
			}
		}
		// Even without a worktree of its own, the session may have kept another session's worktree in use.
		this.schedule();
	}

	async sessionWorktreeCleanup(session: URI, retry: boolean, force = false): Promise<IAgentHostWorktreeCleanupStatus> {
		if (force && !retry) {
			throw new Error('Forced cleanup requires an explicit retry.');
		}
		if (retry) {
			if (!await this._database.isSessionLive(session.toString()) || await this._database.readSessionArchived(session.toString()) !== true) {
				throw new Error('Only archived sessions can retry worktree cleanup.');
			}
			await this.prepareSessionWorktreeCleanup(session);
			await this.requestSessionWorktreeRemoval(session, 'commit');
			const values = (await this._database.readSessionStateValues([session.toString()], [ADDITIONAL_WORKTREES_METADATA_KEY])).get(session.toString())?.values;
			for (const worktree of parseSessionAdditionalWorktrees(values?.get(ADDITIONAL_WORKTREES_METADATA_KEY))) {
				await this.setDetachedWorktreeArchived(worktree.handle, true, false, session);
			}
		}
		const removals = (await this._database.listPendingWorktreeRemovals()).filter(removal =>
			!removal.ownerDeleted && (removal.ownerSession === session.toString() || (removal.kind === 'session' && removal.owner === session.toString())));
		if (force) {
			for (const removal of removals) {
				await this._process(removal, this._now(), true);
				const remaining = await this._database.readPendingWorktreeRemoval(removal.kind, removal.owner);
				if (remaining) {
					throw new Error(remaining.lastAttempt?.message ?? 'The worktree could not be forcibly removed. It may still be in use.');
				}
			}
			return { state: 'unknown' };
		}
		const statuses = await Promise.all(removals.map(async removal => {
			const known = this._removalStatuses.get(this._removalKey(removal));
			if (known?.requestedAt === removal.requestedAt && known.mode === removal.mode) {
				return known.status;
			}
			if (await this._isRemovalInUse(removal)) {
				return { state: 'inUse' } as const;
			}
			return removal.lastAttempt ?? { state: removal.attempts > 0 ? 'unknown' : 'pending' } as const;
		}));
		for (const state of ['running', 'pending', 'failed', 'inUse', 'skipped', 'unknown'] as const) {
			const status = statuses.find(status => status.state === state);
			if (status) {
				return status;
			}
		}
		return { state: 'unknown' };
	}

	async prepareSessionWorktreeCleanup(session: URI): Promise<void> {
		if (!await this._database.isSessionLive(session.toString())) {
			throw new Error('Only existing sessions can prepare worktree cleanup.');
		}
		const values = (await this._database.readSessionStateValues([session.toString()], [SESSION_WORKING_DIRECTORIES_KEY])).get(session.toString())?.values;
		let directories = parseSessionWorkingDirectories(values?.get(SESSION_WORKING_DIRECTORIES_KEY));
		if (directories === undefined) {
			// Initial workspace roots can live only in the catalog until the session changes workspace.
			const catalog = await this._database.getSessionV2(session.toString());
			if (catalog) {
				const decoded = decodeAgentHostCatalogPayloadData(catalog.payload);
				if (decoded.ok) {
					directories = decoded.value.workingDirectories;
				} else {
					this._logService.warn(`[AgentHostWorktreeCleanup] Ignoring ${decoded.reason} catalog roots for session ${session.toString()} (payload version ${catalog.payloadVersion}): ${decoded.error}`);
				}
			}
		}
		const recorded = await this._worktree.readSessionWorktreeForRemoval(session);
		const recordedFolders = [
			...await this._recordedWorktreeFolders(session, recorded),
			...(await this._database.listWorktreeCoOwnersOfSession(session.toString())).map(owner => URI.parse(owner.worktreePath)),
		];
		const unrecorded: IRecordedWorktree[] = [];
		for (const directory of directories ?? []) {
			const folder = URI.parse(directory);
			if (folder.scheme !== Schemas.file || recordedFolders.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(folder, root))) {
				continue;
			}
			const checkout = await this._gitService.getRepositoryRoot(folder, { refreshIfNone: true });
			if (!checkout) {
				continue;
			}
			const entries = await this._gitService.getWorktrees(checkout);
			const repository = entries[0]?.path;
			const entry = entries.slice(1).find(entry => isEqual(entry.path, checkout));
			if (!repository || !entry?.branchName || !isAgentWorktreeBranch(entry.branchName, checkout, repository) || !await this._isManagedWorktree(repository, checkout)) {
				continue;
			}
			if (!unrecorded.some(root => isEqual(root.worktree, checkout))) {
				await this._assertManagedWorktree(repository, checkout, entry.branchName);
				unrecorded.push({ repositoryRoot: repository, worktree: checkout, branchName: entry.branchName });
			}
		}
		if (unrecorded.length > 1 || (recorded && unrecorded.length > 0)) {
			throw new Error('This session has additional worktrees without recovery records. Its cleanup cannot be scheduled.');
		}
		const root = unrecorded[0];
		if (root) {
			await this._worktree.runExclusive(AgentSession.id(session), async () => {
				const current = await this._worktree.readSessionWorktreeForRemoval(session);
				if (current && !isEqual(current.worktree, root.worktree)) {
					throw new Error('The session worktree changed while preparing cleanup.');
				}
				if (!current) {
					await this._worktree.recordAdoptedWorktreeMetadata(session, { repositoryRoot: root.repositoryRoot, worktreePath: root.worktree, branchName: root.branchName, baseBranch: undefined, managedCleanup: true });
				}
			});
		}
	}

	private _requiresManagedValidation(removal: IWorktreeRemovalRequest): boolean {
		return removal.kind === 'detached' && removal.owner === this._managedRemovalOwner(URI.parse(removal.worktreePath));
	}

	private async _isRemovalInUse(removal: IWorktreeRemovalRequest): Promise<boolean> {
		const inUse = await (this._requiresManagedValidation(removal)
			? this._isManagedWorktreeInUse(URI.parse(removal.worktreePath))
			: this._database.isWorktreeInUse(removal.worktreePath, removal.ownerSession));
		return inUse || (removal.kind !== 'detached' && (await this._worktree.getDetachedWorktreePaths()).some(path => isEqual(path, URI.parse(removal.worktreePath))));
	}

	private _removalKey(removal: IWorktreeRemovalRequest): string {
		return `${removal.kind}:${removal.owner}`;
	}

	private _setRemovalStatus(removal: IWorktreeRemovalRequest, status: IAgentHostWorktreeCleanupStatus): void {
		this._removalStatuses.set(this._removalKey(removal), { requestedAt: removal.requestedAt, mode: removal.mode, status });
	}

	async restoreSessionWorktree(session: URI): Promise<void> {
		const sessionId = AgentSession.id(session);
		await this._worktree.runExclusive(sessionId, async () => {
			await this._database.deletePendingWorktreeRemoval('session', session.toString());
			const worktree = await this._worktree.readSessionWorktreeForRemoval(session);
			if (worktree?.managedCleanup) {
				await this._worktree.runExclusive(worktree.worktree.toString(), () => this._database.deletePendingWorktreeRemoval('detached', this._managedRemovalOwner(worktree.worktree)));
			}
		});
		await this._worktree.recreateWorktreeOnUnarchive(session, sessionId);
		// Its shares of worktrees come back too, recreated from the branch the share recorded when the folder is gone; not
		// a share it no longer works in (stale, or kept only as the folder's forced-commit marker): nothing would remove it.
		// Nor a worktree it records itself, which its own unarchive recreates.
		const coOwned = await this._database.listWorktreeCoOwnersOfSession(session.toString());
		const recorded = coOwned.length > 0 ? await this._recordedWorktreeFolders(session, await this._worktree.readSessionWorktreeForRemoval(session)) : [];
		for (const coOwner of coOwned) {
			const live = await this._worktree.runExclusive(coOwner.worktreePath, async () => {
				await this._database.deletePendingWorktreeRemoval('coOwned', coOwnedWorktreeRemovalOwner(session.toString(), coOwner.worktreePath));
				return (await this._database.pruneWorktreeCoOwners(coOwner.worktreePath)).some(row => row.session === session.toString() && row.live);
			});
			if (live && !recorded.some(folder => isEqual(folder, URI.parse(coOwner.worktreePath)))) {
				await this._worktree.recreateSharedWorktree(this._recordedCoOwned(coOwner));
			}
		}
	}

	/**
	 * The worktree folders `session` records itself: `own`, and the additional worktrees its central list names (archive
	 * and unarchive handle those by handle). A session that co-owns a folder has central state.
	 */
	private async _recordedWorktreeFolders(session: URI, own: IRecordedWorktree | undefined): Promise<readonly URI[]> {
		const values = (await this._database.readSessionStateValues([session.toString()], [ADDITIONAL_WORKTREES_METADATA_KEY])).get(session.toString())?.values;
		return [
			...(own ? [own.worktree] : []),
			...parseSessionAdditionalWorktrees(values?.get(ADDITIONAL_WORKTREES_METADATA_KEY)).map(worktree => URI.parse(worktree.workingDirectory)),
		];
	}

	async setDetachedWorktreeArchived(handle: string, archived: boolean, strictCleanup?: boolean, ownerSession?: URI): Promise<void> {
		if (archived) {
			const recorded = await this._worktree.runExclusive(handle, async () => {
				if ((await this._database.readPendingWorktreeRemoval('detached', handle))?.ownerDeleted
					|| !await this._worktree.markDetachedWorktreeArchived(handle, true)) {
					return false;
				}
				const worktree = await this._worktree.readDetachedWorktreeForRemoval(handle);
				if (worktree) {
					await this._database.upsertPendingWorktreeRemoval(this._request('detached', handle, ownerSession, worktree, strictCleanup ? 'synced' : 'commit', false));
					this._removalStatuses.delete(`detached:${handle}`);
				}
				return !!worktree;
			});
			if (recorded) {
				this.schedule();
			}
			return;
		}
		const restored = await this._worktree.runExclusive(handle, async () => {
			if ((await this._database.readPendingWorktreeRemoval('detached', handle))?.ownerDeleted) {
				return false;
			}
			await this._database.deletePendingWorktreeRemoval('detached', handle);
			return this._worktree.markDetachedWorktreeArchived(handle, false);
		});
		if (restored) {
			await this._worktree.recreateDetachedWorktreeOnUnarchive(handle);
		}
	}

	async claimDetachedWorktree(handle: string): Promise<void> {
		if ((await this._database.readPendingWorktreeRemoval('detached', handle))?.ownerDeleted) {
			throw new Error(`Unknown detached worktree handle: ${handle}`);
		}
		await this._worktree.claimDetachedWorktree(handle);
	}

	reconcileDetachedWorktrees(scope: string, activeHandles: readonly string[]): Promise<void> {
		return this._worktree.reconcileDetachedWorktrees(scope, activeHandles, this._detachedRemovalGuard);
	}

	/** Reconciliation leaves a folder to a pending removal, and keeps one another session or chat uses. */
	private readonly _detachedRemovalGuard: DetachedWorktreeRemovalGuard = async (handle, worktree, owner) =>
		!await this._database.readPendingWorktreeRemoval('detached', handle)
		&& !await this._database.isWorktreeInUse(worktree.toString(), owner);

	async deleteDetachedWorktree(handle: string): Promise<void> {
		const recorded = await this._worktree.runExclusive(handle, async () => {
			const worktree = await this._worktree.readDetachedWorktreeForRemoval(handle);
			if (!worktree) {
				// Without a recorded folder there is nothing to remove but the record, if any.
				await this._worktree.deleteDetachedWorktreeRecord(handle);
				return false;
			}
			await this._database.upsertPendingWorktreeRemoval(this._request('detached', handle, undefined, worktree, 'delete', true));
			return true;
		});
		if (recorded) {
			this.schedule();
		}
	}

	async prepareSessionDeletion(session: URI, detachedWorktreeHandles: readonly string[], mode: Extract<WorktreeRemovalMode, 'delete' | 'synced'>, predecessorWorktree?: IRecordedWorktree): Promise<readonly IWorktreeRemovalRequest[]> {
		const requests: IWorktreeRemovalRequest[] = [];
		// Under the lock, a worktree still being created is complete before it is read.
		const worktree = await this._worktree.runExclusive(AgentSession.id(session), () => this._worktree.readSessionWorktreeForRemoval(session, { includeUnpersisted: true })) ?? predecessorWorktree;
		if (worktree) {
			requests.push(this._request('session', session.toString(), session, worktree, mode, true));
		}
		for (const handle of detachedWorktreeHandles) {
			const detached = await this._worktree.runExclusive(handle, () => this._worktree.readDetachedWorktreeForRemoval(handle, { includeUnpersisted: true }));
			if (detached) {
				requests.push(this._request('detached', handle, session, detached, mode, true));
			}
		}
		for (const coOwner of await this._database.listWorktreeCoOwnersOfSession(session.toString())) {
			// One removal per folder: a worktree the session records itself is already covered.
			if (!requests.some(request => isEqual(URI.parse(request.worktreePath), URI.parse(coOwner.worktreePath)))) {
				requests.push(this._coOwnedRequest(session, coOwner, mode, true));
			}
		}
		// A folder that was ever shared is committed rather than force-removed: another co-owner's work may be in it.
		const result: IWorktreeRemovalRequest[] = [];
		for (const request of requests) {
			result.push(request.mode === 'delete' && (await this._database.readWorktreeCoOwners(request.worktreePath)).length > 0 ? { ...request, mode: 'commit' } : request);
		}
		return result;
	}

	schedule(): void {
		// Before start, the startup pass picks the request up.
		if (this._started && !this._store.isDisposed) {
			this._scheduler.schedule(this._debounceMs);
		}
	}

	start(): void {
		if (this._started) {
			return;
		}
		this._started = true;
		void this._worktree.cleanupUnclaimedDetachedWorktrees(this._detachedRemovalGuard)
			.catch(error => this._logService.warn(`[AgentHostWorktreeCleanup] Failed to clean up unclaimed detached worktrees: ${errorMessage(error)}`))
			.then(() => this.runPass());
	}

	runPass(): Promise<void> {
		if (this._pass) {
			this._passAgain = true;
			return this._pass;
		}
		this._scheduler.cancel();
		this._pass = (async () => {
			try {
				do {
					this._passAgain = false;
					await this._runPass();
				} while (this._passAgain && !this._store.isDisposed);
			} catch (error) {
				this._logService.warn(`[AgentHostWorktreeCleanup] Clean-up pass failed: ${errorMessage(error)}`);
			} finally {
				this._pass = undefined;
			}
			await this._scheduleNext();
		})();
		return this._pass;
	}

	trackScratchAllocation(folder: string): IDisposable {
		this._scratchAllocationsInFlight.add(folder);
		return toDisposable(() => this._scratchAllocationsInFlight.delete(folder));
	}

	private async _runPass(): Promise<void> {
		const now = this._now();
		// Rows of sessions deleted since (also by an older build) keep nothing in use; only a folder's marker stays.
		await this._database.pruneDeletedWorktreeCoOwners();
		const removals = await this._database.listPendingWorktreeRemovals();
		const pendingKeys = new Set(removals.map(removal => this._removalKey(removal)));
		for (const key of this._removalStatuses.keys()) {
			if (!pendingKeys.has(key)) {
				this._removalStatuses.delete(key);
			}
		}
		const limiter = new Limiter<void>(2);
		try {
			await Promise.all(removals.map(removal => limiter.queue(async () => {
				if (!this._store.isDisposed && removal.nextAttemptAt <= now) {
					await this._process(removal, now);
				}
			})));
		} finally {
			limiter.dispose();
		}
		await this._runScratchPass(now);
	}

	/**
	 * Reclaims chat scratch folders: those of deleted chats (`removing`) and those an allocation that is no longer in
	 * flight left behind (`allocating`; after a crash nothing is in flight). A folder a live chat or session, archived
	 * ones included, still lists is kept, and an `allocating` one that is listed belongs to a published chat: it
	 * becomes `owned`.
	 */
	private async _runScratchPass(now: number): Promise<void> {
		for (const row of await this._database.listScratchFolders()) {
			if (this._store.isDisposed) {
				return;
			}
			if (row.state === 'owned' || row.nextAttemptAt > now) {
				continue;
			}
			await this._worktree.runExclusive(row.folder, async () => {
				try {
					if (row.state === 'allocating' && this._scratchAllocationsInFlight.has(row.folder)) {
						return;
					}
					if (await this._database.isScratchFolderInUse(row.folder)) {
						if (row.state === 'allocating') {
							await this._database.markScratchFolderOwned(row.folder);
						}
						return;
					}
					await this._removeScratchFolder(URI.parse(row.folder).fsPath);
					await this._database.deleteScratchFolder(row.folder);
				} catch (error) {
					await this._database.recordScratchFolderRemovalFailure(row.folder, now + Math.min(this._maxBackoffMs, this._backoffMs * 2 ** row.attempts));
					this._logService.info(`[AgentHostWorktreeCleanup] Failed to remove scratch folder '${row.folder}' (attempt ${row.attempts + 1}): ${errorMessage(error)}`);
				}
			});
		}
	}

	private async _process(removal: IPendingWorktreeRemoval, now: number, force = false): Promise<void> {
		const managed = removal.kind === 'detached' && removal.owner === this._managedRemovalOwner(URI.parse(removal.worktreePath));
		const key = removal.kind === 'session' ? AgentSession.id(URI.parse(removal.owner)) : removal.kind === 'coOwned' || managed ? removal.worktreePath : removal.owner;
		// Co-owners that no longer work in the folder (deleted, also by an older build, or moved away) stop keeping it.
		const coOwners = await this._worktree.runExclusive(removal.worktreePath, () => this._database.pruneWorktreeCoOwners(removal.worktreePath));
		await this._worktree.runExclusive(key, () => removal.kind !== 'coOwned' && !managed
			// Session recovery and managed removals serialize by checkout, including newly adopted shared worktrees.
			? this._worktree.runExclusive(removal.worktreePath, () => this._processLocked(removal, key, coOwners, now, force))
			: this._processLocked(removal, key, coOwners, now, force));
	}

	/** Processes `removal` under its owner's and checkout's locks. */
	private async _processLocked(removal: IPendingWorktreeRemoval, key: string, coOwners: readonly IWorktreeCoOwnerState[], now: number, force: boolean): Promise<void> {
		const current = await this._database.readPendingWorktreeRemoval(removal.kind, removal.owner);
		if (!current || current.mode !== removal.mode || current.requestedAt !== removal.requestedAt) {
			// The owner was unarchived, or asked again, since this pass listed it.
			return;
		}
		// An unarchive persists before it drops the request, so a crash in between leaves a request it cancelled.
		const archiveOwner = removal.kind === 'session' ? removal.owner : removal.ownerSession;
		if (archiveOwner !== undefined && !removal.ownerDeleted && await this._database.readSessionArchived(archiveOwner) === false) {
			this._logService.info(`[AgentHostWorktreeCleanup:${key}] Dropping the removal of '${removal.worktreePath}': its session is no longer archived`);
			await this._database.deletePendingWorktreeRemoval(removal.kind, removal.owner, removal);
			return;
		}
		const validateManaged = this._requiresManagedValidation(removal) || force || (removal.branch ?? '').lastIndexOf(AGENT_BRANCH_PREFIX) > 0;
		const isInUse = () => this._isRemovalInUse(removal);
		const isUnused = async () => {
			if (force && archiveOwner !== undefined && !removal.ownerDeleted && await this._database.readSessionArchived(archiveOwner) === false) {
				return false;
			}
			if (validateManaged) {
				await this._assertManagedWorktree(URI.parse(removal.repositoryRoot), URI.parse(removal.worktreePath), removal.branch ?? '', true, force, removal);
			}
			return force || !await isInUse();
		};
		if (!force && await isInUse()) {
			this._setRemovalStatus(removal, { state: 'inUse' });
			this._logService.trace(`[AgentHostWorktreeCleanup:${key}] Keeping worktree '${removal.worktreePath}': another session or chat uses it`);
			return;
		}
		let worktree: IRecordedWorktree = {
			worktree: URI.parse(removal.worktreePath),
			repositoryRoot: URI.parse(removal.repositoryRoot),
			branchName: removal.branch ?? '',
		};
		const retryAt = now + Math.min(this._maxBackoffMs, this._backoffMs * 2 ** removal.attempts);
		// A folder that was ever shared is committed rather than force-removed, also for a request recorded before it was.
		const mode = removal.mode === 'delete' && coOwners.length > 0 ? 'commit' : removal.mode;
		try {
			if (validateManaged) {
				const currentBranch = await this._assertManagedWorktree(worktree.repositoryRoot, worktree.worktree, worktree.branchName, true, force, removal);
				worktree = { ...worktree, branchName: currentBranch };
			}
			this._setRemovalStatus(removal, { state: 'running' });
			// Revalidate immediately before removal; only explicit force overrides usage references.
			const outcome = await this._worktree.removeRecordedWorktree(key, worktree, mode, isUnused, force);
			if (outcome === 'inUse') {
				this._setRemovalStatus(removal, { state: 'inUse' });
				return;
			}
			if (outcome === 'skipped') {
				this._setRemovalStatus(removal, { state: 'skipped' });
				// Kept for now, such as an unsynced branch: try again later rather than strand the folder.
				await this._database.recordPendingWorktreeRemovalFailure(removal, retryAt, { state: 'skipped' });
				return;
			}
			if (removal.kind === 'detached' && removal.ownerDeleted && !this._requiresManagedValidation(removal)) {
				await this._worktree.deleteDetachedWorktreeRecord(removal.owner);
			}
			if (coOwners.length > 0) {
				// The folder is gone, removed in commit mode as it was ever shared: rows that can't recreate it go, the marker too.
				await this._database.clearStaleWorktreeCoOwners(removal.worktreePath);
			}
			await this._database.deletePendingWorktreeRemoval(removal.kind, removal.owner, removal);
			this._removalStatuses.delete(this._removalKey(removal));
		} catch (error) {
			this._setRemovalStatus(removal, { state: 'failed', message: errorMessage(error) });
			const attempts = await this._database.recordPendingWorktreeRemovalFailure(removal, retryAt, { state: 'failed', message: errorMessage(error) });
			const message = `[AgentHostWorktreeCleanup:${key}] Failed to remove worktree '${worktree.worktree.fsPath}' (attempt ${attempts ?? removal.attempts + 1}): ${errorMessage(error)}`;
			if ((attempts ?? 0) >= WARN_AFTER_ATTEMPTS) {
				this._logService.warn(message);
			} else {
				this._logService.info(message);
			}
		}
	}

	private async _scheduleNext(): Promise<void> {
		if (!this._started || this._store.isDisposed) {
			return;
		}
		const remaining = [
			...await this._database.listPendingWorktreeRemovals().catch(() => []),
			...(await this._database.listScratchFolders().catch(() => [])).filter(row => row.state === 'removing' || (row.state === 'allocating' && !this._scratchAllocationsInFlight.has(row.folder))),
		];
		if (remaining.length === 0 || this._scheduler.isScheduled()) {
			return;
		}
		// A due removal that remains is kept in use and is re-checked periodically; a failed one at its next attempt.
		const now = this._now();
		const delay = Math.min(this._periodicMs, ...remaining.map(removal => removal.nextAttemptAt > now ? removal.nextAttemptAt - now : this._periodicMs));
		this._scheduler.schedule(Math.max(this._debounceMs, delay));
	}

	/** A co-owner's removal of a shared worktree folder; the folder's lock serializes it with the other co-owners'. */
	private _coOwnedRequest(session: URI, coOwner: IWorktreeCoOwner, mode: WorktreeRemovalMode, ownerDeleted: boolean): IWorktreeRemovalRequest {
		return this._request('coOwned', coOwnedWorktreeRemovalOwner(session.toString(), coOwner.worktreePath), session, this._recordedCoOwned(coOwner), mode, ownerDeleted);
	}

	private _recordedCoOwned(coOwner: IWorktreeCoOwner): IRecordedWorktree {
		return { worktree: URI.parse(coOwner.worktreePath), repositoryRoot: URI.parse(coOwner.repositoryRoot), branchName: coOwner.branch };
	}

	private _request(kind: IWorktreeRemovalRequest['kind'], owner: string, ownerSession: URI | undefined, worktree: IRecordedWorktree, mode: WorktreeRemovalMode, ownerDeleted: boolean): IWorktreeRemovalRequest {
		if (kind === 'session' && worktree.managedCleanup) {
			kind = 'detached';
			owner = this._managedRemovalOwner(worktree.worktree);
		}
		// Strictly increasing, so a request never reuses the timestamp of the one it replaces.
		this._lastRequestedAt = Math.max(this._now(), this._lastRequestedAt + 1);
		return {
			kind,
			owner,
			ownerSession: ownerSession?.toString(),
			worktreePath: worktree.worktree.toString(),
			repositoryRoot: worktree.repositoryRoot.toString(),
			branch: worktree.branchName,
			mode,
			ownerDeleted,
			requestedAt: this._lastRequestedAt,
		};
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
