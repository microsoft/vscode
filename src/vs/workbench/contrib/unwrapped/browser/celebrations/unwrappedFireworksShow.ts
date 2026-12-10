/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { IUnwrappedRanking } from '../../common/unwrapped.js';
import { formatUnwrappedNumber, formatUnwrappedRankingCount, IUnwrappedChapter } from '../unwrappedPresentation.js';
import { IUnwrappedColors, IUnwrappedDay, IUnwrappedYear } from './unwrappedCelebration.js';
import { fireworksDarken, fireworksMix, fireworksOpaque, IFireworksGlyph } from './unwrappedFireworksSky.js';

type FireworksTone = 'keyword' | 'string' | 'number' | 'comment' | 'function' | 'type' | 'variable' | 'punctuation';

interface ICodeChar {
	readonly char: string;
	readonly tone: FireworksTone;
}

/** The colors a show draws with: the theme's own, deepened on light themes so characters read as ink on paper. */
export interface IFireworksPalette {
	readonly inks: readonly string[];
	readonly cursor: string;
	readonly foreground: string;
	readonly muted: string;
	/** Days without activity. */
	readonly quiet: string;
	readonly ghost: string;
	readonly added: string;
	readonly removed: string;
	readonly syntax: Readonly<Record<FireworksTone, string>>;
	readonly highContrast: boolean;
}

export function fireworksPalette(colors: IUnwrappedColors): IFireworksPalette {
	const light = colors.kind === 'light';
	const ink = (color: string) => light ? fireworksDarken(fireworksOpaque(color), 0.14) : fireworksOpaque(color);
	const foreground = fireworksOpaque(colors.foreground);
	return {
		inks: colors.inks.map(ink),
		cursor: fireworksOpaque(colors.cursor),
		foreground,
		muted: fireworksOpaque(colors.muted),
		quiet: colors.highContrast ? fireworksOpaque(colors.muted) : fireworksMix(fireworksOpaque(colors.lineNumber), fireworksOpaque(colors.background), light ? 0.15 : 0.3),
		ghost: colors.ghost,
		added: colors.highContrast ? ink(colors.inks[2]) : light ? fireworksDarken(fireworksOpaque(colors.inserted), 0.42) : fireworksOpaque(colors.inserted),
		removed: colors.highContrast ? ink(colors.inks[5]) : light ? fireworksDarken(fireworksOpaque(colors.removed), 0.2) : fireworksMix(fireworksOpaque(colors.removed), colors.inks[5], 0.5),
		syntax: {
			keyword: ink(colors.syntax.keyword),
			string: ink(colors.syntax.string),
			number: ink(colors.syntax.number),
			comment: ink(colors.syntax.comment),
			function: ink(colors.syntax.function),
			type: ink(colors.syntax.type),
			variable: ink(colors.syntax.variable),
			punctuation: foreground,
		},
		highContrast: colors.highContrast,
	};
}

/** Short, generic code in each language. Sparks are its characters; numbers made of it read as lines of that code. */
const snippets: readonly { readonly match: RegExp; readonly code: string; readonly keywords: readonly string[] }[] = [
	{ match: /^(typescript|javascript|typescriptreact|javascriptreact|typescript jsx|javascript jsx|tsx|jsx)$/i, code: 'const sky = new Sky(); for (const spark of sky.burst()) { spark.land(); } export default sky; ', keywords: ['const', 'new', 'for', 'of', 'export', 'default'] },
	{ match: /^python$/i, code: 'def launch(sky): for spark in sky.burst(): spark.land() return sky ', keywords: ['def', 'for', 'in', 'return'] },
	{ match: /^(css|scss|less|sass)$/i, code: '.sky { color: blue; margin: 0; } .spark:hover { opacity: 1; } ', keywords: [] },
	{ match: /^html$/i, code: '<div class="sky"><span id="spark">1</span></div> ', keywords: ['div', 'span'] },
	{ match: /^(json|jsonc|json with comments|jsonl)$/i, code: '{ "sky": true, "sparks": [0, 1], "launch": "now" } ', keywords: ['true'] },
	{ match: /^markdown$/i, code: '# Launch ## Sky - spark **bright** _land_ [0](1) ', keywords: [] },
	{ match: /^rust$/i, code: 'fn launch(sky: &Sky) -> bool { let mut n = 0; sky.burst(); true } ', keywords: ['fn', 'let', 'mut', 'true'] },
	{ match: /^go$/i, code: 'func launch(sky Sky) bool { n := 0; sky.Burst(); return true } ', keywords: ['func', 'return', 'true'] },
	{ match: /^java$/i, code: 'public class Sky { void launch() { burst(); return; } } ', keywords: ['public', 'class', 'void', 'return'] },
	{ match: /^(c#|csharp)$/i, code: 'public class Sky { void Launch() => Burst(); bool On = true; } ', keywords: ['public', 'class', 'void', 'bool', 'true'] },
	{ match: /^(c|c\+\+|cpp|objective-c)$/i, code: 'int main(void) { launch(); return 0; } ', keywords: ['int', 'void', 'return'] },
	{ match: /^(shell script|shellscript|bash|powershell|batch)$/i, code: 'echo "launch" && sky --burst | land; exit 0 ', keywords: ['echo', 'exit'] },
	{ match: /^yaml$/i, code: 'sky: launch: true sparks: [0, 1] ', keywords: ['true'] },
	{ match: /^ruby$/i, code: 'def launch(sky) sky.burst.each { |s| s.land } end ', keywords: ['def', 'end'] },
	{ match: /^git$/i, code: 'gh pr merge --squash && git push ', keywords: ['gh', 'git'] },
];

const fallbackSnippet = { code: '{ } ( ) [ ] => ; 0 1 = + * < > ', keywords: [] as readonly string[] };

function tokenize(code: string, keywords: readonly string[]): ICodeChar[] {
	const chars: ICodeChar[] = [];
	const pattern = /(?<text>"[^"]*"|'[^']*')|(?<digits>\b\d+\b)|(?<word>[A-Za-z_$][\w$]*)|(?<space>\s+)|(?<other>.)/g;
	for (const match of code.matchAll(pattern)) {
		const value = match[0];
		const groups = match.groups ?? {};
		let tone: FireworksTone = 'punctuation';
		if (groups.text) {
			tone = 'string';
		} else if (groups.digits) {
			tone = 'number';
		} else if (groups.word) {
			tone = keywords.includes(value) ? 'keyword' : /^[A-Z]/.test(value) ? 'type' : code[(match.index ?? 0) + value.length] === '(' ? 'function' : 'variable';
		}
		for (const char of value) {
			chars.push({ char: groups.space ? ' ' : char, tone });
		}
	}
	return chars;
}

/** A language's code, read character by character, endlessly. */
class CodeStream {
	private readonly chars: readonly ICodeChar[];
	private readonly solid: readonly ICodeChar[];
	/** The share of characters that are not spaces. */
	readonly fill: number;

	constructor(language: string | undefined, private readonly palette: IFireworksPalette) {
		const snippet = snippets.find(candidate => language && candidate.match.test(language.trim())) ?? fallbackSnippet;
		this.chars = tokenize(snippet.code, snippet.keywords);
		this.solid = this.chars.filter(char => char.char !== ' ');
		this.fill = this.solid.length / Math.max(1, this.chars.length);
	}

	/** Cell `index` of a number read row by row. Spaces leave the cell empty, as in code. */
	cell(index: number, color?: string, highlight?: string): IFireworksCell | undefined {
		const char = this.chars[index % this.chars.length];
		return char.char === ' ' ? undefined : { char: char.char, color: color ?? this.palette.syntax[char.tone], highlight };
	}

	/** Character `index` with its spaces, for a band whose every cell takes a spark: spaces land blank but highlighted. */
	landing(index: number, highlight: string): IFireworksCell {
		const char = this.chars[index % this.chars.length];
		return { char: char.char, color: this.palette.syntax[char.tone], highlight };
	}

	/** Spark `index`: always a character. */
	spark(index: number, color?: string): IFireworksGlyph {
		const char = this.solid[index % this.solid.length];
		return { char: char.char, color: color ?? this.palette.syntax[char.tone] };
	}

	/** The first characters, as typed ghost text. */
	text(length: number): string {
		return this.chars.slice(0, length).map(char => char.char).join('').trim();
	}
}

/** What lands on a cell: a character, its color, and the color of the soft highlight behind it. */
export interface IFireworksCell extends IFireworksGlyph {
	readonly highlight?: string;
}

/** One shell of a beat. Its sparks stand for something real: a turn, a day, a commit, a file. */
export interface IFireworksRocket {
	/** Seconds after the beat starts. */
	readonly delay: number;
	/** Where it leaves the launch line, from 0 (left) to 1 (right). */
	readonly from: number;
	/** Where it bursts, as shares of the sky's width and height. Leave out to burst over the number. */
	readonly at?: { readonly x: number; readonly y: number };
	/** Seconds to climb; 0 pops in place. */
	readonly rise: number;
	readonly sparks: number;
	/** The character and color of spark `index` while it flies: landing sparks first, then glitter. */
	glyph(index: number): IFireworksGlyph;
	/** What spark `index` lands as, in a band. Defaults to what flies. */
	land?(index: number): IFireworksCell;
	/** The soft highlight of the cells it lands on, unless the cell has its own. */
	readonly highlight?: string;
	/** The caret's color. */
	readonly ink: string;
	readonly trail: string;
	readonly trailLife?: number;
	/** Types the trail once over the whole climb. */
	readonly spread?: boolean;
	readonly flag?: string;
	/** Burst radius as a share of the sky's smaller side. */
	readonly radius?: number;
	readonly caret?: number;
	/** A ring of carets leads the burst. */
	readonly ring?: boolean;
	/** False when its sparks only fall as glitter. */
	readonly lands?: boolean;
	/** The number its sparks land in, for beats with several. */
	readonly formation?: number;
	readonly gravity?: number;
	/** Scales the characters' size in flight. */
	readonly size?: number;
}

/** A value the sparks spell. */
export interface IFireworksNumber {
	readonly text: string;
	/**
	 * How the number's cells are shared: `reading` fills them row by row from one stream of code; `bands` gives each
	 * rocket a band from left to right, in proportion to its sparks, so the number doubles as a stacked bar.
	 */
	readonly order: 'reading' | 'bands';
	/**
	 * Reading order: what lands on cell `index`, with `visible` characters before it, on line `row` of the number.
	 * Undefined leaves the cell blank, like a space in code.
	 */
	cell?(index: number, visible: number, row: number): IFireworksCell | undefined;
	/** The share of cells that get a character, for reading order. */
	readonly fill?: number;
	/** The whole text forms from sparks, letters too, as for words you type yourself. */
	readonly whole?: boolean;
	/** Bands keep their sparks in order from left to right, so the number reads as a timeline. Otherwise each band reads row by row. */
	readonly timeline?: boolean;
}

export interface IFireworksLegendItem {
	readonly name: string;
	readonly value: string;
	readonly ink: string;
	/** A character to show as the swatch, like + and - for lines added and removed. */
	readonly glyph?: string;
}

export interface IFireworksStat {
	readonly value: string;
	readonly label: string;
}

/** One firework of the show: a chapter's number, how it goes up, and the words under it. */
export interface IFireworksBeat {
	readonly id: string;
	readonly label: string;
	readonly title: string;
	readonly caption: string;
	/** What the sparks mean, in one short line. */
	readonly note?: string;
	readonly legend?: readonly IFireworksLegendItem[];
	readonly stats?: readonly IFireworksStat[];
	/** The label's color. */
	readonly ink: string;
	readonly announcement: string;
	/** Seconds the settled number holds before the next launch. */
	readonly hold: number;
	readonly numbers: readonly IFireworksNumber[];
	readonly rockets: readonly IFireworksRocket[];
	/** A color the sky tints toward while the beat shows, like the light of an hour of the day. */
	readonly tint?: string;
	/** Ghost text typed on the launch line before the first launch. */
	readonly prelude?: string;
	/** The finale's totals, laid out as a board. */
	readonly board?: readonly IFireworksStat[];
}

/** The year's top language as highlighted code, cell by cell, for drawing numbers made of code outside the sky. */
export function fireworksCode(year: IUnwrappedYear, palette: IFireworksPalette): (index: number) => IFireworksCell | undefined {
	const code = new CodeStream(languagesOf(year)[0]?.name, palette);
	return index => code.cell(index);
}

/** A language people can launch: its color and its code. */
export interface IFireworksLanguage {
	readonly name: string;
	readonly ink: string;
	readonly weight: number;
	readonly trail: string;
	spark(index: number): IFireworksGlyph;
}

const maxSparks = 2400;
const n = formatUnwrappedNumber;

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function hash(index: number, salt: number): number {
	return (Math.imul(index + 1, 2654435761) ^ Math.imul(salt + 7, 40503)) >>> 0;
}

function truncate(text: string, length: number): string {
	return text.length > length ? `${text.slice(0, length - 3).trimEnd()}...` : text;
}

function announce(value: string, caption: string, title: string): string {
	return localize('unwrapped.fireworks.announce', "{0} {1}. {2}", value, caption, title);
}

function languagesOf(year: IUnwrappedYear): readonly IUnwrappedRanking[] {
	const editor = year.history.snapshot.editor;
	return year.languages.length ? year.languages : editor?.usage?.languages.length ? editor.usage.languages : editor?.recentLanguages ?? [];
}

/** The languages of the year, for the shells people launch themselves. */
export function fireworksLanguages(year: IUnwrappedYear, palette: IFireworksPalette): IFireworksLanguage[] {
	const ranking = languagesOf(year).slice(0, 6);
	if (!ranking.length) {
		const stream = new CodeStream(undefined, palette);
		return [{ name: '', ink: palette.inks[0], weight: 1, trail: stream.text(12), spark: index => stream.spark(index, palette.inks[index % 3]) }];
	}
	return ranking.map((item, i) => {
		const stream = new CodeStream(item.name, palette);
		const ink = palette.inks[i % palette.inks.length];
		return { name: item.name, ink, weight: item.count, trail: stream.text(14), spark: index => stream.spark(index, ink) };
	});
}

function isActive(year: IUnwrappedYear, day: IUnwrappedDay): boolean {
	return year.hasChat ? day.turns > 0 : day.saves > 0;
}

function shortDate(time: number): string {
	return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** The time of day an hour belongs to, as an ink: night purple, morning gold, afternoon blue, evening orange. */
function hourInk(hour: number, palette: IFireworksPalette): string {
	if (hour < 5 || hour >= 22) {
		return palette.inks[1];
	}
	if (hour < 12) {
		return palette.inks[4];
	}
	if (hour < 18) {
		return palette.inks[0];
	}
	return palette.inks[3];
}

/** Builds the show: one firework per chapter, in the recap's order, with a grand shell for the verdict and a finale. */
export function fireworksShow(year: IUnwrappedYear, palette: IFireworksPalette): IFireworksBeat[] {
	const code = new CodeStream(languagesOf(year)[0]?.name, palette);
	const beats: IFireworksBeat[] = [opener(year, palette)];
	const hasRhythm = year.chapters.some(chapter => chapter.id === 'rhythm');
	const push = (beat: IFireworksBeat | undefined) => {
		if (beat) {
			beats.push(beat);
		}
	};
	for (const chapter of year.chapters) {
		switch (chapter.id) {
			case 'year':
				push(turnsBeat(chapter, year, palette, code));
				push(daysBeat(chapter, year, palette, code));
				push(streakBeat(chapter, year, palette, code));
				break;
			case 'editor':
				push(savesBeat(chapter, year, palette, code));
				if (!year.hasChat) {
					push(daysBeat(chapter, year, palette, code));
					push(streakBeat(chapter, year, palette, code));
				}
				break;
			case 'rhythm':
				push(rhythmBeat(chapter, palette, code));
				break;
			case 'editorRhythm':
				if (!hasRhythm) {
					push(rhythmBeat(chapter, palette, code));
				}
				break;
			case 'longest':
				push(longestBeat(chapter, year, palette, code));
				break;
			case 'tokens':
				push(tokensBeat(chapter, year, palette, code));
				break;
			case 'commits':
				push(commitsBeat(chapter, year, palette, code));
				break;
			case 'github':
				push(githubBeat(chapter, palette));
				break;
			default:
				push(chapter.ranking?.length ? rankingBeat(chapter, palette, code) : chapterBeat(chapter, palette, code));
		}
	}
	push(verdictBeat(year, palette, code));
	beats.push(finaleBeat(year, palette, code));
	return beats;
}

function opener(year: IUnwrappedYear, palette: IFireworksPalette): IFireworksBeat {
	const days = year.days;
	const active = days.filter(day => isActive(year, day)).length;
	const code = new CodeStream(languagesOf(year)[0]?.name, palette);
	const glyph = (index: number): IFireworksGlyph => {
		const day = days[index];
		if (!day || day.future) {
			return { char: '0', color: palette.ghost };
		}
		return isActive(year, day) ? { char: '1', color: palette.inks[0] } : { char: '0', color: palette.quiet };
	};
	// Each character is a day: days you showed up land as code in the top language, quiet days as comments, days ahead as ghost text.
	const cell = (index: number, visible: number): IFireworksCell | undefined => {
		const char = code.cell(index);
		const day = days[visible];
		if (!char || !day) {
			return char;
		}
		if (day.future) {
			return { char: char.char, color: palette.ghost, highlight: palette.ghost };
		}
		return isActive(year, day) ? char : { char: char.char, color: palette.syntax.comment, highlight: palette.quiet };
	};
	const title = localize('unwrapped.fireworks.opener.title', "Your {0}, in fireworks.", year.year);
	const caption = year.hasChat
		? localize('unwrapped.fireworks.opener.caption', "One spark for every day of the year. The bright ones are the {0} days you showed up.", n(active))
		: localize('unwrapped.fireworks.opener.captionEditor', "One spark for every day of the year. The bright ones are the {0} days you saved something.", n(active));
	const prelude = `unwrap(${year.year})`;
	return {
		id: 'opener',
		label: localize('unwrapped.fireworks.opener.label', "VS Code Unwrapped"),
		title,
		caption,
		ink: palette.inks[0],
		announcement: localize('unwrapped.fireworks.opener.announce', "{0} {1}", title, caption),
		hold: 1.8,
		prelude,
		numbers: [{ text: String(year.year), order: 'reading', cell, fill: code.fill }],
		rockets: [{ delay: 0.65, from: 0.5, rise: 0.95, sparks: days.length, glyph, ink: palette.cursor, trail: prelude, ring: true, radius: 0.34 }],
	};
}

function turnsBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const turns = chapter.amount ?? year.history.snapshot.turns;
	const sparks = Math.max(1, Math.min(maxSparks, turns));
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: turns > maxSparks
			? localize('unwrapped.fireworks.turns.noteCapped', "One spark for every chat turn, up to {0}.", n(maxSparks))
			: localize('unwrapped.fireworks.turns.note', "One spark for every chat turn."),
		ink: palette.inks[0],
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 2.1,
		numbers: [{ text: chapter.value, order: 'reading', cell: index => code.cell(index), fill: code.fill }],
		rockets: [{ delay: 0, from: 0.5, rise: 0.95, sparks, glyph: index => code.spark(index + 977), ink: palette.cursor, trail: `turns = ${turns}`, ring: true, radius: 0.36 }],
	};
}

function daysBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat | undefined {
	const total = year.days.filter(day => isActive(year, day)).length;
	if (!total) {
		return undefined;
	}
	const rockets: IFireworksRocket[] = [];
	for (let month = 0; month < 12; month++) {
		const count = year.days.filter(day => new Date(day.date).getMonth() === month && isActive(year, day)).length;
		if (!count) {
			continue;
		}
		const x = 0.1 + 0.8 * month / 11;
		const ink = palette.inks[month % 2 === 0 ? 0 : 2];
		rockets.push({
			delay: month * 0.1, from: x, at: { x, y: 0.3 - 0.12 * Math.sin(Math.PI * month / 11) }, rise: 0.75,
			sparks: count, glyph: () => ({ char: '1', color: ink }), ink, trail: '', highlight: ink,
			flag: new Date(year.year, month, 1).toLocaleDateString(undefined, { month: 'short' }),
			radius: 0.05 + 0.06 * count / 31,
		});
	}
	const elapsed = year.today + 1;
	const title = localize('unwrapped.fireworks.days.title', "You kept coming back.");
	const caption = year.hasChat
		? localize('unwrapped.fireworks.days.caption', "days you showed up, out of {0} so far", n(elapsed))
		: localize('unwrapped.fireworks.days.captionEditor', "days you saved something, out of {0} so far", n(elapsed));
	return {
		id: 'days',
		label: chapter.label,
		title,
		caption,
		note: localize('unwrapped.fireworks.days.note', "One shell for every month, one spark for every day."),
		ink: palette.inks[2],
		announcement: announce(n(total), caption, title),
		hold: 1.8,
		numbers: [{ text: n(total), order: 'reading', cell: index => code.cell(index + 300), fill: code.fill }],
		rockets,
	};
}

function streakBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat | undefined {
	const streak = year.streak;
	if (!streak || streak.length < 2) {
		return undefined;
	}
	const length = streak.length;
	const perPop = Math.max(8, Math.min(60, Math.round(560 / length)));
	const gap = Math.min(0.14, 1.8 / length);
	const rockets: IFireworksRocket[] = [{
		delay: 0, from: 0.12, at: { x: 0.12, y: 0.36 }, rise: 0.7, sparks: 0, lands: false,
		glyph: () => ({ char: '1', color: palette.cursor }), ink: palette.cursor, trail: 'streak++',
	}];
	for (let k = 0; k < length; k++) {
		const day = year.days[streak.start + k];
		const date = String(new Date(day.date).getDate());
		const ink = palette.inks[k % 4];
		const t = k / (length - 1);
		rockets.push({
			delay: 0.7 + k * gap, from: 0.12 + 0.76 * t, at: { x: 0.12 + 0.76 * t, y: 0.36 - 0.12 * Math.sin(Math.PI * t) }, rise: 0,
			sparks: perPop, glyph: index => ({ char: date[index % date.length], color: ink }), ink, trail: '', radius: 0.06, highlight: ink,
		});
	}
	const title = localize('unwrapped.fireworks.streak.title', "On a roll.");
	const caption = localize('unwrapped.fireworks.streak.caption', "days in a row, your longest streak");
	return {
		id: 'streak',
		label: chapter.label,
		title,
		caption,
		note: localize('unwrapped.fireworks.streak.note', "{0} to {1}. One pop for every day, made of its date.", shortDate(year.days[streak.start].date), shortDate(year.days[streak.start + length - 1].date)),
		ink: palette.inks[3],
		announcement: announce(n(length), caption, title),
		hold: 1.8,
		numbers: [{ text: n(length), order: 'reading', cell: index => code.cell(index + 600), fill: code.fill }],
		rockets,
	};
}

function rhythmBeat(chapter: IUnwrappedChapter, palette: IFireworksPalette, code: CodeStream): IFireworksBeat | undefined {
	const hours = chapter.hours ?? [];
	const max = Math.max(0, ...hours);
	if (!max) {
		return undefined;
	}
	const scale = Math.min(1, maxSparks / sum(hours));
	const peak = hours.indexOf(max);
	const rockets: IFireworksRocket[] = [];
	hours.forEach((count, hour) => {
		if (!count) {
			return;
		}
		const share = count / max;
		const x = 0.06 + 0.88 * hour / 23;
		const ink = hourInk(hour, palette);
		const digits = String(hour).padStart(2, '0');
		rockets.push({
			delay: hour * 0.035, from: x, at: { x, y: 0.86 - 0.6 * share }, rise: 0.45 + 0.55 * share,
			sparks: Math.max(1, Math.round(count * scale)), glyph: index => ({ char: digits[index % 2], color: ink }),
			land: index => code.spark(hour * 97 + index), highlight: ink,
			ink, trail: '01', trailLife: 1.1, flag: hour === peak ? chapter.value : undefined, radius: 0.03 + 0.08 * share,
		});
	});
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: chapter.hoursKind === 'saves'
			? localize('unwrapped.fireworks.rhythm.noteSaves', "One shell for every hour of the day, as high as the saves you made in it.")
			: localize('unwrapped.fireworks.rhythm.note', "One shell for every hour of the day, as high as the turns you started in it."),
		ink: hourInk(peak, palette),
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.9,
		tint: hourInk(peak, palette),
		numbers: [{ text: chapter.value, order: 'bands' }],
		rockets,
	};
}

/** Minute marks up to the run's length, typed along a long fuse: "5m 10m 15m ... 51m 49s". */
function fuse(seconds: number, value: string): string {
	const minutes = Math.floor(seconds / 60);
	const marks: string[] = [];
	if (minutes >= 2) {
		const step = minutes >= 30 ? 5 : minutes >= 10 ? 2 : 1;
		for (let minute = step; minute < minutes; minute += step) {
			marks.push(localize('unwrapped.fireworks.minutes', "{0}m", minute));
		}
	} else {
		for (let second = 10; second < seconds; second += 10) {
			marks.push(localize('unwrapped.fireworks.seconds', "{0}s", second));
		}
	}
	marks.push(value);
	return marks.join(' ');
}

function longestBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const seconds = Math.max(1, Math.round((year.history.snapshot.longestTurnMs ?? 0) / 1000));
	const ink = palette.inks[2];
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: seconds > maxSparks
			? localize('unwrapped.fireworks.longest.noteCapped', "A long fuse, and one spark for every second it ran, up to {0}.", n(maxSparks))
			: localize('unwrapped.fireworks.longest.note', "A long fuse, and one spark for every second it ran."),
		ink,
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.9,
		numbers: [{ text: chapter.value, order: 'reading', cell: index => code.cell(index, undefined, ink), fill: code.fill }],
		rockets: [{
			delay: 0, from: 0.5, rise: 2.5, sparks: Math.min(maxSparks, seconds), glyph: index => code.spark(index + 131, ink),
			ink: palette.cursor, trail: fuse(seconds, chapter.value), trailLife: 3.2, spread: true, caret: 3, radius: 0.5, gravity: 150,
		}],
	};
}

function tokensBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const { inputTokens, outputTokens } = year.history.snapshot;
	const total = Math.max(1, inputTokens + outputTokens);
	const unit = Math.pow(10, Math.max(0, Math.ceil(Math.log10(total / 2000))));
	const sparks = Math.max(1, Math.min(maxSparks, Math.round(total / unit)));
	const input = Math.round(sparks * inputTokens / total);
	const inks = [palette.inks[0], palette.inks[1]];
	const [inputFact, outputFact] = chapter.split ?? [];
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: unit === 1
			? localize('unwrapped.fireworks.tokens.noteOne', "One spark for every token.")
			: localize('unwrapped.fireworks.tokens.note', "One spark for every {0} tokens.", n(unit)),
		legend: inputFact && outputFact ? [
			{ name: inputFact.label, value: inputFact.value, ink: inks[0] },
			{ name: outputFact.label, value: outputFact.value, ink: inks[1] },
		] : undefined,
		ink: palette.inks[1],
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.9,
		numbers: [{ text: chapter.value, order: 'bands' }],
		// Input and output go up as two flagged shells, each as big as its share, then gather into one number.
		rockets: [
			{
				delay: 0, from: 0.3, at: { x: 0.3, y: 0.3 }, rise: 0.95, sparks: Math.max(1, input), glyph: index => code.spark(index + 53, inks[0]), land: index => code.landing(index + 53, inks[0]),
				ink: inks[0], trail: `tokens += ${total}`, flag: inputFact?.label, radius: 0.1 + 0.24 * Math.sqrt(inputTokens / total),
			},
			{
				delay: 0.45, from: 0.72, at: { x: 0.72, y: 0.22 }, rise: 0.8, sparks: Math.max(1, sparks - input), glyph: index => code.spark(index + 9, inks[1]), land: index => code.landing(index + 9, inks[1]),
				ink: inks[1], trail: '', flag: outputFact?.label, radius: 0.1 + 0.24 * Math.sqrt(outputTokens / total),
			},
		],
	};
}

function rankingBeat(chapter: IUnwrappedChapter, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const ranking = chapter.ranking ?? [];
	const items = ranking.slice(0, 6);
	const total = Math.max(1, sum(ranking.map(item => item.count)));
	const scale = total > maxSparks ? maxSparks / total : total < 600 ? 600 / total : 1;
	const leader = Math.max(1, items[0]?.count ?? 1);
	const rockets: IFireworksRocket[] = items.map((item, i) => {
		const t = items.length > 1 ? i / (items.length - 1) : 0.5;
		const ink = palette.inks[i % palette.inks.length];
		const stream = chapter.id === 'languages' ? new CodeStream(item.name, palette) : code;
		return {
			delay: 0.12 * i, from: 0.2 + 0.6 * t, at: { x: 0.14 + 0.72 * t, y: 0.2 + (i % 2) * 0.09 }, rise: 0.85,
			sparks: Math.max(3, Math.round(item.count * scale)),
			glyph: index => stream.spark(index + i * 41, ink), land: index => stream.landing(index + i * 41, ink),
			ink, trail: '', flag: truncate(item.name, 28), radius: 0.07 + 0.09 * Math.sqrt(item.count / leader),
		};
	});
	const rest = sum(ranking.slice(items.length).map(item => item.count));
	if (rest) {
		rockets.push({
			delay: 0.12 * items.length, from: 0.85, at: { x: 0.9, y: 0.26 }, rise: 0.85, sparks: Math.max(3, Math.round(rest * scale)),
			glyph: index => code.spark(index + 500, palette.muted), land: index => code.landing(index + 500, palette.muted), ink: palette.muted, trail: '', radius: 0.08,
		});
	}
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: rest
			? localize('unwrapped.fireworks.ranking.noteRest', "One flagged shell for each of the top {0}, with sparks in proportion to its count. The rest go up together.", items.length)
			: localize('unwrapped.fireworks.ranking.note', "One flagged shell for each, with sparks in proportion to its count."),
		legend: items.slice(0, 5).map((item, i) => ({ name: truncate(item.name, 32), value: formatUnwrappedRankingCount(chapter, item.count), ink: palette.inks[i % palette.inks.length] })),
		ink: palette.inks[0],
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 2.1,
		numbers: [{ text: chapter.value, order: 'bands' }],
		rockets,
	};
}

function savesBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const days = year.days.filter(day => day.saves > 0);
	const total = Math.max(1, sum(days.map(day => day.saves)));
	const most = Math.max(1, ...days.map(day => day.saves));
	const scale = Math.min(1, maxSparks / total);
	const count = Math.max(2, year.days.length);
	const rockets: IFireworksRocket[] = days.map(day => {
		const x = 0.06 + 0.88 * day.index / (count - 1);
		return {
			delay: 0.15 + 1.8 * day.index / count, from: x, at: { x, y: 0.1 + 0.34 * (hash(day.index, 3) % 1000) / 1000 }, rise: 0,
			sparks: Math.max(1, Math.round(day.saves * scale)), glyph: index => code.spark(day.index * 7 + index),
			ink: palette.inks[0], trail: '', radius: 0.02 + 0.05 * Math.sqrt(day.saves / most), size: 0.8,
		};
	});
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: localize('unwrapped.fireworks.saves.note', "One pop for every day you saved something, as big as that day's saves."),
		ink: palette.inks[0],
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.9,
		numbers: [{ text: chapter.value, order: 'bands' }],
		rockets,
	};
}

function commitsBeat(chapter: IUnwrappedChapter, year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const git = year.history.snapshot.editor?.git;
	const insertions = git?.insertions ?? 0;
	const deletions = git?.deletions ?? 0;
	const share = insertions + deletions ? insertions / (insertions + deletions) : 1;
	const commits = Math.max(1, chapter.amount ?? 1);
	const perCommit = Math.max(1, Math.min(8, Math.round(520 / commits)));
	const days = year.days.filter(day => day.commits > 0);
	const count = Math.max(2, year.days.length);
	const glyph = (index: number, salt: number): IFireworksGlyph => (hash(index, salt) % 1000) / 1000 < share ? { char: '+', color: palette.added } : { char: '-', color: palette.removed };
	const rockets: IFireworksRocket[] = days.map(day => {
		const x = 0.06 + 0.88 * day.index / (count - 1);
		return {
			delay: 0.15 + 1.8 * day.index / count, from: x, at: { x, y: 0.12 + 0.32 * (hash(day.index, 11) % 1000) / 1000 }, rise: 0,
			sparks: Math.min(maxSparks, day.commits * perCommit), glyph: index => glyph(index, day.index),
			ink: palette.added, trail: '', radius: 0.03 + 0.012 * Math.min(6, day.commits), size: 0.9,
		};
	});
	const [added, removed] = chapter.split ?? [];
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: localize('unwrapped.fireworks.commits.note', "One pop for every day you committed. It lands as a diff: added and removed lines in proportion to yours."),
		legend: added && removed ? [
			{ name: added.label, value: added.value, ink: palette.added, glyph: '+' },
			{ name: removed.label, value: removed.value, ink: palette.removed, glyph: '-' },
		] : undefined,
		ink: palette.added,
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.9,
		// Lands as a diff: each line of the number is an added or a removed line, in proportion to your lines.
		numbers: [{ text: chapter.value, order: 'reading', fill: code.fill, cell: (index, _visible, row) => code.cell(index + 70, undefined, (hash(row, 9) % 1000) / 1000 < share ? palette.added : palette.removed) }],
		rockets,
	};
}

function githubBeat(chapter: IUnwrappedChapter, palette: IFireworksPalette): IFireworksBeat {
	const merged = Math.max(1, chapter.amount ?? 1);
	const perPullRequest = merged >= 160 ? 1 : Math.ceil(160 / merged);
	const stream = new CodeStream('git', palette);
	const ink = palette.added;
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		note: perPullRequest === 1
			? localize('unwrapped.fireworks.github.note', "One spark for every pull request merged.")
			: localize('unwrapped.fireworks.github.noteMany', "{0} sparks for every pull request merged.", n(perPullRequest)),
		ink,
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.9,
		numbers: [{ text: chapter.value, order: 'reading', cell: index => stream.cell(index, undefined, ink), fill: stream.fill }],
		rockets: [{ delay: 0, from: 0.5, rise: 0.95, sparks: Math.min(maxSparks, merged * perPullRequest), glyph: index => stream.spark(index, ink), ink, trail: 'gh pr merge', ring: true, radius: 0.34 }],
	};
}

function chapterBeat(chapter: IUnwrappedChapter, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	return {
		id: chapter.id,
		label: chapter.label,
		title: chapter.title,
		caption: chapter.caption,
		ink: palette.inks[1],
		announcement: announce(chapter.value, chapter.caption, chapter.title),
		hold: 1.8,
		numbers: [{ text: chapter.value, order: 'reading', cell: index => code.cell(index + 40), fill: code.fill }],
		rockets: [{ delay: 0, from: 0.5, rise: 0.9, sparks: 560, glyph: index => code.spark(index + 211), ink: palette.cursor, trail: code.text(10), radius: 0.3 }],
	};
}

function verdictBeat(year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat | undefined {
	const verdict = year.verdict;
	if (!verdict) {
		return undefined;
	}
	const kicker = localize('unwrapped.fireworks.verdict.kicker', "So, who were you this year?");
	const turns = year.history.snapshot.turns;
	return {
		id: 'verdict',
		label: kicker,
		title: verdict.title,
		caption: verdict.tagline,
		stats: verdict.evidence.map(item => ({ value: item.value, label: item.label })),
		ink: palette.inks[4],
		announcement: localize('unwrapped.fireworks.verdict.announce', "You're {0}. {1}", verdict.title, verdict.tagline),
		hold: 3.6,
		numbers: [{ text: verdict.evidence.map(item => item.value).join(' '), order: 'reading', cell: index => code.cell(index + 17), fill: code.fill }],
		rockets: [{
			delay: 0, from: 0.5, rise: 1.35, sparks: Math.max(600, Math.min(maxSparks, turns)), glyph: index => code.spark(index + 311),
			ink: palette.cursor, trail: kicker, trailLife: 1.8, spread: true, caret: 4, ring: true, radius: 0.48, gravity: 90,
		}],
	};
}

function finaleBeat(year: IUnwrappedYear, palette: IFireworksPalette, code: CodeStream): IFireworksBeat {
	const stats = year.finale;
	const snapshot = year.history.snapshot;
	const verdict = year.verdict;
	const git = snapshot.editor?.git;
	const share = git && git.insertions + git.deletions ? git.insertions / (git.insertions + git.deletions) : 1;
	const days = year.days.filter(day => isActive(year, day)).length;
	const numbers: IFireworksNumber[] = [];
	const rockets: IFireworksRocket[] = [];
	stats.forEach((stat, i) => {
		const ink = palette.inks[i % palette.inks.length];
		let sparks = 400;
		let cell = (index: number, _visible: number, _row: number): IFireworksCell | undefined => code.cell(index + i * 31);
		switch (stat.icon.id) {
			case Codicon.commentDiscussion.id:
				sparks = Math.min(700, snapshot.turns);
				break;
			case Codicon.save.id:
				sparks = Math.min(700, snapshot.editor?.saves ?? sparks);
				break;
			case Codicon.calendar.id:
				sparks = Math.max(1, days);
				break;
			case Codicon.flame.id:
				sparks = Math.max(1, year.streak?.length ?? 1) * 24;
				break;
			case Codicon.fileCode.id:
				// A word, not a number: its shell bursts and the name appears as crisp text.
				sparks = 90;
				break;
			case Codicon.gitCommit.id:
				sparks = Math.min(700, git?.commits ?? 400);
				cell = (index, _visible, row) => code.cell(index + 70, undefined, (hash(row, 9) % 1000) / 1000 < share ? palette.added : palette.removed);
				break;
			case Codicon.gitMerge.id:
				sparks = 400;
				cell = index => code.cell(index + 5, undefined, palette.added);
				break;
		}
		numbers.push({ text: stat.value, order: 'reading', cell, fill: code.fill });
		rockets.push({ delay: i * 0.1, from: (i + 0.5) / stats.length, rise: 0.85, sparks, glyph: index => code.spark(index + i * 31, ink), ink: palette.cursor, trail: '', formation: i, radius: 0.16 });
	});
	const title = verdict ? localize('unwrapped.fireworks.finale.verdict', "You're {0}.", verdict.title) : localize('unwrapped.fireworks.finale.title', "Happy coding!");
	return {
		id: 'finale',
		label: localize('unwrapped.fireworks.finale.label', "{0} Unwrapped", year.year),
		title,
		caption: '',
		ink: palette.inks[0],
		announcement: localize('unwrapped.fireworks.finale.announce', "{0} {1}.", title, stats.map(stat => stat.text).join('. ')),
		hold: 0,
		numbers,
		rockets,
		board: stats.map(stat => ({ value: stat.value, label: stat.label })),
	};
}
