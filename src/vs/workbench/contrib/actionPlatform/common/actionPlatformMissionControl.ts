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

	if (!output && stage === LaneStage.Push && lane.pullRequest) {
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
	readonly cost: number;
}

export function laneBucket(lane: Pick<ITaskApp, 'stage' | 'status'>): keyof Pick<IMissionCounters, 'running' | 'waiting' | 'review' | 'blocked' | 'failed'> | undefined {
	if (lane.status === 'waiting') {
		return 'waiting';
	}

	if (lane.status === 'running' || lane.status === 'queued') {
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
	const counters = { running: 0, waiting: 0, review: 0, blocked: 0, failed: 0, worktrees: 0, inputTokens: 0, outputTokens: 0, cost: 0 };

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
export function canRunLaneAction(action: LaneAction, lane: Pick<ITaskApp, 'stage' | 'status' | 'worktreePath' | 'pullRequest' | 'pendingPermission'>, context: ILaneContext): boolean {
	if (context.readOnly && action !== LaneAction.OpenWorktree && action !== LaneAction.ReviewDiff) {
		return false;
	}

	const active = lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting';

	switch (action) {
		case LaneAction.OpenWorktree:
		case LaneAction.ReviewDiff:
			return !!lane.worktreePath;
		case LaneAction.Retry:
			return lane.status === 'blocked' || lane.status === 'failed' || lane.status === 'stopped';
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
			return lane.stage === LaneStage.Review && lane.status !== 'failed' && !!lane.pullRequest && context.canWrite;
		case LaneAction.RequestChanges:
			return lane.stage === LaneStage.Review && !active;
	}
}

export type LiveFilter = 'all' | 'messages' | 'tools' | 'commands' | 'tests';

export const LIVE_FILTERS: readonly LiveFilter[] = ['all', 'messages', 'tools', 'commands', 'tests'];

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
