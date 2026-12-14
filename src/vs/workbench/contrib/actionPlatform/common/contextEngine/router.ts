/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type TaskComplexity = 'low' | 'medium' | 'high';

export interface IComplexitySignals {
	readonly filesTouched: number;
	readonly appsTouched: number;
	readonly descriptionTokens: number;
	readonly previousFailures: number;
}

export interface IRouteCandidate {
	readonly provider: string;
	readonly model: string;
	readonly tier: TaskComplexity;
	readonly available: boolean;
	readonly costPerMillionTokens: number;
}

export interface IRouteDecision {
	readonly provider: string;
	readonly model: string;
	readonly complexity: TaskComplexity;
	readonly costEstimate: number;
}

const TIER_RANK: Record<TaskComplexity, number> = { low: 0, medium: 1, high: 2 };

/**
 * Classifies a task from simple size and failure signals.
 */
export function classifyComplexity(signals: IComplexitySignals): TaskComplexity {
	const points = (signals.filesTouched > 10 ? 2 : signals.filesTouched > 3 ? 1 : 0)
		+ (signals.appsTouched > 1 ? 2 : 0)
		+ (signals.descriptionTokens > 1500 ? 1 : 0)
		+ Math.min(2, signals.previousFailures);

	return points >= 3 ? 'high' : points >= 1 ? 'medium' : 'low';
}

/**
 * Picks the cheapest available candidate whose tier covers the complexity, then the strongest available one.
 */
export function routeTask(signals: IComplexitySignals, candidates: readonly IRouteCandidate[], expectedTokens: number): IRouteDecision | undefined {
	const complexity = classifyComplexity(signals);
	const available = candidates.filter(candidate => candidate.available);
	const fitting = available
		.filter(candidate => TIER_RANK[candidate.tier] >= TIER_RANK[complexity])
		.sort((a, b) => a.costPerMillionTokens - b.costPerMillionTokens || a.model.localeCompare(b.model));
	const fallback = [...available].sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier] || a.costPerMillionTokens - b.costPerMillionTokens);
	const chosen = fitting[0] ?? fallback[0];

	if (!chosen) {
		return undefined;
	}

	return { provider: chosen.provider, model: chosen.model, complexity, costEstimate: expectedTokens * chosen.costPerMillionTokens / 1000000 };
}
