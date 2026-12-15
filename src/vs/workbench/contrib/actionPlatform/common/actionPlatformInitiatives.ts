/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILaneDependency, ITask, ITaskApp, LANE_STAGES, LaneDependencyStage, laneDependencyState, laneKeyOf, LaneStage } from './actionPlatformTasks.js';

export interface IInitiativeNote {
	readonly id: string;
	readonly title: string;
	readonly body: string;
}

export interface IInitiativeFile {
	readonly appKey: string;
	readonly path: string;
}

/**
 * A goal that groups several tasks across several applications.
 */
export interface IInitiative {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly organizationId: string;
	readonly projectId: string;
	readonly contextNotes: readonly IInitiativeNote[];
	readonly contextFiles: readonly IInitiativeFile[];
	readonly branchPrefix?: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly archived: boolean;
}

export function nextInitiativeId(existing: readonly string[]): string {
	const max = existing.reduce((current, id) => {
		const value = /^I-(?<n>\d+)$/.exec(id)?.groups?.n;

		return value ? Math.max(current, Number(value)) : current;
	}, 0);

	return `I-${max + 1}`;
}

function activeLanes(tasks: readonly ITask[]) {
	return tasks.filter(task => !task.archived).flatMap(task => task.apps);
}

/**
 * Share of lanes merged, from 0 to 100.
 */
export function initiativeProgress(tasks: readonly ITask[]): number {
	const lanes = activeLanes(tasks);

	if (!lanes.length) {
		return 0;
	}

	return Math.round(lanes.filter(lane => lane.stage === LaneStage.Merged).length / lanes.length * 100);
}

export interface IInitiativeCounts {
	readonly apps: number;
	readonly merged: number;
	readonly running: number;
	readonly blocked: number;
}

export function initiativeCounts(tasks: readonly ITask[]): IInitiativeCounts {
	const lanes = activeLanes(tasks);
	const waiting = (status: string, dependencyWait: boolean | undefined) => status === 'running' || status === 'queued' || status === 'waiting' || (status === 'blocked' && !!dependencyWait);

	return {
		apps: new Set(lanes.map(lane => lane.appKey ?? lane.appId)).size,
		merged: lanes.filter(lane => lane.stage === LaneStage.Merged).length,
		running: lanes.filter(lane => lane.stage !== LaneStage.Merged && waiting(lane.status, lane.dependencyWait)).length,
		blocked: lanes.filter(lane => lane.stage !== LaneStage.Merged && ((lane.status === 'blocked' && !lane.dependencyWait) || lane.status === 'failed' || lane.status === 'stopped')).length,
	};
}

export interface IInitiativeGroups {
	readonly initiatives: readonly { readonly initiative: IInitiative; readonly tasks: readonly ITask[] }[];
	readonly standalone: readonly ITask[];
}

export function groupTasksByInitiative(tasks: readonly ITask[], initiatives: readonly IInitiative[]): IInitiativeGroups {
	const known = new Set(initiatives.map(initiative => initiative.id));

	return {
		initiatives: initiatives.map(initiative => ({ initiative, tasks: tasks.filter(task => task.initiativeId === initiative.id) })),
		standalone: tasks.filter(task => !task.initiativeId || !known.has(task.initiativeId)),
	};
}

/**
 * Briefing markdown shared by every task of an initiative: notes, files to read first and the other tasks.
 */
export function initiativeBriefingSection(initiative: IInitiative, siblingTasks: readonly ITask[], currentTaskId: string): string {
	const lines = [`# Initiative: ${initiative.name}`, '', 'This task is one part of a larger goal shared with other tasks and repositories.'];

	if (initiative.description.trim()) {
		lines.push('', initiative.description.trim());
	}

	if (initiative.contextNotes.length) {
		lines.push('', '## Shared notes');

		for (const note of initiative.contextNotes) {
			lines.push('', `### ${note.title}`, '', note.body.trim());
		}
	}

	if (initiative.contextFiles.length) {
		lines.push('', '## Read these files first', '');
		lines.push(...initiative.contextFiles.map(file => `- ${file.appKey}: \`${file.path}\``));
	}

	const others = siblingTasks.filter(task => task.id !== currentTaskId && !task.archived);

	if (others.length) {
		lines.push('', '## Other tasks of this initiative (read-only)', '', 'Do not change their repositories; read them when you need their contracts.', '');
		lines.push(...others.map(task => `- ${task.id} ${task.title} (${task.apps.map(lane => `${lane.appName}: ${lane.stage}`).join(', ') || 'no apps'}; ${task.state})`));
	}

	return lines.join('\n') + '\n';
}

/**
 * Turns free text into a branch prefix such as `billing-v2`, keeping `/` between segments.
 */
export function slugifyBranchPrefix(text: string): string {
	return text
		.split('/')
		.map(segment => segment.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))
		.filter(Boolean)
		.join('/')
		.slice(0, 40)
		.replace(/[-/]+$/, '');
}

export type LaneViewState = 'merged' | 'running' | 'waiting' | 'blocked' | 'failed';

/**
 * How a lane shows in initiative views: a lane waiting on a dependency is blocked, not failed.
 */
export function laneViewState(lane: ITaskApp): LaneViewState {
	if (lane.stage === LaneStage.Merged) {
		return 'merged';
	}

	switch (lane.status) {
		case 'running':
		case 'queued': return 'running';
		case 'waiting':
		case 'done': return 'waiting';
		case 'failed':
		case 'stopped': return 'failed';
		case 'blocked': return lane.dependencyWait ? 'blocked' : 'failed';
		default: return 'blocked';
	}
}

export interface ILaneSegments {
	readonly total: number;
	readonly done: number;
	readonly active: number;
}

/**
 * Segments of the stage bar of a lane: how many stages are done and which one is in progress, or -1.
 */
export function laneStageSegments(lane: ITaskApp): ILaneSegments {
	const total = LANE_STAGES.length;
	const index = LANE_STAGES.indexOf(lane.stage);

	if (lane.stage === LaneStage.Merged) {
		return { total, done: total, active: -1 };
	}

	if (index < 0 || (lane.status === 'blocked' && lane.dependencyWait)) {
		return { total, done: 0, active: -1 };
	}

	return lane.status === 'done' ? { total, done: index + 1, active: -1 } : { total, done: index, active: index };
}

export interface IInitiativeLaneRow {
	readonly task: ITask;
	readonly lane: ITaskApp;
	readonly after?: { readonly name: string; readonly stage: LaneDependencyStage };
}

function resolveAfter(after: ILaneDependency | undefined, lanes: readonly ITaskApp[]): IInitiativeLaneRow['after'] {
	if (!after) {
		return undefined;
	}

	return { name: lanes.find(candidate => laneKeyOf(candidate) === after.appKey)?.appName ?? after.appKey, stage: after.stage ?? LaneStage.Merged };
}

/**
 * One row per lane of the unarchived tasks of an initiative, in task creation order.
 */
export function initiativeLaneRows(tasks: readonly ITask[]): IInitiativeLaneRow[] {
	const live = tasks.filter(task => !task.archived).sort((a, b) => a.createdAt - b.createdAt);
	const lanes = live.flatMap(task => task.apps);

	return live.flatMap(task => task.apps.map(lane => ({ task, lane, after: resolveAfter(lane.after, lanes) })));
}

export interface IGraphNode {
	readonly id: string;
	readonly task: ITask;
	readonly lane: ITaskApp;
	readonly column: number;
	readonly row: number;
}

export interface IGraphEdge {
	readonly from: IGraphNode;
	readonly to: IGraphNode;
	readonly stage: LaneDependencyStage;
	readonly satisfied: boolean;
}

export interface ILaneGraph {
	readonly nodes: readonly IGraphNode[];
	readonly edges: readonly IGraphEdge[];
}

/**
 * Lanes of an initiative as columns of a dependency graph: a lane sits one column right of the lane it waits for.
 */
export function initiativeLaneGraph(tasks: readonly ITask[]): ILaneGraph {
	const entries = initiativeLaneRows(tasks).map(({ task, lane }) => ({ id: `${task.id}/${lane.appId}`, task, lane }));
	type Entry = typeof entries[number];

	const dependencyOf = (entry: Entry): Entry | undefined => {
		const key = entry.lane.after?.appKey;

		if (!key) {
			return undefined;
		}

		return entries.find(candidate => candidate !== entry && candidate.task === entry.task && laneKeyOf(candidate.lane) === key)
			?? entries.find(candidate => candidate !== entry && laneKeyOf(candidate.lane) === key);
	};
	const depth = (entry: Entry, path: ReadonlySet<string>): number => {
		const dependency = dependencyOf(entry);

		if (!dependency || path.has(dependency.id)) {
			return 0;
		}

		return 1 + depth(dependency, new Set([...path, dependency.id]));
	};
	const rowsInColumn = new Map<number, number>();
	const nodes = entries.map(entry => {
		const column = depth(entry, new Set([entry.id]));
		const row = rowsInColumn.get(column) ?? 0;

		rowsInColumn.set(column, row + 1);

		return { id: entry.id, task: entry.task, lane: entry.lane, column, row };
	});
	const edges: IGraphEdge[] = [];

	for (const [index, entry] of entries.entries()) {
		const dependency = dependencyOf(entry);
		const from = dependency ? nodes[entries.indexOf(dependency)] : undefined;

		if (!from || !entry.lane.after) {
			continue;
		}

		const siblings = entries.filter(candidate => candidate.task !== entry.task).map(candidate => candidate.lane);

		edges.push({ from, to: nodes[index], stage: entry.lane.after.stage ?? LaneStage.Merged, satisfied: laneDependencyState(entry.task, entry.lane, siblings).state === 'satisfied' });
	}

	return { nodes, edges };
}

export interface ILaneRelations {
	readonly waitingOn: readonly IGraphEdge[];
	readonly blocking: readonly IGraphEdge[];
}

/**
 * Dependencies the lanes of a task wait on, and the lanes that wait on them.
 */
export function taskLaneRelations(taskId: string, graph: ILaneGraph): ILaneRelations {
	return {
		waitingOn: graph.edges.filter(edge => edge.to.task.id === taskId),
		blocking: graph.edges.filter(edge => edge.from.task.id === taskId),
	};
}
