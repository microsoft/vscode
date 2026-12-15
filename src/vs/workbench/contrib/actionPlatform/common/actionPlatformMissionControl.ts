/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStageRecord, ITask, ITaskApp, LANE_STAGES, LaneStage, LaneStatus } from './actionPlatformTasks.js';

export type StageState = 'pending' | 'running' | 'done' | 'failed' | 'blocked';

export interface IStageView {
	readonly stage: LaneStage;
	readonly state: StageState;
	readonly at?: number;
}

/**
 * State of one stage of a lane, from its stage records and its current stage.
 */
export function laneStageState(lane: ITaskApp, stage: LaneStage): IStageView {
	const record = lastRecord(lane, stage);
	const current = LANE_STAGES.indexOf(lane.stage);
	const index = LANE_STAGES.indexOf(stage);
	const at = record?.finishedAt ?? record?.startedAt;

	if (lane.stage === LaneStage.Merged || (current > index && lane.stage !== LaneStage.Draft)) {
		return { stage, state: 'done', at };
	}

	if (lane.stage !== stage) {
		return { stage, state: 'pending', at };
	}

	if (stage === LaneStage.Review) {
		return { stage, state: lane.status === 'failed' ? 'failed' : 'done', at };
	}

	switch (lane.status) {
		case 'running':
		case 'queued':
		case 'waiting':
			return { stage, state: 'running', at };
		case 'failed':
			return { stage, state: 'failed', at };
		case 'blocked':
		case 'stopped':
			return { stage, state: 'blocked', at };
		default:
			return { stage, state: record?.status === 'done' ? 'done' : 'pending', at };
	}
}

/**
 * Task-level stage across every lane: failed or blocked wins, then running, then done when all lanes are done.
 */
export function taskStageState(task: Pick<ITask, 'apps'>, stage: LaneStage): IStageView {
	const views = task.apps.map(lane => laneStageState(lane, stage));
	const at = views.reduce<number | undefined>((latest, view) => view.at !== undefined && (latest === undefined || view.at > latest) ? view.at : latest, undefined);

	for (const state of ['failed', 'blocked', 'running'] as const) {
		if (views.some(view => view.state === state)) {
			return { stage, state, at };
		}
	}

	return { stage, state: views.length && views.every(view => view.state === 'done') ? 'done' : 'pending', at };
}

function lastRecord(lane: ITaskApp, stage: LaneStage): IStageRecord | undefined {
	const stages = lane.stages ?? [];

	for (let i = stages.length - 1; i >= 0; i--) {
		if (stages[i].stage === stage) {
			return stages[i];
		}
	}

	return undefined;
}

export interface IStageInspection {
	readonly stage: LaneStage;
	readonly status?: IStageRecord['status'];
	readonly input?: string;
	readonly output?: string;
	readonly error?: string;
	readonly startedAt?: number;
	readonly finishedAt?: number;
}

/**
 * What was sent to a stage and what came back, for the stage inspector.
 */
export function inspectStage(lane: ITaskApp, stage: LaneStage): IStageInspection {
	const record = lastRecord(lane, stage);
	const input = record?.input ?? (stage === LaneStage.Agent ? lane.briefing : undefined);
	let output = record?.output;

	if (!output && stage === LaneStage.PullRequest && lane.pullRequest) {
		output = lane.pullRequest.url;
	}

	if (!output && stage === LaneStage.Ci && lane.ci) {
		output = `#${lane.ci.runNumber} ${lane.ci.status}`;
	}

	return {
		stage,
		status: record?.status,
		input,
		output,
		error: record?.error ? `${record.error.kind}: ${record.error.message}` : undefined,
		startedAt: record?.startedAt,
		finishedAt: record?.finishedAt,
	};
}

export interface IRetryInfo {
	readonly attempt: number;
	readonly max: number;
}

export function retryInfo(lane: Pick<ITaskApp, 'attempt'>, max: number): IRetryInfo | undefined {
	return lane.attempt > 0 && max > 0 ? { attempt: Math.min(lane.attempt, max), max } : undefined;
}

export interface IMissionCounters {
	readonly running: number;
	readonly waiting: number;
	readonly review: number;
	readonly blocked: number;
	readonly failed: number;
	readonly worktrees: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheReadTokens: number;
	readonly cacheCreationTokens: number;
	readonly requests: number;
	readonly cost: number;
}

export function laneBucket(lane: Pick<ITaskApp, 'stage' | 'status' | 'dependencyWait'>): keyof Pick<IMissionCounters, 'running' | 'waiting' | 'review' | 'blocked' | 'failed'> | undefined {
	if (lane.status === 'waiting') {
		return 'waiting';
	}

	if (lane.status === 'running' || lane.status === 'queued' || (lane.status === 'blocked' && lane.dependencyWait)) {
		return 'running';
	}

	if (lane.stage === LaneStage.Review && lane.status !== 'failed') {
		return 'review';
	}

	if (lane.status === 'blocked' || lane.status === 'stopped') {
		return 'blocked';
	}

	return lane.status === 'failed' ? 'failed' : undefined;
}

/**
 * Lane counters and usage over every unarchived task.
 */
export function missionCounters(tasks: readonly ITask[]): IMissionCounters {
	const counters = { running: 0, waiting: 0, review: 0, blocked: 0, failed: 0, worktrees: 0,inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, requests: 0, cost: 0 };

	for (const task of tasks) {
		if (task.archived) {
			continue;
		}

		for (const lane of task.apps) {
			const bucket = laneBucket(lane);

			if (bucket) {
				counters[bucket]++;
			}

			if (lane.worktreePath) {
				counters.worktrees++;
			}

			counters.inputTokens += lane.usage?.inputTokens ?? 0;
			counters.outputTokens += lane.usage?.outputTokens ?? 0;
			counters.cacheReadTokens += lane.usage?.cacheReadTokens ?? 0;
			counters.cacheCreationTokens += lane.usage?.cacheCreationTokens ?? 0;
			counters.requests += lane.usage?.requests ?? 0;
			counters.cost += lane.usage?.costEstimate ?? 0;
		}
	}

	return counters;
}

export const enum LaneAction {
	OpenWorktree = 'openWorktree',
	Retry = 'retry',
	SendInstruction = 'sendInstruction',
	Pause = 'pause',
	Resume = 'resume',
	Stop = 'stop',
	Permission = 'permission',
	ReviewDiff = 'reviewDiff',
	Merge = 'merge',
	RequestChanges = 'requestChanges',
}

export interface ILaneContext {
	readonly agentRunning: boolean;
	readonly paused: boolean;
	readonly canWrite: boolean;
	readonly readOnly: boolean;
}

/**
 * Whether a lane action is available for the lane state and the token scope.
 */
export function canRunLaneAction(action: LaneAction, lane: Pick<ITaskApp, 'stage' | 'status' | 'worktreePath' | 'pullRequest' | 'pendingPermission' | 'dependencyWait'>, context: ILaneContext): boolean {
	if (context.readOnly && action !== LaneAction.OpenWorktree && action !== LaneAction.ReviewDiff) {
		return false;
	}

	const active = lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting';

	switch (action) {
		case LaneAction.OpenWorktree:
		case LaneAction.ReviewDiff:
			return !!lane.worktreePath;
		case LaneAction.Retry:
			return (lane.status === 'blocked' && !lane.dependencyWait) || lane.status === 'failed' || lane.status === 'stopped';
		case LaneAction.SendInstruction:
			return context.agentRunning && !context.paused;
		case LaneAction.Pause:
			return context.agentRunning && !context.paused;
		case LaneAction.Resume:
			return context.agentRunning && context.paused;
		case LaneAction.Stop:
			return active;
		case LaneAction.Permission:
			return !!lane.pendingPermission;
		case LaneAction.Merge:
			return lane.stage === LaneStage.Review && lane.status !== 'failed';
		case LaneAction.RequestChanges:
			return lane.stage === LaneStage.Review && !active;
	}
}

export type LiveFilter = 'all' | 'messages' | 'tools' | 'commands' | 'tests' | 'errors';

export const LIVE_FILTERS: readonly LiveFilter[] = ['all', 'messages', 'tools', 'commands', 'tests', 'errors'];

const ERROR_TEXT = /\b(error|errors|failed|failure|exception|fatal|denied|refused)\b/i;

const TEST_COMMAND = /\b(test|tests|jest|vitest|mocha|pytest|go test|cargo test)\b/;

/**
 * Live tab filter of an agent event kind; command events that run tests count as tests.
 */
export function matchesLiveFilter(filter: LiveFilter, kind: string, text: string): boolean {
	switch (filter) {
		case 'all':
			return true;
		case 'messages':
			return kind === 'message' || kind === 'result' || kind === 'input';
		case 'tools':
			return kind === 'toolCall' || kind === 'toolResult' || kind === 'fileEdit' || kind === 'permission';
		case 'commands':
			return kind === 'command';
		case 'tests':
			return (kind === 'command' && TEST_COMMAND.test(text)) || kind === 'tests';
		case 'errors':
			return kind === 'error' || kind === 'warning' || ((kind === 'command' || kind === 'toolResult') && ERROR_TEXT.test(text));
	}
}

export interface IDiffFile {
	readonly path: string;
	readonly added: number;
	readonly removed: number;
}

/**
 * Parses `git diff --stat` output into files with an estimate of added and removed lines.
 */
export function parseDiffStat(output: string): IDiffFile[] {
	const files: IDiffFile[] = [];

	for (const line of output.split('\n')) {
		const match = /^\s*(?<path>.+?)\s+\|\s+(?<count>\d+|Bin)\s*(?<marks>[+-]*)\s*$/.exec(line);

		if (!match?.groups) {
			continue;
		}

		const count = Number(match.groups.count) || 0;
		const marks = match.groups.marks;
		const plus = marks.split('').filter(mark => mark === '+').length;
		const added = marks.length ? Math.round(count * plus / marks.length) : 0;

		files.push({ path: renamedPath(match.groups.path.trim()), added, removed: count - added });
	}

	return files;
}

function renamedPath(path: string): string {
	const braces = /^(?<head>.*)\{(?<from>.*) => (?<to>.*)\}(?<tail>.*)$/.exec(path);

	if (braces?.groups) {
		return `${braces.groups.head}${braces.groups.to}${braces.groups.tail}`.replace(/\/\//g, '/');
	}

	const arrow = path.indexOf(' => ');

	return arrow >= 0 ? path.slice(arrow + 4) : path;
}

export function laneStatusOrder(status: LaneStatus): number {
	return ['waiting', 'failed', 'blocked', 'running', 'queued', 'stopped', 'done', 'idle'].indexOf(status);
}

export type StepState = 'done' | 'running' | 'failed' | 'blocked' | 'waiting' | 'pending' | 'skipped' | 'partial';

export interface IStepView {
	readonly stage: LaneStage;
	readonly state: StepState;
	readonly at?: number;
	readonly duration?: number;
}

/**
 * Pipeline step of one lane, from its stage records only: a stage the lane moved past without a record is skipped, never done.
 */
export function laneStepState(lane: ITaskApp, stage: LaneStage): IStepView {
	const record = lastRecord(lane, stage);
	const at = record?.finishedAt ?? record?.startedAt;
	const duration = record?.finishedAt !== undefined ? record.finishedAt - record.startedAt : undefined;
	const view = (state: StepState): IStepView => ({ stage, state, at, duration });

	if (stage === LaneStage.Review) {
		if (lane.stage === LaneStage.Merged) {
			return view('done');
		}

		if (lane.stage !== LaneStage.Review) {
			return view('pending');
		}

		return view(lane.status === 'failed' ? 'failed' : lane.status === 'blocked' || lane.status === 'stopped' ? 'blocked' : lane.status === 'running' || lane.status === 'queued' ? 'running' : 'waiting');
	}

	const current = LANE_STAGES.indexOf(lane.stage);
	const index = LANE_STAGES.indexOf(stage);

	if (lane.stage === stage) {
		switch (lane.status) {
			case 'running':
			case 'queued':
				return view('running');
			case 'waiting':
				return view('waiting');
			case 'failed':
				return view('failed');
			case 'blocked':
			case 'stopped':
				return view('blocked');
		}

		return view(record?.status === 'done' ? 'done' : record?.status === 'failed' ? 'failed' : 'pending');
	}

	if (lane.stage === LaneStage.Merged || (lane.stage !== LaneStage.Draft && current > index)) {
		return view(record?.status === 'done' ? 'done' : record?.status === 'failed' ? 'failed' : 'skipped');
	}

	return view('pending');
}

export interface IAggregateStep extends IStepView {
	readonly done: number;
	readonly total: number;
	readonly mixed: boolean;
}

/**
 * Pipeline step across lanes: failed, blocked, running and waiting win in that order; done only when every lane completed it.
 */
export function aggregateStep(lanes: readonly ITaskApp[], stage: LaneStage): IAggregateStep {
	const views = lanes.map(lane => laneStepState(lane, stage));
	const has = (state: StepState) => views.some(view => view.state === state);
	const done = views.filter(view => view.state === 'done').length;
	const settled = views.filter(view => view.state === 'done' || view.state === 'skipped').length;
	const at = views.reduce<number | undefined>((latest, view) => view.at !== undefined && (latest === undefined || view.at > latest) ? view.at : latest, undefined);
	const duration = views.reduce<number | undefined>((longest, view) => view.duration !== undefined && (longest === undefined || view.duration > longest) ? view.duration : longest, undefined);
	const mixed = views.some(view => view.state !== views[0].state);
	let state: StepState = 'pending';

	for (const candidate of ['failed', 'blocked', 'running', 'waiting'] as const) {
		if (has(candidate)) {
			state = candidate;
			break;
		}
	}

	if (state === 'pending' && views.length) {
		state = done && settled === views.length ? 'done' : settled === views.length ? 'skipped' : done ? 'partial' : 'pending';
	}

	return { stage, state, at, duration, done, total: views.length, mixed };
}

export interface ILaneRound {
	readonly lane: ITaskApp;
	readonly from?: { readonly stage: LaneStage; readonly failed: boolean };
	readonly to?: LaneStage;
}

/**
 * Splits a lane into rounds. Every time the pipeline goes back to an earlier stage, a new round starts, so the earlier steps keep the state they had and are never reset.
 */
export function laneRounds(lane: ITaskApp): readonly ILaneRound[] {
	const groups: IStageRecord[][] = [];
	let last = -1;

	for (const record of lane.stages ?? []) {
		const index = LANE_STAGES.indexOf(record.stage);

		if (index < 0) {
			continue;
		}

		if (!groups.length || index < last) {
			groups.push([]);
		}

		groups[groups.length - 1].push(record);
		last = index;
	}

	if (groups.length < 2) {
		return [{ lane }];
	}

	return groups.map((own, index) => {
		const records = carryCompleted(groups, index, own);

		if (index === groups.length - 1) {
			return { lane: { ...lane, stages: records }, ...roundOrigin(groups, index) };
		}

		const tail = own[own.length - 1];
		const closed: ITaskApp = tail.stage === LaneStage.Review
			? { ...lane, stage: LaneStage.Merged, status: 'done', stages: records }
			: { ...lane, stage: tail.stage, status: tail.status === 'failed' ? 'failed' : 'done', stages: records };

		return { lane: closed, ...roundOrigin(groups, index) };
	});
}

function carryCompleted(groups: readonly (readonly IStageRecord[])[], index: number, own: readonly IStageRecord[]): IStageRecord[] {
	if (index === 0) {
		return [...own];
	}

	const carried: IStageRecord[] = [];

	for (const stage of LANE_STAGES) {
		if (own.some(record => record.stage === stage)) {
			continue;
		}

		const earlier = groups.slice(0, index).flat().filter(record => record.stage === stage && record.status === 'done').pop();

		if (earlier) {
			carried.push(earlier);
		}
	}

	return [...carried, ...own].sort((left, right) => LANE_STAGES.indexOf(left.stage) - LANE_STAGES.indexOf(right.stage));
}

function roundOrigin(groups: readonly (readonly IStageRecord[])[], index: number): Pick<ILaneRound, 'from' | 'to'> {
	if (index === 0) {
		return {};
	}

	const previous = groups[index - 1];
	const tail = previous[previous.length - 1];

	return { from: { stage: tail.stage, failed: tail.status === 'failed' }, to: groups[index][0].stage };
}

export interface ITaskRound {
	readonly apps: readonly ITaskApp[];
	readonly from?: { readonly stage: LaneStage; readonly failed: boolean };
	readonly to?: LaneStage;
}

/**
 * Rounds of a task across its lanes; a task that never went back has exactly one round with its own lanes.
 */
export function taskRounds(task: Pick<ITask, 'apps'>): readonly ITaskRound[] {
	const perLane = task.apps.map(lane => laneRounds(lane));
	const count = Math.max(1, ...perLane.map(rounds => rounds.length));

	return Array.from({ length: count }, (_, index) => {
		const entries = perLane.map(rounds => rounds[index]).filter((entry): entry is ILaneRound => !!entry);

		return { apps: entries.map(entry => entry.lane), from: entries.find(entry => entry.from)?.from, to: entries.find(entry => entry.to)?.to };
	});
}

export type MetricKey = 'running' | 'waiting' | 'review' | 'blocked' | 'failed';

/**
 * Lanes shown in the per-app list for a metric filter and a pipeline step filter.
 */
export function filterLanes(lanes: readonly ITaskApp[], metric: MetricKey | undefined, stage: LaneStage | undefined): ITaskApp[] {
	return lanes.filter(lane => (!metric || laneBucket(lane) === metric) && (!stage || !['pending', 'skipped'].includes(laneStepState(lane, stage).state)));
}

export type ErrorCode = 'branchNotFound' | 'repositoryNotFound' | 'appNotCloned' | 'authentication' | 'permission' | 'testsFailed' | 'mergeConflict' | 'stopped' | 'unknown';

export interface IErrorClassification {
	readonly code: ErrorCode;
	readonly ref?: string;
}

/**
 * Cause of a lane error, only when its message or kind identifies it reliably.
 */
export function classifyError(message: string, kind?: string): IErrorClassification {
	const ref = /couldn't find remote ref (?:refs\/heads\/)?(?<ref>[^\s'"]+)/i.exec(message) ?? /remote branch '?(?<ref>[^\s']+)'? not found/i.exec(message) ?? /invalid reference: (?<ref>\S+)/i.exec(message);

	if (ref?.groups) {
		return { code: 'branchNotFound', ref: ref.groups.ref };
	}

	if (/repository '?[^']*'? not found|ERROR: Repository not found/i.test(message)) {
		return { code: 'repositoryNotFound' };
	}

	if (/is not cloned in (?:the|this) workspace/i.test(message)) {
		return { code: 'appNotCloned' };
	}

	if (/authentication failed|could not read username|bad credentials|invalid username or password|\b401\b|permission denied \(publickey\)/i.test(message) || kind === 'auth') {
		return { code: 'authentication' };
	}

	if (/needs write scope|insufficient scope|\b403\b|permission to .+ denied/i.test(message) || kind === 'scope') {
		return { code: 'permission' };
	}

	if (/CONFLICT \(|merge conflict|automatic merge failed/i.test(message) || kind === 'conflict') {
		return { code: 'mergeConflict' };
	}

	if (kind === 'tests') {
		return { code: 'testsFailed' };
	}

	if (kind === 'user' && /^stopped$/i.test(message.trim())) {
		return { code: 'stopped' };
	}

	return { code: 'unknown' };
}

const SECRETS: readonly RegExp[] = [
	/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}\b/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
	/\bsk-[A-Za-z0-9_-]{16,}\b/g,
	/\bxox[abpr]-[A-Za-z0-9-]{10,}\b/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
];

/**
 * Masks obvious credentials in a message before it is shown or copied.
 */
export function redactSecrets(text: string): string {
	let result = text.replace(/(?<scheme>[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, '$<scheme>***@');

	result = result.replace(/\b(?<name>bearer|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$<name> ***');
	result = result.replace(/\b(?<name>password|passwd|secret|token|api[_-]?key|access[_-]?token|auth[_-]?token)(?<sep>\s*[=:]\s*)[^\s'"&]+/gi, '$<name>$<sep>***');

	for (const pattern of SECRETS) {
		result = result.replace(pattern, '***');
	}

	return result;
}

export interface ILaneError {
	readonly stage: LaneStage;
	readonly kind?: string;
	readonly message: string;
}

/**
 * Error of a failed or blocked lane: the failed stage record, else the blocked reason.
 */
export function laneError(lane: ITaskApp): ILaneError | undefined {
	if ((lane.status !== 'failed' && lane.status !== 'blocked' && lane.status !== 'stopped') || (lane.status === 'blocked' && lane.dependencyWait)) {
		return undefined;
	}

	const stages = lane.stages ?? [];
	const last = stages[stages.length - 1];

	if (last?.status === 'failed' && last.error) {
		return { stage: last.stage, kind: last.error.kind, message: last.error.message };
	}

	return lane.blockedReason ? { stage: lane.stage, message: lane.blockedReason } : undefined;
}

/**
 * Whether the live log is close enough to its end to keep following new lines.
 */
export function isNearBottom(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
	return scrollHeight - scrollTop - clientHeight <= 24;
}

/**
 * Token count in a compact form: 950, 12.3k, 7.05M.
 */
export function compactTokens(value: number): string {
	if (value >= 1_000_000) {
		return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2).replace(/\.?0+$/, '')}M`;
	}

	if (value >= 1000) {
		return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k`;
	}

	return String(value);
}

/**
 * Shortens a long path in the middle and keeps its last segments, which are the ones that tell worktrees apart.
 */
export function shortenPath(path: string, maxLength: number): string {
	if (path.length <= maxLength) {
		return path;
	}

	const segments = path.split('/').filter(Boolean);
	let tail = '';

	for (let i = segments.length - 1; i >= 0; i--) {
		const next = `/${segments[i]}${tail}`;

		if (next.length + 1 > maxLength && tail) {
			break;
		}

		tail = next;
	}

	return tail.length + 1 > maxLength ? `…${tail.slice(-(maxLength - 1))}` : `…${tail}`;
}

export interface ISplitMessage {
	readonly text: string;
	readonly updates: readonly string[];
}

const CONTEXT_UPDATES_BLOCK = /```context-updates[^\n]*\n(?<body>[\s\S]*?)```/g;

/**
 * Separates the internal context-updates blocks from the text of an agent message, so they can be shown collapsed.
 */
export function splitContextUpdates(text: string): ISplitMessage {
	const updates: string[] = [];
	const rest = text.replace(CONTEXT_UPDATES_BLOCK, (_match, body: string) => {
		updates.push(body.trim());

		return '';
	});

	return { text: rest.replace(/\n{3,}/g, '\n\n').trim(), updates };
}
