/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { daysInYear, dayOfYear } from '../common/unwrapped.js';
import { IUnwrappedGlyph, IUnwrappedScene, IUnwrappedSceneContext, UnwrappedTone, unwrappedChars, unwrappedCols, unwrappedNoise } from './unwrappedField.js';
import { formatUnwrappedNumber } from './unwrappedPresentation.js';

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
	const sy = 2;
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
	const streakSweep = 1300;
	return {
		settle: streakSweep + (streak?.length ?? 0) * 35 + 300,
		stableBits: true,
		glyph(c, r, t, out) {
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
			if (streak && cell.day >= streak.start && cell.day < streak.start + streak.length && t >= streakSweep + (cell.day - streak.start) * 35) {
				return set(out, '1', 1, 'gold');
			}
			return set(out, '1', 0.5 + 0.5 * Math.log1p(count) / Math.log1p(max), 'accent');
		},
		describe(c, r) {
			const cell = dayAt(c, r);
			if (!cell || cell.day > last || cell.day >= daily.length) {
				return undefined;
			}
			const date = new Date(year, cell.month, cell.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
			const text = localize('unwrapped.scene.day', "{0}: {1}", date, options.describe(daily[cell.day] ?? 0));
			// The streak is gold, and it says so too, so it never depends on color alone.
			return streak && cell.day >= streak.start && cell.day < streak.start + streak.length
				? localize('unwrapped.scene.streakDay', "{0}, day {1} of your {2}-day streak", text, cell.day - streak.start + 1, streak.length)
				: text;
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

/** An equalizer of block bars, one per value, that grow in and then bounce gently, with the busiest bar in gold. */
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
			const bar = values[index] ? Math.max(1, Math.round(values[index] / max * height * grow * bounce)) : 0;
			const fromBottom = axis - r;
			return fromBottom >= 1 && fromBottom <= bar
				? set(out, half, index === peak ? 1 : 0.55 + 0.45 * values[index] / max, index === peak ? 'gold' : 'accent')
				: false;
		},
		describe(c, r) {
			const index = c - left;
			return index >= 0 && index < values.length && r <= axis + 1 && r >= axis - height - 3 ? options.describe(index, values[index]) : undefined;
		},
	};
}

/** A tank that fills with dithered pixels, split into layers such as input and output tokens, with labels on the right. */
export function unwrappedLevelScene(layers: readonly { readonly share: number; readonly label: string; readonly tone: UnwrappedTone }[], layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const bottom = layout.bottom - 1;
	const full = Math.max(8, Math.floor((bottom - layout.top) * 0.78));
	const total = Math.max(1e-9, layers.reduce((sum, layer) => sum + layer.share, 0));
	const right = unwrappedCols - 13;
	// Each layer gets at least one row so a small share stays visible.
	const thickness = layers.map(layer => Math.max(1, Math.round(layer.share / total * full)));
	return {
		settle: 1600,
		ambient: true,
		glyph(c, r, t, out, context) {
			const level = full * (context.reduced ? 1 : ease(t / 1500));
			const wave = context.reduced ? 0 : Math.sin(c * 0.35 + t / 520) * 0.7 + Math.sin(c * 0.12 - t / 800) * 0.5;
			const depth = bottom - r;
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
	};
}

/** An hourglass of bits that runs out, then reports the time, for the longest turn. */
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
	return {
		settle: 2600,
		ambient: true,
		glyph(c, r, t, out, context) {
			const p = context.reduced ? 1 : ease(Math.max(0, t - 200) / 2200);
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
					const status = `${'|/-\\'[Math.floor(t / 90) % 4]}`;
					return c === Math.floor(center) ? set(out, status, 0.7, 'muted') : false;
				}
				const ch = textAt(done, c, doneColumn);
				return ch ? set(out, ch, 1, ch === check ? 'add' : 'fg') : false;
			}
			return false;
		},
	};
}

export interface IUnwrappedRankItem {
	readonly name: string;
	readonly count: number;
	readonly value: string;
}

/** A race of named bars: names type out, bars grow, and the leader is drawn in the page accent. */
export function unwrappedRankingScene(items: readonly IUnwrappedRankItem[], layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const shown = items.slice(0, 5);
	const left = 3;
	const right = unwrappedCols - 3;
	const spacing = Math.max(3, Math.min(4, Math.floor((layout.bottom - layout.top) / Math.max(1, shown.length))));
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - shown.length * spacing) / 2));
	const max = Math.max(1, ...shown.map(item => item.count));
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
				const typed = context.reduced ? name.length : Math.floor((t - start) / 22);
				const nameCh = textAt(name.slice(0, Math.max(0, typed)), c, left);
				if (nameCh) {
					return set(out, nameCh, index === 0 ? 1 : 0.8, index === 0 ? 'accent' : 'fg');
				}
				const valueCh = t > start + 400 ? textAt(value, c, right - value.length) : undefined;
				return valueCh ? set(out, valueCh, 0.75, 'muted') : false;
			}
			if (line === 1 && c >= left && c < right) {
				const length = Math.max(1, Math.round(item.count / max * (right - left)) * (context.reduced ? 1 : ease((t - start - 200) / 700)));
				return c - left < length ? set(out, half, index === 0 ? 1 : 0.5, 'accent') : set(out, light, 0.8, 'muted');
			}
			return false;
		},
		describe(_c, r) {
			const index = Math.floor((r - top) / spacing);
			return r >= top && index < shown.length ? `${shown[index].name}: ${shown[index].value}` : undefined;
		},
	};
}

/** Projects as `tree` output, typed out one line at a time with dotted leaders to each count. */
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
		return { branch, name, dots, value: item.value };
	});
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
			const start = index * 260;
			const text = `${line.branch}${line.name} ${line.dots} ${line.value}`;
			const typed = context.reduced ? text.length : Math.floor((t - start) / 14);
			const ch = textAt(text.slice(0, Math.max(0, typed)), c, left);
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
			return set(out, ch, at >= text.length - line.value.length ? 0.85 : 0.35, 'muted');
		},
		describe(_c, r) {
			const index = (r - top) / spacing - 1;
			return Number.isInteger(index) && index >= 0 && index < shown.length ? `${shown[index].name}: ${shown[index].value}` : undefined;
		},
	};
}

/** A pixel floppy disk, the save icon, whose label fills with bits as saves add up. */
export function unwrappedFloppyScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const width = 22;
	const height = Math.max(14, Math.min(20, layout.bottom - layout.top - 2));
	const left = Math.floor((unwrappedCols - width) / 2);
	const top = layout.top + Math.max(0, Math.floor((layout.bottom - layout.top - height) / 2));
	const shutter = { left: left + 6, right: left + 16, bottom: top + Math.round(height * 0.32) };
	const label = { left: left + 3, right: left + width - 3, top: top + Math.round(height * 0.5), bottom: top + height - 1 };
	return {
		settle: 1700,
		ambient: true,
		glyph(c, r, t, out, context) {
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
				const filled = context.reduced ? label.bottom : label.bottom - Math.floor(ease((t - 300) / 1300) * (label.bottom - label.top));
				return r >= filled ? set(out, livelyBit(c, r, t, context.reduced), 0.95, 'accent') : set(out, middleDot, 0.35, 'muted');
			}
			if (r < shutter.bottom && c >= shutter.left && c < shutter.right) {
				return c === shutter.right - 3 && y >= 1 ? set(out, full, 0.25, 'fg') : set(out, full, 0.55, 'muted');
			}
			return set(out, dark, 0.85, 'accent');
		},
	};
}

/** Lines added and removed as a growing pile of + and minus signs, in proportion, with more falling in. */
export function unwrappedDiffScene(added: number, removed: number, layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const total = Math.max(1, added + removed);
	const share = added / total;
	const bottom = layout.bottom - 1;
	const pile = Math.max(6, Math.min(16, Math.floor((layout.bottom - layout.top) * 0.55)));
	const header = `+${formatUnwrappedNumber(added)}  ${minus}${formatUnwrappedNumber(removed)}`;
	const headerColumn = Math.floor((unwrappedCols - header.length) / 2);
	const plus = header.indexOf(minus);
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
			const grown = context.reduced ? pile : Math.min(pile, Math.floor(t / 90));
			const columnHeight = grown - Math.floor(unwrappedNoise(c, 0, 4) * 3);
			if (height >= 0 && height < columnHeight) {
				const isAdd = unwrappedNoise(c, r, 12) < share;
				return set(out, isAdd ? '+' : minus, 0.55 + 0.45 * (height / pile), isAdd ? 'add' : 'remove');
			}
			if (!context.reduced && r > layout.top + 2 && height >= columnHeight) {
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
 * bars rather than words, so nothing reads as a real commit.
 */
export function unwrappedGraphScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const left = 5;
	const subjectColumn = left + 8;
	const at = (line: number) => graphLog[((line % graphLog.length) + graphLog.length) % graphLog.length];
	const isMerge = (line: number) => at(line) === commit && at(line + 1).startsWith(graphFork);
	return {
		settle: 1800,
		ambient: true,
		glyph(c, r, t, out, context) {
			if (r < layout.top || r >= layout.bottom) {
				return false;
			}
			const scroll = context.reduced ? 0 : Math.floor(ease(t / 1800) * 48 + Math.max(0, t - 1800) / 1100);
			const line = r - layout.top - scroll;
			const row = at(line);
			const fade = Math.min(1, (layout.bottom - r) / 6);
			const ch = textAt(row, c, left);
			if (ch) {
				const node = ch === commit;
				const merge = node && c === left && isMerge(line);
				return set(out, ch, (node ? 1 : 0.6) * fade, merge ? 'gold' : node ? 'accent' : 'muted');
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
	};
}

/** A dithered wave for Blobby to ride, rising from the bottom. */
export function unwrappedWaveScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const crest = layout.bottom - Math.max(6, Math.floor((layout.bottom - layout.top) * 0.42));
	const waveRow = (c: number, t: number, reduced: boolean) => crest + (reduced ? 0 : Math.sin(c * 0.22 + t / 1600) * 1.6 + Math.sin(c * 0.09 - t / 2400) * 1.1);
	/** How far below its resting height the wave still is, as it rises from the bottom. */
	const rise = (t: number) => (1 - ease(t / 900)) * (layout.bottom - crest);
	return {
		settle: 900,
		ambient: true,
		glyph(c, r, t, out, context) {
			const surface = waveRow(c, t, context.reduced) + (context.reduced ? 0 : rise(t));
			const depth = (r - surface) / (layout.bottom - surface + 4);
			if (depth <= 0) {
				return false;
			}
			const shade = Math.min(1, 0.15 + depth * 1.4);
			return shade > bayer[r % 4][c % 4] ? set(out, square, 0.9, 'accent') : false;
		},
		surface(c, t, reduced) {
			// Blobby rides up with the wave instead of waiting for it in mid-air.
			return waveRow(c, t, reduced) + (reduced ? 0 : rise(t));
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

/** A trophy of gold bits rises into place with rays turning slowly behind it and a few sparkles, for the reveal. */
export function unwrappedTrophyScene(layout: IUnwrappedSceneLayout): IUnwrappedScene {
	const top = unwrappedTrophyTop(layout);
	const center = unwrappedCols / 2;
	const glow = top + 4;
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
				const pile = 2 + Math.round(unwrappedNoise(c, 0, 21) * 2 + 5 * (0.5 + 0.5 * Math.sin(c * 0.3 + 0.8)) * (0.6 + 0.4 * Math.sin(c * 0.11)));
				const landed = context.reduced ? pile : Math.ceil(pile * ease((t - 700) / 900));
				if (bottom - r <= landed) {
					return set(out, messageBit(c, r), 0.9, confettiTones[Math.floor(unwrappedNoise(c, r, 22) * confettiTones.length)]);
				}
			}
			return false;
		},
	};
}
