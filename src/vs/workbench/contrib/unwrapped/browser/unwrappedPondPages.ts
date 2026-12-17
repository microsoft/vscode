/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IUnwrappedHistory } from './unwrappedHistory.js';
import { IPondScene, PondShore, PondTone } from './unwrappedPond.js';
import { IPondMonth, pondCalmScene, pondCoverScene, pondDropsScene, pondFireworksScene, pondHourglassScene, pondKoiScene, pondLanternsScene, pondMoonsScene, pondRhythmScene, pondStreamsScene, pondSyntaxGlyphs, pondTeamScene, pondTokensScene, pondTreeScene, pondVerdictScene } from './unwrappedPondScenes.js';
import { IUnwrappedQuote } from './unwrappedQuotes.js';
import { IUnwrappedChapter, IUnwrappedNextStep, IUnwrappedStat, formatUnwrappedCompact, formatUnwrappedNumber, unwrappedChapterText, unwrappedNextSteps, unwrappedVerdict } from './unwrappedPresentation.js';
import { unwrappedLastDay } from './unwrappedScenes.js';
import { unwrappedFinaleStats } from './unwrappedStory.js';

/** A color key for a page's picture, such as which rings are input tokens. */
export interface IUnwrappedPondLegend {
	readonly label: string;
	readonly tone: number;
}

export interface IUnwrappedPondStep {
	readonly step: IUnwrappedNextStep;
	readonly tone: number;
}

/** One page of Reflections: a few words over a picture drawn from the page's numbers. */
export interface IUnwrappedPondPage {
	readonly id: string;
	/** What the page is about, for screen readers, such as the chapter's name. */
	readonly label: string;
	/** A small line above the title. */
	readonly eyebrow?: string;
	readonly title: string;
	readonly value?: string;
	/** The number behind {@link value}, when it can count up. */
	readonly amount?: number;
	readonly format?: (value: number) => string;
	readonly caption?: string;
	/** A short line that says how to read the picture. */
	readonly note?: string;
	/** A line that stays on this page and out of shared images, such as a GitHub username. */
	readonly aside?: string;
	/** Where the page is set, like the caption on a postcard. */
	readonly place?: string;
	readonly legend?: readonly IUnwrappedPondLegend[];
	readonly stats?: readonly IUnwrappedStat[];
	readonly steps?: readonly IUnwrappedPondStep[];
	/** Notes from the team, each with its author. */
	readonly notes?: readonly IUnwrappedQuote[];
	readonly chapter?: IUnwrappedChapter;
	/** The title resolves out of glyphs as the page arrives. */
	readonly decode?: boolean;
	readonly scene: IPondScene;
	/** Everything on the page as plain text, for screen readers and the Accessible View. */
	readonly text: string;
}

/** Chapters that the cards used to have but Reflections leaves out, to keep the story short. */
const leftOut = new Set(['toolkit', 'projects', 'editor', 'extensions', 'blobby', 'summary']);

function lines(...parts: (string | undefined)[]): string {
	return parts.filter(part => !!part).join('\n');
}

function percent(share: number): string {
	return localize('unwrapped.pond.percent', "{0}%", Math.max(1, Math.round(share * 100)));
}

/** Twelve months of a year of daily counts: how many of each month's days so far had activity. */
function months(daily: readonly number[], year: number, last: number, describe: (count: number) => string): { months: IPondMonth[]; busiest: number } {
	const start = Date.UTC(year, 0, 1);
	const result: IPondMonth[] = [];
	let busiest = 0;
	let most = -1;
	for (let month = 0; month < 12; month++) {
		const from = Math.round((Date.UTC(year, month, 1) - start) / 86_400_000);
		const to = Math.min(Math.round((Date.UTC(year, month + 1, 1) - start) / 86_400_000), last + 1);
		let active = 0;
		let total = 0;
		for (let day = from; day < to; day++) {
			const count = daily[day] ?? 0;
			total += count;
			if (count > 0) {
				active++;
			}
		}
		const elapsed = Math.max(0, to - from);
		if (total > most) {
			most = total;
			busiest = month;
		}
		const name = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long' });
		result.push({
			// A month you showed up in always shows at least a sliver, so a light year still has its moons.
			fullness: elapsed && active ? Math.max(0.14, active / elapsed) : 0,
			description: elapsed
				? localize('unwrapped.pond.month', "{0}: {1} of {2} days, {3}", name, formatUnwrappedNumber(active), formatUnwrappedNumber(elapsed), describe(total))
				: localize('unwrapped.pond.monthAhead', "{0}: still ahead", name),
		});
	}
	return { months: result, busiest };
}

export interface IUnwrappedPondOptions {
	/** Notes from the team to gather on a page of their own, before the summary. */
	readonly notes?: readonly IUnwrappedQuote[];
}

const redmond = () => localize('unwrapped.pond.redmond', "Redmond");
const zurich = () => localize('unwrapped.pond.zurich', "Zurich");

/** The story alternates between the two lakes where VS Code is built, starting in Redmond and ending in Zurich. */
function placed(page: IUnwrappedPondPage, index: number, last: boolean): IUnwrappedPondPage {
	const shore: PondShore = index === 0 ? 'redmond' : last ? 'zurich' : index % 2 ? 'zurich' : 'redmond';
	return { ...page, place: shore === 'redmond' ? redmond() : zurich(), scene: { ...page.scene, shore } };
}

/**
 * Builds the story: a cover, one page per chapter that Reflections keeps, the verdict, ideas for next year and a
 * summary to share. Every page keeps its chapter's numbers and wording; its picture is drawn from the same numbers.
 */
export function unwrappedPondPages(history: IUnwrappedHistory, chapters: readonly IUnwrappedChapter[], options: IUnwrappedPondOptions = {}): IUnwrappedPondPage[] {
	const { snapshot } = history;
	const year = snapshot.year;
	const pages: IUnwrappedPondPage[] = [];
	const coverTitle = localize('unwrapped.pond.cover.title', "Your {0} in VS Code", year);
	const coverCaption = localize('unwrapped.pond.cover.caption', "A look back at your year, drawn from the history on this device.");
	pages.push({
		id: 'opening',
		label: localize('unwrapped.pond.cover.label', "VS Code Reflections"),
		title: coverTitle,
		caption: coverCaption,
		decode: true,
		scene: pondCoverScene(),
		text: lines(coverTitle, coverCaption),
	});
	const last = unwrappedLastDay(year, snapshot.asOf);
	const hasRhythm = chapters.some(chapter => chapter.id === 'rhythm');
	const yearChapter = chapters.find(chapter => chapter.id === 'year') ?? chapters.find(chapter => chapter.id === 'editor');
	for (const chapter of chapters) {
		if (chapter === yearChapter) {
			const saves = chapter.id === 'editor';
			const daily = saves ? snapshot.editor?.daily : snapshot.daily;
			if (!daily?.length) {
				continue;
			}
			const describe = (count: number) => saves
				? count === 1 ? localize('unwrapped.pond.save', "1 save") : localize('unwrapped.pond.saves', "{0} saves", formatUnwrappedNumber(count))
				: count === 1 ? localize('unwrapped.pond.turn', "1 chat turn") : localize('unwrapped.pond.turns', "{0} chat turns", formatUnwrappedNumber(count));
			const year12 = months(daily, year, last, describe);
			// Someone who started partway through the year sees why the first moons are dark.
			const first = year12.months.findIndex(month => month.fullness > 0);
			const started = first >= 3 ? new Date(year, first, 1).toLocaleDateString(undefined, { month: 'long' }) : undefined;
			const note = started
				? localize('unwrapped.pond.year.noteStarted', "Each moon is a month. Yours began to fill in {0}.", started)
				: saves
					? localize('unwrapped.pond.year.noteSaves', "Each moon is a month, as full as the days you saved something.")
					: localize('unwrapped.pond.year.note', "Each moon is a month, as full as the days you showed up.");
			pages.push({
				id: 'year', label: chapter.label, title: chapter.title,
				value: chapter.value, amount: chapter.amount, format: chapter.format, caption: chapter.caption,
				note, chapter,
				scene: pondMoonsScene(year12.months, year12.busiest),
				text: lines(unwrappedChapterText(chapter), note, ...year12.months.map(month => month.description)),
			});
			continue;
		}
		if (leftOut.has(chapter.id) || (chapter.id === 'editorRhythm' && hasRhythm)) {
			continue;
		}
		const page = chapterPage(chapter, history);
		if (page) {
			pages.push(page);
		}
	}
	const verdict = unwrappedVerdict(snapshot);
	if (verdict) {
		const eyebrow = localize('unwrapped.pond.verdict.eyebrow', "So, who were you this year?");
		pages.push({
			id: 'verdict', label: localize('unwrapped.pond.verdict.label', "Your verdict"),
			eyebrow, title: verdict.title, caption: verdict.tagline, stats: verdict.evidence, decode: true,
			scene: pondVerdictScene(verdict.id === 'earlyBird' ? 'sun' : 'moon'),
			text: lines(eyebrow, localize('unwrapped.verdict.text', "You are {0}. {1}", verdict.title, verdict.tagline), ...verdict.evidence.map(item => item.text)),
		});
	}
	const tones = [PondTone.blue, PondTone.green, PondTone.purple];
	const steps = unwrappedNextSteps(snapshot, { suggestChat: chapters.some(chapter => chapter.id === 'tryChat') });
	const nextTitle = localize('unwrapped.pond.next.title', "Where you could go in {0}", year + 1);
	pages.push({
		id: 'next', label: localize('unwrapped.pond.next.label', "Next year"),
		title: nextTitle,
		steps: steps.map((step, i) => ({ step, tone: tones[i % tones.length] })),
		scene: pondDropsScene(steps.map((_, i) => tones[i % tones.length])),
		text: lines(nextTitle, ...steps.map(step => localize('unwrapped.next.text', "{0}: {1}", step.title, step.detail))),
	});
	const notes = options.notes ?? [];
	if (notes.length) {
		const teamTitle = localize('unwrapped.pond.team.title', "Notes from the team");
		pages.push({
			id: 'team', label: teamTitle,
			title: teamTitle, notes,
			scene: pondTeamScene(notes.length),
			text: lines(teamTitle, ...notes.map(note => localize('unwrapped.pond.team.text', "{0} ({1}): {2}", note.name, note.role, note.text))),
		});
	}
	const stats = unwrappedFinaleStats(history);
	const finaleTitle = localize('unwrapped.pond.finale.title', "Your {0} in VS Code", year);
	const finaleCaption = verdict ? localize('unwrapped.finale.verdict', "You're {0}.", verdict.title) : localize('unwrapped.pond.finale.caption', "Thanks for building with us.");
	const finaleNote = localize('unwrapped.pond.finale.note', "Happy coding! Click the sky for more fireworks.");
	pages.push({
		id: 'finale', label: localize('unwrapped.pond.finale.label', "Your summary"),
		title: finaleTitle, caption: finaleCaption, stats, aside: finaleNote,
		scene: pondFireworksScene(),
		text: lines(finaleTitle, finaleCaption, ...stats.map(item => item.text)),
	});
	return pages.map((page, index) => placed(page, index, index === pages.length - 1));
}

/** The loading, empty and error states. */
export function unwrappedPondMessage(id: string, label: string, title: string, caption: string): IUnwrappedPondPage {
	return { id, label, title, caption, scene: pondCalmScene(), text: lines(title, caption) };
}

function chapterPage(chapter: IUnwrappedChapter, history: IUnwrappedHistory): IUnwrappedPondPage | undefined {
	const { snapshot, github } = history;
	const base = {
		id: chapter.id, label: chapter.label, title: chapter.title,
		value: chapter.value, amount: chapter.amount, format: chapter.format, caption: chapter.caption,
		chapter,
	};
	const text = (...extra: (string | undefined)[]) => lines(unwrappedChapterText(chapter), ...extra);
	switch (chapter.id) {
		case 'tokens': {
			const input = snapshot.inputTokens;
			const output = snapshot.outputTokens;
			return {
				...base,
				legend: [
					{ label: localize('unwrapped.pond.tokens.input', "{0} input", formatUnwrappedCompact(input)), tone: PondTone.blue },
					{ label: localize('unwrapped.pond.tokens.output', "{0} output", formatUnwrappedCompact(output)), tone: PondTone.purple },
				],
				scene: pondTokensScene(input + output ? input / (input + output) : 1),
				text: text(),
			};
		}
		case 'rhythm':
		case 'editorRhythm': {
			const saves = chapter.hoursKind === 'saves';
			const note = localize('unwrapped.pond.rhythm.note', "Day arcs through the sky and night lies in the water. Bigger dots were busier hours.");
			return {
				...base, note,
				scene: pondRhythmScene(chapter.hours ?? [], hour => {
					const count = formatUnwrappedNumber(chapter.hours?.[hour] ?? 0);
					const time = `${String(hour).padStart(2, '0')}:00`;
					return saves
						? localize('unwrapped.pond.hourSaves', "{0}: {1} saves", time, count)
						: localize('unwrapped.pond.hourTurns', "{0}: {1} turn starts", time, count);
				}),
				text: text(note),
			};
		}
		case 'longest': {
			// A few minutes is not a marathon, so shorter runs get a title that fits.
			const minutes = (snapshot.longestTurnMs ?? 0) / 60_000;
			const title = minutes < 5
				? localize('unwrapped.pond.longest.short', "Short and sweet.")
				: minutes < 30
					? localize('unwrapped.pond.longest.medium', "Taking its time.")
					: chapter.title;
			return { ...base, title, scene: pondHourglassScene(), text: text().replace(chapter.title, title) };
		}
		case 'models': {
			const total = snapshot.models.reduce((sum, model) => sum + model.count, 0) || 1;
			return {
				...base,
				scene: pondLanternsScene(snapshot.models.map(model => ({
					label: localize('unwrapped.pond.model', "{0} {1}", model.displayName ?? model.id, percent(model.count / total)),
					share: model.count / total,
				}))),
				text: text(),
			};
		}
		case 'languages': {
			const top = (chapter.ranking ?? []).slice(0, 3);
			const koiTones = [PondTone.warm, PondTone.red, PondTone.blue];
			const note = localize('unwrapped.pond.languages.note', "Each koi is drawn in its language's own syntax.");
			return {
				...base, note,
				legend: top.map((item, i) => ({ label: item.name, tone: koiTones[i] })),
				scene: pondKoiScene(top.map((item, i) => ({ glyphs: pondSyntaxGlyphs(item.name), tone: koiTones[i] }))),
				text: text(note),
			};
		}
		case 'commits': {
			const git = snapshot.editor?.git;
			const added = git?.insertions ?? 0;
			const removed = git?.deletions ?? 0;
			return {
				...base,
				legend: [
					{ label: localize('unwrapped.pond.commits.added', "{0} lines added", formatUnwrappedCompact(added)), tone: PondTone.green },
					{ label: localize('unwrapped.pond.commits.removed', "{0} removed", formatUnwrappedCompact(removed)), tone: PondTone.red },
				],
				scene: pondTreeScene(added + removed ? removed / (added + removed) : 0, git?.commits ?? 0),
				text: text(),
			};
		}
		case 'github':
			return {
				...base,
				caption: localize('unwrapped.pond.github.caption', "pull requests merged this year"),
				aside: github ? localize('unwrapped.pond.github.aside', "From GitHub, signed in as @{0}.", github.login) : undefined,
				scene: pondStreamsScene((chapter.ranking ?? []).map(item => item.count)),
				text: text(),
			};
		case 'tryChat':
			return { ...base, scene: pondDropsScene([PondTone.dim, PondTone.mid, PondTone.dim]), text: text() };
		default:
			return undefined;
	}
}
