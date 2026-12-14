/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentUsage } from '../actionPlatformAgents.js';

export type BudgetState = 'ok' | 'warn' | 'stop';

export interface IBudgetLimit {
	readonly tokens?: number;
	readonly cost?: number;
	readonly warnRatio: number;
}

export interface IBudgetStatus {
	readonly state: BudgetState;
	readonly tokens: number;
	readonly cost: number;
	readonly ratio: number;
}

export interface IBudgetCheck {
	readonly task: IBudgetStatus;
	readonly day: IBudgetStatus;
	readonly state: BudgetState;
}

/**
 * Compares aggregated usage with a limit. Tokens are input plus output; cache tokens are not counted.
 */
export function budgetStatus(usage: IAgentUsage, limit: IBudgetLimit): IBudgetStatus {
	const tokens = usage.inputTokens + usage.outputTokens;
	const cost = usage.costEstimate ?? 0;
	const ratio = Math.max(limit.tokens ? tokens / limit.tokens : 0, limit.cost ? cost / limit.cost : 0);
	const state: BudgetState = ratio >= 1 ? 'stop' : ratio >= limit.warnRatio ? 'warn' : 'ok';

	return { state, tokens, cost, ratio: Math.round(ratio * 1000) / 1000 };
}

/**
 * Checks the task and day budgets together; the stricter state wins.
 */
export function checkBudgets(taskUsage: IAgentUsage, dayUsage: IAgentUsage, taskLimit: IBudgetLimit, dayLimit: IBudgetLimit): IBudgetCheck {
	const task = budgetStatus(taskUsage, taskLimit);
	const day = budgetStatus(dayUsage, dayLimit);
	const order: BudgetState[] = ['ok', 'warn', 'stop'];

	return { task, day, state: order[Math.max(order.indexOf(task.state), order.indexOf(day.state))] };
}
