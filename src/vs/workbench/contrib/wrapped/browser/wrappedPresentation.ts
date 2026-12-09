/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { safeIntl } from '../../../../base/common/date.js';
import { uppercaseFirstLetter } from '../../../../base/common/strings.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IWrappedBlobby, IWrappedEditorSnapshot, IWrappedGitActivity, IWrappedGitHub, IWrappedRanking, IWrappedSnapshot } from '../common/wrapped.js';

export const wrappedShareHashtag = '#vscodewrapped';

export interface IWrappedChapter {
	readonly id: string;
	readonly label: string;
	/** A short, bold headline that carries the chapter. */
	readonly title: string;
	readonly value: string;
	/** The numeric value behind {@link value}, when it can be animated. */
	readonly amount?: number;
	readonly format?: (value: number) => string;
	readonly caption: string;
	/** Caveats and secondary figures for the Accessible View. */
	readonly details: readonly string[];
	readonly ranking?: readonly IWrappedRanking[];
	readonly hours?: readonly number[];
	/** What {@link hours} counts. Defaults to turn starts. */
	readonly hoursKind?: 'turns' | 'saves';
	/** Supporting figures shown as tiles below the chapter's main content. */
	readonly facts?: readonly IWrappedFact[];
	/** Parts of the headline value, drawn as a proportional bar. */
	readonly split?: readonly IWrappedFact[];
	/** A call to action rendered below the caption. */
	readonly action?: IWrappedChapterAction;
	/** How {@link ranking} counts are measured. Defaults to plain counts. */
	readonly rankingUnit?: 'minutes' | 'days';
	/** Documentation that shows how to do more of what the chapter counts. */
	readonly learnMore?: IWrappedLearnMore;
}

export interface IWrappedLearnMore {
	readonly label: string;
	readonly link: string;
}

const docs = 'https://code.visualstudio.com/docs/';

/** Documentation for each chapter, so every chapter, and especially a sparse one, points to how to do more. */
function learnMoreFor(id: string): IWrappedLearnMore | undefined {
	switch (id) {
		case 'year': return { label: localize('wrapped.learn.chat', "Get started with Chat"), link: `${docs}copilot/overview` };
		case 'tokens': return { label: localize('wrapped.learn.context', "Learn how context works in Chat"), link: `${docs}copilot/chat/copilot-chat-context` };
		case 'rhythm':
		case 'longest': return { label: localize('wrapped.learn.agents', "Learn about running agents"), link: `${docs}copilot/agents/overview` };
		case 'models': return { label: localize('wrapped.learn.models', "Learn about choosing models"), link: `${docs}copilot/customization/language-models` };
		case 'toolkit': return { label: localize('wrapped.learn.mcp', "Add MCP servers to Chat"), link: `${docs}copilot/customization/mcp-servers` };
		case 'projects': return { label: localize('wrapped.learn.workspace', "Learn about workspaces"), link: `${docs}editing/workspaces/workspaces` };
		case 'editor': return { label: localize('wrapped.learn.timeline', "Learn about Local History in the Timeline view"), link: `${docs}getstarted/userinterface#_timeline-view` };
		case 'editorRhythm': return { label: localize('wrapped.learn.tips', "Discover tips and tricks"), link: `${docs}getstarted/tips-and-tricks` };
		case 'commits': return { label: localize('wrapped.learn.scm', "Learn about source control in VS Code"), link: `${docs}sourcecontrol/overview` };
		case 'languages': return { label: localize('wrapped.learn.languages', "Explore language support"), link: `${docs}languages/overview` };
		case 'extensions': return { label: localize('wrapped.learn.extensions', "Discover more extensions"), link: `${docs}configure/extensions/extension-marketplace` };
		case 'github': return { label: localize('wrapped.learn.github', "Work with pull requests in VS Code"), link: `${docs}sourcecontrol/github` };
		case 'blobby':
		case 'tryChat': return { label: localize('wrapped.learn.chatOverview', "Learn more about Chat"), link: `${docs}copilot/overview` };
		default: return undefined;
	}
}

/** Formats a ranking count in the chapter's unit, such as "3h 20m" or "12 days". */
export function formatWrappedRankingCount(chapter: IWrappedChapter, count: number): string {
	switch (chapter.rankingUnit) {
		case 'minutes': return formatWrappedMinutes(count);
		case 'days': return count === 1 ? localize('wrapped.ranking.day', "1 day") : localize('wrapped.ranking.days', "{0} days", formatWrappedNumber(count));
		default: return formatWrappedNumber(count);
	}
}

export interface IWrappedFact {
	readonly value: string;
	readonly label: string;
	/** The numeric value behind {@link value}, for proportional rendering. */
	readonly amount?: number;
}

export interface IWrappedChapterAction {
	readonly id: 'enableBlobby' | 'openChat';
	readonly label: string;
}

export interface IWrappedChapterOptions {
	/** Whether to invite people without chat activity to try Chat. Only interactive views set this. */
	readonly suggestChat?: boolean;
}

/** One privacy-safe dashboard tile. Tiles contain only aggregate numbers, never names. */
export interface IWrappedDashboardTile {
	readonly id: string;
	readonly label: string;
	readonly value: string;
}

/** A single-stat social card. Like tiles, cards contain only aggregate numbers and generic headlines. */
export interface IWrappedShareCard {
	readonly id: string;
	/** Short name for the card picker. */
	readonly label: string;
	readonly title: string;
	readonly value: string;
	readonly caption: string;
	/** The chapter's supporting facts, numbers and generic labels only. */
	readonly facts: readonly IWrappedDashboardTile[];
	/** The by-hour chart drawn under the caption. */
	readonly hours?: { readonly hours: readonly number[]; readonly hoursLabel: string };
	/** The chapter's top five, only for chapters whose names are safe to share, such as languages. */
	readonly ranking?: readonly IWrappedShareRankingItem[];
	/** Parts of the headline value, drawn as a proportional bar like the chapter's. */
	readonly split?: readonly IWrappedShareRankingItem[];
}

export interface IWrappedShareRankingItem {
	readonly name: string;
	readonly value: string;
	readonly amount: number;
}

/** Chapters whose ranking names are safe to share. Models, skills, MCP servers, projects, repositories and extensions are not. */
const shareableRankings = new Set(['languages']);

export interface IWrappedDashboard {
	readonly title: string;
	readonly year: number;
	readonly hero: readonly IWrappedDashboardTile[];
	readonly tiles: readonly IWrappedDashboardTile[];
	readonly cards: readonly IWrappedShareCard[];
	readonly hours: readonly number[];
	readonly hoursLabel: string;
	readonly footer: string;
}

export function formatWrappedNumber(value: number): string {
	return value.toLocaleString();
}

const compactNumberFormat = safeIntl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export function formatWrappedCompact(value: number): string {
	return compactNumberFormat.value.format(value);
}

export function formatWrappedDuration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) {
		return localize('wrapped.duration.seconds', "{0}s", seconds);
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return localize('wrapped.duration.minutes', "{0}m {1}s", minutes, seconds % 60);
	}
	return localize('wrapped.duration.hours', "{0}h {1}m", Math.floor(minutes / 60), minutes % 60);
}

/** Formats tracked minutes, such as "45m" or "3h 20m". */
function formatWrappedMinutes(minutes: number): string {
	return minutes < 60
		? localize('wrapped.minutes', "{0}m", minutes)
		: localize('wrapped.duration.hours', "{0}h {1}m", Math.floor(minutes / 60), minutes % 60);
}

function formatHour(hour: number): string {
	return localize('wrapped.hour', "{0}:00", String(hour).padStart(2, '0'));
}

function peakOf(hours: readonly number[]): number {
	return hours.indexOf(Math.max(...hours));
}

function peakHour(snapshot: IWrappedSnapshot): number {
	return peakOf(snapshot.hours);
}

function isReadableToolkitName(name: string): boolean {
	const guidCandidate = name.startsWith('{') && name.endsWith('}') ? name.slice(1, -1) : name;
	// Older Copilot app logs can record only an opaque server ID.
	return !!name && !isUUID(guidCandidate) && !/^cc-[\w-]{16}$/.test(name);
}

function formatToolkitName(name: string): string {
	return /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(name)
		? name.split(/[-_]/).map(uppercaseFirstLetter).join(' ')
		: name;
}

function wrappedSummaryTitle(year: number): string {
	return localize('wrapped.summary.title', "VS Code Wrapped {0}", year);
}

export function wrappedShareCaption(snapshot: IWrappedSnapshot): string {
	const verdict = wrappedVerdict(snapshot);
	const saves = snapshot.editor?.saves ?? 0;
	return [
		verdict
			? localize('wrapped.share.captionPersona', "My {0}: {1}", wrappedSummaryTitle(snapshot.year), verdict.title)
			: wrappedSummaryTitle(snapshot.year),
		...(snapshot.turns ? [localize('wrapped.summary.turns', "Recorded chat turns: {0}", formatWrappedNumber(snapshot.turns))] : []),
		...(saves ? [localize('wrapped.summary.saves', "Saves recorded in local file history: {0}", formatWrappedNumber(saves))] : []),
		'',
		wrappedShareHashtag,
	].join('\n');
}

function editorSummary(editor: IWrappedEditorSnapshot | undefined): string[] {
	const n = formatWrappedNumber;
	if (!editor?.saves) {
		return [];
	}
	return [
		localize('wrapped.summary.saves', "Saves recorded in local file history: {0}", n(editor.saves)),
		localize('wrapped.summary.files', "Distinct files saved: {0}", n(editor.files)),
		localize('wrapped.summary.editorDays', "Days with saves: {0}", n(editor.activeDays)),
		localize('wrapped.summary.savePeak', "Busiest local hour by saves: {0}", formatHour(peakOf(editor.hours))),
		...(editor.languages.length ? [localize('wrapped.summary.languages', "Languages saved: {0}", n(editor.languages.length))] : []),
	];
}

/** Sharing deliberately excludes all identifiers and toolkit, model, project, repository, and session labels. */
export function wrappedSummary(snapshot: IWrappedSnapshot, github?: IWrappedGitHub, blobby?: IWrappedBlobby): readonly string[] {
	const n = formatWrappedNumber;
	return [
		wrappedSummaryTitle(snapshot.year),
		...(snapshot.turns ? [
			localize('wrapped.summary.turns', "Recorded chat turns: {0}", n(snapshot.turns)),
			...(snapshot.tokenTurns ? [
				localize('wrapped.summary.tokens', "Recorded input and output tokens: {0}", n(snapshot.inputTokens + snapshot.outputTokens)),
				localize('wrapped.tokenCoverage', "Whole-turn usage recorded for {0} of {1} turns.", n(snapshot.tokenTurns), n(snapshot.turns)),
			] : []),
			localize('wrapped.summary.sessions', "Sessions with recorded turns: {0}", n(snapshot.sessions)),
			localize('wrapped.summary.days', "Days with recorded turns: {0}", n(snapshot.activeDays)),
			localize('wrapped.summary.peakHour', "Busiest local hour by turn starts: {0}", formatHour(peakHour(snapshot))),
			...(snapshot.peakParallelSessions === undefined ? [] : [
				localize('wrapped.summary.parallel', "Most sessions active at once in recorded intervals: {0}", n(snapshot.peakParallelSessions)),
			]),
			...(snapshot.longestTurnMs === undefined ? [] : [
				localize('wrapped.summary.longest', "Longest completed turn with a recorded duration: {0}", formatWrappedDuration(snapshot.longestTurnMs)),
			]),
			localize('wrapped.summary.models', "Distinct selected or reported model labels: {0}", n(snapshot.models.length)),
			...(snapshot.projects.length ? [
				localize('wrapped.summary.projects', "Repositories and folders with recorded sessions: {0}", n(snapshot.projects.length)),
			] : []),
		] : []),
		...editorSummary(snapshot.editor),
		...(!(snapshot.turns && snapshot.projects.length) && snapshot.editor?.projects?.length ? [
			localize('wrapped.summary.editorProjects', "Folders and repositories worked in: {0}", n(snapshot.editor.projects.length)),
		] : []),
		...(github ? [
			localize('wrapped.summary.githubOpened', "GitHub pull requests opened: {0}", n(github.pullRequestsOpened)),
			localize('wrapped.summary.githubMerged', "GitHub pull requests merged: {0}", n(github.pullRequestsMerged)),
			localize('wrapped.summary.githubReviewed', "Other people's GitHub pull requests reviewed: {0}", n(github.pullRequestsReviewed)),
			localize('wrapped.summary.githubIssues', "GitHub issues opened: {0}", n(github.issuesOpened)),
		] : []),
		...(blobby && (blobby.enabled || blobby.unlocked) ? [
			localize('wrapped.summary.blobby', "Blobby accessories unlocked: {0} of {1}", n(blobby.unlocked), n(blobby.total)),
		] : []),
		localize('wrapped.summary.scope', "Partial, retained local history only. Not a complete usage or billing record."),
		'',
		wrappedShareHashtag,
	];
}

/** Builds the shareable dashboard. Like {@link wrappedSummary}, it contains only aggregate numbers. */
export function wrappedDashboard(snapshot: IWrappedSnapshot, github?: IWrappedGitHub, blobby?: IWrappedBlobby): IWrappedDashboard {
	const n = formatWrappedNumber;
	const tile = (id: string, label: string, value: string): IWrappedDashboardTile => ({ id, label, value });
	const editor = snapshot.editor?.saves ? snapshot.editor : undefined;
	const sessions = tile('sessions', localize('wrapped.tile.sessions', "Sessions with Recorded Turns"), n(snapshot.sessions));
	const files = editor && tile('files', localize('wrapped.tile.files', "Files Saved"), n(editor.files));
	const hero = snapshot.turns ? [
		tile('turns', localize('wrapped.tile.turns', "Recorded Chat Turns"), n(snapshot.turns)),
		snapshot.tokenTurns
			? tile('tokens', localize('wrapped.tile.tokens', "Input and Output Tokens"), formatWrappedCompact(snapshot.inputTokens + snapshot.outputTokens))
			: sessions,
	] : editor ? [
		tile('saves', localize('wrapped.tile.saves', "Saves"), n(editor.saves)),
		files!,
	] : [
		...(snapshot.editor?.git ? [tile('commits', localize('wrapped.tile.commits', "Commits"), n(snapshot.editor.git.commits))] : []),
		...(snapshot.editor?.usage?.languages.length ? [tile('language', localize('wrapped.tile.language', "Top Language"), snapshot.editor.usage.languages[0].name)] : []),
		...(snapshot.editor?.usage?.extensions.length ? [tile('extensions', localize('wrapped.tile.extensionsUsed', "Extensions Used"), n(snapshot.editor.usage.extensions.length))] : []),
	].slice(0, 2);
	const tiles = [
		...(snapshot.turns ? [
			...(snapshot.tokenTurns ? [sessions] : []),
			tile('days', localize('wrapped.tile.days', "Days with Recorded Turns"), n(snapshot.activeDays)),
			tile('peak', localize('wrapped.tile.peak', "Busiest Local Hour"), formatHour(peakHour(snapshot))),
			...(snapshot.peakParallelSessions === undefined ? [] : [tile('parallel', localize('wrapped.tile.parallel', "Most Sessions Active at Once"), n(snapshot.peakParallelSessions))]),
			...(snapshot.longestTurnMs === undefined ? [] : [tile('longest', localize('wrapped.tile.longest', "Longest Completed Turn"), formatWrappedDuration(snapshot.longestTurnMs))]),
			tile('models', localize('wrapped.tile.models', "Recorded Model Labels"), n(snapshot.models.length)),
			...(snapshot.projects.length ? [tile('projects', localize('wrapped.tile.projects', "Projects with Recorded Sessions"), n(snapshot.projects.length))] : []),
		] : []),
		...(editor ? [
			...(snapshot.turns ? [tile('saves', localize('wrapped.tile.saves', "Saves"), n(editor.saves))] : []),
			tile('editorDays', localize('wrapped.tile.editorDays', "Days with Saves"), n(editor.activeDays)),
			...(snapshot.turns ? [] : [tile('savePeak', localize('wrapped.tile.peak', "Busiest Local Hour"), formatHour(peakOf(editor.hours)))]),
			...(editor.languages.length ? [tile('languages', localize('wrapped.tile.languages', "Languages Saved"), n(editor.languages.length))] : []),
		] : []),
		...[
			...(snapshot.editor?.git ? [
				tile('commits', localize('wrapped.tile.commits', "Commits"), n(snapshot.editor.git.commits)),
				tile('linesAdded', localize('wrapped.tile.linesAdded', "Lines Added"), n(snapshot.editor.git.insertions)),
			] : []),
			...(snapshot.editor?.usage?.languages.length ? [tile('language', localize('wrapped.tile.language', "Top Language"), snapshot.editor.usage.languages[0].name)] : []),
			...(snapshot.editor?.usage?.extensions.length ? [tile('extensions', localize('wrapped.tile.extensionsUsed', "Extensions Used"), n(snapshot.editor.usage.extensions.length))] : []),
			...(!(snapshot.turns && snapshot.projects.length) && snapshot.editor?.projects?.length ? [tile('editorProjects', localize('wrapped.tile.editorProjects', "Projects Worked In"), n(snapshot.editor.projects.length))] : []),
		].filter(item => !hero.some(heroTile => heroTile.id === item.id)),
		...(github ? [
			tile('githubMerged', localize('wrapped.tile.githubMerged', "GitHub Pull Requests Merged"), n(github.pullRequestsMerged)),
			tile('githubReviewed', localize('wrapped.tile.githubReviewed', "GitHub Pull Requests Reviewed"), n(github.pullRequestsReviewed)),
		] : []),
		...(blobby && (blobby.enabled || blobby.unlocked) ? [tile('blobby', localize('wrapped.tile.blobby', "Blobby Accessories Unlocked"), localize('wrapped.tile.blobbyValue', "{0} / {1}", n(blobby.unlocked), n(blobby.total)))] : []),
	];
	const savesChart = !snapshot.turns && editor;
	return {
		title: localize('wrapped.dashboard.title', "VS Code Wrapped"),
		year: snapshot.year,
		hero,
		tiles,
		cards: wrappedShareCards(snapshot, github, blobby),
		hours: savesChart ? editor.hours : snapshot.hours,
		hoursLabel: savesChart ? localize('wrapped.dashboard.saveHours', "Saves by local hour") : localize('wrapped.dashboard.hours', "Turn starts by local hour"),
		footer: localize('wrapped.summary.scope', "Partial, retained local history only. Not a complete usage or billing record."),
	};
}

/** One card per chapter, so exports match the pages. Chapters that name repositories, models, skills, servers or accounts get generic headlines. */
function wrappedShareCards(snapshot: IWrappedSnapshot, github?: IWrappedGitHub, blobby?: IWrappedBlobby): IWrappedShareCard[] {
	const generic: Record<string, { title?: string; caption?: string }> = {
		models: {
			title: snapshot.models.length > 1
				? localize('wrapped.card.models.title', "Model explorer.")
				: localize('wrapped.card.models.titleOne', "Found the one."),
		},
		toolkit: { title: localize('wrapped.card.toolkit.title', "Fully loaded.") },
		projects: { title: localize('wrapped.card.projects.title', "Spread the love.") },
		github: { caption: localize('wrapped.card.github.caption', "pull requests merged on GitHub this year") },
		extensions: { title: localize('wrapped.card.extensions.title', "Fully extended.") },
	};
	return wrappedChapters(snapshot, github, blobby)
		.filter(chapter => chapter.id !== 'summary' && (chapter.id !== 'blobby' || !!blobby && (blobby.enabled || blobby.unlocked > 0)))
		.map(chapter => ({
			id: chapter.id,
			label: chapter.label,
			title: generic[chapter.id]?.title ?? chapter.title,
			value: chapter.value,
			caption: generic[chapter.id]?.caption ?? chapter.caption,
			facts: (chapter.facts ?? []).map((item, index) => ({ id: `${chapter.id}-${index}`, label: item.label, value: item.value })),
			hours: chapter.hours ? { hours: chapter.hours, hoursLabel: chapter.hoursKind === 'saves' ? localize('wrapped.dashboard.saveHours', "Saves by local hour") : localize('wrapped.dashboard.hours', "Turn starts by local hour") } : undefined,
			ranking: chapter.ranking && shareableRankings.has(chapter.id)
				? chapter.ranking.slice(0, 5).map(item => ({ name: item.name, value: formatWrappedRankingCount(chapter, item.count), amount: item.count }))
				: undefined,
			split: chapter.split?.every(item => item.amount !== undefined)
				? chapter.split.map(item => ({ name: item.label, value: item.value, amount: item.amount! }))
				: undefined,
		}));
}

/** A playful archetype derived from aggregate stats, with the evidence behind it. */
export interface IWrappedVerdict {
	readonly id: 'conductor' | 'nightOwl' | 'earlyBird' | 'marathoner' | 'dailyDriver' | 'weekendWarrior' | 'explorer';
	readonly title: string;
	readonly tagline: string;
	readonly evidence: readonly IWrappedStat[];
	/** Stats the evidence already covers, so other insights can avoid repeating them. */
	readonly topics: ReadonlySet<WrappedInsightTopic>;
}

/** A headline value with a short label, plus a full sentence for text exports and screen readers. */
export interface IWrappedStat {
	readonly value: string;
	readonly label: string;
	readonly text: string;
}

function stat(value: string, label: string, text: string): IWrappedStat {
	return { value, label, text };
}

function percentValue(value: number): string {
	return localize('wrapped.stat.percent', "{0}%", value);
}

/** Formats a 0-100 share so lopsided splits never round a nonzero part to 0% or a partial part to 100%. */
export function formatSplitShare(share: number): string {
	if (share > 0 && share < 0.1) {
		return '<0.1';
	}
	if (share < 100 && share > 99.9) {
		return '>99.9';
	}
	const rounded = Math.round(share);
	return (rounded === 0 || rounded === 100) && share !== rounded ? share.toFixed(1) : String(rounded);
}

type WrappedInsightTopic = 'parallel' | 'night' | 'early' | 'longest' | 'days' | 'streak' | 'weekend' | 'peak' | 'turns';

function elapsedDays(snapshot: IWrappedSnapshot): number {
	const from = new Date(snapshot.year, 0, 1).getTime();
	const until = Math.min(snapshot.asOf, new Date(snapshot.year + 1, 0, 1).getTime());
	return Math.max(1, Math.ceil((until - from) / 86_400_000));
}

function share(part: number, whole: number): number {
	return whole ? Math.round(part / whole * 100) : 0;
}

function hourShare(snapshot: IWrappedSnapshot, includes: (hour: number) => boolean): number {
	return share(snapshot.hours.reduce((total, count, hour) => includes(hour) ? total + count : total, 0), snapshot.turns);
}

function busiestWeekday(snapshot: IWrappedSnapshot): number {
	return snapshot.weekdays.indexOf(Math.max(...snapshot.weekdays));
}

function formatWeekday(day: number): string {
	// 2023-01-01 was a Sunday, matching Date.getDay() numbering.
	return new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: 'long' });
}

/** Picks the archetype that best fits the year. Evidence lines contain only aggregate numbers. */
export function wrappedVerdict(snapshot: IWrappedSnapshot): IWrappedVerdict | undefined {
	if (!snapshot.turns) {
		return undefined;
	}
	const n = formatWrappedNumber;
	const daysShare = share(snapshot.activeDays, elapsedDays(snapshot));
	const night = hourShare(snapshot, hour => hour >= 22 || hour < 5);
	const early = hourShare(snapshot, hour => hour >= 5 && hour < 9);
	const weekend = share(snapshot.weekdays[0] + snapshot.weekdays[6], snapshot.turns);
	const longestMinutes = (snapshot.longestTurnMs ?? 0) / 60_000;
	const evidence: Record<WrappedInsightTopic, IWrappedStat | undefined> = {
		parallel: snapshot.peakParallelSessions === undefined ? undefined : stat(n(snapshot.peakParallelSessions), localize('wrapped.verdict.stat.parallel', "sessions running at once"), localize('wrapped.verdict.ev.parallel', "Up to {0} sessions running at once", n(snapshot.peakParallelSessions))),
		night: stat(percentValue(night), localize('wrapped.verdict.stat.night', "of turns after dark"), localize('wrapped.verdict.ev.night', "{0}% of turns started between 22:00 and 05:00", night)),
		early: stat(percentValue(early), localize('wrapped.verdict.stat.early', "of turns before 09:00"), localize('wrapped.verdict.ev.early', "{0}% of turns started before 09:00", early)),
		longest: snapshot.longestTurnMs === undefined ? undefined : stat(formatWrappedDuration(snapshot.longestTurnMs), localize('wrapped.verdict.stat.longest', "longest single turn"), localize('wrapped.verdict.ev.longest', "Longest single turn ran {0}", formatWrappedDuration(snapshot.longestTurnMs))),
		days: stat(percentValue(daysShare), localize('wrapped.verdict.stat.days', "of days active"), localize('wrapped.verdict.ev.days', "Active on {0}% of days so far this year", daysShare)),
		streak: stat(n(snapshot.longestStreak), localize('wrapped.verdict.stat.streak', "day streak"), localize('wrapped.verdict.ev.streak', "Longest streak: {0} days in a row", n(snapshot.longestStreak))),
		weekend: stat(percentValue(weekend), localize('wrapped.verdict.stat.weekend', "of turns on weekends"), localize('wrapped.verdict.ev.weekend', "{0}% of turns started on a weekend", weekend)),
		peak: stat(formatHour(peakHour(snapshot)), localize('wrapped.verdict.stat.peak', "busiest hour"), localize('wrapped.verdict.ev.peak', "Busiest hour: {0}", formatHour(peakHour(snapshot)))),
		turns: stat(n(snapshot.turns), localize('wrapped.verdict.stat.turns', "turns across {0} sessions", n(snapshot.sessions)), localize('wrapped.verdict.ev.turns', "{0} turns across {1} sessions", n(snapshot.turns), n(snapshot.sessions))),
	};
	const pick = (id: IWrappedVerdict['id'], title: string, tagline: string, ...topics: WrappedInsightTopic[]): IWrappedVerdict => {
		const chosen = [...new Set<WrappedInsightTopic>([...topics, 'days', 'streak', 'peak', 'turns'])].filter(topic => !!evidence[topic]).slice(0, 3);
		return { id, title, tagline, evidence: chosen.map(topic => evidence[topic]!), topics: new Set(chosen) };
	};
	if ((snapshot.peakParallelSessions ?? 0) >= 4) {
		return pick('conductor', localize('wrapped.verdict.conductor', "The Conductor"), localize('wrapped.verdict.conductor.tagline', "Many agents, one baton. You run sessions like an orchestra."), 'parallel', 'peak');
	}
	if (night >= 30) {
		return pick('nightOwl', localize('wrapped.verdict.nightOwl', "The Night Owl"), localize('wrapped.verdict.nightOwl.tagline', "Your best ideas show up after dark."), 'night', 'peak');
	}
	if (early >= 25) {
		return pick('earlyBird', localize('wrapped.verdict.earlyBird', "The Early Bird"), localize('wrapped.verdict.earlyBird.tagline', "Agents warmed up before the coffee did."), 'early', 'peak');
	}
	if (longestMinutes >= 30) {
		return pick('marathoner', localize('wrapped.verdict.marathoner', "The Marathoner"), localize('wrapped.verdict.marathoner.tagline', "You hand agents the big jobs and let them run."), 'longest');
	}
	if (daysShare >= 50 || snapshot.longestStreak >= 7) {
		return pick('dailyDriver', localize('wrapped.verdict.dailyDriver', "The Daily Driver"), localize('wrapped.verdict.dailyDriver.tagline', "Day after day, the agents stay busy."), 'days', 'streak');
	}
	if (weekend >= 40) {
		return pick('weekendWarrior', localize('wrapped.verdict.weekendWarrior', "The Weekend Warrior"), localize('wrapped.verdict.weekendWarrior.tagline', "Side projects don't build themselves."), 'weekend');
	}
	return pick('explorer', localize('wrapped.verdict.explorer', "The Explorer"), localize('wrapped.verdict.explorer.tagline', "Trying things, poking around, seeing what agents can do."), 'turns');
}

/** Short, derived sentences for the Summary. Aggregate numbers only. */
export function wrappedFunFacts(snapshot: IWrappedSnapshot, github?: IWrappedGitHub, skip: ReadonlySet<WrappedInsightTopic> = new Set()): readonly IWrappedStat[] {
	if (!snapshot.turns) {
		const editor = snapshot.editor;
		if (!editor?.saves) {
			return [];
		}
		const daysShare = share(editor.activeDays, elapsedDays(snapshot));
		const weekday = editor.weekdays.indexOf(Math.max(...editor.weekdays));
		const peak = formatHour(peakOf(editor.hours));
		const facts: [WrappedInsightTopic | undefined, IWrappedStat | false][] = [
			['days', stat(percentValue(daysShare), localize('wrapped.funFact.stat.editorDays', "of days you saved something"), localize('wrapped.funFact.editorDays', "You saved something on {0}% of days", daysShare))],
			['streak', editor.longestStreak > 1 && stat(formatWrappedNumber(editor.longestStreak), localize('wrapped.funFact.stat.streak', "days in a row"), localize('wrapped.funFact.streak', "Longest streak was {0} days in a row", formatWrappedNumber(editor.longestStreak)))],
			[undefined, stat(formatWeekday(weekday), localize('wrapped.funFact.stat.saveWeekday', "is your day: {0} saves", formatWrappedNumber(editor.weekdays[weekday])), localize('wrapped.funFact.saveWeekday', "{0} is your day: {1} saves", formatWeekday(weekday), formatWrappedNumber(editor.weekdays[weekday])))],
			['peak', stat(peak, localize('wrapped.funFact.stat.savePeak', "is when you save the most"), localize('wrapped.funFact.savePeak', "You save the most at {0}", peak))],
			[undefined, stat(formatWrappedNumber(Math.round(editor.saves / editor.files * 10) / 10), localize('wrapped.funFact.stat.savesPerFile', "saves per file, on average"), localize('wrapped.funFact.savesPerFile', "Each file got {0} saves, on average", formatWrappedNumber(Math.round(editor.saves / editor.files * 10) / 10)))],
		];
		return facts.filter(([topic, fact]) => !!fact && !(topic && skip.has(topic))).map(([, fact]) => fact as IWrappedStat);
	}
	const n = formatWrappedNumber;
	const days = elapsedDays(snapshot);
	const weekday = busiestWeekday(snapshot);
	const daysShare = share(snapshot.activeDays, days);
	const cadence = formatWrappedDuration(days * 86_400_000 / snapshot.turns);
	const peak = formatHour(peakHour(snapshot));
	const merged = github?.pullRequestsOpened ? share(github.pullRequestsMerged, github.pullRequestsOpened) : undefined;
	const facts: [WrappedInsightTopic | undefined, IWrappedStat | false | undefined][] = [
		['days', stat(percentValue(daysShare), localize('wrapped.funFact.stat.days', "of days you showed up"), localize('wrapped.funFact.days', "You showed up on {0}% of days", daysShare))],
		[undefined, stat(cadence, localize('wrapped.funFact.stat.cadence', "between turns, on average"), localize('wrapped.funFact.cadence', "That's a turn every {0}", cadence))],
		['streak', snapshot.longestStreak > 1 && stat(n(snapshot.longestStreak), localize('wrapped.funFact.stat.streak', "days in a row"), localize('wrapped.funFact.streak', "Longest streak was {0} days in a row", n(snapshot.longestStreak)))],
		[undefined, stat(formatWeekday(weekday), localize('wrapped.funFact.stat.weekday', "is your day: {0} turns", n(snapshot.weekdays[weekday])), localize('wrapped.funFact.weekday', "{0} is your day: {1} turns", formatWeekday(weekday), n(snapshot.weekdays[weekday])))],
		['peak', stat(peak, localize('wrapped.funFact.stat.peak', "is when your turn clock peaks"), localize('wrapped.funFact.peak', "Your turn clock peaks at {0}", peak))],
		['parallel', !!snapshot.peakParallelSessions && snapshot.peakParallelSessions > 1 && stat(n(snapshot.peakParallelSessions), localize('wrapped.funFact.stat.parallel', "sessions at once at your busiest"), localize('wrapped.funFact.parallel', "At your busiest, {0} sessions ran at once", n(snapshot.peakParallelSessions)))],
		[undefined, merged !== undefined && stat(percentValue(merged), localize('wrapped.funFact.stat.merged', "of your pull requests merged"), localize('wrapped.funFact.merged', "{0}% of the pull requests you opened got merged", merged))],
	];
	return facts.filter(([topic, fact]) => !!fact && !(topic && skip.has(topic))).map(([, fact]) => fact as IWrappedStat);
}

function rhythmTitle(hour: number): string {
	if (hour >= 5 && hour < 12) {
		return localize('wrapped.rhythm.morning', "Early bird.");
	}
	if (hour >= 12 && hour < 18) {
		return localize('wrapped.rhythm.afternoon', "Afternoon ace.");
	}
	if (hour >= 18 && hour < 22) {
		return localize('wrapped.rhythm.evening', "Evening flow.");
	}
	return localize('wrapped.rhythm.night', "Night owl.");
}

type WrappedFactFactory = (amount: number, label: string) => IWrappedFact;
type WrappedRatioFactory = (part: number, whole: number, label: string) => IWrappedFact;

/** Chapters built from local editor activity, so people who never use AI still get a recap. */
function editorChapters(editor: IWrappedEditorSnapshot | undefined, fact: WrappedFactFactory, average: WrappedRatioFactory, percent: WrappedRatioFactory, hasAgentProjects: boolean): IWrappedChapter[] {
	if (!editor) {
		return [];
	}
	const chapters: IWrappedChapter[] = [];
	if (editor.saves) {
		chapters.push(...savedEditorChapters(editor, fact, average, percent));
	}
	if (editor.git) {
		chapters.push(commitsChapter(editor.git, fact, average));
	}
	const n = formatWrappedNumber;
	const projects = editor.projects;
	if (!hasAgentProjects && projects?.length) {
		chapters.push({
			id: 'projects', label: localize('wrapped.chapter.projects', "Your Projects"),
			title: localize('wrapped.projects.title', "Home base: {0}", projects[0].name),
			value: n(projects.length), amount: projects.length,
			caption: localize('wrapped.projects.editorCaption', "folders and repositories you worked in"),
			ranking: projects, rankingUnit: 'days',
			facts: [
				fact(projects[0].count, localize('wrapped.fact.projectDays', "days in your home base")),
				fact(projects.filter(item => item.count >= 7).length, localize('wrapped.fact.projectRegularDays', "projects worked in on 7 or more days")),
			],
			details: [localize('wrapped.projects.editorNote', "Ranked by days with a save recorded in local file history or one of your commits, counted toward the innermost open, recent, or git folder that contains it. Folders with the same name are combined. Project names stay on this page and are excluded from exports.")],
		});
	}
	const recent = editor.recentLanguages;
	const workspace = editor.recentLanguagesSource === 'workspace';
	if (!chapters.some(chapter => chapter.id === 'languages') && !editor.usage?.languages.length && recent?.length) {
		chapters.push({
			id: 'languages', label: localize('wrapped.chapter.languages', "Your Languages"),
			title: localize('wrapped.languages.title', "Fluent in {0}.", recent[0].name),
			value: n(recent.length), amount: recent.length,
			caption: workspace
				? localize('wrapped.languages.workspaceCaption', "languages across the files in your workspace")
				: localize('wrapped.languages.recentCaption', "languages across your recently opened files"),
			ranking: recent,
			facts: [fact(recent[0].count, workspace
				? localize('wrapped.fact.languageWorkspaceFiles', "workspace files in your top language")
				: localize('wrapped.fact.languageRecentFiles', "recent files in your top language"))],
			details: [workspace
				? localize('wrapped.languages.workspaceNote', "Ranked by files in the open workspace, using the language VS Code detects from each file name. Open and edit files to rank languages by your own activity. Plain text is not counted.")
				: localize('wrapped.languages.recentNote', "Ranked by recently opened files, using the language VS Code detects from each file name. Plain text is not counted.")],
		});
	}
	const usage = editor.usage;
	if (!usage) {
		return chapters;
	}
	const tracked = localize('wrapped.usage.note', "Tracked on this device since {0}. Nothing leaves your machine.", new Date(usage.since).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }));
	const sum = (ranking: readonly IWrappedRanking[]) => ranking.reduce((total, item) => total + item.count, 0);
	if (!chapters.some(chapter => chapter.id === 'languages') && usage.languages.length) {
		const leader = usage.languages[0];
		chapters.push({
			id: 'languages', label: localize('wrapped.chapter.languages', "Your Languages"),
			title: localize('wrapped.languages.title', "Fluent in {0}.", leader.name),
			value: n(usage.languages.length), amount: usage.languages.length,
			caption: localize('wrapped.languages.timeCaption', "languages you spent time editing"),
			ranking: usage.languages, rankingUnit: 'minutes',
			facts: [
				{ value: formatWrappedMinutes(leader.count), label: localize('wrapped.fact.languageTime', "in your top language") },
				percent(leader.count, sum(usage.languages), localize('wrapped.fact.languageTimeShare', "of your editing time")),
			],
			details: [localize('wrapped.languages.timeNote', "Ranked by time with a focused editor in each language. Plain text is not counted."), tracked],
		});
	}
	if (usage.extensions.length) {
		const leader = usage.extensions[0];
		chapters.push({
			id: 'extensions', label: localize('wrapped.chapter.extensions', "Your Extensions"),
			title: localize('wrapped.extensions.title', "Powered by {0}.", leader.name),
			value: n(usage.extensions.length), amount: usage.extensions.length,
			caption: localize('wrapped.extensions.caption', "extensions that pitched in"),
			ranking: usage.extensions, rankingUnit: 'days',
			facts: [
				fact(leader.count, localize('wrapped.fact.extensionDays', "days your top extension was active")),
				fact(usage.extensions.filter(item => item.count >= 7).length, localize('wrapped.fact.extensionRegulars', "extensions active on 7 or more days")),
			],
			details: [localize('wrapped.extensions.note', "Ranked by days each extension was active. Built-in extensions appear only when no installed extension has run."), tracked],
		});
	}
	return chapters;
}

/** Whether there is anything to recap: chat turns, saves, commits, or tracked editor usage. */
export function hasWrappedActivity(snapshot: IWrappedSnapshot): boolean {
	const editor = snapshot.editor;
	return !!snapshot.turns || !!editor && (!!editor.saves || !!editor.git?.commits || !!editor.usage?.languages.length || !!editor.usage?.extensions.length || !!editor.recentLanguages?.length || !!editor.projects?.length);
}

function commitsChapter(git: IWrappedGitActivity, fact: WrappedFactFactory, average: WrappedRatioFactory): IWrappedChapter {
	const n = formatWrappedNumber;
	const weekday = git.weekdays.indexOf(Math.max(...git.weekdays));
	const facts: IWrappedFact[] = [
		fact(git.insertions, localize('wrapped.fact.linesAdded', "lines of code added")),
		...(git.biggestDay ? [{
			value: formatWrappedDay(git.biggestDay.date),
			label: localize('wrapped.fact.biggestDay', "your biggest day: {0} lines added", n(git.biggestDay.count)),
		}] : []),
		fact(git.longestStreak, localize('wrapped.fact.commitStreak', "days in a row with a commit, your longest streak")),
		{ value: formatWeekday(weekday), label: localize('wrapped.fact.commitWeekday', "your favorite day to commit") },
		average(git.commits, git.activeDays, localize('wrapped.fact.commitsPerDay', "commits per active day, on average")),
		fact(git.activeDays, localize('wrapped.fact.commitDays', "days with at least one commit")),
	];
	return {
		id: 'commits', label: localize('wrapped.chapter.commits', "Your Commits"),
		title: git.insertions >= git.deletions
			? localize('wrapped.commits.title', "Committed to the craft.")
			: localize('wrapped.commits.titleCleanup', "Less is more."),
		value: n(git.commits), amount: git.commits,
		caption: localize('wrapped.commits.caption', "commits you authored on {0} different days", n(git.activeDays)),
		split: [
			fact(git.insertions, localize('wrapped.split.added', "lines added")),
			fact(git.deletions, localize('wrapped.split.removed', "lines removed")),
		],
		facts,
		details: [
			localize('wrapped.commits.lines', "{0} lines added · {1} lines removed", n(git.insertions), n(git.deletions)),
			localize('wrapped.commits.note', "Counted from commits by your git author email on the current branch of repositories open in this window, up to 2,000 recent commits each. Lines are what git reports as changed, including generated files. Repository names, commit messages and files are never shown."),
		],
	};
}

function formatWrappedDay(date: number): string {
	return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function savedEditorChapters(editor: IWrappedEditorSnapshot, fact: WrappedFactFactory, average: WrappedRatioFactory, percent: WrappedRatioFactory): IWrappedChapter[] {
	const n = formatWrappedNumber;
	const chapters: IWrappedChapter[] = [{
		id: 'editor', label: localize('wrapped.chapter.editor', "Your Editor Year"),
		title: localize('wrapped.editor.title', "Saved and shipped."),
		value: n(editor.saves), amount: editor.saves,
		caption: localize('wrapped.editor.caption', "saves across {0} files on {1} different days", n(editor.files), n(editor.activeDays)),
		facts: [
			fact(editor.files, localize('wrapped.fact.files', "distinct files saved")),
			fact(editor.activeDays, localize('wrapped.fact.editorDays', "days with at least one save")),
			fact(editor.longestStreak, localize('wrapped.fact.editorStreak', "days in a row, your longest streak")),
			average(editor.saves, editor.activeDays, localize('wrapped.fact.savesPerDay', "saves per active day, on average")),
		],
		details: [localize('wrapped.editor.note', "Counted from the local file history on this device. Local history keeps a limited number of saves per file, so older or frequent saves may be missing. File names and contents are never shown.")],
	}];
	const peak = peakOf(editor.hours);
	const weekday = editor.weekdays.indexOf(Math.max(...editor.weekdays));
	chapters.push({
		id: 'editorRhythm', label: localize('wrapped.chapter.editorRhythm', "Your Editing Rhythm"),
		title: rhythmTitle(peak),
		value: formatHour(peak),
		caption: localize('wrapped.editorRhythm.caption', "local hour when you saved the most"),
		hours: editor.hours,
		hoursKind: 'saves',
		facts: [
			fact(editor.hours[peak] ?? 0, localize('wrapped.fact.peakSaves', "saves in your busiest hour")),
			{ value: formatWeekday(weekday), label: localize('wrapped.fact.weekday', "your busiest day of the week") },
			percent(editor.hours.reduce((total, count, hour) => hour >= 18 || hour < 6 ? total + count : total, 0), editor.saves, localize('wrapped.fact.afterHoursSaves', "of saves between 18:00 and 06:00")),
			percent(editor.weekdays[0] + editor.weekdays[6], editor.saves, localize('wrapped.fact.weekendSaves', "of saves on the weekend")),
		],
		details: [localize('wrapped.editorRhythm.note', "Counts saves, not time at your keyboard.")],
	});
	if (editor.languages.length) {
		const leader = editor.languages[0];
		const total = editor.languages.reduce((sum, item) => sum + item.count, 0);
		chapters.push({
			id: 'languages', label: localize('wrapped.chapter.languages', "Your Languages"),
			title: localize('wrapped.languages.title', "Fluent in {0}.", leader.name),
			value: n(editor.languages.length), amount: editor.languages.length,
			caption: localize('wrapped.languages.caption', "languages across the files you saved"),
			ranking: editor.languages,
			facts: [
				fact(leader.count, localize('wrapped.fact.languageLeader', "files in your top language")),
				percent(leader.count, total, localize('wrapped.fact.languageShare', "of files with a known language")),
				fact(editor.languages.filter(item => item.count >= 10).length, localize('wrapped.fact.languageRegulars', "languages with 10 or more files")),
			],
			details: [localize('wrapped.languages.note', "Ranked by distinct files saved, using the language VS Code detects from each file name. Plain text is not counted.")],
		});
	}
	return chapters;
}

export function wrappedChapters(snapshot: IWrappedSnapshot, github?: IWrappedGitHub, blobby?: IWrappedBlobby, options: IWrappedChapterOptions = {}): readonly IWrappedChapter[] {
	const n = formatWrappedNumber;
	if (!hasWrappedActivity(snapshot)) {
		return [];
	}
	const fact = (amount: number, label: string): IWrappedFact => ({ value: n(amount), label, amount });
	const average = (total: number, count: number, label: string): IWrappedFact => ({ value: n(count ? Math.round(total / count * 10) / 10 : 0), label });
	const percent = (part: number, whole: number, label: string): IWrappedFact => ({ value: localize('wrapped.percent', "{0}%", whole ? formatSplitShare(part / whole * 100) : '0'), label });
	const sum = (ranking: readonly IWrappedRanking[]) => ranking.reduce((total, item) => total + item.count, 0);
	const sumHours = (hours: readonly number[]) => hours.reduce((total, count) => total + count, 0);
	const leaderFacts = (ranking: readonly IWrappedRanking[], leaderLabel: string, shareLabel: string, totalLabel: string, regularsLabel: string): IWrappedFact[] => {
		const total = sum(ranking);
		return ranking.length ? [
			fact(ranking[0].count, leaderLabel),
			percent(ranking[0].count, total, shareLabel),
			fact(total, totalLabel),
			fact(ranking.filter(item => item.count >= 10).length, regularsLabel),
		] : [];
	};
	const chapters: IWrappedChapter[] = [];
	if (snapshot.turns) {
		chapters.push({
			id: 'year', label: localize('wrapped.chapter.year', "Your Year"),
			title: localize('wrapped.year.title', "You showed up."),
			value: n(snapshot.turns), amount: snapshot.turns,
			caption: localize('wrapped.year.caption', "recorded chat turns across {0} sessions on {1} different days", n(snapshot.sessions), n(snapshot.activeDays)),
			facts: [
				fact(snapshot.sessions, localize('wrapped.fact.sessions', "sessions started")),
				fact(snapshot.longestStreak, localize('wrapped.fact.streak', "days in a row, your longest streak")),
				fact(snapshot.activeDays, localize('wrapped.fact.activeDays', "days with agent activity")),
				average(snapshot.turns, snapshot.activeDays, localize('wrapped.fact.turnsPerDay', "turns per active day, on average")),
			],
			details: [
				localize('wrapped.year.note', "A look back at the history still on this device. Every number here comes from recorded activity, not an estimate of your productivity."),
			],
		});
		if (snapshot.tokenTurns) {
			const total = snapshot.inputTokens + snapshot.outputTokens;
			chapters.push({
				id: 'tokens', label: localize('wrapped.chapter.tokens', "Token Footprint"),
				title: localize('wrapped.tokens.title', "Big thinking."),
				value: formatWrappedCompact(total), amount: total, format: formatWrappedCompact,
				caption: localize('wrapped.tokens.caption', "input and output tokens recorded across {0} turns", n(snapshot.tokenTurns)),
				split: [
					fact(snapshot.inputTokens, localize('wrapped.split.input', "input")),
					fact(snapshot.outputTokens, localize('wrapped.split.output', "output")),
				],
				facts: [
					{ value: formatWrappedCompact(snapshot.inputTokens), label: localize('wrapped.fact.input', "input tokens sent to models") },
					{ value: formatWrappedCompact(snapshot.outputTokens), label: localize('wrapped.fact.output', "output tokens generated") },
					{ value: formatWrappedCompact(snapshot.cachedTokens), label: localize('wrapped.fact.cached', "cache-read tokens, counted separately") },
					{ value: formatWrappedCompact(Math.round(total / snapshot.tokenTurns)), label: localize('wrapped.fact.tokensPerTurn', "tokens per turn, on average") },
				],
				details: [
					localize('wrapped.tokens.exact', "{0} recorded input + output tokens", n(total)),
					localize('wrapped.tokens.split', "{0} input · {1} output", n(snapshot.inputTokens), n(snapshot.outputTokens)),
					localize('wrapped.tokens.cache', "{0} cache-read tokens reported separately. Cache accounting varies by source; cache reads are not added to the figure above.", n(snapshot.cachedTokens)),
					localize('wrapped.tokenCoverage', "Whole-turn usage recorded for {0} of {1} turns.", n(snapshot.tokenTurns), n(snapshot.turns)),
					localize('wrapped.tokens.note', "Latest-call-only usage is excluded. Tokens are not cost or credits."),
				],
			});
		}
		const peak = peakHour(snapshot);
		chapters.push({
			id: 'rhythm', label: localize('wrapped.chapter.rhythm', "Your Rhythm"),
			title: rhythmTitle(peak),
			value: formatHour(peak),
			caption: snapshot.peakParallelSessions === undefined
				? localize('wrapped.rhythm.caption', "local hour when the most turns started")
				: localize('wrapped.rhythm.captionParallel', "local hour when the most turns started · up to {0} sessions active at once", n(snapshot.peakParallelSessions)),
			hours: snapshot.hours,
			facts: [
				...(snapshot.peakParallelSessions === undefined ? [] : [fact(snapshot.peakParallelSessions, localize('wrapped.fact.parallel', "sessions running at once, at peak"))]),
				fact(snapshot.hours[peak] ?? 0, localize('wrapped.fact.peakTurns', "turns started in your busiest hour")),
				{ value: formatWeekday(busiestWeekday(snapshot)), label: localize('wrapped.fact.weekday', "your busiest day of the week") },
				percent(snapshot.hours.reduce((total, count, hour) => hour >= 18 || hour < 6 ? total + count : total, 0), sumHours(snapshot.hours), localize('wrapped.fact.afterHours', "of turns started between 18:00 and 06:00")),
			],
			details: [
				snapshot.peakParallelSessions === undefined
					? localize('wrapped.rhythm.noIntervals', "Parallel-session activity is unavailable: retained history has no trustworthy completed wall-clock intervals.")
					: localize('wrapped.rhythm.parallel', "{0} peak parallel sessions · intervals recorded for {1} of {2} turns.", n(snapshot.peakParallelSessions), n(snapshot.timedTurns), n(snapshot.turns)),
				localize('wrapped.rhythm.note', "Counts turn starts, not time at your keyboard. Parallelism counts overlapping recorded sessions, not idle chats."),
			],
		});
		if (snapshot.longestTurnMs !== undefined) {
			chapters.push({
				id: 'longest', label: localize('wrapped.chapter.longest', "The Long Run"),
				title: localize('wrapped.longest.title', "Marathon mode."),
				value: formatWrappedDuration(snapshot.longestTurnMs),
				caption: localize('wrapped.longest.caption', "longest recorded duration for a completed turn"),
				facts: [
					fact(snapshot.timedTurns, localize('wrapped.fact.timedTurns', "completed turns with a recorded duration")),
					average(snapshot.turns, snapshot.sessions, localize('wrapped.fact.turnsPerSession', "turns per session, on average")),
					...(snapshot.peakParallelSessions === undefined ? [] : [fact(snapshot.peakParallelSessions, localize('wrapped.fact.parallel', "sessions running at once, at peak"))]),
					fact(snapshot.sessions, localize('wrapped.fact.sessions', "sessions started")),
				],
				details: [localize('wrapped.longest.note', "Uses the source's recorded turn duration. Canceled, unfinished, and undated turns are excluded. This is not a measure of active human work.")],
			});
		}
		if (snapshot.models.length) {
			const leader = snapshot.models[0];
			const ranking = snapshot.models.map(model => {
				const name = model.displayName ?? model.id;
				return {
					name: model.attribution === 'reported'
						? localize('wrapped.model.reported', "{0} (reported)", name)
						: localize('wrapped.model.selected', "{0} (selected)", name),
					count: model.count,
				};
			});
			chapters.push({
				id: 'models', label: localize('wrapped.chapter.models', "Model Rotation"),
				title: localize('wrapped.models.title', "Your #1: {0}", leader.displayName ?? leader.id),
				value: n(snapshot.models.length), amount: snapshot.models.length,
				caption: localize('wrapped.models.caption', "distinct model labels, as selected or reported"),
				ranking,
				facts: leaderFacts(ranking, localize('wrapped.fact.modelLeader', "turns with your #1 model"), localize('wrapped.fact.modelShare', "of attributed turns went to it"), localize('wrapped.fact.modelTotal', "turns with a known model"), localize('wrapped.fact.modelRegulars', "models used for 10 or more turns")),
				details: [localize('wrapped.models.note', "Ranked by recorded turns with model attribution. Selected models and reported serving models are labeled separately. The catalog provides display names, not guesses about which model Auto used.")],
			});
		}
		if (snapshot.skills.length || snapshot.mcpServers.length) {
			const ranking = [
				...snapshot.skills.flatMap(item => {
					const name = item.name.trim();
					if (!isReadableToolkitName(name)) {
						return [];
					}
					const displayName = formatToolkitName(name);
					return [{ ...item, displayName, label: localize('wrapped.toolkit.skill', "{0} · skill references", displayName) }];
				}),
				...snapshot.mcpServers.flatMap(item => {
					const name = item.name.trim();
					let displayName = item.displayName?.trim() ?? '';
					if (!isReadableToolkitName(displayName)) {
						if (!isReadableToolkitName(name)) {
							return [];
						}
						if (name === 'github-mcp-server') {
							displayName = localize('wrapped.toolkit.github', "GitHub");
						} else {
							displayName = formatToolkitName(name);
						}
					}
					return [{ ...item, displayName, label: localize('wrapped.toolkit.mcp', "{0} · MCP calls", displayName) }];
				}),
			].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
			const skillReferences = sum(snapshot.skills);
			const mcpCalls = sum(snapshot.mcpServers);
			const total = skillReferences + mcpCalls;
			chapters.push({
				id: 'toolkit', label: localize('wrapped.chapter.toolkit', "Your Toolkit"),
				title: ranking.length ? localize('wrapped.toolkit.title', "Powered by {0}", ranking[0].displayName) : localize('wrapped.toolkit.titleNoNames', "Tools of the trade"),
				value: n(total), amount: total,
				caption: localize('wrapped.toolkit.caption', "recorded skill references and MCP server calls"),
				ranking: ranking.length ? ranking.map(({ label, count }) => ({ name: label, count })) : undefined,
				facts: [
					fact(skillReferences, localize('wrapped.fact.skillRefs', "skill references")),
					fact(snapshot.skills.length, localize('wrapped.fact.skills', "distinct skills referenced")),
					fact(mcpCalls, localize('wrapped.fact.mcpCalls', "MCP server calls")),
					fact(snapshot.mcpServers.length, localize('wrapped.fact.mcpServers', "distinct MCP servers called")),
				],
				details: [
					localize('wrapped.toolkit.note', "Structured historical attribution only. Skill references do not prove execution. Server and skill names stay on this page and are excluded from exports."),
					...(ranking.length < snapshot.skills.length + snapshot.mcpServers.length ? [localize('wrapped.toolkit.rankingNote', "Totals include tools without a readable name, which are omitted from the ranking.")] : []),
				],
			});
		}
		if (snapshot.projects.length) {
			chapters.push({
				id: 'projects', label: localize('wrapped.chapter.projects', "Your Projects"),
				title: localize('wrapped.projects.title', "Home base: {0}", snapshot.projects[0].name),
				value: n(snapshot.projects.length), amount: snapshot.projects.length,
				caption: localize('wrapped.projects.caption', "repositories and folders you worked in with an agent"),
				ranking: snapshot.projects,
				facts: leaderFacts(snapshot.projects, localize('wrapped.fact.projectLeader', "sessions in your home base"), localize('wrapped.fact.projectShare', "of project sessions happened there"), localize('wrapped.fact.projectTotal', "sessions inside a project"), localize('wrapped.fact.projectRegulars', "projects with 10 or more sessions")),
				details: [localize('wrapped.projects.note', "Ranked by sessions with recorded turns. A project is the session's GitHub repository, or its git folder name when no repository was recorded. Sessions outside a git repository are not counted. Project names stay on this page and are excluded from exports.")],
			});
		}
	}
	chapters.push(...editorChapters(snapshot.editor, fact, average, percent, !!snapshot.turns && snapshot.projects.length > 0));
	if (github) {
		chapters.push({
			id: 'github', label: localize('wrapped.chapter.github', "Your GitHub Year"),
			title: localize('wrapped.github.title', "Shipped it."),
			value: n(github.pullRequestsMerged), amount: github.pullRequestsMerged,
			caption: localize('wrapped.github.caption2', "pull requests merged by @{0} this year", github.login),
			ranking: github.repositories,
			facts: [
				fact(github.pullRequestsOpened, localize('wrapped.fact.prsOpened', "pull requests opened")),
				fact(github.pullRequestsReviewed, localize('wrapped.fact.prsReviewed', "pull requests reviewed for others")),
				fact(github.issuesOpened, localize('wrapped.fact.issues', "issues opened")),
				percent(github.pullRequestsMerged, github.pullRequestsOpened, localize('wrapped.fact.mergeRate', "of opened pull requests merged")),
			],
			details: [
				localize('wrapped.github.note', "Totals come from GitHub search for {0} and include only what your signed-in account can see. Repositories are ranked by pull requests opened, from up to the 100 most relevant results. Your username and repository names stay on this page and are excluded from exports.", snapshot.year),
			],
		});
	}
	if (blobby) {
		chapters.push({
			id: 'blobby', label: localize('wrapped.chapter.blobby', "Blobby's Closet"),
			title: !blobby.enabled
				? localize('wrapped.blobby.titleOff', "Meet your new friend.")
				: blobby.total && blobby.unlocked === blobby.total
					? localize('wrapped.blobby.titleAll', "Best friends, fully dressed.")
					: blobby.unlocked
						? localize('wrapped.blobby.title', "Your new friend dressed up.")
						: localize('wrapped.blobby.titleNone', "You made a new friend."),
			value: n(blobby.unlocked), amount: blobby.unlocked,
			caption: blobby.enabled
				? localize('wrapped.blobby.caption', "of {0} Blobby accessories unlocked through pet achievements", n(blobby.total))
				: localize('wrapped.blobby.captionOff', "of {0} Blobby accessories unlocked. Turn on Blobby, your chat pet, and unlock accessories as you reach chat milestones.", n(blobby.total)),
			details: [localize('wrapped.blobby.note', "Counts achievements that grant an accessory. Color unlocks are not included. This is your all-time total, not just this year.")],
			facts: [
				fact(blobby.total, localize('wrapped.fact.blobbyTotal', "accessories in Blobby's closet")),
				fact(Math.max(0, blobby.total - blobby.unlocked), localize('wrapped.fact.blobbyLeft', "still waiting to be unlocked")),
				percent(blobby.unlocked, blobby.total, localize('wrapped.fact.blobbyShare', "of the closet unlocked")),
			],
			action: blobby.enabled ? undefined : { id: 'enableBlobby', label: localize('wrapped.blobby.enable', "Enable Blobby") },
		});
	}
	if (!snapshot.turns && options.suggestChat) {
		const locked = 6;
		chapters.push({
			id: 'tryChat', label: localize('wrapped.chapter.tryChat', "Unlock More"),
			title: localize('wrapped.tryChat.title', "There's more to your story."),
			value: n(locked), amount: locked,
			caption: localize('wrapped.tryChat.caption', "more chapters waiting. Try Chat to see your tokens, models, tools, longest run, busiest hours and verdict next time."),
			details: [localize('wrapped.tryChat.note', "Chapters about Chat appear once you have used Chat this year. Everything is computed on this device.")],
			action: { id: 'openChat', label: localize('wrapped.tryChat.open', "Open Chat") },
		});
	}
	const verdict = wrappedVerdict(snapshot);
	chapters.push({
		id: 'summary', label: localize('wrapped.chapter.summary', "Your Summary"),
		title: localize('wrapped.summary.heading', "That's a wrap."),
		value: String(snapshot.year),
		caption: localize('wrapped.summary.caption', "your year at a glance"),
		details: [
			...(verdict ? [localize('wrapped.verdict.text', "You are {0}. {1}", verdict.title, verdict.tagline), ...verdict.evidence.map(item => item.text)] : []),
			...wrappedFunFacts(snapshot, github, verdict?.topics).map(item => item.text),
			...wrappedSummary(snapshot, github, blobby).slice(1),
		],
	});
	return chapters.map(chapter => {
		const learnMore = chapter.learnMore ?? learnMoreFor(chapter.id);
		return learnMore ? { ...chapter, learnMore } : chapter;
	});
}

export function wrappedChapterText(chapter: IWrappedChapter): string {
	return [
		chapter.label, chapter.title, `${chapter.value} ${chapter.caption}`, ...chapter.details,
		...(chapter.split?.map(item => `${item.value} ${item.label}`) ?? []),
		...(chapter.facts?.map(item => `${item.value} ${item.label}`) ?? []),
		...(chapter.ranking?.map(item => `${item.name}: ${formatWrappedRankingCount(chapter, item.count)}`) ?? []),
		...(chapter.hours?.map((count, hour) => chapter.hoursKind === 'saves'
			? localize('wrapped.hour.saveCount', "{0}:00: {1} saves", hour, formatWrappedNumber(count))
			: localize('wrapped.hour.count', "{0}:00: {1} turn starts", hour, formatWrappedNumber(count))) ?? []),
		...(chapter.learnMore ? [localize('wrapped.learnMore.text', "{0}: {1}", chapter.learnMore.label, chapter.learnMore.link)] : []),
	].join('\n');
}
