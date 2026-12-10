/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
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
}

const transitionCellDuration = 260;
const hoverRadius = 4;
const maxParticles = 700;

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
 * The material every page is made of: a grid of monospace characters drawn on a canvas. Pages swap scenes; cells
 * dissolve through a flicker of bits into the next scene, so loading, transitions and results are one material.
 */
export class UnwrappedField extends Disposable {

	readonly canvas: HTMLCanvasElement;
	private readonly context: CanvasRenderingContext2D | null;
	private readonly frame = this._register(new MutableDisposable());
	private readonly heat = new Float32Array(unwrappedCols * unwrappedRows);
	private readonly particles: IParticle[] = [];
	private readonly atlas = new Map<string, HTMLCanvasElement>();
	private readonly glyph: IUnwrappedGlyph = { ch: '', a: 0, tone: 'accent' };
	private readonly previousGlyph: IUnwrappedGlyph = { ch: '', a: 0, tone: 'accent' };
	private scene: IUnwrappedScene | undefined;
	private previous: { scene: IUnwrappedScene; start: number } | undefined;
	private sceneStart = 0;
	private transitionStart = 0;
	private frozen = false;
	private visible = true;
	private pointer: { x: number; y: number } | undefined;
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

	/** Shows a scene. Cells sweep from the previous scene into this one unless `instant` is set or motion is reduced. */
	show(scene: IUnwrappedScene, instant = false): void {
		const now = this.now();
		this.previous = this.scene && !instant && !this.reduced() ? { scene: this.scene, start: this.sceneStart } : undefined;
		this.scene = scene;
		this.sceneStart = now;
		this.transitionStart = now;
		this.render();
	}

	/** Restarts the current scene's own animation without a transition. */
	replay(): void {
		this.sceneStart = this.now();
		this.render();
	}

	/** Holds every scene at its settled moment, for fixtures and stills. */
	freeze(frozen: boolean): void {
		this.frozen = frozen;
		this.particles.length = 0;
		this.render();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.render();
	}

	/** Moves the hover point, in card coordinates; undefined when the pointer leaves the card. */
	setPointer(x: number | undefined, y?: number): void {
		this.pointer = x === undefined || y === undefined ? undefined : { x, y };
		this.render();
	}

	get pointerCell(): { readonly c: number; readonly r: number } | undefined {
		return this.pointer ? { c: Math.floor(this.pointer.x / unwrappedCellWidth), r: Math.floor(this.pointer.y / unwrappedCellHeight) } : undefined;
	}

	/** Time into the current scene, as the scene sees it. */
	get sceneTime(): number {
		return this.frozen || this.reduced() ? this.scene?.settle ?? 0 : this.now() - this.sceneStart;
	}

	/** Throws characters from a point, in card coordinates, like confetti made of bits. */
	burst(x: number, y: number, count: number, tones: readonly UnwrappedTone[], options: { speed?: number; spread?: number; up?: number; chars?: string } = {}): void {
		if (this.reduced() || this.frozen) {
			return;
		}
		const now = this.now();
		const speed = options.speed ?? 0.32;
		const chars = options.chars ?? '01';
		for (let i = 0; i < count && this.particles.length < maxParticles; i++) {
			const angle = Math.random() * Math.PI * 2;
			const velocity = speed * (0.35 + Math.random() * 0.65);
			this.particles.push({
				x: x + (Math.random() - 0.5) * (options.spread ?? 8),
				y: y + (Math.random() - 0.5) * (options.spread ?? 8),
				vx: Math.cos(angle) * velocity,
				vy: Math.sin(angle) * velocity - (options.up ?? 0.18),
				ch: chars[Math.floor(Math.random() * chars.length)],
				tone: tones[i % tones.length],
				born: now,
				life: 900 + Math.random() * 900,
				gravity: 0.00042,
			});
		}
		this.render();
	}

	/** Lifts the current scene's matching cells off the grid as particles, such as a ribbon flying off a gift. */
	shatter(filter: (glyph: IUnwrappedGlyph, c: number, r: number) => boolean, from: { x: number; y: number }, speed = 0.3): void {
		const scene = this.scene;
		if (!scene || this.reduced() || this.frozen) {
			return;
		}
		const now = this.now();
		const t = now - this.sceneStart;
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
				this.particles.push({
					x, y,
					vx: dx / distance * velocity + (Math.random() - 0.5) * 0.08,
					vy: dy / distance * velocity - 0.12 - Math.random() * 0.1,
					ch: this.glyph.ch === unwrappedChars.full ? (Math.random() < 0.5 ? '0' : '1') : this.glyph.ch,
					tone: this.glyph.tone,
					born: now,
					life: 700 + Math.random() * 700,
					gravity: 0.0005,
				});
			}
		}
		this.render();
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
			if (moving && this.visible && !this.frozen && !this.reduced()) {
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
		const reduced = this.reduced() || this.frozen;
		const t = reduced ? scene.settle : now - this.sceneStart;
		const pointerCell = this.pointerCell;
		const sceneContext: IUnwrappedSceneContext = { pointer: pointerCell, reduced };
		const device = this.scale * this.ratio;
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, this.canvas.width, this.canvas.height);

		// Hover leaves a short trail of warmth that fades on its own.
		let warm = false;
		for (let i = 0; i < this.heat.length; i++) {
			if (this.heat[i] > 0) {
				this.heat[i] = Math.max(0, this.heat[i] - elapsed / 650);
				warm ||= this.heat[i] > 0;
			}
		}
		if (pointerCell && !reduced) {
			for (let r = Math.max(0, pointerCell.r - hoverRadius); r <= Math.min(unwrappedRows - 1, pointerCell.r + hoverRadius); r++) {
				for (let c = Math.max(0, pointerCell.c - hoverRadius); c <= Math.min(unwrappedCols - 1, pointerCell.c + hoverRadius); c++) {
					const distance = Math.hypot(c - pointerCell.c, (r - pointerCell.r) * 1.3);
					const index = r * unwrappedCols + c;
					this.heat[index] = Math.max(this.heat[index], 1 - distance / hoverRadius);
				}
			}
			warm = true;
		}

		const previous = this.previous && !reduced ? this.previous : undefined;
		let transitioning = false;
		for (let r = 0; r < unwrappedRows; r++) {
			for (let c = 0; c < unwrappedCols; c++) {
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
						const bit = unwrappedNoise(c, r, Math.floor(now / 90)) < 0.5 ? '0' : '1';
						this.drawGlyph(context, c, r, bit, 'accent', 0.55 * Math.sin((k - 0.25) * 2 * Math.PI), device);
						continue;
					}
				}
				const heat = this.heat[r * unwrappedCols + c];
				if (glyph && alpha > 0.01) {
					let ch = glyph.ch;
					if (heat > 0 && (ch === '0' || ch === '1')) {
						alpha = Math.min(1, alpha + heat * 0.55);
						if (!scene.stableBits && unwrappedNoise(c, r, Math.floor(now / 120)) < heat * 0.35) {
							ch = ch === '0' ? '1' : '0';
						}
					}
					this.drawGlyph(context, c, r, ch, glyph.tone, alpha, device);
				} else if (heat > 0.05 && !scene.stableBits) {
					// Like the downloads page, 0s and 1s surface where the pointer passes.
					this.drawGlyph(context, c, r, unwrappedNoise(c, r, Math.floor(now / 160)) < 0.5 ? '0' : '1', 'accent', heat * 0.32, device);
				}
			}
		}
		if (previous && !transitioning) {
			this.previous = undefined;
		}

		// Particles fly over the grid and fade out.
		for (let i = this.particles.length - 1; i >= 0; i--) {
			const particle = this.particles[i];
			const age = now - particle.born;
			if (age >= particle.life || reduced) {
				this.particles.splice(i, 1);
				continue;
			}
			particle.vy += particle.gravity * elapsed;
			particle.vx *= Math.pow(0.998, elapsed);
			particle.x += particle.vx * elapsed;
			particle.y += particle.vy * elapsed;
			const fade = 1 - age / particle.life;
			this.drawAt(context, particle.x, particle.y, particle.ch, particle.tone, Math.min(1, fade * 1.6), device);
		}
		context.globalAlpha = 1;
		this.onDidRender(now);
		return transitioning || warm || this.particles.length > 0 || t < scene.settle || !!scene.ambient;
	}

	private drawGlyph(context: CanvasRenderingContext2D, c: number, r: number, ch: string, tone: UnwrappedTone, alpha: number, device: number): void {
		this.drawAt(context, c * unwrappedCellWidth, r * unwrappedCellHeight, ch, tone, alpha, device);
	}

	private drawAt(context: CanvasRenderingContext2D, x: number, y: number, ch: string, tone: UnwrappedTone, alpha: number, device: number): void {
		if (alpha <= 0.01 || !this.palette) {
			return;
		}
		const shade = blocks.get(ch);
		if (shade !== undefined) {
			context.globalAlpha = alpha * shade;
			context.fillStyle = this.palette[tone];
			if (ch === unwrappedChars.square) {
				context.fillRect(Math.round((x + 2) * device), Math.round((y + 3) * device), Math.round((unwrappedCellWidth - 4) * device), Math.round((unwrappedCellHeight - 6) * device));
			} else if (ch === unwrappedChars.half) {
				context.fillRect(Math.round((x + 1) * device), Math.round((y + 1) * device), Math.round((unwrappedCellWidth - 3) * device), Math.round((unwrappedCellHeight - 1) * device));
			} else {
				context.fillRect(Math.round((x + 0.5) * device), Math.round((y + 2) * device), Math.round((unwrappedCellWidth - 1) * device), Math.round((unwrappedCellHeight - 4) * device));
			}
			return;
		}
		if (lines.has(ch)) {
			this.drawLine(context, x, y, ch, this.palette[tone], alpha, device);
			return;
		}
		const sprite = this.sprite(ch, tone, device);
		if (sprite) {
			context.globalAlpha = alpha;
			context.drawImage(sprite, Math.round(x * device), Math.round(y * device));
		}
	}

	private drawLine(context: CanvasRenderingContext2D, x: number, y: number, ch: string, color: string, alpha: number, device: number): void {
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
