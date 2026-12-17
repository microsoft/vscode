/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { localize } from '../../../../nls.js';
import { IPondFrame, IPondPalette, PondTone, TAU, pondBayer, pondClamp, pondCss, pondHash, pondMix } from './unwrappedPond.js';
import { IPondGame, IPondGameHost, PondGameKey, PondGameState, pondGameName } from './unwrappedPondGames.js';

/** Lanes of lily pads between the near shore and the far one. */
const laneCount = 6;
/** How long a hop takes, in seconds, yours and the computer's. */
const hopTime = 0.24;
const autoHopTime = 0.2;
/** How long the computer rests on each pad, so you can see it time its hops. */
const autoRest = 0.07;
/** A press that moves less than this, in CSS pixels, is a click. */
const clickTravel = 8;
/** Room kept at the bottom of the card for words, unless there are none there. */
const wordsMargin = 70;
/** How long Blobby takes to sink after falling in. */
const sinkTime = 0.9;

/** A lane of water: its pads drift one way at one speed. Lane 0 is the near shore, and the last is the far shore. */
interface ILane {
	readonly y: number;
	/** How big things are on this lane, 1 at the near shore and smaller toward the horizon. */
	readonly scale: number;
	/** Pixels per second, signed. */
	speed: number;
	readonly padWidth: number;
	/** The pads' centers, in CSS pixels. They wrap around past the edges. */
	readonly pads: number[];
}

interface IHop {
	readonly from: number;
	readonly to: number;
	readonly fromX: number;
	readonly toX: number;
	readonly start: number;
	readonly duration: number;
}

type LilyPhase = 'idle' | 'ready' | 'playing';
type Move = 'up' | 'down' | 'left' | 'right';

/**
 * Lily Pads: Frogger on the lake. Lanes of lily pads drift across the water, nearer lanes bigger and slower and
 * farther ones smaller and faster. Blobby hops from the near shore to the far one, one lane at a time, riding the pads
 * as they drift. Landing on open water, or riding a pad off the edge, is a splash and loses the round; reaching the
 * far shore wins it. When the story moves on by itself, the computer times every hop across in about two seconds.
 */
export class PondLilyPads implements IPondGame {
	readonly id = 'lilypads';
	readonly name = pondGameName('lilypads');
	readonly howTo = localize('unwrapped.game.lilypads.howTo', "Hop Blobby across on the lily pads. Up or Space hops ahead, Left and Right hop along the lane, and Down hops back.");
	invite = false;
	private phase: LilyPhase = 'idle';
	private auto = false;
	private lanes: ILane[] = [];
	private lane = 0;
	/** Blobby's place across the card, in CSS pixels, and the pad it rides. */
	private x = 0;
	private riding = -1;
	private offset = 0;
	private hop: IHop | undefined;
	private queued: Move | undefined;
	private best = 0;
	private last = 0;
	private shownAt = 0;
	private endedAt = Number.NEGATIVE_INFINITY;
	private fell: { x: number; y: number; scale: number } | undefined;
	private crossed = false;
	private nextAuto = 0;
	private autoWaits = 0;
	private seed = 3;
	private anchorX = 0;
	private anchorY = 0;
	private reported = false;
	private quiet: ((x: number, y: number, margin?: number) => boolean) | undefined;
	private waterBottom = Number.POSITIVE_INFINITY;
	private sprites: { back: HTMLImageElement; front: HTMLImageElement; falling: HTMLImageElement } | undefined;
	private padPalette: IPondPalette | undefined;
	private padColors: string[] = [];

	constructor(private readonly host: IPondGameHost) { }

	private get pond() {
		return this.host.pond;
	}

	get state(): PondGameState {
		return this.phase;
	}

	get autoPlaying(): boolean {
		return this.phase === 'playing' && this.auto;
	}

	/** Presses on the water start a round. */
	canStart(_x: number, y: number): boolean {
		return y > this.pond.horizonY + 10;
	}

	/** While you play, a tap hops: ahead, or to the side or back when it is clearly that way of Blobby. */
	press(x: number, y: number): void {
		if (this.phase === 'playing') {
			if (!this.auto) {
				const lane = this.lanes[this.lane];
				const u = this.pond.width / 100;
				const dx = x - this.x;
				const dy = y - (lane?.y ?? y);
				this.input(Math.abs(dx) > 9 * u && Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy > 7 * u && dy > Math.abs(dx) ? 'down' : 'up');
			}
			return;
		}
		if (this.phase === 'idle') {
			this.phase = 'ready';
			this.anchorX = x;
			this.anchorY = y;
		}
	}

	move(_x: number, _y: number): void { }

	/** A press that barely moved is a click, and a swipe on the water starts your round. */
	release(x: number, y: number): 'click' | 'play' | 'none' {
		if (this.phase !== 'ready') {
			return 'none';
		}
		this.phase = 'idle';
		if (Math.hypot(x - this.anchorX, y - this.anchorY) < clickTravel) {
			return 'click';
		}
		this.begin(false);
		return 'play';
	}

	/** Up, Space and Enter hop ahead, Left and Right hop along the lane, and Down hops back. */
	key(key: PondGameKey): boolean {
		if (this.phase !== 'playing' || this.auto) {
			return false;
		}
		this.input(key === 'action' ? 'up' : key);
		return true;
	}

	/** Blobby appears on the near shore, ready to hop. */
	start(): void {
		if (this.phase === 'idle') {
			this.begin(false);
		}
	}

	/** The computer hops Blobby across, timing every hop, and the page turns from the far shore. */
	autoPlay(): void {
		this.reset();
		this.begin(true);
	}

	/** Ends the computer's round now, from where Blobby is. */
	finish(): void {
		if (!this.autoPlaying) {
			return;
		}
		this.end(true, this.x, this.blobbyY(this.pond.now()));
	}

	/** Stops everything without a result, such as when the story moves to another page. */
	reset(): void {
		this.phase = 'idle';
		this.auto = false;
		this.hop = undefined;
		this.queued = undefined;
		this.riding = -1;
		this.fell = undefined;
		this.crossed = false;
		this.endedAt = Number.NEGATIVE_INFINITY;
		this.lanes = [];
		this.reported = true;
	}

	private begin(auto: boolean): void {
		const now = this.pond.now();
		this.auto = auto;
		this.phase = 'playing';
		this.seed++;
		this.lanes = this.layLanes();
		this.lane = 0;
		this.x = this.pond.width / 2;
		this.riding = -1;
		this.hop = undefined;
		this.queued = undefined;
		this.best = 0;
		this.last = now;
		this.shownAt = now;
		this.endedAt = Number.NEGATIVE_INFINITY;
		this.fell = undefined;
		this.crossed = false;
		this.reported = false;
		this.nextAuto = now + 0.08;
		this.autoWaits = 0;
		this.pond.requestDraw();
	}

	/**
	 * The lanes, from the near shore up to the far one, closer together toward the horizon. They stay clear of words
	 * at the bottom of the card and of words standing on the waterline. Every round lays out new pads.
	 */
	private layLanes(): ILane[] {
		const { width, height } = this.pond;
		const horizon = this.pond.horizonY;
		const u = width / 100;
		const quiet = this.quiet;
		const rowQuiet = (y: number) => {
			for (let x = 3 * u; x < width - 3 * u; x += u) {
				if (quiet?.(x, y, 3)) {
					return true;
				}
			}
			return false;
		};
		let near = Math.min(height - 7 * u, this.waterBottom - 3 * u);
		for (let y = height - wordsMargin; y < height; y += u) {
			if (rowQuiet(y)) {
				near = Math.min(near, height - wordsMargin - 2 * u);
				break;
			}
		}
		let far = horizon + 2 * u;
		for (let y = horizon - 2 * u; y < near - 30 * u && rowQuiet(y); y += u / 2) {
			far = Math.max(far, y + 3 * u);
		}
		const count = laneCount + 2;
		let total = 0;
		for (let k = 0; k < count - 1; k++) {
			total += 1 / (1 + 0.16 * (k + 0.5));
		}
		const lanes: ILane[] = [];
		let y = near;
		for (let k = 0; k < count; k++) {
			const scale = 1 / (1 + 0.16 * k);
			const padWidth = 14 * u * scale;
			const water = k > 0 && k < count - 1;
			const pads: number[] = [];
			let speed = 0;
			if (water) {
				const n = 3;
				const span = width + padWidth;
				const phase = pondHash(k, this.seed, 9) * span;
				for (let i = 0; i < n; i++) {
					const jitter = (pondHash(i, k, this.seed) - 0.5) * 0.3 * span / n;
					pads.push(((phase + i * span / n + jitter) % span + span) % span - padWidth / 2);
				}
				// Neighboring lanes always drift opposite ways, so a pad always comes by.
				speed = (pondHash(this.seed, 1, 5) > 0.5 ? 1 : -1) * (k % 2 ? 1 : -1) * (6 + 2.2 * k) * u * (0.9 + 0.2 * pondHash(k, this.seed, 6));
			}
			lanes.push({ y, scale, speed, padWidth, pads });
			y -= (near - far) / total / (1 + 0.16 * (k + 0.5));
		}
		return lanes;
	}

	/** Lanes drift faster the further Blobby has come. */
	private get speedUp(): number {
		return 1 + 0.08 * this.best;
	}

	private wrap(lane: ILane, x: number): number {
		const span = this.pond.width + lane.padWidth;
		const min = -lane.padWidth / 2;
		return x < min ? x + span : x >= min + span ? x - span : x;
	}

	private input(move: Move): void {
		if (this.hop) {
			this.queued = move;
			return;
		}
		this.jump(move, this.pond.now());
	}

	private jump(move: Move, now: number): void {
		if (move === 'down' && this.lane === 0) {
			return;
		}
		const lane = this.lanes[this.lane];
		if (!lane) {
			return;
		}
		const u = this.pond.width / 100;
		const to = move === 'up' ? this.lane + 1 : move === 'down' ? this.lane - 1 : this.lane;
		const side = move === 'left' ? -1 : move === 'right' ? 1 : 0;
		let toX = this.x + side * 10 * u * lane.scale;
		if (to === 0 || to === this.lanes.length - 1) {
			// The shores are solid ground, as wide as the card.
			toX = pondClamp(toX, 5 * u, this.pond.width - 5 * u);
		}
		this.hopTo(to, toX, now, hopTime);
	}

	private hopTo(to: number, toX: number, now: number, duration: number): void {
		this.hop = { from: this.lane, to, fromX: this.x, toX, start: now, duration };
		this.riding = -1;
	}

	/** Moves the pads along, carries Blobby on its pad, and lands hops on time. The computer times its hops here. */
	tick(): void {
		const now = this.pond.now();
		const dt = Math.min(0.05, Math.max(0, now - this.last));
		this.last = now;
		if (!this.lanes.length) {
			return;
		}
		const speedUp = this.speedUp;
		for (const lane of this.lanes) {
			for (let i = 0; i < lane.pads.length; i++) {
				lane.pads[i] = this.wrap(lane, lane.pads[i] + lane.speed * speedUp * dt);
			}
		}
		if (this.phase !== 'playing') {
			return;
		}
		const u = this.pond.width / 100;
		if (this.riding >= 0) {
			const lane = this.lanes[this.lane];
			this.x = lane.pads[this.riding] + this.offset;
			if (!this.auto && (this.x < 2 * u || this.x > this.pond.width - 2 * u)) {
				this.splash(now);
				return;
			}
		}
		const hop = this.hop;
		if (hop && now >= hop.start + hop.duration) {
			this.land(hop, hop.start + hop.duration);
			if (this.phase !== 'playing') {
				return;
			}
		}
		if (!this.hop && this.queued && !this.auto) {
			const move = this.queued;
			this.queued = undefined;
			this.jump(move, now);
		}
		if (this.auto && !this.hop && now >= this.nextAuto) {
			this.autoHop(now);
		}
	}

	private land(hop: IHop, time: number): void {
		this.hop = undefined;
		this.lane = hop.to;
		this.x = hop.toX;
		const lane = this.lanes[hop.to];
		this.nextAuto = time + autoRest;
		if (hop.to === this.lanes.length - 1) {
			this.crossed = true;
			this.best = laneCount;
			this.pond.ripple(this.x, lane.y + 1, 0.35, PondTone.green);
			this.end(true, this.x, lane.y);
			return;
		}
		if (hop.to === 0) {
			return;
		}
		let pad = -1;
		for (let i = 0; i < lane.pads.length; i++) {
			if (Math.abs(this.x - lane.pads[i]) <= lane.padWidth * 0.46 && (pad < 0 || Math.abs(this.x - lane.pads[i]) < Math.abs(this.x - lane.pads[pad]))) {
				pad = i;
			}
		}
		if (pad < 0 && this.auto) {
			// The computer always makes it.
			for (let i = 0; i < lane.pads.length; i++) {
				if (pad < 0 || Math.abs(this.x - lane.pads[i]) < Math.abs(this.x - lane.pads[pad])) {
					pad = i;
				}
			}
			this.x = lane.pads[pad];
		}
		if (pad < 0) {
			this.splash(time);
			return;
		}
		this.riding = pad;
		this.offset = this.x - lane.pads[pad];
		this.best = Math.max(this.best, hop.to);
		this.pond.ripple(this.x, lane.y + 1, 0.22 * lane.scale + 0.1, PondTone.green);
	}

	/** The computer looks ahead to where the pads will be when it lands, waits a moment if none is close, and hops. */
	private autoHop(now: number): void {
		const next = this.lane + 1;
		const lane = this.lanes[next];
		if (!lane) {
			return;
		}
		if (!lane.pads.length) {
			this.hopTo(next, this.x, now, autoHopTime);
			return;
		}
		const u = this.pond.width / 100;
		const travel = lane.speed * this.speedUp * autoHopTime;
		let target = Number.NaN;
		let nearest = Number.NaN;
		for (const pad of lane.pads) {
			const at = this.wrap(lane, pad + travel);
			if (Number.isNaN(nearest) || Math.abs(at - this.x) < Math.abs(nearest - this.x)) {
				nearest = at;
			}
			if (at > 16 * u && at < this.pond.width - 16 * u && (Number.isNaN(target) || Math.abs(at - this.x) < Math.abs(target - this.x))) {
				target = at;
			}
		}
		if (Number.isNaN(target)) {
			target = nearest;
		}
		if (Math.abs(target - this.x) > lane.padWidth && this.autoWaits < 1) {
			// Nothing close yet: wait a moment for a pad to drift nearer, as a person would.
			this.autoWaits++;
			this.nextAuto = now + 0.06;
			return;
		}
		this.autoWaits = 0;
		this.hopTo(next, target, now, autoHopTime);
	}

	/** Blobby fell in: a splash, and the round is lost on that lane. */
	private splash(time: number): void {
		const lane = this.lanes[this.lane];
		this.fell = { x: this.x, y: lane.y, scale: lane.scale };
		this.endedAt = time;
		this.pond.ripple(this.x, lane.y + 1, 1.1, PondTone.bright);
		this.end(false, this.x, lane.y);
	}

	private end(won: boolean, x: number, y: number): void {
		if (this.reported) {
			return;
		}
		this.reported = true;
		const auto = this.auto;
		this.phase = 'idle';
		this.endedAt = this.pond.now();
		this.hop = undefined;
		this.queued = undefined;
		const message = won
			? localize('unwrapped.game.lilypads.won', "Blobby made it across!")
			: localize('unwrapped.game.lilypads.lost', "Splash on lane {0}!", this.lane);
		this.host.done({ won: won || auto, auto, score: this.best * 10 + (this.crossed ? 20 : 0), message, x, y });
	}

	/** Draws the pads, and Blobby on them. Blobby only shows while this game plays. */
	paint(frame: IPondFrame): void {
		this.quiet = frame.quiet;
		this.waterBottom = frame.layout.waterBottom;
		const now = this.pond.now();
		if (!this.lanes.length) {
			if (this.invite && this.phase === 'idle' && !frame.reduced) {
				this.paintBlobbyAt(frame, this.sprites?.back ?? this.loadSprites().back, frame.width / 2, frame.height - 12 * frame.u, 1, 1, 1, 0);
			}
			return;
		}
		const since = now - this.endedAt;
		const fade = this.phase === 'playing' ? pondClamp((now - this.shownAt) / 0.3) : 1 - pondClamp((since - 0.5) / 0.6);
		if (fade <= 0) {
			return;
		}
		this.paintPads(frame, fade);
		this.paintBlobby(frame, now, since);
	}

	/** Lily pads: dithered green pixel ovals with a darker rim and a notch, lying flat on the water. */
	private paintPads(frame: IPondFrame, fade: number): void {
		const { ctx, scale, palette, u } = frame;
		if (palette !== this.padPalette) {
			this.padPalette = palette;
			const { green, bg, fg } = palette;
			this.padColors = [pondCss(green), pondCss(palette.light ? pondMix(green, fg, 0.4) : pondMix(green, bg, 0.5)), pondCss(pondMix(bg, palette.desc, palette.light ? 0.66 : 0.64))];
		}
		ctx.globalAlpha = fade;
		for (let pass = 0; pass < 2; pass++) {
			ctx.fillStyle = this.padColors[pass];
			for (let k = 1; k < this.lanes.length - 1; k++) {
				const lane = this.lanes[k];
				const pixel = Math.max(1, Math.round(0.85 * u * lane.scale * scale));
				const rx = lane.padWidth / 2;
				const ry = rx * 0.4;
				const cols = Math.ceil(2 * rx * scale / pixel);
				const rows = Math.ceil(2 * ry * scale / pixel);
				for (let n = 0; n < lane.pads.length; n++) {
					const notch = pondHash(n, k, 13) * TAU;
					const notchX = Math.cos(notch);
					const notchY = Math.sin(notch);
					const x0 = Math.round((lane.pads[n] - rx) * scale);
					const y0 = Math.round((lane.y - ry) * scale);
					for (let j = 0; j < rows; j++) {
						const ny = ((j + 0.5) * pixel / scale - ry) / ry;
						for (let i = 0; i < cols; i++) {
							const nx = ((i + 0.5) * pixel / scale - rx) / rx;
							const d = nx * nx + ny * ny;
							// The pad's notch: a narrow wedge from its middle to its edge.
							if (d > 1 || (d > 0.02 && nx * notchX + ny * notchY > 0.9 * Math.sqrt(d))) {
								continue;
							}
							// A darker rim, dithered into the pad where they meet.
							const rim = d > 0.7 || (d > 0.5 && pondBayer(i, j) < (d - 0.5) / 0.2) ? 1 : 0;
							if (rim !== pass) {
								continue;
							}
							const px = x0 + i * pixel;
							const py = y0 + j * pixel;
							if (!frame.quiet(px / scale, py / scale, 1)) {
								ctx.fillRect(px, py, pixel, pixel);
							}
						}
					}
				}
			}
		}
		// The near shore, where Blobby sets out, as a faint dotted edge.
		const shore = this.lanes[0];
		ctx.fillStyle = this.padColors[2];
		const dot = Math.max(1, Math.round(0.45 * u * scale));
		for (let x = 3 * u; x < frame.width - 3 * u; x += 2.4 * u) {
			if (!frame.quiet(x, shore.y + 2.5 * u, 1)) {
				ctx.fillRect(Math.round(x * scale), Math.round((shore.y + 2.5 * u) * scale), dot, dot);
			}
		}
		ctx.globalAlpha = 1;
	}

	/**
	 * Blobby, from the chat pet's own sprites: seen from behind while it hops up the lake, turned around once it
	 * makes it across, and falling as it sinks after a splash.
	 */
	private paintBlobby(frame: IPondFrame, now: number, since: number): void {
		const sprites = this.loadSprites();
		const fell = this.fell;
		if (fell) {
			if (since < sinkTime) {
				this.paintBlobbyAt(frame, sprites.falling, fell.x, fell.y, fell.scale, 1, 1, pondClamp(since / sinkTime));
			}
			return;
		}
		const won = this.crossed && this.phase === 'idle';
		if (this.phase !== 'playing' && !(won && since < 1.3)) {
			return;
		}
		const hop = this.hop;
		let x = this.x;
		let scale = this.lanes[this.lane].scale;
		let sx = 1;
		let sy = 1;
		if (hop) {
			const p = pondClamp((now - hop.start) / hop.duration);
			x = hop.fromX + (hop.toX - hop.fromX) * p;
			scale = this.lanes[hop.from].scale + (this.lanes[hop.to].scale - this.lanes[hop.from].scale) * p;
			const stretch = Math.sin(Math.PI * p);
			sx = 1 - 0.1 * stretch;
			sy = 1 + 0.14 * stretch;
		}
		this.paintBlobbyAt(frame, won ? sprites.front : sprites.back, x, this.blobbyY(now), scale, sx, sy, 0);
	}

	private paintBlobbyAt(frame: IPondFrame, image: HTMLImageElement, x: number, y: number, scale: number, sx: number, sy: number, sink: number): void {
		if (!image.complete || !image.naturalWidth) {
			return;
		}
		const { ctx, u } = frame;
		const height = Math.round(10.5 * u * scale * frame.scale * sy);
		const width = Math.round(10.5 * u * scale * frame.scale * sx);
		const left = Math.round(x * frame.scale - width / 2);
		const top = Math.round(y * frame.scale - height * 0.97 + sink * height * 0.9);
		ctx.save();
		if (sink > 0) {
			ctx.beginPath();
			ctx.rect(0, 0, ctx.canvas.width, Math.round((y + 1) * frame.scale));
			ctx.clip();
		}
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(image, left, top, width, height);
		ctx.restore();
	}

	private loadSprites(): { back: HTMLImageElement; front: HTMLImageElement; falling: HTMLImageElement } {
		if (!this.sprites) {
			const load = (name: string) => {
				const image = DOM.$<HTMLImageElement>('img');
				const source = FileAccess.asBrowserUri(`vs/workbench/contrib/chat/browser/widget/media/chatPet/buddy-${name}-96.png`);
				// Web builds can serve the sprites from another origin. Loading them with CORS keeps the pond's canvas
				// exportable, so Copy Image and Save Image still work after Blobby has been drawn.
				image.crossOrigin = source.scheme === Schemas.http || source.scheme === Schemas.https ? 'anonymous' : null;
				image.src = source.toString(true);
				return image;
			};
			this.sprites = { back: load('idle-stable-tracking'), front: load('idle-stable'), falling: load('falling-stable') };
		}
		return this.sprites;
	}

	/** Where Blobby's feet are, lifted while it hops. */
	private blobbyY(now: number): number {
		const hop = this.hop;
		if (!hop) {
			return this.lanes[this.lane]?.y ?? this.pond.height;
		}
		const p = pondClamp((now - hop.start) / hop.duration);
		const from = this.lanes[hop.from];
		const to = this.lanes[hop.to];
		const u = this.pond.width / 100;
		return from.y + (to.y - from.y) * p - Math.sin(Math.PI * p) * 5 * u * (from.scale + to.scale) / 2;
	}
}
