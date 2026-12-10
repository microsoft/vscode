/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedDay, IUnwrappedYear } from './unwrappedCelebration.js';

/** One of the four chords the song cycles through, a month at a time: I, V, vi and IV. */
export interface IMixtapeChord {
	/** 0 to 3: I, V, vi, IV. */
	readonly degree: number;
	/** The root in the bass register, as a MIDI note number. */
	readonly bass: number;
	/** The pad voicing, as MIDI note numbers. */
	readonly tones: readonly number[];
	/** The chord's pitch classes, relative to the key's tonic. */
	readonly pitchClasses: readonly number[];
	/** A short chord symbol, like "Bm". */
	readonly name: string;
}

export const enum MixtapeDrum {
	Kick,
	Snare,
	Ghost,
}

/** A note in one of the tracker's channels. */
export interface IMixtapeNote {
	/** MIDI note number. */
	readonly note: number;
	/** From 0 to 1. */
	readonly velocity: number;
}

/** One row of the tracker, a 16th note of the song. Rows up to {@link IMixtapeScore.last} are days. */
export interface IMixtapeRow {
	readonly index: number;
	/** The day the row plays, or undefined for the short rest and the final hit after the last day. */
	readonly day: IUnwrappedDay | undefined;
	/** The day's activity, from 0 to 1, as the lead plays it. */
	readonly level: number;
	readonly weekend: boolean;
	/** The melody: a chat turn day (or a save day, without chat). */
	readonly lead?: IMixtapeNote;
	/** Inside the longest streak, which plays like a chorus. */
	readonly chorus: boolean;
	/** The beat of silence before a big milestone: the song holds its breath, then the milestone lands. */
	readonly breath: boolean;
	/** A save day. */
	readonly hat?: IMixtapeNote & { readonly open: boolean };
	/** A commit day. */
	readonly drum?: IMixtapeNote & { readonly kind: MixtapeDrum };
	readonly bass?: IMixtapeNote;
	readonly chord: IMixtapeChord;
	/** The chord changes on this row. */
	readonly chordChange: boolean;
	readonly milestone?: IMixtapeMilestone;
	/** The row's date, like "Mar 04", or empty after the last day. */
	readonly date: string;
	/** The day's numbers for the tracker's comment column, or empty on a quiet day. */
	readonly comment: string;
	/** The day in a sentence, for the hover and screen readers. */
	readonly description: string;
}

export type MixtapeMilestoneId = 'first' | 'count' | 'quiet' | 'streakStart' | 'streakEnd' | 'busiest' | 'last';

/** A moment the song celebrates when the playhead reaches it. */
export interface IMixtapeMilestone {
	readonly id: MixtapeMilestoneId;
	readonly row: number;
	/** The big number. */
	readonly value: string;
	readonly title: string;
	readonly caption: string;
	/** A line that stands on its own, for the row it lands on and the hover. */
	readonly label: string;
	/** A word or two for the minimap's mark. */
	readonly short: string;
	/** Lands within a bar of the milestone before it, so it joins that one instead of taking over. */
	readonly minor: boolean;
	/** Which chart ink it lands in. */
	readonly ink: number;
	/** What screen readers hear when it plays. */
	readonly announcement: string;
}

/** What the count-in shows: the busiest hour, which sets the tempo. */
export interface IMixtapeIntro {
	readonly value: string;
	readonly title: string;
	readonly caption: string;
	readonly tempo: string;
}

/** The whole song, worked out once from the year. The audio engine and the tracker both read it. */
export interface IMixtapeScore {
	readonly year: number;
	readonly hasChat: boolean;
	readonly rows: readonly IMixtapeRow[];
	/** The last row that is a day. Rows after it are a short rest and the final hit. */
	readonly last: number;
	/** The row of the final hit. */
	readonly end: number;
	/** Rows of count-in before the first day. */
	readonly countIn: number;
	/** Rows the final chord rings after the final hit. */
	readonly ring: number;
	readonly bpm: number;
	/** Seconds per row: a 16th note. */
	readonly rowSeconds: number;
	/** From 0 (night, dreamy) to 1 (dawn, bright). */
	readonly brightness: number;
	/** How much echo and reverb: more at night. */
	readonly space: number;
	/** The key's tonic as a pitch class, 0 for C. */
	readonly tonic: number;
	/** Eight notes to play along with, on keys 1 to 8: the song's pentatonic scale from its fifth up to its tonic. */
	readonly jam: readonly number[];
	/** Like "D major". */
	readonly keyName: string;
	/** The language that picked the key. */
	readonly language: string | undefined;
	readonly peakHour: number | undefined;
	readonly intro: IMixtapeIntro | undefined;
	readonly milestones: readonly IMixtapeMilestone[];
	readonly streak: { readonly start: number; readonly end: number } | undefined;
	/** Song seconds from the first count-in click to the end of the ring. */
	readonly duration: number;
}

const keyNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const trackerNames = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];

/** Each language picks a key, so the song sounds a little like what you wrote. Others play in C. */
const languageKeys: Record<string, number> = {
	'TypeScript': 2, 'TypeScript JSX': 2, 'JavaScript': 7, 'JavaScript JSX': 7, 'Python': 5, 'Java': 10, 'C#': 1, 'C++': 0, 'C': 0,
	'Go': 9, 'Rust': 4, 'Ruby': 11, 'PHP': 8, 'Swift': 6, 'Kotlin': 3, 'Dart': 3, 'HTML': 4, 'CSS': 9, 'SCSS': 9, 'Less': 9,
	'Markdown': 5, 'JSON': 7, 'JSON with Comments': 7, 'YAML': 0, 'Shell Script': 4, 'PowerShell': 10, 'Lua': 8, 'SQL': 1, 'R': 6,
	'Jupyter': 5, 'Vue': 7, 'Svelte': 4, 'Elixir': 6, 'Haskell': 11, 'Scala': 3, 'Objective-C': 1, 'F#': 6, 'Visual Basic': 10,
};

/** Major pentatonic over two octaves, as semitones above the tonic. The busiest day lands on the top note. */
const melodySteps = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];

/** I, V, vi, IV: roots above the tonic, and the chord as pitch classes. */
const progression = [
	{ root: 0, pitchClasses: [0, 4, 7], minor: false },
	{ root: 7, pitchClasses: [7, 11, 2], minor: false },
	{ root: 9, pitchClasses: [9, 0, 4], minor: true },
	{ root: 5, pitchClasses: [5, 9, 0], minor: false },
];

/** The drum for each 16th of a bar: kicks on downbeats and syncopations, snares on the backbeat, ghost notes between. */
const drumGrid: readonly (readonly [MixtapeDrum, number])[] = [
	[MixtapeDrum.Kick, 1], [MixtapeDrum.Ghost, 0.5], [MixtapeDrum.Ghost, 0.45], [MixtapeDrum.Kick, 0.72],
	[MixtapeDrum.Snare, 1], [MixtapeDrum.Ghost, 0.5], [MixtapeDrum.Kick, 0.75], [MixtapeDrum.Ghost, 0.45],
	[MixtapeDrum.Kick, 0.95], [MixtapeDrum.Ghost, 0.5], [MixtapeDrum.Kick, 0.75], [MixtapeDrum.Kick, 0.68],
	[MixtapeDrum.Snare, 1], [MixtapeDrum.Ghost, 0.5], [MixtapeDrum.Kick, 0.8], [MixtapeDrum.Ghost, 0.45],
];

const hatAccent = [0.8, 0.6, 1, 0.6];

/** Mornings play brighter and quicker, late nights slower and dreamier. */
function tempoFor(hour: number | undefined): { readonly bpm: number; readonly brightness: number; readonly space: number } {
	if (hour === undefined) {
		return { bpm: 128, brightness: 0.6, space: 0.45 };
	}
	if (hour >= 5 && hour < 9) {
		return { bpm: 148, brightness: 1, space: 0.25 };
	}
	if (hour >= 9 && hour < 12) {
		return { bpm: 142, brightness: 0.9, space: 0.3 };
	}
	if (hour >= 12 && hour < 18) {
		return { bpm: 136, brightness: 0.75, space: 0.35 };
	}
	if (hour >= 18 && hour < 22) {
		return { bpm: 128, brightness: 0.55, space: 0.5 };
	}
	return { bpm: 120, brightness: 0.35, space: 0.7 };
}

/** A MIDI note in tracker notation, like "C#4". */
export function mixtapeNoteName(note: number): string {
	return `${trackerNames[((note % 12) + 12) % 12]}${Math.floor(note / 12) - 1}`;
}

/** Puts a pitch class in the octave that starts at or above `low`. */
function inRange(pitchClass: number, low: number): number {
	return low + (((pitchClass - low) % 12) + 12) % 12;
}

function chordFor(tonic: number, degree: number): IMixtapeChord {
	const { root, pitchClasses, minor } = progression[degree];
	const padRoot = inRange(tonic + root, 52);
	const name = keyNames[(tonic + root) % 12];
	return {
		degree,
		bass: inRange(tonic + root, 36),
		tones: [padRoot, padRoot + (minor ? 3 : 4), padRoot + 7, padRoot + 12],
		pitchClasses,
		name: minor ? localize('unwrapped.mixtape.minorChord', "{0}m", name) : name,
	};
}

function formatDate(time: number): string {
	return new Date(time).toLocaleDateString(undefined, { month: 'short', day: '2-digit' });
}

function formatLongDate(time: number): string {
	return new Date(time).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

function describeDay(day: IUnwrappedDay, hasChat: boolean): string {
	const n = formatUnwrappedNumber;
	const date = formatLongDate(day.date);
	if (!day.turns && !day.saves && !day.commits) {
		return localize('unwrapped.mixtape.day.quiet', "{0}: a quiet day.", date);
	}
	const turns = day.turns === 1 ? localize('unwrapped.mixtape.day.turn', "1 chat turn") : localize('unwrapped.mixtape.day.turns', "{0} chat turns", n(day.turns));
	const saves = day.saves === 1 ? localize('unwrapped.mixtape.day.save', "1 save") : localize('unwrapped.mixtape.day.saves', "{0} saves", n(day.saves));
	const commits = day.commits === 1 ? localize('unwrapped.mixtape.day.commit', "1 commit") : localize('unwrapped.mixtape.day.commits', "{0} commits", n(day.commits));
	return hasChat
		? localize('unwrapped.mixtape.day.chat', "{0}: {1}, {2}, {3}.", date, turns, saves, commits)
		: localize('unwrapped.mixtape.day.editor', "{0}: {1}, {2}.", date, saves, commits);
}

function commentFor(day: IUnwrappedDay, hasChat: boolean): string {
	if (!day.turns && !day.saves && !day.commits) {
		return '';
	}
	const pad = (value: number) => formatUnwrappedNumber(value).padStart(3, ' ');
	return hasChat
		? localize('unwrapped.mixtape.comment.chat', "turns {0}  saves {1}  commits {2}", pad(day.turns), pad(day.saves), pad(day.commits))
		: localize('unwrapped.mixtape.comment.editor', "saves {0}  commits {1}", pad(day.saves), pad(day.commits));
}

/**
 * The note a day plays: busier days sit higher. The melody walks toward each day's height a few steps at a time, so it
 * moves like a tune instead of jumping around; after a quiet day a new phrase starts anywhere. On the beat it lands on
 * a chord tone, so it always sits in the harmony.
 */
function melodyStep(level: number, previous: number, onBeat: boolean, chord: IMixtapeChord, top: boolean): number {
	const highest = melodySteps.length - 1;
	const target = top ? highest : Math.max(0, Math.min(highest, Math.round(Math.sqrt(level) * highest)));
	const step = previous < 0 || top ? target : previous + Math.max(-3, Math.min(3, target - previous));
	if (!onBeat) {
		return step;
	}
	for (const distance of [0, -1, 1, -2, 2]) {
		const candidate = step + distance;
		if (candidate >= 0 && candidate <= highest && chord.pitchClasses.includes(melodySteps[candidate] % 12)) {
			return candidate;
		}
	}
	return step;
}

/** Turns the year into a song: a row per day from January 1 to the day of the recap, then a breath and a final chord. */
export function createMixtapeScore(year: IUnwrappedYear): IMixtapeScore {
	const n = formatUnwrappedNumber;
	const { hasChat, days } = year;
	const last = Math.max(0, Math.min(year.today, days.length - 1));
	const language = year.languages[0]?.name ?? year.history.snapshot.editor?.usage?.languages[0]?.name;
	const tonic = language !== undefined ? languageKeys[language] ?? 0 : 0;
	const { bpm, brightness, space } = tempoFor(year.peakHour);
	const rowSeconds = 60 / bpm / 4;
	const melodyBase = inRange(tonic, 55);
	const chords = progression.map((_, degree) => chordFor(tonic, degree));
	const primary = (day: IUnwrappedDay) => hasChat ? day.turns : day.saves;
	let maxSaves = 0;
	for (let i = 0; i <= last; i++) {
		maxSaves = Math.max(maxSaves, days[i].saves);
	}
	const streak = year.streak && year.streak.length >= 3 && year.streak.start <= last
		? { start: year.streak.start, end: Math.min(last, year.streak.start + year.streak.length - 1) }
		: undefined;

	// A rest after the last day, at least a beat long (the breath before the final chord), so the chord lands on a beat.
	let rest = (4 - (last % 4)) % 4;
	while (rest < 5) {
		rest += 4;
	}
	const end = last + rest;

	// Milestones, one per row; the bigger moment wins a shared row.
	const milestones: Omit<IMixtapeMilestone, 'minor'>[] = [];
	const add = (milestone: Omit<IMixtapeMilestone, 'minor'>) => {
		const existing = milestones.findIndex(item => item.row === milestone.row);
		if (existing < 0) {
			milestones.push(milestone);
		} else if (milestonePriority(milestone.id) > milestonePriority(milestones[existing].id)) {
			milestones[existing] = milestone;
		}
	};
	const unit = (count: number) => hasChat
		? count === 1 ? localize('unwrapped.mixtape.unit.turn', "1 chat turn") : localize('unwrapped.mixtape.unit.turns', "{0} chat turns", n(count))
		: count === 1 ? localize('unwrapped.mixtape.unit.save', "1 save") : localize('unwrapped.mixtape.unit.saves', "{0} saves", n(count));
	const played = days.slice(0, last + 1);
	const firstDay = played.find(day => primary(day) > 0);
	if (firstDay) {
		const date = formatDate(firstDay.date);
		add({
			id: 'first', row: firstDay.index, ink: 0, value: date,
			title: localize('unwrapped.mixtape.first.title', "Day one."),
			caption: hasChat
				? firstDay.turns === 1
					? localize('unwrapped.mixtape.first.captionOne', "your first chat of the year: 1 turn")
					: localize('unwrapped.mixtape.first.caption', "your first chat of the year: {0} turns", n(firstDay.turns))
				: firstDay.saves === 1
					? localize('unwrapped.mixtape.first.captionSave', "your first save of the year")
					: localize('unwrapped.mixtape.first.captionSaves', "your first saves of the year: {0} of them", n(firstDay.saves)),
			short: localize('unwrapped.mixtape.first.short', "Day one"),
			label: localize('unwrapped.mixtape.first.label', "Day one: {0}", unit(primary(firstDay))),
			announcement: localize('unwrapped.mixtape.first.announce', "Day one, {0}: {1}.", date, unit(primary(firstDay))),
		});
	}
	// The longest stretch without a chat turn (or a save, without chat): the melody rests, the song's breakdown.
	let gap: { start: number; length: number } | undefined;
	if (firstDay) {
		let start = -1;
		for (let i = firstDay.index; i <= last + 1; i++) {
			if (i <= last && !primary(days[i])) {
				start = start < 0 ? i : start;
			} else if (start >= 0) {
				if (!gap || i - start > gap.length) {
					gap = { start, length: i - start };
				}
				start = -1;
			}
		}
	}
	if (gap && gap.length >= 5) {
		const from = formatDate(days[gap.start].date);
		const to = formatDate(days[gap.start + gap.length - 1].date);
		add({
			id: 'quiet', row: gap.start, ink: 4, value: localize('unwrapped.mixtape.quiet.value', "{0} days", n(gap.length)),
			title: localize('unwrapped.mixtape.quiet.title', "The quiet part."),
			caption: hasChat
				? localize('unwrapped.mixtape.quiet.caption', "your longest stretch without a chat turn, {0} to {1}", from, to)
				: localize('unwrapped.mixtape.quiet.captionSaves', "your longest stretch without a save, {0} to {1}", from, to),
			short: localize('unwrapped.mixtape.quiet.short', "Longest break"),
			label: localize('unwrapped.mixtape.quiet.label', "Longest break: {0} days", n(gap.length)),
			announcement: localize('unwrapped.mixtape.quiet.announce', "The quiet part: your longest break, {0} days from {1}.", n(gap.length), from),
		});
	}
	if (streak) {
		const length = streak.end - streak.start + 1;
		const from = formatDate(days[streak.start].date);
		const to = formatDate(days[streak.end].date);
		add({
			id: 'streakStart', row: streak.start, ink: 2, value: from,
			title: localize('unwrapped.mixtape.streakStart.title', "Here comes the streak."),
			caption: localize('unwrapped.mixtape.streakStart.caption', "{0} days in a row start today", n(length)),
			short: localize('unwrapped.mixtape.streakStart.short', "Streak starts"),
			label: localize('unwrapped.mixtape.streakStart.label', "Streak starts: {0} days in a row", n(length)),
			announcement: localize('unwrapped.mixtape.streakStart.announce', "Your longest streak starts on {0}.", from),
		});
		add({
			id: 'streakEnd', row: streak.end, ink: 2, value: n(length),
			title: localize('unwrapped.mixtape.streakEnd.title', "Days in a row."),
			caption: localize('unwrapped.mixtape.streakEnd.caption', "your longest streak, {0} to {1}", from, to),
			short: localize('unwrapped.mixtape.streakEnd.short', "{0} day streak", n(length)),
			label: localize('unwrapped.mixtape.streakEnd.label', "Streak: {0} days", n(length)),
			announcement: localize('unwrapped.mixtape.streakEnd.announce', "{0} days in a row, your longest streak.", n(length)),
		});
	}
	const busiest = year.busiestDay && year.busiestDay.index <= last ? year.busiestDay : undefined;
	if (busiest) {
		const date = formatDate(busiest.date);
		add({
			id: 'busiest', row: busiest.index, ink: 3, value: n(primary(busiest)),
			title: localize('unwrapped.mixtape.busiest.title', "Your busiest day."),
			caption: hasChat
				? primary(busiest) === 1 ? localize('unwrapped.mixtape.busiest.captionOne', "chat turn on {0}", date) : localize('unwrapped.mixtape.busiest.caption', "chat turns on {0}", date)
				: primary(busiest) === 1 ? localize('unwrapped.mixtape.busiest.captionSave', "save on {0}", date) : localize('unwrapped.mixtape.busiest.captionSaves', "saves on {0}", date),
			short: localize('unwrapped.mixtape.busiest.short', "Busiest day"),
			label: localize('unwrapped.mixtape.busiest.label', "Busiest day: {0}", unit(primary(busiest))),
			announcement: localize('unwrapped.mixtape.busiest.announce', "Your busiest day, {0}: {1}.", date, unit(primary(busiest))),
		});
	}
	let total = 0;
	for (const day of played) {
		total += primary(day);
	}
	// Round numbers passed on the way, the biggest three that come well before the end.
	const thresholds = [100, 500, 1000, 5000, 10000, 50000, 100000].filter(value => value <= total * 0.9).slice(-3);
	let running = 0;
	let next = 0;
	for (let i = 0; i <= last && next < thresholds.length; i++) {
		running += primary(days[i]);
		while (next < thresholds.length && running >= thresholds[next]) {
			const threshold = thresholds[next++];
			const date = formatDate(days[i].date);
			add({
				id: 'count', row: i, ink: 1, value: n(threshold),
				title: hasChat
					? localize('unwrapped.mixtape.count.title', "Turn {0}.", n(threshold))
					: localize('unwrapped.mixtape.count.titleSaves', "Save {0}.", n(threshold)),
				caption: hasChat
					? localize('unwrapped.mixtape.count.caption', "chat turns so far, reached on {0}", date)
					: localize('unwrapped.mixtape.count.captionSaves', "saves so far, reached on {0}", date),
				short: hasChat ? localize('unwrapped.mixtape.count.short', "Turn {0}", n(threshold)) : localize('unwrapped.mixtape.count.shortSaves', "Save {0}", n(threshold)),
				label: hasChat
					? localize('unwrapped.mixtape.count.label', "Turn {0}", n(threshold))
					: localize('unwrapped.mixtape.count.labelSaves', "Save {0}", n(threshold)),
				announcement: localize('unwrapped.mixtape.count.announce', "{0} on {1}.", unit(threshold), date),
			});
		}
	}
	const summary = year.chapter(hasChat ? 'year' : 'editor');
	add({
		id: 'last', row: end, ink: 0,
		value: summary?.value ?? n(total),
		title: summary?.title ?? localize('unwrapped.mixtape.last.title', "That's a wrap."),
		caption: summary?.caption ?? unit(total),
		short: localize('unwrapped.mixtape.last.short', "The end"),
		label: localize('unwrapped.mixtape.last.label', "The end: {0}", unit(total)),
		announcement: summary
			? localize('unwrapped.mixtape.last.announce', "{0} {1} {2}.", summary.title, summary.value, summary.caption)
			: unit(total),
	});
	milestones.sort((a, b) => a.row - b.row);
	let previousMajor = Number.NEGATIVE_INFINITY;
	const placed: IMixtapeMilestone[] = milestones.map(milestone => {
		const minor = milestone.id !== 'last' && milestone.row - previousMajor < 12;
		if (!minor) {
			previousMajor = milestone.row;
		}
		return { ...milestone, minor };
	});
	const milestoneAt = new Map(placed.map(milestone => [milestone.row, milestone]));

	// A beat of silence before each big milestone, so it lands hard. The ending holds its breath after the last day.
	const breaths = new Set<number>();
	let previousDrop = 0;
	for (const milestone of placed) {
		if (milestone.minor) {
			continue;
		}
		if (milestone.id !== 'first') {
			const from = milestone.id === 'last' ? last + 1 : Math.max(previousDrop + 8, milestone.row - 4);
			for (let row = from; row < milestone.row; row++) {
				breaths.add(row);
			}
		}
		previousDrop = milestone.row;
	}

	const rows: IMixtapeRow[] = [];
	let previousChord: IMixtapeChord | undefined;
	let previousStep = -1;
	for (let index = 0; index <= end; index++) {
		const day = index <= last ? days[index] : undefined;
		const q = index % 16;
		const beatDay = days[Math.min(last, index - (index % 4))];
		const chord = day ? chords[new Date(beatDay.date).getMonth() % 4] : chords[0];
		const chordChange = chord !== previousChord;
		previousChord = chord;
		if (!day) {
			const final = index === end;
			rows.push({
				index, day, level: 0, weekend: false, chorus: false, breath: breaths.has(index), chord, chordChange, milestone: milestoneAt.get(index),
				drum: final ? { kind: MixtapeDrum.Kick, note: 36, velocity: 1 } : undefined,
				bass: final ? { note: chord.bass, velocity: 0.9 } : undefined,
				lead: final ? { note: melodyBase + 12, velocity: 0.8 } : undefined,
				date: '', comment: '', description: '',
			});
			continue;
		}
		const weekday = new Date(day.date).getDay();
		const weekend = weekday === 0 || weekday === 6;
		const soften = weekend ? 0.55 : 1;
		const chorus = !!streak && index >= streak.start && index <= streak.end;
		const level = day.level;
		const leadStep = level > 0 ? melodyStep(level, previousStep, q % 4 === 0, chord, index === busiest?.index) : -1;
		previousStep = leadStep;
		const savesLevel = maxSaves ? Math.log1p(day.saves) / Math.log1p(maxSaves) : 0;
		const [drumKind, drumAccent] = drumGrid[q];
		let bass: IMixtapeNote | undefined;
		if (q % 4 === 0) {
			const note = q === 12 ? (chord.bass + 7 > 47 ? chord.bass - 5 : chord.bass + 7) : chord.bass;
			bass = { note, velocity: (q === 0 ? 0.85 : 0.72) * (weekend ? 0.85 : 1) };
		} else if (chorus && q % 4 === 2) {
			bass = { note: chord.bass + 12, velocity: 0.45 };
		}
		rows.push({
			index, day, level, weekend, chorus, breath: breaths.has(index), chord, chordChange, bass, milestone: milestoneAt.get(index),
			lead: leadStep >= 0 ? { note: melodyBase + melodySteps[leadStep], velocity: (0.5 + 0.5 * Math.sqrt(level)) * (q % 4 === 0 ? 1 : 0.86) * soften } : undefined,
			hat: day.saves > 0 ? { note: q % 4 === 2 && savesLevel > 0.55 ? 46 : 42, open: q % 4 === 2 && savesLevel > 0.55, velocity: (0.35 + 0.65 * savesLevel) * hatAccent[q % 4] * soften } : undefined,
			drum: day.commits > 0 ? {
				kind: drumKind,
				note: drumKind === MixtapeDrum.Kick ? 36 : drumKind === MixtapeDrum.Snare ? 38 : 37,
				velocity: drumAccent * (0.65 + 0.35 * Math.min(1, day.commits / 4)) * soften,
			} : undefined,
			date: formatDate(day.date),
			comment: commentFor(day, hasChat),
			description: describeDay(day, hasChat),
		});
	}

	const rhythm = year.chapter(hasChat ? 'rhythm' : 'editorRhythm');
	const countIn = 16;
	const ring = 20;
	return {
		year: year.year,
		hasChat,
		rows,
		last,
		end,
		countIn,
		ring,
		bpm,
		rowSeconds,
		brightness,
		space,
		tonic,
		jam: melodySteps.slice(3).map(step => melodyBase + step),
		keyName: localize('unwrapped.mixtape.key', "{0} major", keyNames[tonic]),
		language,
		peakHour: year.peakHour,
		intro: rhythm ? {
			value: rhythm.value,
			title: rhythm.title,
			caption: rhythm.caption,
			tempo: localize('unwrapped.mixtape.intro.tempo', "Your busiest hour sets the tempo: {0} BPM", bpm),
		} : undefined,
		milestones: placed,
		streak,
		duration: (countIn + end + 1 + ring) * rowSeconds,
	};
}

function milestonePriority(id: MixtapeMilestoneId): number {
	return ['first', 'quiet', 'streakStart', 'streakEnd', 'count', 'busiest', 'last'].indexOf(id);
}
