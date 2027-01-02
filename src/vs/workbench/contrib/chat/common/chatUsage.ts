/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IChatUsage } from './chatService/chatService.js';

export interface IChatUsageModelSummary {
	/** Missing when usage is known but its model could not be identified. */
	readonly model?: string;
	readonly inputTokens: number;
	readonly cachedTokens: number;
	readonly outputTokens: number;
}

export interface IChatUsageSummary {
	readonly inputTokens: number;
	readonly cachedTokens?: number;
	readonly outputTokens: number;
	readonly models: readonly IChatUsageModelSummary[];
	readonly isComplete: boolean;
}

export function aggregateChatUsage(usages: readonly (IChatUsage | undefined)[]): IChatUsageSummary | undefined {
	const models = new Map<string | undefined, IChatUsageModelSummary>();
	let inputTokens = 0;
	let cachedTokens = 0;
	let outputTokens = 0;
	let hasUsage = false;
	let isComplete = true;

	for (const usage of usages) {
		if (!usage) {
			isComplete = false;
			continue;
		}
		const modelTotals = usage.modelTotals?.filter(isValidModelTotal);
		if (modelTotals?.length) {
			hasUsage = true;
			// Direct-only totals exclude descendant subagent usage, so the
			// aggregate is not a complete whole-turn count.
			if (usage.modelTotalsDirectOnly) {
				isComplete = false;
			}
			for (const total of modelTotals) {
				inputTokens += total.inputTokens;
				cachedTokens += total.cachedTokens;
				outputTokens += total.outputTokens;
				const current = models.get(total.model);
				models.set(total.model, {
					...(total.model ? { model: total.model } : {}),
					inputTokens: (current?.inputTokens ?? 0) + total.inputTokens,
					cachedTokens: (current?.cachedTokens ?? 0) + total.cachedTokens,
					outputTokens: (current?.outputTokens ?? 0) + total.outputTokens,
				});
			}
			continue;
		}

		isComplete = false;
		if (usage.contextUsageKnown !== false && isTokenCount(usage.promptTokens) && isTokenCount(usage.completionTokens)) {
			hasUsage = true;
			inputTokens += usage.promptTokens;
			outputTokens += usage.completionTokens;
		}
	}

	return hasUsage ? {
		inputTokens,
		...(isComplete ? { cachedTokens } : {}),
		outputTokens,
		models: [...models.values()],
		isComplete,
	} : undefined;
}

/** Output tokens per second of the latest model call, or `undefined` when the provider did not time it. */
export function getLatestModelCallTokensPerSecond(usage: IChatUsage | undefined): number | undefined {
	const durationMs = usage?.latestModelCall?.duration;
	const outputTokens = usage?.latestModelCall?.outputTokens ?? usage?.completionTokens;
	return isPositive(durationMs) && isPositive(outputTokens)
		? outputTokens * 1000 / durationMs
		: undefined;
}

function isPositive(value: number | undefined): value is number {
	return value !== undefined && Number.isFinite(value) && value > 0;
}

function isValidModelTotal(total: IChatUsageModelSummary): boolean {
	return (total.model === undefined || (typeof total.model === 'string' && total.model.length > 0))
		&& isTokenCount(total.inputTokens)
		&& isTokenCount(total.cachedTokens)
		&& isTokenCount(total.outputTokens);
}

function isTokenCount(value: number): boolean {
	return Number.isFinite(value) && value >= 0;
}
