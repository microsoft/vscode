/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Color } from '../../../../base/common/color.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow, descriptionForeground, editorBackground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { ColorScheme, isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';

export type PondRgb = readonly [number, number, number];

export function pondMix(a: PondRgb, b: PondRgb, t: number): PondRgb {
	return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

export function pondCss(color: PondRgb, alpha = 1): string {
	return alpha >= 1 ? `rgb(${color[0]}, ${color[1]}, ${color[2]})` : `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha.toFixed(3)})`;
}

/** The pond's colors, from the theme. The card is a shade off the editor, as the story card always was. */
export interface IPondPalette {
	readonly bg: PondRgb;
	readonly fg: PondRgb;
	readonly desc: PondRgb;
	readonly blue: PondRgb;
	readonly green: PondRgb;
	readonly yellow: PondRgb;
	readonly orange: PondRgb;
	readonly red: PondRgb;
	readonly purple: PondRgb;
	/** The warm accent: yellow in dark themes and orange in light ones, where yellow reads as olive. */
	readonly warm: PondRgb;
	/** The edge of anything warm. */
	readonly rim: PondRgb;
	readonly light: boolean;
	readonly highContrast: boolean;
}

export function pondPalette(theme: IColorTheme): IPondPalette {
	const light = theme.type === ColorScheme.LIGHT || theme.type === ColorScheme.HIGH_CONTRAST_LIGHT;
	const highContrast = isHighContrast(theme.type);
	const read = (id: string, fallback: string, over?: PondRgb): PondRgb => {
		const { r, g, b, a } = (theme.getColor(id) ?? Color.fromHex(fallback)).rgba;
		return over && a < 1 ? pondMix(over, [r, g, b], a) : [r, g, b];
	};
	const editor = read(editorBackground, light ? '#ffffff' : '#1f1f1f');
	const bg = highContrast ? editor : light ? pondMix(editor, [0, 0, 0], 0.02) : pondMix(editor, [255, 255, 255], 0.04);
	const fg = read(foreground, light ? '#3b3b3b' : '#cccccc', bg);
	const orange = read(chartsOrange, '#d18616', bg);
	const yellow = read(chartsYellow, '#cca700', bg);
	return {
		bg,
		fg,
		desc: read(descriptionForeground, light ? '#717171' : '#9d9d9d', bg),
		blue: read(chartsBlue, '#3794ff', bg),
		green: read(chartsGreen, '#89d185', bg),
		yellow,
		orange,
		red: read(chartsRed, '#f14c4c', bg),
		purple: read(chartsPurple, '#b180d7', bg),
		warm: light ? orange : yellow,
		rim: light ? pondMix(orange, bg, 0.35) : orange,
		light,
		highContrast,
	};
}

/**
 * The few tones everything is drawn in. Pixels and glyphs share them, so the water can reflect whatever the sky holds
 * in the same colors, a little dimmer.
 */
export const PondTone = {
	none: 0,
	/** Ambient water and the farthest stars. */
	faint: 1,
	dim: 2,
	mid: 3,
	bright: 4,
	blue: 5,
	green: 6,
	yellow: 7,
	orange: 8,
	red: 9,
	purple: 10,
	warm: 11,
	rim: 12,
	/** The glow around anything warm. */
	haze: 13,
	/** The far shore, barely there. */
	shore: 14,
} as const;

const toneCount = 15;

function toneColors(palette: IPondPalette): PondRgb[] {
	const { bg, fg, desc, highContrast } = palette;
	return [
		bg,
		highContrast ? desc : pondMix(bg, desc, palette.light ? 0.4 : 0.38),
		highContrast ? desc : pondMix(bg, desc, palette.light ? 0.66 : 0.64),
		highContrast ? fg : pondMix(desc, fg, 0.45),
		fg,
		palette.blue,
		palette.green,
		palette.yellow,
		palette.orange,
		palette.red,
		palette.purple,
		palette.warm,
		palette.rim,
		pondMix(bg, palette.rim, palette.light ? 0.5 : 0.45),
		highContrast ? desc : pondMix(bg, desc, palette.light ? 0.2 : 0.17),
	];
}

const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** The threshold of a 4x4 ordered dither for a pixel, as the image generation surface uses. */
export function pondBayer(col: number, row: number): number {
	return (bayer[(row & 3) * 4 + (col & 3)] + 0.5) / 16;
}

/** A stable pseudo-random number in [0, 1) for a cell and a seed, from chatImageTextures.ts. */
export function pondHash(x: number, y: number, seed = 0): number {
	let value = Math.imul(x + 1, 0x27d4eb2d) ^ Math.imul(y + 1, 0x165667b1) ^ Math.imul(seed + 1, 0x9e3779b1);
	value = Math.imul(value ^ (value >>> 15), 0x85ebca6b);
	value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
	return ((value ^ (value >>> 16)) >>> 0) / 0x100000000;
}

export function pondClamp(value: number, min = 0, max = 1): number {
	return Math.min(max, Math.max(min, value));
}

export function pondSmooth(edge0: number, edge1: number, value: number): number {
	const t = pondClamp((value - edge0) / (edge1 - edge0));
	return t * t * (3 - 2 * t);
}

export function pondEaseOut(value: number): number {
	return 1 - Math.pow(1 - pondClamp(value), 3);
}

export const TAU = Math.PI * 2;

/**
 * Square pixels at a fixed size, a whole number of device pixels each so every one stays crisp. Scenes paint their
 * subject here with ordered dither; the water reads it back to reflect it.
 */
export class PondPixels {
	cols = 0;
	rows = 0;
	/** The size of a pixel in CSS pixels. */
	size = 4;
	/** The size of a pixel in device pixels. */
	device = 1;
	tones = new Uint8Array(0);

	/** Sizes the pixels to `pixel` percent of the width each, rounded to whole device pixels. */
	resize(width: number, height: number, scale: number, unit: number, pixel = 1.15): void {
		this.device = Math.max(1, Math.round(pixel * unit * scale));
		this.size = this.device / scale;
		this.cols = Math.ceil(width / this.size);
		this.rows = Math.ceil(height / this.size);
		this.tones = new Uint8Array(this.cols * this.rows);
	}

	clear(): void {
		this.tones.fill(0);
	}

	put(col: number, row: number, tone: number): void {
		if (col >= 0 && row >= 0 && col < this.cols && row < this.rows) {
			this.tones[row * this.cols + col] = tone;
		}
	}

	/** Paints a pixel when its level beats the dither threshold, so levels read as density. */
	dither(col: number, row: number, level: number, tone: number): boolean {
		if (level > pondBayer(col, row)) {
			this.put(col, row, tone);
			return true;
		}
		return false;
	}

	at(col: number, row: number): number {
		return col >= 0 && row >= 0 && col < this.cols && row < this.rows ? this.tones[row * this.cols + col] : 0;
	}

	/** The tone at a point in CSS pixels. */
	sample(x: number, y: number): number {
		return this.at(Math.floor(x / this.size), Math.floor(y / this.size));
	}

	col(x: number): number {
		return Math.floor(x / this.size);
	}

	row(y: number): number {
		return Math.floor(y / this.size);
	}

	/** The center of a pixel in CSS pixels. */
	x(col: number): number {
		return (col + 0.5) * this.size;
	}

	y(row: number): number {
		return (row + 0.5) * this.size;
	}

	/**
	 * A dithered disk. `level` gets the distance from the center, from 0 to 1, and returns how dense the pixel is,
	 * plus the tone to paint it.
	 */
	disk(x: number, y: number, radius: number, paint: (distance: number, col: number, row: number) => number): void {
		const c0 = this.col(x - radius) - 1;
		const c1 = this.col(x + radius) + 1;
		const r0 = this.row(y - radius) - 1;
		const r1 = this.row(y + radius) + 1;
		for (let row = r0; row <= r1; row++) {
			for (let col = c0; col <= c1; col++) {
				const d = Math.hypot(this.x(col) - x, this.y(row) - y) / radius;
				if (d <= 1) {
					const tone = paint(d, col, row);
					if (tone) {
						this.put(col, row, tone);
					}
				}
			}
		}
	}
}

interface IGlyphCell {
	readonly x: number;
	readonly y: number;
}

/** Glyphs rendered once into an atlas and copied cell by cell, as the image generation surface does. */
class PondGlyphs {
	private readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D;
	private cells = new Map<string, IGlyphCell>();
	private x = 0;
	private y = 0;
	private rowHeight = 0;
	private colors: string[] = [];
	private font = EDITOR_FONT_DEFAULTS.fontFamily;

	constructor(document: Document) {
		this.canvas = document.createElement('canvas');
		this.canvas.width = 2048;
		this.canvas.height = 2048;
		this.ctx = this.canvas.getContext('2d')!;
	}

	reset(colors: readonly PondRgb[], background: PondRgb, font: string): void {
		this.colors = [];
		for (const color of colors) {
			this.colors.push(pondCss(color), pondCss(pondMix(background, color, 0.55)));
		}
		this.font = font;
		this.clear();
	}

	private clear(): void {
		this.cells.clear();
		this.x = 0;
		this.y = 0;
		this.rowHeight = 0;
		this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
	}

	private cell(char: string, size: number, color: number, weight: number): IGlyphCell {
		const key = `${char}\u0001${size}\u0001${color}\u0001${weight}`;
		let cell = this.cells.get(key);
		if (cell) {
			return cell;
		}
		if (this.x + size > this.canvas.width) {
			this.x = 0;
			this.y += this.rowHeight;
			this.rowHeight = 0;
		}
		if (this.y + size > this.canvas.height) {
			this.clear();
		}
		cell = { x: this.x, y: this.y };
		const ctx = this.ctx;
		ctx.save();
		ctx.beginPath();
		ctx.rect(cell.x, cell.y, size, size);
		ctx.clip();
		ctx.font = `${weight} ${Math.max(1, Math.round(size * 0.92))}px ${this.font}`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillStyle = this.colors[color] ?? '#888';
		ctx.fillText(char, cell.x + size / 2, cell.y + size / 2 + size * 0.04);
		ctx.restore();
		this.x += size;
		this.rowHeight = Math.max(this.rowHeight, size);
		this.cells.set(key, cell);
		return cell;
	}

	/** Draws a glyph centered on a point, in device pixels. */
	draw(target: CanvasRenderingContext2D, char: string, size: number, tone: number, dim: boolean, x: number, y: number, weight = 400): void {
		const cell = this.cell(char, size, tone * 2 + (dim ? 1 : 0), weight);
		target.drawImage(this.canvas, cell.x, cell.y, size, size, Math.round(x - size / 2), Math.round(y - size / 2), size, size);
	}
}

export interface IPondRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

interface IRipple {
	readonly x: number;
	readonly y: number;
	readonly born: number;
	readonly strength: number;
	readonly tone: number;
}

interface ILight {
	readonly x: number;
	readonly from: number;
	readonly reach: number;
	readonly core: number;
	readonly rim: number;
	readonly strength: number;
}

interface IWaterRow {
	readonly y: number;
	readonly size: number;
	readonly index: number;
	readonly depth: number;
}

export type PondShore = 'redmond' | 'zurich' | 'none';

/** Where a page's words leave room for its picture. Scenes draw their subject inside {@link IPondFrame.art}. */
export interface IPondLayout {
	/** The open sky the subject can fill. */
	readonly art: IPondRect;
	/** Where things that stand on the water go, such as a sun, and how far either side of it they can reach. */
	readonly anchorX: number;
	readonly anchorSpan: number;
	/** Where some of the words are, so a picture can work around them or with them, such as `value`. */
	readonly anchors: ReadonlyMap<string, IPondRect>;
	/** Where words on the water begin, so things in the water stay above them. */
	readonly waterBottom: number;
	/** How high things standing on the water at {@link anchorX} can reach before they meet words. */
	readonly ceiling: number;
	/** The name of the layout, for scenes that compose differently in it. */
	readonly name: string;
}

export interface IPondReadout {
	readonly text: string;
	readonly x: number;
	readonly y: number;
}

/** One frame of a page: where things are, the clock, and what scenes draw with. All positions are in CSS pixels. */
export interface IPondFrame {
	readonly width: number;
	readonly height: number;
	/** Where the water starts. */
	readonly horizon: number;
	/** Where the open sky starts, below the words. */
	readonly top: number;
	/** Where the open sky ends: the horizon, or the top of words that stand on it. */
	readonly bottom: number;
	readonly layout: IPondLayout;
	/** One percent of the width, the unit the recipes are drawn in. */
	readonly u: number;
	/** Seconds since the page arrived. Stills and reduced motion fix it at the scene's settled moment. */
	readonly t: number;
	/** Seconds on the pond's clock, for calm motion that loops. */
	readonly time: number;
	readonly reduced: boolean;
	readonly palette: IPondPalette;
	readonly pixels: PondPixels;
	readonly pointer: { readonly x: number; readonly y: number } | undefined;
	/** The canvas, in device pixels. Scale CSS pixels by {@link scale}. */
	readonly ctx: CanvasRenderingContext2D;
	readonly scale: number;
	/** Draws a glyph centered on a point. Dim glyphs are the reflected version of a tone. */
	glyph(char: string, x: number, y: number, size: number, tone: number, dim?: boolean, weight?: number): void;
	/** A small square, for stars and sparks finer than a pixel. */
	dot(x: number, y: number, size: number, tone: number, alpha?: number): void;
	/** A light the water reflects as a shimmering column below it, like the sun or the moon, from `from` down. */
	light(x: number, reach: number, core: number, rim?: number, strength?: number, from?: number): void;
	/** Something the water should reflect that is not drawn as a pixel, such as a glyph. */
	mark(x: number, y: number, tone: number): void;
	/** Keeps the water's own glyphs off a point, for something drawn in the water after it. */
	cover(x: number, y: number): void;
	/** A line of text in the interface font. */
	label(text: string, x: number, y: number, size: number, tone: number, align?: CanvasTextAlign, weight?: number): void;
	/** Twinkling stars across the sky, kept off the words. */
	stars(count: number, seed: number, top?: number, bottom?: number): void;
	/** Whether a point is behind words or controls, so texture can stay off it. */
	quiet(x: number, y: number, margin?: number): boolean;
}

/** A page's picture: a subject in the sky or on the water, and the water reflecting it. */
export interface IPondScene {
	/** Where the water starts, as a share of the height. */
	readonly horizon?: number;
	/** How far up the water reaches to reflect: 1 mirrors the sky, more takes in more of it. */
	readonly stretch?: number;
	/** The size of the scene's pixels, in percent of the width. */
	readonly pixel?: number;
	/** The color of the light low in the sky: warm for a sun or lanterns, cool for a moon. */
	readonly mood?: 'warm' | 'cool';
	/** The far shore along the horizon. */
	readonly shore?: PondShore;
	/** Seconds after arriving when the page has settled. Reduced motion and stills draw this moment. */
	readonly settle: number;
	/** Paints the sky, and anything standing in the water, before the water is drawn. */
	paint(frame: IPondFrame): void;
	/** Draws over the water, such as fish under the surface or the lines of a chart. */
	paintFront?(frame: IPondFrame): void;
	/** Says what is under the pointer. */
	describe?(frame: IPondFrame, x: number, y: number): IPondReadout | undefined;
	/** A tap the scene answers itself, such as a firework. Returns whether it did. */
	tap?(x: number, y: number, time: number): boolean;
}

interface IPondPage {
	readonly scene: IPondScene;
	readonly pixels: PondPixels;
	readonly mirror: PondPixels;
	readonly cover: PondPixels;
	/** The page's words, so the water can reflect them. */
	readonly words: PondPixels;
	/** Where the page's words are, kept with the page so it keeps its look while the next one ripples in. */
	layout: IPondLayout | undefined;
	calm: readonly IPondRect[];
	safeTop: number;
	readonly born: number;
	readonly lights: ILight[];
}

interface IWipe {
	readonly old: IPondPage;
	readonly x: number;
	readonly y: number;
	readonly start: number;
	readonly duration: number;
}

/**
 * The far shore, barely lighter than the sky: the evergreens around Lake Washington with Mount Rainier far behind,
 * or the Alps beyond Lake Zurich. It sits on the horizon, so the water reflects it too.
 */
function paintShore(frame: IPondFrame, shore: PondShore): void {
	if (shore === 'none') {
		return;
	}
	const { pixels, horizon, u, width } = frame;
	const bottom = pixels.row(horizon) - 1;
	for (let col = 0; col < pixels.cols; col++) {
		const x = pixels.x(col);
		let land: number;
		let peak = 0;
		if (shore === 'redmond') {
			land = (1.6 + 0.9 * Math.sin(x / (16 * u) + 1.3) + 0.5 * Math.sin(x / (6.5 * u))) * u;
			const slot = Math.floor(x / (2.3 * u));
			if (pondHash(slot, 3, 41) > 0.42) {
				const center = (slot + 0.5) * 2.3 * u;
				const tall = (1.8 + 3.2 * pondHash(slot, 4, 41)) * u;
				land = Math.max(land, land + tall * (1 - Math.abs(x - center) / (1.15 * u)));
			}
			const mountain = width * 0.74;
			peak = Math.max(0, 13 * u - Math.abs(x - mountain) * 0.55 - Math.abs(Math.sin(x / (3.1 * u))) * 0.8 * u);
		} else {
			const ridge = Math.abs(Math.sin(x / (9 * u) + 0.4)) * 4.6 + Math.abs(Math.sin(x / (4.1 * u) + 2.1)) * 2.4 + Math.abs(Math.sin(x / (1.7 * u))) * 0.7;
			peak = (2.4 + ridge) * u;
			land = (1.2 + 0.4 * Math.sin(x / (5 * u))) * u;
		}
		const top = horizon - Math.max(land, peak);
		for (let row = pixels.row(top); row <= bottom; row++) {
			if (frame.quiet(x, pixels.y(row), 2)) {
				continue;
			}
			const above = horizon - pixels.y(row);
			const snow = peak > land && above > land && above > peak - (shore === 'zurich' ? 1.8 : 3.2) * u;
			if (snow ? pondBayer(col, row) < 0.6 : above <= land || pondBayer(col, row) < 0.72) {
				pixels.put(col, row, snow ? PondTone.faint : PondTone.shore);
			}
		}
	}
}

/** Whether a point is behind words or controls, so texture can stay off it. */
function isCalm(rects: readonly IPondRect[], x: number, y: number, margin: number): boolean {
	for (const rect of rects) {
		if (x >= rect.x - margin && x <= rect.x + rect.width + margin && y >= rect.y - margin && y <= rect.y + rect.height + margin) {
			return true;
		}
	}
	return false;
}

/** How fast a page turn spreads, in CSS pixels per second. */
export const pondWipeSpeed = 1100;
const loop = 12;
const rippleLife = 2.4;
const defaultHorizon = 0.64;

/**
 * Reflections drawn the way the favorite recipes were: a dark field, one subject in dithered pixels or a few glyphs,
 * and the water below in rows of sparse glyphs that grow toward you and reflect whatever is above them. Pages turn
 * with a ripple. Motion is calm and loops; with reduced motion every page is a still of its settled moment.
 */
export class UnwrappedPond extends Disposable {
	readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D;
	private readonly glyphs: PondGlyphs;
	private readonly pixelCanvas: HTMLCanvasElement;
	private readonly pixelCtx: CanvasRenderingContext2D;
	private image: ImageData | undefined;
	private packed = new Uint32Array(toneCount);
	private tones: PondRgb[] = [];
	private readonly frameHandle = this._register(new MutableDisposable());
	private page: IPondPage | undefined;
	private wipe: IWipe | undefined;
	private ripples: IRipple[] = [];
	private rows = new Map<number, IWaterRow[]>();
	private horizonCap = 1;
	private disposed = false;
	private visible = true;
	private started: number;
	private hiddenAt = -1;
	private font = EDITOR_FONT_DEFAULTS.fontFamily;
	private uiFont = 'system-ui, sans-serif';
	private sizes: readonly number[] = [8, 11, 14];
	width = 0;
	height = 0;
	/** Device pixels per CSS pixel: the screen's ratio times any scale the card is shown at. */
	scale = 1;
	palette: IPondPalette | undefined;
	pointer: { x: number; y: number } | undefined;
	/** Draws over everything, such as a stone in flight. */
	overlay: ((frame: IPondFrame) => void) | undefined;
	onWillDraw: (() => void) | undefined;
	onDidDraw: ((frame: IPondFrame) => void) | undefined;

	constructor(host: HTMLElement, private readonly reduced: () => boolean) {
		super();
		const targetWindow = DOM.getWindow(host);
		this.canvas = DOM.append(host, DOM.$<HTMLCanvasElement>('canvas.unwrapped-pond-canvas', { 'aria-hidden': 'true' }));
		this.ctx = this.canvas.getContext('2d')!;
		this.glyphs = new PondGlyphs(targetWindow.document);
		this.pixelCanvas = targetWindow.document.createElement('canvas');
		this.pixelCtx = this.pixelCanvas.getContext('2d')!;
		this.started = targetWindow.performance.now();
	}

	static isSupported(targetWindow: Window): boolean {
		try {
			return !!targetWindow.document.createElement('canvas').getContext('2d');
		} catch {
			return false;
		}
	}

	/** Seconds on the pond's clock, which stops while the pond is hidden. */
	now(): number {
		const targetWindow = DOM.getWindow(this.canvas);
		return ((this.hiddenAt >= 0 ? this.hiddenAt : targetWindow.performance.now()) - this.started) / 1000;
	}

	get horizonY(): number {
		return this.horizonOf(this.page?.scene);
	}

	private horizonOf(scene: IPondScene | undefined): number {
		return Math.round(this.height * Math.min(scene?.horizon ?? defaultHorizon, this.horizonCap));
	}

	/** Raises the horizon on every page to at most this share of the height, to leave more water for words. */
	setHorizonCap(share: number | undefined): void {
		this.horizonCap = share ?? 1;
		this.requestDraw();
	}

	setPalette(palette: IPondPalette): void {
		this.palette = palette;
		this.tones = toneColors(palette);
		const view = new DataView(new ArrayBuffer(4));
		this.packed = new Uint32Array(toneCount);
		this.tones.forEach((color, index) => {
			if (index) {
				view.setUint8(0, color[0]);
				view.setUint8(1, color[1]);
				view.setUint8(2, color[2]);
				view.setUint8(3, 255);
				this.packed[index] = view.getUint32(0, true);
			}
		});
		this.glyphs.reset(this.tones, palette.bg, this.font);
		this.requestDraw();
	}

	/** The fonts for glyphs and for labels. */
	setFont(font: string, uiFont?: string): void {
		if (uiFont) {
			this.uiFont = uiFont;
		}
		if (font && font !== this.font) {
			this.font = font;
			if (this.palette) {
				this.glyphs.reset(this.tones, this.palette.bg, font);
			}
		}
	}

	/** Sizes the pond in CSS pixels, drawn at `scale` device pixels each. */
	layout(width: number, height: number, scale: number): void {
		width = Math.max(1, Math.round(width));
		height = Math.max(1, Math.round(height));
		if (width === this.width && height === this.height && Math.abs(scale - this.scale) < 0.001) {
			return;
		}
		this.width = width;
		this.height = height;
		this.scale = scale;
		this.canvas.width = Math.max(1, Math.round(width * scale));
		this.canvas.height = Math.max(1, Math.round(height * scale));
		this.canvas.style.width = `${width}px`;
		this.canvas.style.height = `${height}px`;
		const u = width / 100;
		this.sizes = [0, 1, 2].map(level => Math.max(4, Math.round((1.6 + 2.6 * (level + 0.5) / 3) * u * scale)));
		this.rows.clear();
		for (const page of [this.page, this.wipe?.old]) {
			if (page) {
				this.sizePixels(page);
			}
		}
		this.image = undefined;
		if (this.palette) {
			this.glyphs.reset(this.tones, this.palette.bg, this.font);
		}
		this.requestDraw();
	}

	private sizePixels(page: IPondPage): void {
		const u = this.width / 100;
		page.pixels.resize(this.width, this.height, this.scale, u, page.scene.pixel);
		page.mirror.resize(this.width, this.height, this.scale, u);
		page.cover.resize(this.width, this.height, this.scale, u);
		page.words.resize(this.width, this.height, this.scale, u, 0.4);
	}

	/** Keeps texture off these areas, such as the words and the note from the team. */
	setCalm(rects: readonly IPondRect[]): void {
		if (this.page) {
			this.page.calm = rects;
		}
	}

	/** Where the words end, so subjects stay in the open sky below them. */
	setSafeTop(y: number): void {
		if (this.page) {
			this.page.safeTop = y;
		}
	}

	/** Where the words are, and the room they leave for the picture. */
	setLayout(layout: IPondLayout | undefined): void {
		if (this.page) {
			this.page.layout = layout;
		}
		this.requestDraw();
	}

	/**
	 * The words the water reflects, drawn into a canvas the size of the pond: red for the brightest words and green
	 * for quieter ones. Only what stands near the horizon shows up in the water.
	 */
	setWords(source: HTMLCanvasElement | undefined): void {
		const page = this.page;
		if (!page) {
			return;
		}
		const words = page.words;
		words.clear();
		if (source && words.cols && words.rows) {
			const data = source.getContext('2d')?.getImageData(0, 0, source.width, source.height).data;
			if (data) {
				const sx = source.width / this.width;
				const sy = source.height / this.height;
				for (let row = 0; row < words.rows; row++) {
					const y = Math.min(source.height - 1, Math.floor(words.y(row) * sy));
					for (let col = 0; col < words.cols; col++) {
						const x = Math.min(source.width - 1, Math.floor(words.x(col) * sx));
						const i = (y * source.width + x) * 4;
						if (data[i + 3] > 110) {
							words.put(col, row, data[i] > data[i + 1] ? PondTone.bright : PondTone.mid);
						}
					}
				}
			}
		}
		this.requestDraw();
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) {
			return;
		}
		this.visible = visible;
		const now = DOM.getWindow(this.canvas).performance.now();
		if (visible) {
			if (this.hiddenAt >= 0) {
				this.started += now - this.hiddenAt;
			}
			this.hiddenAt = -1;
			this.requestDraw();
		} else {
			this.hiddenAt = now;
			this.frameHandle.clear();
		}
	}

	/**
	 * Shows a scene. From a point, the new page spreads out from it as a ripple over the old one; the returned
	 * duration, in milliseconds, is how long that takes, so the words can arrive with it.
	 */
	show(scene: IPondScene, from?: { x: number; y: number }): number {
		const time = this.now();
		const page: IPondPage = { scene, pixels: new PondPixels(), mirror: new PondPixels(), cover: new PondPixels(), words: new PondPixels(), layout: undefined, calm: [], safeTop: 0, born: time, lights: [] };
		this.sizePixels(page);
		const old = this.page;
		this.page = page;
		this.wipe = undefined;
		let duration = 0;
		if (old && from && !this.reduced() && this.width) {
			const reach = Math.max(
				Math.hypot(from.x, from.y), Math.hypot(this.width - from.x, from.y),
				Math.hypot(from.x, this.height - from.y), Math.hypot(this.width - from.x, this.height - from.y));
			duration = reach / pondWipeSpeed * 1000;
			this.wipe = { old, x: from.x, y: from.y, start: time, duration: duration / 1000 };
		}
		this.requestDraw();
		return duration;
	}

	/** Drops a ripple on the water. */
	ripple(x: number, y: number, strength = 1, tone: number = PondTone.mid): void {
		if (this.reduced() || y < this.horizonY) {
			return;
		}
		this.ripples.push({ x, y, born: this.now(), strength, tone });
		if (this.ripples.length > 24) {
			this.ripples.shift();
		}
		this.requestDraw();
	}

	override dispose(): void {
		this.disposed = true;
		super.dispose();
	}

	requestDraw(): void {
		if (this.disposed || !this.visible || this.frameHandle.value || !this.width) {
			return;
		}
		this.frameHandle.value = DOM.scheduleAtNextAnimationFrame(DOM.getWindow(this.canvas), () => {
			this.frameHandle.clear();
			this.draw();
			if (!this.reduced() && this.visible) {
				this.requestDraw();
			}
		});
	}

	/** Draws one frame now. */
	draw(): void {
		const palette = this.palette;
		const page = this.page;
		if (!palette || !page || !this.width) {
			return;
		}
		this.onWillDraw?.();
		const ctx = this.ctx;
		const time = this.now();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalAlpha = 1;
		this.ripples = this.ripples.filter(ripple => time - ripple.born < rippleLife);
		const wipe = this.wipe;
		let frame: IPondFrame;
		if (wipe) {
			const progress = (time - wipe.start) / wipe.duration;
			if (progress >= 1 || this.reduced()) {
				this.wipe = undefined;
				frame = this.drawPage(page, time);
			} else {
				this.drawPage(wipe.old, time);
				const radius = progress * wipe.duration * pondWipeSpeed;
				ctx.save();
				ctx.beginPath();
				ctx.arc(wipe.x * this.scale, wipe.y * this.scale, radius * this.scale, 0, TAU);
				ctx.clip();
				frame = this.drawPage(page, time);
				ctx.restore();
				this.drawWipeFront(wipe, radius, progress);
			}
		} else {
			frame = this.drawPage(page, time);
		}
		this.overlay?.(frame);
		this.onDidDraw?.(frame);
	}

	private drawPage(page: IPondPage, time: number): IPondFrame {
		const reduced = this.reduced();
		const frame = this.frame(page, reduced ? page.scene.settle : time - page.born, reduced ? page.scene.settle : time, reduced);
		page.pixels.clear();
		page.mirror.clear();
		page.cover.clear();
		page.lights.length = 0;
		this.paintSky(page.scene, frame);
		paintShore(frame, page.scene.shore ?? 'none');
		page.scene.paint(frame);
		this.blit(page.pixels);
		this.drawWater(page, frame, reduced);
		page.scene.paintFront?.(frame);
		return frame;
	}

	private frame(page: IPondPage, t: number, time: number, reduced: boolean): IPondFrame {
		const scale = this.scale;
		const ctx = this.ctx;
		const glyphs = this.glyphs;
		const width = this.width;
		const height = this.height;
		const horizon = this.horizonOf(page.scene);
		const palette = this.palette!;
		const quiet = (x: number, y: number, margin = 0) => isCalm(page.calm, x, y, margin);
		const top = Math.min(horizon - height * 0.2, Math.max(page.safeTop, height * 0.16));
		const layout: IPondLayout = page.layout ?? {
			art: { x: 0, y: top, width, height: horizon - top - 4 },
			anchorX: width / 2,
			anchorSpan: width / 2 - 12,
			anchors: new Map(),
			waterBottom: height,
			ceiling: top,
			name: 'today',
		};
		return {
			width, height, horizon, u: width / 100, t, time, reduced, palette, scale, ctx,
			top: layout.art.y,
			bottom: layout.art.y + layout.art.height,
			layout,
			pixels: page.pixels,
			pointer: this.pointer,
			glyph: (char, x, y, size, tone, dim = false, weight = 400) => glyphs.draw(ctx, char, Math.max(3, Math.round(size * scale)), tone, dim, x * scale, y * scale, weight),
			dot: (x, y, size, tone, alpha = 1) => {
				const s = Math.max(1, Math.round(size * scale));
				ctx.globalAlpha = alpha;
				ctx.fillStyle = pondCss(this.tones[tone] ?? palette.fg);
				ctx.fillRect(Math.round(x * scale - s / 2), Math.round(y * scale - s / 2), s, s);
				ctx.globalAlpha = 1;
			},
			light: (x, reach, core, rim = core, strength = 1, from = horizon) => page.lights.push({ x, from, reach, core, rim, strength }),
			mark: (x, y, tone) => page.mirror.put(page.mirror.col(x), page.mirror.row(y), tone),
			cover: (x, y) => page.cover.put(page.cover.col(x), page.cover.row(y), 1),
			label: (text, x, y, size, tone, align = 'left', weight = 400) => {
				ctx.font = `${weight} ${Math.round(size * scale)}px ${this.uiFont}`;
				ctx.textAlign = align;
				ctx.textBaseline = 'middle';
				ctx.fillStyle = pondCss(this.tones[tone] ?? palette.fg);
				ctx.fillText(text, Math.round(x * scale), Math.round(y * scale));
			},
			stars: (count, seed, top = height * 0.06, bottom = horizon - height * 0.04) => {
				const color = pondCss(palette.light ? palette.desc : palette.fg);
				ctx.fillStyle = color;
				for (let n = 0; n < count; n++) {
					const x = pondHash(n, 1, seed) * width;
					const y = top + pondHash(n, 2, seed) * (bottom - top);
					if (quiet(x, y, 6)) {
						continue;
					}
					const s0 = pondHash(n, 3, seed);
					const p = (time / loop * 3 + s0) % 1;
					const glow = reduced ? 0 : p < 0.3 ? Math.sin(Math.PI * p / 0.3) : 0;
					if (s0 > 0.35 || glow > 0.2) {
						const s = Math.max(1, Math.round((0.28 + 0.32 * glow) * width / 100 * scale));
						ctx.globalAlpha = (palette.light ? 0.5 : 0.55) * (0.45 + 0.55 * glow + 0.25 * (1 - s0));
						ctx.fillRect(Math.round(x * scale), Math.round(y * scale), s, s);
					}
				}
				ctx.globalAlpha = 1;
			},
			quiet,
		};
	}


	/**
	 * The sky and the water behind everything: a little lighter toward the horizon, in the color of the page's light,
	 * so the field is a dusk rather than a flat black. High contrast themes keep a plain background.
	 */
	private paintSky(scene: IPondScene, frame: IPondFrame): void {
		const { palette, ctx, scale } = frame;
		const w = this.canvas.width;
		const h = this.canvas.height;
		if (palette.highContrast) {
			ctx.fillStyle = pondCss(palette.bg);
			ctx.fillRect(0, 0, w, h);
			return;
		}
		const light = palette.light;
		const mood = scene.mood === 'warm' ? palette.rim : scene.mood === 'cool' ? palette.blue : palette.desc;
		const bg = palette.bg;
		const horizon = Math.round(frame.horizon * scale);
		const sky = ctx.createLinearGradient(0, 0, 0, horizon);
		sky.addColorStop(0, pondCss(pondMix(bg, light ? palette.blue : [0, 0, 0], light ? 0.035 : 0.18)));
		sky.addColorStop(0.5, pondCss(pondMix(bg, palette.blue, light ? 0.02 : 0.035)));
		sky.addColorStop(0.86, pondCss(pondMix(bg, mood, light ? 0.06 : 0.09)));
		sky.addColorStop(1, pondCss(pondMix(bg, mood, light ? 0.11 : 0.17)));
		ctx.fillStyle = sky;
		ctx.fillRect(0, 0, w, horizon);
		const water = ctx.createLinearGradient(0, horizon, 0, h);
		water.addColorStop(0, pondCss(pondMix(bg, mood, light ? 0.07 : 0.1)));
		water.addColorStop(0.35, pondCss(pondMix(bg, palette.blue, light ? 0.03 : 0.04)));
		water.addColorStop(1, pondCss(pondMix(bg, light ? palette.blue : [0, 0, 0], light ? 0.05 : 0.2)));
		ctx.fillStyle = water;
		ctx.fillRect(0, horizon, w, h - horizon);
	}

	/** Copies the scene's pixels onto the canvas, each one square. */
	private blit(pixels: PondPixels): void {
		const { cols, rows, tones } = pixels;
		if (!cols || !rows) {
			return;
		}
		let image = this.image;
		if (!image || image.width !== cols || image.height !== rows) {
			this.pixelCanvas.width = cols;
			this.pixelCanvas.height = rows;
			image = this.image = this.pixelCtx.createImageData(cols, rows);
		}
		const out = new Uint32Array(image.data.buffer);
		const packed = this.packed;
		let any = false;
		for (let i = 0; i < tones.length; i++) {
			const tone = tones[i];
			out[i] = tone ? packed[tone] : 0;
			any ||= tone !== 0;
		}
		if (!any) {
			return;
		}
		this.pixelCtx.putImageData(image, 0, 0);
		const ctx = this.ctx;
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(this.pixelCanvas, 0, 0, cols * pixels.device, rows * pixels.device);
		ctx.imageSmoothingEnabled = true;
	}

	private waterRows(horizon: number): IWaterRow[] {
		let rows = this.rows.get(horizon);
		if (rows) {
			return rows;
		}
		rows = [];
		const u = this.width / 100;
		const height = this.height;
		let y = horizon + 1.1 * u;
		let index = 0;
		while (y < height + 2 * u) {
			const depth = (y - horizon) / Math.max(1, height - horizon);
			const size = (1.6 + 2.6 * depth) * u;
			rows.push({ y, size, index, depth });
			y += size * (0.82 + 0.25 * depth);
			index++;
		}
		this.rows.set(horizon, rows);
		return rows;
	}

	/** How strongly the ripples lift the water at a point, and in which tone. */
	private rippleAt(x: number, y: number, time: number, horizon: number): { energy: number; tone: number } {
		let energy = 0;
		let tone: number = PondTone.mid;
		for (const ripple of this.ripples) {
			const age = time - ripple.born;
			const depth = pondClamp((y - horizon) / Math.max(1, this.height - horizon));
			const squash = 0.3 + 0.35 * depth;
			const radius = age * (46 + 34 * ripple.strength) * (0.5 + 0.7 * depth);
			const d = Math.hypot(x - ripple.x, (y - ripple.y) / squash);
			const band = 5 + 9 * depth;
			const fade = Math.pow(1 - age / rippleLife, 2) * ripple.strength;
			const e = Math.exp(-Math.pow((d - radius) / band, 2)) * fade;
			if (e > energy) {
				energy = e;
				tone = ripple.tone;
			}
		}
		return { energy, tone };
	}

	/**
	 * The water: rows of sparse glyphs in perspective, bigger as they come closer. Each slot reflects the sky above it,
	 * with a little sway; lights glitter in a column below them, and ripples lift and brighten the glyphs they pass.
	 */
	private drawWater(page: IPondPage, frame: IPondFrame, reduced: boolean): void {
		const { ctx, glyphs, scale, sizes } = this;
		const { horizon, width, time } = frame;
		const stretch = page.scene.stretch ?? 1;
		const phase = time / loop * TAU;
		const pixels = page.pixels;
		const mirror = page.mirror;
		const words = page.words;
		const lights = page.lights;
		const sway = reduced ? 0 : 1;
		const hasRipples = this.ripples.length > 0 && !reduced;
		for (const row of this.waterRows(horizon)) {
			const level = Math.min(2, Math.floor(row.depth * 3));
			const size = sizes[level];
			const step = row.size * 0.95;
			const drift = Math.sin(phase + row.index * 0.9) * row.size * 0.6;
			const count = Math.ceil(width / step) + 2;
			const mirrorY = horizon - (row.y - horizon) * stretch;
			const shimmer = 0.85 + 0.15 * Math.sin(phase * 2 + row.index * 1.7);
			for (let n = -1; n < count; n++) {
				const cx = n * step + drift + step / 2;
				if (cx < -step || cx > width + step || isCalm(page.calm, cx, row.y, 2)) {
					continue;
				}
				if (pixels.sample(cx, row.y) || page.cover.sample(cx, row.y)) {
					continue;
				}
				const seed = pondHash(n, row.index, 7);
				const gap = (seed + time / loop * 2) % 1;
				let glyph = '';
				let tone = 0;
				let dim = false;
				for (const light of lights) {
					if (row.y < light.from) {
						continue;
					}
					const reach = light.reach * (0.95 - 0.35 * row.depth) * shimmer * light.strength;
					const distance = Math.abs(cx - light.x);
					if (distance < reach * (0.55 + 0.45 * pondHash(n, row.index, 9))) {
						glyph = gap < 0.18 ? '' : seed > 0.5 ? '-' : '=';
						tone = distance < reach * 0.35 ? light.core : light.rim;
						dim = seed < 0.3 && distance >= reach * 0.35;
						break;
					}
				}
				if (!tone && mirrorY > 0) {
					const wave = sway * Math.sin(phase * 2 + row.index * 1.3 + n * 0.45) * row.size * 0.7;
					const word = words.sample(cx + wave * 0.35, mirrorY);
					const sampled = word || pixels.sample(cx + wave, mirrorY) || mirror.sample(cx + wave, mirrorY);
					if (word) {
						// Words on the waterline reflect densely, so their shape carries into the water.
						glyph = gap < 0.05 ? '' : seed > 0.35 ? '=' : '-';
						tone = word;
						dim = seed < 0.22 || row.depth > 0.25;
					} else if (sampled) {
						glyph = gap < 0.14 ? '' : seed > 0.62 ? '=' : seed > 0.2 ? '-' : '\u00b7';
						tone = sampled;
						dim = seed < 0.5;
					}
				}
				let lift = 0;
				if (hasRipples) {
					const ripple = this.rippleAt(cx, row.y, time, horizon);
					if (ripple.energy > 0.08) {
						lift = ripple.energy;
						if (!tone || tone <= PondTone.mid) {
							glyph = ripple.energy > 0.45 ? '~' : '-';
							tone = ripple.energy > 0.5 ? ripple.tone : PondTone.dim;
							dim = false;
						}
					}
				}
				if (!tone) {
					if (seed < 0.38 || gap < 0.12) {
						continue;
					}
					glyph = seed > 0.8 ? '~' : seed > 0.55 ? '-' : '\u00b7';
					tone = row.depth > 0.5 && seed > 0.9 ? PondTone.dim : PondTone.faint;
				}
				if (!glyph) {
					continue;
				}
				glyphs.draw(ctx, glyph, size, tone, dim, cx * scale, (row.y - lift * row.size * 0.4) * scale);
			}
		}
		if (hasRipples) {
			this.drawRippleRings(frame);
		}
	}

	/** The rings themselves, dotted out in perspective so they read even where the water is sparse. */
	private drawRippleRings(frame: IPondFrame): void {
		const { horizon, time, width, height } = frame;
		for (const ripple of this.ripples) {
			const age = time - ripple.born;
			const fade = Math.pow(1 - age / rippleLife, 2) * ripple.strength;
			if (fade < 0.06) {
				continue;
			}
			const depth = pondClamp((ripple.y - horizon) / Math.max(1, height - horizon));
			const radius = age * (46 + 34 * ripple.strength) * (0.5 + 0.7 * depth);
			const squash = 0.3 + 0.35 * depth;
			const glyphSize = (1.6 + 2.6 * depth) * width / 100;
			const count = Math.max(8, Math.round(TAU * radius / (glyphSize * 1.3)));
			for (let i = 0; i < count; i++) {
				if (pondHash(i, Math.round(ripple.born * 100), 3) < 0.25) {
					continue;
				}
				const angle = i / count * TAU;
				const x = ripple.x + Math.cos(angle) * radius;
				const y = ripple.y + Math.sin(angle) * radius * squash;
				if (y < horizon + 2 || x < 0 || x > width || y > height || frame.quiet(x, y, 2)) {
					continue;
				}
				frame.glyph(fade > 0.5 ? '~' : '-', x, y, glyphSize * (0.75 + 0.5 * pondClamp((y - horizon) / Math.max(1, height - horizon))), fade > 0.45 ? ripple.tone : PondTone.dim);
			}
		}
	}

	/** The edge of a page turn: a ring of glyphs, faint dots in the sky and waves on the water. */
	private drawWipeFront(wipe: IWipe, radius: number, progress: number): void {
		const frame = this.frame(this.page!, 0, this.now(), false);
		const { horizon, width, height, u } = frame;
		const fade = 1 - progress * 0.6;
		const count = Math.max(12, Math.round(TAU * radius / (2.6 * u)));
		for (let i = 0; i < count; i++) {
			if (pondHash(i, 11, Math.round(wipe.start * 10)) < 0.3) {
				continue;
			}
			const angle = i / count * TAU;
			const x = wipe.x + Math.cos(angle) * radius;
			const y = wipe.y + Math.sin(angle) * radius;
			if (x < 0 || y < 0 || x > width || y > height) {
				continue;
			}
			const water = y > horizon;
			const depth = water ? (y - horizon) / Math.max(1, height - horizon) : 0;
			frame.glyph(water ? '~' : '\u00b7', x, y, water ? (1.6 + 2.6 * depth) * u : 2.4 * u, fade > 0.7 ? PondTone.mid : PondTone.dim);
		}
	}
}
