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
	/** Where the page is set, like the caption on a postcard: the places VS Code is built. */
	readonly place?: string;
	readonly chapter?: IUnwrappedChapter;
	readonly scene: ILakeScene;
	/** Everything on the page as plain text, for screen readers and the Accessible View. */
	readonly text: string;
}

function hash(n: number): number {
	const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
	return x - Math.floor(x);
}

function sq(x: number): number {
	return x * x;
}

function ease(t: number): number {
	const k = Math.max(0, Math.min(1, t));
	return 1 - Math.pow(1 - k, 3);
}

function lines(...parts: (string | undefined)[]): string {
	return parts.filter(part => !!part).join('\n');
}

/**
 * The night sky over the lake: mostly empty dark, so the subject has room, with a faint Milky Way and a hint of light
 * on the horizon. Stars are added as exact glyphs by {@link paintStars}. Light themes get an airy, almost blank sky.
 */
function paintSky(ctx: CanvasRenderingContext2D, frame: ILakeFrame, glow = 1, glowX = frame.grid.width / 2, density = 1): void {
	const { grid, palette } = frame;
	const { width } = grid;
	const horizon = grid.horizonY;
	const light = palette.light;
	if (!light) {
		const cx = width * 0.6;
		const cy = horizon * 0.32;
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(-0.32);
		ctx.scale(1, 0.14);
		const band = ctx.createRadialGradient(0, 0, 0, 0, 0, width * 0.62);
		band.addColorStop(0, lakeInk(lakeMix(palette.purple, palette.fg, 0.4), 0.08 * density));
		band.addColorStop(0.6, lakeInk(lakeMix(palette.brand, palette.fg, 0.3), 0.03 * density));
		band.addColorStop(1, lakeInk(palette.brand, 0));
		ctx.fillStyle = band;
		ctx.fillRect(-width * 0.62, -width * 0.62, width * 1.24, width * 1.24);
		ctx.restore();
	}
	if (glow > 0) {
		// A thin line of light where the sky meets the water.
		const line = ctx.createLinearGradient(0, horizon - grid.cellHeight * 2.5, 0, horizon);
		line.addColorStop(0, lakeInk(palette.brand, 0));
		line.addColorStop(1, lakeInk(lakeMix(palette.brand, palette.fg, 0.3), (light ? 0.08 : 0.12) * glow));
		ctx.fillStyle = line;
		const reach = Math.min(width * 0.5, horizon * 3.2);
		ctx.fillRect(Math.max(0, glowX - reach), horizon - grid.cellHeight * 2.5, reach * 2, grid.cellHeight * 2.5);
	}
}

/** Far hills along the horizon, faint and fine, for distance. */
function paintHills(ctx: CanvasRenderingContext2D, frame: ILakeFrame, height = 1): void {
	const { grid, palette } = frame;
	const horizon = grid.horizonY;
	const ridge = (x: number) => {
		const u = x / Math.max(1, grid.width);
		return 6 * height * (1.4 + 1.6 * (0.5 + 0.5 * Math.sin(u * 9.1 + 1.3)) + 1.2 * (0.5 + 0.5 * Math.sin(u * 23.7 + 0.4)) + 0.8 * hash(Math.floor(x / 9)));
	};
	ctx.beginPath();
	ctx.moveTo(0, horizon);
	for (let x = 0; x <= grid.width + 4; x += 4) {
		ctx.lineTo(x, horizon - ridge(x));
	}
	ctx.lineTo(grid.width, horizon);
	ctx.closePath();
	const fill = ctx.createLinearGradient(0, horizon - 30 * height, 0, horizon);
	fill.addColorStop(0, lakeInk(lakeMix(palette.purple, palette.brand, 0.5), palette.light ? 0.16 : 0.2));
	fill.addColorStop(1, lakeInk(lakeMix(palette.purple, palette.brand, 0.5), palette.light ? 0.08 : 0.1));
	ctx.fillStyle = fill;
	ctx.fill();
}

interface IPine {
	readonly x: number;
	/** Where the trunk meets the ground, in CSS pixels. */
	readonly base: number;
	readonly height: number;
	readonly color: LakeRgb;
	/** How solid the tree is, from 0 to 1. */
	readonly ink: number;
	/** The side the light comes from: -1 for the left, 1 for the right. */
	readonly lit?: number;
	/** How wide the lowest boughs reach, as a share of the height. */
	readonly spread?: number;
	/** How far the tip leans, in CSS pixels, for a breeze. */
	readonly sway?: number;
}

/** The outline of a pine: a trunk and tiers of boughs that narrow toward the tip, leaning with the breeze. */
function pinePath(ctx: CanvasRenderingContext2D, tree: IPine): void {
	const { x, base, height } = tree;
	const tiers = Math.max(3, Math.min(9, Math.round(height / 20)));
	const half = Math.max(4, height * (tree.spread ?? 0.19));
	const trunk = Math.max(1.2, height * 0.03);
	const crown = height * 0.9;
	const sway = tree.sway ?? 0;
	const at = (px: number, py: number) => {
		const f = Math.max(0, (base - py) / height);
		ctx.lineTo(px + sway * f * f, py);
	};
	ctx.beginPath();
	ctx.moveTo(x - trunk, base);
	at(x - trunk, base - height * 0.1);
	for (let i = 0; i < tiers; i++) {
		const bottom = base - height * 0.1 - crown * 0.88 * (i / tiers);
		const width = half * (1 - 0.8 * i / tiers);
		at(x - width, bottom);
		at(x - width * 0.4, bottom - crown * 0.88 / tiers * 0.6);
	}
	at(x, base - height);
	for (let i = tiers - 1; i >= 0; i--) {
		const bottom = base - height * 0.1 - crown * 0.88 * (i / tiers);
		const width = half * (1 - 0.8 * i / tiers);
		at(x + width * 0.4, bottom - crown * 0.88 / tiers * 0.6);
		at(x + width, bottom);
	}
	at(x + trunk, base - height * 0.1);
	at(x + trunk, base);
	ctx.closePath();
}

/**
 * A pine with volume: whatever is behind it is cleared, its side facing the light is dense and its far side thin, and
 * its color runs from bright tips to a darker foot.
 */
function paintPine(ctx: CanvasRenderingContext2D, tree: IPine): void {
	pinePath(ctx, tree);
	ctx.save();
	ctx.globalCompositeOperation = 'destination-out';
	ctx.fillStyle = 'rgba(0, 0, 0, 1)';
	ctx.fill();
	ctx.restore();
	const lit = tree.lit ?? -1;
	const half = Math.max(4, tree.height * (tree.spread ?? 0.19));
	const shade = ctx.createLinearGradient(tree.x + half * lit, 0, tree.x - half * lit, 0);
	shade.addColorStop(0, lakeInk(tree.color, tree.ink));
	shade.addColorStop(0.55, lakeInk(tree.color, tree.ink * 0.7));
	shade.addColorStop(1, lakeInk(tree.color, tree.ink * 0.32));
	ctx.fillStyle = shade;
	ctx.fill();
	ctx.save();
	ctx.globalCompositeOperation = 'source-atop';
	const tint = ctx.createLinearGradient(0, tree.base - tree.height, 0, tree.base);
	tint.addColorStop(0, lakeInk(lakeMix(tree.color, [255, 255, 255], 0.35), 1));
	tint.addColorStop(1, lakeInk(lakeMix(tree.color, [0, 0, 0], 0.25), 1));
	ctx.fillStyle = tint;
	ctx.fill();
	ctx.restore();
}

/**
 * Evergreens on both shores of Lake Washington, the same in the mirage, while loading and on the first page, so they
 * never jump. Nearer trees stand taller and lower, the farther ones shorter, for depth.
 */
function paintShore(ctx: CanvasRenderingContext2D, frame: ILakeFrame): void {
	const { grid, palette } = frame;
	const base = grid.horizonY;
	const scale = Math.min(1.4, Math.max(0.6, grid.horizonY / 520));
	const trees: IPine[] = [];
	for (let i = 0; i < 26; i++) {
		const side = i % 2 === 0 ? 0 : 1;
		const n = Math.floor(i / 2);
		const reach = 0.016 * n + 0.008 * hash(i + 41);
		const x = grid.width * (side === 0 ? 0.01 + reach : 0.99 - reach);
		// Trees farther along the shore are farther away: shorter, paler and bluer.
		const distance = n / 12;
		const height = (80 + 120 * hash(i + 47)) * scale * (1 - 0.55 * distance);
		const color = lakeMix(lakeMix(palette.green, palette.blue, 0.4), lakeMix(palette.blue, palette.purple, 0.4), distance * 0.8);
		const sway = frame.reduced ? 0 : Math.sin(frame.clock * 0.7 + i * 1.3) * height * 0.012;
		trees.push({ x, base: base + 1 - distance * 3, height, color, ink: 0.92 - 0.4 * distance, lit: side === 0 ? 1 : -1, spread: 0.2, sway });
	}
	// Far trees first, so nearer ones stand in front of them.
	trees.sort((a, b) => a.ink - b.ink);
	for (const tree of trees) {
		paintPine(ctx, tree);
	}
}

/** Mount Rainier, seen across Lake Washington from Redmond: a broad volcano, snow on its upper slopes and glaciers down them. */
function paintRainier(ctx: CanvasRenderingContext2D, frame: ILakeFrame, cx: number, summit: number, half: number): void {
	const { grid, palette } = frame;
	const horizon = grid.horizonY;
	const height = horizon - summit;
	const top = (u: number) => {
		const a = Math.abs(u);
		// A wide, concave cone with a gently rounded summit and a lesser crown to the left.
		const cone = Math.pow(Math.max(0, 1 - a), 1.7);
		const crown = 0.05 * Math.exp(-sq((u + 0.16) / 0.06));
		return Math.min(1, cone * (1 - 0.025 * Math.sin(u * 23)) + crown);
	};
	const outline = () => {
		ctx.beginPath();
		ctx.moveTo(cx - half, horizon);
		for (let i = 0; i <= 120; i++) {
			const u = -1 + i / 60;
			ctx.lineTo(cx + u * half, horizon - height * top(u));
		}
		ctx.lineTo(cx + half, horizon);
		ctx.closePath();
	};
	outline();
	const rock = ctx.createLinearGradient(0, summit, 0, horizon);
	rock.addColorStop(0, lakeInk(lakeMix(palette.purple, palette.brand, 0.5), 0.32));
	rock.addColorStop(1, lakeInk(lakeMix(palette.purple, palette.brand, 0.6), 0.08));
	ctx.fillStyle = rock;
	ctx.fill();
	ctx.save();
	outline();
	ctx.clip();
	// Snow above a ragged snow line, lit from the moon on the right.
	ctx.beginPath();
	ctx.moveTo(cx - half, summit - 4);
	for (let i = 0; i <= 80; i++) {
		const u = -1 + i / 40;
		const line = summit + height * (0.46 + 0.07 * Math.sin(u * 17 + 0.7) + 0.05 * hash(Math.floor(i / 3) + 7));
		ctx.lineTo(cx + u * half, line);
	}
	ctx.lineTo(cx + half, summit - 4);
	ctx.closePath();
	const snow = ctx.createLinearGradient(cx - half * 0.5, 0, cx + half * 0.5, 0);
	snow.addColorStop(0, lakeInk(lakeMix(palette.fg, palette.brand, 0.35), palette.light ? 0.3 : 0.55));
	snow.addColorStop(1, lakeInk(lakeMix(palette.fg, palette.brand, 0.1), palette.light ? 0.45 : 0.85));
	ctx.fillStyle = snow;
	ctx.fill();
	// Glaciers run down from the summit as darker streaks.
	ctx.globalCompositeOperation = 'destination-out';
	for (let i = 0; i < 9; i++) {
		const u = -0.55 + i * 0.14 + 0.03 * hash(i + 3);
		ctx.beginPath();
		ctx.moveTo(cx + u * half * 0.12, summit + height * 0.08);
		ctx.lineTo(cx + u * half * 0.9 - half * 0.015, summit + height * 0.62);
		ctx.lineTo(cx + u * half * 0.9 + half * 0.015, summit + height * 0.62);
		ctx.closePath();
		ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
		ctx.fill();
	}
	ctx.restore();
}

/** A full moon, with a soft halo. Light themes get a pale sun instead. */
function paintMoon(ctx: CanvasRenderingContext2D, frame: ILakeFrame, x: number, y: number, radius: number, presence: number, haloSize = 3.4): void {
	const { palette } = frame;
	const color = palette.light ? palette.gold : lakeMix(palette.fg, palette.gold, 0.2);
	const halo = ctx.createRadialGradient(x, y, radius * 0.8, x, y, radius * haloSize);
	halo.addColorStop(0, lakeInk(color, 0.06 * presence));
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
		const radius = Math.max(frame.unit * 2, Math.min(grid.horizonY * 0.62, grid.width * 0.09));
		return { x: grid.width * 0.78, y: grid.horizonY - radius * 0.3, radius };
	}
	const radius = Math.max(frame.unit * 2, Math.min(grid.width * 0.032, grid.horizonY * 0.075));
	return { x: grid.width * 0.8, y: Math.max(64 + radius, grid.horizonY * 0.22), radius };
}

/** The moon's path of light across the water. */
function moonLight(frame: ILakeFrame, kind: 'window' | 'banner'): { x: number; radius: number; strength: number } {
	const { x, radius } = moonAt(frame, kind);
	return { x, radius: radius * 1.3, strength: kind === 'banner' ? 1 : 0.85 };
}

/**
 * The year as a solid, three dimensional form: extruded sides that fall back and thin out, a rim of light along the top
 * left edges, and a face shaded from bright to deep, so the glyphs that draw it give it volume. Drawn once per size and
 * theme, then placed each frame.
 */
function yearForm(text: string, size: number, frame: ILakeFrame, document: Document): { canvas: HTMLCanvasElement; width: number; height: number; pad: number } {
	const { palette } = frame;
	const canvas = document.createElement('canvas');
	const measure = canvas.getContext('2d')!;
	measure.font = `800 ${size}px ${frame.font}`;
	const metrics = measure.measureText(text);
	const width = metrics.width;
	const height = metrics.actualBoundingBoxAscent || size * 0.72;
	const depth = size * 0.09;
	const pad = Math.ceil(depth + size * 0.05);
	canvas.width = Math.ceil(width + pad * 2);
	canvas.height = Math.ceil(height + pad * 2);
	const ctx = canvas.getContext('2d')!;
	ctx.font = `800 ${size}px ${frame.font}`;
	ctx.textBaseline = 'alphabetic';
	const x = pad;
	const y = pad + height;
	const steps = Math.max(8, Math.round(depth / 1.5));
	const side = lakeMix(palette.purple, palette.brand, 0.35);
	for (let i = steps; i >= 1; i--) {
		const k = i / steps;
		ctx.fillStyle = lakeInk(lakeMix(side, palette.purple, k * 0.5), 0.6 - 0.34 * k);
		ctx.fillText(text, x + depth * 0.5 * k, y + depth * 0.75 * k);
	}
	ctx.fillStyle = lakeInk(palette.light ? palette.brand : lakeMix(palette.fg, palette.brand, 0.15), 1);
	ctx.fillText(text, x - size * 0.012, y - size * 0.014);
	const face = ctx.createLinearGradient(0, y - height, 0, y);
	face.addColorStop(0, lakeInk(lakeMix(palette.brand, palette.fg, palette.light ? 0.1 : 0.45), 1));
	face.addColorStop(0.5, lakeInk(lakeMix(palette.brand, palette.blue, 0.4), 0.96));
	face.addColorStop(1, lakeInk(lakeMix(palette.brand, palette.purple, 0.45), 0.9));
	ctx.fillStyle = face;
	ctx.fillText(text, x, y);
	// Volume: the face thins toward the bottom right, away from the light.
	const shade = ctx.createLinearGradient(x, y - height, x + width, y);
	shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
	shade.addColorStop(1, 'rgba(0, 0, 0, 0.32)');
	ctx.globalCompositeOperation = 'destination-out';
	ctx.fillStyle = shade;
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	return { canvas, width, height, pad };
}

/** The first page: the year as a solid form hanging over the lake, rising out of the water as the story opens. */
export function lakeOpeningScene(year: number): ILakeScene {
	const text = String(year);
	let form: ReturnType<typeof yearForm> | undefined;
	let formKey = '';
	return {
		settle: 2200,
		still: ['far'],
		light: frame => moonLight(frame, 'window'),
		paint(ctx, frame) {
			const { grid, palette, t, clock, reduced, unit } = frame;
			if (frame.layer === 'far') {
				paintSky(ctx, frame);
				const moon = moonAt(frame, 'window');
				paintMoon(ctx, frame, moon.x, moon.y, moon.radius, 1);
				paintRainier(ctx, frame, grid.width * 0.5, grid.horizonY - Math.min(grid.horizonY * 0.62, grid.horizonY - frame.safeTop + unit * 6), grid.width * 0.42);
				paintHills(ctx, frame, 0.9);
				return;
			}
			if (frame.layer === 'near') {
				paintShore(ctx, frame);
				return;
			}
			const room = Math.max(unit * 6, grid.horizonY - frame.safeTop - unit * 3);
			ctx.font = `800 100px ${frame.font}`;
			const measured = ctx.measureText(text);
			const capHeight = (measured.actualBoundingBoxAscent || 72) / 100;
			const size = Math.round(Math.min(grid.width * 0.6 / (measured.width / 100), room / capHeight / 1.1));
			const key = `${size}|${frame.font}|${palette.fg}|${palette.brand}|${palette.purple}|${palette.light}`;
			if (!form || key !== formKey) {
				formKey = key;
				form = yearForm(text, size, frame, ctx.canvas.ownerDocument);
			}
			const rise = reduced ? 1 : ease((t - 250) / 1700);
			// It floats, gently, so its reflection is always moving.
			const bob = reduced ? 0 : Math.sin(clock * 0.9) * size * 0.012;
			const baseline = grid.horizonY - unit * 3 + (1 - rise) * (form.height + unit * 4) + bob;
			const x = (grid.width - form.width) / 2;
			ctx.drawImage(form.canvas, x - form.pad, baseline - form.height - form.pad);
			if (!reduced && t > 2400) {
				// A soft light runs across the year now and then, changing its color but not its ink.
				const sweep = ((clock * 1000) % 7000) / 7000;
				const at = x - form.width * 0.3 + sweep * form.width * 1.9;
				const band = ctx.createLinearGradient(at - 80, 0, at + 80, 0);
				band.addColorStop(0, lakeInk(palette.fg, 0));
				band.addColorStop(0.5, lakeInk(palette.light ? palette.brand : palette.fg, 0.8));
				band.addColorStop(1, lakeInk(palette.fg, 0));
				ctx.save();
				ctx.globalCompositeOperation = 'source-atop';
				ctx.fillStyle = band;
				ctx.fillRect(at - 80, baseline - form.height - form.pad, 160, form.height + form.pad * 2);
				ctx.restore();
			}
		},
		overlay(overlay, frame) {
			if (frame.layer === 'far') {
				paintStars(overlay, frame, 0.01);
			}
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
		still: ['far'],
		light: frame => moonLight(frame, kind),
		paint(ctx, frame) {
			if (frame.layer === 'near') {
				if (kind === 'window') {
					paintShore(ctx, frame);
				}
				return;
			}
			if (frame.layer !== 'far') {
				return;
			}
			const moon = moonAt(frame, kind);
			// The small invitation is lit from under its moon, with a thicker haze, so it reads as a dense picture at its size.
			paintSky(ctx, frame, kind === 'banner' ? 1.5 : 1, kind === 'banner' ? moon.x : undefined, kind === 'banner' ? 1.8 : 1);
			paintMoon(ctx, frame, moon.x, moon.y, moon.radius, 1, kind === 'banner' ? 1.9 : 3.4);
			if (kind === 'window') {
				paintRainier(ctx, frame, frame.grid.width * 0.5, frame.grid.horizonY * 0.38, frame.grid.width * 0.42);
			}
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
			if (frame.layer === 'far') {
				paintStars(overlay, frame, kind === 'banner' ? 0.02 : 0.01);
			}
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

/**
 * The old town of Zurich on the shore of the lake: a row of houses, St. Peter's clock tower, the Fraumuenster's slender
 * spire and the Grossmuenster's twin towers, with lit windows. Whatever is behind them is cleared, so they stand in front.
 */
function paintZurich(ctx: CanvasRenderingContext2D, frame: ILakeFrame, x0: number, scale: number): void {
	const { grid, palette } = frame;
	const base = grid.horizonY + 1;
	const stone = lakeMix(palette.purple, palette.fg, palette.light ? 0.1 : 0.3);
	const lights: { x: number; y: number }[] = [];
	// Outlines with a faint fill, so the buildings read as drawn lines in front of the mountains.
	const shape = (draw: () => void, ink = 0.62) => {
		ctx.beginPath();
		draw();
		ctx.save();
		ctx.globalCompositeOperation = 'destination-out';
		ctx.fillStyle = 'rgba(0, 0, 0, 1)';
		ctx.fill();
		ctx.restore();
		// Lit from the moon on the right: each facade is solid, brighter toward its lit side.
		ctx.fillStyle = lakeInk(stone, ink);
		ctx.fill();
		ctx.lineWidth = 1.6;
		ctx.lineJoin = 'round';
		ctx.strokeStyle = lakeInk(lakeMix(stone, palette.fg, 0.3), 1);
		ctx.stroke();

	};
	const house = (x: number, w: number, h: number) => {
		shape(() => {
			ctx.moveTo(x, base);
			ctx.lineTo(x, base - h);
			ctx.lineTo(x + w / 2, base - h - w * 0.55);
			ctx.lineTo(x + w, base - h);
			ctx.lineTo(x + w, base);
			ctx.closePath();
		}, 0.5);
		for (let row = 0; row < Math.floor(h / 9); row++) {
			if (hash(x * 7 + row) > 0.45) {
				lights.push({ x: x + w * (0.3 + 0.4 * hash(x + row * 3)), y: base - 6 - row * 9 });
			}
		}
	};
	const tower = (x: number, w: number, h: number, cap: 'spire' | 'dome' | 'clock') => {
		shape(() => {
			ctx.moveTo(x, base);
			ctx.lineTo(x, base - h);
			if (cap === 'dome') {
				ctx.lineTo(x + w * 0.1, base - h - w * 0.35);
				ctx.quadraticCurveTo(x + w / 2, base - h - w * 1.1, x + w * 0.9, base - h - w * 0.35);
				ctx.lineTo(x + w, base - h);
			} else {
				ctx.lineTo(x + w / 2, base - h - w * (cap === 'spire' ? 4.2 : 2.6));
				ctx.lineTo(x + w, base - h);
			}
			ctx.lineTo(x + w, base);
			ctx.closePath();
		}, 0.68);
		if (cap === 'clock') {
			// St. Peter's clock face, the largest in Europe, catches the light.
			ctx.beginPath();
			ctx.arc(x + w / 2, base - h * 0.78, w * 0.32, 0, Math.PI * 2);
			ctx.fillStyle = lakeInk(palette.gold, 0.95);
			ctx.fill();
		}
		lights.push({ x: x + w / 2, y: base - h * 0.45 });
	};
	const s = scale;
	const houses = [[0, 16, 26], [17, 20, 34], [38, 14, 24], [96, 18, 30], [134, 22, 36], [170, 16, 28], [244, 20, 32], [266, 14, 22]] as const;
	for (const [dx, w, h] of houses) {
		house(x0 + dx * s, w * s, h * s);
	}
	tower(x0 + 56 * s, 18 * s, 74 * s, 'clock');
	tower(x0 + 116 * s, 12 * s, 96 * s, 'spire');
	tower(x0 + 190 * s, 18 * s, 92 * s, 'dome');
	tower(x0 + 216 * s, 18 * s, 92 * s, 'dome');
	for (const light of lights) {
		ctx.fillStyle = lakeInk(palette.gold, 0.9);
		ctx.fillRect(light.x - 1.5 * s, light.y - 2 * s, 3 * s, 3.5 * s);
	}
}

/**
 * The year as the Alps across Lake Zurich, one peak per week: the taller the peak, the more you chatted that week.
 * The busiest weeks rise above the snow line, your longest streak glows gold like the Alps at sunset, a paler range
 * behind follows your months, and the old town stands on the shore. All of it is reflected in the lake.
 */
export function lakeYearScene(options: ILakeYearOptions): ILakeScene {
	const { daily, year } = options;
	const last = Math.min(options.last, daily.length - 1);
	const counted = daily.slice(0, last + 1);
	const weeks = Math.ceil(daily.length / 7);
	const totals = Array.from({ length: weeks }, (_, week) => counted.slice(week * 7, week * 7 + 7).reduce((sum, count) => sum + count, 0));
	const max = Math.max(1, ...totals);
	const heights = totals.map((total, week) => week * 7 > last ? 0 : total ? 0.12 + 0.88 * Math.pow(total / max, 0.6) : 0.05);
	const streak = unwrappedLongestRun(counted);
	const inStreak = (week: number) => !!streak && week * 7 < streak.start + streak.length && week * 7 + 7 > streak.start;
	const busiest = totals.reduce((best, total, week) => total > totals[best] ? week : best, 0);
	const dateText = (day: number, format: Intl.DateTimeFormatOptions) => new Date(year, 0, 1 + day).toLocaleDateString(undefined, format);
	const weekText = (week: number) => {
		const start = week * 7;
		const end = Math.min(start + 6, last);
		const text = localize('unwrapped.lake.week', "{0} to {1}: {2}", dateText(start, { month: 'short', day: 'numeric' }), dateText(end, { month: 'short', day: 'numeric' }), options.describe(totals[week]));
		return streak && inStreak(week) ? localize('unwrapped.lake.streakWeek', "{0}, part of your {1}-day streak", text, streak.length) : text;
	};
	const reveal = 1800;
	let outline = new Float32Array(weeks);
	let outlineKey = '';
	const geometry = (frame: ILakeFrame) => {
		const { grid } = frame;
		// On wide views the range stands to the right of the old town and the page's words; narrow views give it the
		// whole width below the words. Its peaks are never taller than the water is deep, so their reflection fits.
		const wide = grid.width >= 720;
		const x0 = wide ? grid.width * 0.25 : grid.width * 0.02;
		const x1 = grid.width * 0.985;
		const step = (x1 - x0) / weeks;
		const top = wide ? frame.unit * 11 : frame.safeTop;
		const room = Math.max(frame.unit * 6, Math.min(grid.horizonY - top, (grid.height - grid.horizonY) * 0.94));
		const grow = (week: number) => frame.reduced ? 1 : ease((frame.t - 150 - week / weeks * reveal) / 700);
		// Each week is a peak with slopes in proportion to its height; the range is their outline.
		const key = `${room}:${step}:${frame.reduced || frame.t > reveal + 900 ? 'settled' : frame.t}`;
		if (key !== outlineKey) {
			outlineKey = key;
			const out = new Float32Array(weeks);
			const reach = 0.45 * room / step;
			for (let i = 0; i < weeks; i++) {
				const h = heights[i] * grow(i);
				const span = Math.ceil(h * reach) + 1;
				for (let j = Math.max(0, i - span); j <= Math.min(weeks - 1, i + span); j++) {
					out[j] = Math.max(out[j], h - Math.abs(j - i) / reach);
				}
			}
			outline = out;
		}
		return { step, room, outline, x0, x1, x: (week: number) => x0 + (week + 0.5) * step, grow };
	};
	const hovered = (frame: ILakeFrame) => {
		const pointer = frame.pointer;
		if (!pointer || pointer.y >= frame.grid.horizonY || pointer.y < frame.safeTop - frame.grid.cellHeight * 2) {
			return undefined;
		}
		const g = geometry(frame);
		const week = Math.floor((pointer.x - g.x0) / g.step);
		return week >= 0 && week < weeks && week * 7 <= last ? week : undefined;
	};
	const range = (ctx: CanvasRenderingContext2D, frame: ILakeFrame, values: ArrayLike<number>, scale: number, from = 0, to = weeks - 1) => {
		const g = geometry(frame);
		const horizon = frame.grid.horizonY;
		ctx.beginPath();
		ctx.moveTo(g.x(from) - g.step / 2, horizon);
		for (let week = from; week <= to; week++) {
			ctx.lineTo(g.x(week), horizon - values[week] * g.room * scale);
		}
		ctx.lineTo(g.x(to) + g.step / 2, horizon);
		ctx.closePath();
	};
	return {
		settle: reveal + 1500,
		still: ['near'],
		paint(ctx, frame) {
			const { grid, palette, t, reduced } = frame;
			const horizon = grid.horizonY;
			const g = geometry(frame);
			if (frame.layer === 'far') {
				paintSky(ctx, frame, 0.3);
				// The far Alps, across the whole width in the finest glyphs: snowy tops above dim rock.
				ctx.beginPath();
				ctx.moveTo(0, horizon);
				for (let x = 0; x <= grid.width + 6; x += 6) {
					const u = x / grid.width;
					const h = 0.42 + 0.22 * Math.sin(u * 11.3 + 0.6) + 0.16 * Math.sin(u * 27.1 + 2.1) + 0.1 * hash(Math.floor(x / 18));
					ctx.lineTo(x, horizon - g.room * 0.78 * h * g.grow(Math.floor(u * weeks)));
				}
				ctx.lineTo(grid.width, horizon);
				ctx.closePath();
				const far = ctx.createLinearGradient(0, horizon - g.room * 0.8, 0, horizon);
				far.addColorStop(0, lakeInk(lakeMix(palette.fg, palette.brand, 0.35), palette.light ? 0.45 : 0.62));
				far.addColorStop(0.3, lakeInk(lakeMix(palette.fg, palette.purple, 0.5), 0.42));
				far.addColorStop(0.55, lakeInk(lakeMix(palette.purple, palette.brand, 0.4), 0.26));
				far.addColorStop(1, lakeInk(lakeMix(palette.purple, palette.brand, 0.6), 0.12));
				ctx.fillStyle = far;
				ctx.fill();
				return;
			}
			if (frame.layer === 'near') {
				// The old town on the left shore, up close, below the page's words.
				if (grid.width >= 720) {
					paintZurich(ctx, frame, grid.width * 0.03, Math.min(1.25, Math.max(0.6, (g.x0 - grid.width * 0.05) / 290)));
				}
				return;
			}
			// The Alps of your weeks: rock that darkens toward the foot, clearing what is behind it.
			range(ctx, frame, g.outline, 1);
			ctx.save();
			ctx.globalCompositeOperation = 'destination-out';
			ctx.fillStyle = 'rgba(0, 0, 0, 1)';
			ctx.fill();
			ctx.restore();
			const rock = ctx.createLinearGradient(0, horizon - g.room, 0, horizon);
			// Solid rock, bluer and dimmer toward the foot, so the range has weight down to the water.
			rock.addColorStop(0, lakeInk(lakeMix(palette.blue, palette.fg, 0.2), 0.8));
			rock.addColorStop(0.5, lakeInk(lakeMix(palette.blue, palette.purple, 0.35), 0.62));
			rock.addColorStop(1, lakeInk(lakeMix(palette.brand, palette.purple, 0.5), 0.46));
			ctx.fillStyle = rock;
			ctx.fill();
			// Light from the west: slopes facing away from it are thinner.
			ctx.save();
			ctx.globalCompositeOperation = 'destination-out';
			for (let week = 1; week < weeks; week++) {
				const fall = g.outline[week - 1] - g.outline[week];
				if (fall > 0) {
					const top = horizon - g.outline[week] * g.room;
					ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.42, 0.12 + fall * 3)})`;
					ctx.fillRect(g.x(week) - g.step / 2, top, g.step, horizon - top);
				}
			}
			ctx.restore();
			// Snow above the snow line, so the busiest weeks wear white.
			ctx.save();
			range(ctx, frame, g.outline, 1);
			ctx.clip();
			const snowLine = horizon - g.room * 0.55;
			ctx.beginPath();
			ctx.moveTo(0, snowLine);
			for (let x = 0; x <= grid.width; x += 6) {
				ctx.lineTo(x, snowLine + 6 * Math.sin(x * 0.05) + 5 * hash(Math.floor(x / 6) + 11));
			}
			ctx.lineTo(grid.width, horizon - g.room - 20);
			ctx.lineTo(0, horizon - g.room - 20);
			ctx.closePath();
			const snow = ctx.createLinearGradient(0, horizon - g.room, 0, snowLine);
			snow.addColorStop(0, lakeInk(lakeMix(palette.fg, palette.brand, 0.1), palette.light ? 0.45 : 0.95));
			snow.addColorStop(1, lakeInk(lakeMix(palette.fg, palette.brand, 0.35), palette.light ? 0.25 : 0.55));
			ctx.fillStyle = snow;
			ctx.fill();
			// The streak glows gold, like alpenglow at sunset.
			const lit = reduced ? 1 : ease((t - reveal - 200) / 800);
			if (streak && lit > 0) {
				const from = Math.floor(streak.start / 7);
				const to = Math.min(weeks - 1, Math.floor((streak.start + streak.length - 1) / 7));
				const x0 = g.x(from) - g.step * 0.5;
				const x1 = g.x(to) + g.step * 0.5;
				ctx.globalCompositeOperation = 'source-atop';
				const glow = ctx.createLinearGradient(0, horizon - g.room, 0, horizon);
				glow.addColorStop(0, lakeInk(palette.gold, lit));
				glow.addColorStop(1, lakeInk(lakeMix(palette.gold, palette.orange, 0.5), lit * 0.8));
				ctx.fillStyle = glow;
				ctx.fillRect(x0, horizon - g.room - 20, x1 - x0, g.room + 20);
			}
			const focus = hovered(frame);
			if (focus !== undefined) {
				ctx.globalCompositeOperation = 'source-atop';
				ctx.fillStyle = lakeInk(palette.fg, 1);
				ctx.fillRect(g.x(focus) - g.step / 2, horizon - g.room - 20, g.step, g.room + 20);
			}
			ctx.restore();
		},
		overlay(overlay, frame) {
			const { grid, palette, t, reduced } = frame;
			if (frame.layer === 'far') {
				paintStars(overlay, frame, 0.005);
				return;
			}
			if (frame.layer !== 'main') {
				return;
			}
			const g = geometry(frame);
			const typed = (text: string, start: number) => reduced ? text : text.slice(0, Math.max(0, Math.floor((t - start) / 28)));
			const label = (week: number, text: string, color: LakeRgb, start: number, raise = 0) => {
				const top = grid.horizonY - g.outline[week] * g.room;
				const r = Math.floor((top - grid.top) / grid.cellHeight) - 2 - raise;
				// A label that would land behind the page's words is left to the hover readout.
				if (grid.width < 720 && grid.top + r * grid.cellHeight < frame.safeTop) {
					return;
				}
				const center = Math.floor((g.x(week) - grid.left) / grid.cellWidth);
				const c = Math.max(1, Math.min(grid.cols - text.length - 1, center - Math.floor(text.length / 2)));
				overlay.text(c - 1, Math.max(0, r), ` ${typed(text, start)} `, color, 1);
				if (reduced || t > start) {
					overlay.put(center, Math.max(1, r + 1), 'v', color, 0.9);
				}
			};
			if (totals[busiest]) {
				label(busiest, localize('unwrapped.lake.busiestWeek', "{0} the week of {1}", formatUnwrappedNumber(totals[busiest]), dateText(busiest * 7, { month: 'short', day: 'numeric' })), palette.fg, reveal + 900);
			}
			if (streak && streak.length > 1) {
				let peak = Math.floor(streak.start / 7);
				for (let week = peak; week * 7 < streak.start + streak.length; week++) {
					peak = heights[week] > heights[peak] ? week : peak;
				}
				// Close to the busiest week, the streak's label goes above that one's.
				const near = Math.abs(peak - busiest) <= 2;
				label(near ? busiest : peak, localize('unwrapped.lake.streak', "{0} days in a row", streak.length), palette.gold, reveal + 400, near ? 2 : 0);
			}
			// The months along the waterline, under the range.
			const months = Array.from({ length: 12 }, (_, month) => ({ day: Math.round((new Date(year, month, 1).getTime() - new Date(year, 0, 1).getTime()) / 86400000), label: new Date(year, month, 1).toLocaleDateString(undefined, { month: 'narrow' }) }));
			for (const { day, label: text } of months) {
				const c = Math.floor((g.x0 + day / 7 * g.step - grid.left) / grid.cellWidth);
				overlay.put(c, grid.horizon, text, palette.muted, 0.9);
			}
		},
		describe(frame): ILakeReadout | undefined {
			const week = hovered(frame);
			if (week === undefined) {
				return undefined;
			}
			const g = geometry(frame);
			return { text: weekText(week), x: g.x(week), y: frame.grid.horizonY - g.outline[week] * g.room - frame.grid.cellHeight * 1.5 };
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
		place: localize('unwrapped.lake.redmond', "Lake Washington, Redmond"),
		scene: lakeOpeningScene(year),
		text: lines(openingTitle, openingCaption, localize('unwrapped.lake.placeText', "Set on {0}.", localize('unwrapped.lake.redmond', "Lake Washington, Redmond"))),
	});
	const last = unwrappedLastDay(year, snapshot.asOf);
	const chapter = chapters.find(item => item.id === 'year') ?? chapters.find(item => item.id === 'editor');
	const editor = snapshot.editor;
	const daily = chapter?.id === 'year' ? snapshot.daily : editor?.daily;
	if (chapter && daily?.length) {
		const saves = chapter.id === 'editor';
		const note = saves
			? localize('unwrapped.lake.year.noteSaves', "Every peak is a week, and taller means more saves. Gold is your longest streak.")
			: localize('unwrapped.lake.year.note', "Every peak is a week, and taller means busier. Gold is your longest streak.");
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
			place: localize('unwrapped.lake.zurich', "Lake Zurich, Zurich"),
			scene: lakeYearScene({
				daily, year, last,
				describe: count => saves
					? count === 1 ? localize('unwrapped.lake.save', "1 save") : localize('unwrapped.lake.saves', "{0} saves", formatUnwrappedNumber(count))
					: count === 1 ? localize('unwrapped.lake.turn', "1 chat turn") : localize('unwrapped.lake.turns', "{0} chat turns", formatUnwrappedNumber(count)),
			}),
			text: lines(unwrappedChapterText(chapter), note, localize('unwrapped.lake.placeText', "Set on {0}.", localize('unwrapped.lake.zurich', "Lake Zurich, Zurich"))),
		});
	}
	return pages;
}
