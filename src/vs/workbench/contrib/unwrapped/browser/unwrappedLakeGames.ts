/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILakeFrame, ILakeGrid, LakeLayer, LakeOverlay, LakeRgb, UnwrappedLake } from './unwrappedLake.js';

export interface ILakeStoneResult {
	readonly skips: number;
	/** The stone made it all the way to the far shore. */
	readonly crossed: boolean;
	/** Where it went in, in CSS pixels. */
	readonly x: number;
	readonly y: number;
}

interface IHop {
	readonly fromDepth: number;
	readonly toDepth: number;
	readonly fromX: number;
	readonly toX: number;
	readonly start: number;
	readonly duration: number;
	readonly lift: number;
	/** The stone sinks where this hop lands, or reaches the far shore. */
	readonly last: boolean;
}

interface ISplash {
	x: number;
	y: number;
	/** How far away it is, so it is drawn on the layer for that distance. */
	readonly depth: number;
	vx: number;
	vy: number;
	readonly born: number;
	readonly life: number;
	readonly text?: string;
	readonly color?: LakeRgb;
}

/** The layer for a distance: up close the stone is drawn in bold glyphs, far away in the finest. */
function layerFor(depth: number): LakeLayer {
	return depth < 2.6 ? 'near' : depth < 7 ? 'main' : 'far';
}

/** How far away the far shore is, where the stone vanishes into the horizon. */
const farShore = 16;
/** A press that moves less than this, in CSS pixels, is a click. */
const clickTravel = 10;
/** The slowest upward flick, in CSS pixels per second, that throws a stone. */
const slowestThrow = 260;

/**
 * Skip a stone across the lake: flick up from the water and the stone skips into the distance, smaller and slower
 * as it goes, leaving a ripple at every bounce. Faster flicks skip more. When it sinks, or makes it to the far shore,
 * the game reports where, so the page can turn from there.
 */
export class LakeStone {
	private pressed: { x: number; y: number; time: number } | undefined;
	private samples: { x: number; y: number; time: number }[] = [];
	private hops: IHop[] = [];
	private hop = 0;
	private skips = 0;
	private splashes: ISplash[] = [];
	private done = false;

	constructor(
		private readonly lake: UnwrappedLake,
		private readonly now: () => number,
		private readonly onSkip: (skips: number) => void,
		private readonly onDone: (result: ILakeStoneResult) => void,
	) { }

	/** A stone is in the air or skipping. */
	get flying(): boolean {
		return this.hops.length > 0 && !this.done;
	}

	/** Whether there is anything left to draw. */
	get active(): boolean {
		return this.flying || this.splashes.length > 0 || !!this.pressed;
	}

	press(x: number, y: number): void {
		const time = this.now();
		this.pressed = { x, y, time };
		this.samples = [{ x, y, time }];
	}

	move(x: number, y: number): void {
		if (!this.pressed) {
			return;
		}
		const time = this.now();
		this.samples.push({ x, y, time });
		while (this.samples.length > 2 && time - this.samples[0].time > 110) {
			this.samples.shift();
		}
	}

	cancel(): void {
		this.pressed = undefined;
		this.samples = [];
	}

	/** Lets go: a quick press is a click, an upward flick throws the stone, and any other drag does nothing. */
	release(x: number, y: number): 'click' | 'throw' | 'none' {
		const pressed = this.pressed;
		this.pressed = undefined;
		if (!pressed) {
			return 'none';
		}
		this.move(x, y);
		const travel = Math.hypot(x - pressed.x, y - pressed.y);
		if (travel < clickTravel) {
			return 'click';
		}
		const first = this.samples[0];
		const last = this.samples[this.samples.length - 1];
		const elapsed = Math.max(16, last.time - first.time) / 1000;
		const vx = (last.x - first.x) / elapsed;
		const vy = (last.y - first.y) / elapsed;
		const grid = this.lake.grid;
		if (!grid || -vy < slowestThrow || this.flying) {
			return 'none';
		}
		this.throw(grid, x, y, vx, vy);
		return 'throw';
	}

	private throw(grid: ILakeGrid, x: number, y: number, vx: number, vy: number): void {
		const water = grid.height - grid.horizonY;
		const fromY = Math.max(grid.horizonY + water * 0.35, Math.min(grid.height - 4, y));
		let depth = Math.max(1, Math.min(5, water / (fromY - grid.horizonY)));
		let lateral = (x - grid.width / 2) / (grid.width / 2) * depth;
		const speed = Math.hypot(vx, vy);
		const drift = Math.max(-1, Math.min(1, vx / -vy)) * 0.3;
		let length = Math.max(0.35, Math.min(4.2, (speed - slowestThrow) / 320));
		let start = this.now();
		this.hops = [];
		this.hop = 0;
		this.skips = 0;
		this.done = false;
		this.splashes = [];
		for (let i = 0; i < 40; i++) {
			const toDepth = depth + length;
			const toX = lateral + drift * length;
			const duration = (0.2 + 0.17 * Math.sqrt(length)) * 1000;
			const crossed = toDepth >= farShore;
			const sinks = length * 0.79 < 0.22;
			this.hops.push({ fromDepth: depth, toDepth: Math.min(toDepth, farShore), fromX: lateral, toX, start, duration, lift: 0.05 + 0.07 * length, last: crossed || sinks });
			if (crossed || sinks) {
				break;
			}
			depth = toDepth;
			lateral = toX;
			start += duration;
			length *= 0.79;
		}
		this.lake.busy = true;
	}

	private project(grid: ILakeGrid, lateral: number, depth: number, lift = 0): { x: number; y: number } {
		const water = grid.height - grid.horizonY;
		return {
			x: grid.width / 2 + lateral * (grid.width / 2) / depth,
			y: grid.horizonY + water / depth - lift * water / depth,
		};
	}

	/** Moves the stone along: it lands, skips and sinks on time, once per frame. */
	tick(): void {
		const grid = this.lake.grid;
		const palette = this.lake.palette;
		if (!grid || !palette) {
			return;
		}
		const now = this.now();
		if (this.flying) {
			let hop = this.hops[this.hop];
			while (hop && now - hop.start >= hop.duration) {
				this.land(grid, palette.gold, hop);
				hop = this.hops[++this.hop];
				if (this.done) {
					break;
				}
			}
		}
		this.splashes = this.splashes.filter(splash => now - splash.born < splash.life);
		if (!this.active) {
			this.lake.busy = false;
		}
	}

	/** Draws the stone, its splashes and the count of its skips on the layer for their distance. */
	paint(overlay: LakeOverlay, frame: ILakeFrame): void {
		const { grid, palette, layer } = frame;
		const main = this.lake.grid;
		if (!main) {
			return;
		}
		const now = this.now();
		const cell = (x: number, y: number) => ({ c: Math.floor((x - grid.left) / grid.cellWidth), r: Math.floor((y - grid.top) / grid.cellHeight) });
		if (this.pressed && layer === 'near') {
			const held = this.samples[this.samples.length - 1] ?? this.pressed;
			const at = cell(held.x, held.y);
			overlay.put(at.c, at.r, '@', palette.fg, 1);
		}
		const hop = this.flying ? this.hops[this.hop] : undefined;
		if (hop) {
			const p = Math.min(1, Math.max(0, (now - hop.start) / hop.duration));
			const depth = hop.fromDepth + (hop.toDepth - hop.fromDepth) * p;
			if (layerFor(depth) === layer) {
				const lateral = hop.fromX + (hop.toX - hop.fromX) * p;
				const lift = hop.lift * Math.sin(Math.PI * p);
				const stone = this.project(main, lateral, depth, lift);
				const shadow = this.project(main, lateral, depth);
				const at = cell(stone.x, stone.y);
				const below = cell(shadow.x, shadow.y);
				if (below.r !== at.r) {
					overlay.put(below.c, below.r, '.', palette.muted, 0.6);
				}
				overlay.put(at.c, at.r, depth < 4 ? '@' : 'o', palette.fg, 1);
			}
		}
		for (const splash of this.splashes) {
			if ((splash.text ? 'main' : layerFor(splash.depth)) !== layer) {
				continue;
			}
			const age = (now - splash.born) / 1000;
			const x = splash.x + splash.vx * age;
			const y = splash.y + splash.vy * age + (splash.text ? 0 : 420 * age * age);
			const at = cell(x, y);
			const fade = 1 - (now - splash.born) / splash.life;
			if (splash.text) {
				overlay.text(at.c - Math.floor(splash.text.length / 2), at.r, splash.text, splash.color ?? palette.gold, Math.min(1, fade * 1.6));
			} else {
				overlay.put(at.c, at.r, fade > 0.66 ? '*' : fade > 0.33 ? '\'' : '.', palette.glint, fade);
			}
		}
	}

	private land(grid: ILakeGrid, gold: LakeRgb, hop: IHop): void {
		const point = this.project(grid, hop.toX, hop.toDepth);
		const now = this.now();
		const crossed = hop.last && hop.toDepth >= farShore;
		const scale = 1 / Math.sqrt(hop.toDepth);
		if (!hop.last || crossed) {
			this.skips++;
			this.onSkip(this.skips);
			this.splashes.push({ x: point.x, y: point.y - grid.cellHeight * 2, depth: hop.toDepth, vx: 0, vy: -26, born: now, life: 650, text: String(this.skips), color: gold });
		}
		this.lake.ripple(point.x, point.y, crossed ? 0.5 : (hop.last ? 1.3 : 0.75) * Math.max(0.45, scale * 1.4));
		const drops = crossed ? 2 : hop.last ? 9 : 5;
		for (let i = 0; i < drops; i++) {
			const angle = Math.PI * (0.15 + 0.7 * Math.random());
			const speed = (70 + 110 * Math.random()) * scale;
			this.splashes.push({ x: point.x, y: point.y, depth: hop.toDepth, vx: Math.cos(angle) * speed * 1.4, vy: -Math.sin(angle) * speed * 1.6, born: now, life: 420 + 240 * Math.random() });
		}
		if (hop.last) {
			this.done = true;
			this.hops = [];
			this.onDone({ skips: this.skips, crossed, x: point.x, y: point.y });
		}
	}
}
