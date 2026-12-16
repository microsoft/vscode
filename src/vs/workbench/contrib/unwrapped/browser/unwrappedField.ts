/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';

/** The story card's design size. The card scales as a whole to fit its host. */
export const unwrappedCardWidth = 378;
export const unwrappedCardHeight = 660;
export const unwrappedCellWidth = 9;
export const unwrappedCellHeight = 12;
export const unwrappedCols = Math.floor(unwrappedCardWidth / unwrappedCellWidth);
export const unwrappedRows = Math.floor(unwrappedCardHeight / unwrappedCellHeight);

/** Colors a glyph can take. The page accent changes from page to page; the rest come from the theme's chart colors. */
export type UnwrappedTone = 'accent' | 'fg' | 'muted' | 'add' | 'remove' | 'gold' | 'blue' | 'purple' | 'green' | 'orange' | 'red';

export type UnwrappedPalette = Readonly<Record<UnwrappedTone, string>>;

/** One character in the field. Scenes fill a shared instance per cell, so nothing is allocated per frame. */
export interface IUnwrappedGlyph {
	ch: string;
	/** Opacity from 0 to 1. */
	a: number;
	tone: UnwrappedTone;
}

export interface IUnwrappedSceneContext {
	/** The cell under the pointer, when it is over the card. */
	readonly pointer: { readonly c: number; readonly r: number } | undefined;
	/** Show the settled composition without ambient motion. */
	readonly reduced: boolean;
}

/** A point on the card, in card pixels. */
export interface IUnwrappedPoint {
	readonly x: number;
	readonly y: number;
}

/** What a page's toy can do beyond the field itself. */
export interface IUnwrappedEffects {
	/** Shakes the card, from a nudge (0.3) to a thump (1). */
	shake(strength?: number): void;
	/** Runs a callback later, unless the page changes first. */
	later(ms: number, callback: () => void): void;
	/** Tells screen readers what just happened, for moments that aren't the result of a key press. */
	announce?(message: string): void;
	/** Changes what the hint at the foot of the card says, or puts back the toy's own label. */
	hint?(label?: string): void;
	/** Holds the story on this page while a game runs, and lets it move on again after. */
	hold?(held: boolean): void;
}

/** A game on a page: while it runs, the arrow keys steer instead of turning the page. */
export interface IUnwrappedGame {
	/** Whether the game wants the arrow keys and clicks right now. */
	readonly capturesKeys: boolean;
	steer(direction: IUnwrappedPoint): void;
	/** Steers toward a cell that was clicked or tapped, for people playing without a keyboard. */
	point?(c: number, r: number): void;
	/** Ends a game early, as Escape does. */
	stop(): void;
}

/** A page's toy: what clicking its artwork does, made from the page's own data. */
export interface IUnwrappedToy {
	/** The button's label, such as "Flip the hourglass". */
	readonly label: string;
	readonly icon: ThemeIcon;
	/** Whether a click on this cell plays the toy instead of turning the page. */
	hit(c: number, r: number): boolean;
	/** A key that plays it too: Save is Ctrl+S, or Cmd+S on macOS. */
	readonly key?: 'save';
	/**
	 * Plays the toy `t` milliseconds into the page, at the clicked point, or from its own spot when the button or the
	 * keyboard plays it. Returns a short description to announce, if there is something to say.
	 */
	play(field: UnwrappedField, effects: IUnwrappedEffects, t: number, at?: IUnwrappedPoint): string | undefined;
}

/** A page's artwork, drawn as a pure function of cell and time so it can be replayed, frozen and transitioned. */
export interface IUnwrappedScene {
	/** Fills `out` for the cell at column `c` and row `r`, `t` milliseconds into the page. Returns false when the cell is empty. */
	glyph(c: number, r: number, t: number, out: IUnwrappedGlyph, context: IUnwrappedSceneContext): boolean;
	/** Time after which only ambient motion remains. Reduced motion and fixtures show this moment. */
	readonly settle: number;
	/** Whether the scene keeps moving after it settles. */
	readonly ambient?: boolean;
	/** The 0s and 1s carry data, such as one bit per day, so hovering must never flip them. */
	readonly stableBits?: boolean;
	/** A short description of the cell under the pointer, such as a day and its count. */
	describe?(c: number, r: number): string | undefined;
	/** The surface height at a column, in rows, for anything that rides on the scene. */
	surface?(c: number, t: number, reduced: boolean): number;
	/** The page's toy, if it has one. */
	readonly toy?: IUnwrappedToy;
	/** Whether a quick pointer can kick this cell's bit loose, like confetti on the floor. */
	kickable?(c: number, r: number): boolean;
	/** Runs once a frame before any cell is drawn, for scenes that keep state of their own, like a game. */
	frame?(t: number, field: UnwrappedField): void;
	/** The page's game, if it has one. */
	readonly game?: IUnwrappedGame;
}

/** A bit flying to its cell in the next scene. The scene draws the cell once it lands. */
interface IFlight {
	readonly x0: number;
	readonly y0: number;
	readonly cx: number;
	readonly cy: number;
	readonly x1: number;
	readonly y1: number;
	readonly start: number;
	readonly duration: number;
	readonly ch: string;
	readonly tone: UnwrappedTone;
	readonly a: number;
}

interface IParticle {
	x: number;
	y: number;
	vx: number;
	vy: number;
	ch: string;
	tone: UnwrappedTone;
	born: number;
	life: number;
	gravity: number;
	/** Share of its speed a particle keeps every 16 milliseconds. */
	drag: number;
	/** Share of its speed kept by a bounce off the floor; 0 falls through it. */
	bounce: number;
	alpha: number;
	/** Flips between 0 and 1 as it flies. */
	flicker: boolean;
	flight?: IFlight;
	/** Bursts into a firework at the top of its climb. */
	rocket?: { readonly size: number; readonly tones: readonly UnwrappedTone[] };
}

type IParticleInit = Partial<IParticle> & Pick<IParticle, 'x' | 'y'>;

interface ISample {
	readonly index: number;
	readonly x: number;
	readonly y: number;
	readonly ch: string;
	readonly tone: UnwrappedTone;
	readonly a: number;
}

export interface IUnwrappedMorphOptions {
	/** Scene time the bits fly to; the scene carries on from there. Defaults to its settled moment. */
	readonly at?: number;
	/** About how long each bit flies, in milliseconds. */
	readonly duration?: number;
	/** How far bits rise above a straight path, in pixels, like a fountain. */
	readonly arc?: number;
	/** Spread of start times from the top of the card to the bottom, in milliseconds. */
	readonly stagger?: number;
	/** Where bits come from when the current scene has none. */
	readonly from?: IUnwrappedPoint;
	/** Bits no target takes fly in too and vanish, instead of falling away. */
	readonly gather?: boolean;
	/** Runs after the current bits are taken and before the new scene is sampled, so a scene can change its own state in between. */
	readonly prepare?: () => void;
}

const transitionCellDuration = 260;
const hoverRadius = 4;
const pushRadius = 4.5;
const maxParticles = 1800;
/** Bouncing bits land here by default, a little above the bottom edge of the card. */
const defaultFloor = unwrappedCardHeight - 10;

function easeInOutCubic(k: number): number {
	return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

function bit(): string {
	return Math.random() < 0.5 ? '0' : '1';
}

/**
 * Pairs each target with a source so bits keep their place around the shape as it changes: both sets are ordered by
 * angle around their own middle, then targets take sources in step. Returns the source for each target, or -1 when
 * there are no sources, and the sources no target took.
 */
export function unwrappedMorphPairs(sources: readonly IUnwrappedPoint[], targets: readonly IUnwrappedPoint[]): { readonly pairs: readonly number[]; readonly left: readonly number[] } {
	if (!sources.length) {
		return { pairs: targets.map(() => -1), left: [] };
	}
	const order = (points: readonly IUnwrappedPoint[]) => {
		let cx = 0;
		let cy = 0;
		for (const point of points) {
			cx += point.x / points.length;
			cy += point.y / points.length;
		}
		return points
			.map((point, index) => ({ index, angle: Math.atan2(point.y - cy, point.x - cx), distance: Math.hypot(point.x - cx, point.y - cy) }))
			.sort((a, b) => a.angle - b.angle || a.distance - b.distance)
			.map(entry => entry.index);
	};
	const sourceOrder = order(sources);
	const targetOrder = order(targets);
	const pairs = new Array<number>(targets.length);
	const used = new Uint8Array(sources.length);
	for (let k = 0; k < targetOrder.length; k++) {
		const source = sourceOrder[Math.floor(k * sourceOrder.length / targetOrder.length)];
		pairs[targetOrder[k]] = source;
		used[source] = 1;
	}
	const left: number[] = [];
	for (let i = 0; i < sources.length; i++) {
		if (!used[i]) {
			left.push(i);
		}
	}
	return { pairs, left };
}

/** The upward speed, in pixels per millisecond, that carries a rocket from `fromY` up to `toY` under `gravity`. */
export function unwrappedLaunchSpeed(fromY: number, toY: number, gravity: number): number {
	return -Math.sqrt(2 * gravity * Math.max(0, fromY - toY));
}

/** Deterministic noise in [0, 1) for a cell, so flicker and transitions are stable between frames. */
export function unwrappedNoise(c: number, r: number, seed = 0): number {
	let h = Math.imul(c + 1, 374761393) ^ Math.imul(r + 1, 668265263) ^ Math.imul(seed + 1, 1274126177);
	h = Math.imul(h ^ (h >>> 13), 1103515245);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Characters the field draws itself instead of with the font: blocks fill their cell, and box-drawing lines and
 * commit dots join their neighbors the way a terminal draws them. Written as escapes so the source stays ASCII.
 */
export const unwrappedChars = {
	full: '\u2588',
	dark: '\u2593',
	medium: '\u2592',
	light: '\u2591',
	square: '\u25a0',
	half: '\u258c',
	horizontal: '\u2500',
	vertical: '\u2502',
	teeRight: '\u251c',
	teeLeft: '\u2524',
	arcDownRight: '\u256d',
	arcDownLeft: '\u256e',
	arcUpRight: '\u2570',
	arcUpLeft: '\u256f',
	commit: '\u25cf',
	cornerUpRight: '\u2514',
	minus: '\u2212',
	check: '\u2713',
	middleDot: '\u00b7',
	ellipsis: '\u2026',
} as const;

const blocks = new Map<string, number>([[unwrappedChars.full, 1], [unwrappedChars.square, 1], [unwrappedChars.half, 1], [unwrappedChars.dark, 0.72], [unwrappedChars.medium, 0.45], [unwrappedChars.light, 0.22]]);
const lines = new Set<string>([unwrappedChars.horizontal, unwrappedChars.vertical, unwrappedChars.teeRight, unwrappedChars.teeLeft, unwrappedChars.arcDownRight, unwrappedChars.arcDownLeft, unwrappedChars.arcUpRight, unwrappedChars.arcUpLeft, unwrappedChars.commit]);

/**
 * Draws the characters the field paints as shapes rather than text: shade blocks as filled cells, and box-drawing lines
 * and commits as strokes, at `x`, `y` in card pixels. Returns false for any other character.
 */
export function drawUnwrappedShape(context: CanvasRenderingContext2D, x: number, y: number, ch: string, color: string, alpha: number, device: number): boolean {
	const shade = blocks.get(ch);
	if (shade !== undefined) {
		context.globalAlpha = alpha * shade;
		context.fillStyle = color;
		if (ch === unwrappedChars.square) {
			context.fillRect(Math.round((x + 2) * device), Math.round((y + 3) * device), Math.round((unwrappedCellWidth - 4) * device), Math.round((unwrappedCellHeight - 6) * device));
		} else if (ch === unwrappedChars.half) {
			context.fillRect(Math.round((x + 1) * device), Math.round((y + 1) * device), Math.round((unwrappedCellWidth - 3) * device), Math.round((unwrappedCellHeight - 1) * device));
		} else {
			context.fillRect(Math.round((x + 0.5) * device), Math.round((y + 2) * device), Math.round((unwrappedCellWidth - 1) * device), Math.round((unwrappedCellHeight - 4) * device));
		}
		return true;
	}
	if (lines.has(ch)) {
		drawLine(context, x, y, ch, color, alpha, device);
		return true;
	}
	return false;
}

function drawLine(context: CanvasRenderingContext2D, x: number, y: number, ch: string, color: string, alpha: number, device: number): void {
	const w = unwrappedCellWidth;
	const h = unwrappedCellHeight;
	const cx = (x + w / 2) * device;
	const cy = (y + h / 2) * device;
	const left = x * device;
	const right = (x + w) * device;
	const top = y * device;
	const bottom = (y + h) * device;
	context.globalAlpha = alpha;
	context.fillStyle = color;
	context.strokeStyle = color;
	context.lineWidth = 1.5 * device;
	context.lineCap = 'butt';
	context.beginPath();
	switch (ch) {
		case unwrappedChars.commit:
			// A commit on its lane, as in `git log --graph`: the line runs through the dot.
			context.moveTo(cx, top);
			context.lineTo(cx, bottom);
			context.stroke();
			context.beginPath();
			context.arc(cx, cy, 3 * device, 0, Math.PI * 2);
			context.fill();
			return;
		case unwrappedChars.horizontal:
			context.moveTo(left, cy);
			context.lineTo(right, cy);
			break;
		case unwrappedChars.vertical:
			context.moveTo(cx, top);
			context.lineTo(cx, bottom);
			break;
		case unwrappedChars.teeRight:
		case unwrappedChars.teeLeft:
			context.moveTo(cx, top);
			context.lineTo(cx, bottom);
			context.moveTo(cx, cy);
			context.lineTo(ch === unwrappedChars.teeRight ? right : left, cy);
			break;
		case unwrappedChars.arcDownRight:
			context.moveTo(right, cy);
			context.quadraticCurveTo(cx, cy, cx, bottom);
			break;
		case unwrappedChars.arcDownLeft:
			context.moveTo(left, cy);
			context.quadraticCurveTo(cx, cy, cx, bottom);
			break;
		case unwrappedChars.arcUpRight:
			context.moveTo(cx, top);
			context.quadraticCurveTo(cx, cy, right, cy);
			break;
		case unwrappedChars.arcUpLeft:
			context.moveTo(cx, top);
			context.quadraticCurveTo(cx, cy, left, cy);
			break;
	}
	context.stroke();
}

/**
 * The material every page is made of: a grid of monospace characters drawn on a canvas, plus bits that fly free of it.
 * Pages swap scenes, and the bits of one page fly into the next, fall away or sweep through, so loading, transitions
 * and results are one material changing state.
 */
export class UnwrappedField extends Disposable {

	readonly canvas: HTMLCanvasElement;
	private readonly context: CanvasRenderingContext2D | null;
	private readonly frame = this._register(new MutableDisposable());
	private readonly heat = new Float32Array(unwrappedCols * unwrappedRows);
	private readonly push = new Float32Array(unwrappedCols * unwrappedRows);
	/** When each cell's bit lands during a morph; the scene does not draw a cell before its bit arrives. */
	private readonly landing = new Float64Array(unwrappedCols * unwrappedRows);
	/** Until when each cell's bit is off kicked somewhere. */
	private readonly kicked = new Float64Array(unwrappedCols * unwrappedRows);
	private particles: IParticle[] = [];
	private readonly atlas = new Map<string, HTMLCanvasElement>();
	private readonly glyph: IUnwrappedGlyph = { ch: '', a: 0, tone: 'accent' };
	private readonly previousGlyph: IUnwrappedGlyph = { ch: '', a: 0, tone: 'accent' };
	private scene: IUnwrappedScene | undefined;
	private previous: { scene: IUnwrappedScene; start: number } | undefined;
	private sceneStart = 0;
	private transitionStart = 0;
	private morphAt = 0;
	private morphEnd = 0;
	private busyUntil = 0;
	private floor = defaultFloor;
	private frozen = false;
	private visible = true;
	private pointer: { x: number; y: number; time: number } | undefined;
	private pushFrom: IUnwrappedPoint = { x: 0, y: 0 };
	private lastFrame = 0;
	private palette: UnwrappedPalette | undefined;
	private scale = 1;
	private ratio = 1;
	private readonly fontFamily = EDITOR_FONT_DEFAULTS.fontFamily;

	constructor(
		parent: HTMLElement,
		private readonly reduced: () => boolean,
		private readonly onDidRender: (now: number) => void = () => { },
	) {
		super();
		this.canvas = DOM.append(parent, DOM.$<HTMLCanvasElement>('canvas.unwrapped-field', { 'aria-hidden': 'true' }));
		this.context = this.canvas.getContext('2d');
	}

	/** The card's current scale; the canvas keeps one device pixel per screen pixel. */
	setScale(scale: number): void {
		const ratio = DOM.getWindow(this.canvas).devicePixelRatio || 1;
		if (scale === this.scale && ratio === this.ratio && this.canvas.width) {
			return;
		}
		this.scale = scale;
		this.ratio = ratio;
		this.canvas.width = Math.round(unwrappedCardWidth * scale * ratio);
		this.canvas.height = Math.round(unwrappedCardHeight * scale * ratio);
		this.atlas.clear();
		this.render();
	}

	setPalette(palette: UnwrappedPalette): void {
		this.palette = palette;
		this.atlas.clear();
		this.render();
	}

	/** Whether motion is off, because the person prefers it or the field is frozen for a still. */
	get reducedMotion(): boolean {
		return this.reduced() || this.frozen;
	}

	/** Shows a scene. Cells sweep from the previous scene into this one unless `instant` is set or motion is reduced. */
	show(scene: IUnwrappedScene, instant = false): void {
		const now = this.now();
		this.previous = this.scene && !instant && !this.reducedMotion ? { scene: this.scene, start: this.sceneStart } : undefined;
		this.setScene(scene, now, now);
		this.render();
	}

	/**
	 * The bits of the current scene fly into the next one: each lands on a cell of the new artwork, and the new scene
	 * carries on from there. Bits with nowhere to go fall away.
	 */
	morph(scene: IUnwrappedScene, options: IUnwrappedMorphOptions = {}): void {
		if (this.reducedMotion || !this.scene) {
			this.show(scene, true);
			return;
		}
		const now = this.now();
		const sources: ISample[] = [...this.sample(this.scene, this.sceneTime, now)];
		// Bits still on their way from an earlier morph set off again from where they are.
		for (const particle of this.particles) {
			if (particle.flight) {
				const at = this.flightPosition(particle, now);
				sources.push({ index: -1, x: at.x, y: at.y, ch: particle.ch, tone: particle.tone, a: particle.alpha });
			}
		}
		this.particles = this.particles.filter(particle => !particle.flight);
		options.prepare?.();
		const at = options.at ?? scene.settle;
		const targets = this.sample(scene, at);
		if (!sources.length) {
			const from = options.from ?? { x: unwrappedCardWidth / 2, y: unwrappedCardHeight / 2 };
			sources.push({ index: -1, x: from.x, y: from.y, ch: '1', tone: 'accent', a: 1 });
		}
		const { pairs, left } = unwrappedMorphPairs(sources, targets);
		const duration = options.duration ?? 900;
		const arc = options.arc ?? 30;
		const stagger = options.stagger ?? 260;
		let end = now;
		this.landing.fill(0);
		targets.forEach((target, j) => {
			if (this.particles.length >= maxParticles) {
				return;
			}
			const source = sources[Math.max(0, pairs[j])];
			const start = now + stagger * (target.y / unwrappedCardHeight) + Math.random() * 140;
			const flightTime = duration * (0.75 + Math.random() * 0.5);
			const length = Math.hypot(target.x - source.x, target.y - source.y) || 1;
			const bend = (Math.random() - 0.5) * Math.min(80, length * 0.5);
			this.spawn({
				x: source.x, y: source.y, ch: source.ch, tone: source.tone, alpha: source.a, born: now, life: start + flightTime - now + 100,
				flight: {
					x0: source.x, y0: source.y,
					cx: (source.x + target.x) / 2 - (target.y - source.y) / length * bend,
					cy: (source.y + target.y) / 2 + (target.x - source.x) / length * bend - arc * (0.6 + Math.random() * 0.8),
					x1: target.x, y1: target.y, start, duration: flightTime, ch: target.ch, tone: target.tone, a: target.a,
				},
			});
			this.landing[target.index] = start + flightTime;
			end = Math.max(end, start + flightTime);
		});
		for (const i of left) {
			const source = sources[i];
			if (options.gather && targets.length) {
				const target = targets[i % targets.length];
				const flightTime = duration * (0.6 + Math.random() * 0.4);
				this.spawn({
					x: source.x, y: source.y, ch: source.ch, tone: source.tone, alpha: source.a, born: now, life: flightTime + 50,
					flight: { x0: source.x, y0: source.y, cx: (source.x + target.x) / 2, cy: (source.y + target.y) / 2 - arc, x1: target.x, y1: target.y, start: now + Math.random() * 120, duration: flightTime, ch: target.ch, tone: target.tone, a: 0 },
				});
			} else {
				this.spawn({ x: source.x, y: source.y, vx: (Math.random() - 0.5) * 0.08, vy: -Math.random() * 0.1, ch: this.toBit(source.ch), tone: source.tone, alpha: source.a, life: 700 + Math.random() * 300, gravity: 0.0011, flicker: true });
			}
		}
		this.previous = undefined;
		this.morphAt = at;
		this.morphEnd = end;
		this.scene = scene;
		this.sceneStart = end - at;
		this.transitionStart = now;
		this.kicked.fill(0);
		this.render();
	}

	/** The current scene's bits fall away while the next scene builds in their place. */
	drop(scene: IUnwrappedScene): void {
		if (this.reducedMotion || !this.scene) {
			this.show(scene, true);
			return;
		}
		const now = this.now();
		for (const sample of this.sample(this.scene, this.sceneTime, now)) {
			if (this.particles.length >= maxParticles) {
				break;
			}
			this.spawn({
				x: sample.x, y: sample.y, vx: (Math.random() - 0.5) * 0.07, vy: -Math.random() * 0.09,
				ch: this.toBit(sample.ch), tone: sample.tone, alpha: sample.a,
				life: 650 + Math.random() * 450, gravity: 0.0012, drag: 0.99, flicker: true,
			});
		}
		// The falling bits clear the stage a beat before the next scene starts to build.
		this.previous = undefined;
		this.setScene(scene, now + 160, now);
		this.render();
	}

	private setScene(scene: IUnwrappedScene, start: number, now: number): void {
		this.particles = this.particles.filter(particle => !particle.flight);
		this.scene = scene;
		this.sceneStart = start;
		this.transitionStart = now;
		this.morphEnd = 0;
		this.landing.fill(0);
		this.kicked.fill(0);
	}

	/** Restarts the current scene's own animation without a transition. */
	replay(): void {
		this.sceneStart = this.now();
		this.morphEnd = 0;
		this.render();
	}

	/** Holds every scene at its settled moment, for fixtures and stills. */
	freeze(frozen: boolean): void {
		this.frozen = frozen;
		this.particles = [];
		this.render();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.render();
	}

	/** Moves the ground that bouncing bits land on, in card coordinates, so a line of text under the art stays clear. */
	setFloor(y?: number): void {
		this.floor = y ?? defaultFloor;
	}

	/** Keeps drawing for a while, such as when a toy changes a scene that would otherwise rest. */
	animateFor(ms: number): void {
		this.busyUntil = Math.max(this.busyUntil, this.now() + ms);
		this.render();
	}

	/** Moves the hover point, in card coordinates; undefined when the pointer leaves the card. A quick pointer kicks loose bits. */
	setPointer(x: number | undefined, y?: number): void {
		const now = this.now();
		if (x === undefined || y === undefined) {
			this.pointer = undefined;
			this.render();
			return;
		}
		const last = this.pointer;
		this.pointer = { x, y, time: now };
		if (last && this.scene?.kickable && !this.reducedMotion) {
			const dt = Math.max(1, now - last.time);
			const vx = (x - last.x) / dt;
			const vy = (y - last.y) / dt;
			if (Math.hypot(vx, vy) > 0.3) {
				this.kick(last, { x, y }, vx, vy, now);
			}
		}
		this.render();
	}

	get pointerCell(): { readonly c: number; readonly r: number } | undefined {
		return this.pointer ? { c: Math.floor(this.pointer.x / unwrappedCellWidth), r: Math.floor(this.pointer.y / unwrappedCellHeight) } : undefined;
	}

	/** Time into the current scene, as the scene sees it. */
	get sceneTime(): number {
		if (this.reducedMotion) {
			return this.scene?.settle ?? 0;
		}
		const now = this.now();
		return now < this.morphEnd ? this.morphAt : now - this.sceneStart;
	}

	/** Throws characters from a point, in card coordinates, like confetti made of bits. */
	burst(x: number, y: number, count: number, tones: readonly UnwrappedTone[], options: { speed?: number; spread?: number; up?: number; chars?: string; bounce?: number; life?: number } = {}): void {
		if (this.reducedMotion) {
			return;
		}
		const speed = options.speed ?? 0.32;
		const chars = options.chars ?? '01';
		for (let i = 0; i < count && this.particles.length < maxParticles; i++) {
			const angle = Math.random() * Math.PI * 2;
			const velocity = speed * (0.35 + Math.random() * 0.65);
			this.spawn({
				x: x + (Math.random() - 0.5) * (options.spread ?? 8),
				y: y + (Math.random() - 0.5) * (options.spread ?? 8),
				vx: Math.cos(angle) * velocity,
				vy: Math.sin(angle) * velocity - (options.up ?? 0.18),
				ch: chars[Math.floor(Math.random() * chars.length)],
				tone: tones[i % tones.length],
				life: (options.life ?? 900) + Math.random() * 900,
				bounce: options.bounce ?? 0,
				flicker: chars === '01',
			});
		}
		this.render();
	}

	/** A fan of bits that pops up off a point and fades, like sparks off a match: the website's spotlight sparks. */
	sparks(x: number, y: number, tones: readonly UnwrappedTone[], count = 9): void {
		if (this.reducedMotion) {
			return;
		}
		const now = this.now();
		for (let i = 0; i < count && this.particles.length < maxParticles; i++) {
			const angle = (-165 + 150 * i / Math.max(1, count - 1) + (Math.random() - 0.5) * 16) * Math.PI / 180;
			const speed = 0.11 + Math.random() * 0.08;
			this.spawn({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed * 0.9, ch: bit(), tone: tones[i % tones.length], born: now + Math.random() * 140, life: 1150, gravity: 0, drag: 0.955, flicker: true });
		}
		this.render();
	}

	/** Fires confetti made of bits from a point at an angle, in radians, such as from a corner of the card. */
	cannon(x: number, y: number, angle: number, count: number, tones: readonly UnwrappedTone[], options: { speed?: number; spread?: number; delay?: number } = {}): void {
		if (this.reducedMotion) {
			return;
		}
		const now = this.now();
		const speed = options.speed ?? 0.62;
		const spread = options.spread ?? 0.7;
		for (let i = 0; i < count && this.particles.length < maxParticles; i++) {
			const a = angle + (Math.random() - 0.5) * spread;
			const v = speed * (0.45 + Math.random() * 0.65);
			this.spawn({
				x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, ch: bit(), tone: tones[i % tones.length],
				born: now + (options.delay ?? 0) + Math.random() * 90, life: 1900 + Math.random() * 1100,
				gravity: 0.00055, drag: 0.982, bounce: 0.32, flicker: true,
			});
		}
		this.render();
	}

	/** Launches a rocket of bits from the bottom of the card that bursts into a firework at height `y`. */
	firework(x: number, y: number, options: { tones?: readonly UnwrappedTone[]; size?: number; delay?: number; fromY?: number } = {}): void {
		if (this.reducedMotion) {
			return;
		}
		const fromY = options.fromY ?? unwrappedCardHeight - 14;
		const gravity = 0.0005;
		const tones = options.tones?.length ? options.tones : ['blue', 'purple', 'gold'] as const;
		this.spawn({
			x: x + (Math.random() - 0.5) * 6, y: fromY, vx: (Math.random() - 0.5) * 0.02,
			vy: unwrappedLaunchSpeed(fromY, Math.min(y, fromY - 24), gravity),
			ch: '1', tone: tones[0], born: this.now() + (options.delay ?? 0), life: 5000, gravity, drag: 1,
			rocket: { size: options.size ?? 64, tones },
		});
		this.render();
	}

	/** Lifts the current scene's matching cells off the grid as particles, such as a ribbon flying off a gift. */
	shatter(filter: (glyph: IUnwrappedGlyph, c: number, r: number) => boolean, from: IUnwrappedPoint, speed = 0.3, options: { gravity?: number; bounce?: number; hide?: number } = {}): void {
		const scene = this.scene;
		if (!scene || this.reducedMotion) {
			return;
		}
		const now = this.now();
		const t = this.sceneTime;
		const context = { pointer: undefined, reduced: false };
		for (let r = 0; r < unwrappedRows; r++) {
			for (let c = 0; c < unwrappedCols; c++) {
				if (this.particles.length >= maxParticles || !scene.glyph(c, r, t, this.glyph, context) || !filter(this.glyph, c, r)) {
					continue;
				}
				const x = c * unwrappedCellWidth;
				const y = r * unwrappedCellHeight;
				const dx = x - from.x;
				const dy = y - from.y;
				const distance = Math.max(1, Math.hypot(dx, dy));
				const velocity = speed * (0.6 + Math.random() * 0.6);
				if (options.hide) {
					this.kicked[r * unwrappedCols + c] = now + options.hide;
				}
				this.spawn({
					x, y,
					vx: dx / distance * velocity + (Math.random() - 0.5) * 0.08,
					vy: dy / distance * velocity - 0.12 - Math.random() * 0.1,
					ch: this.toBit(this.glyph.ch),
					tone: this.glyph.tone,
					life: 700 + Math.random() * 700,
					gravity: options.gravity ?? 0.0005,
					bounce: options.bounce ?? 0,
					flicker: true,
				});
			}
		}
		this.render();
	}

	/** Bits of kickable cells along the pointer's path fly off the way it moved, and land back a moment later. */
	private kick(from: IUnwrappedPoint, to: IUnwrappedPoint, vx: number, vy: number, now: number): void {
		const scene = this.scene;
		if (!scene?.kickable) {
			return;
		}
		const t = this.sceneTime;
		const context = { pointer: undefined, reduced: false };
		const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / unwrappedCellWidth) + 1;
		for (let step = 0; step <= steps; step++) {
			const x = from.x + (to.x - from.x) * step / steps;
			const y = from.y + (to.y - from.y) * step / steps;
			const c0 = Math.floor(x / unwrappedCellWidth);
			const r0 = Math.floor(y / unwrappedCellHeight);
			for (let r = r0 - 1; r <= r0 + 1; r++) {
				for (let c = c0 - 1; c <= c0 + 1; c++) {
					if (r < 0 || r >= unwrappedRows || c < 0 || c >= unwrappedCols || this.particles.length >= maxParticles) {
						continue;
					}
					const index = r * unwrappedCols + c;
					if (this.kicked[index] > now || !scene.kickable(c, r) || !scene.glyph(c, r, t, this.glyph, context)) {
						continue;
					}
					this.kicked[index] = now + 1300 + Math.random() * 500;
					this.spawn({
						x: c * unwrappedCellWidth, y: r * unwrappedCellHeight,
						vx: vx * (0.35 + Math.random() * 0.4) + (Math.random() - 0.5) * 0.08,
						vy: Math.min(vy * 0.5, 0) - 0.18 - Math.random() * 0.2,
						ch: this.glyph.ch, tone: this.glyph.tone, alpha: this.glyph.a,
						life: 1200 + Math.random() * 500, gravity: 0.0009, drag: 0.985, bounce: 0.35, flicker: true,
					});
				}
			}
		}
	}

	private spawn(init: IParticleInit): IParticle {
		const particle: IParticle = {
			vx: 0, vy: 0, ch: '1', tone: 'accent', born: this.now(), life: 1000, gravity: 0.00042, drag: 0.968, bounce: 0, alpha: 1, flicker: false,
			...init,
		};
		this.particles.push(particle);
		return particle;
	}

	private toBit(ch: string): string {
		return ch === '0' || ch === '1' ? ch : bit();
	}

	/** The cells a scene draws at a moment, as points on the card. */
	private sample(scene: IUnwrappedScene, t: number, now?: number): ISample[] {
		const out: ISample[] = [];
		const context = { pointer: undefined, reduced: false };
		for (let r = 0; r < unwrappedRows; r++) {
			for (let c = 0; c < unwrappedCols; c++) {
				const index = r * unwrappedCols + c;
				if (now !== undefined && (this.landing[index] > now || this.kicked[index] > now)) {
					continue;
				}
				if (scene.glyph(c, r, t, this.glyph, context) && this.glyph.a > 0.05) {
					out.push({ index, x: c * unwrappedCellWidth, y: r * unwrappedCellHeight, ch: this.glyph.ch, tone: this.glyph.tone, a: this.glyph.a });
				}
			}
		}
		return out;
	}

	private flightPosition(particle: IParticle, now: number): IUnwrappedPoint {
		const flight = particle.flight;
		if (!flight) {
			return particle;
		}
		const e = easeInOutCubic(Math.max(0, Math.min(1, (now - flight.start) / flight.duration)));
		const u = 1 - e;
		return {
			x: u * u * flight.x0 + 2 * u * e * flight.cx + e * e * flight.x1,
			y: u * u * flight.y0 + 2 * u * e * flight.cy + e * e * flight.y1,
		};
	}

	/** A rocket bursts at the top of its climb into a ring or a ball of bits, with a few sparkles. */
	private explode(rocket: IParticle): void {
		const { size, tones } = rocket.rocket!;
		const ring = Math.random() < 0.5;
		const scale = size > 80 ? 1.25 : 1;
		for (let i = 0; i < size && this.particles.length < maxParticles; i++) {
			const angle = (i / size) * Math.PI * 2 + Math.random() * 0.25;
			const speed = (ring ? 0.16 + Math.random() * 0.02 : 0.04 + Math.sqrt(Math.random()) * 0.15) * scale;
			this.spawn({
				x: rocket.x, y: rocket.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 0.02,
				ch: bit(), tone: tones[i % tones.length], life: 1100 + Math.random() * 700, gravity: 0.00016, drag: 0.972, flicker: true,
			});
		}
		for (let i = 0; i < 6 && this.particles.length < maxParticles; i++) {
			const angle = Math.random() * Math.PI * 2;
			this.spawn({ x: rocket.x, y: rocket.y, vx: Math.cos(angle) * 0.05, vy: Math.sin(angle) * 0.05, ch: i % 2 ? '+' : '*', tone: 'fg', life: 700 + Math.random() * 300, gravity: 0.0001, drag: 0.96 });
		}
	}

	private now(): number {
		return DOM.getWindow(this.canvas).performance.now();
	}

	/** Draws a frame now and keeps drawing while anything moves. */
	render(): void {
		if (this.frame.value) {
			return;
		}
		this.frame.value = DOM.scheduleAtNextAnimationFrame(DOM.getWindow(this.canvas), () => {
			this.frame.clear();
			const moving = this.draw();
			if (moving && this.visible && !this.reducedMotion) {
				this.render();
			}
		});
	}

	/** Draws one frame. Returns whether anything is still moving. */
	private draw(): boolean {
		const context = this.context;
		const scene = this.scene;
		const palette = this.palette;
		if (!context || !scene || !palette || !this.canvas.width) {
			return false;
		}
		const now = this.now();
		const elapsed = this.lastFrame ? Math.min(64, now - this.lastFrame) : 16;
		this.lastFrame = now;
		const reduced = this.reducedMotion;
		const morphing = !reduced && now < this.morphEnd;
		const t = reduced ? scene.settle : morphing ? this.morphAt : now - this.sceneStart;
		scene.frame?.(t, this);
		const pointerCell = this.pointerCell;
		const sceneContext: IUnwrappedSceneContext = { pointer: pointerCell, reduced };
		const device = this.scale * this.ratio;
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, this.canvas.width, this.canvas.height);

		// Hover leaves a short trail of warmth, and nudges bits aside, both fading on their own.
		let warm = false;
		for (let i = 0; i < this.heat.length; i++) {
			if (this.heat[i] > 0) {
				this.heat[i] = Math.max(0, this.heat[i] - elapsed / 650);
				warm ||= this.heat[i] > 0;
			}
			if (this.push[i] > 0) {
				this.push[i] = Math.max(0, this.push[i] - elapsed / 450);
				warm ||= this.push[i] > 0;
			}
		}
		// Cells that are read one by one, like days, stay put under the pointer.
		const pushable = !reduced && !scene.describe;
		if (pointerCell && !reduced) {
			for (let r = Math.max(0, pointerCell.r - hoverRadius); r <= Math.min(unwrappedRows - 1, pointerCell.r + hoverRadius); r++) {
				for (let c = Math.max(0, pointerCell.c - hoverRadius); c <= Math.min(unwrappedCols - 1, pointerCell.c + hoverRadius); c++) {
					const distance = Math.hypot(c - pointerCell.c, (r - pointerCell.r) * 1.3);
					const index = r * unwrappedCols + c;
					this.heat[index] = Math.max(this.heat[index], 1 - distance / hoverRadius);
				}
			}
			if (pushable && this.pointer) {
				this.pushFrom = this.pointer;
				const reach = Math.ceil(pushRadius);
				for (let r = Math.max(0, pointerCell.r - reach); r <= Math.min(unwrappedRows - 1, pointerCell.r + reach); r++) {
					for (let c = Math.max(0, pointerCell.c - reach); c <= Math.min(unwrappedCols - 1, pointerCell.c + reach); c++) {
						const distance = Math.hypot(c - pointerCell.c, (r - pointerCell.r) * 1.3);
						const index = r * unwrappedCols + c;
						this.push[index] = Math.max(this.push[index], 1 - distance / pushRadius);
					}
				}
			}
			warm = true;
		}

		const previous = this.previous && !reduced ? this.previous : undefined;
		let transitioning = morphing;
		for (let r = 0; r < unwrappedRows; r++) {
			for (let c = 0; c < unwrappedCols; c++) {
				const index = r * unwrappedCols + c;
				// A cell whose bit is still flying in, or was kicked away, waits for it.
				if ((morphing && this.landing[index] > now) || this.kicked[index] > now) {
					transitioning = true;
					continue;
				}
				let k = 1;
				if (previous) {
					const delay = c * 7 + r * 3 + unwrappedNoise(c, r, 7) * 60;
					k = Math.max(0, Math.min(1, (now - this.transitionStart - delay) / transitionCellDuration));
					transitioning ||= k < 1;
				}
				const hasNext = scene.glyph(c, r, t, this.glyph, sceneContext);
				let glyph: IUnwrappedGlyph | undefined = hasNext ? this.glyph : undefined;
				let alpha = hasNext ? this.glyph.a : 0;
				if (previous && k < 1) {
					const hasPrevious = previous.scene.glyph(c, r, now - previous.start, this.previousGlyph, sceneContext);
					if (k < 0.5) {
						glyph = hasPrevious ? this.previousGlyph : undefined;
						alpha = hasPrevious ? this.previousGlyph.a * (1 - k * 2) : 0;
					} else {
						alpha *= k * 2 - 1;
					}
					// The cell passes through a bit on its way, so one material changes state.
					if ((hasPrevious || hasNext) && k > 0.25 && k < 0.75) {
						const flick = unwrappedNoise(c, r, Math.floor(now / 90)) < 0.5 ? '0' : '1';
						this.drawGlyph(context, c, r, flick, 'accent', 0.55 * Math.sin((k - 0.25) * 2 * Math.PI), device);
						continue;
					}
				}
				const heat = this.heat[index];
				let x = c * unwrappedCellWidth;
				let y = r * unwrappedCellHeight;
				const push = pushable ? this.push[index] : 0;
				if (push > 0) {
					const dx = x + unwrappedCellWidth / 2 - this.pushFrom.x;
					const dy = y + unwrappedCellHeight / 2 - this.pushFrom.y;
					const length = Math.hypot(dx, dy) || 1;
					x += dx / length * push * 7;
					y += dy / length * push * 7;
				}
				if (glyph && alpha > 0.01) {
					let ch = glyph.ch;
					if (heat > 0 && (ch === '0' || ch === '1')) {
						alpha = Math.min(1, alpha + heat * 0.55);
						if (!scene.stableBits && unwrappedNoise(c, r, Math.floor(now / 120)) < heat * 0.35) {
							ch = ch === '0' ? '1' : '0';
						}
					}
					// A kicked bit fades back in where it landed.
					const back = this.kicked[index] ? Math.min(1, (now - this.kicked[index]) / 250) : 1;
					this.drawAt(context, x, y, ch, glyph.tone, alpha * back, device);
					transitioning ||= back < 1;
				} else if (heat > 0.05 && !scene.stableBits) {
					// Like the downloads page, 0s and 1s surface where the pointer passes.
					this.drawAt(context, x, y, unwrappedNoise(c, r, Math.floor(now / 160)) < 0.5 ? '0' : '1', 'accent', heat * 0.32, device);
				}
			}
		}
		if (previous && !transitioning) {
			this.previous = undefined;
		}

		// Free bits fly over the grid: they fall, bounce off the floor, slow down, burst and fade.
		const pointer = this.pointer && !reduced ? this.pointer : undefined;
		for (let i = this.particles.length - 1; i >= 0; i--) {
			const particle = this.particles[i];
			const remove = () => {
				const last = this.particles.pop()!;
				if (i < this.particles.length) {
					this.particles[i] = last;
				}
			};
			if (reduced) {
				remove();
				continue;
			}
			if (now < particle.born) {
				continue;
			}
			const flight = particle.flight;
			if (flight) {
				const k = (now - flight.start) / flight.duration;
				if (k >= 1) {
					remove();
					continue;
				}
				const at = this.flightPosition(particle, now);
				const ch = k > 0.82 || k < 0 ? (k < 0 ? particle.ch : flight.ch) : unwrappedNoise(i, Math.floor(now / 70), 31) < 0.5 ? '0' : '1';
				const tone = k > 0.5 ? flight.tone : particle.tone;
				const alpha = particle.alpha + (flight.a - particle.alpha) * easeInOutCubic(Math.max(0, k));
				this.drawAt(context, at.x, at.y, ch, tone, alpha, device);
				continue;
			}
			const age = now - particle.born;
			if (age >= particle.life || (particle.rocket && particle.vy >= -0.015)) {
				if (particle.rocket) {
					this.explode(particle);
				}
				remove();
				continue;
			}
			particle.vy += particle.gravity * elapsed;
			const keep = Math.pow(particle.drag, elapsed / 16);
			particle.vx *= keep;
			particle.vy *= keep;
			if (pointer && !particle.rocket) {
				const dx = particle.x - pointer.x;
				const dy = particle.y - pointer.y;
				const distance = Math.hypot(dx, dy);
				if (distance < 36 && distance > 0.5) {
					const force = (1 - distance / 36) * 0.0035 * elapsed;
					particle.vx += dx / distance * force;
					particle.vy += dy / distance * force;
				}
			}
			particle.x += particle.vx * elapsed;
			particle.y += particle.vy * elapsed;
			if (particle.bounce > 0 && particle.y > this.floor && particle.vy > 0) {
				particle.y = this.floor;
				particle.vy = particle.vy < 0.05 ? 0 : -particle.vy * particle.bounce;
				particle.vx *= 0.7;
			}
			if (particle.rocket && this.particles.length < maxParticles) {
				this.spawn({ x: particle.x + (Math.random() - 0.5) * 3, y: particle.y + 8, vx: (Math.random() - 0.5) * 0.02, vy: 0.02, ch: unwrappedChars.middleDot, tone: particle.tone, life: 280, gravity: 0.0002, alpha: 0.7 });
			}
			const fade = 1 - age / particle.life;
			let ch = particle.ch;
			if (particle.flicker && unwrappedNoise(i, Math.floor(now / 90), 17) < 0.12) {
				ch = ch === '0' ? '1' : ch === '1' ? '0' : ch;
			}
			this.drawAt(context, particle.x, particle.y, ch, particle.tone, Math.min(1, fade * 1.6) * particle.alpha, device);
		}
		context.globalAlpha = 1;
		this.onDidRender(now);
		return transitioning || warm || this.particles.length > 0 || t < scene.settle || !!scene.ambient || now < this.busyUntil;
	}

	private drawGlyph(context: CanvasRenderingContext2D, c: number, r: number, ch: string, tone: UnwrappedTone, alpha: number, device: number): void {
		this.drawAt(context, c * unwrappedCellWidth, r * unwrappedCellHeight, ch, tone, alpha, device);
	}

	private drawAt(context: CanvasRenderingContext2D, x: number, y: number, ch: string, tone: UnwrappedTone, alpha: number, device: number): void {
		if (alpha <= 0.01 || !this.palette) {
			return;
		}
		if (drawUnwrappedShape(context, x, y, ch, this.palette[tone], alpha, device)) {
			return;
		}
		const sprite = this.sprite(ch, tone, device);
		if (sprite) {
			context.globalAlpha = alpha;
			context.drawImage(sprite, Math.round(x * device), Math.round(y * device));
		}
	}

	/** Each character is rasterized once per color and scale, then stamped. */
	private sprite(ch: string, tone: UnwrappedTone, device: number): HTMLCanvasElement | undefined {
		const key = `${tone}\u0000${ch}`;
		let sprite = this.atlas.get(key);
		if (!sprite && this.palette) {
			sprite = DOM.getWindow(this.canvas).document.createElement('canvas');
			sprite.width = Math.ceil(unwrappedCellWidth * device) + 2;
			sprite.height = Math.ceil(unwrappedCellHeight * device) + 2;
			const context = sprite.getContext('2d');
			if (!context) {
				return undefined;
			}
			context.scale(device, device);
			context.font = `${unwrappedCellHeight - 2}px ${this.fontFamily}`;
			context.textBaseline = 'top';
			context.fillStyle = this.palette[tone];
			context.fillText(ch, 0.5, 1);
			this.atlas.set(key, sprite);
		}
		return sprite;
	}
}
