/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IMemoryFact {
	readonly text: string;
	readonly source: string;
	readonly createdAt: number;
	readonly ttl?: number;
}

export interface IMemoryState {
	readonly facts: readonly IMemoryFact[];
}

export interface IMemoryPort {
	load(taskId: string): Promise<IMemoryState | undefined>;
	save(taskId: string, state: IMemoryState): Promise<void>;
}

export const EMPTY_MEMORY: IMemoryState = { facts: [] };

function normalize(text: string): string {
	return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Drops facts whose ttl has passed.
 */
export function pruneMemory(state: IMemoryState, now: number): IMemoryState {
	return { facts: state.facts.filter(fact => fact.ttl === undefined || fact.createdAt + fact.ttl > now) };
}

/**
 * Adds a fact, replacing an older one with the same text, and keeps only the newest maxFacts.
 */
export function rememberFact(state: IMemoryState, fact: IMemoryFact, maxFacts: number): IMemoryState {
	const key = normalize(fact.text);

	if (!key) {
		return state;
	}

	const others = state.facts.filter(existing => normalize(existing.text) !== key);
	const facts = [...others, fact].sort((a, b) => a.createdAt - b.createdAt);

	return { facts: facts.slice(Math.max(0, facts.length - maxFacts)) };
}

/**
 * Renders the live facts as a markdown list with their source.
 */
export function renderMemory(state: IMemoryState, now: number): string {
	return pruneMemory(state, now).facts.map(fact => `- ${fact.text} (${fact.source})`).join('\n');
}
