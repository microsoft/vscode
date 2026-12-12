/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { safeIntl } from '../../../../base/common/date.js';
import { uppercaseFirstLetter } from '../../../../base/common/strings.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IUnwrappedBlobby, IUnwrappedEditorSnapshot, IUnwrappedGitActivity, IUnwrappedGitHub, IUnwrappedRanking, IUnwrappedSnapshot } from '../common/unwrapped.js';

export const unwrappedShareHashtag = '#vscodeunwrapped';

export interface IUnwrappedChapter {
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
	readonly ranking?: readonly IUnwrappedRanking[];
	readonly hours?: readonly number[];
	/** What {@link hours} counts. Defaults to turn starts. */
	readonly hoursKind?: 'turns' | 'saves';
	/** Supporting figures shown as tiles below the chapter's main content. */
	readonly facts?: readonly IUnwrappedFact[];
	/** Parts of the headline value, drawn as a proportional bar. */
	readonly split?: readonly IUnwrappedFact[];
	/** A call to action rendered below the caption. */
	readonly action?: IUnwrappedChapterAction;
	/** How {@link ranking} counts are measured. Defaults to plain counts. */
	readonly rankingUnit?: 'minutes' | 'days';
	/** Documentation that shows how to do more of what the chapter counts. */
	readonly learnMore?: IUnwrappedLearnMore;
}

export interface IUnwrappedLearnMore {
	readonly label: string;
	readonly link: string;
}

const docs = 'https://code.visualstudio.com/docs/';

/** Documentation for each chapter, so every chapter, and especially a sparse one, points to how to do more. */
function learnMoreFor(id: string): IUnwrappedLearnMore | undefined {
	switch (id) {
		case 'year': return { label: localize('unwrapped.learn.chat', "Get started with Chat"), link: `${docs}copilot/overview` };
		case 'tokens': return { label: localize('unwrapped.learn.context', "Learn how context works in Chat"), link: `${docs}copilot/chat/copilot-chat-context` };
		case 'rhythm':
		case 'longest': return { label: localize('unwrapped.learn.agents', "Learn about running agents"), link: `${docs}copilot/agents/overview` };
		case 'models': return { label: localize('unwrapped.learn.models', "Learn about choosing models"), link: `${docs}copilot/customization/language-models` };
		case 'toolkit': return { label: localize('unwrapped.learn.mcp', "Add MCP servers to Chat"), link: `${docs}copilot/customization/mcp-servers` };
		case 'projects': return { label: localize('unwrapped.learn.workspace', "Learn about workspaces"), link: `${docs}editing/workspaces/workspaces` };
		case 'editor': return { label: localize('unwrapped.learn.timeline', "Learn about Local History in the Timeline view"), link: `${docs}getstarted/userinterface#_timeline-view` };
		case 'editorRhythm': return { label: localize('unwrapped.learn.tips', "Discover tips and tricks"), link: `${docs}getstarted/tips-and-tricks` };
		case 'commits': return { label: localize('unwrapped.learn.scm', "Learn about source control in VS Code"), link: `${docs}sourcecontrol/overview` };
		case 'languages': return { label: localize('unwrapped.learn.languages', "Explore language support"), link: `${docs}languages/overview` };
		case 'extensions': return { label: localize('unwrapped.learn.extensions', "Discover more extensions"), link: `${docs}configure/extensions/extension-marketplace` };
		case 'github': return { label: localize('unwrapped.learn.github', "Work with pull requests in VS Code"), link: `${docs}sourcecontrol/github` };
		case 'blobby':
		case 'tryChat': return { label: localize('unwrapped.learn.chatOverview', "Learn more about Chat"), link: `${docs}copilot/overview` };
		default: return undefined;
	}
}

/** Formats a ranking count in the chapter's unit, such as "3h 20m" or "12 days". */
export function formatUnwrappedRankingCount(chapter: IUnwrappedChapter, count: number): string {
	switch (chapter.rankingUnit) {
		case 'minutes': return formatUnwrappedMinutes(count);
		case 'days': return count === 1 ? localize('unwrapped.ranking.day', "1 day") : localize('unwrapped.ranking.days', "{0} days", formatUnwrappedNumber(count));
		default: return formatUnwrappedNumber(count);
	}
}

export interface IUnwrappedFact {
	readonly value: string;
	readonly label: string;
	/** The numeric value behind {@link value}, for proportional rendering. */
	readonly amount?: number;
}

export interface IUnwrappedChapterAction {
	readonly id: 'enableBlobby' | 'openChat';
	readonly label: string;
}

export interface IUnwrappedChapterOptions {
	/** Whether to invite people without chat activity to try Chat. Only interactive views set this. */
	readonly suggestChat?: boolean;
}

/** One privacy-safe dashboard tile. Tiles contain only aggregate numbers, never names. */
export interface IUnwrappedDashboardTile {
	readonly id: string;
	readonly label: string;
	readonly value: string;
}

/** A single-stat social card. Like tiles, cards contain only aggregate numbers and generic headlines. */
export interface IUnwrappedShareCard {
	readonly id: string;
	/** Short name for the card picker. */
	readonly label: string;
	readonly title: string;
	readonly value: string;
	readonly caption: string;
	/** The chapter's supporting facts, numbers and generic labels only. */
	readonly facts: readonly IUnwrappedDashboardTile[];
	/** The by-hour chart drawn under the caption. */
	readonly hours?: { readonly hours: readonly number[]; readonly hoursLabel: string };
	/** The chapter's top five, only for chapters whose names are safe to share, such as languages. */
	readonly ranking?: readonly IUnwrappedShareRankingItem[];
	/** Parts of the headline value, drawn as a proportional bar like the chapter's. */
	readonly split?: readonly IUnwrappedShareRankingItem[];
}

export interface IUnwrappedShareRankingItem {
	readonly name: string;
	readonly value: string;
	readonly amount: number;
}

/** Chapters whose ranking names are safe to share. Models, skills, MCP servers, projects, repositories and extensions are not. */
const shareableRankings = new Set(['languages']);

export interface IUnwrappedDashboard {
	readonly title: string;
	readonly year: number;
	readonly hero: readonly IUnwrappedDashboardTile[];
	readonly tiles: readonly IUnwrappedDashboardTile[];
	readonly cards: readonly IUnwrappedShareCard[];
	readonly hours: readonly number[];
	readonly hoursLabel: string;
	readonly footer: string;
}

export function formatUnwrappedNumber(value: number): string {
	return value.toLocaleString();
}

const compactNumberFormat = safeIntl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export function formatUnwrappedCompact(value: number): string {
	return compactNumberFormat.value.format(value);
}

export function formatUnwrappedDuration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) {
		return localize('unwrapped.duration.seconds', "{0}s", seconds);
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return localize('unwrapped.duration.minutes', "{0}m {1}s", minutes, seconds % 60);
	}
	return localize('unwrapped.duration.hours', "{0}h {1}m", Math.floor(minutes / 60), minutes % 60);
}

/** Formats tracked minutes, such as "45m" or "3h 20m". */
function formatUnwrappedMinutes(minutes: number): string {
	return minutes < 60
		? localize('unwrapped.minutes', "{0}m", minutes)
		: localize('unwrapped.duration.hours', "{0}h {1}m", Math.floor(minutes / 60), minutes % 60);
}

function formatHour(hour: number): string {
	return localize('unwrapped.hour', "{0}:00", String(hour).padStart(2, '0'));
}

function peakOf(hours: readonly number[]): number {
	return hours.indexOf(Math.max(...hours));
}

function peakHour(snapshot: IUnwrappedSnapshot): number {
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

function unwrappedSummaryTitle(year: number): string {
	return localize('unwrapped.summary.title', "VS Code Unwrapped {0}", year);
}

export function unwrappedShareCaption(snapshot: IUnwrappedSnapshot): string {
	const verdict = unwrappedVerdict(snapshot);
	const saves = snapshot.editor?.saves ?? 0;
	return [
		verdict
			? localize('unwrapped.share.captionPersona', "My {0}: {1}", unwrappedSummaryTitle(snapshot.year), verdict.title)
			: unwrappedSummaryTitle(snapshot.year),
		...(snapshot.turns ? [localize('unwrapped.summary.turns', "Recorded chat turns: {0}", formatUnwrappedNumber(snapshot.turns))] : []),
		...(saves ? [localize('unwrapped.summary.saves', "Saves recorded in local file history: {0}", formatUnwrappedNumber(saves))] : []),
		'',
		unwrappedShareHashtag,
	].join('\n');
}

function editorSummary(editor: IUnwrappedEditorSnapshot | undefined): string[] {
	const n = formatUnwrappedNumber;
	if (!editor?.saves) {
		return [];
	}
	return [
		localize('unwrapped.summary.saves', "Saves recorded in local file history: {0}", n(editor.saves)),
		localize('unwrapped.summary.files', "Distinct files saved: {0}", n(editor.files)),
		localize('unwrapped.summary.editorDays', "Days with saves: {0}", n(editor.activeDays)),
		localize('unwrapped.summary.savePeak', "Busiest local hour by saves: {0}", formatHour(peakOf(editor.hours))),
		...(editor.languages.length ? [localize('unwrapped.summary.languages', "Languages saved: {0}", n(editor.languages.length))] : []),
	];
}

/** Sharing deliberately excludes all identifiers and toolkit, model, project, repository, and session labels. */
export function unwrappedSummary(snapshot: IUnwrappedSnapshot, github?: IUnwrappedGitHub, blobby?: IUnwrappedBlobby): readonly string[] {
	const n = formatUnwrappedNumber;
	return [
		unwrappedSummaryTitle(snapshot.year),
		...(snapshot.turns ? [
			localize('unwrapped.summary.turns', "Recorded chat turns: {0}", n(snapshot.turns)),
			...(snapshot.tokenTurns ? [
				localize('unwrapped.summary.tokens', "Recorded input and output tokens: {0}", n(snapshot.inputTokens + snapshot.outputTokens)),
				localize('unwrapped.tokenCoverage', "Whole-turn usage recorded for {0} of {1} turns.", n(snapshot.tokenTurns), n(snapshot.turns)),
			] : []),
			localize('unwrapped.summary.sessions', "Sessions with recorded turns: {0}", n(snapshot.sessions)),
			localize('unwrapped.summary.days', "Days with recorded turns: {0}", n(snapshot.activeDays)),
			localize('unwrapped.summary.peakHour', "Busiest local hour by turn starts: {0}", formatHour(peakHour(snapshot))),
			...(snapshot.peakParallelSessions === undefined ? [] : [
				localize('unwrapped.summary.parallel', "Most sessions active at once in recorded intervals: {0}", n(snapshot.peakParallelSessions)),
			]),
			...(snapshot.longestTurnMs === undefined ? [] : [
				localize('unwrapped.summary.longest', "Longest completed turn with a recorded duration: {0}", formatUnwrappedDuration(snapshot.longestTurnMs)),
			]),
			localize('unwrapped.summary.models', "Distinct selected or reported model labels: {0}", n(snapshot.models.length)),
			...(snapshot.projects.length ? [
				localize('unwrapped.summary.projects', "Repositories and folders with recorded sessions: {0}", n(snapshot.projects.length)),
			] : []),
		] : []),
		...editorSummary(snapshot.editor),
		...(!(snapshot.turns && snapshot.projects.length) && snapshot.editor?.projects?.length ? [
			localize('unwrapped.summary.editorProjects', "Folders and repositories worked in: {0}", n(snapshot.editor.projects.length)),
		] : []),
		...(github ? [
			localize('unwrapped.summary.githubOpened', "GitHub pull requests opened: {0}", n(github.pullRequestsOpened)),
			localize('unwrapped.summary.githubMerged', "GitHub pull requests merged: {0}", n(github.pullRequestsMerged)),
			localize('unwrapped.summary.githubReviewed', "Public pull requests opened this year that you reviewed: {0}", n(github.pullRequestsReviewed)),
			localize('unwrapped.summary.githubIssues', "GitHub issues opened: {0}", n(github.issuesOpened)),
		] : []),
		...(blobby && (blobby.enabled || blobby.unlocked) ? [
			localize('unwrapped.summary.blobby', "Blobby accessories unlocked: {0} of {1}", n(blobby.unlocked), n(blobby.total)),
		] : []),
		localize('unwrapped.summary.scope', "Partial, retained local history only. Not a complete usage or billing record."),
		'',
		unwrappedShareHashtag,
	];
}

/** Builds the shareable dashboard. Like {@link unwrappedSummary}, it contains only aggregate numbers. */
export function unwrappedDashboard(snapshot: IUnwrappedSnapshot, github?: IUnwrappedGitHub, blobby?: IUnwrappedBlobby): IUnwrappedDashboard {
	const n = formatUnwrappedNumber;
	const tile = (id: string, label: string, value: string): IUnwrappedDashboardTile => ({ id, label, value });
	const editor = snapshot.editor?.saves ? snapshot.editor : undefined;
	const sessions = tile('sessions', localize('unwrapped.tile.sessions', "Sessions with Recorded Turns"), n(snapshot.sessions));
	const files = editor && tile('files', localize('unwrapped.tile.files', "Files Saved"), n(editor.files));
	const hero = snapshot.turns ? [
		tile('turns', localize('unwrapped.tile.turns', "Recorded Chat Turns"), n(snapshot.turns)),
		snapshot.tokenTurns
			? tile('tokens', localize('unwrapped.tile.tokens', "Input and Output Tokens"), formatUnwrappedCompact(snapshot.inputTokens + snapshot.outputTokens))
			: sessions,
	] : editor ? [
		tile('saves', localize('unwrapped.tile.saves', "Saves"), n(editor.saves)),
		files!,
	] : [
		...(snapshot.editor?.git ? [tile('commits', localize('unwrapped.tile.commits', "Commits"), n(snapshot.editor.git.commits))] : []),
		...(snapshot.editor?.usage?.languages.length ? [tile('language', localize('unwrapped.tile.language', "Top Language"), snapshot.editor.usage.languages[0].name)] : []),
		...(snapshot.editor?.usage?.extensions.length ? [tile('extensions', localize('unwrapped.tile.extensionsUsed', "Extensions Used"), n(snapshot.editor.usage.extensions.length))] : []),
	].slice(0, 2);
	const tiles = [
		...(snapshot.turns ? [
			...(snapshot.tokenTurns ? [sessions] : []),
			tile('days', localize('unwrapped.tile.days', "Days with Recorded Turns"), n(snapshot.activeDays)),
			tile('peak', localize('unwrapped.tile.peak', "Busiest Local Hour"), formatHour(peakHour(snapshot))),
			...(snapshot.peakParallelSessions === undefined ? [] : [tile('parallel', localize('unwrapped.tile.parallel', "Most Sessions Active at Once"), n(snapshot.peakParallelSessions))]),
			...(snapshot.longestTurnMs === undefined ? [] : [tile('longest', localize('unwrapped.tile.longest', "Longest Completed Turn"), formatUnwrappedDuration(snapshot.longestTurnMs))]),
			tile('models', localize('unwrapped.tile.models', "Recorded Model Labels"), n(snapshot.models.length)),
			...(snapshot.projects.length ? [tile('projects', localize('unwrapped.tile.projects', "Projects with Recorded Sessions"), n(snapshot.projects.length))] : []),
		] : []),
		...(editor ? [
			...(snapshot.turns ? [tile('saves', localize('unwrapped.tile.saves', "Saves"), n(editor.saves))] : []),
			tile('editorDays', localize('unwrapped.tile.editorDays', "Days with Saves"), n(editor.activeDays)),
			...(snapshot.turns ? [] : [tile('savePeak', localize('unwrapped.tile.peak', "Busiest Local Hour"), formatHour(peakOf(editor.hours)))]),
			...(editor.languages.length ? [tile('languages', localize('unwrapped.tile.languages', "Languages Saved"), n(editor.languages.length))] : []),
		] : []),
		...[
			...(snapshot.editor?.git ? [
				tile('commits', localize('unwrapped.tile.commits', "Commits"), n(snapshot.editor.git.commits)),
				tile('linesAdded', localize('unwrapped.tile.linesAdded', "Lines Added"), n(snapshot.editor.git.insertions)),
			] : []),
			...(snapshot.editor?.usage?.languages.length ? [tile('language', localize('unwrapped.tile.language', "Top Language"), snapshot.editor.usage.languages[0].name)] : []),
			...(snapshot.editor?.usage?.extensions.length ? [tile('extensions', localize('unwrapped.tile.extensionsUsed', "Extensions Used"), n(snapshot.editor.usage.extensions.length))] : []),
			...(!(snapshot.turns && snapshot.projects.length) && snapshot.editor?.projects?.length ? [tile('editorProjects', localize('unwrapped.tile.editorProjects', "Projects Worked In"), n(snapshot.editor.projects.length))] : []),
		].filter(item => !hero.some(heroTile => heroTile.id === item.id)),
		...(github ? [
			tile('githubMerged', localize('unwrapped.tile.githubMerged', "GitHub Pull Requests Merged"), n(github.pullRequestsMerged)),
			tile('githubReviewed', localize('unwrapped.tile.githubReviewed', "Public PRs Opened This Year You Reviewed"), n(github.pullRequestsReviewed)),
		] : []),
		...(blobby && (blobby.enabled || blobby.unlocked) ? [tile('blobby', localize('unwrapped.tile.blobby', "Blobby Accessories Unlocked"), localize('unwrapped.tile.blobbyValue', "{0} / {1}", n(blobby.unlocked), n(blobby.total)))] : []),
	];
	const savesChart = !snapshot.turns && editor;
	return {
		title: localize('unwrapped.dashboard.title', "VS Code Unwrapped"),
		year: snapshot.year,
		hero,
		tiles,
		cards: unwrappedShareCards(snapshot, github, blobby),
		hours: savesChart ? editor.hours : snapshot.hours,
		hoursLabel: savesChart ? localize('unwrapped.dashboard.saveHours', "Saves by local hour") : localize('unwrapped.dashboard.hours', "Turn starts by local hour"),
		footer: localize('unwrapped.summary.scope', "Partial, retained local history only. Not a complete usage or billing record."),
	};
}

/** One card per chapter, so exports match the pages. Chapters that name repositories, models, skills, servers or accounts get generic headlines. */
function unwrappedShareCards(snapshot: IUnwrappedSnapshot, github?: IUnwrappedGitHub, blobby?: IUnwrappedBlobby): IUnwrappedShareCard[] {
	const generic: Record<string, { title?: string; caption?: string }> = {
		models: {
			title: snapshot.models.length > 1
				? localize('unwrapped.card.models.title', "Model explorer.")
				: localize('unwrapped.card.models.titleOne', "Found the one."),
		},
		toolkit: { title: localize('unwrapped.card.toolkit.title', "Fully loaded.") },
		projects: { title: localize('unwrapped.card.projects.title', "Spread the love.") },
		github: { caption: localize('unwrapped.card.github.caption', "pull requests merged on GitHub this year") },
		extensions: { title: localize('unwrapped.card.extensions.title', "Fully extended.") },
	};
	return unwrappedChapters(snapshot, github, blobby)
		.filter(chapter => chapter.id !== 'summary' && (chapter.id !== 'blobby' || !!blobby && (blobby.enabled || blobby.unlocked > 0)))
		.map(chapter => ({
			id: chapter.id,
			label: chapter.label,
			title: generic[chapter.id]?.title ?? chapter.title,
			value: chapter.value,
			caption: generic[chapter.id]?.caption ?? chapter.caption,
			facts: (chapter.facts ?? []).map((item, index) => ({ id: `${chapter.id}-${index}`, label: item.label, value: item.value })),
			hours: chapter.hours ? { hours: chapter.hours, hoursLabel: chapter.hoursKind === 'saves' ? localize('unwrapped.dashboard.saveHours', "Saves by local hour") : localize('unwrapped.dashboard.hours', "Turn starts by local hour") } : undefined,
			ranking: chapter.ranking && shareableRankings.has(chapter.id)
				? chapter.ranking.slice(0, 5).map(item => ({ name: item.name, value: formatUnwrappedRankingCount(chapter, item.count), amount: item.count }))
				: undefined,
			split: chapter.split?.every(item => item.amount !== undefined)
				? chapter.split.map(item => ({ name: item.label, value: item.value, amount: item.amount! }))
				: undefined,
		}));
}

/** A playful archetype derived from aggregate stats, with the evidence behind it. */
export interface IUnwrappedVerdict {
	readonly id: 'conductor' | 'nightOwl' | 'earlyBird' | 'marathoner' | 'dailyDriver' | 'weekendWarrior' | 'explorer';
	readonly title: string;
	readonly tagline: string;
	readonly evidence: readonly IUnwrappedStat[];
	/** Stats the evidence already covers, so other insights can avoid repeating them. */
	readonly topics: ReadonlySet<UnwrappedInsightTopic>;
}

/** A headline value with a short label, plus a full sentence for text exports and screen readers. */
export interface IUnwrappedStat {
	readonly value: string;
	readonly label: string;
	readonly text: string;
}

function stat(value: string, label: string, text: string): IUnwrappedStat {
	return { value, label, text };
}

function percentValue(value: number): string {
	return localize('unwrapped.stat.percent', "{0}%", value);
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

type UnwrappedInsightTopic = 'parallel' | 'night' | 'early' | 'longest' | 'days' | 'streak' | 'weekend' | 'peak' | 'turns';

function elapsedDays(snapshot: IUnwrappedSnapshot): number {
	const from = new Date(snapshot.year, 0, 1).getTime();
	const until = Math.min(snapshot.asOf, new Date(snapshot.year + 1, 0, 1).getTime());
	return Math.max(1, Math.ceil((until - from) / 86_400_000));
}

function share(part: number, whole: number): number {
	return whole ? Math.round(part / whole * 100) : 0;
}

function hourShare(snapshot: IUnwrappedSnapshot, includes: (hour: number) => boolean): number {
	return share(snapshot.hours.reduce((total, count, hour) => includes(hour) ? total + count : total, 0), snapshot.turns);
}

function busiestWeekday(snapshot: IUnwrappedSnapshot): number {
	return snapshot.weekdays.indexOf(Math.max(...snapshot.weekdays));
}

function formatWeekday(day: number): string {
	// 2023-01-01 was a Sunday, matching Date.getDay() numbering.
	return new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: 'long' });
}

/** Picks the archetype that best fits the year. Evidence lines contain only aggregate numbers. */
export function unwrappedVerdict(snapshot: IUnwrappedSnapshot): IUnwrappedVerdict | undefined {
	if (!snapshot.turns) {
		return undefined;
	}
	const n = formatUnwrappedNumber;
	const daysShare = share(snapshot.activeDays, elapsedDays(snapshot));
	const night = hourShare(snapshot, hour => hour >= 22 || hour < 5);
	const early = hourShare(snapshot, hour => hour >= 5 && hour < 9);
	const weekend = share(snapshot.weekdays[0] + snapshot.weekdays[6], snapshot.turns);
	const longestMinutes = (snapshot.longestTurnMs ?? 0) / 60_000;
	const evidence: Record<UnwrappedInsightTopic, IUnwrappedStat | undefined> = {
		parallel: snapshot.peakParallelSessions === undefined ? undefined : stat(n(snapshot.peakParallelSessions), localize('unwrapped.verdict.stat.parallel', "sessions running at once"), localize('unwrapped.verdict.ev.parallel', "Up to {0} sessions running at once", n(snapshot.peakParallelSessions))),
		night: stat(percentValue(night), localize('unwrapped.verdict.stat.night', "of turns after dark"), localize('unwrapped.verdict.ev.night', "{0}% of turns started between 22:00 and 05:00", night)),
		early: stat(percentValue(early), localize('unwrapped.verdict.stat.early', "of turns before 09:00"), localize('unwrapped.verdict.ev.early', "{0}% of turns started before 09:00", early)),
		longest: snapshot.longestTurnMs === undefined ? undefined : stat(formatUnwrappedDuration(snapshot.longestTurnMs), localize('unwrapped.verdict.stat.longest', "longest single turn"), localize('unwrapped.verdict.ev.longest', "Longest single turn ran {0}", formatUnwrappedDuration(snapshot.longestTurnMs))),
		days: stat(percentValue(daysShare), localize('unwrapped.verdict.stat.days', "of days active"), localize('unwrapped.verdict.ev.days', "Active on {0}% of days so far this year", daysShare)),
		streak: stat(n(snapshot.longestStreak), localize('unwrapped.verdict.stat.streak', "day streak"), localize('unwrapped.verdict.ev.streak', "Longest streak: {0} days in a row", n(snapshot.longestStreak))),
		weekend: stat(percentValue(weekend), localize('unwrapped.verdict.stat.weekend', "of turns on weekends"), localize('unwrapped.verdict.ev.weekend', "{0}% of turns started on a weekend", weekend)),
		peak: stat(formatHour(peakHour(snapshot)), localize('unwrapped.verdict.stat.peak', "busiest hour"), localize('unwrapped.verdict.ev.peak', "Busiest hour: {0}", formatHour(peakHour(snapshot)))),
		turns: stat(n(snapshot.turns), localize('unwrapped.verdict.stat.turns', "turns across {0} sessions", n(snapshot.sessions)), localize('unwrapped.verdict.ev.turns', "{0} turns across {1} sessions", n(snapshot.turns), n(snapshot.sessions))),
	};
	const pick = (id: IUnwrappedVerdict['id'], title: string, tagline: string, ...topics: UnwrappedInsightTopic[]): IUnwrappedVerdict => {
		const chosen = [...new Set<UnwrappedInsightTopic>([...topics, 'days', 'streak', 'peak', 'turns'])].filter(topic => !!evidence[topic]).slice(0, 3);
		return { id, title, tagline, evidence: chosen.map(topic => evidence[topic]!), topics: new Set(chosen) };
	};
	if ((snapshot.peakParallelSessions ?? 0) >= 4) {
		return pick('conductor', localize('unwrapped.verdict.conductor', "The Conductor"), localize('unwrapped.verdict.conductor.tagline', "Many agents, one baton. You run sessions like an orchestra."), 'parallel', 'peak');
	}
	if (night >= 30) {
		return pick('nightOwl', localize('unwrapped.verdict.nightOwl', "The Night Owl"), localize('unwrapped.verdict.nightOwl.tagline', "Your best ideas show up after dark."), 'night', 'peak');
	}
	if (early >= 25) {
		return pick('earlyBird', localize('unwrapped.verdict.earlyBird', "The Early Bird"), localize('unwrapped.verdict.earlyBird.tagline', "Agents warmed up before the coffee did."), 'early', 'peak');
	}
	if (longestMinutes >= 30) {
		return pick('marathoner', localize('unwrapped.verdict.marathoner', "The Marathoner"), localize('unwrapped.verdict.marathoner.tagline', "You hand agents the big jobs and let them run."), 'longest');
	}
	if (daysShare >= 50 || snapshot.longestStreak >= 7) {
		return pick('dailyDriver', localize('unwrapped.verdict.dailyDriver', "The Daily Driver"), localize('unwrapped.verdict.dailyDriver.tagline', "Day after day, the agents stay busy."), 'days', 'streak');
	}
	if (weekend >= 40) {
		return pick('weekendWarrior', localize('unwrapped.verdict.weekendWarrior', "The Weekend Warrior"), localize('unwrapped.verdict.weekendWarrior.tagline', "Side projects don't build themselves."), 'weekend');
	}
	return pick('explorer', localize('unwrapped.verdict.explorer', "The Explorer"), localize('unwrapped.verdict.explorer.tagline', "Trying things, poking around, seeing what agents can do."), 'turns');
}

/** Short, derived sentences for the Summary. Aggregate numbers only. */
export function unwrappedFunFacts(snapshot: IUnwrappedSnapshot, github?: IUnwrappedGitHub, skip: ReadonlySet<UnwrappedInsightTopic> = new Set()): readonly IUnwrappedStat[] {
	if (!snapshot.turns) {
		const editor = snapshot.editor;
		if (!editor?.saves) {
			return [];
		}
		const daysShare = share(editor.activeDays, elapsedDays(snapshot));
		const weekday = editor.weekdays.indexOf(Math.max(...editor.weekdays));
		const peak = formatHour(peakOf(editor.hours));
		const facts: [UnwrappedInsightTopic | undefined, IUnwrappedStat | false][] = [
			['days', stat(percentValue(daysShare), localize('unwrapped.funFact.stat.editorDays', "of days you saved something"), localize('unwrapped.funFact.editorDays', "You saved something on {0}% of days", daysShare))],
			['streak', editor.longestStreak > 1 && stat(formatUnwrappedNumber(editor.longestStreak), localize('unwrapped.funFact.stat.streak', "days in a row"), localize('unwrapped.funFact.streak', "Longest streak was {0} days in a row", formatUnwrappedNumber(editor.longestStreak)))],
			[undefined, stat(formatWeekday(weekday), localize('unwrapped.funFact.stat.saveWeekday', "is your day: {0} saves", formatUnwrappedNumber(editor.weekdays[weekday])), localize('unwrapped.funFact.saveWeekday', "{0} is your day: {1} saves", formatWeekday(weekday), formatUnwrappedNumber(editor.weekdays[weekday])))],
			['peak', stat(peak, localize('unwrapped.funFact.stat.savePeak', "is when you save the most"), localize('unwrapped.funFact.savePeak', "You save the most at {0}", peak))],
			[undefined, stat(formatUnwrappedNumber(Math.round(editor.saves / editor.files * 10) / 10), localize('unwrapped.funFact.stat.savesPerFile', "saves per file, on average"), localize('unwrapped.funFact.savesPerFile', "Each file got {0} saves, on average", formatUnwrappedNumber(Math.round(editor.saves / editor.files * 10) / 10)))],
		];
		return facts.filter(([topic, fact]) => !!fact && !(topic && skip.has(topic))).map(([, fact]) => fact as IUnwrappedStat);
	}
	const n = formatUnwrappedNumber;
	const days = elapsedDays(snapshot);
	const weekday = busiestWeekday(snapshot);
	const daysShare = share(snapshot.activeDays, days);
	const cadence = formatUnwrappedDuration(days * 86_400_000 / snapshot.turns);
	const peak = formatHour(peakHour(snapshot));
	const facts: [UnwrappedInsightTopic | undefined, IUnwrappedStat | false | undefined][] = [
		['days', stat(percentValue(daysShare), localize('unwrapped.funFact.stat.days', "of days you showed up"), localize('unwrapped.funFact.days', "You showed up on {0}% of days", daysShare))],
		[undefined, stat(cadence, localize('unwrapped.funFact.stat.cadence', "between turns, on average"), localize('unwrapped.funFact.cadence', "That's a turn every {0}", cadence))],
		['streak', snapshot.longestStreak > 1 && stat(n(snapshot.longestStreak), localize('unwrapped.funFact.stat.streak', "days in a row"), localize('unwrapped.funFact.streak', "Longest streak was {0} days in a row", n(snapshot.longestStreak)))],
		[undefined, stat(formatWeekday(weekday), localize('unwrapped.funFact.stat.weekday', "is your day: {0} turns", n(snapshot.weekdays[weekday])), localize('unwrapped.funFact.weekday', "{0} is your day: {1} turns", formatWeekday(weekday), n(snapshot.weekdays[weekday])))],
		['peak', stat(peak, localize('unwrapped.funFact.stat.peak', "is when your turn clock peaks"), localize('unwrapped.funFact.peak', "Your turn clock peaks at {0}", peak))],
		['parallel', !!snapshot.peakParallelSessions && snapshot.peakParallelSessions > 1 && stat(n(snapshot.peakParallelSessions), localize('unwrapped.funFact.stat.parallel', "sessions at once at your busiest"), localize('unwrapped.funFact.parallel', "At your busiest, {0} sessions ran at once", n(snapshot.peakParallelSessions)))],
	];
	return facts.filter(([topic, fact]) => !!fact && !(topic && skip.has(topic))).map(([, fact]) => fact as IUnwrappedStat);
}

function rhythmTitle(hour: number): string {
	if (hour >= 5 && hour < 12) {
		return localize('unwrapped.rhythm.morning', "Early bird.");
	}
	if (hour >= 12 && hour < 18) {
		return localize('unwrapped.rhythm.afternoon', "Afternoon ace.");
	}
	if (hour >= 18 && hour < 22) {
		return localize('unwrapped.rhythm.evening', "Evening flow.");
	}
	return localize('unwrapped.rhythm.night', "Night owl.");
}

type UnwrappedFactFactory = (amount: number, label: string) => IUnwrappedFact;
type UnwrappedRatioFactory = (part: number, whole: number, label: string) => IUnwrappedFact;

/** Chapters built from local editor activity, so people who never use AI still get a recap. */
function editorChapters(editor: IUnwrappedEditorSnapshot | undefined, fact: UnwrappedFactFactory, average: UnwrappedRatioFactory, percent: UnwrappedRatioFactory, hasAgentProjects: boolean): IUnwrappedChapter[] {
	if (!editor) {
		return [];
	}
	const chapters: IUnwrappedChapter[] = [];
	if (editor.saves) {
		chapters.push(...savedEditorChapters(editor, fact, average, percent));
	}
	if (editor.git) {
		chapters.push(commitsChapter(editor.git, fact, average));
	}
	const n = formatUnwrappedNumber;
	const projects = editor.projects;
	if (!hasAgentProjects && projects?.length) {
		chapters.push({
			id: 'projects', label: localize('unwrapped.chapter.projects', "Your Projects"),
			title: localize('unwrapped.projects.title', "Home base: {0}", projects[0].name),
			value: n(projects.length), amount: projects.length,
			caption: localize('unwrapped.projects.editorCaption', "folders and repositories you worked in"),
			ranking: projects, rankingUnit: 'days',
			facts: [
				fact(projects[0].count, localize('unwrapped.fact.projectDays', "days in your home base")),
				fact(projects.filter(item => item.count >= 7).length, localize('unwrapped.fact.projectRegularDays', "projects worked in on 7 or more days")),
			],
			details: [localize('unwrapped.projects.editorNote', "Ranked by days with a save recorded in local file history or one of your commits, counted toward the innermost open, recent, or git folder that contains it. Folders with the same name are combined. Project names stay on this page and are excluded from exports.")],
		});
	}
	const recent = editor.recentLanguages;
	const workspace = editor.recentLanguagesSource === 'workspace';
	if (!chapters.some(chapter => chapter.id === 'languages') && !editor.usage?.languages.length && recent?.length) {
		chapters.push({
			id: 'languages', label: localize('unwrapped.chapter.languages', "Your Languages"),
			title: localize('unwrapped.languages.title', "Fluent in {0}.", recent[0].name),
			value: n(recent.length), amount: recent.length,
			caption: workspace
				? localize('unwrapped.languages.workspaceCaption', "languages across the files in your workspace")
				: localize('unwrapped.languages.recentCaption', "languages across your recently opened files"),
			ranking: recent,
			facts: [fact(recent[0].count, workspace
				? localize('unwrapped.fact.languageWorkspaceFiles', "workspace files in your top language")
				: localize('unwrapped.fact.languageRecentFiles', "recent files in your top language"))],
			details: [workspace
				? localize('unwrapped.languages.workspaceNote', "Ranked by files in the open workspace, using the language VS Code detects from each file name. Open and edit files to rank languages by your own activity. Plain text is not counted.")
				: localize('unwrapped.languages.recentNote', "Ranked by recently opened files, using the language VS Code detects from each file name. Plain text is not counted.")],
		});
	}
	const usage = editor.usage;
	if (!usage) {
		return chapters;
	}
	const tracked = localize('unwrapped.usage.note', "Tracked on this device since {0}. Nothing leaves your machine.", new Date(usage.since).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }));
	const sum = (ranking: readonly IUnwrappedRanking[]) => ranking.reduce((total, item) => total + item.count, 0);
	if (!chapters.some(chapter => chapter.id === 'languages') && usage.languages.length) {
		const leader = usage.languages[0];
		chapters.push({
			id: 'languages', label: localize('unwrapped.chapter.languages', "Your Languages"),
			title: localize('unwrapped.languages.title', "Fluent in {0}.", leader.name),
			value: n(usage.languages.length), amount: usage.languages.length,
			caption: localize('unwrapped.languages.timeCaption', "languages you spent time editing"),
			ranking: usage.languages, rankingUnit: 'minutes',
			facts: [
				{ value: formatUnwrappedMinutes(leader.count), label: localize('unwrapped.fact.languageTime', "in your top language") },
				percent(leader.count, sum(usage.languages), localize('unwrapped.fact.languageTimeShare', "of your editing time")),
			],
			details: [localize('unwrapped.languages.timeNote', "Ranked by time with a focused editor in each language. Plain text is not counted."), tracked],
		});
	}
	if (usage.extensions.length) {
		const leader = usage.extensions[0];
		chapters.push({
			id: 'extensions', label: localize('unwrapped.chapter.extensions', "Your Extensions"),
			title: localize('unwrapped.extensions.title', "Powered by {0}.", leader.name),
			value: n(usage.extensions.length), amount: usage.extensions.length,
			caption: localize('unwrapped.extensions.caption', "extensions that pitched in"),
			ranking: usage.extensions, rankingUnit: 'days',
			facts: [
				fact(leader.count, localize('unwrapped.fact.extensionDays', "days your top extension was active")),
				fact(usage.extensions.filter(item => item.count >= 7).length, localize('unwrapped.fact.extensionRegulars', "extensions active on 7 or more days")),
			],
			details: [localize('unwrapped.extensions.note', "Ranked by days each extension was active. Built-in extensions appear only when no installed extension has run."), tracked],
		});
	}
	return chapters;
}

/** Whether there is anything to recap: chat turns, saves, commits, or tracked editor usage. */
export function hasUnwrappedActivity(snapshot: IUnwrappedSnapshot): boolean {
	const editor = snapshot.editor;
	return !!snapshot.turns || !!editor && (!!editor.saves || !!editor.git?.commits || !!editor.usage?.languages.length || !!editor.usage?.extensions.length || !!editor.recentLanguages?.length || !!editor.projects?.length);
}

function commitsChapter(git: IUnwrappedGitActivity, fact: UnwrappedFactFactory, average: UnwrappedRatioFactory): IUnwrappedChapter {
	const n = formatUnwrappedNumber;
	const weekday = git.weekdays.indexOf(Math.max(...git.weekdays));
	const facts: IUnwrappedFact[] = [
		fact(git.insertions, localize('unwrapped.fact.linesAdded', "lines of code added")),
		...(git.biggestDay ? [{
			value: formatUnwrappedDay(git.biggestDay.date),
			label: localize('unwrapped.fact.biggestDay', "your biggest day: {0} lines added", n(git.biggestDay.count)),
		}] : []),
		fact(git.longestStreak, localize('unwrapped.fact.commitStreak', "days in a row with a commit, your longest streak")),
		{ value: formatWeekday(weekday), label: localize('unwrapped.fact.commitWeekday', "your favorite day to commit") },
		average(git.commits, git.activeDays, localize('unwrapped.fact.commitsPerDay', "commits per active day, on average")),
		fact(git.activeDays, localize('unwrapped.fact.commitDays', "days with at least one commit")),
	];
	return {
		id: 'commits', label: localize('unwrapped.chapter.commits', "Your Commits"),
		title: git.insertions >= git.deletions
			? localize('unwrapped.commits.title', "Committed to the craft.")
			: localize('unwrapped.commits.titleCleanup', "Less is more."),
		value: n(git.commits), amount: git.commits,
		caption: localize('unwrapped.commits.caption', "commits you authored on {0} different days", n(git.activeDays)),
		split: [
			fact(git.insertions, localize('unwrapped.split.added', "lines added")),
			fact(git.deletions, localize('unwrapped.split.removed', "lines removed")),
		],
		facts,
		details: [
			localize('unwrapped.commits.lines', "{0} lines added · {1} lines removed", n(git.insertions), n(git.deletions)),
			localize('unwrapped.commits.note', "Counted from commits by your git author email on the current branch of repositories open in this window, up to 2,000 recent commits each. Lines are what git reports as changed, including generated files. Repository names, commit messages and files are never shown."),
		],
	};
}

function formatUnwrappedDay(date: number): string {
	return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function savedEditorChapters(editor: IUnwrappedEditorSnapshot, fact: UnwrappedFactFactory, average: UnwrappedRatioFactory, percent: UnwrappedRatioFactory): IUnwrappedChapter[] {
	const n = formatUnwrappedNumber;
	const chapters: IUnwrappedChapter[] = [{
		id: 'editor', label: localize('unwrapped.chapter.editor', "Your Editor Year"),
		title: localize('unwrapped.editor.title', "Saved and shipped."),
		value: n(editor.saves), amount: editor.saves,
		caption: localize('unwrapped.editor.caption', "saves across {0} files on {1} different days", n(editor.files), n(editor.activeDays)),
		facts: [
			fact(editor.files, localize('unwrapped.fact.files', "distinct files saved")),
			fact(editor.activeDays, localize('unwrapped.fact.editorDays', "days with at least one save")),
			fact(editor.longestStreak, localize('unwrapped.fact.editorStreak', "days in a row, your longest streak")),
			average(editor.saves, editor.activeDays, localize('unwrapped.fact.savesPerDay', "saves per active day, on average")),
		],
		details: [localize('unwrapped.editor.note', "Counted from the local file history on this device. Local history keeps a limited number of saves per file, so older or frequent saves may be missing. File names and contents are never shown.")],
	}];
	const peak = peakOf(editor.hours);
	const weekday = editor.weekdays.indexOf(Math.max(...editor.weekdays));
	chapters.push({
		id: 'editorRhythm', label: localize('unwrapped.chapter.editorRhythm', "Your Editing Rhythm"),
		title: rhythmTitle(peak),
		value: formatHour(peak),
		caption: localize('unwrapped.editorRhythm.caption', "local hour when you saved the most"),
		hours: editor.hours,
		hoursKind: 'saves',
		facts: [
			fact(editor.hours[peak] ?? 0, localize('unwrapped.fact.peakSaves', "saves in your busiest hour")),
			{ value: formatWeekday(weekday), label: localize('unwrapped.fact.weekday', "your busiest day of the week") },
			percent(editor.hours.reduce((total, count, hour) => hour >= 18 || hour < 6 ? total + count : total, 0), editor.saves, localize('unwrapped.fact.afterHoursSaves', "of saves between 18:00 and 06:00")),
			percent(editor.weekdays[0] + editor.weekdays[6], editor.saves, localize('unwrapped.fact.weekendSaves', "of saves on the weekend")),
		],
		details: [localize('unwrapped.editorRhythm.note', "Counts saves, not time at your keyboard.")],
	});
	if (editor.languages.length) {
		const leader = editor.languages[0];
		const total = editor.languages.reduce((sum, item) => sum + item.count, 0);
		chapters.push({
			id: 'languages', label: localize('unwrapped.chapter.languages', "Your Languages"),
			title: localize('unwrapped.languages.title', "Fluent in {0}.", leader.name),
			value: n(editor.languages.length), amount: editor.languages.length,
			caption: localize('unwrapped.languages.caption', "languages across the files you saved"),
			ranking: editor.languages,
			facts: [
				fact(leader.count, localize('unwrapped.fact.languageLeader', "files in your top language")),
				percent(leader.count, total, localize('unwrapped.fact.languageShare', "of files with a known language")),
				fact(editor.languages.filter(item => item.count >= 10).length, localize('unwrapped.fact.languageRegulars', "languages with 10 or more files")),
			],
			details: [localize('unwrapped.languages.note', "Ranked by distinct files saved, using the language VS Code detects from each file name. Plain text is not counted.")],
		});
	}
	return chapters;
}

export function unwrappedChapters(snapshot: IUnwrappedSnapshot, github?: IUnwrappedGitHub, blobby?: IUnwrappedBlobby, options: IUnwrappedChapterOptions = {}): readonly IUnwrappedChapter[] {
	const n = formatUnwrappedNumber;
	if (!hasUnwrappedActivity(snapshot)) {
		return [];
	}
	const fact = (amount: number, label: string): IUnwrappedFact => ({ value: n(amount), label, amount });
	const average = (total: number, count: number, label: string): IUnwrappedFact => ({ value: n(count ? Math.round(total / count * 10) / 10 : 0), label });
	const percent = (part: number, whole: number, label: string): IUnwrappedFact => ({ value: localize('unwrapped.percent', "{0}%", whole ? formatSplitShare(part / whole * 100) : '0'), label });
	const sum = (ranking: readonly IUnwrappedRanking[]) => ranking.reduce((total, item) => total + item.count, 0);
	const sumHours = (hours: readonly number[]) => hours.reduce((total, count) => total + count, 0);
	const leaderFacts = (ranking: readonly IUnwrappedRanking[], leaderLabel: string, shareLabel: string, totalLabel: string, regularsLabel: string): IUnwrappedFact[] => {
		const total = sum(ranking);
		return ranking.length ? [
			fact(ranking[0].count, leaderLabel),
			percent(ranking[0].count, total, shareLabel),
			fact(total, totalLabel),
			fact(ranking.filter(item => item.count >= 10).length, regularsLabel),
		] : [];
	};
	const chapters: IUnwrappedChapter[] = [];
	if (snapshot.turns) {
		chapters.push({
			id: 'year', label: localize('unwrapped.chapter.year', "Your Year"),
			title: localize('unwrapped.year.title', "You showed up."),
			value: n(snapshot.turns), amount: snapshot.turns,
			caption: localize('unwrapped.year.caption', "recorded chat turns across {0} sessions on {1} different days", n(snapshot.sessions), n(snapshot.activeDays)),
			facts: [
				fact(snapshot.sessions, localize('unwrapped.fact.sessions', "sessions started")),
				fact(snapshot.longestStreak, localize('unwrapped.fact.streak', "days in a row, your longest streak")),
				fact(snapshot.activeDays, localize('unwrapped.fact.activeDays', "days with agent activity")),
				average(snapshot.turns, snapshot.activeDays, localize('unwrapped.fact.turnsPerDay', "turns per active day, on average")),
			],
			details: [
				localize('unwrapped.year.note', "A look back at the history still on this device. Every number here comes from recorded activity, not an estimate of your productivity."),
			],
		});
		if (snapshot.tokenTurns) {
			const total = snapshot.inputTokens + snapshot.outputTokens;
			chapters.push({
				id: 'tokens', label: localize('unwrapped.chapter.tokens', "Token Footprint"),
				title: localize('unwrapped.tokens.title', "Big thinking."),
				value: formatUnwrappedCompact(total), amount: total, format: formatUnwrappedCompact,
				caption: localize('unwrapped.tokens.caption', "input and output tokens recorded across {0} turns", n(snapshot.tokenTurns)),
				split: [
					fact(snapshot.inputTokens, localize('unwrapped.split.input', "input")),
					fact(snapshot.outputTokens, localize('unwrapped.split.output', "output")),
				],
				facts: [
					{ value: formatUnwrappedCompact(snapshot.inputTokens), label: localize('unwrapped.fact.input', "input tokens sent to models") },
					{ value: formatUnwrappedCompact(snapshot.outputTokens), label: localize('unwrapped.fact.output', "output tokens generated") },
					{ value: formatUnwrappedCompact(snapshot.cachedTokens), label: localize('unwrapped.fact.cached', "cache-read tokens, counted separately") },
					{ value: formatUnwrappedCompact(Math.round(total / snapshot.tokenTurns)), label: localize('unwrapped.fact.tokensPerTurn', "tokens per turn, on average") },
				],
				details: [
					localize('unwrapped.tokens.exact', "{0} recorded input + output tokens", n(total)),
					localize('unwrapped.tokens.split', "{0} input · {1} output", n(snapshot.inputTokens), n(snapshot.outputTokens)),
					localize('unwrapped.tokens.cache', "{0} cache-read tokens reported separately. Cache accounting varies by source; cache reads are not added to the figure above.", n(snapshot.cachedTokens)),
					localize('unwrapped.tokenCoverage', "Whole-turn usage recorded for {0} of {1} turns.", n(snapshot.tokenTurns), n(snapshot.turns)),
					localize('unwrapped.tokens.note', "Latest-call-only usage is excluded. Tokens are not cost or credits."),
				],
			});
		}
		const peak = peakHour(snapshot);
		chapters.push({
			id: 'rhythm', label: localize('unwrapped.chapter.rhythm', "Your Rhythm"),
			title: rhythmTitle(peak),
			value: formatHour(peak),
			caption: snapshot.peakParallelSessions === undefined
				? localize('unwrapped.rhythm.caption', "local hour when the most turns started")
				: localize('unwrapped.rhythm.captionParallel', "local hour when the most turns started · up to {0} sessions active at once", n(snapshot.peakParallelSessions)),
			hours: snapshot.hours,
			facts: [
				...(snapshot.peakParallelSessions === undefined ? [] : [fact(snapshot.peakParallelSessions, localize('unwrapped.fact.parallel', "sessions running at once, at peak"))]),
				fact(snapshot.hours[peak] ?? 0, localize('unwrapped.fact.peakTurns', "turns started in your busiest hour")),
				{ value: formatWeekday(busiestWeekday(snapshot)), label: localize('unwrapped.fact.weekday', "your busiest day of the week") },
				percent(snapshot.hours.reduce((total, count, hour) => hour >= 18 || hour < 6 ? total + count : total, 0), sumHours(snapshot.hours), localize('unwrapped.fact.afterHours', "of turns started between 18:00 and 06:00")),
			],
			details: [
				snapshot.peakParallelSessions === undefined
					? localize('unwrapped.rhythm.noIntervals', "Parallel-session activity is unavailable: retained history has no trustworthy completed wall-clock intervals.")
					: localize('unwrapped.rhythm.parallel', "{0} peak parallel sessions · intervals recorded for {1} of {2} turns.", n(snapshot.peakParallelSessions), n(snapshot.timedTurns), n(snapshot.turns)),
				localize('unwrapped.rhythm.note', "Counts turn starts, not time at your keyboard. Parallelism counts overlapping recorded sessions, not idle chats."),
			],
		});
		if (snapshot.longestTurnMs !== undefined) {
			chapters.push({
				id: 'longest', label: localize('unwrapped.chapter.longest', "The Long Run"),
				title: localize('unwrapped.longest.title', "Marathon mode."),
				value: formatUnwrappedDuration(snapshot.longestTurnMs),
				caption: localize('unwrapped.longest.caption', "longest recorded duration for a completed turn"),
				facts: [
					fact(snapshot.timedTurns, localize('unwrapped.fact.timedTurns', "completed turns with a recorded duration")),
					average(snapshot.turns, snapshot.sessions, localize('unwrapped.fact.turnsPerSession', "turns per session, on average")),
					...(snapshot.peakParallelSessions === undefined ? [] : [fact(snapshot.peakParallelSessions, localize('unwrapped.fact.parallel', "sessions running at once, at peak"))]),
					fact(snapshot.sessions, localize('unwrapped.fact.sessions', "sessions started")),
				],
				details: [localize('unwrapped.longest.note', "Uses the source's recorded turn duration. Canceled, unfinished, and undated turns are excluded. This is not a measure of active human work.")],
			});
		}
		if (snapshot.models.length) {
			const leader = snapshot.models[0];
			const ranking = snapshot.models.map(model => {
				const name = model.displayName ?? model.id;
				return {
					name: model.attribution === 'reported'
						? localize('unwrapped.model.reported', "{0} (reported)", name)
						: localize('unwrapped.model.selected', "{0} (selected)", name),
					count: model.count,
				};
			});
			chapters.push({
				id: 'models', label: localize('unwrapped.chapter.models', "Model Rotation"),
				title: localize('unwrapped.models.title', "Your #1: {0}", leader.displayName ?? leader.id),
				value: n(snapshot.models.length), amount: snapshot.models.length,
				caption: localize('unwrapped.models.caption', "distinct model labels, as selected or reported"),
				ranking,
				facts: leaderFacts(ranking, localize('unwrapped.fact.modelLeader', "turns with your #1 model"), localize('unwrapped.fact.modelShare', "of attributed turns went to it"), localize('unwrapped.fact.modelTotal', "turns with a known model"), localize('unwrapped.fact.modelRegulars', "models used for 10 or more turns")),
				details: [localize('unwrapped.models.note', "Ranked by recorded turns with model attribution. Selected models and reported serving models are labeled separately. The catalog provides display names, not guesses about which model Auto used.")],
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
					return [{ ...item, displayName, label: localize('unwrapped.toolkit.skill', "{0} · skill references", displayName) }];
				}),
				...snapshot.mcpServers.flatMap(item => {
					const name = item.name.trim();
					let displayName = item.displayName?.trim() ?? '';
					if (!isReadableToolkitName(displayName)) {
						if (!isReadableToolkitName(name)) {
							return [];
						}
						if (name === 'github-mcp-server') {
							displayName = localize('unwrapped.toolkit.github', "GitHub");
						} else {
							displayName = formatToolkitName(name);
						}
					}
					return [{ ...item, displayName, label: localize('unwrapped.toolkit.mcp', "{0} · MCP calls", displayName) }];
				}),
			].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
			const skillReferences = sum(snapshot.skills);
			const mcpCalls = sum(snapshot.mcpServers);
			const total = skillReferences + mcpCalls;
			chapters.push({
				id: 'toolkit', label: localize('unwrapped.chapter.toolkit', "Your Toolkit"),
				title: ranking.length ? localize('unwrapped.toolkit.title', "Powered by {0}", ranking[0].displayName) : localize('unwrapped.toolkit.titleNoNames', "Tools of the trade"),
				value: n(total), amount: total,
				caption: localize('unwrapped.toolkit.caption', "recorded skill references and MCP server calls"),
				ranking: ranking.length ? ranking.map(({ label, count }) => ({ name: label, count })) : undefined,
				facts: [
					fact(skillReferences, localize('unwrapped.fact.skillRefs', "skill references")),
					fact(snapshot.skills.length, localize('unwrapped.fact.skills', "distinct skills referenced")),
					fact(mcpCalls, localize('unwrapped.fact.mcpCalls', "MCP server calls")),
					fact(snapshot.mcpServers.length, localize('unwrapped.fact.mcpServers', "distinct MCP servers called")),
				],
				details: [
					localize('unwrapped.toolkit.note', "Structured historical attribution only. Skill references do not prove execution. Server and skill names stay on this page and are excluded from exports."),
					...(ranking.length < snapshot.skills.length + snapshot.mcpServers.length ? [localize('unwrapped.toolkit.rankingNote', "Totals include tools without a readable name, which are omitted from the ranking.")] : []),
				],
			});
		}
		if (snapshot.projects.length) {
			chapters.push({
				id: 'projects', label: localize('unwrapped.chapter.projects', "Your Projects"),
				title: localize('unwrapped.projects.title', "Home base: {0}", snapshot.projects[0].name),
				value: n(snapshot.projects.length), amount: snapshot.projects.length,
				caption: localize('unwrapped.projects.caption', "repositories and folders you worked in with an agent"),
				ranking: snapshot.projects,
				facts: leaderFacts(snapshot.projects, localize('unwrapped.fact.projectLeader', "sessions in your home base"), localize('unwrapped.fact.projectShare', "of project sessions happened there"), localize('unwrapped.fact.projectTotal', "sessions inside a project"), localize('unwrapped.fact.projectRegulars', "projects with 10 or more sessions")),
				details: [localize('unwrapped.projects.note', "Ranked by sessions with recorded turns. A project is the session's GitHub repository, or its git folder name when no repository was recorded. Sessions outside a git repository are not counted. Project names stay on this page and are excluded from exports.")],
			});
		}
	}
	chapters.push(...editorChapters(snapshot.editor, fact, average, percent, !!snapshot.turns && snapshot.projects.length > 0));
	if (github) {
		chapters.push({
			id: 'github', label: localize('unwrapped.chapter.github', "Your GitHub Year"),
			title: localize('unwrapped.github.title', "Shipped it."),
			value: n(github.pullRequestsMerged), amount: github.pullRequestsMerged,
			caption: localize('unwrapped.github.caption2', "pull requests merged by @{0} this year", github.login),
			ranking: github.repositories,
			facts: [
				fact(github.pullRequestsOpened, localize('unwrapped.fact.prsOpened', "pull requests opened")),
				fact(github.pullRequestsReviewed, localize('unwrapped.fact.prsReviewed', "public pull requests opened this year that you reviewed")),
				fact(github.issuesOpened, localize('unwrapped.fact.issues', "issues opened")),
			],
			details: [
				localize('unwrapped.github.note', "Totals come from GitHub search for {0} and include only what your signed-in account can see. The review count includes public pull requests opened this year that you reviewed, regardless of when you submitted the review. Repositories are ranked by pull requests opened, from up to the 100 most relevant results. Your username and repository names stay on this page and are excluded from exports.", snapshot.year),
			],
		});
	}
	if (blobby) {
		chapters.push({
			id: 'blobby', label: localize('unwrapped.chapter.blobby', "Blobby's Closet"),
			title: !blobby.enabled
				? localize('unwrapped.blobby.titleOff', "Meet your new friend.")
				: blobby.total && blobby.unlocked === blobby.total
					? localize('unwrapped.blobby.titleAll', "Best friends, fully dressed.")
					: blobby.unlocked
						? localize('unwrapped.blobby.title', "Your new friend dressed up.")
						: localize('unwrapped.blobby.titleNone', "You made a new friend."),
			value: n(blobby.unlocked), amount: blobby.unlocked,
			caption: blobby.enabled
				? localize('unwrapped.blobby.caption', "of {0} Blobby accessories unlocked through pet achievements", n(blobby.total))
				: localize('unwrapped.blobby.captionOff', "of {0} Blobby accessories unlocked. Turn on Blobby, your chat pet, and unlock accessories as you reach chat milestones.", n(blobby.total)),
			details: [localize('unwrapped.blobby.note', "Counts achievements that grant an accessory. Color unlocks are not included. This is your all-time total, not just this year.")],
			facts: [
				fact(blobby.total, localize('unwrapped.fact.blobbyTotal', "accessories in Blobby's closet")),
				fact(Math.max(0, blobby.total - blobby.unlocked), localize('unwrapped.fact.blobbyLeft', "still waiting to be unlocked")),
				percent(blobby.unlocked, blobby.total, localize('unwrapped.fact.blobbyShare', "of the closet unlocked")),
			],
			action: blobby.enabled ? undefined : { id: 'enableBlobby', label: localize('unwrapped.blobby.enable', "Enable Blobby") },
		});
	}
	if (!snapshot.turns && options.suggestChat) {
		const locked = 6;
		chapters.push({
			id: 'tryChat', label: localize('unwrapped.chapter.tryChat', "Unlock More"),
			title: localize('unwrapped.tryChat.title', "There's more to your story."),
			value: n(locked), amount: locked,
			caption: localize('unwrapped.tryChat.caption', "more chapters waiting. Try Chat to see your tokens, models, tools, longest run, busiest hours and verdict next time."),
			details: [localize('unwrapped.tryChat.note', "Chapters about Chat appear once you have used Chat this year. Everything is computed on this device.")],
			action: { id: 'openChat', label: localize('unwrapped.tryChat.open', "Open Chat") },
		});
	}
	const verdict = unwrappedVerdict(snapshot);
	chapters.push({
		id: 'summary', label: localize('unwrapped.chapter.summary', "Your Summary"),
		title: localize('unwrapped.summary.heading', "Your year, unwrapped"),
		value: String(snapshot.year),
		caption: localize('unwrapped.summary.caption', "your year at a glance"),
		details: [
			...(verdict ? [localize('unwrapped.verdict.text', "You are {0}. {1}", verdict.title, verdict.tagline), ...verdict.evidence.map(item => item.text)] : []),
			...unwrappedFunFacts(snapshot, github, verdict?.topics).map(item => item.text),
			...unwrappedSummary(snapshot, github, blobby).slice(1),
		],
	});
	return chapters.map(chapter => {
		const learnMore = chapter.learnMore ?? learnMoreFor(chapter.id);
		return learnMore ? { ...chapter, learnMore } : chapter;
	});
}

export function unwrappedChapterText(chapter: IUnwrappedChapter): string {
	return [
		chapter.label, chapter.title, `${chapter.value} ${chapter.caption}`, ...chapter.details,
		...(chapter.split?.map(item => `${item.value} ${item.label}`) ?? []),
		...(chapter.facts?.map(item => `${item.value} ${item.label}`) ?? []),
		...(chapter.ranking?.map(item => `${item.name}: ${formatUnwrappedRankingCount(chapter, item.count)}`) ?? []),
		...(chapter.hours?.map((count, hour) => chapter.hoursKind === 'saves'
			? localize('unwrapped.hour.saveCount', "{0}:00: {1} saves", hour, formatUnwrappedNumber(count))
			: localize('unwrapped.hour.count', "{0}:00: {1} turn starts", hour, formatUnwrappedNumber(count))) ?? []),
		...(chapter.learnMore ? [localize('unwrapped.learnMore.text', "{0}: {1}", chapter.learnMore.label, chapter.learnMore.link)] : []),
	].join('\n');
}
