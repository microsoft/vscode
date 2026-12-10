/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color, RGBA } from '../../../../../base/common/color.js';
import { IUnwrappedColors, UnwrappedCanvas, unwrappedRandom } from './unwrappedCelebration.js';

/** A character of code that flies as a spark, in one color. */
export interface IFireworksGlyph {
	readonly char: string;
	readonly color: string;
}

export interface IFireworksPoint {
	readonly x: number;
	readonly y: number;
}

/**
 * A number laid out as lines of code: a monospace grid clipped to the number's shape, so the characters that settle on
 * it read as a block of code cut into the number.
 */
export interface IFireworksFormation {
	readonly fontSize: number;
	/** The size characters settle at, solved so the grid holds about as many cells as there are sparks. */
	readonly charSize: number;
	/** Cell centers in reading order: row by row, left to right. */
	readonly cells: readonly IFireworksPoint[];
	/** One cell: a character's advance by a line's height. */
	readonly cellWidth: number;
	readonly cellHeight: number;
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/** A run of numerals placed `x` pixels from the left of a value, such as "51" in "51m 55s". */
export interface IFireworksRun {
	readonly text: string;
	readonly x: number;
}

/** The ink box of text at a size, with its ascent above the baseline. */
export interface IFireworksInk {
	readonly width: number;
	readonly height: number;
	readonly ascent: number;
}

/** Crisp text drawn in the sky: the units and words around numbers made of sparks. */
export interface IFireworksWord {
	readonly text: string;
	readonly x: number;
	/** The baseline. */
	readonly y: number;
	readonly size: number;
	readonly color: string;
	/** Editor font for units and values, workbench font for labels. */
	readonly code: boolean;
	/** The number this word belongs to, by its index in the beat, so launching that number again pops it. */
	readonly formation?: number;
}

/** A spark that lands: what it shows, the cell it settles on and the soft highlight it leaves there. */
export interface IFireworksLanding {
	/** The character once landed. */
	readonly glyph: number;
	readonly cell: IFireworksPoint;
	/** The character while it flies, when different: bits and digits that turn into code as they land. */
	readonly flight?: number;
	/** The color whose soft tint highlights the landed cell, like a word highlight. Defaults to the character's color. */
	readonly highlight?: string;
}

/** A shell on its way up: an editor caret that types ghost text behind it, then bursts. */
export interface IFireworksShell {
	readonly from: IFireworksPoint;
	readonly to: IFireworksPoint;
	/** Seconds to climb. */
	readonly rise: number;
	readonly ink: string;
	/** Ghost text typed along the way up. It repeats when it runs out. */
	readonly trail: string;
	/** Seconds each trail character stays. */
	readonly trailLife?: number;
	/** Types the trail once, spread over the whole climb, instead of repeating it. */
	readonly spread?: boolean;
	/** Caret width in pixels. */
	readonly caret?: number;
	/** A name flag on the caret, like a collaborator's cursor. */
	readonly flag?: string;
	readonly onBurst?: () => void;
}

export interface IFireworksBurst {
	readonly x: number;
	readonly y: number;
	/** How far sparks fly before drag slows them, in pixels. */
	readonly radius: number;
	readonly group: number;
	readonly land?: readonly IFireworksLanding[];
	/** Glyphs of sparks that fall and fade instead of landing. */
	readonly glitter?: readonly number[];
	/** Glyphs of a quick leading ring, like many cursors at once. */
	readonly ring?: readonly number[];
	/** Character size in flight. */
	readonly size: number;
	/** Character size once landed. */
	readonly landSize?: number;
	/** The cell a landed character selects, like selected code. */
	readonly cell?: { readonly width: number; readonly height: number };
	/** Seconds before landing sparks turn toward their cells. */
	readonly home?: number;
	/** Extra seconds from the leftmost cell to the rightmost, so a number writes itself left to right. */
	readonly sweep?: number;
	readonly gravity?: number;
	/** Seconds glitter flies before it starts to fade. */
	readonly glitterLife?: number;
}

const capacity = 7000;
const dead = 0;
const flight = 1;
const homing = 2;
const settled = 3;
const falling = 4;

/** Every spark, stored as columns so thousands of them update without allocating. */
class SparkPool {
	readonly x = new Float32Array(capacity);
	readonly y = new Float32Array(capacity);
	readonly vx = new Float32Array(capacity);
	readonly vy = new Float32Array(capacity);
	readonly tx = new Float32Array(capacity);
	readonly ty = new Float32Array(capacity);
	readonly size = new Float32Array(capacity);
	readonly landSize = new Float32Array(capacity);
	readonly alpha = new Float32Array(capacity);
	readonly age = new Float32Array(capacity);
	readonly home = new Float32Array(capacity);
	readonly life = new Float32Array(capacity);
	readonly fade = new Float32Array(capacity);
	readonly rotation = new Float32Array(capacity);
	readonly spin = new Float32Array(capacity);
	readonly phase = new Float32Array(capacity);
	readonly gravity = new Float32Array(capacity);
	readonly drag = new Float32Array(capacity);
	readonly cellWidth = new Float32Array(capacity);
	readonly cellHeight = new Float32Array(capacity);
	readonly landGlyph = new Uint32Array(capacity);
	readonly highlight = new Uint16Array(capacity);
	readonly state = new Uint8Array(capacity);
	readonly lands = new Uint8Array(capacity);
	readonly glyph = new Uint32Array(capacity);
	readonly group = new Uint16Array(capacity);
	count = 0;
	live = 0;
	private free: number[] = [];

	spawn(): number {
		const index = this.free.length ? this.free.pop()! : this.count < capacity ? this.count++ : -1;
		if (index >= 0) {
			this.live++;
		}
		return index;
	}

	kill(index: number): void {
		this.state[index] = dead;
		this.free.push(index);
		this.live--;
	}

	clear(): void {
		this.state.fill(dead, 0, this.count);
		this.count = 0;
		this.live = 0;
		this.free = [];
	}
}

/** Font sizes characters are drawn at, once each. Sparks draw from the closest larger size. */
const atlasLevels = [10, 18, 32];
const atlasColumns = 16;

interface ISprite {
	readonly source: HTMLCanvasElement;
	readonly sx: number;
	readonly sy: number;
	/** Cell size in device pixels. */
	readonly cell: number;
	/** The font size the character was drawn at, in CSS pixels. */
	readonly level: number;
}

interface IAtlasPage {
	readonly canvas: HTMLCanvasElement;
	readonly context: CanvasRenderingContext2D;
	readonly level: number;
	readonly cell: number;
	used: number;
}

/** Characters drawn once into a few canvases, so thousands of sparks draw as images instead of text. */
class GlyphAtlas {
	private pages: IAtlasPage[] = [];
	private readonly sprites = new Map<number, ISprite>();

	constructor(private readonly document: Document) { }

	reset(): void {
		this.pages = [];
		this.sprites.clear();
	}

	sprite(id: number, glyph: IFireworksGlyph, size: number, font: string, ratio: number, weight: number): ISprite {
		let level = 0;
		while (level < atlasLevels.length - 1 && atlasLevels[level] < size * 0.9) {
			level++;
		}
		const key = id * atlasLevels.length + level;
		let sprite = this.sprites.get(key);
		if (!sprite) {
			sprite = this.draw(glyph, atlasLevels[level], font, ratio, weight);
			this.sprites.set(key, sprite);
		}
		return sprite;
	}

	private draw(glyph: IFireworksGlyph, level: number, font: string, ratio: number, weight: number): ISprite {
		const cell = Math.ceil(level * 1.5 * ratio);
		let page = this.pages.find(candidate => candidate.level === level && candidate.used < atlasColumns * atlasColumns);
		if (!page) {
			const canvas = this.document.createElement('canvas');
			canvas.width = canvas.height = cell * atlasColumns;
			const context = canvas.getContext('2d');
			if (!context) {
				throw new Error('Canvas is not available.');
			}
			page = { canvas, context, level, cell, used: 0 };
			this.pages.push(page);
		}
		const index = page.used++;
		const sx = (index % atlasColumns) * cell;
		const sy = Math.floor(index / atlasColumns) * cell;
		const context = page.context;
		context.font = `${weight} ${level * ratio}px ${font}`;
		context.textAlign = 'center';
		context.textBaseline = 'middle';
		context.fillStyle = glyph.color;
		context.fillText(glyph.char, sx + cell / 2, sy + cell / 2);
		return { source: page.canvas, sx, sy, cell, level };
	}
}

interface IMask {
	readonly width: number;
	readonly height: number;
	readonly alpha: Uint8Array;
	readonly area: number;
	readonly pad: number;
	readonly inkWidth: number;
	readonly inkHeight: number;
}

/** How much the number's strokes are thickened, so thin monospace digits still hold a few columns of code. */
const strokeRatio = 0.06;
const lineRatio = 1.16;
/** Extra space between two letters or digits, as a share of the size, so thickened digits stay apart. */
const trackingRatio = 0.1;
const trackedPair = /[\p{L}\p{N}]/u;

/** Text laid out one character at a time with tracking. Pens are measured from the left edge of the ink. */
interface ITrackedText {
	readonly chars: readonly string[];
	readonly pens: readonly number[];
	readonly width: number;
	readonly ascent: number;
	readonly descent: number;
}

/** Lays numbers out as grids of code characters, from the number drawn big and bold on a hidden canvas. */
export class FireworksFormationBuilder {
	private readonly canvas: HTMLCanvasElement;
	private readonly context: CanvasRenderingContext2D;
	private readonly masks = new Map<string, IMask>();
	/** The editor font's character width, as a share of its size. */
	readonly advance: number;

	constructor(document: Document, private readonly font: string) {
		this.canvas = document.createElement('canvas');
		const context = this.canvas.getContext('2d', { willReadFrequently: true });
		if (!context) {
			throw new Error('Canvas is not available.');
		}
		this.context = context;
		context.font = `100px ${font}`;
		const advance = context.measureText('0').width / 100;
		this.advance = advance > 0.4 && advance < 0.8 ? advance : 0.6;
	}

	private fontAt(size: number): string {
		return `bold ${size}px ${this.font}`;
	}

	/**
	 * The ink box of the text at a size, including the thickened strokes and, unless `tracked` is false, the space a
	 * formation adds between letters and digits.
	 */
	measure(text: string, fontSize: number, tracked = true): IFireworksInk {
		this.context.font = this.fontAt(fontSize);
		const layout = this.track(text, fontSize, tracked);
		const stroke = fontSize * strokeRatio;
		return {
			width: Math.ceil(layout.width + stroke * 2),
			height: Math.ceil(layout.ascent + layout.descent + stroke * 2),
			ascent: Math.ceil(layout.ascent + stroke),
		};
	}

	/** Lays text out in the current font one character at a time, with tracking between two letters or digits. */
	private track(text: string, fontSize: number, tracked = true): ITrackedText {
		const chars = Array.from(text);
		const tracking = tracked ? fontSize * trackingRatio : 0;
		const pens: number[] = [];
		let pen = 0;
		let left = Number.POSITIVE_INFINITY;
		let right = Number.NEGATIVE_INFINITY;
		let ascent = 0;
		let descent = 0;
		chars.forEach((char, i) => {
			const metrics = this.context.measureText(char);
			pens.push(pen);
			if (char.trim()) {
				left = Math.min(left, pen - metrics.actualBoundingBoxLeft);
				right = Math.max(right, pen + metrics.actualBoundingBoxRight);
				ascent = Math.max(ascent, metrics.actualBoundingBoxAscent);
				descent = Math.max(descent, metrics.actualBoundingBoxDescent);
			}
			const next = chars[i + 1];
			pen += metrics.width + (next && trackedPair.test(char) && trackedPair.test(next) ? tracking : 0);
		});
		if (right < left) {
			return { chars, pens, width: 0, ascent: 0, descent: 0 };
		}
		return { chars, pens: pens.map(start => start - left), width: right - left, ascent, descent };
	}

	/** The advance width of plain text in the editor or workbench font. */
	measureWord(text: string, size: number, font: string): number {
		this.context.font = `600 ${size}px ${font}`;
		return this.context.measureText(text).width;
	}

	build(runs: readonly IFireworksRun[], fontSize: number, left: number, top: number, count: number, minChar: number, maxChar: number): IFireworksFormation {
		const mask = this.mask(runs, fontSize);
		const clamp = (value: number) => Math.max(minChar, Math.min(maxChar, value));
		const want = Math.max(1, count);
		let size = clamp(Math.sqrt(mask.area / (this.advance * lineRatio * want)));
		let cells = this.cells(mask, size);
		for (let i = 0; i < 4 && cells.length && Math.abs(cells.length - want) > want * 0.03; i++) {
			const next = clamp(size * Math.sqrt(cells.length / want));
			if (Math.abs(next - size) < 0.01) {
				break;
			}
			size = next;
			cells = this.cells(mask, size);
		}
		// A few spare cells are better than sparks with nowhere to land.
		for (let i = 0; i < 6 && cells.length < want && size > minChar; i++) {
			size = Math.max(minChar, size * 0.97);
			cells = this.cells(mask, size);
		}
		return {
			fontSize,
			charSize: size,
			cells: cells.map(cell => ({ x: left + cell.x - mask.pad, y: top + cell.y - mask.pad })),
			cellWidth: size * this.advance,
			cellHeight: size * lineRatio,
			left,
			top,
			right: left + mask.inkWidth,
			bottom: top + mask.inkHeight,
		};
	}

	private cells(mask: IMask, size: number): IFireworksPoint[] {
		const stepX = size * this.advance;
		const stepY = size * lineRatio;
		const columns = Math.floor(mask.inkWidth / stepX);
		const rows = Math.floor(mask.inkHeight / stepY);
		const offsetX = mask.pad + (mask.inkWidth - columns * stepX) / 2 + stepX / 2;
		const offsetY = mask.pad + (mask.inkHeight - rows * stepY) / 2 + stepY / 2;
		const cells: IFireworksPoint[] = [];
		for (let row = 0; row < rows; row++) {
			const y = offsetY + row * stepY;
			const line = Math.round(y) * mask.width;
			for (let column = 0; column < columns; column++) {
				const x = offsetX + column * stepX;
				if (mask.alpha[line + Math.round(x)] > 127) {
					cells.push({ x, y });
				}
			}
		}
		return cells;
	}

	/** Draws the runs big and bold on a hidden canvas, side by side on one baseline, and keeps which pixels are ink. */
	private mask(runs: readonly IFireworksRun[], fontSize: number): IMask {
		const key = `${fontSize.toFixed(1)}|${runs.map(run => `${run.x.toFixed(1)}:${run.text}`).join('|')}`;
		const cached = this.masks.get(key);
		if (cached) {
			return cached;
		}
		const context = this.context;
		context.font = this.fontAt(fontSize);
		const stroke = fontSize * strokeRatio;
		const pad = Math.ceil(stroke) + 2;
		const placed = runs.map(run => ({ run, tracked: this.track(run.text, fontSize) }));
		let ascent = 0;
		let descent = 0;
		let inkWidth = 0;
		for (const { run, tracked } of placed) {
			ascent = Math.max(ascent, tracked.ascent);
			descent = Math.max(descent, tracked.descent);
			inkWidth = Math.max(inkWidth, run.x + tracked.width + stroke * 2);
		}
		inkWidth = Math.ceil(inkWidth);
		const inkHeight = Math.ceil(ascent + descent + stroke * 2);
		const width = inkWidth + pad * 2;
		const height = inkHeight + pad * 2;
		this.canvas.width = width;
		this.canvas.height = height;
		context.font = this.fontAt(fontSize);
		context.textAlign = 'left';
		context.textBaseline = 'alphabetic';
		context.fillStyle = '#000';
		context.strokeStyle = '#000';
		context.lineWidth = stroke * 2;
		context.lineJoin = 'round';
		const y = pad + stroke + ascent;
		for (const { run, tracked } of placed) {
			tracked.chars.forEach((char, i) => {
				const x = pad + run.x + stroke + tracked.pens[i];
				context.fillText(char, x, y);
				// Only letters and digits are thickened: the dots of a colon would run together.
				if (trackedPair.test(char)) {
					context.strokeText(char, x, y);
				}
			});
		}
		const data = context.getImageData(0, 0, width, height).data;
		const alpha = new Uint8Array(width * height);
		let area = 0;
		for (let i = 0; i < alpha.length; i++) {
			const value = data[i * 4 + 3];
			alpha[i] = value;
			if (value > 127) {
				area++;
			}
		}
		const mask: IMask = { width, height, alpha, area, pad, inkWidth, inkHeight };
		if (this.masks.size > 48) {
			this.masks.clear();
		}
		this.masks.set(key, mask);
		return mask;
	}
}

interface IShellState {
	readonly shell: IFireworksShell;
	readonly flagText: string;
	/** Distance between trail characters. */
	readonly step: number;
	time: number;
	x: number;
	y: number;
	angle: number;
	travelled: number;
	next: number;
}

interface ITrailChar {
	readonly x: number;
	readonly y: number;
	readonly angle: number;
	readonly char: string;
	readonly born: number;
	readonly life: number;
}

/** A spread of burst speeds that crowds toward the rim, like a sphere of sparks seen from the side. */
function rim(value: number): number {
	const t = 1 - 2 * value;
	return Math.sqrt(Math.max(0, 1 - t * t));
}

function parse(color: string): Color {
	try {
		return Color.Format.CSS.parse(color) ?? Color.black;
	} catch {
		return Color.black;
	}
}

/** The same color without transparency, for characters that must read on their own. */
export function fireworksOpaque(color: string): string {
	const value = parse(color);
	const { r, g, b } = value.rgba;
	return Color.Format.CSS.formatHex(new Color(new RGBA(r, g, b, 1)));
}

/** Mixes two theme colors, for sky gradients and paler inks. */
export function fireworksMix(from: string, to: string, amount: number): string {
	return Color.Format.CSS.formatHexA(parse(from).mix(parse(to), amount));
}

/** Darkens a color by a share of its lightness, so inks read on a pale sky. */
export function fireworksDarken(color: string, amount: number): string {
	return Color.Format.CSS.formatHexA(parse(color).darken(amount));
}

const caretBlink = 0.53;
const flashLife = 0.9;
/** How long a number drawn as crisp text takes to blast apart and form again. */
const popLife = 0.9;
const trailSize = 14;

/**
 * The night sky: a canvas of sparks that are characters of code. It launches shells, bursts them, lands sparks on
 * numbers made of code, scatters them under the pointer and dissolves them into falling bits. Nothing here knows about
 * the year; the show decides what each spark means.
 */
export class FireworksSky {
	private readonly pool = new SparkPool();
	private readonly atlas: GlyphAtlas;
	private readonly formations: FireworksFormationBuilder;
	private readonly background: HTMLCanvasElement;
	private glyphs: IFireworksGlyph[] = [];
	private glyphIds = new Map<string, number>();
	private bits = new Map<number, readonly [number, number]>();
	private cutouts = new Map<number, number>();
	private shells: IShellState[] = [];
	private trails: ITrailChar[] = [];
	private flashes: { readonly line: number; readonly born: number }[] = [];
	private colors: IUnwrappedColors | undefined;
	private highlights: string[] = [];
	private highlightIds = new Map<string, number>();
	private weight = 600;
	private random = unwrappedRandom(2026);
	private width = 0;
	private height = 0;
	private time = 0;
	private tintColor: string | undefined;
	private tint = 0;
	private tintGoal = 0;
	private caretGoal: number | undefined;
	private caretMoved = 0;
	/** Height of one line of the sky's gutter, like editor lines. */
	readonly lineHeight = 22;
	/** Ghost text after the idle caret, like an inline suggestion. */
	hint = '';
	/** What you have typed on the launch line, like a line in the editor. The caret sits at its end. */
	typed = '';
	private wordList: readonly IFireworksWord[] = [];
	/** When each number drawn as crisp text was last blasted apart, by formation index. */
	private readonly pops = new Map<number, number>();
	/** How far the crisp words have faded in. */
	wordAlpha = 1;
	caretX = 0;

	constructor(private readonly canvas: UnwrappedCanvas, private readonly codeFont: string, private readonly uiFont: string) {
		const document = canvas.element.ownerDocument;
		this.atlas = new GlyphAtlas(document);
		this.formations = new FireworksFormationBuilder(document, codeFont);
		this.background = document.createElement('canvas');
	}

	/** The editor font's character width, as a share of its size. */
	get advance(): number {
		return this.formations.advance;
	}

	/** Crisp units and words beside the numbers, and the numbers too small to show their code. */
	get words(): readonly IFireworksWord[] {
		return this.wordList;
	}

	set words(words: readonly IFireworksWord[]) {
		this.wordList = words;
		this.pops.clear();
	}

	/** Blasts a number drawn as crisp text apart and lets it form again, as a launch does to a number made of sparks. */
	pop(formation: number): void {
		this.pops.set(formation, this.time);
	}

	get gutter(): number {
		return Math.round(this.lineHeight * 2.4);
	}

	/** The middle of the launch line, the editor line the caret sits on. */
	get launchY(): number {
		const rows = Math.max(3, Math.floor(this.height / this.lineHeight));
		return (rows - 2) * this.lineHeight + this.lineHeight / 2;
	}

	/** Whether a shell is still on its way up. */
	get busy(): boolean {
		return this.shells.length > 0;
	}

	setColors(colors: IUnwrappedColors): void {
		this.colors = colors;
		this.weight = colors.kind === 'light' || colors.kind === 'hcLight' ? 700 : 600;
		this.highlights = [];
		this.highlightIds.clear();
		this.clear();
		this.glyphs = [];
		this.glyphIds.clear();
		this.bits.clear();
		this.cutouts.clear();
		this.atlas.reset();
		this.paintBackground();
	}

	resize(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.canvas.resize(width, height);
		this.atlas.reset();
		this.caretX = this.caretGoal ?? width / 2;
		this.paintBackground();
	}

	/** The id of a character in a color, registered once. */
	glyph(char: string, color: string): number {
		const key = `${color}|${char}`;
		let id = this.glyphIds.get(key);
		if (id === undefined) {
			id = this.glyphs.length;
			this.glyphs.push({ char, color });
			this.glyphIds.set(key, id);
		}
		return id;
	}

	/**
	 * A soft, opaque tint of a color for the cell behind a landed character, like a word highlight. High contrast uses
	 * the solid color instead and cuts the character out of it, so the colors still tell days and lines apart.
	 */
	private highlightId(color: string): number {
		let id = this.highlightIds.get(color);
		if (id === undefined) {
			const colors = this.colors;
			const background = fireworksOpaque(colors?.background ?? '#000000');
			const tint = !colors ? color : colors.highContrast ? fireworksOpaque(color) : fireworksMix(background, fireworksOpaque(color), colors.kind === 'dark' ? 0.42 : 0.36);
			id = this.highlights.length;
			this.highlights.push(Color.Format.CSS.formatHex(parse(tint)));
			this.highlightIds.set(color, id);
		}
		return id;
	}

	/** The same character in the sky's color, cut out of a solid highlight in high contrast. */
	private cutout(id: number): number {
		let cutout = this.cutouts.get(id);
		if (cutout === undefined) {
			cutout = this.glyph(this.glyphs[id]?.char ?? ' ', fireworksOpaque(this.colors?.background ?? '#000000'));
			this.cutouts.set(id, cutout);
		}
		return cutout;
	}

	/** A 0 or 1 in the same color as a glyph: what code turns into when it falls. */
	private bit(id: number): number {
		let pair = this.bits.get(id);
		if (!pair) {
			const color = this.glyphs[id]?.color ?? '#808080';
			pair = [this.glyph('0', color), this.glyph('1', color)];
			this.bits.set(id, pair);
		}
		return pair[this.random() < 0.5 ? 0 : 1];
	}

	measure(text: string, fontSize: number, tracked = true): IFireworksInk {
		return this.formations.measure(text, fontSize, tracked);
	}

	measureWord(text: string, size: number, code: boolean): number {
		return this.formations.measureWord(text, size, code ? this.codeFont : this.uiFont);
	}

	formation(runs: readonly IFireworksRun[], fontSize: number, left: number, top: number, count: number, minChar: number, maxChar: number): IFireworksFormation {
		return this.formations.build(runs, fontSize, left, top, count, minChar, maxChar);
	}

	/** Where the caret sits after the typed text. */
	get typedEnd(): number {
		return this.gutter + 12 + (this.typed ? this.formations.measureWord(this.typed, trailSize, this.codeFont) : 0);
	}

	/** Where the caret is heading: the end of the typed text, the pointer, or the middle of the line. */
	private get caretTarget(): number {
		return this.typed ? this.typedEnd : this.caretGoal ?? this.width / 2;
	}

	/**
	 * Jumps the sky's tint and the caret to where they are heading. A still frame (reduced motion) never steps, so it
	 * calls this before drawing.
	 */
	settle(): void {
		this.tint = this.tintGoal;
		this.caretX = this.caretTarget;
	}

	/** Moves the idle caret along the launch line, or back to the middle. */
	aim(x: number | undefined): void {
		this.caretGoal = x === undefined ? undefined : Math.max(this.gutter + 8, Math.min(this.width - 12, x));
	}

	setTint(color: string | undefined): void {
		if (color) {
			this.tintColor = color;
		}
		this.tintGoal = color ? 1 : 0;
	}

	launch(shell: IFireworksShell): void {
		const advance = trailSize * this.formations.advance;
		const step = shell.spread && shell.trail ? Math.max(advance, Math.hypot(shell.to.x - shell.from.x, shell.to.y - shell.from.y) / shell.trail.length) : advance;
		this.shells.push({ shell, flagText: shell.flag ? this.contrast(shell.ink) : '', step, time: 0, x: shell.from.x, y: shell.from.y, angle: -Math.PI / 2, travelled: 0, next: 0 });
	}

	burst(burst: IFireworksBurst): void {
		const pool = this.pool;
		const random = this.random;
		const drag = 2.6;
		const gravity = burst.gravity ?? 70;
		const land = burst.land ?? [];
		const landSize = burst.landSize ?? burst.size;
		const home = burst.home ?? 0.62;
		let minX = Infinity;
		let maxX = -Infinity;
		for (const landing of land) {
			minX = Math.min(minX, landing.cell.x);
			maxX = Math.max(maxX, landing.cell.x);
		}
		const span = Math.max(1, maxX - minX);
		// A firework is round: directions are spread evenly around the circle, then handed out in the order of the
		// cells' angles, so neighbors in the number fly out side by side and gather back without crossing.
		const turn = random() * Math.PI * 2;
		const ranks = land.map((landing, i) => ({ i, angle: Math.atan2(landing.cell.y - burst.y, landing.cell.x - burst.x) })).sort((a, b) => a.angle - b.angle);
		const directions = new Float32Array(land.length);
		ranks.forEach((rank, k) => directions[rank.i] = turn + (k + random() * 0.8) / Math.max(1, land.length) * Math.PI * 2);
		for (let l = 0; l < land.length; l++) {
			const landing = land[l];
			const index = pool.spawn();
			if (index < 0) {
				return;
			}
			const angle = directions[l];
			const speed = drag * burst.radius * (0.2 + 0.8 * rim(random())) * (0.85 + random() * 0.3);
			this.fly(index, burst.x, burst.y, Math.cos(angle) * speed, Math.sin(angle) * speed, landing.flight ?? landing.glyph, burst.size, burst.group, gravity, drag);
			pool.landGlyph[index] = landing.glyph;
			pool.highlight[index] = this.highlightId(landing.highlight ?? this.glyphs[landing.glyph]?.color ?? '#808080');
			pool.lands[index] = 1;
			pool.tx[index] = landing.cell.x;
			pool.ty[index] = landing.cell.y;
			pool.landSize[index] = landSize;
			pool.cellWidth[index] = burst.cell?.width ?? 0;
			pool.cellHeight[index] = burst.cell?.height ?? 0;
			pool.home[index] = home + (burst.sweep ?? 0) * (landing.cell.x - minX) / span + random() * 0.08;
		}
		for (const glyph of burst.glitter ?? []) {
			const index = pool.spawn();
			if (index < 0) {
				return;
			}
			const angle = random() * Math.PI * 2;
			const speed = drag * burst.radius * rim(random()) * (0.75 + random() * 0.45);
			this.fly(index, burst.x, burst.y, Math.cos(angle) * speed, Math.sin(angle) * speed, glyph, burst.size * (0.75 + random() * 0.35), burst.group, gravity, drag);
			pool.life[index] = (burst.glitterLife ?? 0.8) * (0.8 + random() * 0.6);
			pool.fade[index] = 0.5 + random() * 0.7;
		}
		const ring = burst.ring ?? [];
		for (let k = 0; k < ring.length; k++) {
			const index = pool.spawn();
			if (index < 0) {
				return;
			}
			const angle = k / ring.length * Math.PI * 2 + random() * 0.04;
			const speed = drag * burst.radius * 1.2;
			this.fly(index, burst.x, burst.y, Math.cos(angle) * speed, Math.sin(angle) * speed, ring[k], burst.size * 1.3, burst.group, 0, drag);
			pool.rotation[index] = 0;
			pool.spin[index] = 0;
			pool.life[index] = 0.32;
			pool.fade[index] = 0.3;
		}
	}

	private fly(index: number, x: number, y: number, vx: number, vy: number, glyph: number, size: number, group: number, gravity: number, drag: number): void {
		const pool = this.pool;
		const random = this.random;
		pool.state[index] = flight;
		pool.lands[index] = 0;
		pool.x[index] = x;
		pool.y[index] = y;
		pool.vx[index] = vx;
		pool.vy[index] = vy;
		pool.glyph[index] = glyph;
		pool.size[index] = size;
		pool.landSize[index] = size;
		pool.group[index] = group;
		pool.gravity[index] = gravity;
		pool.drag[index] = drag;
		pool.cellWidth[index] = 0;
		pool.cellHeight[index] = 0;
		pool.landGlyph[index] = glyph;
		pool.alpha[index] = 1;
		pool.age[index] = 0;
		pool.home[index] = 0;
		pool.life[index] = Infinity;
		pool.fade[index] = 0.8;
		// Half the sparks tumble; the rest fly upright, which also halves the transforms per frame.
		const tumbles = random() < 0.5;
		pool.rotation[index] = tumbles ? (random() - 0.5) * 0.8 : 0;
		pool.spin[index] = tumbles ? (random() - 0.5) * 9 : 0;
		pool.phase[index] = random() * Math.PI * 2;
	}

	/** Puts sparks straight onto their cells, with no travel. */
	place(group: number, land: readonly IFireworksLanding[], size: number, cell?: { readonly width: number; readonly height: number }): void {
		const pool = this.pool;
		for (const landing of land) {
			const index = pool.spawn();
			if (index < 0) {
				return;
			}
			this.fly(index, landing.cell.x, landing.cell.y, 0, 0, landing.glyph, size, group, 0, 0);
			pool.state[index] = settled;
			pool.lands[index] = 1;
			pool.highlight[index] = this.highlightId(landing.highlight ?? this.glyphs[landing.glyph]?.color ?? '#808080');
			pool.tx[index] = landing.cell.x;
			pool.ty[index] = landing.cell.y;
			pool.cellWidth[index] = cell?.width ?? 0;
			pool.cellHeight[index] = cell?.height ?? 0;
			pool.rotation[index] = 0;
			pool.spin[index] = 0;
		}
	}

	/** A burst drawn still, as rays of characters, for reduced motion. */
	stamp(x: number, y: number, radius: number, glyphs: readonly number[], size: number, group: number): void {
		const pool = this.pool;
		const rays = 14;
		const perRay = Math.max(1, Math.floor(glyphs.length / rays));
		for (let k = 0; k < glyphs.length; k++) {
			const ray = k % rays;
			const step = Math.floor(k / rays) % perRay;
			const angle = ray / rays * Math.PI * 2 + 0.2;
			const distance = radius * (0.3 + 0.7 * (step + 1) / perRay);
			const index = pool.spawn();
			if (index < 0) {
				return;
			}
			const px = x + Math.cos(angle) * distance;
			const py = y + Math.sin(angle) * distance;
			this.fly(index, px, py, 0, 0, glyphs[k], size * (1 - 0.4 * step / perRay), group, 0, 0);
			pool.state[index] = settled;
			pool.tx[index] = px;
			pool.ty[index] = py;
			pool.rotation[index] = 0;
			pool.spin[index] = 0;
		}
	}

	/** Turns a group's code into bits that drift down and fade. */
	dissolve(group: number): void {
		const pool = this.pool;
		const random = this.random;
		for (let i = 0; i < pool.count; i++) {
			const state = pool.state[i];
			if (state === dead || state === falling || pool.group[i] !== group) {
				continue;
			}
			pool.state[i] = falling;
			pool.glyph[i] = pool.landGlyph[i] = this.bit(pool.glyph[i]);
			pool.vx[i] = (random() - 0.5) * 50;
			pool.vy[i] = -random() * 30;
			pool.gravity[i] = 150;
			pool.drag[i] = 0.8;
			pool.spin[i] = (random() - 0.5) * 2;
			pool.fade[i] = 0.8 + random() * 0.9;
			pool.alpha[i] = Math.min(pool.alpha[i], 1);
		}
	}

	/** Removes a group at once. */
	remove(group: number): void {
		const pool = this.pool;
		for (let i = 0; i < pool.count; i++) {
			if (pool.state[i] !== dead && pool.group[i] === group) {
				pool.kill(i);
			}
		}
	}

	/** Pushes a group's landed sparks away from a point; they spring back. Returns whether any moved. */
	scatter(x: number, y: number, radius: number, strength: number, group: number): boolean {
		const pool = this.pool;
		let moved = false;
		for (let i = 0; i < pool.count; i++) {
			const state = pool.state[i];
			if ((state !== settled && state !== homing) || !pool.lands[i] || pool.group[i] !== group) {
				continue;
			}
			const dx = pool.x[i] - x;
			const dy = pool.y[i] - y;
			const distance = Math.hypot(dx, dy);
			if (distance >= radius) {
				continue;
			}
			const push = strength * Math.pow(1 - distance / radius, 2) / Math.max(1, distance);
			pool.vx[i] += dx * push + (this.random() - 0.5) * 20;
			pool.vy[i] += dy * push + (this.random() - 0.5) * 20;
			pool.state[i] = homing;
			moved = true;
		}
		return moved;
	}

	/** Blasts a group's landed sparks out from a point; they fly, then come home to their cells. */
	explode(group: number, x: number, y: number, speed: number): void {
		const pool = this.pool;
		const random = this.random;
		for (let i = 0; i < pool.count; i++) {
			const state = pool.state[i];
			if ((state !== settled && state !== homing) || !pool.lands[i] || pool.group[i] !== group) {
				continue;
			}
			const angle = Math.atan2(pool.y[i] - y, pool.x[i] - x) + (random() - 0.5) * 0.9;
			const velocity = speed * (0.5 + random() * 0.7);
			pool.vx[i] = Math.cos(angle) * velocity;
			pool.vy[i] = Math.sin(angle) * velocity - speed * 0.25;
			pool.state[i] = flight;
			pool.age[i] = 0;
			pool.home[i] = 0.45 + random() * 0.25;
			pool.gravity[i] = 70;
			pool.drag[i] = 2.6;
			pool.spin[i] = random() < 0.5 ? (random() - 0.5) * 9 : 0;
		}
	}

	clear(): void {
		this.pool.clear();
		this.shells = [];
		this.trails = [];
		this.flashes = [];
	}

	/** Advances everything by `delta` seconds. Returns whether anything still moves. */
	step(delta: number): boolean {
		this.time += delta;
		const pool = this.pool;
		let moving = false;
		for (let i = 0; i < pool.count; i++) {
			const state = pool.state[i];
			if (state === dead || state === settled) {
				continue;
			}
			moving = true;
			pool.age[i] += delta;
			if (state === homing) {
				const ax = 95 * (pool.tx[i] - pool.x[i]) - 14.5 * pool.vx[i];
				const ay = 95 * (pool.ty[i] - pool.y[i]) - 14.5 * pool.vy[i];
				pool.vx[i] += ax * delta;
				pool.vy[i] += ay * delta;
				pool.x[i] += pool.vx[i] * delta;
				pool.y[i] += pool.vy[i] * delta;
				pool.size[i] += (pool.landSize[i] - pool.size[i]) * Math.min(1, delta * 7);
				pool.rotation[i] *= Math.exp(-9 * delta);
				if (pool.glyph[i] !== pool.landGlyph[i] && Math.abs(pool.tx[i] - pool.x[i]) + Math.abs(pool.ty[i] - pool.y[i]) < 16) {
					pool.glyph[i] = pool.landGlyph[i];
				}
				if (Math.abs(pool.tx[i] - pool.x[i]) + Math.abs(pool.ty[i] - pool.y[i]) < 0.35 && Math.abs(pool.vx[i]) + Math.abs(pool.vy[i]) < 8) {
					pool.state[i] = settled;
					pool.glyph[i] = pool.landGlyph[i];
					pool.x[i] = pool.tx[i];
					pool.y[i] = pool.ty[i];
					pool.vx[i] = pool.vy[i] = 0;
					pool.size[i] = pool.landSize[i];
					pool.rotation[i] = 0;
				}
				continue;
			}
			const drag = Math.exp(-pool.drag[i] * delta);
			pool.vx[i] *= drag;
			pool.vy[i] = pool.vy[i] * drag + pool.gravity[i] * delta;
			pool.x[i] += pool.vx[i] * delta;
			pool.y[i] += pool.vy[i] * delta;
			pool.rotation[i] += pool.spin[i] * delta;
			pool.spin[i] *= drag;
			if (state === flight) {
				if (pool.lands[i]) {
					if (pool.age[i] >= pool.home[i]) {
						pool.state[i] = homing;
					}
				} else if (pool.age[i] >= pool.life[i]) {
					pool.state[i] = falling;
					pool.glyph[i] = pool.landGlyph[i] = this.bit(pool.glyph[i]);
				}
			} else {
				pool.alpha[i] -= delta / pool.fade[i];
				if (pool.alpha[i] <= 0 || pool.y[i] > this.height + 40) {
					pool.kill(i);
				}
			}
		}
		this.stepShells(delta);
		if (this.trails.length) {
			this.trails = this.trails.filter(char => this.time - char.born < char.life);
			moving = true;
		}
		if (this.flashes.length) {
			this.flashes = this.flashes.filter(flash => this.time - flash.born < flashLife);
			moving = true;
		}
		for (const [formation, born] of this.pops) {
			if (this.time - born >= popLife) {
				this.pops.delete(formation);
			}
			moving = true;
		}
		if (Math.abs(this.tint - this.tintGoal) > 0.001) {
			this.tint += (this.tintGoal - this.tint) * Math.min(1, delta * 2.2);
			moving = true;
		}
		const goal = this.caretTarget;
		if (Math.abs(this.caretX - goal) > 0.5) {
			this.caretX += (goal - this.caretX) * Math.min(1, delta * 14);
			this.caretMoved = this.time;
			moving = true;
		}
		return moving || this.shells.length > 0;
	}

	private stepShells(delta: number): void {
		if (!this.shells.length) {
			return;
		}
		const done: IShellState[] = [];
		for (const state of this.shells) {
			const { shell } = state;
			state.time += delta;
			const progress = Math.min(1, state.time / Math.max(0.01, shell.rise));
			const climb = 1 - Math.pow(1 - progress, 2.2);
			const drift = progress * progress * (3 - 2 * progress);
			const x = shell.from.x + (shell.to.x - shell.from.x) * drift;
			const y = shell.from.y + (shell.to.y - shell.from.y) * climb;
			const moved = Math.hypot(x - state.x, y - state.y);
			if (moved > 0.01) {
				state.angle = Math.atan2(y - state.y, x - state.x);
			}
			state.travelled += moved;
			state.x = x;
			state.y = y;
			if (shell.trail) {
				while (state.travelled >= state.step && (!shell.spread || state.next < shell.trail.length)) {
					state.travelled -= state.step;
					const back = state.travelled + 10;
					this.trails.push({
						x: x - Math.cos(state.angle) * back,
						y: y - Math.sin(state.angle) * back,
						angle: state.angle,
						char: shell.trail[state.next++ % shell.trail.length],
						born: this.time,
						life: shell.trailLife ?? 0.75,
					});
				}
			}
			if (progress >= 1) {
				done.push(state);
			}
		}
		if (done.length) {
			this.shells = this.shells.filter(state => !done.includes(state));
			for (const state of done) {
				const line = Math.floor(state.y / this.lineHeight);
				if (this.flashes.length < 6 && !this.flashes.some(flash => flash.line === line)) {
					this.flashes.push({ line, born: this.time });
				}
				state.shell.onBurst?.();
			}
		}
	}

	/** A text color that reads on a flag of the given ink. */
	private contrast(ink: string): string {
		const colors = this.colors;
		if (!colors) {
			return '#ffffff';
		}
		return parse(ink).getRelativeLuminance() > 0.4 ? fireworksOpaque(colors.highContrast ? colors.background : '#1f1f1f') : '#ffffff';
	}

	private paintBackground(): void {
		const colors = this.colors;
		if (!colors || !this.width) {
			return;
		}
		const ratio = this.canvas.ratio;
		const canvas = this.background;
		canvas.width = Math.round(this.width * ratio);
		canvas.height = Math.round(this.height * ratio);
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		if (colors.highContrast) {
			context.fillStyle = colors.background;
		} else {
			const gradient = context.createLinearGradient(0, 0, 0, this.height);
			const deep = colors.kind === 'dark' ? fireworksMix(colors.background, '#000000', 0.42) : fireworksMix(colors.background, colors.foreground, 0.05);
			gradient.addColorStop(0, deep);
			gradient.addColorStop(0.7, fireworksMix(deep, colors.background, 0.7));
			gradient.addColorStop(1, colors.background);
			context.fillStyle = gradient;
		}
		context.fillRect(0, 0, this.width, this.height);
		const line = this.lineHeight;
		const rows = Math.max(3, Math.floor(this.height / line));
		const launchRow = rows - 2;
		context.font = `12px ${this.codeFont}`;
		context.textAlign = 'right';
		context.textBaseline = 'middle';
		for (let row = 0; row < rows; row++) {
			const active = row === launchRow;
			context.globalAlpha = active || colors.highContrast ? 1 : colors.kind === 'dark' ? 0.42 : 0.55;
			context.fillStyle = active ? colors.foreground : colors.lineNumber;
			context.fillText(String(row + 1), this.gutter - 14, row * line + line / 2);
		}
		context.globalAlpha = 1;
		const top = launchRow * line;
		if (colors.highContrast) {
			context.fillStyle = colors.border;
			context.fillRect(this.gutter - 4, top, this.width - this.gutter + 4, 1);
			context.fillRect(this.gutter - 4, top + line - 1, this.width - this.gutter + 4, 1);
		} else {
			context.globalAlpha = colors.kind === 'dark' ? 0.06 : 0.045;
			context.fillStyle = colors.foreground;
			context.fillRect(0, top, this.width, line);
			context.globalAlpha = 1;
		}
	}

	/** Draws the sky and everything in it. `blink` hides the idle caret during the off half of its blink. */
	draw(blink = true): void {
		const colors = this.colors;
		if (!colors || !this.width) {
			return;
		}
		const context = this.canvas.context;
		const ratio = this.canvas.ratio;
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.globalAlpha = 1;
		context.drawImage(this.background, 0, 0);
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		if (this.tint > 0.002 && this.tintColor && !colors.highContrast) {
			const gradient = context.createLinearGradient(0, 0, 0, this.height);
			gradient.addColorStop(0, this.tintColor);
			gradient.addColorStop(1, fireworksMix(this.tintColor, colors.background, 1));
			context.globalAlpha = this.tint * (colors.kind === 'dark' ? 0.3 : 0.16);
			context.fillStyle = gradient;
			context.fillRect(0, 0, this.width, this.launchY - this.lineHeight / 2);
			context.globalAlpha = 1;
		}
		this.drawFlashes(context, colors);
		this.drawTrails(context, ratio, colors);
		this.drawSelection(context, ratio);
		this.drawSparks(context, ratio, colors);
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		context.globalAlpha = 1;
		this.drawWords(context);
		this.drawShells(context);
		this.drawCaret(context, colors, blink);
	}

	private drawFlashes(context: CanvasRenderingContext2D, colors: IUnwrappedColors): void {
		const line = this.lineHeight;
		for (const flash of this.flashes) {
			const fade = 1 - (this.time - flash.born) / flashLife;
			if (fade <= 0) {
				continue;
			}
			const top = flash.line * line;
			if (colors.highContrast) {
				context.globalAlpha = 1;
				context.fillStyle = colors.border;
				context.fillRect(this.gutter - 4, top, this.width - this.gutter + 4, 1);
				context.fillRect(this.gutter - 4, top + line - 1, this.width - this.gutter + 4, 1);
			} else {
				context.globalAlpha = fade * (colors.kind === 'dark' ? 0.09 : 0.07);
				context.fillStyle = colors.foreground;
				context.fillRect(0, top, this.width, line);
			}
			context.globalAlpha = colors.highContrast ? 1 : fade;
			context.font = `12px ${this.codeFont}`;
			context.textAlign = 'right';
			context.textBaseline = 'middle';
			context.fillStyle = colors.foreground;
			context.fillText(String(flash.line + 1), this.gutter - 14, top + line / 2);
		}
		context.globalAlpha = 1;
	}

	private drawTrails(context: CanvasRenderingContext2D, ratio: number, colors: IUnwrappedColors): void {
		if (!this.trails.length) {
			return;
		}
		context.font = `${trailSize}px ${this.codeFont}`;
		context.textAlign = 'center';
		context.textBaseline = 'middle';
		context.fillStyle = colors.ghost;
		for (const char of this.trails) {
			const age = (this.time - char.born) / char.life;
			if (age >= 1) {
				continue;
			}
			context.globalAlpha = colors.highContrast ? 1 : 1 - age * age;
			const cos = Math.cos(char.angle) * ratio;
			const sin = Math.sin(char.angle) * ratio;
			context.setTransform(cos, sin, -sin, cos, char.x * ratio, char.y * ratio);
			context.fillText(char.char, 0, 0);
		}
		context.globalAlpha = 1;
	}

	/** Landed characters highlight their cells, so every number reads as a solid shape of highlighted code. */
	private drawSelection(context: CanvasRenderingContext2D, ratio: number): void {
		const pool = this.pool;
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		let fill = -1;
		for (let i = 0; i < pool.count; i++) {
			const state = pool.state[i];
			const width = pool.cellWidth[i];
			if ((state !== settled && state !== homing) || !width) {
				continue;
			}
			const height = pool.cellHeight[i];
			const distance = Math.abs(pool.x[i] - pool.tx[i]) + Math.abs(pool.y[i] - pool.ty[i]);
			const alpha = state === settled ? 1 : 1 - distance / 10;
			if (alpha <= 0) {
				continue;
			}
			if (pool.highlight[i] !== fill) {
				fill = pool.highlight[i];
				context.fillStyle = this.highlights[fill] ?? '#808080';
			}
			context.globalAlpha = alpha;
			context.fillRect(pool.tx[i] - width / 2 - 0.5, pool.ty[i] - height / 2 - 0.5, width + 1, height + 1);
		}
		context.globalAlpha = 1;
	}

	private drawSparks(context: CanvasRenderingContext2D, ratio: number, colors: IUnwrappedColors): void {
		const pool = this.pool;
		const twinkle = colors.kind === 'dark';
		const cut = colors.highContrast;
		const time = this.time;
		let identity = false;
		for (let i = 0; i < pool.count; i++) {
			const state = pool.state[i];
			if (state === dead) {
				continue;
			}
			let id = pool.glyph[i];
			if (cut && pool.cellWidth[i] && (state === settled || (state === homing && Math.abs(pool.x[i] - pool.tx[i]) + Math.abs(pool.y[i] - pool.ty[i]) < 10))) {
				id = this.cutout(id);
			}
			const size = pool.size[i];
			const sprite = this.atlas.sprite(id, this.glyphs[id], size, this.codeFont, ratio, this.weight);
			const width = sprite.cell / ratio * (size / sprite.level);
			let alpha = pool.alpha[i];
			if (twinkle) {
				alpha *= 1 - (state === settled ? 0.08 : 0.3) * (0.5 + 0.5 * Math.sin(time * 4.2 + pool.phase[i]));
			}
			context.globalAlpha = Math.max(0, Math.min(1, alpha));
			const rotation = pool.rotation[i];
			if (rotation > 0.01 || rotation < -0.01) {
				const cos = Math.cos(rotation) * ratio;
				const sin = Math.sin(rotation) * ratio;
				context.setTransform(cos, sin, -sin, cos, pool.x[i] * ratio, pool.y[i] * ratio);
				context.drawImage(sprite.source, sprite.sx, sprite.sy, sprite.cell, sprite.cell, -width / 2, -width / 2, width, width);
				identity = false;
			} else {
				if (!identity) {
					context.setTransform(ratio, 0, 0, ratio, 0, 0);
					identity = true;
				}
				context.drawImage(sprite.source, sprite.sx, sprite.sy, sprite.cell, sprite.cell, pool.x[i] - width / 2, pool.y[i] - width / 2, width, width);
			}
		}
		context.globalAlpha = 1;
	}

	private drawWords(context: CanvasRenderingContext2D): void {
		if (!this.words.length || this.wordAlpha <= 0) {
			return;
		}
		const alpha = Math.min(1, this.wordAlpha);
		context.globalAlpha = alpha;
		context.textAlign = 'left';
		context.textBaseline = 'alphabetic';
		for (const word of this.words) {
			context.font = `600 ${word.size}px ${word.code ? this.codeFont : this.uiFont}`;
			context.fillStyle = word.color;
			const born = word.formation === undefined ? undefined : this.pops.get(word.formation);
			if (born === undefined) {
				context.fillText(word.text, word.x, word.y);
				continue;
			}
			// It swells and vanishes as the shell bursts, then forms again from a little smaller.
			const age = (this.time - born) / popLife;
			const out = Math.min(1, age / 0.18);
			const back = Math.max(0, Math.min(1, (age - 0.45) / 0.55));
			const scale = age < 0.45 ? 1 + 0.2 * out : 0.9 + 0.1 * (1 - (1 - back) * (1 - back));
			context.globalAlpha = alpha * (age < 0.45 ? 1 - out : back);
			const middle = word.x + context.measureText(word.text).width / 2;
			const center = word.y - word.size * 0.36;
			context.save();
			context.translate(middle, center);
			context.scale(scale, scale);
			context.fillText(word.text, word.x - middle, word.y - center);
			context.restore();
			context.globalAlpha = alpha;
		}
		context.globalAlpha = 1;
	}

	private drawShells(context: CanvasRenderingContext2D): void {
		for (const state of this.shells) {
			const { shell } = state;
			const width = shell.caret ?? 2;
			const height = 17;
			context.fillStyle = shell.ink;
			context.fillRect(state.x - width / 2, state.y - height / 2, width, height);
			if (shell.flag) {
				context.font = `600 11px ${this.uiFont}`;
				context.textAlign = 'left';
				context.textBaseline = 'middle';
				const textWidth = context.measureText(shell.flag).width;
				const left = state.x + width / 2;
				const top = state.y - height / 2 - 16;
				context.fillRect(left, top, textWidth + 10, 16);
				if (this.colors?.highContrast) {
					context.strokeStyle = this.colors.border;
					context.lineWidth = 1;
					context.strokeRect(left + 0.5, top + 0.5, textWidth + 9, 15);
				}
				context.fillStyle = state.flagText;
				context.fillText(shell.flag, left + 5, top + 8.5);
			}
		}
	}

	private drawCaret(context: CanvasRenderingContext2D, colors: IUnwrappedColors, blink: boolean): void {
		const y = this.launchY;
		const on = !blink || (this.time - this.caretMoved) < 0.6 || Math.floor((this.time - this.caretMoved) / caretBlink) % 2 === 0;
		if (on) {
			context.fillStyle = colors.cursor;
			context.fillRect(Math.round(this.caretX) - 1, y - 8.5, 2, 17);
		}
		if (this.typed) {
			context.font = `600 ${trailSize}px ${this.codeFont}`;
			context.textAlign = 'left';
			context.textBaseline = 'middle';
			context.fillStyle = colors.foreground;
			context.fillText(this.typed, this.gutter + 12, y + 1);
		}
		if (this.hint && !this.typed) {
			context.font = `${trailSize}px ${this.codeFont}`;
			context.textAlign = 'left';
			context.textBaseline = 'middle';
			context.fillStyle = colors.ghost;
			// Like an inline suggestion, it shows only while it fits after the caret.
			if (this.caretX + 4 + context.measureText(this.hint).width <= this.width - 12) {
				context.fillText(this.hint, this.caretX + 4, y + 1);
			}
		}
	}
}
