/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IPondFrame, PondTone, pondClamp, pondHash } from './unwrappedPond.js';
import { IPondGame, IPondGameHost, PondGameKey, PondGameState, pondGameName, pondRing, pondStone } from './unwrappedPondGames.js';

/** How a round of skipping went. */
export interface IPondSkipRound {
	readonly skips: number;
	/** Skips the player timed well, which keep the stone's speed. */
	readonly clean: number;
	readonly rings: number;
	/** The stone made it all the way to the far shore. */
	readonly crossed: boolean;
	/** The computer threw this one, to turn the page. */
	readonly auto: boolean;
	/** Where the stone went in, in CSS pixels. */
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
	/** This hop reaches the far shore. */
	readonly crossing: boolean;
}

interface IRing {
	readonly depth: number;
	readonly lateral: number;
	lit: number;
}

interface ISplash {
	readonly x: number;
	readonly y: number;
	readonly vx: number;
	readonly vy: number;
	readonly born: number;
	readonly life: number;
	readonly size: number;
	readonly text?: string;
	readonly tone: number;
}

interface IThrow {
	readonly x: number;
	readonly y: number;
	readonly power: number;
	readonly drift: number;
}

/** How far away the far shore is, where the stone vanishes into the horizon. */
const farShore = 16;
/** A press that moves less than this, in CSS pixels, is a click. */
const clickTravel = 8;
/** The slowest upward flick, in CSS pixels per second, that throws a stone. */
const slowestFlick = 380;
/** Each skip carries this share of the last one's length, or more when it's timed well. */
const decay = 0.74;
const cleanDecay = 0.88;
const autoDecay = 0.85;
/** How long before and after a touchdown a tap counts, in seconds. */
const tapEarly = 0.16;
const tapLate = 0.07;
/** How long the timing ring takes to close on a touchdown. */
const cueLead = 0.45;
/** The computer plays faster, so clicking through stays quick. */
const autoSpeed = 2.1;

/** Skips it takes to win a round, unless the stone makes it all the way across. */
const skipsToWin = 5;

/**
 * Skip: pull back on the water and let go, or flick up, to skip a stone toward the far shore. Tap as it touches the
 * water to keep it going and aim through the rings. Five skips, or the far shore, wins the round; a stone that sinks
 * sooner loses it. When the story moves on by itself, the computer plays a quick round instead, and the page turns
 * from where the stone goes in.
 */
export class PondSkip implements IPondGame {
	readonly id = 'skip';
	readonly name = pondGameName('skip');
	readonly howTo = localize('unwrapped.game.skip.howTo', "Pull back on the water and let go. Tap as the stone touches down to keep it skipping.");
	private phase: 'idle' | 'aiming' | 'flying' = 'idle';
	private auto = false;
	private anchor: { x: number; y: number } | undefined;
	private pointer: { x: number; y: number } | undefined;
	private samples: { x: number; y: number; time: number }[] = [];
	private hop: IHop | undefined;
	private depth = 1;
	private lateral = 0;
	private drift = 0;
	private length = 0;
	private speed = 1;
	private skips = 0;
	private clean = 0;
	private ringsHit = 0;
	private rings: IRing[] = [];
	private ringsShown = 0;
	private splashes: ISplash[] = [];
	private tapTime = Number.NEGATIVE_INFINITY;
	private tapsThisHop = 0;
	private lastLand: { time: number; clean: boolean } | undefined;
	private flash = Number.NEGATIVE_INFINITY;
	private seed = 1;
	invite = false;

	constructor(private readonly host: IPondGameHost) { }

	private get pond() {
		return this.host.pond;
	}

	get state(): PondGameState {
		return this.phase === 'flying' ? 'playing' : this.phase === 'aiming' ? 'ready' : 'idle';
	}

	get flying(): boolean {
		return this.phase === 'flying';
	}

	get aiming(): boolean {
		return this.phase === 'aiming';
	}

	/** Whether the computer is playing the current round. */
	get autoPlaying(): boolean {
		return this.phase === 'flying' && this.auto;
	}

	/** Presses on the water start a throw. */
	canStart(_x: number, y: number): boolean {
		return y > this.pond.horizonY + 10;
	}

	key(key: PondGameKey): boolean {
		if (key === 'action' && this.phase === 'flying' && !this.auto) {
			this.tap();
			return true;
		}
		return false;
	}

	/** From the keyboard, a good straight throw from the near shore, then Space times the skips. */
	start(): void {
		if (this.phase !== 'idle') {
			return;
		}
		const { width, height } = this.pond;
		this.seed++;
		this.rings = this.userRings();
		this.ringsShown = this.pond.now();
		this.launch({ x: width / 2, y: height - this.water * 0.14, power: 0.8, drift: 0 }, false);
	}

	private get water(): number {
		return this.pond.height - this.pond.horizonY;
	}

	press(x: number, y: number): void {
		if (this.phase === 'flying') {
			if (!this.auto) {
				this.tap();
			}
			return;
		}
		const time = this.pond.now();
		this.phase = 'aiming';
		this.anchor = { x, y };
		this.pointer = { x, y };
		this.samples = [{ x, y, time }];
		this.seed++;
		this.rings = this.userRings();
		this.ringsShown = time;
		this.pond.requestDraw();
	}

	move(x: number, y: number): void {
		this.aim(x, y);
	}

	private aim(x: number, y: number): void {
		if (this.phase !== 'aiming') {
			return;
		}
		const time = this.pond.now();
		this.pointer = { x, y };
		this.samples.push({ x, y, time });
		while (this.samples.length > 2 && time - this.samples[0].time > 0.11) {
			this.samples.shift();
		}
	}

	private cancel(): void {
		if (this.phase === 'aiming') {
			this.phase = 'idle';
			this.rings = [];
		}
	}

	/** Stops everything without turning the page, such as when the story jumps to another page. */
	reset(): void {
		this.phase = 'idle';
		this.hop = undefined;
		this.lastLand = undefined;
		this.anchor = undefined;
		this.rings = [];
		this.splashes = [];
	}

	/** Lets go: a press that barely moved is a click, a pull back or a flick up throws, and anything else does nothing. */
	release(x: number, y: number): 'click' | 'play' | 'none' {
		if (this.phase !== 'aiming' || !this.anchor) {
			return 'none';
		}
		this.aim(x, y);
		const shot = this.shot();
		const anchor = this.anchor;
		if (Math.hypot(x - anchor.x, y - anchor.y) < clickTravel) {
			this.cancel();
			return 'click';
		}
		if (!shot) {
			this.cancel();
			return 'none';
		}
		this.launch(shot, false);
		return 'play';
	}

	/** The throw the pointer is lining up: a flick up, or a pull back from where the press started. */
	private shot(): IThrow | undefined {
		const anchor = this.anchor;
		const pointer = this.pointer;
		if (!anchor || !pointer) {
			return undefined;
		}
		const first = this.samples[0];
		const last = this.samples[this.samples.length - 1];
		const elapsed = Math.max(0.016, last.time - first.time);
		const vx = (last.x - first.x) / elapsed;
		const vy = (last.y - first.y) / elapsed;
		if (-vy > slowestFlick && pointer.y < anchor.y) {
			return { x: anchor.x, y: anchor.y, power: pondClamp(0.25 + (-vy - slowestFlick) / 1500, 0.2, 1), drift: pondClamp(vx / -vy, -1, 1) * 0.3 };
		}
		const pullX = anchor.x - pointer.x;
		const pullY = anchor.y - pointer.y;
		if (pullY < -10) {
			return { x: pointer.x, y: Math.min(this.pond.height - 6, pointer.y), power: pondClamp(Math.hypot(pullX, pullY) / 150, 0.15, 1), drift: pondClamp(pullX / -pullY, -1, 1) * 0.3 };
		}
		return undefined;
	}

	/** The computer throws a stone that skips across, timing every bounce, and the page turns where it goes in. */
	autoPlay(): void {
		const { width, height } = this.pond;
		this.seed++;
		const shot: IThrow = {
			x: width / 2 + (pondHash(this.seed, 1, 7) - 0.5) * width * 0.24,
			y: height - this.water * 0.14,
			power: 0.82 + 0.12 * pondHash(this.seed, 2, 7),
			drift: (pondHash(this.seed, 3, 7) - 0.5) * 0.16,
		};
		this.launch(shot, true);
		this.rings = this.plannedRings();
		this.ringsShown = this.pond.now();
	}

	/** Ends the round now, from where the stone is, so a second click doesn't wait for the game. */
	finish(): void {
		if (this.phase !== 'flying' || !this.hop) {
			return;
		}
		const p = pondClamp((this.pond.now() - this.hop.start) / this.hop.duration);
		const depth = this.hop.fromDepth + (this.hop.toDepth - this.hop.fromDepth) * p;
		const lateral = this.hop.fromX + (this.hop.toX - this.hop.fromX) * p;
		this.end(this.project(lateral, depth), false);
	}

	/** Times a skip: a tap just before or just after the stone touches the water keeps it going. */
	private tap(): void {
		if (this.phase !== 'flying' || this.auto) {
			return;
		}
		const now = this.pond.now();
		this.tapsThisHop++;
		if (this.tapsThisHop > 1) {
			return;
		}
		this.tapTime = now;
		const last = this.lastLand;
		const hop = this.hop;
		if (last && !last.clean && hop && now - last.time <= tapLate) {
			last.clean = true;
			this.clean++;
			this.flash = now;
			this.length = this.length / decay * cleanDecay;
			this.hop = this.makeHop(hop.fromDepth, hop.fromX, hop.start);
			// That tap was for the bounce that just happened, so the next bounce still gets its own.
			this.tapsThisHop = 0;
			this.tapTime = Number.NEGATIVE_INFINITY;
		}
	}

	private launch(shot: IThrow, auto: boolean): void {
		const { width } = this.pond;
		const horizon = this.pond.horizonY;
		const water = this.water;
		const fromY = Math.max(horizon + water * 0.3, Math.min(this.pond.height - 4, shot.y));
		this.depth = Math.max(1, Math.min(5, water / (fromY - horizon)));
		this.lateral = (shot.x - width / 2) / (width / 2) * this.depth;
		this.drift = shot.drift;
		this.length = auto ? 3.3 + 0.4 * shot.power : 0.35 + 2.85 * shot.power;
		this.speed = auto ? autoSpeed : 1;
		this.auto = auto;
		this.skips = 0;
		this.clean = 0;
		this.ringsHit = 0;
		this.splashes = [];
		this.lastLand = undefined;
		this.tapsThisHop = 0;
		this.tapTime = Number.NEGATIVE_INFINITY;
		this.phase = 'flying';
		this.anchor = undefined;
		this.hop = this.makeHop(this.depth, this.lateral, this.pond.now());
		this.pond.requestDraw();
	}

	private makeHop(depth: number, lateral: number, start: number): IHop {
		const length = this.length;
		const toDepth = depth + length;
		return {
			fromDepth: depth,
			toDepth: Math.min(toDepth, farShore),
			fromX: lateral,
			toX: lateral + this.drift * length,
			start,
			duration: (0.2 + 0.17 * Math.sqrt(length)) / this.speed,
			lift: 0.05 + 0.07 * length,
			crossing: toDepth >= farShore,
		};
	}

	/** Three rings on the water to aim through, nearer ones first. */
	private userRings(): IRing[] {
		return [2.6, 4.9, 8.4].map((depth, i) => ({ depth, lateral: (pondHash(this.seed, i, 19) - 0.5) * 0.9 * depth, lit: 0 }));
	}

	/** Rings where the computer's stone will land, so its round shows what the rings are for. */
	private plannedRings(): IRing[] {
		const rings: IRing[] = [];
		let depth = this.depth;
		let lateral = this.lateral;
		let length = this.length;
		for (let i = 1; i <= 8 && depth + length < farShore; i++) {
			depth += length;
			lateral += this.drift * length;
			length *= autoDecay;
			if (i === 2 || i === 4 || i === 6) {
				rings.push({ depth, lateral, lit: 0 });
			}
		}
		return rings;
	}

	private project(lateral: number, depth: number, lift = 0): { x: number; y: number } {
		const { width } = this.pond;
		const horizon = this.pond.horizonY;
		const water = this.water;
		return {
			x: width / 2 + lateral * (width / 2) / depth,
			y: horizon + water / depth - lift * water / depth,
		};
	}

	/** Moves the stone along, once per frame: it lands, skips and sinks on time. */
	tick(): void {
		const now = this.pond.now();
		while (this.phase === 'flying' && this.hop && now - this.hop.start >= this.hop.duration) {
			this.land(this.hop);
		}
		this.splashes = this.splashes.filter(splash => now - splash.born < splash.life);
	}

	private land(hop: IHop): void {
		const at = this.project(hop.toX, hop.toDepth);
		const time = hop.start + hop.duration;
		const u = this.pond.width / 100;
		this.depth = hop.toDepth;
		this.lateral = hop.toX;
		for (const ring of this.rings) {
			if (!ring.lit) {
				const center = this.project(ring.lateral, ring.depth);
				const rx = ringRadius(u, ring.depth);
				if (Math.hypot((at.x - center.x) / rx, (at.y - center.y) / (rx * 0.34)) <= 1.25) {
					ring.lit = time;
					this.ringsHit++;
					this.burst(center.x, center.y, time, PondTone.warm, 7, 1 / Math.sqrt(ring.depth));
				}
			}
		}
		if (hop.crossing) {
			this.skips++;
			this.pond.ripple(at.x, at.y, 0.45, PondTone.warm);
			this.end(at, true);
			return;
		}
		const clean = this.auto || (this.tapTime >= time - tapEarly && this.tapTime <= time + 0.02);
		const next = this.length * (this.auto ? autoDecay : clean ? cleanDecay : decay);
		const scale = 1 / Math.sqrt(hop.toDepth);
		if (next < 0.22) {
			this.pond.ripple(at.x, at.y, 1.2 * Math.max(0.45, scale * 1.4), PondTone.bright);
			this.burst(at.x, at.y, time, PondTone.bright, 8, scale);
			this.end(at, false);
			return;
		}
		this.skips++;
		if (clean) {
			this.clean++;
			this.flash = time;
		}
		this.pond.ripple(at.x, at.y, 0.8 * Math.max(0.45, scale * 1.4), clean ? PondTone.warm : PondTone.bright);
		this.burst(at.x, at.y, time, PondTone.bright, 4, scale);
		this.splashes = this.splashes.filter(splash => !splash.text);
		this.splashes.push({ x: at.x, y: at.y - 5 * u, vx: 0, vy: -22, born: time, life: 0.6, size: (this.auto ? 3.4 : 4.2) * u, text: String(this.skips), tone: clean ? PondTone.warm : PondTone.bright });
		this.length = next;
		this.lastLand = { time, clean };
		this.tapsThisHop = 0;
		this.hop = this.makeHop(this.depth, this.lateral, time);
	}

	private burst(x: number, y: number, time: number, tone: number, count: number, scale: number): void {
		const u = this.pond.width / 100;
		for (let i = 0; i < count; i++) {
			const angle = Math.PI * (0.15 + 0.7 * pondHash(this.seed * 31 + i, Math.round(time * 100), 5));
			const speed = (70 + 110 * pondHash(i, Math.round(time * 100), 6)) * scale;
			this.splashes.push({ x, y, vx: Math.cos(angle) * speed * 1.4, vy: -Math.sin(angle) * speed * 1.6, born: time, life: 0.42 + 0.24 * pondHash(i, 3, Math.round(time * 100)), size: (1.6 + 2 * scale) * u, tone });
		}
	}

	private end(at: { x: number; y: number }, crossed: boolean): void {
		const round: IPondSkipRound = { skips: this.skips, clean: this.clean, rings: this.ringsHit, crossed, auto: this.auto, x: at.x, y: at.y };
		this.phase = 'idle';
		this.hop = undefined;
		this.lastLand = undefined;
		const won = round.auto || crossed || round.skips >= skipsToWin;
		const parts = [crossed
			? localize('unwrapped.pond.crossed', "{0} skips, all the way across!", round.skips)
			: round.skips === 0
				? localize('unwrapped.game.skip.plunk', "Plunk.")
				: round.skips === 1
					? localize('unwrapped.lake.skip', "1 skip.")
					: localize('unwrapped.lake.skips', "{0} skips.", round.skips)];
		if (round.rings) {
			parts.push(round.rings === 1 ? localize('unwrapped.pond.ring', "1 ring.") : localize('unwrapped.pond.rings', "{0} rings.", round.rings));
		}
		if (!won) {
			parts.push(localize('unwrapped.game.skip.lost', "It takes {0} to win.", skipsToWin));
		}
		this.host.done({
			won,
			auto: round.auto,
			score: round.skips + round.clean + 2 * round.rings + (crossed ? 5 : 0),
			message: parts.join(' '),
			x: at.x,
			y: at.y,
		});
	}

	/** Draws the rings, the aim, the stone, its timing ring and its splashes. */
	paint(frame: IPondFrame): void {
		const { u } = frame;
		const now = this.pond.now();
		this.paintRings(frame, now);
		if (this.phase === 'idle' && this.invite && !frame.reduced) {
			const bob = Math.sin(now * 2.2) * 0.35 * u;
			pondStone(frame, frame.width / 2, frame.height - 15 * u + bob, 2.6 * u);
		}
		if (this.phase === 'aiming') {
			this.paintAim(frame);
		}
		const hop = this.phase === 'flying' ? this.hop : undefined;
		if (hop) {
			const p = pondClamp((now - hop.start) / hop.duration);
			const depth = hop.fromDepth + (hop.toDepth - hop.fromDepth) * p;
			const lateral = hop.fromX + (hop.toX - hop.fromX) * p;
			const stone = this.project(lateral, depth, hop.lift * Math.sin(Math.PI * p));
			const shadow = this.project(lateral, depth);
			const size = Math.max(0.7, 2.8 / Math.sqrt(depth)) * u;
			frame.dot(shadow.x, shadow.y + size * 0.2, size * 1.1, PondTone.dim, 0.6);
			pondStone(frame, stone.x, stone.y, size);
			// The timing ring closes on the next touchdown, and flashes when a skip is clean.
			const left = hop.start + hop.duration - now;
			if (!hop.crossing && left < cueLead && left > -0.02) {
				const land = this.project(hop.toX, hop.toDepth);
				const k = pondClamp(left / cueLead);
				const inWindow = left <= tapEarly;
				pondRing(frame, land.x, land.y, (1 + 2.4 * k) * ringRadius(u, hop.toDepth) * 0.55, inWindow ? PondTone.warm : PondTone.mid, 10, '\u00b7');
			}
		}
		const sinceFlash = now - this.flash;
		if (sinceFlash >= 0 && sinceFlash < 0.35 && this.lastLand) {
			const at = this.project(this.lateral, this.depth);
			pondRing(frame, at.x, at.y, ringRadius(u, this.depth) * (0.6 + sinceFlash * 2.4), PondTone.warm, 14, '+');
		}
		for (const splash of this.splashes) {
			const age = now - splash.born;
			if (age < 0) {
				continue;
			}
			const fade = 1 - age / splash.life;
			const x = splash.x + splash.vx * age;
			const y = splash.y + splash.vy * age + (splash.text ? 0 : 420 * age * age);
			if (splash.text) {
				frame.label(splash.text, x, y, splash.size, splash.tone, 'center', 600);
			} else if (y > this.pond.horizonY) {
				frame.glyph(fade > 0.66 ? '*' : fade > 0.33 ? '\'' : '\u00b7', x, y, splash.size, fade > 0.5 ? splash.tone : PondTone.mid);
			}
		}
	}

	private paintRings(frame: IPondFrame, now: number): void {
		const { u } = frame;
		const show = this.phase !== 'idle' ? pondClamp((now - this.ringsShown) / 0.3) : 0;
		if (!show && !this.rings.some(ring => ring.lit && now - ring.lit < 0.6)) {
			return;
		}
		for (const ring of this.rings) {
			const center = this.project(ring.lateral, ring.depth);
			const radius = ringRadius(u, ring.depth);
			if (ring.lit) {
				const age = now - ring.lit;
				if (age < 0.6 || this.phase !== 'idle') {
					pondRing(frame, center.x, center.y, radius * (1 + Math.min(age, 0.6) * 0.5), PondTone.warm, 16, 'o');
				}
			} else if (show) {
				pondRing(frame, center.x, center.y, radius, show > 0.99 ? PondTone.bright : PondTone.mid, 16, 'o');
			}
		}
	}

	/** The stone pulled back, and dots across the water where its first skips will land. */
	private paintAim(frame: IPondFrame): void {
		const { u } = frame;
		const anchor = this.anchor;
		const pointer = this.pointer;
		if (!anchor || !pointer) {
			return;
		}
		const shot = this.shot();
		pondStone(frame, pointer.x, pointer.y, 2.8 * u);
		if (!shot || shot.x !== pointer.x) {
			return;
		}
		const steps = Math.max(2, Math.round(Math.hypot(anchor.x - pointer.x, anchor.y - pointer.y) / (2.4 * u)));
		for (let i = 1; i < steps; i++) {
			frame.dot(pointer.x + (anchor.x - pointer.x) * i / steps, pointer.y + (anchor.y - pointer.y) * i / steps, 0.7 * u, PondTone.mid);
		}
		const horizon = this.pond.horizonY;
		const fromY = Math.max(horizon + this.water * 0.3, Math.min(this.pond.height - 4, shot.y));
		let depth = Math.max(1, Math.min(5, this.water / (fromY - horizon)));
		let lateral = (shot.x - frame.width / 2) / (frame.width / 2) * depth;
		let length = 0.35 + 2.85 * shot.power;
		for (let hop = 0; hop < 3 && length >= 0.22; hop++) {
			const toDepth = Math.min(farShore, depth + length);
			const toX = lateral + shot.drift * length;
			const lift = 0.05 + 0.07 * length;
			for (let i = 1; i <= 7; i++) {
				const p = i / 8;
				const at = this.project(lateral + (toX - lateral) * p, depth + (toDepth - depth) * p, lift * Math.sin(Math.PI * p));
				frame.dot(at.x, at.y, Math.max(0.5, 1.1 / Math.sqrt(depth)) * u, hop ? PondTone.mid : PondTone.bright);
			}
			const land = this.project(toX, toDepth);
			frame.glyph('x', land.x, land.y, Math.max(1.6, 3.2 / Math.sqrt(toDepth)) * u, PondTone.mid);
			depth = toDepth;
			lateral = toX;
			length *= decay;
		}
	}
}

function ringRadius(u: number, depth: number): number {
	return 7.5 * u / Math.sqrt(depth);
}
