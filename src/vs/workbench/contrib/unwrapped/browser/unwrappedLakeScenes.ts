/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IUnwrappedSnapshot } from '../common/unwrapped.js';
import { ILakeFrame, ILakeReadout, ILakeScene, LakeOverlay, LakeRgb, lakeInk, lakeMix } from './unwrappedLake.js';
import { IUnwrappedChapter, formatUnwrappedNumber, unwrappedChapterText } from './unwrappedPresentation.js';
import { unwrappedLastDay, unwrappedLongestRun } from './unwrappedScenes.js';

/** A page of the immersive story: its words, and the art drawn on the lake behind them. */
export interface IUnwrappedLakePage {
	readonly id: string;
	readonly eyebrow: string;
	readonly title: string;
	readonly value?: string;
	/** The number behind {@link value}, when it can count up. */
	readonly amount?: number;
	readonly format?: (value: number) => string;
	readonly caption?: string;
	/** How to read the art. */
	readonly note?: string;
	readonly chapter?: IUnwrappedChapter;
	readonly scene: ILakeScene;
	/** Everything on the page as plain text, for screen readers and the Accessible View. */
	readonly text: string;
}

function hash(n: number): number {
	const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
	return x - Math.floor(x);
}

function ease(t: number): number {
	const k = Math.max(0, Math.min(1, t));
	return 1 - Math.pow(1 - k, 3);
}

function lines(...parts: (string | undefined)[]): string {
	return parts.filter(part => !!part).join('\n');
}

/**
 * The night sky over the lake, woven from faint glyphs so no cell is empty: a haze that thickens toward the horizon,
 * soft clouds of stars, and a glow on the horizon behind the art. Light themes get a lighter, airier sky.
 */
function paintSky(ctx: CanvasRenderingContext2D, frame: ILakeFrame, glow = 1, glowX = frame.grid.width / 2, density = 1): void {
	const { grid, palette } = frame;
	const { width } = grid;
	const horizon = grid.horizonY;
	const light = palette.light;
	const hazeColor = lakeMix(palette.brand, palette.fg, light ? 0.45 : 0.25);
	const haze = ctx.createLinearGradient(0, 0, 0, horizon);
	haze.addColorStop(0, lakeInk(hazeColor, (light ? 0.02 : 0.035) * density));
	haze.addColorStop(0.6, lakeInk(hazeColor, (light ? 0.05 : 0.08) * density));
	haze.addColorStop(1, lakeInk(lakeMix(palette.brand, palette.fg, 0.5), (light ? 0.14 : 0.22) * density));
	ctx.fillStyle = haze;
	ctx.fillRect(0, 0, width, horizon);
	// Clouds of stars, placed the same way every time so the sky stays put from page to page.
	for (let i = 0; i < 7; i++) {
		const x = width * (0.08 + 0.84 * hash(i + 3));
		const y = horizon * (0.12 + 0.6 * hash(i + 11));
		const radius = width * (0.08 + 0.12 * hash(i + 19));
		const cloud = ctx.createRadialGradient(x, y, 0, x, y, radius);
		const tint = lakeMix(i % 3 === 0 ? palette.purple : palette.brand, palette.fg, 0.35);
		cloud.addColorStop(0, lakeInk(tint, light ? 0.06 : 0.11));
		cloud.addColorStop(1, lakeInk(tint, 0));
		ctx.fillStyle = cloud;
		ctx.save();
		ctx.translate(x, y);
		ctx.scale(1.8, 0.7);
		ctx.translate(-x, -y);
		ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
		ctx.restore();
	}
	if (!light) {
		// The Milky Way: a long band where the faint glyphs crowd together.
		const cx = width * 0.6;
		const cy = horizon * 0.32;
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(-0.32);
		ctx.scale(1, 0.16);
		const band = ctx.createRadialGradient(0, 0, 0, 0, 0, width * 0.62);
		band.addColorStop(0, lakeInk(lakeMix(palette.purple, palette.fg, 0.4), 0.09));
		band.addColorStop(0.55, lakeInk(lakeMix(palette.brand, palette.fg, 0.3), 0.035));
		band.addColorStop(1, lakeInk(palette.brand, 0));
		ctx.fillStyle = band;
		ctx.fillRect(-width * 0.62, -width * 0.62, width * 1.24, width * 1.24);
		ctx.restore();
	}
	if (glow > 0) {
		const radius = Math.min(width * 0.55, horizon * 3.2);
		const shine = ctx.createRadialGradient(glowX, horizon, 0, glowX, horizon, radius);
		shine.addColorStop(0, lakeInk(lakeMix(palette.brand, palette.fg, 0.2), (light ? 0.22 : 0.3) * glow));
		shine.addColorStop(0.5, lakeInk(palette.brand, (light ? 0.08 : 0.12) * glow));
		shine.addColorStop(1, lakeInk(palette.brand, 0));
		ctx.fillStyle = shine;
		ctx.save();
		ctx.translate(glowX, horizon);
		ctx.scale(1, 0.62);
		ctx.translate(-glowX, -horizon);
		ctx.fillRect(glowX - radius, horizon - radius, radius * 2, radius);
		ctx.restore();
	}
}

/** Far hills along the horizon, cut out of the glow so their ridge reads as a line of slashes. */
function paintHills(ctx: CanvasRenderingContext2D, frame: ILakeFrame, height = 1): void {
	const { grid, palette } = frame;
	const horizon = grid.horizonY;
	const ridge = (x: number) => {
		const u = x / Math.max(1, grid.width);
		return grid.cellHeight * height * (1.4 + 1.6 * (0.5 + 0.5 * Math.sin(u * 9.1 + 1.3)) + 1.2 * (0.5 + 0.5 * Math.sin(u * 23.7 + 0.4)) + 0.8 * hash(Math.floor(x / (grid.cellWidth * 3))));
	};
	ctx.beginPath();
	ctx.moveTo(0, horizon);
	for (let x = 0; x <= grid.width + grid.cellWidth; x += grid.cellWidth) {
		ctx.lineTo(x, horizon - ridge(x));
	}
	ctx.lineTo(grid.width, horizon);
	ctx.closePath();
	ctx.save();
	ctx.globalCompositeOperation = 'destination-out';
	ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
	ctx.fill();
	ctx.restore();
	ctx.fillStyle = lakeInk(lakeMix(palette.purple, palette.brand, 0.5), palette.light ? 0.12 : 0.05);
	ctx.fill();
}

/** A full moon, with a soft halo. Light themes get a pale sun instead. */
function paintMoon(ctx: CanvasRenderingContext2D, frame: ILakeFrame, x: number, y: number, radius: number, presence: number, haloSize = 3.4): void {
	const { palette } = frame;
	const color = palette.light ? palette.gold : lakeMix(palette.fg, palette.gold, 0.2);
	const halo = ctx.createRadialGradient(x, y, radius * 0.8, x, y, radius * haloSize);
	halo.addColorStop(0, lakeInk(color, 0.26 * presence));
	halo.addColorStop(1, lakeInk(color, 0));
	ctx.fillStyle = halo;
	ctx.fillRect(x - radius * haloSize, y - radius * haloSize, radius * haloSize * 2, radius * haloSize * 2);
	const disk = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.35, 0, x, y, radius);
	disk.addColorStop(0, lakeInk(color, presence));
	disk.addColorStop(1, lakeInk(color, 0.78 * presence));
	ctx.beginPath();
	ctx.arc(x, y, radius, 0, Math.PI * 2);
	ctx.fillStyle = disk;
	ctx.fill();
	// Seas on its face, so it reads as the moon rather than a dot.
	ctx.save();
	ctx.globalCompositeOperation = 'destination-out';
	for (const [dx, dy, size, depth] of [[-0.3, -0.15, 0.32, 0.3], [0.25, 0.2, 0.24, 0.26], [0.1, -0.42, 0.16, 0.22], [-0.05, 0.45, 0.14, 0.2]] as const) {
		ctx.beginPath();
		ctx.arc(x + dx * radius, y + dy * radius, size * radius, 0, Math.PI * 2);
		ctx.fillStyle = `rgba(0, 0, 0, ${depth})`;
		ctx.fill();
	}
	ctx.restore();
}

/** Stars, as exact glyphs that twinkle. They stay in the sky and above the art's top. */
function paintStars(overlay: LakeOverlay, frame: ILakeFrame, density: number): void {
	const { grid, palette, clock, reduced } = frame;
	if (palette.light && !palette.highContrast) {
		return;
	}
	const count = Math.round(grid.cols * grid.horizon * density);
	const color = lakeMix(palette.fg, palette.brand, 0.25);
	for (let i = 0; i < count; i++) {
		const c = Math.floor(hash(i * 1.7 + 0.3) * grid.cols);
		const r = Math.floor(hash(i * 3.1 + 0.9) * Math.max(1, grid.horizon - 3));
		const size = hash(i * 5.3);
		const twinkle = reduced ? 0.8 : 0.55 + 0.45 * Math.sin(clock * (0.7 + 1.9 * hash(i * 7.7)) + i);
		const ch = size > 0.93 ? '*' : size > 0.8 ? '+' : size > 0.45 ? '.' : '\'';
		overlay.put(c, r, ch, size > 0.97 ? palette.gold : color, (0.35 + 0.65 * size) * twinkle);
	}
}

/**
 * Where the moon hangs. Over the whole window it is centered above where the year rises, the same in the mirage, while
 * the story loads and on its first page, so it never jumps. In the small invitation it sits to the right of the words.
 */
function moonAt(frame: ILakeFrame, kind: 'window' | 'banner'): { x: number; y: number; radius: number } {
	const { grid } = frame;
	if (kind === 'banner') {
		// A short strip has only a few rows of sky, so the moon rises on the horizon, where its reflection reads best.
		const radius = Math.max(grid.cellHeight * 2, Math.min(grid.horizonY * 0.62, grid.width * 0.09));
		return { x: grid.width * 0.78, y: grid.horizonY - radius * 0.3, radius };
	}
	const radius = Math.max(grid.cellHeight * 2, Math.min(grid.width * 0.035, grid.horizonY * 0.08));
	return { x: grid.width / 2, y: Math.max(64 + radius, grid.horizonY * 0.3), radius };
}

/** The moon's path of light across the water. */
function moonLight(frame: ILakeFrame, kind: 'window' | 'banner'): { x: number; radius: number; strength: number } {
	const { x, radius } = moonAt(frame, kind);
	return { x, radius: radius * 1.3, strength: kind === 'banner' ? 1 : 0.85 };
}

/** The first page: the year in giant numerals hanging over the lake, rising out of the water as the story opens. */
export function lakeOpeningScene(year: number): ILakeScene {
	const text = String(year);
	return {
		settle: 2200,
		light: frame => moonLight(frame, 'window'),
		paint(ctx, frame) {
			const { grid, palette, t, clock, reduced } = frame;
			paintSky(ctx, frame);
			const moon = moonAt(frame, 'window');
			paintMoon(ctx, frame, moon.x, moon.y, moon.radius, 1);
			paintHills(ctx, frame, 0.9);
			const room = Math.max(grid.cellHeight * 6, grid.horizonY - frame.safeTop - grid.cellHeight * 2.5);
			ctx.font = `800 100px ${frame.font}`;
			const measured = ctx.measureText(text);
			const capHeight = (measured.actualBoundingBoxAscent || 72) / 100;
			const size = Math.min(grid.width * 0.64 / (measured.width / 100), room / capHeight);
			ctx.font = `800 ${size}px ${frame.font}`;
			const width = ctx.measureText(text).width;
			const height = size * capHeight;
			const rise = reduced ? 1 : ease((t - 250) / 1700);
			const baseline = grid.horizonY - grid.cellHeight * 1.4 + (1 - rise) * (height + grid.cellHeight * 2);
			const x = (grid.width - width) / 2;
			const fill = ctx.createLinearGradient(0, baseline - height, 0, baseline);
			fill.addColorStop(0, lakeInk(lakeMix(palette.brand, palette.fg, palette.light ? 0.15 : 0.55), 1));
			fill.addColorStop(0.55, lakeInk(lakeMix(palette.brand, palette.blue, 0.5), 0.97));
			fill.addColorStop(1, lakeInk(palette.brand, 0.88));
			ctx.fillStyle = fill;
			ctx.fillText(text, x, baseline);
			// A bevel: each stroke keeps its full ink along its top left edge and thins out toward its bottom right.
			ctx.save();
			ctx.globalCompositeOperation = 'destination-out';
			ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
			ctx.fillText(text, x + size * 0.035, baseline + size * 0.05);
			ctx.restore();
			if (!reduced && t > 2400) {
				// Now and then a soft light runs across the numbers, changing their color but not their ink.
				const sweep = ((clock * 1000) % 8000) / 8000;
				const at = x - width * 0.3 + sweep * width * 1.9;
				const band = ctx.createLinearGradient(at - 90, 0, at + 90, 0);
				band.addColorStop(0, lakeInk(palette.fg, 0));
				band.addColorStop(0.5, lakeInk(palette.light ? palette.brand : palette.fg, 0.85));
				band.addColorStop(1, lakeInk(palette.fg, 0));
				ctx.save();
				ctx.globalCompositeOperation = 'source-atop';
				ctx.fillStyle = band;
				ctx.fillRect(at - 90, baseline - height - 10, 180, height + 20);
				ctx.restore();
			}
		},
		overlay(overlay, frame) {
			paintStars(overlay, frame, 0.04);
		},
	};
}

/**
 * The calm, moonlit lake: the invitation in Chat, Welcome and Agents, the mirage that floods the window, and the story
 * while it loads. The year rises out of this same water on the first page.
 */
export function lakeInvitationScene(kind: 'window' | 'banner' = 'window'): ILakeScene {
	return {
		settle: 0,
		light: frame => moonLight(frame, kind),
		paint(ctx, frame) {
			const moon = moonAt(frame, kind);
			// The small invitation is lit from under its moon, with a thicker haze, so it reads as a dense picture at its size.
			paintSky(ctx, frame, kind === 'banner' ? 1.5 : 1, kind === 'banner' ? moon.x : undefined, kind === 'banner' ? 1.8 : 1);
			paintMoon(ctx, frame, moon.x, moon.y, moon.radius, 1, kind === 'banner' ? 1.9 : 3.4);
			paintHills(ctx, frame, kind === 'banner' ? 0.6 : 0.9);
			if (kind === 'banner') {
				// The words sit in the top left corner, so the sky fades out softly behind them.
				const fade = ctx.createLinearGradient(0, 0, Math.min(frame.grid.width * 0.75, 300), 0);
				fade.addColorStop(0, 'rgba(0, 0, 0, 0.9)');
				fade.addColorStop(0.7, 'rgba(0, 0, 0, 0.6)');
				fade.addColorStop(1, 'rgba(0, 0, 0, 0)');
				ctx.save();
				ctx.globalCompositeOperation = 'destination-out';
				ctx.fillStyle = fade;
				ctx.fillRect(0, 0, frame.grid.width, frame.grid.horizonY);
				ctx.restore();
			}
		},
		overlay(overlay, frame) {
			paintStars(overlay, frame, kind === 'banner' ? 0.06 : 0.04);
		},
	};
}

/** The lake people see while their history loads. */
export function lakeLoadingScene(): ILakeScene {
	return lakeInvitationScene('window');
}

export interface ILakeYearOptions {
	readonly daily: readonly number[];
	readonly year: number;
	/** Zero-based day of the year of the last counted day. Later days are still ahead. */
	readonly last: number;
	/** How one day's count reads, such as "412 chat turns". */
	readonly describe: (count: number) => string;
}

/** Smooths daily counts into a soft range, for the mountains behind the data. */
function smooth(values: readonly number[], radius: number): number[] {
	const out: number[] = [];
	for (let i = 0; i < values.length; i++) {
		let sum = 0;
		let weight = 0;
		for (let j = -radius * 2; j <= radius * 2; j++) {
			const v = values[i + j];
			if (v === undefined) {
				continue;
			}
			const w = Math.exp(-(j * j) / (2 * radius * radius));
			sum += v * w;
			weight += w;
		}
		out.push(weight ? sum / weight : 0);
	}
	return out;
}

/**
 * The year as a mountain range, one ridge per day: the taller the peak, the more you chatted that day. Your longest
 * streak is gold, a softer range behind follows your weeks, and the whole range is reflected in the lake.
 */
export function lakeYearScene(options: ILakeYearOptions): ILakeScene {
	const { daily, year } = options;
	const last = Math.min(options.last, daily.length - 1);
	const days = daily.length;
	const counted = daily.slice(0, last + 1);
	const max = Math.max(1, ...counted);
	const heights = daily.map((count, day) => day > last || !count ? 0 : 0.08 + 0.92 * Math.pow(count / max, 0.45));
	const back = smooth(heights, 7).map((h, day) => day > last ? 0.04 : 0.16 + 0.5 * h);
	/**
	 * Each day is a peak with slopes in proportion to its height, and the range is their outline, so busy days stand
	 * as mountains and quieter days rise between them. Kept for the last size and moment it was drawn at.
	 */
	let outline: Float32Array = new Float32Array(days);
	let outlineKey = '';
	const ranges = (frame: ILakeFrame, room: number, step: number, grow: (day: number) => number) => {
		const key = `${room}:${step}:${frame.reduced || frame.t > reveal + 900 ? 'settled' : frame.t}`;
		if (key === outlineKey) {
			return outline;
		}
		outlineKey = key;
		const out = new Float32Array(days);
		const reach = 0.42 * room / step;
		for (let i = 0; i <= last; i++) {
			const h = heights[i] * grow(i);
			if (h <= 0) {
				continue;
			}
			const span = Math.ceil(h * reach);
			for (let j = Math.max(0, i - span); j <= Math.min(days - 1, i + span); j++) {
				const v = h - Math.abs(j - i) / reach;
				if (v > out[j]) {
					out[j] = v;
				}
			}
		}
		return outline = out;
	};
	const streak = unwrappedLongestRun(counted);
	const inStreak = (day: number) => !!streak && day >= streak.start && day < streak.start + streak.length;
	const busiest = counted.reduce((best, count, day) => count > counted[best] ? day : best, 0);
	const monthLabels = Array.from({ length: 12 }, (_, month) => new Date(year, month, 1).toLocaleDateString(undefined, { month: 'narrow' }));
	const monthStarts = Array.from({ length: 12 }, (_, month) => Math.round((new Date(year, month, 1).getTime() - new Date(year, 0, 1).getTime()) / 86400000));
	const dateText = (day: number, options: Intl.DateTimeFormatOptions) => new Date(year, 0, 1 + day).toLocaleDateString(undefined, options);
	const dayText = (day: number) => {
		const text = localize('unwrapped.lake.day', "{0}: {1}", dateText(day, { weekday: 'short', month: 'short', day: 'numeric' }), options.describe(daily[day] ?? 0));
		return streak && inStreak(day)
			? localize('unwrapped.lake.streakDay', "{0}, day {1} of your {2}-day streak", text, day - streak.start + 1, streak.length)
			: text;
	};
	const reveal = 1900;
	/** Where things are, for the frame being drawn. */
	const geometry = (frame: ILakeFrame) => {
		const { grid } = frame;
		const step = grid.width / days;
		// On wide views the range rises behind the page's words, where the lake goes quiet, so it can be as tall as the
		// sky allows. Narrow views stack the words across the whole width, so the range stays below them.
		const top = grid.width < 720 ? frame.safeTop : grid.top + grid.cellHeight * 9;
		const room = Math.max(grid.cellHeight * 5, grid.horizonY - top);
		const grow = (day: number) => frame.reduced ? 1 : ease((frame.t - 200 - day / days * reveal) / 650);
		return {
			step,
			room,
			x: (day: number) => (day + 0.5) * step,
			dayAt: (x: number) => Math.floor(x / step),
			grow,
			outline: ranges(frame, room, step, grow),
		};
	};
	const hovered = (frame: ILakeFrame) => {
		const pointer = frame.pointer;
		if (!pointer || pointer.y >= frame.grid.horizonY || pointer.y < frame.safeTop - frame.grid.cellHeight * 2) {
			return undefined;
		}
		const day = geometry(frame).dayAt(pointer.x);
		return day >= 0 && day <= last ? day : undefined;
	};
	const ridge = (ctx: CanvasRenderingContext2D, frame: ILakeFrame, values: ArrayLike<number>, scale: number, from = 0, to = days - 1, grown = false) => {
		const g = geometry(frame);
		const horizon = frame.grid.horizonY;
		ctx.beginPath();
		ctx.moveTo(g.x(from) - g.step / 2, horizon);
		for (let day = from; day <= to; day++) {
			ctx.lineTo(g.x(day), horizon - values[day] * g.room * scale * (grown ? 1 : g.grow(day)));
		}
		ctx.lineTo(g.x(to) + g.step / 2, horizon);
		ctx.closePath();
	};
	return {
		settle: reveal + 1600,
		paint(ctx, frame) {
			const { grid, palette, t, reduced } = frame;
			const horizon = grid.horizonY;
			paintSky(ctx, frame, 0.6);
			const g = geometry(frame);
			// The softer range behind follows your weeks.
			ridge(ctx, frame, back, 1);
			const far = ctx.createLinearGradient(0, horizon - g.room * 0.6, 0, horizon);
			far.addColorStop(0, lakeInk(lakeMix(palette.purple, palette.brand, 0.3), palette.light ? 0.3 : 0.3));
			far.addColorStop(1, lakeInk(lakeMix(palette.purple, palette.brand, 0.6), palette.light ? 0.16 : 0.16));
			ctx.fillStyle = far;
			ctx.fill();
			// The range in front is your days.
			const outline = g.outline;
			ridge(ctx, frame, outline, 1, 0, days - 1, true);
			const near = ctx.createLinearGradient(0, horizon - g.room, 0, horizon);
			// Bright at the peaks, misty at the foot, so the range has depth instead of a wall of glyphs.
			near.addColorStop(0, lakeInk(lakeMix(palette.blue, palette.fg, palette.light ? 0.1 : 0.45), 1));
			near.addColorStop(0.4, lakeInk(palette.blue, 0.86));
			near.addColorStop(0.8, lakeInk(lakeMix(palette.brand, palette.purple, 0.3), 0.55));
			near.addColorStop(1, lakeInk(lakeMix(palette.brand, palette.purple, 0.45), 0.4));
			ctx.save();
			ctx.globalCompositeOperation = 'destination-out';
			ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
			ctx.fill();
			ctx.restore();
			ctx.fillStyle = near;
			ctx.fill();
			// Light comes from the left: slopes that face away from it are thinner, so the range has facets.
			ctx.save();
			ctx.globalCompositeOperation = 'destination-out';
			for (let day = 1; day < days; day++) {
				const fall = outline[day - 1] - outline[day];
				if (fall > 0) {
					const top = horizon - outline[day] * g.room;
					ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.4, 0.12 + fall * 4)})`;
					ctx.fillRect(g.x(day) - g.step / 2, top, g.step, horizon - top);
				}
			}
			ctx.restore();
			// The busiest days catch the light at their tips.
			ctx.save();
			ctx.globalCompositeOperation = 'source-atop';
			for (let day = 0; day <= last; day++) {
				if (heights[day] > 0.62 && outline[day] <= heights[day] + 1e-3) {
					const top = horizon - outline[day] * g.room;
					const cap = ctx.createLinearGradient(0, top, 0, top + g.room * 0.22);
					cap.addColorStop(0, lakeInk(palette.fg, 1));
					cap.addColorStop(1, lakeInk(palette.fg, 0));
					ctx.fillStyle = cap;
					ctx.fillRect(g.x(day) - g.step * 1.5, top - 2, g.step * 3, g.room * 0.22 + 2);
				}
			}
			ctx.restore();
			if (streak) {
				const lit = reduced ? 1 : ease((t - reveal - 250) / 700);
				if (lit > 0) {
					ridge(ctx, frame, outline, 1, streak.start, streak.start + streak.length - 1, true);
					ctx.save();
					ctx.globalCompositeOperation = 'destination-out';
					ctx.fillStyle = `rgba(0, 0, 0, ${0.9 * lit})`;
					ctx.fill();
					ctx.restore();
					const gold = ctx.createLinearGradient(0, horizon - g.room, 0, horizon);
					gold.addColorStop(0, lakeInk(palette.gold, lit));
					gold.addColorStop(1, lakeInk(palette.gold, 0.75 * lit));
					ctx.fillStyle = gold;
					ctx.fill();
				}
			}
			// Days still ahead are a dotted line on the shore.
			ctx.fillStyle = lakeInk(palette.muted, 0.5);
			for (let day = last + 1; day < days; day += 2) {
				ctx.fillRect(g.x(day) - g.step / 2, horizon - grid.cellHeight * 0.9, g.step, grid.cellHeight * 0.8);
			}
			const day = hovered(frame);
			if (day !== undefined) {
				const top = horizon - outline[day] * g.room;
				ctx.fillStyle = lakeInk(palette.fg, 1);
				ctx.fillRect(g.x(day) - Math.max(g.step, grid.cellWidth) / 2, top - grid.cellHeight, Math.max(g.step, grid.cellWidth), horizon - top + grid.cellHeight);
			}
		},
		overlay(overlay, frame) {
			const { grid, palette, t, reduced } = frame;
			paintStars(overlay, frame, 0.012);
			const g = geometry(frame);
			// The shore is the year's axis: a quiet line at the water's edge with the months on it.
			for (let c = 0; c < grid.cols; c++) {
				overlay.put(c, grid.horizon, '-', palette.muted, 0.32);
			}
			monthStarts.forEach((day, month) => {
				if (reduced || t > 200 + day / days * reveal) {
					overlay.put(Math.max(0, Math.floor((g.x(day) - grid.left) / grid.cellWidth)), grid.horizon, monthLabels[month], palette.fg, 0.85);
				}
			});
			const typed = (text: string, start: number) => reduced ? text : text.slice(0, Math.max(0, Math.floor((t - start) / 28)));
			const label = (day: number, text: string, color: LakeRgb, start: number, raise = 0) => {
				const top = grid.horizonY - g.outline[day] * g.room;
				const r = Math.floor((top - grid.top) / grid.cellHeight) - 2 - raise;
				// A label that would land behind the page's words is left to the hover readout.
				if (grid.width < 720 && grid.top + r * grid.cellHeight < frame.safeTop) {
					return;
				}
				const center = Math.floor((g.x(day) - grid.left) / grid.cellWidth);
				const c = Math.max(1, Math.min(grid.cols - text.length - 1, center - Math.floor(text.length / 2)));
				overlay.text(c - 1, Math.max(0, r), ` ${typed(text, start)} `, color, 1);
				if (reduced || t > start) {
					overlay.put(center, Math.max(1, r + 1), 'v', color, 0.9);
				}
			};
			if (counted[busiest]) {
				label(busiest, localize('unwrapped.lake.busiest', "{0} on {1}", formatUnwrappedNumber(counted[busiest]), dateText(busiest, { month: 'short', day: 'numeric' })), palette.fg, reveal + 900);
			}
			if (streak && streak.length > 1) {
				const middle = streak.start + Math.floor(streak.length / 2);
				let peak = middle;
				for (let day = streak.start; day < streak.start + streak.length; day++) {
					peak = heights[day] > heights[peak] ? day : peak;
				}
				// Close to the busiest day, the streak's label goes above that one's.
				const near = Math.abs(peak - busiest) <= 14;
				label(near ? busiest : peak, localize('unwrapped.lake.streak', "{0} days in a row", streak.length), palette.gold, reveal + 400, near ? 2 : 0);
			}
		},
		describe(frame): ILakeReadout | undefined {
			const day = hovered(frame);
			if (day === undefined) {
				return undefined;
			}
			const g = geometry(frame);
			return { text: dayText(day), x: g.x(day), y: frame.grid.horizonY - g.outline[day] * g.room - frame.grid.cellHeight * 1.5 };
		},
	};
}

/** The immersive story's pages. This first look has the opening and your year; the rest of the story follows. */
export function unwrappedLakePages(snapshot: IUnwrappedSnapshot, chapters: readonly IUnwrappedChapter[]): IUnwrappedLakePage[] {
	const year = snapshot.year;
	const pages: IUnwrappedLakePage[] = [];
	const openingTitle = localize('unwrapped.lake.opening.title', "Your {0}, reflected.", year);
	const openingCaption = localize('unwrapped.lake.opening.caption', "A look back at your year in VS Code, drawn from the history on this device.");
	pages.push({
		id: 'opening',
		eyebrow: localize('unwrapped.lake.opening.eyebrow', "Your year in VS Code"),
		title: openingTitle,
		caption: openingCaption,
		scene: lakeOpeningScene(year),
		text: lines(openingTitle, openingCaption),
	});
	const last = unwrappedLastDay(year, snapshot.asOf);
	const chapter = chapters.find(item => item.id === 'year') ?? chapters.find(item => item.id === 'editor');
	const editor = snapshot.editor;
	const daily = chapter?.id === 'year' ? snapshot.daily : editor?.daily;
	if (chapter && daily?.length) {
		const saves = chapter.id === 'editor';
		const note = saves
			? localize('unwrapped.lake.year.noteSaves', "Every peak is a day, and taller means more saves. Gold is your longest streak.")
			: localize('unwrapped.lake.year.note', "Every peak is a day, and taller means busier. Gold is your longest streak.");
		pages.push({
			id: 'year',
			eyebrow: chapter.label,
			title: chapter.title,
			value: chapter.value,
			amount: chapter.amount,
			format: chapter.format,
			caption: saves ? chapter.caption : localize('unwrapped.lake.year.caption', "chat turns across {0} sessions on {1} days", formatUnwrappedNumber(snapshot.sessions), formatUnwrappedNumber(snapshot.activeDays)),
			note,
			chapter,
			scene: lakeYearScene({
				daily, year, last,
				describe: count => saves
					? count === 1 ? localize('unwrapped.lake.save', "1 save") : localize('unwrapped.lake.saves', "{0} saves", formatUnwrappedNumber(count))
					: count === 1 ? localize('unwrapped.lake.turn', "1 chat turn") : localize('unwrapped.lake.turns', "{0} chat turns", formatUnwrappedNumber(count)),
			}),
			text: lines(unwrappedChapterText(chapter), note),
		});
	}
	return pages;
}
