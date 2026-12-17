/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IPondFrame, PondTone, TAU, pondClamp, pondEaseOut, pondHash } from './unwrappedPond.js';
import { IPondGame, IPondGameHost, PondGameKey, PondGameState, pondGameName, pondStone } from './unwrappedPondGames.js';

/**
 * A lantern floating on the water. Lanterns float in small rafts that drift slowly together, and each one bobs a
 * little on its own.
 */
interface ILantern {
	readonly x: number;
	readonly y: number;
	/** The raft's drift, shared by its lanterns. */
	readonly ax: number;
	readonly ay: number;
	readonly wx: number;
	readonly wy: number;
	readonly phase: number;
	/** The lantern's own bob. */
	readonly bob: number;
	readonly bobPhase: number;
}

/** A ring spreading over the water, from the pebble or from a lantern as it lights. */
interface IRing {
	readonly x: number;
	readonly y: number;
	readonly born: number;
	/** How far it spreads across, in CSS pixels; it is squashed in perspective up and down. */
	readonly reach: number;
	/** The lantern that sent it out, or -1 for the pebble. */
	readonly from: number;
}

interface ILit {
	readonly index: number;
	readonly time: number;
	readonly x: number;
	readonly y: number;
}

/** How a chain goes, worked out as the pebble is dropped, so every frame plays the same chain and it ends fairly. */
export interface IPondRipplesChain {
	readonly rings: readonly IRing[];
	/** The lanterns that light, in the order they do. */
	readonly lit: readonly ILit[];
	/** When the last ring stops lighting lanterns, and the round is decided. */
	readonly decided: number;
	/** How fast it plays: the computer's chains run faster. */
	readonly speed: number;
}

/** Seconds a ring takes to spread to its reach. */
const grow = 0.6;
/** Seconds it then stays, still lighting lanterns that drift into it, and fades. */
const hold = 0.28;
const fade = 0.45;
/** A lantern lights this long after a ring touches it, and sends out its own ring. */
const kindle = 0.1;
/** Seconds the pebble falls before it hits the water. */
const fall = 0.24;
/** How far rings reach across, in percent of the width, at the middle of the water. */
const pebbleReach = 34;
const lanternReach = 22;
/** The share of the lanterns to light to win. */
const share = 0.7;
/** The computer plays faster, so clicking through stays quick. */
const autoSpeed = 1.35;
/** Seconds the computer takes to line up its drop. */
const autoAim = 0.42;
/** A press that barely moves and lets go sooner than this, in seconds, is a click. */
const aimHold = 0.22;
const clickTravel = 8;
const simStep = 1 / 90;

/**
 * Ripples: lanterns float on the water, unlit, and you have one pebble. Drop it and a ring spreads from the splash;
 * every lantern it touches lights and sends out a ring of its own, which can light more. Light seven in ten to win.
 * When the story moves on by itself, the computer drops the pebble where it lights the most.
 */
export class PondRipples implements IPondGame {
	readonly id = 'ripples';
	readonly name = pondGameName('ripples');
	readonly howTo = localize('unwrapped.game.ripples.howTo', "Hold on the water to aim, and let go to drop the pebble. Light seven lanterns in ten.");
	private phase: 'idle' | 'aiming' | 'falling' | 'chain' = 'idle';
	private auto = false;
	/** The reader is aiming with the arrow keys. */
	private keyboard = false;
	private lanterns: ILantern[] = [];
	private shown = Number.NEGATIVE_INFINITY;
	private seed = 7;
	/** Rounds the reader has played, which make the lanterns drift faster and lay out anew. */
	private level = 0;
	private cursor = { x: 0, y: 0 };
	private pressAt = { x: 0, y: 0, time: 0 };
	private autoFrom = { x: 0, y: 0 };
	/** Where and when the computer drops its pebble, and how much further its rings reach if it has to. */
	private autoDrop = { x: 0, y: 0, time: 0, boost: 1 };
	private aimStart = 0;
	private dropAt = 0;
	private chain: IPondRipplesChain | undefined;
	/** For each lantern, its place in the order the chain lights them, or -1. */
	private order: number[] = [];
	/** Lit lanterns whose splash has been made, so each makes one. */
	private splashed = 0;
	private ended = Number.NEGATIVE_INFINITY;
	private endedLit = 0;
	private quiet: ((x: number, y: number, margin?: number) => boolean) | undefined;
	private waterBottom = Number.POSITIVE_INFINITY;
	private readonly at = { x: 0, y: 0 };
	invite = false;

	constructor(private readonly host: IPondGameHost) { }

	private get pond() {
		return this.host.pond;
	}

	get state(): PondGameState {
		return this.phase === 'idle' ? 'idle' : this.phase === 'aiming' && !this.keyboard && !this.auto ? 'ready' : 'playing';
	}

	get autoPlaying(): boolean {
		return this.auto && this.phase !== 'idle';
	}

	/** The lanterns to light this round, and how many of them it takes to win. */
	get count(): number {
		return this.lanterns.length;
	}

	get needed(): number {
		return Math.ceil(this.lanterns.length * share - 1e-9);
	}

	/** The middle of the lanterns as they float now, where a pebble reaches the most rafts. */
	middle(): { x: number; y: number } {
		const now = this.pond.now();
		let x = 0;
		let y = 0;
		for (const lantern of this.lanterns) {
			this.lanternAt(lantern, now, this.at);
			x += this.at.x / this.lanterns.length;
			y += this.at.y / this.lanterns.length;
		}
		return { x, y };
	}

	/** How the current round's chain goes, once the pebble is dropped. */
	get plan(): IPondRipplesChain | undefined {
		return this.chain;
	}

	canStart(x: number, y: number): boolean {
		return y > this.pond.horizonY + 8 && !this.quiet?.(x, y, 4);
	}

	press(x: number, y: number): void {
		if (this.auto) {
			return;
		}
		const now = this.pond.now();
		if (this.phase === 'aiming' && this.keyboard) {
			// Aiming from the keyboard, a press moves the aim there; letting go drops the pebble.
			this.aimAt(x, y);
			this.pressAt = { x, y, time: now };
			return;
		}
		if (this.phase !== 'idle') {
			return;
		}
		this.begin(false);
		this.keyboard = false;
		this.pressAt = { x, y, time: now };
		this.aimAt(x, y);
	}

	move(x: number, y: number): void {
		if (this.phase === 'aiming' && !this.auto && (!this.keyboard || this.pressAt.time > 0)) {
			this.aimAt(x, y);
		}
	}

	release(x: number, y: number): 'click' | 'play' | 'none' {
		if (this.phase !== 'aiming' || this.auto) {
			return 'none';
		}
		if (this.keyboard) {
			if (this.pressAt.time > 0) {
				this.pressAt = { x: 0, y: 0, time: 0 };
				this.aimAt(x, y);
				this.drop();
			}
			return 'none';
		}
		const held = this.pond.now() - this.pressAt.time;
		if (held < aimHold && Math.hypot(x - this.pressAt.x, y - this.pressAt.y) < clickTravel) {
			// A quick click on the water is a click, so the page moves on; this layout is the one the computer plays.
			this.phase = 'idle';
			return 'click';
		}
		this.aimAt(x, y);
		this.drop();
		return 'play';
	}

	key(key: PondGameKey): boolean {
		if (this.phase !== 'aiming' || this.auto) {
			return false;
		}
		const { u } = this.unit();
		const k = this.scaleAt(this.cursor.y);
		switch (key) {
			case 'left': this.aimAt(this.cursor.x - 5 * u * k, this.cursor.y); return true;
			case 'right': this.aimAt(this.cursor.x + 5 * u * k, this.cursor.y); return true;
			case 'up': this.aimAt(this.cursor.x, this.cursor.y - 3.2 * u * k); return true;
			case 'down': this.aimAt(this.cursor.x, this.cursor.y + 3.2 * u * k); return true;
			case 'action': this.drop(); return true;
		}
	}

	/** From the keyboard: an aim on the water that the arrows move, and Space or Enter drops the pebble. */
	start(): void {
		if (this.phase !== 'idle') {
			return;
		}
		this.begin(false);
		this.keyboard = true;
		this.pressAt = { x: 0, y: 0, time: 0 };
		const { top, bottom } = this.band();
		this.aimAt(this.pond.width / 2, top + (bottom - top) * 0.45);
	}

	/** The computer works out where the pebble lights the most, glides there, and drops it. */
	autoPlay(): void {
		const now = this.pond.now();
		// A quick click just showed lanterns; the computer plays those.
		const kept = this.phase === 'idle' && now - this.shown < 1.5 ? this.lanterns : undefined;
		this.reset();
		this.auto = true;
		this.lanterns = kept ?? this.layout(++this.seed, 0);
		this.shown = kept ? this.shown : now;
		const time = now + autoAim + fall / autoSpeed;
		let best = this.bestDrop(time, autoSpeed, 1);
		// The computer always wins: if no drop lights enough here, it tries other layouts, then reaches a little further.
		for (let attempt = 0; best.lit < this.needed && attempt < 6; attempt++) {
			this.lanterns = this.layout(++this.seed, 0);
			best = this.bestDrop(time, autoSpeed, 1);
		}
		for (let boost = 1.15; best.lit < this.needed && boost < 3; boost += 0.15) {
			best = this.bestDrop(time, autoSpeed, boost);
		}
		const { top, bottom } = this.band();
		this.autoFrom = { x: this.pond.width / 2, y: top + (bottom - top) * 0.5 };
		this.autoDrop = { x: best.x, y: best.y, time, boost: best.boost };
		this.cursor = { ...this.autoFrom };
		this.phase = 'aiming';
		this.aimStart = now;
		this.pond.requestDraw();
	}

	/** Ends the computer's round now, as if its chain had already played out. */
	finish(): void {
		if (!this.auto || this.phase === 'idle') {
			return;
		}
		if (!this.chain) {
			this.cursor = { x: this.autoDrop.x, y: this.autoDrop.y };
			this.setChain(this.simulate(this.cursor.x, this.cursor.y, this.autoDrop.time, autoSpeed, this.autoDrop.boost));
		}
		this.end(this.chain?.lit.length ?? 0);
	}

	reset(): void {
		this.phase = 'idle';
		this.auto = false;
		this.keyboard = false;
		this.setChain(undefined);
		this.ended = Number.NEGATIVE_INFINITY;
		this.lanterns = [];
		this.shown = Number.NEGATIVE_INFINITY;
	}

	private setChain(chain: IPondRipplesChain | undefined): void {
		this.chain = chain;
		this.splashed = 0;
		this.order = this.lanterns.map(() => -1);
		chain?.lit.forEach((lit, n) => this.order[lit.index] = n);
	}

	/** Lays out this round's lanterns, a little livelier each round. */
	private begin(auto: boolean): void {
		const now = this.pond.now();
		this.setChain(undefined);
		this.ended = Number.NEGATIVE_INFINITY;
		this.auto = auto;
		// Every round can be won: if no drop would light enough soon, the lanterns are laid out again, a little closer.
		for (let attempt = 0; attempt < 8; attempt++) {
			this.lanterns = this.layout(++this.seed, Math.max(0, this.level - (attempt >> 1)));
			if (this.bestDrop(now + 1.2, 1, 1, this.needed).lit >= this.needed && this.bestDrop(now + 3, 1, 1, this.needed).lit >= this.needed) {
				break;
			}
		}
		this.shown = now;
		this.phase = 'aiming';
		this.aimStart = now;
		this.pond.requestDraw();
	}

	private drop(): void {
		if (this.phase !== 'aiming') {
			return;
		}
		const speed = this.auto ? autoSpeed : 1;
		// The computer drops exactly when it planned to, so its chain plays out as it worked out.
		this.dropAt = this.auto ? this.autoDrop.time : this.pond.now() + fall;
		this.setChain(this.simulate(this.cursor.x, this.cursor.y, this.dropAt, speed, this.auto ? this.autoDrop.boost : 1));
		this.phase = 'falling';
		if (!this.auto) {
			this.level++;
		}
		this.pond.requestDraw();
	}

	private aimAt(x: number, y: number): void {
		const { top, bottom } = this.band();
		this.cursor = { x: pondClamp(x, 4, this.pond.width - 4), y: pondClamp(y, top, bottom) };
		this.pond.requestDraw();
	}

	tick(): void {
		const now = this.pond.now();
		if (this.phase === 'aiming' && this.auto) {
			const p = pondEaseOut((now - this.aimStart) / autoAim);
			this.cursor = {
				x: this.autoFrom.x + (this.autoDrop.x - this.autoFrom.x) * p,
				y: this.autoFrom.y + (this.autoDrop.y - this.autoFrom.y) * p,
			};
			if (p >= 1) {
				this.cursor = { x: this.autoDrop.x, y: this.autoDrop.y };
				this.drop();
			}
		}
		if (this.phase === 'falling' && now >= this.dropAt) {
			this.phase = 'chain';
			const k = this.scaleAt(this.cursor.y);
			this.pond.ripple(this.cursor.x, this.cursor.y, 0.5 + 0.5 * k, PondTone.bright);
		}
		const chain = this.chain;
		if (this.phase === 'chain' && chain) {
			while (this.splashed < chain.lit.length && chain.lit[this.splashed].time <= now) {
				const lit = chain.lit[this.splashed++];
				this.pond.ripple(lit.x, lit.y, 0.35 + 0.35 * this.scaleAt(lit.y), PondTone.warm);
			}
			if (now >= chain.decided) {
				this.end(chain.lit.length);
			}
		}
	}

	private end(lit: number): void {
		const chain = this.chain;
		const total = this.lanterns.length;
		const needed = this.needed;
		const last = chain?.lit[chain.lit.length - 1];
		const auto = this.auto;
		const won = auto || lit >= needed;
		this.phase = 'idle';
		this.ended = this.pond.now();
		this.endedLit = lit;
		this.auto = false;
		this.keyboard = false;
		const message = lit === total
			? localize('unwrapped.game.ripples.all', "All {0} lit!", total)
			: won
				? localize('unwrapped.game.ripples.won', "{0} of {1} lit!", lit, total)
				: lit >= needed - 2
					? localize('unwrapped.game.ripples.close', "{0} of {1} lit. So close.", lit, total)
					: localize('unwrapped.game.ripples.short', "{0} of {1} lit. It takes {2}.", lit, total, needed);
		this.host.done({
			won,
			auto,
			score: lit * 10 + (lit === total ? 20 : 0),
			message,
			x: last?.x ?? this.cursor.x,
			y: last?.y ?? this.cursor.y,
		});
	}

	// --- The water

	private unit(): { u: number } {
		return { u: this.pond.width / 100 };
	}

	/** Where lanterns float: from just below the horizon to the near water, above any words on it. */
	private band(): { top: number; bottom: number } {
		const { u } = this.unit();
		const horizon = this.pond.horizonY;
		return { top: horizon + 3 * u, bottom: Math.max(horizon + 12 * u, Math.min(this.pond.height - 5 * u, this.waterBottom - 4 * u)) };
	}

	private depthAt(y: number): number {
		const horizon = this.pond.horizonY;
		return pondClamp((y - horizon) / Math.max(1, this.pond.height - horizon));
	}

	/** Things on the water are bigger near the shore and smaller toward the horizon. */
	private scaleAt(y: number): number {
		return 0.42 + 0.78 * this.depthAt(y);
	}

	/** Rings are flatter toward the horizon. */
	private squashAt(y: number): number {
		return 0.34 + 0.32 * this.depthAt(y);
	}

	/** Where a lantern is at a moment, written into `out`. */
	private lanternAt(lantern: ILantern, time: number, out: { x: number; y: number }): { x: number; y: number } {
		out.x = lantern.x + lantern.ax * Math.sin(time * lantern.wx + lantern.phase) + lantern.bob * Math.sin(time * 1.3 + lantern.bobPhase);
		out.y = lantern.y + lantern.ay * Math.sin(time * lantern.wy + lantern.phase * 1.7) + lantern.bob * 0.4 * Math.cos(time * 1.1 + lantern.bobPhase);
		return out;
	}

	/**
	 * Lays out the lanterns in three or four rafts around a spot on the water. Each raft lights itself once one of its
	 * lanterns is lit, but their rings can't reach the next raft: only a pebble dropped where it touches most of the
	 * rafts lights enough. Each round spreads the rafts a little further apart and lets them drift faster.
	 */
	private layout(seed: number, level: number): ILantern[] {
		const { u } = this.unit();
		const { width } = this.pond;
		const { top, bottom } = this.band();
		const count = 12 + Math.min(4, level);
		const rafts = count >= 15 ? 4 : 3;
		const drift = 1 + 0.3 * Math.min(level, 5);
		const reach = lanternReach * u;
		let lanterns: ILantern[] = [];
		for (let attempt = 0; attempt < 40; attempt++) {
			const s = seed * 37 + attempt;
			const hubY = top + (bottom - top) * (0.32 + 0.36 * pondHash(s, 1, 5));
			const k = this.scaleAt(hubY);
			const squash = this.squashAt(hubY);
			const spread = reach * k * (1.2 + 0.1 * Math.min(level, 4));
			const hubX = width / 2 + (pondHash(s, 2, 5) - 0.5) * Math.max(0, width - 2 * spread - 24 * u);
			const turn = pondHash(s, 3, 5) * TAU;
			lanterns = [];
			for (let raft = 0; raft < rafts; raft++) {
				const angle = turn + raft * TAU / rafts + (pondHash(s, raft, 6) - 0.5) * 0.5;
				const rx = hubX + Math.cos(angle) * spread;
				const ry = hubY + Math.sin(angle) * spread * squash;
				const rk = this.scaleAt(ry);
				const size = Math.floor(count / rafts) + (raft < count % rafts ? 1 : 0);
				const ax = (1 + 1.2 * pondHash(s, raft, 7)) * u * rk * drift;
				const ay = (0.5 + 0.6 * pondHash(s, raft, 8)) * u * rk * this.squashAt(ry) * drift;
				const wx = (0.35 + 0.25 * pondHash(s, raft, 9)) * drift * (pondHash(s, raft, 10) < 0.5 ? -1 : 1);
				const wy = (0.4 + 0.25 * pondHash(s, raft, 11)) * drift;
				const phase = pondHash(s, raft, 12) * TAU;
				for (let i = 0, tries = 0; i < size && tries < 80; tries++) {
					const a = pondHash(s * 7 + raft, tries, 13) * TAU;
					const d = 0.32 * reach * rk * Math.sqrt(pondHash(s * 7 + raft, tries, 14));
					const x = rx + Math.cos(a) * d;
					const y = ry + Math.sin(a) * d * this.squashAt(ry);
					const p = 3.4 * u * this.scaleAt(y);
					if (lanterns.some(other => Math.abs(other.x - x) < p && Math.abs(other.y - y) < p * 0.9)) {
						continue;
					}
					lanterns.push({ x, y, ax, ay, wx, wy, phase, bob: 0.5 * u * rk, bobPhase: pondHash(s, tries, 15) * TAU });
					i++;
				}
			}
			const fits = lanterns.length === count && lanterns.every(lantern =>
				lantern.y - lantern.ay > top - 2 * u && lantern.y + lantern.ay < bottom + 2 * u &&
				lantern.x - lantern.ax > 4 * u && lantern.x + lantern.ax < width - 4 * u && !this.quiet?.(lantern.x, lantern.y, 3 * u));
			if (fits) {
				break;
			}
		}
		return lanterns;
	}

	/** How far a ring has spread at an age, in CSS pixels across, or -1 once it no longer lights anything. */
	private static radius(ring: IRing, time: number, speed: number): number {
		const age = (time - ring.born) * speed;
		if (age < 0 || age > grow + hold) {
			return -1;
		}
		return ring.reach * pondEaseOut(age / grow);
	}

	/** Plays a chain out ahead of time, from a pebble dropped at a point and time. */
	simulate(x: number, y: number, time: number, speed: number, boost: number): IPondRipplesChain {
		const { u } = this.unit();
		const lanterns = this.lanterns;
		const rings: IRing[] = [{ x, y, born: time, reach: pebbleReach * u * this.scaleAt(y) * boost, from: -1 }];
		const lit: ILit[] = [];
		const done = new Array<boolean>(lanterns.length).fill(false);
		const at = this.at;
		let last = time + (grow + hold) / speed;
		for (let t = time; t <= last + simStep; t += simStep) {
			for (let r = 0; r < rings.length; r++) {
				const ring = rings[r];
				const radius = PondRipples.radius(ring, t, speed);
				if (radius <= 0) {
					continue;
				}
				const squash = this.squashAt(ring.y);
				for (let i = 0; i < lanterns.length; i++) {
					if (done[i]) {
						continue;
					}
					this.lanternAt(lanterns[i], t, at);
					const size = 1.2 * u * this.scaleAt(at.y);
					if (Math.hypot(at.x - ring.x, (at.y - ring.y) / squash) <= radius + size) {
						done[i] = true;
						const when = t + kindle / speed;
						lit.push({ index: i, time: when, x: at.x, y: at.y });
						rings.push({ x: at.x, y: at.y, born: when, reach: lanternReach * u * this.scaleAt(at.y) * boost, from: i });
						last = Math.max(last, when + (grow + hold) / speed);
					}
				}
			}
		}
		return { rings, lit, decided: last, speed };
	}

	/** The drop that lights the most, out of a few likely spots, or the first that lights `goal`. */
	private bestDrop(time: number, speed: number, boost: number, goal = this.lanterns.length): { x: number; y: number; lit: number; boost: number } {
		const { top, bottom } = this.band();
		const at = { x: 0, y: 0 };
		let best = { x: this.pond.width / 2, y: (top + bottom) / 2, lit: -1, boost, end: Number.POSITIVE_INFINITY };
		const consider = (x: number, y: number) => {
			if (y < top || y > bottom || x < 4 || x > this.pond.width - 4) {
				return;
			}
			const chain = this.simulate(x, y, time, speed, boost);
			if (chain.lit.length > best.lit || (chain.lit.length === best.lit && chain.decided < best.end)) {
				best = { x, y, lit: chain.lit.length, boost, end: chain.decided };
			}
		};
		const positions = this.lanterns.map(lantern => ({ ...this.lanternAt(lantern, time, at) }));
		if (positions.length) {
			consider(positions.reduce((sum, p) => sum + p.x, 0) / positions.length, positions.reduce((sum, p) => sum + p.y, 0) / positions.length);
		}
		for (let i = 0; i < positions.length && best.lit < goal; i++) {
			consider(positions[i].x, positions[i].y);
			for (let j = i + 1; j < positions.length && best.lit < goal; j++) {
				const a = positions[i];
				const b = positions[j];
				if (Math.abs(a.x - b.x) < 30 * this.unit().u && Math.abs(a.y - b.y) < 12 * this.unit().u) {
					consider((a.x + b.x) / 2, (a.y + b.y) / 2);
				}
			}
		}
		return best;
	}

	// --- Drawing

	paint(frame: IPondFrame): void {
		this.quiet = frame.quiet;
		this.waterBottom = frame.layout.waterBottom;
		const now = this.pond.now();
		const afterglow = now - this.ended;
		const showing = this.phase !== 'idle' || afterglow < 1.4;
		if (!showing || !this.lanterns.length) {
			if (this.invite && this.phase === 'idle' && !frame.reduced) {
				pondStone(frame, frame.width / 2, frame.height - 12 * frame.u + Math.sin(now * 2.2) * 0.35 * frame.u, 2.4 * frame.u);
			}
			return;
		}
		const fadeIn = pondClamp((now - this.shown) / 0.3);
		const fadeOut = this.phase === 'idle' ? 1 - pondClamp((afterglow - 0.6) / 0.8) : 1;
		const alpha = fadeIn * fadeOut;
		this.paintRings(frame, now, fadeOut);
		this.paintLanterns(frame, now, alpha);
		if (this.phase === 'aiming') {
			this.paintAim(frame, now);
		}
		if (this.phase === 'falling') {
			const k = this.scaleAt(this.cursor.y);
			const p = pondClamp(1 - (this.dropAt - now) / (fall / (this.auto ? autoSpeed : 1)));
			const lift = (1 - p * p) * 16 * frame.u * k;
			frame.dot(this.cursor.x, this.cursor.y, 1.6 * frame.u * k, PondTone.dim, 0.5 + 0.4 * p);
			pondStone(frame, this.cursor.x, this.cursor.y - lift, 2.2 * frame.u * k);
		}
		this.paintCount(frame, now, fadeOut);
	}

	private litBy(now: number): number {
		const chain = this.chain;
		if (!chain) {
			return 0;
		}
		let count = 0;
		while (count < chain.lit.length && chain.lit[count].time <= now) {
			count++;
		}
		return count;
	}

	private paintLanterns(frame: IPondFrame, now: number, alpha: number): void {
		const { u } = frame;
		const chain = this.chain;
		const lit = this.phase === 'idle' ? chain?.lit.length ?? 0 : this.litBy(now);
		const at = this.at;
		for (let i = 0; i < this.lanterns.length; i++) {
			const n = this.order[i] ?? -1;
			if (chain && n >= 0 && n < lit) {
				const entry = chain.lit[n];
				paintLantern(frame, entry.x, entry.y, this.scaleAt(entry.y) * u, true, now - entry.time, alpha);
			} else {
				this.lanternAt(this.lanterns[i], now, at);
				paintLantern(frame, at.x, at.y, this.scaleAt(at.y) * u, false, 0, alpha);
			}
		}
	}

	private paintRings(frame: IPondFrame, now: number, alpha: number): void {
		const chain = this.chain;
		if (!chain || this.phase === 'falling') {
			return;
		}
		for (const ring of chain.rings) {
			const age = (now - ring.born) * chain.speed;
			if (age < 0 || age > grow + hold + fade) {
				continue;
			}
			const spread = ring.reach * pondEaseOut(Math.min(age, grow) / grow);
			// Rings fade as they spread, so a long chain stays a few light rings rather than a tangle.
			const life = (age < grow ? 1 - 0.25 * age / grow : age < grow + hold ? 0.75 - 0.2 * (age - grow) / hold : 0.55 * (1 - (age - grow - hold) / fade)) * alpha;
			if (ring.from < 0) {
				paintRing(frame, ring.x, ring.y, spread, this.squashAt(ring.y), this.depthAt(ring.y), PondTone.bright, 'o', 1.9, life, ring.from + 2);
			} else {
				paintRing(frame, ring.x, ring.y, spread, this.squashAt(ring.y), this.depthAt(ring.y), PondTone.warm, '\u00b7', 1.6, life, ring.from + 2);
			}
		}
	}

	private paintAim(frame: IPondFrame, now: number): void {
		const { u } = frame;
		const { x, y } = this.cursor;
		const k = this.scaleAt(y);
		const squash = this.squashAt(y);
		const reach = pebbleReach * u * k * (this.auto ? this.autoDrop.boost : 1);
		const show = pondClamp((now - this.aimStart) / 0.2);
		// The pebble's reach, so you can see which lanterns its ring will touch.
		paintRing(frame, x, y, reach, squash, this.depthAt(y), PondTone.mid, '\u00b7', 1.15, 0.9 * show, 1);
		const bob = Math.sin(now * 3) * 0.6 * u * k;
		frame.dot(x, y, 1.4 * u * k, PondTone.dim, 0.6);
		pondStone(frame, x, y - 9 * u * k + bob, 2.2 * u * k);
	}

	private paintCount(frame: IPondFrame, now: number, alpha: number): void {
		if (this.phase === 'aiming' || alpha < 0.3) {
			return;
		}
		const { u, width, height } = frame;
		const lit = this.phase === 'idle' ? this.endedLit : this.litBy(now);
		const text = localize('unwrapped.game.ripples.count', "{0} of {1}", lit, this.lanterns.length);
		const won = lit >= this.needed;
		let y = height - 4.2 * u;
		if (frame.quiet(width / 2, y, 6)) {
			y = this.pond.horizonY + 4 * u;
		}
		frame.label(text, width / 2, y, 3.3 * u, won ? PondTone.warm : PondTone.mid, 'center', won ? 600 : 400);
	}
}

/** A paper lantern on the water in square pixels: dim and gray until it lights, then warm with a flame. */
function paintLantern(frame: IPondFrame, x: number, y: number, scale: number, lit: boolean, age: number, alpha: number): void {
	const p = Math.max(1, 0.95 * scale);
	if (lit) {
		const flare = pondClamp(1 - age / 0.35);
		if (flare > 0) {
			frame.glyph('*', x, y - p * 3.4, Math.max(5, p * 4.2), PondTone.bright);
		}
		for (let row = 0; row < 2; row++) {
			for (let col = -1; col <= 1; col++) {
				frame.dot(x + col * p, y - p * (row + 0.5), p * 1.02, row === 1 && col === 0 ? PondTone.bright : col === 0 ? PondTone.warm : PondTone.rim, alpha);
			}
		}
		frame.dot(x, y - p * 2.4, p * 0.9, PondTone.warm, alpha);
		frame.dot(x, y + p * 0.9, p, PondTone.rim, alpha * 0.8);
		frame.dot(x, y + p * 2, p * 0.8, PondTone.haze, alpha * 0.8);
		return;
	}
	for (let row = 0; row < 2; row++) {
		for (let col = -1; col <= 1; col++) {
			frame.dot(x + col * p, y - p * (row + 0.5), p * 1.02, row === 1 && col === 0 ? PondTone.mid : PondTone.dim, alpha);
		}
	}
	frame.dot(x, y + p * 0.9, p * 0.8, PondTone.faint, alpha);
}

/** A ring of glyphs lying on the water, squashed in perspective, and kept off the words and the count. */
function paintRing(frame: IPondFrame, x: number, y: number, radius: number, squash: number, depth: number, tone: number, glyph: string, spacing: number, life: number, seed: number): void {
	if (radius < 1 || life <= 0.04) {
		return;
	}
	const { u, horizon, width, height } = frame;
	const size = (1.9 + 2.3 * depth) * u;
	const count = Math.max(8, Math.round(TAU * radius * (0.5 + 0.5 * squash) / (size * spacing)));
	const countY = height - 4.2 * u;
	for (let i = 0; i < count; i++) {
		if (pondHash(i, seed, 13) < 0.1 + 0.35 * (1 - life)) {
			continue;
		}
		const angle = i / count * TAU;
		const px = x + Math.cos(angle) * radius;
		const py = y + Math.sin(angle) * radius * squash;
		if (py < horizon + 2 || px < 0 || px > width || py > height || frame.quiet(px, py, 2) || (Math.abs(py - countY) < 3 * u && Math.abs(px - width / 2) < 11 * u)) {
			continue;
		}
		const near = pondClamp((py - horizon) / Math.max(1, height - horizon));
		frame.glyph(glyph, px, py, size * (0.75 + 0.45 * near) * (glyph === 'o' ? 0.8 : 1.25), life > 0.3 ? tone : PondTone.dim, life < 0.5, glyph === 'o' ? 400 : 700);
	}
}
