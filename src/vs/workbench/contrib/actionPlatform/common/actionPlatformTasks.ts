/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { AgentCliId } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { ITaskDefaults } from './actionPlatformDefaults.js';

export const TASK_SCHEMA_VERSION = 2;

export const enum TaskState {
	Draft = 'draft',
	Running = 'running',
	Waiting = 'waiting',
	ReadyForReview = 'readyForReview',
	Blocked = 'blocked',
	Failed = 'failed',
	Done = 'done',
	Archived = 'archived',
}

export const TASK_FILTERS = ['all', TaskState.Draft, TaskState.Running, TaskState.Waiting, TaskState.ReadyForReview, TaskState.Blocked, TaskState.Failed, TaskState.Done] as const;

export type TaskFilter = typeof TASK_FILTERS[number];

export const enum LaneStage {
	Draft = 'draft',
	Issue = 'issue',
	Worktree = 'worktree',
	Agent = 'agent',
	Tests = 'tests',
	Quality = 'quality',
	Commit = 'commit',
	Push = 'push',
	PullRequest = 'pullRequest',
	Ci = 'ci',
	AutoReview = 'autoReview',
	Review = 'review',
	ReleaseDev = 'releaseDev',
	DeployDev = 'deployDev',
	Merge = 'merge',
	ReleaseProd = 'releaseProd',
	DeployProd = 'deployProd',
	Merged = 'merged',
}

export const LANE_STAGES: readonly LaneStage[] = [LaneStage.Issue, LaneStage.Worktree, LaneStage.Agent, LaneStage.Tests, LaneStage.Quality, LaneStage.Commit, LaneStage.Push, LaneStage.PullRequest, LaneStage.Ci, LaneStage.AutoReview, LaneStage.Review, LaneStage.ReleaseDev, LaneStage.DeployDev, LaneStage.Merge, LaneStage.ReleaseProd, LaneStage.DeployProd];

export type LaneStatus = 'idle' | 'queued' | 'running' | 'waiting' | 'blocked' | 'failed' | 'stopped' | 'done';

export type TaskErrorKind = 'auth' | 'scope' | 'platform' | 'conflict' | 'git' | 'agent' | 'tests' | 'ci' | 'policy' | 'user';

export interface IStageRecord {
	readonly stage: LaneStage;
	readonly status: 'running' | 'done' | 'failed';
	readonly startedAt: number;
	readonly finishedAt?: number;
	readonly input?: string;
	readonly output?: string;
	readonly error?: { readonly kind: TaskErrorKind; readonly message: string };
}

export interface IProposedContextUpdate {
	readonly kind: 'add' | 'edit';
	readonly entryId?: string;
	readonly title: string;
	readonly body: string;
	readonly tags: readonly string[];
	readonly resolution?: 'saved' | 'discarded';
}

export interface IPendingPermission {
	readonly id: string;
	readonly tool: string;
	readonly reason: string;
}

export type PipelinePreset = 'full' | 'testRelease' | 'pullRequest' | 'agentOnly';

export interface ITaskPipeline {
	readonly preset: PipelinePreset;
	readonly ask?: readonly LaneStage[];
}

/**
 * The stage a pipeline preset stops before, or undefined when it runs to the end.
 */
export function pipelineStopsBefore(preset: PipelinePreset): LaneStage | undefined {
	switch (preset) {
		case 'testRelease': return LaneStage.Merge;
		case 'pullRequest': return LaneStage.Review;
		case 'agentOnly': return LaneStage.Commit;
		default: return undefined;
	}
}

export type LaneDependencyStage = LaneStage.PullRequest | LaneStage.Merged | LaneStage.DeployDev;

export const LANE_DEPENDENCY_STAGES: readonly LaneDependencyStage[] = [LaneStage.PullRequest, LaneStage.DeployDev, LaneStage.Merged];

export interface ILaneDependency {
	readonly appKey: string;
	readonly stage?: LaneDependencyStage;
}

export interface ITaskApp {
	readonly appId: string;
	readonly appName: string;
	readonly appKey?: string;
	readonly after?: ILaneDependency;
	readonly dependencyWait?: boolean;
	readonly provider: AgentCliId;
	readonly model?: string;
	readonly extraInstruction?: string;
	readonly branch?: string;
	readonly worktreePath?: string;
	readonly stage: LaneStage;
	readonly status: LaneStatus;
	readonly attempt: number;
	readonly pullRequest?: { readonly number: number; readonly url: string; readonly draft: boolean };
	readonly ci?: { readonly runNumber: number; readonly status: string };
	readonly usage?: { readonly inputTokens: number; readonly outputTokens: number; readonly cacheReadTokens?: number; readonly cacheCreationTokens?: number; readonly requests?: number; readonly costEstimate?: number };
	readonly blockedReason?: string;
	readonly stages?: readonly IStageRecord[];
	readonly briefing?: string;
	readonly contextUpdates?: readonly IProposedContextUpdate[];
	readonly pendingPermission?: IPendingPermission;
	readonly sessionId?: string;
	readonly approvedGates?: readonly LaneStage[];
}

export interface ITask {
	readonly id: string;
	readonly schemaVersion: number;
	readonly title: string;
	readonly description: string;
	readonly organizationId: string;
	readonly projectId: string;
	readonly initiativeId?: string;
	readonly apps: readonly ITaskApp[];
	readonly state: TaskState;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly createdBy: string;
	readonly issue?: { readonly number: number; readonly url: string };
	readonly createIssue?: boolean;
	readonly pipeline?: ITaskPipeline;
	readonly defaultsSnapshot: Partial<ITaskDefaults>;
	readonly archived: boolean;
}

/**
 * The open task that already works on the issue with this url, if any.
 */
export function findTaskForIssue(tasks: readonly ITask[], issueUrl: string): ITask | undefined {
	const wanted = issueUrl.trim().toLowerCase();

	return wanted ? tasks.find(task => task.issue?.url.trim().toLowerCase() === wanted && task.state !== TaskState.Archived && task.state !== TaskState.Done) : undefined;
}

export function deriveTaskState(task: Pick<ITask, 'archived' | 'apps'>): TaskState {
	if (task.archived) {
		return TaskState.Archived;
	}

	const lanes = task.apps;

	if (!lanes.length || lanes.every(lane => lane.status === 'idle' && lane.stage === LaneStage.Draft)) {
		return TaskState.Draft;
	}

	if (lanes.some(lane => lane.status === 'waiting')) {
		return TaskState.Waiting;
	}

	if (lanes.some(lane => lane.status === 'running' || lane.status === 'queued' || (lane.status === 'blocked' && lane.dependencyWait))) {
		return TaskState.Running;
	}

	if (lanes.every(lane => lane.stage === LaneStage.Merged)) {
		return TaskState.Done;
	}

	if (lanes.every(lane => lane.stage === LaneStage.Merged || (lane.stage === LaneStage.Review && lane.status !== 'failed'))) {
		return TaskState.ReadyForReview;
	}

	if (lanes.some(lane => lane.status === 'blocked' || lane.status === 'stopped')) {
		return TaskState.Blocked;
	}

	if (lanes.some(lane => lane.status === 'failed')) {
		return TaskState.Failed;
	}

	return TaskState.Running;
}

/**
 * The key a lane is referenced by in a dependency.
 */
export function laneKeyOf(lane: Pick<ITaskApp, 'appId' | 'appKey'>): string {
	return lane.appKey ?? lane.appId;
}

function stageRank(stage: LaneStage): number {
	return stage === LaneStage.Merged ? LANE_STAGES.length : LANE_STAGES.indexOf(stage);
}

export function dependencyStageLabel(stage: LaneDependencyStage): string {
	switch (stage) {
		case LaneStage.PullRequest: return localize('actionPlatform.dependency.pullRequest', "pull request opened");
		case LaneStage.DeployDev: return localize('actionPlatform.dependency.deployDev', "deployed to dev");
		default: return localize('actionPlatform.dependency.merged', "merged");
	}
}

/**
 * Whether a lane reached the stage another lane waits for.
 */
export function laneReached(lane: ITaskApp, stage: LaneDependencyStage): boolean {
	if (lane.stage === LaneStage.Merged) {
		return true;
	}

	if (stage === LaneStage.Merged) {
		return false;
	}

	const rank = stageRank(lane.stage);
	const target = stageRank(stage);

	return rank > target || (rank === target && lane.status === 'done');
}

export interface ILaneDependencyState {
	readonly state: 'free' | 'satisfied' | 'blocked';
	readonly reason?: string;
	readonly waitingFor?: string;
}

/**
 * Whether a lane may start: its `after` dependency is looked up in its own task first, then in the sibling lanes of the same initiative.
 */
export function laneDependencyState(task: Pick<ITask, 'apps'>, lane: ITaskApp, siblingLanes: readonly ITaskApp[] = []): ILaneDependencyState {
	if (!lane.after) {
		return { state: 'free' };
	}

	const stage = lane.after.stage ?? LaneStage.Merged;
	const dependency = task.apps.find(candidate => candidate !== lane && laneKeyOf(candidate) === lane.after!.appKey) ?? siblingLanes.find(candidate => laneKeyOf(candidate) === lane.after!.appKey);
	const name = dependency?.appName ?? lane.after.appKey;
	const label = dependencyStageLabel(stage);

	if (dependency && laneReached(dependency, stage)) {
		return { state: 'satisfied', reason: localize('actionPlatform.dependency.after', "after {0} {1}", name, label) };
	}

	return {
		state: 'blocked',
		reason: localize('actionPlatform.dependency.after', "after {0} {1}", name, label),
		waitingFor: localize('actionPlatform.dependency.waiting', "Waiting for {0} {1}", name, label),
	};
}

/**
 * Rejects lane dependencies on unknown apps, on stages that cannot be waited for, and cycles. `isExternal` tells whether an app key belongs to another task of the same initiative.
 */
export function validateLaneOrder(apps: readonly Pick<ITaskApp, 'appId' | 'appKey' | 'appName' | 'after'>[], isExternal: (appKey: string) => boolean = () => false): string | undefined {
	const byKey = new Map(apps.map(app => [laneKeyOf(app), app]));

	for (const app of apps) {
		if (!app.after) {
			continue;
		}

		if (app.after.stage && !LANE_DEPENDENCY_STAGES.includes(app.after.stage)) {
			return localize('actionPlatform.dependency.badStage', "{0} cannot wait for the {1} stage.", app.appName, app.after.stage);
		}

		if (!byKey.has(app.after.appKey) && !isExternal(app.after.appKey)) {
			return localize('actionPlatform.dependency.unknown', "{0} waits for {1}, which is not part of this task or its initiative.", app.appName, app.after.appKey);
		}
	}

	for (const app of apps) {
		const seen = new Set<string>([laneKeyOf(app)]);
		let next = app.after ? byKey.get(app.after.appKey) : undefined;

		while (next) {
			if (seen.has(laneKeyOf(next))) {
				return localize('actionPlatform.dependency.cycle', "The order of {0} forms a cycle.", app.appName);
			}

			seen.add(laneKeyOf(next));
			next = next.after ? byKey.get(next.after.appKey) : undefined;
		}
	}

	return undefined;
}

/**
 * The lanes of other tasks of the same initiative.
 */
export function initiativeSiblingLanes(task: Pick<ITask, 'id' | 'initiativeId'>, tasks: readonly ITask[]): ITaskApp[] {
	return task.initiativeId ? tasks.filter(other => other.id !== task.id && other.initiativeId === task.initiativeId && !other.archived).flatMap(other => other.apps) : [];
}

/**
 * Lanes waiting on a dependency that is now satisfied.
 */
export function lanesReadyToStart(tasks: readonly ITask[]): { readonly taskId: string; readonly appId: string }[] {
	const ready: { taskId: string; appId: string }[] = [];

	for (const task of tasks) {
		if (task.archived) {
			continue;
		}

		const siblings = initiativeSiblingLanes(task, tasks);

		for (const lane of task.apps) {
			if (lane.status === 'blocked' && lane.dependencyWait && laneDependencyState(task, lane, siblings).state !== 'blocked') {
				ready.push({ taskId: task.id, appId: lane.appId });
			}
		}
	}

	return ready;
}

export function generateTitle(description: string): string {
	const text = description.replace(/\s+/g, ' ').trim();

	if (!text) {
		return '';
	}

	const sentence = (/^(?<first>.+?[.!?])(?:\s|$)/.exec(text)?.groups?.first ?? text).replace(/[.!?]+$/, '');
	const imperative = sentence
		.replace(/^(please\s+|we\s+(need|should|must)\s+to\s+|we\s+(need|should|must)\s+|i\s+want\s+to\s+|i\s+would\s+like\s+to\s+|let'?s\s+)/i, '')
		.replace(/^to\s+/i, '');
	const capitalized = imperative.charAt(0).toUpperCase() + imperative.slice(1);

	if (capitalized.length <= 72) {
		return capitalized;
	}

	const cut = capitalized.slice(0, 72);
	const space = cut.lastIndexOf(' ');

	return (space > 40 ? cut.slice(0, space) : cut).replace(/[,;:\s-]+$/, '');
}

export function nextTaskId(existing: readonly string[]): string {
	const max = existing.reduce((current, id) => {
		const value = /^T-(?<n>\d+)$/.exec(id)?.groups?.n;

		return value ? Math.max(current, Number(value)) : current;
	}, 0);

	return `T-${max + 1}`;
}

export interface IMigrationResult {
	readonly task: ITask | undefined;
	readonly readOnly: boolean;
}

type RawTask = Record<string, unknown>;

const migrations: Record<number, (raw: RawTask) => RawTask> = {
	1: raw => ({
		...raw,
		schemaVersion: 2,
		apps: Array.isArray(raw.apps) ? raw.apps.map(app => ({ status: 'idle', attempt: 0, stage: LaneStage.Draft, ...(app as RawTask) })) : [],
		archived: raw.archived === true || raw.state === TaskState.Archived,
	}),
};

export function migrateTask(input: unknown): IMigrationResult {
	if (!input || typeof input !== 'object') {
		return { task: undefined, readOnly: false };
	}

	let raw = input as RawTask;
	let version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1;

	if (version > TASK_SCHEMA_VERSION) {
		return { task: raw as unknown as ITask, readOnly: true };
	}

	while (version < TASK_SCHEMA_VERSION) {
		raw = migrations[version](raw);
		version = raw.schemaVersion as number;
	}

	if (typeof raw.id !== 'string' || typeof raw.description !== 'string') {
		return { task: undefined, readOnly: false };
	}

	const task = raw as unknown as ITask;

	return { task: { ...task, state: deriveTaskState(task) }, readOnly: false };
}

export interface ITaskQuery {
	readonly filter: TaskFilter;
	readonly search: string;
	readonly showArchived?: boolean;
}

function matchesSearch(task: ITask, search: string): boolean {
	const needle = search.trim().toLowerCase();

	if (!needle) {
		return true;
	}

	return [task.id, task.title, task.description, ...task.apps.map(app => app.appName), task.issue ? `#${task.issue.number}` : '']
		.some(value => value.toLowerCase().includes(needle));
}

export function filterTasks(tasks: readonly ITask[], query: ITaskQuery): ITask[] {
	return tasks.filter(task => (query.showArchived || !task.archived)
		&& (query.filter === 'all' || task.state === query.filter)
		&& matchesSearch(task, query.search));
}

export function filterCounts(tasks: readonly ITask[], search: string): Record<TaskFilter, number> {
	const counts = Object.fromEntries(TASK_FILTERS.map(filter => [filter, 0])) as Record<TaskFilter, number>;

	for (const task of tasks) {
		if (task.archived || !matchesSearch(task, search)) {
			continue;
		}

		counts.all++;

		if ((TASK_FILTERS as readonly string[]).includes(task.state)) {
			counts[task.state as TaskFilter]++;
		}
	}

	return counts;
}

export type TaskSort = 'updated' | 'created' | 'status';

const STATE_ORDER: TaskState[] = [TaskState.Waiting, TaskState.Blocked, TaskState.Failed, TaskState.Running, TaskState.ReadyForReview, TaskState.Draft, TaskState.Done, TaskState.Archived];

export function sortTasks(tasks: readonly ITask[], sort: TaskSort): ITask[] {
	const byNumber = (task: ITask) => Number(/\d+/.exec(task.id)?.[0] ?? 0);

	return [...tasks].sort((a, b) => {
		switch (sort) {
			case 'created':
				return b.createdAt - a.createdAt || byNumber(b) - byNumber(a);
			case 'status':
				return STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || b.updatedAt - a.updatedAt;
			default:
				return b.updatedAt - a.updatedAt || byNumber(b) - byNumber(a);
		}
	});
}

export type TaskGroupBy = 'none' | 'status' | 'app' | 'agent';

export interface ITaskGroup {
	readonly key: string;
	readonly tasks: readonly ITask[];
}

export function groupTasks(tasks: readonly ITask[], groupBy: TaskGroupBy): ITaskGroup[] {
	if (groupBy === 'none') {
		return [{ key: '', tasks }];
	}

	const groups = new Map<string, ITask[]>();
	const keysOf = (task: ITask): string[] => {
		switch (groupBy) {
			case 'status':
				return [task.state];
			case 'app':
				return task.apps.length ? [...new Set(task.apps.map(app => app.appName))] : [''];
			default:
				return task.apps.length ? [...new Set(task.apps.map(app => app.provider))] : [''];
		}
	};

	for (const task of tasks) {
		for (const key of keysOf(task)) {
			groups.set(key, [...(groups.get(key) ?? []), task]);
		}
	}

	const keys = [...groups.keys()];

	if (groupBy === 'status') {
		keys.sort((a, b) => STATE_ORDER.indexOf(a as TaskState) - STATE_ORDER.indexOf(b as TaskState));
	} else {
		keys.sort((a, b) => a.localeCompare(b));
	}

	return keys.map(key => ({ key, tasks: groups.get(key)! }));
}

export const enum TaskAction {
	Open = 'open',
	Send = 'send',
	Stop = 'stop',
	Retry = 'retry',
	Archive = 'archive',
}

export function canRunAction(action: TaskAction, state: TaskState, readOnly = false): boolean {
	if (readOnly) {
		return action === TaskAction.Open;
	}

	switch (action) {
		case TaskAction.Open:
			return true;
		case TaskAction.Send:
			return state === TaskState.Draft;
		case TaskAction.Stop:
			return state === TaskState.Running || state === TaskState.Waiting;
		case TaskAction.Retry:
			return state === TaskState.Blocked || state === TaskState.Failed;
		case TaskAction.Archive:
			return state !== TaskState.Archived && state !== TaskState.Running && state !== TaskState.Waiting;
	}
}

export function bulkTargets(tasks: readonly ITask[], action: TaskAction): ITask[] {
	return tasks.filter(task => canRunAction(action, task.state));
}

export interface IReadyToSend {
	readonly issues: number;
	readonly worktrees: number;
	readonly branches: number;
	readonly agents: number;
}

export function readyToSend(task: Pick<ITask, 'apps' | 'issue' | 'createIssue'>): IReadyToSend {
	const count = task.apps.length;

	return { issues: task.issue || task.createIssue === false ? 0 : 1, worktrees: count, branches: count, agents: count };
}

export function laneUsage(task: ITask): { inputTokens: number; outputTokens: number } {
	return task.apps.reduce((total, app) => ({
		inputTokens: total.inputTokens + (app.usage?.inputTokens ?? 0),
		outputTokens: total.outputTokens + (app.usage?.outputTokens ?? 0),
	}), { inputTokens: 0, outputTokens: 0 });
}

export function draftLane(app: { appId: string; appName: string; appKey?: string }, provider: AgentCliId, model?: string): ITaskApp {
	return { appId: app.appId, appName: app.appName, appKey: app.appKey, provider, model, stage: LaneStage.Draft, status: 'idle', attempt: 0 };
}

export const QUICK_FILTERS = ['all', 'running', 'needsYou', 'done'] as const;

export type TaskQuickFilter = typeof QUICK_FILTERS[number];

/**
 * States shown by a quick filter chip of the Tasks list; `all` shows every unarchived task.
 */
export function quickFilterStates(filter: TaskQuickFilter): readonly TaskState[] | undefined {
	switch (filter) {
		case 'all':
			return undefined;
		case 'running':
			return [TaskState.Running];
		case 'needsYou':
			return [TaskState.Waiting, TaskState.Blocked, TaskState.Failed, TaskState.Draft];
		case 'done':
			return [TaskState.ReadyForReview, TaskState.Done];
	}
}

/**
 * Slice of a list for a zero-based page, with the page clamped to the available pages.
 */
export function pageOf<T>(items: readonly T[], page: number, size: number): { readonly items: readonly T[]; readonly page: number; readonly pages: number } {
	const pages = Math.max(1, Math.ceil(items.length / size));
	const current = Math.min(Math.max(0, page), pages - 1);

	return { items: items.slice(current * size, current * size + size), page: current, pages };
}

export const ACTION_PLATFORM_NEW_TASK_COMMAND = 'actionPlatform.newTask';
