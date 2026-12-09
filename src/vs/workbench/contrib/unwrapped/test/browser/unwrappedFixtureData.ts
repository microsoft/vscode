/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IUnwrappedHistory } from '../../browser/unwrappedHistory.js';
import { aggregateCommits, aggregateEditorActivity, aggregateUnwrapped, IUnwrappedCommit, IUnwrappedEditorSave, IUnwrappedTurn } from '../../common/unwrapped.js';

/** A believable year of activity, generated deterministically so fixtures render the same every time. */
export const unwrappedFixtureYear = 2026;
export const unwrappedFixtureAsOf = new Date(unwrappedFixtureYear, 11, 9, 12).getTime();

function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pick<T>(next: () => number, weighted: readonly (readonly [T, number])[]): T {
	const total = weighted.reduce((sum, [, weight]) => sum + weight, 0);
	let roll = next() * total;
	for (const [value, weight] of weighted) {
		roll -= weight;
		if (roll <= 0) {
			return value;
		}
	}
	return weighted[weighted.length - 1][0];
}

/** How busy a day tends to be, from 0 to 1: a slow start, a vacation in August, quiet weekends and holidays. */
function dayWeight(date: Date): number {
	const month = date.getMonth();
	const day = date.getDate();
	const weekday = date.getDay();
	if (month === 7 && day >= 10 && day <= 23) {
		return 0;
	}
	if ((month === 6 && day >= 3 && day <= 5) || (month === 10 && day >= 26 && day <= 28) || (month === 11 && day >= 24)) {
		return 0.05;
	}
	const ramp = [0.3, 0.35, 0.45, 0.5, 0.6, 0.65, 0.7, 0.75, 0.85, 0.95, 1, 0.9][month];
	return ramp * (weekday === 0 || weekday === 6 ? 0.22 : 1);
}

function hourOf(next: () => number): number {
	return pick(next, [[8, 2], [9, 5], [10, 8], [11, 8], [12, 3], [13, 6], [14, 9], [15, 10], [16, 8], [17, 5], [18, 2], [19, 2], [20, 3], [21, 4], [22, 3], [23, 1]]);
}

const models = {
	early: [['claude-sonnet-4.6', 'Claude Sonnet 4.6', 5], ['gpt-5.5', 'GPT-5.5', 4], ['gemini-3.1-pro', 'Gemini 3.1 Pro', 1]],
	late: [['claude-opus-5.5', 'Claude Opus 5.5', 7], ['gpt-6-sol', 'GPT-6 Sol', 4], ['claude-sonnet-5.5', 'Claude Sonnet 5.5', 3], ['gemini-4-neon', 'Gemini 4 Neon', 1]],
} as const;

const languages: readonly (readonly [string, number])[] = [['TypeScript', 55], ['CSS', 15], ['Markdown', 12], ['JSON', 9], ['Python', 6], ['HTML', 3]];
const projects: readonly (readonly [string, number])[] = [['microsoft/vscode', 56], ['microsoft/vscode-docs', 16], ['microsoft/vscode-codicons', 8], ['website', 12], ['notes', 8]];

export interface IUnwrappedFixtureOptions {
	/** Leaves out chat history, as for someone who does not use AI features. */
	readonly withoutChat?: boolean;
}

const fixtureHistories = new Map<boolean, IUnwrappedHistory>();

export function createUnwrappedFixtureHistory(options: IUnwrappedFixtureOptions = {}): IUnwrappedHistory {
	const withoutChat = !!options.withoutChat;
	let history = fixtureHistories.get(withoutChat);
	if (!history) {
		history = generateHistory(options);
		fixtureHistories.set(withoutChat, history);
	}
	return history;
}

function generateHistory(options: IUnwrappedFixtureOptions): IUnwrappedHistory {
	const next = random(2026);
	const turns: IUnwrappedTurn[] = [];
	const saves: IUnwrappedEditorSave[] = [];
	const commits: IUnwrappedCommit[] = [];
	const fileLanguages = Array.from({ length: 1180 }, () => pick(next, languages));
	let sessionCount = 0;
	for (let date = new Date(unwrappedFixtureYear, 0, 1); date.getTime() < unwrappedFixtureAsOf; date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)) {
		const weight = dayWeight(date);
		const at = (hour: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, Math.floor(next() * 60), Math.floor(next() * 60)).getTime();
		if (!options.withoutChat && next() < 0.2 + weight * 0.75) {
			const sessions = 1 + Math.floor(next() * (1 + weight * 4));
			for (let s = 0; s < sessions; s++) {
				const session = `fixture-session-${sessionCount++}`;
				const project = pick(next, projects);
				let start = at(hourOf(next));
				const count = 1 + Math.floor(next() * (2 + weight * 9));
				const late = date.getMonth() >= 5;
				for (let t = 0; t < count; t++) {
					const duration = next() < 0.02 ? (25 + next() * 27) * 60_000 : (8 + next() * next() * 600) * 1000;
					const [id, displayName] = pick(next, (late ? models.late : models.early).map(([modelId, name, w]) => [[modelId, name] as const, w] as const));
					turns.push({
						id: `turn-${t}`, session, harness: next() < 0.7 ? 'Copilot CLI' : 'Copilot',
						startedAt: start, endedAt: start + duration, duration, completed: next() > 0.03,
						model: { id, attribution: 'selected', displayName },
						tokens: [{ model: id, inputTokens: 18_000 + Math.floor(next() * 70_000), outputTokens: 900 + Math.floor(next() * 5_000), cachedTokens: 9_000 + Math.floor(next() * 60_000) }],
						skills: next() < 0.08 ? [pick(next, [['frontend-design', 4], ['webapp-testing', 3], ['pdf', 1]])] : undefined,
						mcpServers: next() < 0.18 ? [{ name: pick(next, [['github-mcp-server', 5], ['playwright', 3], ['figma', 1]]) }] : undefined,
						project,
					});
					start += duration + (30 + next() * 600) * 1000;
				}
			}
		}
		if (next() < 0.15 + weight * 0.75) {
			const count = 4 + Math.floor(next() * (10 + weight * 70));
			for (let i = 0; i < count; i++) {
				const file = Math.floor(next() * next() * fileLanguages.length);
				saves.push({ timestamp: at(hourOf(next)), file: `file-${file}`, language: fileLanguages[file] });
			}
		}
		if (next() < weight * 0.7) {
			const count = 1 + Math.floor(next() * (2 + weight * 6));
			for (let i = 0; i < count; i++) {
				commits.push({ id: `${date.getTime()}-${i}`, timestamp: at(hourOf(next)), insertions: 4 + Math.floor(next() * next() * 420), deletions: Math.floor(next() * next() * 180) });
			}
		}
	}
	const usage = {
		since: new Date(unwrappedFixtureYear, 1, 2).getTime(),
		languages: [{ name: 'TypeScript', count: 18_420 }, { name: 'CSS', count: 4_210 }, { name: 'Markdown', count: 3_090 }, { name: 'JSON', count: 1_480 }, { name: 'Python', count: 920 }],
		extensions: [{ name: 'GitHub Pull Requests', count: 162 }, { name: 'ESLint', count: 151 }, { name: 'GitLens', count: 118 }, { name: 'Prettier', count: 97 }, { name: 'Playwright Test', count: 41 }, { name: 'Docker', count: 12 }],
	};
	const editor = {
		...aggregateEditorActivity(saves, unwrappedFixtureYear, unwrappedFixtureAsOf, usage),
		git: aggregateCommits(commits, unwrappedFixtureYear, unwrappedFixtureAsOf),
		projects: [{ name: 'vscode', count: 158 }, { name: 'vscode-docs', count: 44 }, { name: 'website', count: 31 }, { name: 'vscode-codicons', count: 12 }, { name: 'notes', count: 9 }],
	};
	return {
		snapshot: { ...aggregateUnwrapped(turns, unwrappedFixtureYear, unwrappedFixtureAsOf), editor },
		github: options.withoutChat ? undefined : { login: 'octocat', pullRequestsOpened: 118, pullRequestsMerged: 103, pullRequestsReviewed: 214, issuesOpened: 36, repositories: [{ name: 'microsoft/vscode', count: 84 }, { name: 'microsoft/vscode-docs', count: 21 }, { name: 'microsoft/vscode-codicons', count: 13 }] },
		blobby: { enabled: !options.withoutChat, unlocked: 7, total: 12 },
		sources: ['Copilot CLI', 'Chat'],
		failedRecords: 0,
		unavailableSources: [],
	};
}
