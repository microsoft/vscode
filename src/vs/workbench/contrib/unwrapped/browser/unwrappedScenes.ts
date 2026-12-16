/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { localize } from '../../../../nls.js';
import { daysInYear, dayOfYear } from '../common/unwrapped.js';
import { IUnwrappedEffects, IUnwrappedGlyph, IUnwrappedScene, IUnwrappedSceneContext, UnwrappedField, UnwrappedTone, unwrappedCardHeight, unwrappedCardWidth, unwrappedCellHeight, unwrappedCellWidth, unwrappedChars, unwrappedCols, unwrappedNoise, unwrappedRows } from './unwrappedField.js';
import { formatUnwrappedNumber } from './unwrappedPresentation.js';
import { IUnwrappedSnakeEat, UnwrappedSnakeBoard, UnwrappedSnakeGame, unwrappedSnakeColumns, unwrappedSnakeRight, unwrappedSnakeRoute, unwrappedSnakeRows } from './unwrappedSnake.js';

/** Rows a scene may draw in, below or around the page's text. */
export interface IUnwrappedSceneLayout {
	readonly top: number;
	readonly bottom: number;
}

const { full, dark, medium, light, square, half, horizontal, vertical, teeRight, cornerUpRight, arcDownLeft, arcUpLeft, commit, minus, check, middleDot, ellipsis } = unwrappedChars;

/** "HAPPY CODING!" in ASCII binary. Bits that are just texture spell this, so the 0s and 1s say something. */
export const unwrappedMessage = [...'HAPPY CODING!'].map(ch => ch.charCodeAt(0).toString(2).padStart(8, '0')).join('');

function messageBit(c: number, r: number): string {
	return unwrappedMessage[(r * unwrappedCols + c) % unwrappedMessage.length];
}

/** A message bit that flips now and then, so the texture breathes without losing what it says for long. */
function livelyBit(c: number, r: number, t: number, reduced: boolean): string {
	const bit = messageBit(c, r);
	if (reduced) {
		return bit;
	}
	const period = 900 + unwrappedNoise(c, r, 3) * 2400;
	return unwrappedNoise(c, r, Math.floor(t / period) + 11) < 0.1 ? (bit === '0' ? '1' : '0') : bit;
}

/** The middle of a cell, in card pixels. */
function cellX(c: number): number {
	return c * unwrappedCellWidth + unwrappedCellWidth / 2;
}

function cellY(r: number): number {
	return r * unwrappedCellHeight + unwrappedCellHeight / 2;
}

/** Chart colors that look good together in one firework. */
export const unwrappedFireworkTones: readonly (readonly UnwrappedTone[])[] = [['blue', 'fg'], ['purple', 'gold'], ['green', 'blue'], ['orange', 'gold'], ['red', 'purple'], ['gold', 'fg']];

function ease(t: number): number {
	const k = Math.max(0, Math.min(1, t));
	return 1 - Math.pow(1 - k, 3);
}

function set(out: IUnwrappedGlyph, ch: string, a: number, tone: UnwrappedTone): true {
	out.ch = ch;
	out.a = a;
	out.tone = tone;
	return true;
}

/** Writes text into the grid, one character per cell. */
function textAt(text: string, c: number, column: number): string | undefined {
	const i = c - column;
	return i >= 0 && i < text.length && text[i] !== ' ' ? text[i] : undefined;
}

function truncate(text: string, length: number): string {
	return text.length > length ? `${text.slice(0, Math.max(1, length - 1))}${ellipsis}` : text;
}

const bayer = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]].map(row => row.map(v => (v + 0.5) / 16));

/** 5 by 7 digits, for numbers drawn in bits. */
const digits: Record<string, readonly string[]> = {
	'0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
	'1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
	'2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
	'3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
	'4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
	'5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
	'6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
	'7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
	'8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
	'9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

/** Whether a cell is inside digits drawn at a scale, with the text's top-left cell at (column, row). */
function inDigits(text: string, c: number, r: number, column: number, row: number, sx: number, sy: number, gap: number): boolean {
	const x = c - column;
	const y = r - row;
	if (x < 0 || y < 0 || y >= 7 * sy) {
		return false;
	}
	const advance = 5 * sx + gap;
	const index = Math.floor(x / advance);
	const within = x - index * advance;
	if (index >= text.length || within >= 5 * sx) {
		return false;
	}
	const glyph = digits[text[index]];
	return !!glyph && glyph[Math.floor(y / sy)][Math.floor(within / sx)] === '1';
}

function digitsWidth(text: string, sx: number, gap: number): number {
	return text.length * 5 * sx + (text.length - 1) * gap;
}

export type UnwrappedGiftState = 'loading' | 'ready' | 'empty';

/**
 * The cover: a present made of bits with a gold ribbon and a bow of 0s. While history is read the same present is dim
 * with a band of bits passing through it; when the recap is ready it lights up and wiggles now and then. With nothing
 * to show, it is an open, empty box drawn in 0s, waiting for 1s.
 */
export function unwrappedGiftScene(state: UnwrappedGiftState, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const height = 22;
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - height) / 2));
	const center = Math.floor(unwrappedCols / 2);
	const lid = { top: top + 5, bottom: top + 8, left: center - 14, right: center + 14 };
	const box = { top: top + 8, bottom: top + 22, left: center - 12, right: center + 12 };
	const ribbon = (c: number) => c >= center - 2 && c < center + 2;
	const band = (r: number) => r >= box.top + 5 && r < box.top + 7;
	const loop = (c: number, r: number, side: -1 | 1) => {
		const d = Math.hypot((c + 0.5 - (center + side * 4.5)) / 4.2, (r + 0.5 - (top + 2.6)) / 2.3);
		return Math.abs(d - 1) < 0.3;
	};
	const wiggle = (t: number, context: IUnwrappedSceneContext) => {
		if (context.reduced || state !== 'ready') {
			return 0;
		}
		const pointer = context.pointer;
		const hovered = !!pointer && pointer.c >= lid.left - 2 && pointer.c < lid.right + 2 && pointer.r >= top - 1 && pointer.r < box.bottom + 1;
		const phase = t % 2800;
		return hovered || phase < 420 ? Math.round(Math.sin(t / 45) * 1) : 0;
	};
	return {
		settle: state === 'ready' ? 600 : 0,
		ambient: state !== 'empty',
		glyph(c, r, t, out, context) {
			const x = c - wiggle(t, context);
			if (state === 'empty') {
				// The lid leans against the box, a little lifted, so it reads as open.
				const lidRow = lid.top - 4 + Math.round((x - lid.left) * 0.12);
				if (x >= lid.left + 2 && x < lid.right - 4 && (r === lidRow || r === lidRow + 1)) {
					return set(out, '0', 0.42, 'muted');
				}
				const wall = (x === box.left || x === box.left + 1 || x === box.right - 2 || x === box.right - 1) && r >= box.top && r < box.bottom;
				const floor = (r === box.bottom - 1 || r === box.bottom - 2) && x >= box.left && x < box.right;
				return wall || floor ? set(out, '0', 0.42, 'muted') : false;
			}
			// While loading, a band of bits passes through the dim present. It loops, so it never claims progress.
			const loading = state === 'loading';
			const scan = top + ((t / 60) % (box.bottom - top + 8)) - 4;
			const lit = loading ? Math.max(0, 1 - Math.abs(r - scan) / 3) : 1;
			const appear = loading || t >= (r - top) * 22;
			if (!appear) {
				return false;
			}
			if (r < lid.top && (loop(x, r, -1) || loop(x, r, 1))) {
				return set(out, '0', loading ? 0.22 + lit * 0.5 : 1, 'gold');
			}
			if (r >= top + 3 && r < lid.top && x >= center - 1 && x < center + 1) {
				return set(out, full, loading ? 0.18 + lit * 0.4 : 1, 'gold');
			}
			const inLid = r >= lid.top && r < lid.bottom && x >= lid.left && x < lid.right;
			const inBox = r >= box.top && r < box.bottom && x >= box.left && x < box.right;
			if (!inLid && !inBox) {
				return false;
			}
			if (ribbon(x) || (inBox && band(r))) {
				return set(out, full, loading ? 0.18 + lit * 0.4 : 1, 'gold');
			}
			if (loading) {
				return set(out, livelyBit(c, r, t, context.reduced), 0.2 + lit * 0.65, lit > 0.3 ? 'accent' : 'muted');
			}
			return set(out, livelyBit(c, r, t, context.reduced), inLid ? 1 : 0.82, 'accent');
		},
	};
}

/** Whether a cell belongs to the gift's ribbon or bow, which fly off first when it is unwrapped. */
export function isUnwrappedRibbon(glyph: IUnwrappedGlyph): boolean {
	return glyph.tone === 'gold';
}

/** A number in big digits made of bits, such as the year as the gift opens. Four digits stack in two lines when they do not fit. */
export function unwrappedYearDigitsScene(value: number, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const text = String(value);
	const gap = 2;
	const fits = (line: string, scale: number) => digitsWidth(line, scale, gap) <= unwrappedCols - 4;
	const lines = !fits(text, 3) && text.length === 4 ? [text.slice(0, 2), text.slice(2)] : [text];
	const sx = [3, 2, 1].find(scale => lines.every(line => fits(line, scale))) ?? 1;
	// Digits are drawn two rows tall, or one row tall when that would not fit the space left by the page's text.
	const sy = lines.length * 14 + (lines.length - 1) * 2 <= layout.bottom - layout.top ? 2 : 1;
	const lineHeight = 7 * sy;
	const total = lines.length * lineHeight + (lines.length - 1) * 2;
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - total) / 2));
	return {
		settle: 900,
		ambient: true,
		glyph(c, r, t, out, context) {
			for (const [i, line] of lines.entries()) {
				const row = top + i * (lineHeight + 2);
				const column = Math.floor((unwrappedCols - digitsWidth(line, sx, gap)) / 2);
				if (inDigits(line, c, r, column, row, sx, sy, gap)) {
					return t >= (r - top) * 20 + unwrappedNoise(c, r, 9) * 200 ? set(out, livelyBit(c, r, t, context.reduced), 1, 'accent') : false;
				}
			}
			return r >= layout.top && r < layout.bottom && unwrappedNoise(c, r, 3) < 0.07 && t > 300
				? set(out, messageBit(c, r), 0.16, 'accent')
				: false;
		},
	};
}

export interface IUnwrappedDailyOptions {
	readonly daily: readonly number[];
	readonly year: number;
	/** Zero-based day of the year of the last counted day. Later days are still ahead. */
	readonly last: number;
	/** How one day's count reads, such as "{0} chat turns". */
	readonly describe: (count: number) => string;
	readonly tone?: UnwrappedTone;
}

/** The longest run of days with activity, as zero-based days of the year. The earliest run wins a tie. */
export function unwrappedLongestRun(daily: readonly number[]): { readonly start: number; readonly length: number } | undefined {
	let best: { start: number; length: number } | undefined;
	let start = -1;
	for (let day = 0; day <= daily.length; day++) {
		const active = day < daily.length && daily[day] > 0;
		if (active && start < 0) {
			start = day;
		} else if (!active && start >= 0) {
			if (!best || day - start > best.length) {
				best = { start, length: day - start };
			}
			start = -1;
		}
	}
	return best;
}

/**
 * The year as bits: one row per month and one cell per day, a 1 for every day with activity and a 0 for every day
 * without. The longest streak lights up in gold. These bits are data, so they never flicker.
 */
export function unwrappedDailyScene(options: IUnwrappedDailyOptions, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const { daily, year, last } = options;
	const left = 6;
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - 24) / 2));
	const max = Math.max(1, ...daily);
	const streak = unwrappedLongestRun(daily);
	const inStreak = (day: number) => !!streak && day >= streak.start && day < streak.start + streak.length;
	const busiest = daily.reduce((best, count, day) => day <= last && count > (daily[best] ?? 0) ? day : best, 0);
	const monthLabels = Array.from({ length: 12 }, (_, month) => new Date(year, month, 1).toLocaleDateString(undefined, { month: 'narrow' }));
	const dayAt = (c: number, r: number) => {
		const offset = r - top;
		if (offset < 0 || offset >= 24 || offset % 2 || c < left || c >= left + 31) {
			return undefined;
		}
		const month = offset / 2;
		const date = c - left + 1;
		if (date > new Date(year, month + 1, 0).getDate()) {
			return undefined;
		}
		return { month, date, day: dayOfYear(new Date(year, month, date).getTime(), year) };
	};
	const cellOf = (day: number) => {
		const date = new Date(year, 0, 1 + day);
		return { c: left + date.getDate() - 1, r: top + date.getMonth() * 2 };
	};
	const dayText = (day: number) => {
		const date = new Date(year, 0, 1 + day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
		const text = localize('unwrapped.scene.day', "{0}: {1}", date, options.describe(daily[day] ?? 0));
		// The streak is gold, and it says so too, so it never depends on color alone.
		return streak && inStreak(day)
			? localize('unwrapped.scene.streakDay', "{0}, day {1} of your {2}-day streak", text, day - streak.start + 1, streak.length)
			: text;
	};
	const streakSweep = 1300;
	/** How far apart the days of the streak light up when it is popped, in milliseconds. */
	const streakStep = 55;
	const settle = streakSweep + (streak?.length ?? 0) * 35 + 300;
	/** A day that was just popped flashes bright. */
	let popped: { readonly day: number; readonly at: number } | undefined;
	return {
		settle,
		stableBits: true,
		ambient: true,
		glyph(c, r, t, out, context) {
			const offset = r - top;
			if (offset >= 0 && offset < 24 && offset % 2 === 0 && c === left - 3) {
				return t > offset * 40 ? set(out, monthLabels[offset / 2], 0.7, 'muted') : false;
			}
			const cell = dayAt(c, r);
			if (!cell || cell.day >= daily.length) {
				return false;
			}
			const appear = cell.month * 80 + cell.date * 9;
			if (t < appear) {
				return false;
			}
			if (cell.day > last) {
				return set(out, middleDot, 0.3, 'muted');
			}
			const count = daily[cell.day] ?? 0;
			if (t < appear + 120) {
				return set(out, unwrappedNoise(c, r, Math.floor(t / 40)) < 0.5 ? '0' : '1', 0.5, 'accent');
			}
			if (!count) {
				return set(out, '0', 0.26, 'muted');
			}
			if (popped && popped.day === cell.day && t - popped.at >= 0 && t - popped.at < 450) {
				return set(out, '1', 1, 'fg');
			}
			if (popped && streak && inStreak(popped.day) && inStreak(cell.day) && !context.reduced) {
				// Popping the streak lights it like a fuse: each day turns solid gold, one after another, then cools to a 1.
				const lit = t - popped.at - (cell.day - streak.start) * streakStep;
				if (lit >= 0 && lit < 520) {
					return lit < 280 ? set(out, full, 1, 'gold') : set(out, '1', 1, 'fg');
				}
			}
			if (streak && inStreak(cell.day) && t >= streakSweep + (cell.day - streak.start) * 35) {
				// Every few seconds a spark runs the length of the streak, like a lit fuse.
				if (!context.reduced && t > settle) {
					const head = streak.start + ((t - settle) % 4200) / 1100 * (streak.length + 4);
					if (cell.day <= head && cell.day > head - 2.5) {
						return set(out, '1', 1, 'fg');
					}
				}
				return set(out, '1', 1, 'gold');
			}
			return set(out, '1', 0.5 + 0.5 * Math.log1p(count) / Math.log1p(max), 'accent');
		},
		describe(c, r) {
			const cell = dayAt(c, r);
			return cell && cell.day <= last && cell.day < daily.length ? dayText(cell.day) : undefined;
		},
		toy: {
			label: localize('unwrapped.toy.popDay', "Pop a day"),
			icon: Codicon.sparkle,
			hit(c, r) {
				const cell = dayAt(c, r);
				return !!cell && cell.day <= last;
			},
			play(field, effects, t, at) {
				const clicked = at && dayAt(Math.floor(at.x / unwrappedCellWidth), Math.floor(at.y / unwrappedCellHeight));
				const day = clicked && clicked.day <= last ? clicked.day : busiest;
				const { c, r } = cellOf(day);
				const count = daily[day] ?? 0;
				popped = { day, at: t };
				// Busier days pop bigger.
				const size = count ? 8 + Math.round(34 * Math.log1p(count) / Math.log1p(max)) : 4;
				field.burst(cellX(c), cellY(r), size, inStreak(day) ? ['gold', 'fg'] : ['accent', 'fg'], { speed: 0.1 + 0.22 * size / 42, up: 0.12 });
				if (streak && inStreak(day)) {
					// Popping a streak day lights the whole streak, one day after another, and it ends with a pop of its own.
					for (let i = 0; i < streak.length; i++) {
						const cell = cellOf(streak.start + i);
						effects.later(i * streakStep, () => field.burst(cellX(cell.c), cellY(cell.r), 7, ['gold', 'fg'], { speed: 0.16, up: 0.16 }));
					}
					const end = cellOf(streak.start + streak.length - 1);
					effects.later(streak.length * streakStep, () => {
						field.burst(cellX(end.c), cellY(end.r), 36, ['gold', 'fg', 'accent'], { speed: 0.3, up: 0.24 });
						effects.shake(0.45);
					});
					field.animateFor(streak.length * streakStep + 1200);
				}
				field.animateFor(900);
				return dayText(day);
			},
		},
	};
}

/** The number of days in the recap year that are already counted, for {@link IUnwrappedDailyOptions.last}. */
export function unwrappedLastDay(year: number, asOf: number): number {
	return Math.max(0, Math.min(daysInYear(year) - 1, dayOfYear(asOf, year)));
}

export interface IUnwrappedBarsOptions {
	readonly values: readonly number[];
	/** Axis labels and the column they sit under. */
	readonly ticks: readonly { readonly index: number; readonly label: string }[];
	readonly describe: (index: number, value: number) => string;
	/** A label over the tallest bar, such as the busiest hour. */
	readonly peakLabel?: string;
}

/**
 * An equalizer of block bars, one per value, that grow in and bounce gently, with the busiest bar in gold. Bars rise
 * toward the pointer like keys, a playhead runs across the day now and then, and playing it pops every hour in turn.
 */
export function unwrappedBarsScene(options: IUnwrappedBarsOptions, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const { values } = options;
	const left = Math.floor((unwrappedCols - values.length) / 2);
	const axis = layout.bottom - 2;
	const height = Math.max(6, Math.min(22, axis - layout.top - 3));
	const max = Math.max(1, ...values);
	const peak = values.indexOf(max);
	const settle = values.length * 30 + 700;
	const label = options.peakLabel;
	const labelColumn = label ? Math.max(0, Math.min(unwrappedCols - label.length, left + peak - Math.floor(label.length / 2))) : 0;
	const sweep = 1300;
	let playedAt = -Infinity;
	const barHeight = (index: number) => values[index] ? Math.max(1, Math.round(values[index] / max * height)) : 0;
	/** Where the playhead is, in bars, or undefined when it is resting. */
	const playhead = (t: number) => {
		const since = t - playedAt;
		if (since >= 0 && since < sweep) {
			return since / sweep * (values.length + 2) - 1;
		}
		const loop = (t - settle) % 7000;
		return t > settle && loop < 2400 ? loop / 2400 * (values.length + 4) - 2 : undefined;
	};
	const inBars = (c: number, r: number) => c >= left && c < left + values.length && r <= axis + 1 && r >= axis - height - 3;
	return {
		settle,
		ambient: true,
		glyph(c, r, t, out, context) {
			if (r === axis + 1) {
				const tick = options.ticks.find(item => c >= left + item.index && c < left + item.index + item.label.length);
				return tick ? set(out, tick.label[c - left - tick.index], 0.6, 'muted') : false;
			}
			if (label && r === axis - height - 2 && t > settle - 250) {
				const ch = textAt(label, c, labelColumn);
				return ch ? set(out, ch, 1, 'gold') : false;
			}
			const index = c - left;
			if (index < 0 || index >= values.length) {
				return false;
			}
			if (r === axis) {
				return set(out, horizontal, 0.35, 'muted');
			}
			const grow = context.reduced ? 1 : ease((t - index * 30) / 650);
			const bounce = context.reduced || t < settle || index === peak ? 1 : 0.93 + 0.07 * Math.sin(t / 260 + index * 0.8);
			let bar = values[index] ? Math.max(1, Math.round(values[index] / max * height * grow * bounce)) : 0;
			let lit = false;
			if (!context.reduced && values[index]) {
				const pointer = context.pointer;
				if (pointer && inBars(pointer.c, pointer.r)) {
					bar += Math.max(0, 2 - Math.abs(pointer.c - c));
				}
				const head = playhead(t);
				if (head !== undefined && Math.abs(index - head) < 1) {
					bar += 2;
					lit = true;
				}
			}
			const fromBottom = axis - r;
			if (fromBottom < 1 || fromBottom > bar) {
				return false;
			}
			if (lit) {
				return set(out, half, 1, index === peak ? 'gold' : 'fg');
			}
			return set(out, half, index === peak ? 1 : 0.55 + 0.45 * values[index] / max, index === peak ? 'gold' : 'accent');
		},
		describe(c, r) {
			const index = c - left;
			return index >= 0 && index < values.length && r <= axis + 1 && r >= axis - height - 3 ? options.describe(index, values[index]) : undefined;
		},
		toy: {
			label: localize('unwrapped.toy.playDay', "Play your day"),
			icon: Codicon.play,
			hit: inBars,
			play(field, effects, t) {
				playedAt = t;
				values.forEach((value, index) => {
					if (!value) {
						return;
					}
					effects.later((index + 1) / (values.length + 2) * sweep, () => {
						const x = cellX(left + index);
						const y = cellY(axis - barHeight(index) - 2);
						if (index === peak) {
							field.burst(x, y, 44, ['gold', 'fg'], { speed: 0.3, up: 0.24 });
							effects.shake(0.4);
						} else {
							field.burst(x, y, 2 + Math.round(10 * value / max), ['accent'], { speed: 0.15, up: 0.22, chars: '1' });
						}
					});
				});
				field.animateFor(sweep + 1500);
				return options.describe(peak, values[peak]);
			},
		},
	};
}

/**
 * A tank that fills with dithered pixels poured in from the top, split into layers such as input and output tokens,
 * with labels on the right. Shaking it sloshes the surface and throws bits up.
 */
export function unwrappedLevelScene(layers: readonly { readonly share: number; readonly label: string; readonly tone: UnwrappedTone }[], layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const bottom = layout.bottom - 1;
	const full = Math.max(8, Math.floor((bottom - layout.top) * 0.78));
	const total = Math.max(1e-9, layers.reduce((sum, layer) => sum + layer.share, 0));
	const right = unwrappedCols - 13;
	// Each layer gets at least one row so a small share stays visible.
	const thickness = layers.map(layer => Math.max(1, Math.round(layer.share / total * full)));
	const pour = Math.floor((right - 1) / 2);
	const fill = 1500;
	let shakenAt = -Infinity;
	const inTank = (c: number, r: number) => c < right - 1 && r <= bottom && r >= bottom - full - 2;
	return {
		settle: 1600,
		ambient: true,
		glyph(c, r, t, out, context) {
			const level = full * (context.reduced ? 1 : ease(t / fill));
			const since = t - shakenAt;
			const slosh = since >= 0 ? 1 + 3.2 * Math.exp(-since / 650) : 1;
			const wave = context.reduced ? 0 : (Math.sin(c * 0.35 + t / 520 * slosh) * 0.7 + Math.sin(c * 0.12 - t / 800) * 0.5) * slosh;
			const depth = bottom - r;
			// While it fills, a stream of bits pours in from the top.
			if (!context.reduced && t < fill + 150 && Math.abs(c - pour) < 1 && r >= layout.top && depth >= level) {
				return unwrappedNoise(c, r, Math.floor(t / 60)) < 0.75 ? set(out, unwrappedNoise(c, r, Math.floor(t / 90) + 5) < 0.5 ? '0' : '1', 0.85, layers[layers.length - 1]?.tone ?? 'accent') : false;
			}
			let base = 0;
			for (const [i, layer] of layers.entries()) {
				const layerTop = base + thickness[i];
				const label = `${Math.round(layer.share / total * 100)}% ${layer.label}`;
				if (r === Math.round(bottom - base - thickness[i] / 2) && c >= right + 1 && level >= layerTop - 0.5) {
					const ch = textAt(truncate(label, 12), c, right + 1);
					if (ch) {
						return set(out, ch, 0.9, layer.tone);
					}
				}
				if (c < right - 1 && depth >= base && depth < layerTop) {
					const surface = Math.min(level, layerTop) + (layerTop >= level - 0.5 ? wave : 0);
					if (depth < surface) {
						const shade = Math.min(1, 0.35 + (surface - depth) / 4);
						return shade > bayer[r % 4][c % 4] ? set(out, square, 0.9, layer.tone) : false;
					}
				}
				base = layerTop;
			}
			return false;
		},
		toy: {
			label: localize('unwrapped.toy.shakeTank', "Shake the tank"),
			icon: Codicon.zap,
			hit: inTank,
			play(field, effects, t) {
				shakenAt = t;
				effects.shake(0.7);
				const y = cellY(bottom - full);
				for (const [i, x] of [0.2, 0.5, 0.8].entries()) {
					effects.later(i * 70, () => field.burst(x * (right - 1) * unwrappedCellWidth, y, 16, layers.map(layer => layer.tone), { speed: 0.2, up: 0.28, bounce: 0.3 }));
				}
				field.animateFor(2400);
				return undefined;
			},
		},
	};
}

/** An hourglass of bits that runs out, then reports the time, for the longest turn. Flipping it runs it again. */
export function unwrappedHourglassScene(duration: string, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const half = Math.max(6, Math.min(10, Math.floor((layout.bottom - layout.top - 6) / 2)));
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - (half * 2 + 5)) / 2));
	const glass = top + 1;
	const bottom = glass + half * 2;
	const center = unwrappedCols / 2;
	const widest = 8.5;
	const done = `${check} ${localize('unwrapped.scene.done', "done in {0}", duration)}`;
	const doneColumn = Math.floor(center - done.length / 2);
	/** Half the glass's width at a row, from the wide ends to a narrow neck. */
	const width = (row: number) => {
		const k = Math.abs(row - glass - half + 0.5) / half;
		return 0.9 + (widest - 0.9) * Math.pow(k, 0.85);
	};
	/** When the sand last started to run, and how long it takes. The first run is slow; a flip runs quicker. */
	let runFrom = 200;
	let runFor = 2200;
	const scene: IUnwrappedScene = {
		settle: 2600,
		ambient: true,
		glyph(c, r, t, out, context) {
			const p = context.reduced ? 1 : ease(Math.max(0, t - runFrom) / runFor);
			const x = Math.abs(c + 0.5 - center);
			if ((r === top || r === bottom) && x < widest + 2) {
				return set(out, full, 0.55, 'muted');
			}
			if (r > top && r < bottom) {
				const w = width(r);
				if (x >= w && x < w + 1) {
					return set(out, medium, 0.6, 'muted');
				}
				if (x >= w) {
					return false;
				}
				const upper = r < glass + half;
				const row = upper ? r - glass : bottom - 1 - r;
				// The upper bulb empties from the top down; the lower one fills from the bottom up in a little mound.
				const level = Math.round((upper ? 1 - p : p) * half);
				const filled = upper ? row >= half - level : row < level - Math.floor(x / 3.2);
				if (filled) {
					return set(out, livelyBit(c, r, t, context.reduced), upper ? 0.75 : 1, 'accent');
				}
				// A thin stream of bits falls through the neck while it runs.
				if (p > 0 && p < 1 && x < 0.6 && !upper) {
					return set(out, unwrappedNoise(c, r, Math.floor(t / 70)) < 0.5 ? '0' : '1', 0.85, 'accent');
				}
				return false;
			}
			if (r === bottom + 2) {
				if (p < 1) {
					const status = `${'|/-\\'[((Math.floor(t / 90) % 4) + 4) % 4]}`;
					return c === Math.floor(center) ? set(out, status, 0.7, 'muted') : false;
				}
				const ch = textAt(done, c, doneColumn);
				return ch ? set(out, ch, 1, ch === check ? 'add' : 'fg') : false;
			}
			return false;
		},
		toy: {
			label: localize('unwrapped.toy.flip', "Flip the hourglass"),
			icon: Codicon.debugRestart,
			hit: (c, r) => r >= top && r <= bottom + 2 && Math.abs(c + 0.5 - center) < widest + 2,
			play(field, effects, t) {
				const flip = 650;
				// The sand flies back up into the top bulb, then runs again, quicker this time.
				field.morph(scene, {
					at: t + flip, duration: flip, arc: 26, stagger: 40, prepare: () => {
						runFrom = t + flip + 150;
						runFor = 1500;
					},
				});
				effects.later(flip * 2 + 150 + 1500, () => {
					effects.shake(0.45);
					field.burst(center * unwrappedCellWidth, cellY(bottom + 2), 26, ['add', 'fg'], { speed: 0.24, up: 0.22 });
				});
				return undefined;
			},
		},
	};
	return scene;
}

export interface IUnwrappedRankItem {
	readonly name: string;
	readonly count: number;
	readonly value: string;
}

/** A race of named bars: names type out, bars grow, and the leader is drawn in the page accent. Racing again restarts it. */
export function unwrappedRankingScene(items: readonly IUnwrappedRankItem[], layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const shown = items.slice(0, 5);
	const left = 3;
	const right = unwrappedCols - 3;
	const spacing = Math.max(3, Math.min(4, Math.floor((layout.bottom - layout.top) / Math.max(1, shown.length))));
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - shown.length * spacing) / 2));
	const max = Math.max(1, ...shown.map(item => item.count));
	const lengthOf = (index: number) => Math.max(1, Math.round(shown[index].count / max * (right - left)));
	let racedAt: number | undefined;
	let races = 0;
	/** In a race every bar sets off at once at its own pace, with a little wobble. */
	const paceOf = (index: number) => 650 + unwrappedNoise(index, races, 4) * 650;
	const grow = (index: number, t: number, reduced: boolean) => {
		if (reduced) {
			return 1;
		}
		if (racedAt !== undefined && t >= racedAt) {
			const since = t - racedAt;
			return Math.min(1, ease(since / paceOf(index)) * (1 + 0.06 * Math.sin(since / 80 + index)));
		}
		return ease((t - index * 160 - 200) / 700);
	};
	return {
		settle: shown.length * 160 + 900,
		glyph(c, r, t, out, context) {
			const offset = r - top;
			const index = Math.floor(offset / spacing);
			if (offset < 0 || index >= shown.length) {
				return false;
			}
			const item = shown[index];
			const start = index * 160;
			const line = offset % spacing;
			if (line === 0) {
				const value = item.value;
				const name = truncate(item.name, right - left - value.length - 2);
				const typed = context.reduced || (racedAt !== undefined && t >= racedAt) ? name.length : Math.floor((t - start) / 22);
				const nameCh = textAt(name.slice(0, Math.max(0, typed)), c, left);
				if (nameCh) {
					return set(out, nameCh, index === 0 ? 1 : 0.8, index === 0 ? 'accent' : 'fg');
				}
				const valueCh = t > start + 400 ? textAt(value, c, right - value.length) : undefined;
				return valueCh ? set(out, valueCh, 0.75, 'muted') : false;
			}
			if (line === 1 && c >= left && c < right) {
				const length = Math.max(1, Math.round(lengthOf(index) * grow(index, t, context.reduced)));
				return c - left < length ? set(out, half, index === 0 ? 1 : 0.5, 'accent') : set(out, light, 0.8, 'muted');
			}
			return false;
		},
		describe(_c, r) {
			const index = Math.floor((r - top) / spacing);
			return r >= top && index < shown.length ? `${shown[index].name}: ${shown[index].value}` : undefined;
		},
		toy: shown.length ? {
			label: localize('unwrapped.toy.race', "Race again"),
			icon: Codicon.debugRestart,
			hit: (c, r) => r >= top && r < top + shown.length * spacing && c >= left && c < right,
			play(field, effects, t) {
				racedAt = t;
				races++;
				// The leader crosses its line with a pop of gold.
				effects.later(paceOf(0), () => {
					field.burst(cellX(left + lengthOf(0)), cellY(top + 1), 30, ['gold', 'accent'], { speed: 0.26, up: 0.2 });
					effects.shake(0.3);
				});
				field.animateFor(Math.max(...shown.map((_, index) => paceOf(index))) + 900);
				return localize('unwrapped.toy.raceWinner', "{0} wins with {1}.", shown[0].name, shown[0].value);
			},
		} : undefined,
	};
}

/** Projects as `tree` output, typed out one line at a time with dotted leaders to each count. Growing it again retypes it with a pop per line. */
export function unwrappedTreeScene(items: readonly IUnwrappedRankItem[], layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const shown = items.slice(0, 6);
	const left = 3;
	const right = unwrappedCols - 3;
	const spacing = 2;
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - (shown.length + 1) * spacing) / 2));
	const lines = shown.map((item, index) => {
		const branch = `${index === shown.length - 1 ? cornerUpRight : teeRight}${horizontal}${horizontal} `;
		const name = truncate(item.name, right - left - branch.length - item.value.length - 3);
		const dots = middleDot.repeat(Math.max(1, right - left - branch.length - name.length - item.value.length - 2));
		return { branch, name, dots, value: item.value, text: `${branch}${name} ${dots} ${item.value}` };
	});
	let grownAt = 0;
	return {
		settle: (shown.length + 1) * 260 + 400,
		glyph(c, r, t, out, context) {
			const offset = r - top;
			if (offset < 0 || offset % spacing) {
				return false;
			}
			const index = offset / spacing;
			if (index === 0) {
				return c === left ? set(out, '.', 0.8, 'muted') : false;
			}
			const line = lines[index - 1];
			if (!line) {
				return false;
			}
			const start = grownAt + index * 260;
			const typed = context.reduced ? line.text.length : Math.floor((t - start) / 14);
			const ch = textAt(line.text.slice(0, Math.max(0, typed)), c, left);
			if (!ch) {
				return false;
			}
			const at = c - left;
			if (at < line.branch.length) {
				return set(out, ch, 0.55, 'muted');
			}
			if (at < line.branch.length + line.name.length) {
				return set(out, ch, 1, index === 1 ? 'accent' : 'fg');
			}
			return set(out, ch, at >= line.text.length - line.value.length ? 0.85 : 0.35, 'muted');
		},
		describe(_c, r) {
			const index = (r - top) / spacing - 1;
			return Number.isInteger(index) && index >= 0 && index < shown.length ? `${shown[index].name}: ${shown[index].value}` : undefined;
		},
		toy: shown.length ? {
			label: localize('unwrapped.toy.grow', "Grow it again"),
			icon: Codicon.wand,
			hit: (c, r) => r >= top && r <= top + (shown.length + 1) * spacing && c >= left && c < right,
			play(field, effects, t) {
				grownAt = t;
				lines.forEach((line, i) => {
					const index = i + 1;
					effects.later(index * 260 + line.text.length * 14, () => field.burst(cellX(left + line.text.length), cellY(top + index * spacing), 7, [i === 0 ? 'accent' : 'fg'], { speed: 0.14, up: 0.16, chars: '1' }));
				});
				field.animateFor((shown.length + 1) * 260 + 900);
				return undefined;
			},
		} : undefined,
	};
}

/** A pixel floppy disk, the save icon, whose label fills with bits as saves add up. Saving it slides the shutter and says so. */
export function unwrappedFloppyScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const width = 22;
	const height = Math.max(14, Math.min(20, layout.bottom - layout.top - 3));
	const left = Math.floor((unwrappedCols - width) / 2);
	const top = layout.top + 2 + Math.max(0, Math.floor((layout.bottom - layout.top - 2 - height) / 2));
	const shutter = { left: left + 6, right: left + 16, bottom: top + Math.round(height * 0.32) };
	const label = { left: left + 3, right: left + width - 3, top: top + Math.round(height * 0.5), bottom: top + height - 1 };
	const saved = localize('unwrapped.scene.saved', "Saved!");
	let savedAt = -Infinity;
	return {
		settle: 1700,
		ambient: true,
		glyph(c, r, t, out, context) {
			const since = t - savedAt;
			if (r === top - 2 && since >= 0 && since < 1500) {
				const ch = textAt(saved, c, Math.floor((unwrappedCols - saved.length) / 2));
				return ch ? set(out, ch, Math.min(1, (1500 - since) / 300), 'gold') : false;
			}
			const x = c - left;
			const y = r - top;
			if (x < 0 || x >= width || y < 0 || y >= height) {
				return false;
			}
			// The cut corner at the top right.
			if (y < 3 && x >= width - (3 - y)) {
				return false;
			}
			if (r >= label.top && r < label.bottom && c >= label.left && c < label.right) {
				if (since >= 0 && since < 350) {
					return set(out, '1', 1, 'fg');
				}
				const filled = context.reduced ? label.bottom : label.bottom - Math.floor(ease((t - 300) / 1300) * (label.bottom - label.top));
				return r >= filled ? set(out, livelyBit(c, r, t, context.reduced), 0.95, 'accent') : set(out, middleDot, 0.35, 'muted');
			}
			// Saving slides the shutter across and back, like a drive reading the disk.
			const slide = !context.reduced && since >= 0 && since < 700 ? Math.round(Math.sin(since / 700 * Math.PI) * 4) : 0;
			if (r < shutter.bottom && c >= shutter.left + slide && c < shutter.right + slide) {
				return c === shutter.right + slide - 3 && y >= 1 ? set(out, full, 0.25, 'fg') : set(out, full, 0.55, 'muted');
			}
			return set(out, dark, 0.85, 'accent');
		},
		toy: {
			label: localize('unwrapped.toy.save', "Save"),
			icon: Codicon.save,
			key: 'save',
			hit: (c, r) => c >= left && c < left + width && r >= top && r < top + height,
			play(field, effects, t) {
				savedAt = t;
				field.burst(cellX(left + width / 2), cellY(top), 28, ['gold', 'accent'], { speed: 0.26, up: 0.28, chars: '1' });
				effects.shake(0.3);
				field.animateFor(1700);
				return saved;
			},
		},
	};
}

/**
 * Lines added and removed as a growing pile of + and minus signs, in proportion, with more falling in. A quick pointer
 * kicks signs loose, and pushing launches the whole pile off the top before it builds again.
 */
export function unwrappedDiffScene(added: number, removed: number, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const total = Math.max(1, added + removed);
	const share = added / total;
	const bottom = layout.bottom - 1;
	const pile = Math.max(6, Math.min(16, Math.floor((layout.bottom - layout.top) * 0.55)));
	const header = `+${formatUnwrappedNumber(added)}  ${minus}${formatUnwrappedNumber(removed)}`;
	const headerColumn = Math.floor((unwrappedCols - header.length) / 2);
	const plus = header.indexOf(minus);
	let pushedAt: number | undefined;
	/** How tall the pile is: it grows in, and after a push it is gone for a moment, then builds again. */
	const grown = (t: number, reduced: boolean) => {
		if (reduced) {
			return pile;
		}
		return pushedAt !== undefined && t >= pushedAt ? Math.max(0, Math.min(pile, Math.floor((t - pushedAt - 900) / 70))) : Math.min(pile, Math.floor(t / 90));
	};
	const columnHeight = (c: number, t: number, reduced: boolean) => grown(t, reduced) - Math.floor(unwrappedNoise(c, 0, 4) * 3);
	const inPile = (c: number, r: number) => c >= 2 && c < unwrappedCols - 2 && r > layout.top + 2 && r <= bottom;
	return {
		settle: pile * 90 + 400,
		ambient: true,
		glyph(c, r, t, out, context) {
			if (r === layout.top + 1) {
				const ch = textAt(header, c, headerColumn);
				return ch ? set(out, ch, 1, c - headerColumn < plus ? 'add' : 'remove') : false;
			}
			if (c < 2 || c >= unwrappedCols - 2) {
				return false;
			}
			const height = bottom - r;
			const column = columnHeight(c, t, context.reduced);
			if (height >= 0 && height < column) {
				const isAdd = unwrappedNoise(c, r, 12) < share;
				return set(out, isAdd ? '+' : minus, 0.55 + 0.45 * (height / pile), isAdd ? 'add' : 'remove');
			}
			if (!context.reduced && r > layout.top + 2 && height >= column) {
				// A light rain of changes keeps falling onto the pile.
				const speed = 0.012 + unwrappedNoise(c, 1, 2) * 0.01;
				const span = bottom - layout.top - 3;
				const drop = layout.top + 3 + Math.floor((t * speed + unwrappedNoise(c, 2, 2) * span) % span);
				if (r === drop && unwrappedNoise(c, 3, 2) < 0.45) {
					const isAdd = unwrappedNoise(c, Math.floor(t / 1500), 13) < share;
					return set(out, isAdd ? '+' : minus, 0.45, isAdd ? 'add' : 'remove');
				}
			}
			return false;
		},
		kickable: (c, r) => inPile(c, r) && bottom - r < pile,
		toy: {
			label: localize('unwrapped.toy.push', "Push it"),
			icon: Codicon.repoPush,
			hit: inPile,
			play(field, effects, t) {
				// The pile lifts off like a rocket, with exhaust below, and builds again once it is gone.
				field.shatter((_glyph, _c, r) => r > layout.top + 2 && r <= bottom, { x: unwrappedCardWidth / 2, y: unwrappedCardHeight + 400 }, 0.42, { gravity: -0.0007 });
				pushedAt = t;
				// The exhaust hits the ground under the pile and spreads, so the hint below stays clear.
				field.burst(unwrappedCardWidth / 2, cellY(bottom) - unwrappedCellHeight, 46, ['orange', 'gold', 'muted'], { speed: 0.2, up: -0.12, chars: '01', bounce: 0.35 });
				effects.shake(0.8);
				field.animateFor(900 + pile * 70 + 600);
				return undefined;
			},
		},
	};
}

/** Two stretches of `git log --graph`, newest at the top: pull requests branch off and merge back. */
const graphChars: Record<string, string> = { '*': commit, '|': vertical, '+': teeRight, '-': horizontal, '\\': arcDownLeft, '/': arcUpLeft };
const graphLog = [
	'*', '+-\\', '| *', '| *', '| *', '+-/', '*', '*', '+-\\', '| *', '| +-\\', '| | *', '| | *', '| +-/', '| *', '+-/', '*', '+-\\', '| *', '+-/',
	'*', '+-\\', '| *', '+-/', '*', '*', '+-\\', '| *', '| *', '| *', '| *', '+-/', '*', '+-\\', '| *', '+-/',
].map(row => [...row].map(ch => graphChars[ch] ?? ch).join(''));
const graphFork = `${teeRight}${horizontal}${arcDownLeft}`;

/**
 * A live `git log --graph`: the log flies by, slows down, then merges keep landing at the top in gold. Subjects are
 * bars rather than words, so nothing reads as a real commit. Clicking a merge sends up a firework from it.
 */
export function unwrappedGraphScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const left = 5;
	const subjectColumn = left + 8;
	const at = (line: number) => graphLog[((line % graphLog.length) + graphLog.length) % graphLog.length];
	const isMerge = (line: number) => at(line) === commit && at(line + 1).startsWith(graphFork);
	const scrollAt = (t: number, reduced: boolean) => reduced ? 0 : Math.floor(ease(t / 1800) * 48 + Math.max(0, t - 1800) / 1100);
	/** A merge that was just celebrated flashes white. */
	let celebrated: { readonly line: number; readonly at: number } | undefined;
	return {
		settle: 1800,
		ambient: true,
		glyph(c, r, t, out, context) {
			if (r < layout.top || r >= layout.bottom) {
				return false;
			}
			const line = r - layout.top - scrollAt(t, context.reduced);
			const row = at(line);
			const fade = Math.min(1, (layout.bottom - r) / 6);
			const ch = textAt(row, c, left);
			if (ch) {
				const node = ch === commit;
				const merge = node && c === left && isMerge(line);
				const flash = merge && celebrated?.line === line && t - celebrated.at < 500;
				return set(out, ch, (node ? 1 : 0.6) * fade, flash ? 'fg' : merge ? 'gold' : node ? 'accent' : 'muted');
			}
			if (row.includes(commit)) {
				const merge = isMerge(line);
				const length = merge ? 12 + Math.floor(unwrappedNoise(((line % 997) + 997) % 997, 3, 17) * 8) : 5 + Math.floor(unwrappedNoise(((line % 997) + 997) % 997, 4, 17) * 10);
				if (c >= subjectColumn && c < subjectColumn + length && c < unwrappedCols - 3) {
					return set(out, horizontal, (merge ? 0.7 : 0.3) * fade, merge ? 'gold' : 'muted');
				}
			}
			return false;
		},
		toy: {
			label: localize('unwrapped.toy.merge', "Celebrate a merge"),
			icon: Codicon.gitMerge,
			hit: (c, r) => r >= layout.top && r < layout.bottom - 2 && c >= left - 1 && c < unwrappedCols - 3,
			play(field, effects, t, point) {
				// The merge nearest the click, or the newest one at the top.
				const scroll = scrollAt(t, false);
				let best: { readonly r: number; readonly line: number } | undefined;
				for (let r = layout.top; r < layout.bottom - 4; r++) {
					const line = r - layout.top - scroll;
					if (isMerge(line) && (!best || (point ? Math.abs(r - point.y / unwrappedCellHeight) < Math.abs(best.r - point.y / unwrappedCellHeight) : false))) {
						best = { r, line };
					}
				}
				if (!best) {
					return undefined;
				}
				celebrated = { line: best.line, at: t };
				const x = cellX(left);
				const y = cellY(best.r);
				field.burst(x, y, 14, ['gold', 'fg'], { speed: 0.16, up: 0.1 });
				field.firework(x + 40 + Math.random() * 180, Math.max(70, y - 150 - Math.random() * 60), { fromY: y, tones: ['gold', 'accent', 'fg'], size: 56 });
				field.animateFor(2600);
				return undefined;
			},
		},
	};
}

/** A dithered wave for Blobby to ride, rising from the bottom. Poking Blobby sends a swell through it. */
export function unwrappedWaveScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const crest = layout.bottom - Math.max(6, Math.floor((layout.bottom - layout.top) * 0.42));
	let swellAt = -Infinity;
	const swell = (t: number) => t >= swellAt ? 1 + 1.8 * Math.exp(-(t - swellAt) / 700) : 1;
	const waveRow = (c: number, t: number, reduced: boolean) => crest + (reduced ? 0 : (Math.sin(c * 0.22 + t / 1600) * 1.6 + Math.sin(c * 0.09 - t / 2400) * 1.1) * swell(t));
	/** How far below its resting height the wave still is, as it rises from the bottom. */
	const rise = (t: number) => (1 - ease(t / 900)) * (layout.bottom - crest);
	const blobbyColumn = Math.floor(unwrappedCols * 0.66);
	return {
		settle: 900,
		ambient: true,
		glyph(c, r, t, out, context) {
			const surface = waveRow(c, t, context.reduced) + (context.reduced ? 0 : rise(t));
			const depth = (r - surface) / (layout.bottom - surface + 4);
			if (depth <= 0 || r >= layout.bottom) {
				return false;
			}
			const shade = Math.min(1, 0.15 + depth * 1.4);
			return shade > bayer[r % 4][c % 4] ? set(out, square, 0.9, 'accent') : false;
		},
		surface(c, t, reduced) {
			// Blobby rides up with the wave instead of waiting for it in mid-air.
			return waveRow(c, t, reduced) + (reduced ? 0 : rise(t));
		},
		kickable: (_c, r) => r > crest + 3,
		toy: {
			label: localize('unwrapped.toy.pokeBlobby', "Poke Blobby"),
			icon: Codicon.heart,
			// Blobby is a button of his own, so clicks on the wave turn the page as usual.
			hit: () => false,
			play(field, _effects, t) {
				swellAt = t;
				field.burst(cellX(blobbyColumn), waveRow(blobbyColumn, t, false) * unwrappedCellHeight, 24, ['accent', 'fg'], { speed: 0.24, up: 0.3, bounce: 0.3 });
				field.animateFor(1600);
				return undefined;
			},
		},
	};
}

/** A padlock made of bits, for chapters that unlock once Chat is used. */
export function unwrappedLockScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const center = Math.floor(unwrappedCols / 2);
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - 18) / 2));
	return {
		settle: 500,
		ambient: true,
		glyph(c, r, t, out, context) {
			const y = r - top;
			const shackle = Math.hypot((c + 0.5 - center) / 6, (r + 0.5 - (top + 7)) / 6.5);
			if (y >= 0 && y < 8 && Math.abs(shackle - 1) < 0.17) {
				return set(out, full, 0.6, 'muted');
			}
			if (y >= 7 && y < 18 && Math.abs(c + 0.5 - center) < 9) {
				const keyhole = Math.abs(c + 0.5 - center) < 1.5 && y >= 11 && y < 15;
				return keyhole ? false : set(out, livelyBit(c, r, t, context.reduced), 0.85, 'accent');
			}
			return false;
		},
	};
}

type UnwrappedTrophyPart = 'rim' | 'cup' | 'handle' | 'stem' | 'base';

/** The trophy's shape, with x from its center in cells and y in rows from its rim. */
function trophyPart(x: number, y: number): UnwrappedTrophyPart | undefined {
	const ax = Math.abs(x);
	if (y === 0) {
		return ax < 8 ? 'rim' : undefined;
	}
	if (y >= 1 && y <= 8) {
		const k = (y - 0.5) / 8.4;
		const width = 7.6 * Math.sqrt(Math.max(0, 1 - k * k));
		if (ax < width) {
			return 'cup';
		}
		return y <= 5 && ax >= width && Math.abs(Math.hypot((ax - 8.3) / 2.1, (y - 2.6) / 2.1) - 1) < 0.36 ? 'handle' : undefined;
	}
	if (y >= 9 && y <= 11) {
		return ax < 1.5 ? 'stem' : undefined;
	}
	if (y === 12) {
		return ax < 4.5 ? 'base' : undefined;
	}
	return (y === 13 || y === 14) && ax < 6.5 ? 'base' : undefined;
}

const trophySparkles: readonly (readonly [number, number, number])[] = [[-12, 0, 0], [11, -1, 700], [-14, 7, 1500], [13, 6, 400], [-9, 12, 1100], [10, 13, 1900], [0, -3, 2300]];

/** The row of the trophy's rim in the space it is given. */
export function unwrappedTrophyTop(layout: IUnwrappedSceneLayout): number {
	return layout.top + Math.max(3, Math.floor((layout.bottom - layout.top - 15) / 2));
}

/**
 * A trophy of gold bits rises into place with rays turning slowly behind it and a few sparkles, for the reveal.
 * Polishing it sends a glint across the cup.
 */
export function unwrappedTrophyScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const top = unwrappedTrophyTop(layout);
	const center = unwrappedCols / 2;
	const glow = top + 4;
	let polishedAt = -Infinity;
	return {
		settle: 1600,
		ambient: true,
		glyph(c, r, t, out, context) {
			if (r < layout.top || r >= layout.bottom) {
				return false;
			}
			const x = c + 0.5 - center;
			const rise = context.reduced ? 0 : Math.round((1 - ease(t / 800)) * 5);
			const part = trophyPart(x, r - top - rise);
			if (part) {
				const shown = context.reduced ? 1 : ease(t / 500);
				// A glint runs diagonally across the trophy after a polish.
				const since = t - polishedAt;
				if (!context.reduced && since >= 0 && since < 700 && Math.abs(x + (r - top) - (-14 + since / 700 * 36)) < 1.6) {
					return set(out, part === 'cup' ? livelyBit(c, r, t, false) : full, 1, 'fg');
				}
				if (part === 'cup') {
					return set(out, livelyBit(c, r, t, context.reduced), (x < -1 ? 1 : 0.8) * shown, 'gold');
				}
				return set(out, part === 'handle' ? '0' : full, shown, 'gold');
			}
			const dx = x;
			const dy = (r + 0.5 - glow) * 1.33;
			const distance = Math.hypot(dx, dy);
			for (const [sx, sy, offset] of trophySparkles) {
				if (c === Math.floor(center + sx) && r === top + sy) {
					const phase = context.reduced ? 0.5 : ((t + offset) % 2600) / 2600;
					return phase < 0.3 ? set(out, phase < 0.1 || phase > 0.2 ? '+' : '*', 1, 'fg') : false;
				}
			}
			const reach = context.reduced ? 30 : ease(Math.max(0, t - 250) / 1100) * 30;
			if (distance < 13 || distance > reach) {
				return false;
			}
			const angle = Math.atan2(dy, dx) + (context.reduced ? 0 : t / 12000);
			return Math.abs(Math.sin(angle * 6)) > 0.95 ? set(out, livelyBit(c, r, t, context.reduced), Math.max(0.08, 0.3 - distance / 110), 'gold') : false;
		},
		toy: {
			label: localize('unwrapped.toy.polish', "Polish your trophy"),
			icon: Codicon.sparkleFilled,
			hit: (c, r) => Math.abs(c + 0.5 - center) < 12 && r >= top - 2 && r <= top + 16,
			play(field, effects, t) {
				polishedAt = t;
				for (let i = 0; i < 4; i++) {
					effects.later(i * 140, () => field.burst(cellX(center - 8 + Math.random() * 16), cellY(top + 1 + Math.random() * 7), 9, ['fg', 'gold'], { speed: 0.12, up: 0.08, chars: '+*' }));
				}
				field.animateFor(1300);
				return undefined;
			},
		},
	};
}

const confettiTones: readonly UnwrappedTone[] = ['blue', 'purple', 'green', 'orange', 'gold', 'red'];

/**
 * The closing frame: a border of bits that spells HAPPY CODING!, with lights that chase around it, and confetti that
 * lands in a pile of colored bits along the bottom.
 */
export function unwrappedFrameScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const top = layout.top;
	const bottom = layout.bottom - 1;
	const first = 1;
	const last = unwrappedCols - 2;
	const width = last - first;
	const height = bottom - top;
	/** Where a frame cell sits along the border, clockwise from the top left. */
	const order = (c: number, r: number) => r === top ? c - first : c === last ? width + r - top : r === bottom ? width + height + last - c : 2 * width + height + bottom - r;
	const pileOf = (c: number) => 2 + Math.round(unwrappedNoise(c, 0, 21) * 2 + 5 * (0.5 + 0.5 * Math.sin(c * 0.3 + 0.8)) * (0.6 + 0.4 * Math.sin(c * 0.11)));
	let launches = 0;
	return {
		settle: 1800,
		ambient: true,
		glyph(c, r, t, out, context) {
			const onFrame = ((r === top || r === bottom) && c >= first && c <= last) || ((c === first || c === last) && r >= top && r <= bottom);
			if (onFrame) {
				const position = order(c, r);
				if (!context.reduced && t < position * 5) {
					return false;
				}
				const chase = context.reduced ? 0 : t / 140;
				const lit = (((position - chase) % 7) + 7) % 7 < 1;
				return set(out, livelyBit(c, r, t, context.reduced), lit ? 1 : 0.5, lit ? 'gold' : 'accent');
			}
			if (r < bottom && c > first && c < last) {
				const pile = pileOf(c);
				const landed = context.reduced ? pile : Math.ceil(pile * ease((t - 700) / 900));
				if (bottom - r <= landed) {
					return set(out, messageBit(c, r), 0.9, confettiTones[Math.floor(unwrappedNoise(c, r, 22) * confettiTones.length)]);
				}
			}
			return false;
		},
		kickable: (c, r) => r < bottom && c > first && c < last && bottom - r <= pileOf(c),
		toy: {
			label: localize('unwrapped.toy.fireworks', "Launch fireworks"),
			icon: Codicon.rocket,
			hit: () => true,
			play(field, _effects, _t, point) {
				if (point) {
					field.firework(point.x, Math.max(70, Math.min(point.y, unwrappedCardHeight - 140)), { tones: unwrappedFireworkTones[launches++ % unwrappedFireworkTones.length], size: 72 });
				} else {
					for (let i = 0; i < 3; i++) {
						field.firework(70 + Math.random() * (unwrappedCardWidth - 140), 90 + Math.random() * 170, { tones: unwrappedFireworkTones[launches++ % unwrappedFireworkTones.length], delay: i * 260 });
					}
				}
				field.animateFor(3000);
				return undefined;
			},
		},
	};
}

/**
 * Bits gather into a ring in the middle of the card, and a gold arc chases around it faster and faster: the drumroll
 * before the reveal.
 */
export function unwrappedVortexScene(): IUnwrappedScene {
	const cx = unwrappedCols / 2;
	const cy = unwrappedRows * 0.46;
	const outer = 9;
	const inner = 6.6;
	const aspect = unwrappedCellHeight / unwrappedCellWidth;
	return {
		settle: 0,
		ambient: true,
		glyph(c, r, t, out, context) {
			const dx = c + 0.5 - cx;
			const dy = (r + 0.5 - cy) * aspect;
			const distance = Math.hypot(dx, dy);
			if (distance > outer || distance < inner) {
				return false;
			}
			// The head of the arc speeds up as the drumroll goes on; bits behind it fade back to the ring's color.
			const head = context.reduced ? 0 : (t / 260 + (t * t) / 260000);
			const angle = (Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI);
			const behind = (((head - angle) % 1) + 1) % 1;
			const lit = Math.max(0, 1 - behind / 0.35);
			return set(out, livelyBit(c, r, t, context.reduced), 0.4 + 0.6 * lit, lit > 0.25 ? 'gold' : 'accent');
		},
	};
}

export interface IUnwrappedSnakeOptions {
	readonly daily: readonly number[];
	readonly year: number;
	/** The last day that has happened, by day of the year. */
	readonly last: number;
	/** How a count reads, such as "12 chat turns". */
	readonly describe: (count: number) => string;
	/** What a day is worth, such as "chat turns". */
	readonly unit: string;
}

/**
 * Snake on your year: the calendar from Your Year, with one row per month and one column per date. A demo eats your
 * days in order while the score counts what they were worth, then you take over and steer with the arrow keys.
 */
export function unwrappedSnakeScene(options: IUnwrappedSnakeOptions, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const { daily, year, last, describe, unit } = options;
	const left = 6;
	const right = left + unwrappedSnakeColumns;
	// A score line, a gap, then twelve months two rows apart.
	const height = 2 + unwrappedSnakeRows * 2 - 1;
	const header = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - height) / 2));
	const boardTop = header + 2;
	const board = new UnwrappedSnakeBoard(daily, year, last, unwrappedLongestRun(daily));
	const max = Math.max(1, ...daily.slice(0, last + 1));
	const monthLabels = Array.from({ length: unwrappedSnakeRows }, (_, month) => new Date(year, month, 1).toLocaleDateString(undefined, { month: 'narrow' }));
	const cellOf = (slot: number) => ({ c: left + slot % unwrappedSnakeColumns, r: boardTop + Math.floor(slot / unwrappedSnakeColumns) * 2 });
	const dayText = (day: number) => {
		const date = new Date(year, 0, 1 + day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
		return localize('unwrapped.scene.day', "{0}: {1}", date, describe(daily[day] ?? 0));
	};

	// The demo hurries over empty days and lingers a little on the days you showed up.
	const route = unwrappedSnakeRoute(board);
	const demoStart = 350;
	const arrivals: number[] = [demoStart];
	for (let k = 1; k < route.length; k++) {
		const kind = board.kind(board.slotOf(route[k]));
		arrivals.push(arrivals[k - 1] + (kind === 'active' ? 17 : kind === 'void' ? 5 : 10));
	}
	const demoEnd = arrivals[arrivals.length - 1];
	const demoSteps = (t: number) => {
		let lo = 0;
		let hi = arrivals.length - 1;
		if (t < arrivals[0]) {
			return 0;
		}
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if (arrivals[mid] <= t) {
				lo = mid;
			} else {
				hi = mid - 1;
			}
		}
		return lo;
	};

	type Mode = 'demo' | 'play' | 'over';
	let mode: Mode = 'demo';
	const newDemo = () => new UnwrappedSnakeGame(board, route[0], unwrappedSnakeRight);
	let game = newDemo();
	let lastT = Number.NaN;
	let stepAt = 0;
	let overAt = Number.NEGATIVE_INFINITY;
	let effects: IUnwrappedEffects | undefined;
	let fieldRef: UnwrappedField | undefined;
	let demoCheered = false;
	let version = 0;
	let indexed = -1;
	const bodyAt = new Int16Array(board.slots);
	const linkAt = new Int16Array(board.slots);

	const interval = () => Math.max(70, 150 - game.daysEaten * 2);

	const cheer = (eat: IUnwrappedSnakeEat, field: UnwrappedField, live: boolean) => {
		const { c, r } = cellOf(eat.slot);
		if (eat.busiest) {
			field.burst(cellX(c), cellY(r), 30, ['gold', 'fg'], { speed: 0.3, up: 0.24 });
			if (live) {
				effects?.shake(0.5);
				effects?.announce?.(localize('unwrapped.snake.busiest', "Your busiest day! {0}", dayText(eat.day)));
			}
		} else if (eat.streakComplete) {
			field.burst(cellX(c), cellY(r), 26, ['gold', 'accent'], { speed: 0.26, up: 0.22 });
			if (live) {
				effects?.shake(0.35);
				effects?.announce?.(localize('unwrapped.snake.streak', "You ate your whole {0}-day streak.", board.streak?.length ?? 0));
			}
		} else {
			field.burst(cellX(c), cellY(r), eat.streakDay ? 5 : 3, eat.streakDay ? ['gold'] : ['blue', 'fg'], { speed: 0.12, up: 0.1 });
		}
	};

	const advanceDemo = (t: number, field?: UnwrappedField) => {
		const target = demoSteps(t);
		if (target < game.steps) {
			game = newDemo();
			demoCheered = false;
			version++;
		}
		// Only a frame's worth of steps gets its pop; catching up after a jump stays quiet.
		const live = !!field && target - game.steps <= 4;
		while (game.steps < target && !game.over) {
			const from = route[game.steps];
			const to = route[game.steps + 1];
			game.steer({ x: to.x - from.x, y: to.y - from.y });
			const result = game.step();
			version++;
			if (live && result.eat) {
				cheer(result.eat, field!, false);
			}
		}
		if (live && target === route.length - 1 && !demoCheered) {
			demoCheered = true;
			const { c, r } = cellOf(board.slotOf(game.head));
			field!.firework(cellX(c), cellY(r) - 60, { tones: ['green', 'gold'], size: 64 });
		}
	};

	const end = (t: number, field: UnwrappedField, won: boolean) => {
		mode = 'over';
		overAt = t;
		version++;
		if (won) {
			for (let i = 0; i < 4; i++) {
				field.firework(70 + Math.random() * (unwrappedCardWidth - 140), cellY(boardTop) - 20 + Math.random() * 80, { tones: unwrappedFireworkTones[i % unwrappedFireworkTones.length], delay: i * 260 });
			}
			effects?.shake(0.6);
			effects?.announce?.(localize('unwrapped.snake.won', "You ate every day of your year, all {0}. You win!", describe(game.score)));
		} else {
			game.body.forEach((point, i) => {
				if (i % 2 === 0) {
					const { c, r } = cellOf(board.slotOf(point));
					field.burst(cellX(c), cellY(r), 2, ['red', 'accent'], { speed: 0.2, up: 0.2 });
				}
			});
			effects?.shake(0.8);
			effects?.announce?.(localize('unwrapped.snake.over', "Game over. You ate {0} days, {1}.", game.daysEaten, describe(game.score)));
		}
		effects?.hint?.(localize('unwrapped.snake.again', "Play again"));
		effects?.hold?.(false);
		field.animateFor(2400);
	};

	const advancePlay = (t: number, field: UnwrappedField) => {
		if (t - stepAt > interval() * 4) {
			// After a pause, such as the tab being hidden, pick up where the snake was instead of racing to catch up.
			stepAt = t - interval();
		}
		while (mode === 'play' && t - stepAt >= interval()) {
			stepAt += interval();
			const result = game.step();
			version++;
			if (result.eat) {
				cheer(result.eat, field, true);
			}
			if (result.crashed || result.won) {
				end(t, field, result.won);
			}
		}
	};

	const index = () => {
		if (indexed === version) {
			return;
		}
		indexed = version;
		bodyAt.fill(-1);
		linkAt.fill(-1);
		const body = game.body;
		// Head last, so it is drawn over any part of the body it shares a cell with.
		for (let i = body.length - 1; i >= 0; i--) {
			bodyAt[board.slotOf(body[i])] = i;
			if (i > 0) {
				const a = body[i];
				const b = body[i - 1];
				if (a.x === b.x && Math.abs(a.y - b.y) === 1) {
					// Moving between two months fills the gap row between them, so the snake stays in one piece.
					linkAt[board.slotOf({ x: a.x, y: Math.min(a.y, b.y) })] = i;
				}
			}
		}
	};

	const snake = (out: IUnwrappedGlyph, i: number, t: number) => {
		if (mode === 'over' && !game.won && t - overAt < 900 && Math.floor((t - overAt) / 150) % 2 === 0) {
			return set(out, full, 0.9, 'red');
		}
		if (i === 0) {
			return set(out, full, 1, 'fg');
		}
		return set(out, full, 0.95 - 0.45 * i / Math.max(1, game.body.length), 'accent');
	};

	const start = (field: UnwrappedField, fx: IUnwrappedEffects, t: number) => {
		if (mode === 'play') {
			return undefined;
		}
		effects = fx;
		fieldRef = field;
		game = new UnwrappedSnakeGame(board, { x: 0, y: 0 }, unwrappedSnakeRight);
		mode = 'play';
		stepAt = t;
		overAt = Number.NEGATIVE_INFINITY;
		version++;
		fx.hold?.(true);
		fx.hint?.(localize('unwrapped.snake.steer', "Steer with the arrow keys"));
		field.sparks(cellX(left), cellY(boardTop), ['accent', 'gold']);
		field.animateFor(600);
		return localize('unwrapped.snake.started', "Snake. Steer with the arrow keys and press Escape to stop. Every day you showed up is food, worth its {0}.", unit);
	};

	return {
		settle: demoEnd + 600,
		ambient: true,
		stableBits: true,
		frame(t, field) {
			if (field.reducedMotion) {
				if (mode === 'demo') {
					advanceDemo(Number.POSITIVE_INFINITY);
				}
			} else if (mode === 'demo') {
				advanceDemo(t, field);
			} else if (mode === 'play') {
				advancePlay(t, field);
			}
			lastT = t;
		},
		glyph(c, r, t, out, context) {
			if (mode === 'demo' && t !== lastT) {
				// Sampled outside a frame, like the bits flying in: show the demo as it is at that moment.
				advanceDemo(context.reduced ? Number.POSITIVE_INFINITY : t);
				lastT = t;
			}
			index();
			if (r === header) {
				const label = localize('unwrapped.snake.score', "SCORE");
				const score = textAt(`${label} ${formatUnwrappedNumber(game.score)}`, c, left);
				if (score) {
					return set(out, score, 1, c - left > label.length ? 'gold' : 'muted');
				}
				const days = localize('unwrapped.snake.days', "{0}/{1} DAYS", game.daysEaten, board.activeDays);
				const ch = textAt(days, c, right - days.length);
				return ch ? set(out, ch, 0.8, 'muted') : false;
			}
			const offset = r - boardTop;
			if (offset < 0 || offset > (unwrappedSnakeRows - 1) * 2) {
				return false;
			}
			const y = Math.floor(offset / 2);
			if (c === left - 3 && offset % 2 === 0) {
				return set(out, monthLabels[y], 0.7, 'muted');
			}
			if (c < left || c >= right) {
				return false;
			}
			const slot = y * unwrappedSnakeColumns + (c - left);
			if (offset % 2 === 1) {
				const i = linkAt[slot];
				return i >= 0 ? snake(out, i, t) : false;
			}
			const i = bodyAt[slot];
			if (i >= 0) {
				return snake(out, i, t);
			}
			switch (board.kind(slot)) {
				case 'void':
					return false;
				case 'future':
					return set(out, middleDot, 0.3, 'muted');
				case 'empty':
					return set(out, '0', 0.26, 'muted');
			}
			if (game.eaten[slot]) {
				return set(out, middleDot, 0.4, 'accent');
			}
			const day = board.day(slot)!;
			return board.isStreak(day)
				? set(out, '1', 1, 'gold')
				: set(out, '1', 0.5 + 0.5 * Math.log1p(board.value(slot)) / Math.log1p(max), 'blue');
		},
		describe(c, r) {
			const offset = r - boardTop;
			if (mode === 'play' || offset < 0 || offset % 2 || offset > (unwrappedSnakeRows - 1) * 2 || c < left || c >= right) {
				return undefined;
			}
			const day = board.day(Math.floor(offset / 2) * unwrappedSnakeColumns + c - left);
			return day !== undefined && day <= last ? dayText(day) : undefined;
		},
		toy: {
			label: localize('unwrapped.toy.snake', "Play Snake"),
			icon: Codicon.game,
			hit: (c, r) => r >= header && r <= boardTop + (unwrappedSnakeRows - 1) * 2 && c >= left - 3 && c < right,
			play: (field, fx, t) => start(field, fx, t),
		},
		game: {
			get capturesKeys() {
				// A moment after the game ends, keys still belong to it, so a last steer doesn't turn the page.
				return mode === 'play' || (mode === 'over' && lastT - overAt < 1200);
			},
			steer(direction) {
				if (mode === 'play') {
					game.turn(direction);
				}
			},
			point(c, r) {
				if (mode !== 'play') {
					return;
				}
				// Turn toward the click, along whichever way it is further, going around the edge when that is shorter.
				const wrap = (d: number, size: number) => Math.abs(d) > size / 2 ? d - Math.sign(d) * size : d;
				const head = game.head;
				const dx = wrap(Math.max(0, Math.min(unwrappedSnakeColumns - 1, c - left)) - head.x, unwrappedSnakeColumns);
				const dy = wrap(Math.max(0, Math.min(unwrappedSnakeRows - 1, Math.round((r - boardTop) / 2))) - head.y, unwrappedSnakeRows);
				const across = { x: Math.sign(dx), y: 0 };
				const along = { x: 0, y: Math.sign(dy) };
				// Months sit two rows apart, so a row of the board is further away than a date.
				const [first, second] = Math.abs(dx) * unwrappedCellWidth >= Math.abs(dy) * 2 * unwrappedCellHeight ? [across, along] : [along, across];
				for (const direction of [first, second]) {
					if ((direction.x || direction.y) && game.turn(direction)) {
						return;
					}
				}
			},
			stop() {
				if (mode !== 'play') {
					return;
				}
				mode = 'over';
				overAt = Number.NEGATIVE_INFINITY;
				version++;
				effects?.announce?.(localize('unwrapped.snake.stopped', "Stopped. You ate {0} days, {1}.", game.daysEaten, describe(game.score)));
				effects?.hint?.(localize('unwrapped.snake.again', "Play again"));
				effects?.hold?.(false);
				fieldRef?.animateFor(300);
			},
		},
	};
}
