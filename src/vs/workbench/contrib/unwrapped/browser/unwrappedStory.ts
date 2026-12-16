/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IUnwrappedSnapshot } from '../common/unwrapped.js';
import { IUnwrappedHistory } from './unwrappedHistory.js';
import { IUnwrappedChapter, IUnwrappedNextStep, IUnwrappedStat, formatUnwrappedNumber, formatUnwrappedRankingCount, unwrappedChapterText, unwrappedNextSteps, unwrappedVerdict } from './unwrappedPresentation.js';
import { IUnwrappedScene } from './unwrappedField.js';
import { IUnwrappedSceneLayout, unwrappedBarsScene, unwrappedDailyScene, unwrappedDiffScene, unwrappedFloppyScene, unwrappedFrameScene, unwrappedGiftScene, unwrappedGraphScene, unwrappedHourglassScene, unwrappedLastDay, unwrappedLevelScene, unwrappedLockScene, unwrappedRankingScene, unwrappedSnakeScene, unwrappedTreeScene, unwrappedTrophyScene, unwrappedWaveScene, unwrappedYearDigitsScene } from './unwrappedScenes.js';

/** The chart color a page is built around. Each page gets its own, so moving through the story feels like turning pages. */
export type UnwrappedAccent = 'blue' | 'purple' | 'green' | 'orange' | 'yellow';

/** How a page arranges its text: above its artwork, or on a glass panel over it. */
export type UnwrappedPageKind = 'gift' | 'intro' | 'chapter' | 'verdict' | 'next' | 'finale';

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
	readonly caption?: string;
	/** A short line that says how to read the artwork. */
	readonly note?: string;
	readonly stats?: readonly IUnwrappedStat[];
	/** Suggestions to try next year, each a link. */
	readonly steps?: readonly IUnwrappedNextStep[];
	readonly chapter?: IUnwrappedChapter;
	/** How long autoplay stays on the page. Undefined pages wait for the reader. */
	readonly duration?: number;
	readonly scene: (layout: IUnwrappedSceneLayout) => IUnwrappedScene;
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

function hourTicks(): { index: number; label: string }[] {
	return [0, 6, 12, 18].map(index => ({ index, label: String(index).padStart(2, '0') }));
}

function lines(...parts: (string | undefined)[]): string {
	return parts.filter(part => !!part).join('\n');
}

function rankItems(chapter: IUnwrappedChapter): { name: string; count: number; value: string }[] {
	return (chapter.ranking ?? []).map(item => ({ name: item.name, count: item.count, value: formatUnwrappedRankingCount(chapter, item.count) }));
}

/** Picks the artwork for a chapter from the data behind it. */
function chapterScene(chapter: IUnwrappedChapter, snapshot: IUnwrappedSnapshot, hasChat: boolean): { scene: (layout: IUnwrappedSceneLayout) => IUnwrappedScene; note?: string } {
	const editor = snapshot.editor;
	const last = unwrappedLastDay(snapshot.year, snapshot.asOf);
	switch (chapter.id) {
		case 'year':
			return snapshot.daily?.length
				? {
					scene: layout => unwrappedDailyScene({ daily: snapshot.daily!, year: snapshot.year, last, describe: count => count === 0 ? localize('unwrapped.scene.noTurns', "no chat turns") : count === 1 ? localize('unwrapped.scene.turn', "1 chat turn") : localize('unwrapped.scene.turns', "{0} chat turns", formatUnwrappedNumber(count)) }, layout),
					note: localize('unwrapped.note.year', "Every 1 is a day you showed up. Gold is your longest streak."),
				}
				: { scene: layout => unwrappedYearDigitsScene(snapshot.activeDays, layout), note: localize('unwrapped.note.yearDays', "That's how many days you showed up.") };
		case 'tokens': {
			const input = chapter.split?.[0];
			const output = chapter.split?.[1];
			return {
				scene: layout => unwrappedLevelScene([
					{ share: input?.amount ?? 1, label: input?.label ?? '', tone: 'accent' },
					{ share: output?.amount ?? 0, label: output?.label ?? '', tone: 'gold' },
				], layout),
			};
		}
		case 'rhythm':
		case 'editorRhythm': {
			const saves = chapter.hoursKind === 'saves';
			return {
				scene: layout => unwrappedBarsScene({
					values: chapter.hours ?? [],
					ticks: hourTicks(),
					peakLabel: chapter.value,
					describe: (hour, count) => saves
						? localize('unwrapped.scene.hourSaves', "{0}: {1} saves", formatHour(hour), formatUnwrappedNumber(count))
						: localize('unwrapped.scene.hourTurns', "{0}: {1} turn starts", formatHour(hour), formatUnwrappedNumber(count)),
				}, layout),
			};
		}
		case 'longest':
			return { scene: layout => unwrappedHourglassScene(chapter.value, layout) };
		case 'projects':
			return { scene: layout => unwrappedTreeScene(rankItems(chapter), layout) };
		case 'editor':
			return !hasChat && editor?.daily?.length
				? {
					scene: layout => unwrappedDailyScene({ daily: editor.daily!, year: snapshot.year, last, describe: count => count === 0 ? localize('unwrapped.scene.noSaves', "no saves") : count === 1 ? localize('unwrapped.scene.save', "1 save") : localize('unwrapped.scene.saves', "{0} saves", formatUnwrappedNumber(count)) }, layout),
					note: localize('unwrapped.note.editor', "Every 1 is a day you saved something. Gold is your longest streak."),
				}
				: { scene: layout => unwrappedFloppyScene(layout) };
		case 'commits': {
			const git = editor?.git;
			return { scene: layout => unwrappedDiffScene(git?.insertions ?? 0, git?.deletions ?? 0, layout) };
		}
		case 'github':
			return { scene: layout => unwrappedGraphScene(layout) };
		case 'blobby':
			return { scene: layout => unwrappedWaveScene(layout) };
		case 'tryChat':
			return { scene: layout => unwrappedLockScene(layout) };
		default:
			return { scene: layout => unwrappedRankingScene(rankItems(chapter), layout) };
	}
}

/** A bonus round: Snake on the calendar of the days you showed up, when there is one to play on. */
function snakePage(snapshot: IUnwrappedSnapshot, hasChat: boolean): IUnwrappedPage | undefined {
	const daily = hasChat ? snapshot.daily : snapshot.editor?.daily;
	if (!daily?.some(count => count > 0)) {
		return undefined;
	}
	const last = unwrappedLastDay(snapshot.year, snapshot.asOf);
	const n = formatUnwrappedNumber;
	const describe = hasChat
		? (count: number) => count === 1 ? localize('unwrapped.scene.turn', "1 chat turn") : localize('unwrapped.scene.turns', "{0} chat turns", n(count))
		: (count: number) => count === 1 ? localize('unwrapped.scene.save', "1 save") : localize('unwrapped.scene.saves', "{0} saves", n(count));
	const unit = hasChat ? localize('unwrapped.snake.unitTurns', "chat turns") : localize('unwrapped.snake.unitSaves', "saves");
	const eyebrow = localize('unwrapped.snake.eyebrow', "Bonus round");
	const title = localize('unwrapped.snake.title', "Play your year.");
	const caption = hasChat
		? localize('unwrapped.snake.caption', "Every day you showed up is a snack, worth its chat turns. Don't bite your tail.")
		: localize('unwrapped.snake.captionSaves', "Every day you saved something is a snack, worth its saves. Don't bite your tail.");
	return {
		id: 'snake', kind: 'chapter', accent: 'green',
		eyebrow,
		title,
		caption,
		// No duration: a game waits for you, so autoplay never moves on before you've had a chance to play.
		scene: layout => unwrappedSnakeScene({ daily, year: snapshot.year, last, describe, unit }, layout),
		text: lines(eyebrow, title, caption, localize('unwrapped.snake.text', "A game of Snake on your calendar, one row per month. Press Enter to play, steer with the arrow keys, and press Escape to stop.")),
	};
}

/** The few numbers worth keeping from the year, for the last page. Aggregates and language names only, never projects or tools. */
export function unwrappedFinaleStats(history: IUnwrappedHistory): IUnwrappedStat[] {
	const { snapshot, github } = history;
	const editor = snapshot.editor;
	const n = formatUnwrappedNumber;
	const stats: IUnwrappedStat[] = [];
	const add = (value: string, label: string) => stats.push({ value, label, text: localize('unwrapped.finale.stat', "{0}: {1}", label, value) });
	if (snapshot.turns) {
		add(n(snapshot.turns), localize('unwrapped.finale.turns', "Chat turns"));
		add(localize('unwrapped.finale.daysValue', "{0} days", n(snapshot.activeDays)), localize('unwrapped.finale.days', "Days you showed up"));
	} else if (editor?.saves) {
		add(n(editor.saves), localize('unwrapped.finale.saves', "Saves"));
		add(localize('unwrapped.finale.daysValue', "{0} days", n(editor.activeDays)), localize('unwrapped.finale.editorDays', "Days you saved something"));
	}
	const streak = Math.max(snapshot.longestStreak, editor?.longestStreak ?? 0);
	if (streak > 1) {
		add(localize('unwrapped.finale.daysValue', "{0} days", n(streak)), localize('unwrapped.finale.streak', "Longest streak"));
	}
	const language = editor?.languages[0]?.name ?? editor?.usage?.languages[0]?.name;
	if (language) {
		add(language, localize('unwrapped.finale.language', "Top language"));
	}
	if (editor?.git?.commits) {
		add(n(editor.git.commits), localize('unwrapped.finale.commits', "Commits"));
	}
	if (github?.pullRequestsMerged) {
		add(n(github.pullRequestsMerged), localize('unwrapped.finale.merged', "Pull requests merged"));
	}
	return stats.slice(0, 5);
}

/**
 * Turns the recap into a story: a gift to open, the year it holds, one page per chapter, a personality reveal, ideas
 * for next year and a closing card to share. Chapters keep their order and wording; each gets artwork made from its own data.
 */
export function unwrappedStoryPages(history: IUnwrappedHistory, chapters: readonly IUnwrappedChapter[]): IUnwrappedPage[] {
	const { snapshot } = history;
	const year = snapshot.year;
	const hasChat = !!snapshot.turns;
	const pages: IUnwrappedPage[] = [];
	const giftTitle = localize('unwrapped.gift.title', "Your {0} is ready.", year);
	const giftHint = localize('unwrapped.gift.hint', "Click to unwrap");
	pages.push({
		id: 'gift', kind: 'gift', accent: 'blue',
		eyebrow: localize('unwrapped.gift.eyebrow', "VS Code Reflections"),
		title: giftTitle,
		caption: giftHint,
		scene: layout => unwrappedGiftScene('ready', layout),
		text: lines(giftTitle, localize('unwrapped.gift.text', "Press Right Arrow or Enter to unwrap your year.")),
	});
	const introTitle = localize('unwrapped.intro.title', "Here's what your {0} looked like.", year);
	pages.push({
		id: 'intro', kind: 'intro', accent: 'blue',
		eyebrow: localize('unwrapped.intro.eyebrow', "Your year in VS Code"),
		title: introTitle,
		duration: 4500,
		scene: layout => unwrappedYearDigitsScene(year, layout),
		text: introTitle,
	});
	const hasRhythm = chapters.some(chapter => chapter.id === 'rhythm');
	for (const chapter of chapters) {
		if (chapter.id === 'summary' || (chapter.id === 'editorRhythm' && hasRhythm)) {
			continue;
		}
		const { scene, note } = chapterScene(chapter, snapshot, hasChat);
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
			scene,
			text: lines(unwrappedChapterText(chapter), note),
		});
	}
	const game = snakePage(snapshot, hasChat);
	if (game) {
		// The game follows the calendar it is played on.
		const after = pages.findIndex(page => page.id === (hasChat ? 'year' : 'editor'));
		pages.splice(after >= 0 ? after + 1 : pages.length, 0, game);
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
			scene: layout => unwrappedTrophyScene(layout),
			text: lines(eyebrow, localize('unwrapped.verdict.text', "You are {0}. {1}", verdict.title, verdict.tagline), ...verdict.evidence.map(item => item.text)),
		});
	}
	const steps = unwrappedNextSteps(snapshot, { suggestChat: chapters.some(chapter => chapter.id === 'tryChat') });
	const nextEyebrow = localize('unwrapped.next.eyebrow', "Where you could go next");
	const nextTitle = localize('unwrapped.next.title', "Here's where you could go in {0}.", year + 1);
	pages.push({
		id: 'next', kind: 'next', accent: 'green',
		eyebrow: nextEyebrow,
		title: nextTitle,
		steps,
		duration: 9000,
		scene: layout => unwrappedYearDigitsScene(year + 1, layout),
		text: lines(nextEyebrow, nextTitle, ...steps.map(step => localize('unwrapped.next.text', "{0}: {1}", step.title, step.detail))),
	});
	const finaleEyebrow = localize('unwrapped.finale.eyebrow', "{0} Reflections", year);
	const finaleTitle = localize('unwrapped.finale.title', "Happy coding!");
	const finaleCaption = verdict ? localize('unwrapped.finale.verdict', "You're {0}.", verdict.title) : undefined;
	const stats = unwrappedFinaleStats(history);
	pages.push({
		id: 'finale', kind: 'finale', accent: 'blue',
		eyebrow: finaleEyebrow,
		title: finaleTitle,
		caption: finaleCaption,
		stats,
		scene: layout => unwrappedFrameScene(layout),
		text: lines(finaleEyebrow, finaleTitle, finaleCaption, ...stats.map(item => item.text)),
	});
	return pages;
}
