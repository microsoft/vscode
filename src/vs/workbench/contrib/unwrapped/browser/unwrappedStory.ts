/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { dayOfYear, daysInYear, IUnwrappedSnapshot } from '../common/unwrapped.js';
import { IUnwrappedHistory } from './unwrappedHistory.js';
import { IUnwrappedChapter, IUnwrappedStat, formatUnwrappedDuration, formatUnwrappedNumber, formatUnwrappedRankingCount, unwrappedChapterText, unwrappedVerdict } from './unwrappedPresentation.js';
import { IUnwrappedPickItem, UnwrappedMotifFactory, unwrappedCursorsMotif, unwrappedDebugMotif, unwrappedGhostMotif, unwrappedPaletteMotif, unwrappedProposedEditMotif, unwrappedQuickPickMotif, unwrappedWorkingMotif, unwrappedYearLineMotif } from './unwrappedMotifs.js';

/** The chart color a page is built around. Each page gets its own, so moving through the story feels like turning pages. */
export type UnwrappedAccent = 'blue' | 'purple' | 'green' | 'orange' | 'yellow';

export type UnwrappedPageKind = 'gift' | 'intro' | 'chapter' | 'verdict' | 'finale';

export interface IUnwrappedPage {
	readonly id: string;
	readonly kind: UnwrappedPageKind;
	readonly accent: UnwrappedAccent;
	readonly eyebrow: string;
	readonly title: string;
	readonly value?: string;
	/** The number behind {@link value}, when it can count up. */
	readonly amount?: number;
	readonly format?: (value: number) => string;
	/** Whether the motif brings the value in itself, instead of the value counting up. */
	readonly motifOwnsValue?: boolean;
	readonly caption?: string;
	/** A short line that says how to read the motif. */
	readonly note?: string;
	readonly stats?: readonly IUnwrappedStat[];
	readonly chapter?: IUnwrappedChapter;
	/** How long autoplay stays on the page. Undefined pages wait for the reader. */
	readonly duration?: number;
	/** The VS Code feature that tells the page, in motion. */
	readonly motif?: UnwrappedMotifFactory;
	/** Names the motif, for styling. */
	readonly motifKind?: string;
	/** Everything on the page as plain text, for screen readers and the Accessible View. */
	readonly text: string;
}

const accents: Record<string, UnwrappedAccent> = {
	year: 'blue', tokens: 'purple', rhythm: 'orange', longest: 'green', models: 'purple', toolkit: 'yellow', projects: 'green',
	editor: 'blue', editorRhythm: 'orange', languages: 'yellow', commits: 'green', extensions: 'purple', github: 'orange', blobby: 'blue', tryChat: 'purple',
};

const defaultDuration = 6500;

function formatHour(hour: number): string {
	return `${String(hour).padStart(2, '0')}:00`;
}

function lines(...parts: (string | undefined)[]): string {
	return parts.filter(part => !!part).join('\n');
}

function rankItems(chapter: IUnwrappedChapter, icon?: ThemeIcon): IUnwrappedPickItem[] {
	return (chapter.ranking ?? []).map(item => ({ label: item.name, description: formatUnwrappedRankingCount(chapter, item.count), icon }));
}

function iconFor(id: string): ThemeIcon | undefined {
	switch (id) {
		case 'models': return Codicon.sparkle;
		case 'toolkit': return Codicon.tools;
		case 'projects': return Codicon.repo;
		case 'languages': return Codicon.fileCode;
		case 'extensions': return Codicon.extensions;
		case 'github': return Codicon.gitPullRequest;
		default: return undefined;
	}
}

interface IChapterMotif {
	readonly motif?: UnwrappedMotifFactory;
	readonly kind?: string;
	readonly ownsValue?: boolean;
	readonly note?: string;
}

/** Picks the VS Code feature that tells a chapter, from the data behind it. */
function chapterMotif(chapter: IUnwrappedChapter, snapshot: IUnwrappedSnapshot): IChapterMotif {
	const editor = snapshot.editor;
	// A recap made after the year ends still ends on December 31.
	const today = Math.min(dayOfYear(snapshot.asOf, snapshot.year), daysInYear(snapshot.year) - 1);
	switch (chapter.id) {
		case 'year':
			return {
				kind: 'ghost', ownsValue: true,
				motif: unwrappedGhostMotif({
					daily: snapshot.daily, year: snapshot.year, today,
					describe: count => count === 1 ? localize('unwrapped.motif.turn', "1 chat turn") : localize('unwrapped.motif.turns', "{0} chat turns", formatUnwrappedNumber(count)),
				}),
			};
		case 'rhythm':
		case 'editorRhythm': {
			const saves = chapter.hoursKind === 'saves';
			return {
				kind: 'debug', ownsValue: true,
				motif: unwrappedDebugMotif({
					hours: chapter.hours ?? [],
					describe: (hour, count) => saves
						? localize('unwrapped.motif.hourSaves', "{0}: {1} saves", formatHour(hour), formatUnwrappedNumber(count))
						: localize('unwrapped.motif.hourTurns', "{0}: {1} turn starts", formatHour(hour), formatUnwrappedNumber(count)),
					inlineValue: count => saves
						? localize('unwrapped.motif.inlineSaves', "{0} saves", formatUnwrappedNumber(count))
						: localize('unwrapped.motif.inlineTurns', "{0} turns", formatUnwrappedNumber(count)),
				}),
			};
		}
		case 'longest':
			return snapshot.longestTurnMs === undefined ? {} : {
				kind: 'working', ownsValue: true,
				motif: unwrappedWorkingMotif({ durationMs: snapshot.longestTurnMs, format: formatUnwrappedDuration }),
			};
		case 'editor':
			return {
				kind: 'ghost', ownsValue: true,
				motif: unwrappedGhostMotif({
					daily: editor?.daily, year: snapshot.year, today,
					describe: count => count === 1 ? localize('unwrapped.motif.save', "1 save") : localize('unwrapped.motif.saves', "{0} saves", formatUnwrappedNumber(count)),
				}),
			};
		case 'tokens':
			return {
				kind: 'pick',
				motif: unwrappedQuickPickMotif((chapter.split ?? []).map(item => ({ label: item.label, description: item.value }))),
			};
		case 'commits': {
			const [added, removed] = chapter.split ?? [];
			return {
				kind: 'pick',
				motif: unwrappedQuickPickMotif([
					...(added ? [{ label: added.label, description: `+${added.value}`, icon: Codicon.diffAdded, tone: 'added' as const }] : []),
					...(removed ? [{ label: removed.label, description: `-${removed.value}`, icon: Codicon.diffRemoved, tone: 'removed' as const }] : []),
				]),
			};
		}
		default:
			return chapter.ranking?.length ? { kind: 'pick', motif: unwrappedQuickPickMotif(rankItems(chapter, iconFor(chapter.id))) } : {};
	}
}

/** A total on the last page, with the icon its cursor carries while typing it. */
export interface IUnwrappedFinaleStat extends IUnwrappedStat {
	readonly icon: ThemeIcon;
}

/** The few numbers worth keeping from the year, for the last page. Aggregates and language names only, never projects or tools. */
export function unwrappedFinaleStats(history: IUnwrappedHistory): IUnwrappedFinaleStat[] {
	const { snapshot, github } = history;
	const editor = snapshot.editor;
	const n = formatUnwrappedNumber;
	const stats: IUnwrappedFinaleStat[] = [];
	const add = (value: string, label: string, icon: ThemeIcon) => stats.push({ value, label, icon, text: localize('unwrapped.finale.stat', "{0}: {1}", label, value) });
	if (snapshot.turns) {
		add(n(snapshot.turns), localize('unwrapped.finale.turns', "Chat turns"), Codicon.commentDiscussion);
		add(localize('unwrapped.finale.daysValue', "{0} days", n(snapshot.activeDays)), localize('unwrapped.finale.days', "Days you showed up"), Codicon.calendar);
	} else if (editor?.saves) {
		add(n(editor.saves), localize('unwrapped.finale.saves', "Saves"), Codicon.save);
		add(localize('unwrapped.finale.daysValue', "{0} days", n(editor.activeDays)), localize('unwrapped.finale.editorDays', "Days you saved something"), Codicon.calendar);
	}
	const streak = Math.max(snapshot.longestStreak, editor?.longestStreak ?? 0);
	if (streak > 1) {
		add(localize('unwrapped.finale.daysValue', "{0} days", n(streak)), localize('unwrapped.finale.streak', "Longest streak"), Codicon.flame);
	}
	const language = editor?.languages[0]?.name ?? editor?.usage?.languages[0]?.name;
	if (language) {
		add(language, localize('unwrapped.finale.language', "Top language"), Codicon.fileCode);
	}
	if (editor?.git?.commits) {
		add(n(editor.git.commits), localize('unwrapped.finale.commits', "Commits"), Codicon.gitCommit);
	}
	if (github?.pullRequestsMerged) {
		add(n(github.pullRequestsMerged), localize('unwrapped.finale.merged', "Pull requests merged"), Codicon.gitMerge);
	}
	return stats.slice(0, 5);
}

/**
 * Turns the recap into a story: the Command Palette to open it, the year it holds, one page per chapter, a personality
 * reveal and a closing card to share. Chapters keep their order and wording; each is told by a VS Code feature that
 * carries its own data.
 */
export function unwrappedStoryPages(history: IUnwrappedHistory, chapters: readonly IUnwrappedChapter[]): IUnwrappedPage[] {
	const { snapshot } = history;
	const year = snapshot.year;
	const pages: IUnwrappedPage[] = [];
	const giftTitle = localize('unwrapped.gift.title', "Your {0} is ready.", year);
	const giftHint = localize('unwrapped.gift.hint', "Press Enter to unwrap");
	pages.push({
		id: 'gift', kind: 'gift', accent: 'blue',
		eyebrow: localize('unwrapped.gift.eyebrow', "VS Code Unwrapped"),
		title: giftTitle,
		caption: giftHint,
		motif: unwrappedPaletteMotif({ state: 'ready', command: unwrappedPaletteCommand(), query: unwrappedPaletteQuery() }),
		motifKind: 'palette',
		text: lines(giftTitle, localize('unwrapped.gift.text', "Press Right Arrow or Enter to unwrap your year.")),
	});
	const introTitle = localize('unwrapped.intro.title', "Here's what you built in {0}.", year);
	pages.push({
		id: 'intro', kind: 'intro', accent: 'blue',
		eyebrow: localize('unwrapped.intro.eyebrow', "Your year in VS Code"),
		title: introTitle,
		duration: 4500,
		motif: unwrappedYearLineMotif(year),
		motifKind: 'yearLine',
		text: introTitle,
	});
	const hasRhythm = chapters.some(chapter => chapter.id === 'rhythm');
	for (const chapter of chapters) {
		if (chapter.id === 'summary' || (chapter.id === 'editorRhythm' && hasRhythm)) {
			continue;
		}
		const { motif, kind, ownsValue, note } = chapterMotif(chapter, snapshot);
		pages.push({
			id: chapter.id, kind: 'chapter', accent: accents[chapter.id] ?? 'blue',
			eyebrow: chapter.label,
			title: chapter.title,
			value: chapter.value,
			amount: chapter.amount,
			format: chapter.format,
			caption: chapter.caption,
			note,
			chapter,
			duration: chapter.id === 'blobby' || chapter.ranking ? defaultDuration + 1500 : defaultDuration,
			motif,
			motifKind: kind,
			motifOwnsValue: ownsValue,
			text: lines(unwrappedChapterText(chapter), note),
		});
	}
	const verdict = unwrappedVerdict(snapshot);
	if (verdict) {
		const eyebrow = localize('unwrapped.verdict.kicker', "So… who were you this year?");
		pages.push({
			id: 'verdict', kind: 'verdict', accent: 'yellow',
			eyebrow,
			title: verdict.title,
			caption: verdict.tagline,
			stats: verdict.evidence,
			duration: 8000,
			motif: unwrappedProposedEditMotif({ removed: eyebrow }),
			motifKind: 'diff',
			text: lines(eyebrow, localize('unwrapped.verdict.text', "You are {0}. {1}", verdict.title, verdict.tagline), ...verdict.evidence.map(item => item.text)),
		});
	}
	const finaleEyebrow = localize('unwrapped.finale.eyebrow', "{0} Unwrapped", year);
	const finaleTitle = localize('unwrapped.finale.title', "Happy coding!");
	const finaleCaption = verdict ? localize('unwrapped.finale.verdict', "You're {0}.", verdict.title) : undefined;
	const stats = unwrappedFinaleStats(history);
	pages.push({
		id: 'finale', kind: 'finale', accent: 'blue',
		eyebrow: finaleEyebrow,
		title: finaleTitle,
		caption: finaleCaption,
		stats,
		motif: unwrappedCursorsMotif(stats.map(stat => stat.icon)),
		motifKind: 'cursors',
		text: lines(finaleEyebrow, finaleTitle, finaleCaption, ...stats.map(item => item.text)),
	});
	return pages;
}

/** The title of the command that opens the recap. */
export const unwrappedOpenCommandTitle = localize2('unwrapped.open', "Open VS Code Unwrapped");

/** The command that opens the recap, as the Command Palette lists it: its category, then its title. */
export function unwrappedPaletteCommand(): string {
	return localize('unwrapped.palette.command', "{0}: {1}", Categories.Help.value, unwrappedOpenCommandTitle.value);
}

/** What the palette types on the first page. */
export function unwrappedPaletteQuery(): string {
	return localize('unwrapped.palette.query', "unwrap");
}
