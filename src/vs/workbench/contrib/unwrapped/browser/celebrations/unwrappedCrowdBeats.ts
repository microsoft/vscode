/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { IUnwrappedChapter, formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedDay, IUnwrappedYear } from './unwrappedCelebration.js';
import { CrowdFlagMode, ICrowdFlagLabels } from './unwrappedCrowdScene.js';
import { CrowdIcon } from './unwrappedCrowdShapes.js';

/** What the crowd does in a beat. */
export type CrowdBeatKind = 'first' | 'crowd' | 'chapter' | 'busiest' | 'streak' | 'dial' | 'spell' | 'verdict' | 'finale';

/** One moment of the celebration: what the crowd forms, what it types and what it says. */
export interface ICrowdBeat {
	/** The moment's name, for fixtures and stills. */
	readonly id: string;
	readonly kind: CrowdBeatKind;
	/** A short label above the number, like the chapter's name. */
	readonly eyebrow?: string;
	/** The number the crowd types, in the editor font. */
	readonly value?: string;
	/** The days that type the value, by day index, one per character. */
	readonly typists?: readonly number[];
	/** Kayla's chapter title, or a short line of our own. */
	readonly title?: string;
	readonly caption?: string;
	/** Days that light up in the diff inserted color, like the days with a commit. */
	readonly lit?: (day: IUnwrappedDay) => boolean;
	/** Which count the open flags show next to the date. */
	readonly flags?: CrowdFlagMode;
	/** Plots the crowd: each day at its date across the stage and as high as this count. */
	readonly plot?: (day: IUnwrappedDay) => number;
	/** An icon the crowd forms, and which days form it. */
	readonly icon?: CrowdIcon;
	readonly iconDays?: (day: IUnwrappedDay) => boolean;
	/** The word the crowd spells. */
	readonly spell?: string;
	readonly spellFamily?: 'code' | 'ui';
	/** Turn starts (or saves) by local hour, for the dial. */
	readonly hours?: readonly number[];
	readonly peakHour?: number;
	/** How long autoplay stays on the beat, in milliseconds. */
	readonly duration: number;
	/** What the beat says, for screen readers. */
	readonly text: string;
}

/** A date the way the flags show it, such as "Oct 22". */
export function crowdDate(date: number): string {
	return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A day's counts, one per line, for the flag under the date. Only what the day has. */
export function crowdDayDetails(day: IUnwrappedDay): string[] {
	const n = formatUnwrappedNumber;
	const lines: string[] = [];
	if (day.turns) {
		lines.push(day.turns === 1 ? localize('unwrapped.crowd.day.turn', "1 chat turn") : localize('unwrapped.crowd.day.turns', "{0} chat turns", n(day.turns)));
	}
	if (day.saves) {
		lines.push(day.saves === 1 ? localize('unwrapped.crowd.day.save', "1 save") : localize('unwrapped.crowd.day.saves', "{0} saves", n(day.saves)));
	}
	if (day.commits) {
		lines.push(day.commits === 1 ? localize('unwrapped.crowd.day.commit', "1 commit") : localize('unwrapped.crowd.day.commits', "{0} commits", n(day.commits)));
	}
	return lines;
}

/** A day's flag text: its date, or its date with a count, such as "Oct 22: 39". Days without the count show the date. */
export function crowdFlagLabels(day: IUnwrappedDay): ICrowdFlagLabels {
	const date = crowdDate(day.date);
	const n = formatUnwrappedNumber;
	const withCount = (count: number) => count ? localize('unwrapped.crowd.flag.count', "{0}: {1}", date, n(count)) : date;
	return { date, day: new Date(day.date).toLocaleDateString(undefined, { day: 'numeric' }), turns: withCount(day.turns), saves: withCount(day.saves), commits: withCount(day.commits) };
}

/** What screen readers hear about a day: its date and each count it has, such as "Oct 22: 3 chat turns, 1 save". */
export function crowdDayAnnouncement(day: IUnwrappedDay, chat: boolean): string {
	const details = crowdDayDetails(chat ? day : { ...day, turns: 0 });
	return details.length ? localize('unwrapped.crowd.day.announce', "{0}: {1}", crowdDate(day.date), details.join(', ')) : crowdDate(day.date);
}

/** The days that count as showing up: with a chat turn, or with a save when the year has no chat. */
export function crowdActiveDays(year: IUnwrappedYear): IUnwrappedDay[] {
	return year.days.filter(day => !day.future && (year.hasChat ? day.turns > 0 : day.saves > 0));
}

/**
 * Whether the year's streak is the one the finale counts. The finale takes the longer of the chat and save streaks,
 * but a year with chat has cursors only for its chat days, so its crowd can only stand for the chat streak.
 */
export function crowdStreakIsFinale(year: IUnwrappedYear): boolean {
	if (!year.hasChat) {
		return true;
	}
	let saves = 0;
	let run = 0;
	for (const day of year.days) {
		run = day.saves > 0 ? run + 1 : 0;
		saves = Math.max(saves, run);
	}
	return (year.streak?.length ?? 0) >= saves;
}

/** Builds the beats the year has, in order. Chapters the year doesn't have are skipped. */
export function crowdBeats(year: IUnwrappedYear, active: readonly IUnwrappedDay[]): ICrowdBeat[] {
	const n = formatUnwrappedNumber;
	const chat = year.hasChat;
	const beats: ICrowdBeat[] = [];
	const finaleBeat = (): ICrowdBeat => {
		const finaleTitle = year.verdict ? localize('unwrapped.crowd.finale.verdict', "You're {0}.", year.verdict.title) : localize('unwrapped.crowd.finale.title', "Happy coding!");
		const finaleEyebrow = localize('unwrapped.crowd.finale.eyebrow', "{0} Unwrapped", year.year);
		return {
			id: 'finale', kind: 'finale',
			eyebrow: finaleEyebrow,
			title: finaleTitle,
			duration: Number.POSITIVE_INFINITY,
			text: [localize('unwrapped.crowd.announce.finale', "{0}. {1}", finaleEyebrow, finaleTitle), ...year.finale.map(stat => stat.text)].join('\n'),
		};
	};
	if (!active.length) {
		// A year with activity but no day to stand for, like commits alone, still gets its totals.
		beats.push(finaleBeat());
		return beats;
	}
	const first = active[0];
	const last = active[active.length - 1];
	/** The busiest days by a count, busiest first. */
	const ranked = (count: (day: IUnwrappedDay) => number) => active.filter(day => count(day) > 0).sort((a, b) => count(b) - count(a) || a.index - b.index).map(day => day.index);
	/** Days spread across the year, for numbers no single day owns. */
	const spread = (count: number) => Array.from({ length: count }, (_, i) => active[Math.round(i * (active.length - 1) / Math.max(1, count - 1))].index);
	const typists = (value: string, days: readonly number[]) => Array.from(value, (_, i) => days.length ? days[i % days.length] : first.index);
	const chapterBeat = (id: string, chapter: IUnwrappedChapter, days: readonly number[], extra: Partial<ICrowdBeat> = {}): ICrowdBeat => ({
		id, kind: 'chapter',
		eyebrow: chapter.label,
		value: chapter.value,
		typists: typists(chapter.value, days),
		title: chapter.title,
		caption: chapter.caption,
		duration: 4800,
		text: localize('unwrapped.crowd.announce.chapter', "{0} {1} {2}", chapter.title, chapter.value, chapter.caption),
		...extra,
	});

	const firstTitle = chat
		? localize('unwrapped.crowd.first.title', "Every day you showed up, as a cursor.")
		: localize('unwrapped.crowd.first.titleEditor', "Every day you saved something, as a cursor.");
	beats.push({
		id: 'first', kind: 'first',
		value: String(year.year),
		typists: typists(String(year.year), [first.index]),
		title: firstTitle,
		duration: 3200,
		text: localize('unwrapped.crowd.announce.first', "{0}. {1}", year.year, firstTitle),
	});

	const crowdCaption = chat
		? localize('unwrapped.crowd.crowd.caption', "one cursor for every day you showed up, from {0} to {1}", crowdDate(first.date), crowdDate(last.date))
		: localize('unwrapped.crowd.crowd.captionEditor', "one cursor for every day you saved something, from {0} to {1}", crowdDate(first.date), crowdDate(last.date));
	const crowdTitle = localize('unwrapped.crowd.crowd.title', "Here's your crowd.");
	beats.push({
		id: 'crowd', kind: 'crowd',
		eyebrow: crowdDate(last.date),
		value: n(active.length),
		title: crowdTitle,
		caption: crowdCaption,
		duration: 9000,
		text: localize('unwrapped.crowd.announce.chapter', "{0} {1} {2}", crowdTitle, n(active.length), crowdCaption),
	});

	const yearChapter = year.chapter('year');
	const editor = year.chapter('editor');
	if (yearChapter) {
		beats.push(chapterBeat('turns', yearChapter, ranked(day => day.turns), { flags: 'turns', plot: day => day.turns }));
	} else if (editor) {
		// Without chat, saves are the year's lead number, plotted like turns would be.
		beats.push(chapterBeat('saves', editor, ranked(day => day.saves), { flags: 'saves', plot: day => day.saves }));
	}

	const busiest = year.busiestDay;
	if (busiest && active.length > 2) {
		const count = chat ? busiest.turns : busiest.saves;
		const title = chat
			? count === 1 ? localize('unwrapped.crowd.busiest.titleOne', "1 chat turn in one day.") : localize('unwrapped.crowd.busiest.title', "{0} chat turns in one day.", n(count))
			: count === 1 ? localize('unwrapped.crowd.busiest.titleEditorOne', "1 save in one day.") : localize('unwrapped.crowd.busiest.titleEditor', "{0} saves in one day.", n(count));
		const eyebrow = localize('unwrapped.crowd.busiest.eyebrow', "Your busiest day");
		const caption = localize('unwrapped.crowd.busiest.caption', "The whole crowd came out for it.");
		beats.push({
			id: 'busiest', kind: 'busiest',
			eyebrow,
			value: crowdDate(busiest.date),
			typists: typists(crowdDate(busiest.date), [busiest.index]),
			title,
			caption,
			duration: 5200,
			text: localize('unwrapped.crowd.announce.busiest', "{0}: {1} {2}", eyebrow, crowdDate(busiest.date), title),
		});
	}

	const streak = year.streak;
	if (streak && streak.length > 1) {
		const start = year.days[streak.start];
		const end = year.days[streak.start + streak.length - 1];
		const value = n(streak.length);
		// When the finale's streak counts saves and is longer, this one says it counts chat days.
		const eyebrow = crowdStreakIsFinale(year)
			? localize('unwrapped.crowd.streak.eyebrow', "Longest streak")
			: localize('unwrapped.crowd.streak.eyebrowChat', "Longest chat streak");
		const title = localize('unwrapped.crowd.streak.title', "days in a row.");
		const caption = localize('unwrapped.crowd.streak.caption', "{0} to {1}, no days off.", crowdDate(start.date), crowdDate(end.date));
		beats.push({
			id: 'streak', kind: 'streak',
			flags: 'day',
			eyebrow,
			value,
			typists: typists(value, [start.index, end.index]),
			title,
			caption,
			duration: 5400,
			text: localize('unwrapped.crowd.announce.streak', "{0}: {1} {2} {3}", eyebrow, value, title, caption),
		});
	}

	const rhythm = year.chapter('rhythm') ?? year.chapter('editorRhythm');
	if (rhythm && year.peakHour !== undefined) {
		beats.push(chapterBeat('rhythm', rhythm, spread(rhythm.value.length), { kind: 'dial', hours: year.hours, peakHour: year.peakHour }));
	}

	if (editor && yearChapter) {
		beats.push(chapterBeat('saves', editor, ranked(day => day.saves), { flags: 'saves', icon: 'save', iconDays: day => day.saves > 0 }));
	}

	const languages = year.chapter('languages');
	const language = languages?.ranking?.[0]?.name;
	if (languages && language && active.length >= 24) {
		beats.push({
			id: 'languages', kind: 'spell',
			eyebrow: languages.label,
			spell: language,
			spellFamily: 'code',
			title: languages.title,
			caption: localize('unwrapped.crowd.valueCaption', "{0} {1}", languages.value, languages.caption),
			duration: 5600,
			text: localize('unwrapped.crowd.announce.chapter', "{0} {1} {2}", languages.title, languages.value, languages.caption),
		});
	}

	const commits = year.chapter('commits');
	if (commits) {
		beats.push(chapterBeat('commits', commits, ranked(day => day.commits), { lit: day => day.commits > 0, flags: 'commits', icon: 'commit', iconDays: day => day.commits > 0 }));
	}

	const github = year.chapter('github');
	if (github) {
		beats.push(chapterBeat('github', github, spread(github.value.length), { icon: 'merge' }));
	}

	const verdict = year.verdict;
	if (verdict) {
		const eyebrow = localize('unwrapped.crowd.verdict.eyebrow', "So, who were you this year?");
		beats.push({
			id: 'verdict', kind: active.length >= 24 ? 'spell' : 'chapter',
			eyebrow,
			spell: verdict.title,
			spellFamily: 'ui',
			value: active.length >= 24 ? undefined : verdict.title,
			caption: verdict.tagline,
			duration: 6400,
			text: localize('unwrapped.crowd.announce.verdict', "{0} You're {1}. {2}", eyebrow, verdict.title, verdict.tagline),
		});
	}

	beats.push(finaleBeat());
	return beats;
}
