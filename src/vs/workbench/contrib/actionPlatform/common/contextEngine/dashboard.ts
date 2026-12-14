/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentUsage } from '../actionPlatformAgents.js';
import { ITask } from '../actionPlatformTasks.js';

export interface IUsageRecord {
	readonly taskId: string;
	readonly provider: string;
	readonly day: string;
	readonly usage: IAgentUsage;
	readonly originalOutputTokens?: number;
	readonly optimizedOutputTokens?: number;
}

export interface IUsageRow {
	readonly key: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheReadTokens: number;
	readonly cacheWriteTokens: number;
	readonly requests: number;
	readonly cost: number;
	readonly savedTokens: number;
}

export interface IUsageDashboard {
	readonly total: IUsageRow;
	readonly byTask: readonly IUsageRow[];
	readonly byProvider: readonly IUsageRow[];
	readonly byDay: readonly IUsageRow[];
}

function addRow(row: IUsageRow | undefined, key: string, record: IUsageRecord): IUsageRow {
	const saved = Math.max(0, (record.originalOutputTokens ?? 0) - (record.optimizedOutputTokens ?? record.originalOutputTokens ?? 0));

	return {
		key,
		inputTokens: (row?.inputTokens ?? 0) + record.usage.inputTokens,
		outputTokens: (row?.outputTokens ?? 0) + record.usage.outputTokens,
		cacheReadTokens: (row?.cacheReadTokens ?? 0) + (record.usage.cacheReadTokens ?? 0),
		cacheWriteTokens: (row?.cacheWriteTokens ?? 0) + (record.usage.cacheCreationTokens ?? 0),
		requests: (row?.requests ?? 0) + (record.usage.requests ?? 0),
		cost: (row?.cost ?? 0) + (record.usage.costEstimate ?? 0),
		savedTokens: (row?.savedTokens ?? 0) + saved,
	};
}

function groupBy(records: readonly IUsageRecord[], keyOf: (record: IUsageRecord) => string): IUsageRow[] {
	const rows = new Map<string, IUsageRow>();

	for (const record of records) {
		const key = keyOf(record);
		rows.set(key, addRow(rows.get(key), key, record));
	}

	return [...rows.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Aggregates usage records into totals per task, provider and day. Saved tokens come only from optimizer estimates.
 */
export function buildUsageDashboard(records: readonly IUsageRecord[]): IUsageDashboard {
	let total: IUsageRow = { key: 'total', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0, cost: 0, savedTokens: 0 };

	for (const record of records) {
		total = addRow(total, 'total', record);
	}

	return {
		total,
		byTask: groupBy(records, record => record.taskId),
		byProvider: groupBy(records, record => record.provider),
		byDay: groupBy(records, record => record.day),
	};
}

/**
 * Turns the usage of every lane into records, dated by the last update of its task (UTC day).
 */
export function taskUsageRecords(tasks: readonly ITask[]): IUsageRecord[] {
	const records: IUsageRecord[] = [];

	for (const task of tasks) {
		const day = new Date(task.updatedAt).toISOString().slice(0, 10);

		for (const lane of task.apps) {
			if (lane.usage) {
				records.push({ taskId: task.id, provider: lane.provider, day, usage: lane.usage });
			}
		}
	}

	return records;
}
