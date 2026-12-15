/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { groupTasksByInitiative, IInitiative, initiativeProgress } from './actionPlatformInitiatives.js';
import { ITask, sortTasks, TaskState } from './actionPlatformTasks.js';

export const enum TaskPeriod {
	Today = 'today',
	Yesterday = 'yesterday',
	Week = 'week',
	Month = 'month',
	Older = 'older',
}

export const TASK_PERIODS: readonly TaskPeriod[] = [TaskPeriod.Today, TaskPeriod.Yesterday, TaskPeriod.Week, TaskPeriod.Month, TaskPeriod.Older];

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(time: number): number {
	const date = new Date(time);

	date.setHours(0, 0, 0, 0);

	return date.getTime();
}

/**
 * Period of the sidebar list a timestamp falls in, counted in local calendar days.
 */
export function periodOf(time: number, now: number): TaskPeriod {
	const today = startOfDay(now);

	if (time >= today) {
		return TaskPeriod.Today;
	}

	if (time >= today - DAY) {
		return TaskPeriod.Yesterday;
	}

	if (time >= today - 7 * DAY) {
		return TaskPeriod.Week;
	}

	if (time >= today - 30 * DAY) {
		return TaskPeriod.Month;
	}

	return TaskPeriod.Older;
}

export interface ITaskPeriodGroup {
	readonly period: TaskPeriod;
	readonly tasks: readonly ITask[];
}

/**
 * Groups tasks by period in the order of {@link TASK_PERIODS}, keeping the order of the input inside each group and leaving out empty groups.
 */
export function groupByPeriod(tasks: readonly ITask[], now: number, time: (task: ITask) => number = task => task.updatedAt): ITaskPeriodGroup[] {
	const groups = new Map<TaskPeriod, ITask[]>();

	for (const task of tasks) {
		const period = periodOf(time(task), now);

		groups.set(period, [...(groups.get(period) ?? []), task]);
	}

	return TASK_PERIODS.filter(period => groups.has(period)).map(period => ({ period, tasks: groups.get(period)! }));
}

export type RelativeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'weeks' | 'months' | 'years';

export interface IRelativeAge {
	readonly unit: RelativeUnit;
	readonly value: number;
}

/**
 * Age of a timestamp in the largest whole unit; anything under a minute, or in the future, is `now`.
 */
export function relativeAge(time: number, now: number): IRelativeAge {
	const seconds = Math.floor((now - time) / 1000);

	if (seconds < 60) {
		return { unit: 'now', value: 0 };
	}

	const minutes = Math.floor(seconds / 60);

	if (minutes < 60) {
		return { unit: 'minutes', value: minutes };
	}

	const hours = Math.floor(minutes / 60);

	if (hours < 24) {
		return { unit: 'hours', value: hours };
	}

	const days = Math.floor(hours / 24);

	if (days < 7) {
		return { unit: 'days', value: days };
	}

	if (days < 30) {
		return { unit: 'weeks', value: Math.floor(days / 7) };
	}

	if (days < 365) {
		return { unit: 'months', value: Math.floor(days / 30) };
	}

	return { unit: 'years', value: Math.floor(days / 365) };
}

/**
 * Short summary of the apps of a task: the first name, plus the count of the others.
 */
export function appSummary(names: readonly string[]): string {
	const unique = [...new Set(names)];

	if (unique.length <= 1) {
		return unique[0] ?? '';
	}

	return `${unique[0]} +${unique.length - 1}`;
}

export type TaskListSort = 'updated' | 'created';

export interface ITaskListFilter {
	readonly search: string;
	readonly state: TaskState | 'all';
	readonly appKey: string | undefined;
	readonly sort: TaskListSort;
}

export const DEFAULT_TASK_LIST_FILTER: ITaskListFilter = { search: '', state: 'all', appKey: undefined, sort: 'updated' };

/**
 * Tasks of the sidebar list: `all` leaves out archived tasks, the `archived` state shows only them.
 */
export function filterTaskList(tasks: readonly ITask[], filter: ITaskListFilter): ITask[] {
	const needle = filter.search.trim().toLowerCase();

	return sortTasks(tasks.filter(task => {
		if (filter.state === 'all' ? task.archived : (filter.state === TaskState.Archived ? !task.archived : task.archived || task.state !== filter.state)) {
			return false;
		}

		if (filter.appKey && !task.apps.some(app => app.appKey === filter.appKey)) {
			return false;
		}

		return !needle || [task.id, task.title, task.description, ...task.apps.map(app => app.appName), task.issue ? `#${task.issue.number}` : '']
			.some(value => value.toLowerCase().includes(needle));
	}), filter.sort);
}

export type SelectionState = 'all' | 'some' | 'none';

/**
 * Checkbox state of a group of keys given the selected keys.
 */
export function selectionState(keys: readonly string[], selected: ReadonlySet<string>): SelectionState {
	const count = keys.filter(key => selected.has(key)).length;

	return count === 0 ? 'none' : count === keys.length ? 'all' : 'some';
}

export interface IAppGroup<T> {
	readonly project: string;
	readonly apps: readonly T[];
}

/**
 * Groups apps by project name in first-seen order, keeping the apps that match the search or are selected.
 */
export function groupAppsByProject<T extends { readonly key: string; readonly projectName: string; readonly appName: string }>(apps: readonly T[], search: string, selected: ReadonlySet<string>): IAppGroup<T>[] {
	const needle = search.trim().toLowerCase();
	const groups = new Map<string, T[]>();

	for (const app of apps) {
		if (needle && !selected.has(app.key) && !`${app.projectName} ${app.appName}`.toLowerCase().includes(needle)) {
			continue;
		}

		groups.set(app.projectName, [...(groups.get(app.projectName) ?? []), app]);
	}

	return [...groups].map(([project, list]) => ({ project, apps: list }));
}

export type TaskGrouping = 'date' | 'initiative';

export interface IInitiativeListGroup {
	readonly initiative: IInitiative;
	readonly tasks: readonly ITask[];
	readonly progress: number;
}

export interface IInitiativeList {
	readonly initiatives: readonly IInitiativeListGroup[];
	readonly standalone: readonly ITask[];
}

/**
 * Splits the shown tasks into initiatives, each with its tasks in creation order and the progress of all its tasks, and the tasks without one. Empty initiatives are kept only when asked.
 */
export function groupTaskListByInitiative(shown: readonly ITask[], all: readonly ITask[], initiatives: readonly IInitiative[], keepEmpty: boolean): IInitiativeList {
	const groups = groupTasksByInitiative(shown, initiatives);
	const everything = groupTasksByInitiative(all, initiatives);

	return {
		initiatives: groups.initiatives
			.map((group, index) => ({ initiative: group.initiative, tasks: [...group.tasks].sort((a, b) => a.createdAt - b.createdAt), progress: initiativeProgress(everything.initiatives[index].tasks) }))
			.filter(group => keepEmpty || group.tasks.length > 0),
		standalone: groups.standalone,
	};
}
