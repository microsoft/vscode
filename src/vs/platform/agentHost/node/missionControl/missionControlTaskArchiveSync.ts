/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { isObject } from '../../../../base/common/types.js';
import { ILogService } from '../../../log/common/log.js';
import { IAgentService } from '../../common/agentService.js';
import { CloudSandboxRequestError } from '../../common/cloudSandboxAgentHost.js';
import { isSessionStatusArchived, readSessionExternal } from '../../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../agentHostStateManager.js';
import type { IMissionControlApiResponse } from './missionControlEnvironment.js';

/** Sends a request to a Mission Control API route, as `MissionControlEnvironment.requestApi` does. */
export type MissionControlApiRequest = (method: 'GET' | 'POST', path: string) => Promise<IMissionControlApiResponse>;

const agentsApi = 'cmc_internal/api/agents';
const flushDelay = 2_000;
/** Publication creates a session's task asynchronously, so a session that isn't listed yet is looked up again. */
const unlistedRetryDelay = 30_000;
const maxUnlistedAttempts = 3;
const reconcileDelay = 60_000;
const maxSessionPages = 20;
const sessionPageSize = 100;
const taskBatchSize = 50;

interface IPendingChange {
	readonly archived: boolean;
	readonly attempt: number;
}

interface ITaskState {
	readonly archived: boolean;
	readonly sessionCount: number | undefined;
}

function parseSessions(data: unknown): readonly { readonly resource: string; readonly taskId: string }[] {
	const sessions = isObject(data) ? (data as { readonly sessions?: unknown }).sessions : undefined;
	return Array.isArray(sessions) ? sessions.flatMap(session => {
		const { ahp_resource_uri: resource, task_id: taskId } = isObject(session) ? session as Record<string, unknown> : {};
		return typeof resource === 'string' && resource && typeof taskId === 'string' && taskId ? [{ resource, taskId }] : [];
	}) : [];
}

function parseTasks(data: unknown): Map<string, ITaskState> {
	const tasks = isObject(data) ? (data as { readonly tasks?: unknown }).tasks : undefined;
	return new Map(Array.isArray(tasks) ? tasks.flatMap(task => {
		const { id, archived_at: archivedAt, session_count: sessionCount } = isObject(task) ? task as Record<string, unknown> : {};
		return typeof id === 'string' && id
			? [[id, { archived: typeof archivedAt === 'string' && archivedAt.length > 0, sessionCount: typeof sessionCount === 'number' ? sessionCount : undefined }] as const]
			: [];
	}) : []);
}

/**
 * Keeps the archive state of this environment's Mission Control tasks in line with the local sessions they mirror, so
 * clients listing tasks, such as GitHub Mobile, show the sessions the Agents window shows. A local archive or unarchive
 * is applied to the session's task, the task of an archived session is archived once Mission Control ingests its
 * publication, and once after startup the tasks of locally archived sessions are archived. A task is only archived when
 * it has no other session, and the startup pass never unarchives, so an archive made in another client stands until
 * the session is unarchived locally. A change that no longer matches the session's local archive state when it is
 * applied is dropped. Work that comes due while sharing is disabled waits for {@link resume}.
 */
export class MissionControlTaskArchiveSync extends Disposable {
	private readonly _pending = new Map<string, IPendingChange>();
	private readonly _retries = this._register(new DisposableMap<string>());
	/** The archive state last applied, or given up on, per session, so the startup pass skips the session. */
	private readonly _settled = new Map<string, boolean>();
	/** Per archived session, the `serverSeq` of its first publication since it was archived, until it is acknowledged. */
	private readonly _publications = new Map<string, number>();
	/** Archived sessions whose acknowledged publication has queued an archive since they were last unarchived. */
	private readonly _repaired = new Set<string>();
	/** Task ID per session resource, as last listed. */
	private readonly _tasks = new Map<string, string>();
	private readonly _sequencer = new Sequencer();
	private readonly _flush = this._register(new RunOnceScheduler(() => void this._sequencer.queue(() => this._flushPending()), flushDelay));
	private _reconcileDue = false;

	constructor(
		private readonly _environmentId: string,
		private readonly _request: MissionControlApiRequest,
		private readonly _isEnabled: () => boolean,
		@IAgentService private readonly _agentService: IAgentService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(_stateManager.onDidChangeSessionSummary(({ session, changes, previous }) => {
			if (changes.status !== undefined && isSessionStatusArchived(changes.status) !== isSessionStatusArchived(previous.status) && !readSessionExternal(previous._meta)) {
				const archived = isSessionStatusArchived(changes.status);
				if (!archived) {
					this._forgetRepair(session);
				}
				this._enqueue(session, { archived, attempt: 0 });
			}
		}));
		const reconcile = this._register(new RunOnceScheduler(() => {
			this._reconcileDue = true;
			this.resume();
		}, reconcileDelay));
		reconcile.schedule();
	}

	/** Applies the changes and startup pass that came due while sharing was disabled. Call when sharing is active. */
	resume(): void {
		if (this._pending.size && !this._flush.isScheduled()) {
			this._flush.schedule();
		}
		if (this._reconcileDue) {
			void this._sequencer.queue(() => this._reconcile());
		}
	}

	/**
	 * Takes the `serverSeq` of a published envelope and whether its session was archived. The task of an archived
	 * session is archived once Mission Control acknowledges ingesting the first publication since the session was last
	 * published unarchived, since ingesting it can create or reactivate the task. A publication of an unarchived
	 * session, such as one of an unarchive undone before it was announced, starts over. A publication of an archived
	 * session observed while sharing is disabled is ignored.
	 */
	observePublication(resource: string, serverSeq: number, archived: boolean): void {
		if (!archived) {
			this._forgetRepair(resource);
		} else if (this._isActive() && !this._repaired.has(resource) && !this._publications.has(resource)) {
			this._publications.set(resource, serverSeq);
		}
	}

	/**
	 * Takes the `serverSeq` of a session's latest envelope Mission Control acknowledged ingesting, and archives the
	 * session's task if that covers the publication recorded by {@link observePublication}. An acknowledgement of
	 * earlier envelopes leaves the publication tracked.
	 */
	observeAcknowledgement(resource: string, serverSeq: number): void {
		const publication = this._publications.get(resource);
		if (publication !== undefined && serverSeq >= publication && this._isActive() && !this._pending.has(resource) && !this._retries.has(resource)) {
			this._publications.delete(resource);
			this._repaired.add(resource);
			this._enqueue(resource, { archived: true, attempt: 0 });
		}
	}

	private _forgetRepair(resource: string): void {
		this._publications.delete(resource);
		this._repaired.delete(resource);
	}

	private _enqueue(resource: string, change: IPendingChange): void {
		this._retries.deleteAndDispose(resource);
		this._pending.set(resource, change);
		if (!this._flush.isScheduled()) {
			this._flush.schedule();
		}
	}

	private _isActive(): boolean {
		return !this._store.isDisposed && this._isEnabled();
	}

	/**
	 * Whether the session's current local archive state is `archived`, forgetting the publication archive of a session
	 * that is not archived. A session without a summary is in the `listedArchived` state, or matches no state when that
	 * is not given. An archived session can be observed before a change of its summary is announced, so an archive
	 * undone before the announcement leaves a stale change queued.
	 */
	private _matchesLocalState(resource: string, archived: boolean, listedArchived?: boolean): boolean {
		const summary = this._stateManager.getSessionSummary(resource) ?? this._stateManager.getSurfacedSessionSummary(resource);
		if ((summary ? isSessionStatusArchived(summary.status) : listedArchived) === archived) {
			return true;
		}
		if (archived) {
			this._forgetRepair(resource);
		}
		return false;
	}

	/** Queues changes again for {@link resume}, unless a newer change for their session is queued. */
	private _keep(changes: Iterable<readonly [string, IPendingChange]>): void {
		for (const [resource, change] of changes) {
			if (!this._pending.has(resource) && !this._retries.has(resource)) {
				this._pending.set(resource, change);
			}
		}
	}

	private async _flushPending(): Promise<void> {
		if (!this._isActive()) {
			return;
		}
		const changes = [...this._pending].filter(([resource, change]) => this._matchesLocalState(resource, change.archived));
		this._pending.clear();
		let listed = true;
		if (changes.some(([resource]) => !this._tasks.has(resource))) {
			try {
				await this._refreshTasks();
			} catch (error) {
				if (!this._isActive()) {
					this._keep(changes);
					return;
				}
				listed = false;
				this._logService.warn(`[AgentHost] Mission Control could not list sessions to sync task archive state: ${getErrorMessage(error)}`);
			}
		}
		const archive: (readonly [string, string])[] = [];
		const keepArchive = (entries: readonly (readonly [string, string])[]) => this._keep(entries.map(([resource]) => [resource, { archived: true, attempt: 0 }]));
		for (let i = 0; i < changes.length; i++) {
			const [resource, change] = changes[i];
			if (!this._isActive()) {
				this._keep(changes.slice(i));
				keepArchive(archive);
				return;
			}
			// A newer change is queued for the session, or the change no longer matches its local state.
			if (this._pending.has(resource) || !this._matchesLocalState(resource, change.archived)) {
				continue;
			}
			const taskId = this._tasks.get(resource);
			if (!taskId) {
				// Without a listing, an unlisted task is not retried, like other failures.
				if (!listed) {
					continue;
				}
				if (change.attempt + 1 < maxUnlistedAttempts) {
					this._retries.set(resource, disposableTimeout(() => this._enqueue(resource, { ...change, attempt: change.attempt + 1 }), unlistedRetryDelay));
				} else {
					this._logService.trace(`[AgentHost] Mission Control has no task for ${resource} to sync its archive state`);
					this._settled.set(resource, change.archived);
				}
			} else if (change.archived) {
				archive.push([resource, taskId]);
			} else {
				await this._setArchived(taskId, false);
				this._settled.set(resource, false);
			}
		}
		keepArchive(await this._archiveTasks(archive));
	}

	/** Archives the tasks of locally archived sessions that weren't synced while this host was running. */
	private async _reconcile(): Promise<void> {
		if (!this._reconcileDue || !this._isActive()) {
			return;
		}
		this._reconcileDue = false;
		try {
			const archived = new Set((await this._agentService.listSessions())
				.filter(session => isSessionStatusArchived(session.status) && !readSessionExternal(session._meta))
				.map(session => session.session.toString()));
			if (archived.size && this._isActive()) {
				await this._refreshTasks();
				await this._archiveTasks([...this._tasks].filter(([resource]) => archived.has(resource) && !this._settled.has(resource)), true);
			}
		} catch (error) {
			if (this._isActive()) {
				this._logService.warn(`[AgentHost] Mission Control could not reconcile task archive state: ${getErrorMessage(error)}`);
			}
		}
		// Sessions archived before sharing was disabled are settled, so a resumed pass only covers the rest.
		if (!this._isActive()) {
			this._reconcileDue = true;
		}
	}

	/**
	 * Archives the tasks of archived sessions whose task has no other session and isn't archived yet. Returns the
	 * entries not attempted because sharing was disabled. `listedArchived` is the entries' archive state in the session
	 * listing, which covers sessions that were not restored or surfaced since startup.
	 */
	private async _archiveTasks(entries: readonly (readonly [resource: string, taskId: string])[], listedArchived?: boolean): Promise<readonly (readonly [string, string])[]> {
		for (let i = 0; i < entries.length; i += taskBatchSize) {
			const batch = entries.slice(i, i + taskBatchSize);
			let tasks: Map<string, ITaskState>;
			try {
				const taskIds = [...new Set(batch.map(([, taskId]) => taskId))];
				tasks = parseTasks((await this._request('GET', `${agentsApi}/tasks/batch?task_ids=${taskIds.map(encodeURIComponent).join(',')}`)).data);
			} catch (error) {
				if (!this._isActive()) {
					return entries.slice(i);
				}
				this._logService.warn(`[AgentHost] Mission Control could not read tasks to archive: ${getErrorMessage(error)}`);
				continue;
			}
			for (let j = 0; j < batch.length; j++) {
				const [resource, taskId] = batch[j];
				if (!this._isActive()) {
					return entries.slice(i + j);
				}
				// A newer change is queued for the session, or it is no longer archived.
				if (this._pending.has(resource) || this._retries.has(resource) || !this._matchesLocalState(resource, true, listedArchived)) {
					continue;
				}
				const task = tasks.get(taskId);
				if (task && !task.archived && task.sessionCount === 1) {
					await this._setArchived(taskId, true);
				}
				this._settled.set(resource, true);
			}
		}
		return [];
	}

	/** Lists this environment's Mission Control sessions and records their tasks. */
	private async _refreshTasks(): Promise<void> {
		let path: string | undefined = `${agentsApi}/sessions?environment_id=${encodeURIComponent(this._environmentId)}&page_size=${sessionPageSize}`;
		for (let page = 0; path !== undefined; page++) {
			if (page === maxSessionPages) {
				this._logService.warn(`[AgentHost] Mission Control listed only the first ${maxSessionPages} pages of sessions to sync task archive state`);
				return;
			}
			const response: IMissionControlApiResponse = await this._request('GET', path);
			for (const { resource, taskId } of parseSessions(response.data)) {
				this._tasks.set(resource, taskId);
			}
			path = response.nextPath;
		}
	}

	private async _setArchived(taskId: string, archived: boolean): Promise<void> {
		try {
			await this._request('POST', `${agentsApi}/tasks/${encodeURIComponent(taskId)}/${archived ? 'archive' : 'unarchive'}`);
			this._logService.info(`[AgentHost] Mission Control ${archived ? 'archived' : 'unarchived'} task ${taskId}`);
		} catch (error) {
			if (!(error instanceof CloudSandboxRequestError && error.code === (archived ? 'task_already_archived' : 'task_not_archived'))) {
				this._logService.warn(`[AgentHost] Mission Control could not ${archived ? 'archive' : 'unarchive'} task ${taskId}: ${getErrorMessage(error)}`);
			}
		}
	}
}
