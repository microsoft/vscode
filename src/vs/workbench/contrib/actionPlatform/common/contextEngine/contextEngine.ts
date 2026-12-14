/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IContextCandidate {
	readonly id: string;
	readonly text: string;
	readonly updatedAt: number;
}

export interface IRankedContext {
	readonly id: string;
	readonly score: number;
	readonly tokens: number;
}

export interface IContextSelection {
	readonly selected: readonly IRankedContext[];
	readonly skipped: readonly IRankedContext[];
	readonly tokens: number;
}

const DAY = 86400000;

/**
 * Rough token count used for budgets: four characters per token.
 */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

function keywords(text: string): Set<string> {
	return new Set(text.toLowerCase().split(/[^a-z0-9_]+/).filter(word => word.length > 2));
}

/**
 * Scores a candidate by keyword overlap with the query plus a recency bonus that halves every week.
 */
export function scoreContext(query: string, candidate: IContextCandidate, now: number): number {
	const wanted = keywords(query);
	const found = keywords(candidate.text);
	let overlap = 0;

	for (const word of wanted) {
		if (found.has(word)) {
			overlap++;
		}
	}

	const relevance = wanted.size ? overlap / wanted.size : 0;
	const ageDays = Math.max(0, now - candidate.updatedAt) / DAY;

	return Math.round((relevance + 0.25 * Math.pow(0.5, ageDays / 7)) * 1000) / 1000;
}

/**
 * Ranks candidates and keeps the best ones that fit the token budget. Ties are broken by id.
 */
export function selectContext(query: string, candidates: readonly IContextCandidate[], budget: number, now: number): IContextSelection {
	const ranked = candidates
		.map(candidate => ({ id: candidate.id, score: scoreContext(query, candidate, now), tokens: estimateTokens(candidate.text) }))
		.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
	const selected: IRankedContext[] = [];
	const skipped: IRankedContext[] = [];
	let tokens = 0;

	for (const item of ranked) {
		if (tokens + item.tokens <= budget) {
			selected.push(item);
			tokens += item.tokens;
		} else {
			skipped.push(item);
		}
	}

	return { selected, skipped, tokens };
}
