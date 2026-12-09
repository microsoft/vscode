/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { compare } from '../../../../base/common/strings.js';

export interface IWrappedModelTokens {
	readonly model: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedTokens: number;
}

interface IWrappedModelIdentity {
	readonly id: string;
	readonly attribution: 'selected' | 'reported';
}

interface IWrappedModel extends IWrappedModelIdentity {
	readonly provider?: string;
	readonly displayName?: string;
}

export interface IWrappedMcpServer {
	readonly name: string;
	readonly displayName?: string;
}

/** Only recorded metadata belongs here, never transcript content or inferred timestamps. */
export interface IWrappedTurn {
	readonly id: string;
	readonly session: string;
	readonly harness: string;
	readonly startedAt: number | undefined;
	readonly endedAt?: number;
	readonly duration?: number;
	readonly completed: boolean;
	readonly model?: IWrappedModel;
	readonly tokens?: readonly IWrappedModelTokens[];
	readonly skills?: readonly string[];
	readonly mcpServers?: readonly IWrappedMcpServer[];
	/** Repository (`owner/name`) or folder name the session worked in; never a full path. */
	readonly project?: string;
}

export interface IWrappedRanking {
	readonly name: string;
	readonly count: number;
}

interface IWrappedNamedRanking extends IWrappedRanking {
	readonly displayName?: string;
}

interface IWrappedModelRanking extends IWrappedModelIdentity {
	readonly count: number;
	readonly displayName?: string;
}

export interface IWrappedSnapshot {
	readonly year: number;
	readonly asOf: number;
	readonly sessions: number;
	readonly turns: number;
	readonly activeDays: number;
	/** Most consecutive local calendar days with at least one recorded turn. */
	readonly longestStreak: number;
	readonly hours: readonly number[];
	/** Turn starts by local day of week, Sunday first. */
	readonly weekdays: readonly number[];
	readonly peakParallelSessions: number | undefined;
	readonly longestTurnMs: number | undefined;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedTokens: number;
	readonly tokenTurns: number;
	readonly timedTurns: number;
	readonly undatedTurns: number;
	readonly harnesses: readonly IWrappedRanking[];
	readonly models: readonly IWrappedModelRanking[];
	readonly skills: readonly IWrappedRanking[];
	readonly mcpServers: readonly IWrappedNamedRanking[];
	/** Projects ranked by the number of sessions with recorded turns in them. */
	readonly projects: readonly IWrappedRanking[];
	/** Local editor activity, available whether or not AI features are used. */
	readonly editor?: IWrappedEditorSnapshot;
}

/** One Local History entry. Only its time and language are kept, never its path or content. */
export interface IWrappedEditorSave {
	readonly timestamp: number;
	/** Identifies the file so distinct files can be counted; never shown. */
	readonly file: string;
	readonly language: string | undefined;
}

/** Languages and extensions used, ranked from the local usage tracker. */
export interface IWrappedEditorUsage {
	/** When tracking began this year. */
	readonly since: number;
	/** Languages ranked by minutes with a focused editor in that language. */
	readonly languages: readonly IWrappedRanking[];
	/** Installed extensions ranked by days they were active. */
	readonly extensions: readonly IWrappedRanking[];
}

/** One tracked language or extension. Stored locally; never exported. */
export interface IWrappedUsageEntry {
	readonly name: string;
	readonly minutes?: number;
	readonly days?: number;
	/** The last local day counted in {@link days}, as `YYYY-M-D`. */
	readonly lastDay?: string;
	/** Whether this is an extension that ships with VS Code. */
	readonly builtin?: boolean;
}

/** What the usage tracker stores for one year. */
export interface IWrappedUsage {
	readonly since: number;
	readonly languages: Readonly<Record<string, IWrappedUsageEntry>>;
	readonly extensions: Readonly<Record<string, IWrappedUsageEntry>>;
}

/** What was in use during one tracker sample. */
export interface IWrappedUsageSample {
	readonly minutes: number;
	readonly language?: { readonly id: string; readonly name: string };
	readonly extensions: readonly { readonly id: string; readonly name: string; readonly builtin?: boolean }[];
}

function dayKey(time: number): string {
	const date = new Date(time);
	return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** Reads stored usage, ignoring anything malformed. */
export function parseWrappedUsage(raw: string | undefined): IWrappedUsage | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const value = JSON.parse(raw);
		if (!value || typeof value !== 'object' || typeof value.since !== 'number') {
			return undefined;
		}
		const entries = (input: unknown): Record<string, IWrappedUsageEntry> => {
			const result: Record<string, IWrappedUsageEntry> = Object.create(null);
			if (input && typeof input === 'object') {
				for (const [id, entry] of Object.entries(input)) {
					if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
						result[id] = {
							name: entry.name,
							minutes: typeof entry.minutes === 'number' ? entry.minutes : undefined,
							days: typeof entry.days === 'number' ? entry.days : undefined,
							lastDay: typeof entry.lastDay === 'string' ? entry.lastDay : undefined,
							builtin: entry.builtin === true ? true : undefined,
						};
					}
				}
			}
			return result;
		};
		return { since: value.since, languages: entries(value.languages), extensions: entries(value.extensions) };
	} catch {
		return undefined;
	}
}

/** Adds one sample: minutes for the language, and an active day for each extension. */
export function recordWrappedUsage(usage: IWrappedUsage | undefined, now: number, sample: IWrappedUsageSample): IWrappedUsage {
	const today = dayKey(now);
	const addMinutes = (entries: Readonly<Record<string, IWrappedUsageEntry>>, item: { id: string; name: string } | undefined) => {
		const result = { ...entries };
		if (item && sample.minutes > 0) {
			result[item.id] = { name: item.name, minutes: (entries[item.id]?.minutes ?? 0) + sample.minutes };
		}
		return result;
	};
	const extensions = { ...usage?.extensions };
	for (const item of sample.extensions) {
		const previous = extensions[item.id];
		if (previous?.lastDay !== today) {
			extensions[item.id] = { name: item.name, days: (previous?.days ?? 0) + 1, lastDay: today, builtin: item.builtin || undefined };
		}
	}
	return {
		since: usage?.since ?? now,
		languages: addMinutes(usage?.languages ?? {}, sample.language),
		extensions,
	};
}

/** Ranks tracked entries by minutes or days, most used first. */
export function rankWrappedUsage(entries: Readonly<Record<string, IWrappedUsageEntry>>, measure: 'minutes' | 'days'): IWrappedRanking[] {
	return Object.values(entries)
		.map(entry => ({ name: entry.name, count: Math.round(entry[measure] ?? 0) }))
		.filter(entry => entry.count > 0)
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Ranks extensions by active days, preferring installed ones and falling back to built-in ones. */
export function rankWrappedExtensions(entries: Readonly<Record<string, IWrappedUsageEntry>>): IWrappedRanking[] {
	const installed = Object.fromEntries(Object.entries(entries).filter(([, entry]) => !entry.builtin));
	return rankWrappedUsage(Object.keys(installed).length ? installed : entries, 'days');
}

export interface IWrappedEditorSnapshot {
	/** Usage tracked on this device. Absent before tracking has recorded anything. */
	readonly usage?: IWrappedEditorUsage;
	/** Local History entries dated in the recap year. */
	readonly saves: number;
	readonly files: number;
	readonly activeDays: number;
	readonly longestStreak: number;
	/** Saves by local hour. */
	readonly hours: readonly number[];
	/** Saves by local day of week, Sunday first. */
	readonly weekdays: readonly number[];
	/** Languages ranked by distinct files saved. */
	readonly languages: readonly IWrappedRanking[];
	/** Languages ranked by recently opened or workspace files, used when nothing better is known. */
	readonly recentLanguages?: readonly IWrappedRanking[];
	/** Where {@link recentLanguages} came from. */
	readonly recentLanguagesSource?: 'recent' | 'workspace';
	/** The local day with the most saves. */
	readonly busiestDay?: IWrappedBusiestDay;
	/** Commits you authored in local git repositories. */
	readonly git?: IWrappedGitActivity;
	/** Local folders and git repositories ranked by days in the recap year with a save or one of your commits in them. */
	readonly projects?: readonly IWrappedRanking[];
}

export interface IWrappedBusiestDay {
	/** Local midnight of the day. */
	readonly date: number;
	readonly count: number;
}

/** One commit by the configured git author. Only times and line counts are kept; messages and paths are never read. */
export interface IWrappedCommit {
	/** The commit hash, used only to count a commit seen in several worktrees or clones once. It is never stored. */
	readonly id: string;
	readonly timestamp: number;
	readonly insertions: number;
	readonly deletions: number;
}

export interface IWrappedGitActivity {
	readonly commits: number;
	readonly activeDays: number;
	readonly longestStreak: number;
	/** Commits by local day of week, Sunday first. */
	readonly weekdays: readonly number[];
	readonly insertions: number;
	readonly deletions: number;
	/** The local day with the most lines added. */
	readonly biggestDay?: IWrappedBusiestDay;
}

/** Aggregates commits in the recap year. The same commit seen in several worktrees or clones counts once. */
export function aggregateCommits(commits: Iterable<IWrappedCommit>, year: number, asOf: number): IWrappedGitActivity | undefined {
	const from = new Date(year, 0, 1).getTime();
	const until = Math.min(asOf, new Date(year + 1, 0, 1).getTime());
	const seen = new Set<string>();
	const dayNumbers = new Set<number>();
	const weekdays = Array.from({ length: 7 }, () => 0);
	const dayLines = new Map<number, number>();
	let count = 0;
	let insertions = 0;
	let deletions = 0;
	for (const commit of commits) {
		if (!Number.isFinite(commit.timestamp) || commit.timestamp < from || commit.timestamp >= until) {
			continue;
		}
		if (seen.has(commit.id)) {
			continue;
		}
		seen.add(commit.id);
		count++;
		insertions += commit.insertions;
		deletions += commit.deletions;
		const date = new Date(commit.timestamp);
		dayNumbers.add(dayNumber(date));
		weekdays[date.getDay()]++;
		const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
		dayLines.set(midnight, (dayLines.get(midnight) ?? 0) + commit.insertions);
	}
	if (!count) {
		return undefined;
	}
	return {
		commits: count, activeDays: dayNumbers.size, longestStreak: longestStreak(dayNumbers), weekdays, insertions, deletions,
		biggestDay: busiest(dayLines),
	};
}

function dayNumber(date: Date): number {
	return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

function busiest(days: ReadonlyMap<number, number>): IWrappedBusiestDay | undefined {
	let result: IWrappedBusiestDay | undefined;
	for (const [date, count] of days) {
		if (count > 0 && (!result || count > result.count)) {
			result = { date, count };
		}
	}
	return result;
}

/** Aggregate GitHub activity for the recap year, from search result totals. */
export interface IWrappedGitHub {
	readonly login: string;
	readonly pullRequestsOpened: number;
	readonly pullRequestsMerged: number;
	readonly pullRequestsReviewed: number;
	readonly issuesOpened: number;
	/** Repositories ranked by pull requests opened, from the first page of results. */
	readonly repositories: readonly IWrappedRanking[];
}

/** Blobby accessories unlocked through pet achievements. These are lifetime totals, not limited to the recap year. */
export interface IWrappedBlobby {
	readonly enabled: boolean;
	readonly unlocked: number;
	readonly total: number;
}

export function aggregateWrapped(turns: Iterable<IWrappedTurn>, year: number, asOf: number): IWrappedSnapshot {
	const from = new Date(year, 0, 1).getTime();
	const until = Math.min(asOf, new Date(year + 1, 0, 1).getTime());
	const sessions = new Set<string>();
	const seen = new Set<string>();
	const days = new Set<string>();
	const dayNumbers = new Set<number>();
	const hours = Array.from({ length: 24 }, () => 0);
	const weekdays = Array.from({ length: 7 }, () => 0);
	const harnesses = new Map<string, number>();
	const models = new Map<string, IWrappedModelIdentity & IWrappedRankTotal>();
	const skills = new Map<string, number>();
	const mcpServers = new Map<string, IWrappedRankTotal>();
	const intervals = new Map<string, [number, number][]>();
	const projectSessions = new Map<string, Set<string>>();
	let count = 0;
	let undatedTurns = 0;
	let timedTurns = 0;
	let tokenTurns = 0;
	let inputTokens = 0;
	let outputTokens = 0;
	let cachedTokens = 0;
	let longestTurnMs: number | undefined;

	for (const turn of turns) {
		const key = JSON.stringify([turn.session, turn.id]);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		if (turn.startedAt === undefined || !Number.isFinite(turn.startedAt)) {
			undatedTurns++;
			continue;
		}
		if (turn.startedAt < from || turn.startedAt >= until) {
			continue;
		}
		count++;
		sessions.add(turn.session);
		const date = new Date(turn.startedAt);
		days.add(`${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`);
		dayNumbers.add(Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000));
		hours[date.getHours()]++;
		weekdays[date.getDay()]++;
		increment(harnesses, turn.harness);
		if (turn.model) {
			const { id, attribution, displayName } = turn.model;
			const key = JSON.stringify([id, attribution]);
			models.set(key, { id, attribution, ...countNamed(models.get(key), displayName ?? id) });
		}
		for (const skill of new Set(turn.skills)) {
			increment(skills, skill);
		}
		for (const server of turn.mcpServers ?? []) {
			const displayName = server.displayName === server.name ? undefined : server.displayName;
			mcpServers.set(server.name, countNamed(mcpServers.get(server.name), displayName));
		}
		if (turn.project) {
			let projectSet = projectSessions.get(turn.project);
			if (!projectSet) {
				projectSet = new Set();
				projectSessions.set(turn.project, projectSet);
			}
			projectSet.add(turn.session);
		}
		if (turn.tokens?.length && turn.tokens.every(isValidTokens)) {
			tokenTurns++;
			for (const total of turn.tokens) {
				inputTokens += total.inputTokens;
				outputTokens += total.outputTokens;
				cachedTokens += total.cachedTokens;
			}
		}
		if (turn.completed && turn.duration !== undefined && Number.isFinite(turn.duration) && turn.duration >= 0) {
			longestTurnMs = Math.max(longestTurnMs ?? 0, turn.duration);
		}
		if (turn.completed && turn.endedAt !== undefined && Number.isFinite(turn.endedAt) && turn.endedAt > turn.startedAt && turn.endedAt <= until) {
			timedTurns++;
			const sessionIntervals = intervals.get(turn.session) ?? [];
			sessionIntervals.push([turn.startedAt, turn.endedAt]);
			intervals.set(turn.session, sessionIntervals);
		}
	}

	return {
		year, asOf, sessions: sessions.size, turns: count, activeDays: days.size, longestStreak: longestStreak(dayNumbers), hours, weekdays,
		peakParallelSessions: timedTurns ? peakParallel(intervals) : undefined,
		longestTurnMs, inputTokens, outputTokens, cachedTokens, tokenTurns, timedTurns, undatedTurns,
		harnesses: rank(harnesses),
		models: [...models.values()].map(({ id, attribution, count, displayName }) => ({
			id, attribution, count, ...(displayName && displayName !== id ? { displayName } : {}),
		})).sort((a, b) => b.count - a.count || compare(a.id, b.id) || compare(a.attribution, b.attribution)),
		skills: rank(skills),
		mcpServers: [...mcpServers].map(([name, { count, displayName }]) => ({
			name, count, ...(displayName ? { displayName } : {}),
		})).sort((a, b) => b.count - a.count || compare(a.name, b.name)),
		projects: rank(new Map([...projectSessions].map(([name, set]) => [name, set.size]))),
	};
}

export function aggregateEditorActivity(saves: Iterable<IWrappedEditorSave>, year: number, asOf: number, usage?: IWrappedEditorUsage): IWrappedEditorSnapshot {
	const from = new Date(year, 0, 1).getTime();
	const until = Math.min(asOf, new Date(year + 1, 0, 1).getTime());
	const files = new Set<string>();
	const dayNumbers = new Set<number>();
	const hours = Array.from({ length: 24 }, () => 0);
	const weekdays = Array.from({ length: 7 }, () => 0);
	const languageFiles = new Map<string, Set<string>>();
	const daySaves = new Map<number, number>();
	let count = 0;
	for (const save of saves) {
		if (!Number.isFinite(save.timestamp) || save.timestamp < from || save.timestamp >= until) {
			continue;
		}
		count++;
		files.add(save.file);
		const date = new Date(save.timestamp);
		dayNumbers.add(dayNumber(date));
		const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
		daySaves.set(midnight, (daySaves.get(midnight) ?? 0) + 1);
		hours[date.getHours()]++;
		weekdays[date.getDay()]++;
		if (save.language) {
			let languageSet = languageFiles.get(save.language);
			if (!languageSet) {
				languageSet = new Set();
				languageFiles.set(save.language, languageSet);
			}
			languageSet.add(save.file);
		}
	}
	return {
		usage,
		saves: count, files: files.size, activeDays: dayNumbers.size, longestStreak: longestStreak(dayNumbers), hours, weekdays,
		languages: rank(new Map([...languageFiles].map(([name, set]) => [name, set.size]))),
		busiestDay: busiest(daySaves),
	};
}

function longestStreak(days: ReadonlySet<number>): number {
	let longest = 0;
	for (const day of days) {
		if (days.has(day - 1)) {
			continue;
		}
		let length = 1;
		while (days.has(day + length)) {
			length++;
		}
		longest = Math.max(longest, length);
	}
	return longest;
}

function isValidTokens(total: IWrappedModelTokens): boolean {
	return !!total.model && [total.inputTokens, total.outputTokens, total.cachedTokens].every(value => Number.isSafeInteger(value) && value >= 0);
}

function increment(counts: Map<string, number>, name: string): void {
	counts.set(name, (counts.get(name) ?? 0) + 1);
}

interface IWrappedRankTotal {
	readonly count: number;
	/** Null marks conflicting names for the same recorded identity. */
	readonly displayName: string | null | undefined;
}

function countNamed(previous: IWrappedRankTotal | undefined, displayName: string | undefined): IWrappedRankTotal {
	const previousName = previous?.displayName;
	return {
		count: (previous?.count ?? 0) + 1,
		displayName: previousName === undefined ? displayName : !displayName || previousName === displayName ? previousName : null,
	};
}

function rank(counts: ReadonlyMap<string, number>): IWrappedRanking[] {
	return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function peakParallel(sessions: ReadonlyMap<string, [number, number][]>): number {
	const endpoints: [number, number][] = [];
	for (const intervals of sessions.values()) {
		intervals.sort((a, b) => a[0] - b[0]);
		let current: [number, number] | undefined;
		for (const interval of intervals) {
			if (current && interval[0] <= current[1]) {
				current[1] = Math.max(current[1], interval[1]);
			} else {
				if (current) {
					endpoints.push([current[0], 1], [current[1], -1]);
				}
				current = [...interval];
			}
		}
		if (current) {
			endpoints.push([current[0], 1], [current[1], -1]);
		}
	}
	endpoints.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	let active = 0;
	let peak = 0;
	for (const [, delta] of endpoints) {
		active += delta;
		peak = Math.max(peak, active);
	}
	return peak;
}
