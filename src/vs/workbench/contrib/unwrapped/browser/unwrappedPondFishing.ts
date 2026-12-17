/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IPondFrame, PondTone, TAU, pondClamp, pondEaseOut, pondHash } from './unwrappedPond.js';
import { IPondGame, IPondGameHost, PondGameKey, PondGameState, pondGameName } from './unwrappedPondGames.js';

interface IFish {
	readonly kind: number;
	/** Its weight in pounds, before how well it was played. */
	readonly weight: number;
	/** How hard it pulls in a burst. */
	readonly strength: number;
	/** When it nibbles, and when it bites, in seconds after the bobber lands. */
	readonly nibbles: readonly number[];
	readonly bite: number;
	/** How long the bobber stays under once it bites, the time there is to hook it. */
	readonly window: number;
	/** Its bursts: how often, and how long each lasts. */
	readonly every: number;
	readonly burst: number;
	readonly seed: number;
}

interface ISplash {
	readonly x: number;
	readonly y: number;
	readonly vx: number;
	readonly vy: number;
	readonly born: number;
	readonly life: number;
	readonly size: number;
	readonly tone: number;
}

type Phase = 'idle' | 'swing' | 'flying' | 'waiting' | 'hooked' | 'leap';
type Loss = 'early' | 'missed' | 'snap' | 'slack';

/** The fish in the lake, smaller first. Each round a different one bites, and later rounds bring bigger ones. */
const kinds = [
	{ name: () => localize('unwrapped.game.fishing.perch', "perch"), weight: 2, tone: PondTone.yellow },
	{ name: () => localize('unwrapped.game.fishing.trout', "trout"), weight: 4, tone: PondTone.warm },
	{ name: () => localize('unwrapped.game.fishing.bass', "bass"), weight: 5, tone: PondTone.green },
	{ name: () => localize('unwrapped.game.fishing.pike', "pike"), weight: 8, tone: PondTone.blue },
	{ name: () => localize('unwrapped.game.fishing.carp', "carp"), weight: 11, tone: PondTone.orange },
];

/** The nearest and farthest a cast lands, as depth on the water: 1 is the near shore. */
const nearCast = 1.8;
const farCast = 4.8;
/** Seconds for the cast to swing from near to far. */
const swingTime = 1.05;
const flightTime = 0.5;
/** Where the fish is landed. */
const landDepth = 1.2;
const leapTime = 0.85;
/** A press that barely moves and lets go sooner than this, in seconds, is a click. */
const clickHold = 0.2;
const clickTravel = 8;
/** Tension in this range plays the fish well, which makes it heavier when landed. */
const sweetLow = 0.28;
const sweetHigh = 0.78;
/** Seconds of slack line before the fish slips the hook. */
const slackTime = 1.7;
/** A key press reels for this long, and each repeat of a held key keeps reeling a little longer. */
const keyHold = 0.5;
const keyRepeat = 0.16;

/** The computer's round, in seconds from its start: it casts, hooks at once, reels steadily and lands the fish. */
const autoCast = 0.4;
const autoFlight = 0.32;
const autoBite = 0.3;
const autoReel = 0.95;
const autoLeap = 0.5;

/**
 * Fishing: hold on the water to swing the cast and let go to cast. Wait for the bobber to go under, not just twitch,
 * and press to hook the fish. Then hold to reel and let go when the line pulls tight: too tight and it snaps, too
 * slack and the fish slips away. Land it to turn the page. The computer's round casts, hooks and reels in one go.
 */
export class PondFishing implements IPondGame {
	readonly id = 'fishing';
	readonly name = pondGameName('fishing');
	readonly howTo = localize('unwrapped.game.fishing.howTo', "Hold on the water and let go to cast. Press when the bobber goes under, then hold to reel and ease off when the line pulls tight.");
	private phase: Phase = 'idle';
	private auto = false;
	private keyboard = false;
	private seed = 3;
	private level = 0;
	private fish: IFish | undefined;
	private start0 = 0;
	private pressTime = 0;
	private pressX = 0;
	private pressY = 0;
	private aim = 0;
	private castDepth = 3;
	private castLateral = 0;
	private castAt = 0;
	private landedAt = 0;
	private hookedAt = 0;
	private depth = 3;
	private lateral = 0;
	private tension = 0.35;
	private slack = 0;
	private good = 0;
	private played = 0;
	private holding = false;
	private holdUntil = Number.NEGATIVE_INFINITY;
	private lastKey = Number.NEGATIVE_INFINITY;
	private lastTick = 0;
	private leapFrom = { x: 0, y: 0, depth: 1 };
	private leapStart = 0;
	private weight = 0;
	private splashes: ISplash[] = [];
	private lost: { loss: Loss; time: number; x: number; y: number } | undefined;
	private burstSplash = -1;
	invite = false;

	constructor(private readonly host: IPondGameHost) { }

	private get pond() {
		return this.host.pond;
	}

	get state(): PondGameState {
		return this.phase === 'idle' ? 'idle' : this.phase === 'swing' && !this.keyboard && !this.auto ? 'ready' : 'playing';
	}

	get autoPlaying(): boolean {
		return this.auto && this.phase !== 'idle';
	}

	/** The bobber is under: a fish has bitten, and a press now hooks it. */
	get biting(): boolean {
		const fish = this.fish;
		const since = this.pond.now() - this.landedAt;
		return this.phase === 'waiting' && !!fish && since >= fish.bite && since <= fish.bite + fish.window;
	}

	/** How tight the line is, from 0 to 1, where it snaps. */
	get lineTension(): number {
		return this.tension;
	}

	canStart(_x: number, y: number): boolean {
		return y > this.pond.horizonY + 8;
	}

	private get water(): number {
		return this.pond.height - this.pond.horizonY;
	}

	press(x: number, y: number): void {
		if (this.auto) {
			return;
		}
		const now = this.pond.now();
		switch (this.phase) {
			case 'idle':
				this.begin(false);
				this.pressTime = now;
				this.pressX = x;
				this.pressY = y;
				this.aimAt(x);
				return;
			case 'swing':
				if (this.keyboard) {
					this.aimAt(x);
					this.cast();
				}
				return;
			case 'waiting':
				this.strike();
				return;
			case 'hooked':
				this.holding = true;
				return;
		}
	}

	move(x: number, _y: number): void {
		if (this.phase === 'swing' && !this.keyboard && !this.auto) {
			this.aimAt(x);
		}
	}

	release(x: number, y: number): 'click' | 'play' | 'none' {
		if (this.auto) {
			return 'none';
		}
		this.holding = false;
		if (this.phase !== 'swing' || this.keyboard) {
			return 'none';
		}
		if (this.pond.now() - this.pressTime < clickHold && Math.hypot(x - this.pressX, y - this.pressY) < clickTravel) {
			this.phase = 'idle';
			this.fish = undefined;
			return 'click';
		}
		this.cast();
		return 'play';
	}

	key(key: PondGameKey): boolean {
		if (this.auto || key !== 'action') {
			return false;
		}
		const now = this.pond.now();
		switch (this.phase) {
			case 'swing':
				this.cast();
				return true;
			case 'waiting':
				this.strike();
				return true;
			case 'hooked': {
				// Only key presses arrive, so a press reels for a moment and a held key's repeats keep it reeling.
				const repeat = now - this.lastKey < 0.6;
				this.lastKey = now;
				this.holdUntil = Math.max(this.holdUntil, now + (repeat ? keyRepeat : keyHold));
				return true;
			}
			case 'flying':
				return true;
		}
		return false;
	}

	/** From the keyboard: the cast swings, Space casts, Space hooks and Space reels. */
	start(): void {
		if (this.phase !== 'idle') {
			return;
		}
		this.begin(false);
		this.keyboard = true;
		this.aimAt(this.pond.width / 2);
	}

	/** The computer casts smoothly, hooks the fish at once, reels it in steadily and lands it. */
	autoPlay(): void {
		this.reset();
		this.begin(true);
		this.aim = (pondHash(this.seed, 4, 23) - 0.5) * 0.5;
	}

	finish(): void {
		if (!this.auto || this.phase === 'idle') {
			return;
		}
		const at = this.phase === 'leap' ? this.leapPoint(this.pond.now()) : this.project(this.lateral, this.depth);
		this.win(at.x, at.y);
	}

	reset(): void {
		this.phase = 'idle';
		this.auto = false;
		this.keyboard = false;
		this.holding = false;
		this.holdUntil = Number.NEGATIVE_INFINITY;
		this.fish = undefined;
		this.lost = undefined;
		this.splashes = [];
	}

	private begin(auto: boolean): void {
		const now = this.pond.now();
		this.auto = auto;
		this.keyboard = false;
		this.holding = false;
		this.holdUntil = Number.NEGATIVE_INFINITY;
		this.lost = undefined;
		this.splashes = [];
		this.seed++;
		this.fish = this.makeFish(this.seed, auto ? 0 : this.level);
		this.phase = 'swing';
		this.start0 = now;
		this.pond.requestDraw();
	}

	/** A fish for the round: later rounds bring bigger fish, which pull harder and bite sooner. */
	private makeFish(seed: number, level: number): IFish {
		const tier = Math.min(kinds.length - 1, Math.floor(level * 0.75 + pondHash(seed, 1, 29) * 1.6));
		const weight = kinds[tier].weight * (0.85 + 0.3 * pondHash(seed, 2, 29));
		const eager = Math.min(level, 5) / 5;
		const bite = 1.8 + 1.8 * pondHash(seed, 3, 29) - 0.6 * eager;
		const nibbles = pondHash(seed, 4, 29) < 0.65 ? [bite * (0.35 + 0.15 * pondHash(seed, 5, 29))] : [];
		if (bite > 2.2 && pondHash(seed, 6, 29) < 0.6) {
			nibbles.push(bite * 0.7);
		}
		return {
			kind: tier,
			weight,
			strength: Math.min(1.3, 0.85 + 0.03 * weight + 0.05 * Math.min(level, 5)),
			nibbles,
			bite,
			window: 0.62 - 0.16 * eager,
			every: 2.1 - 0.5 * eager - 0.4 * pondHash(seed, 7, 29),
			burst: 0.55 + 0.25 * pondHash(seed, 8, 29),
			seed,
		};
	}

	private aimAt(x: number): void {
		this.aim = pondClamp((x - this.pond.width / 2) / (this.pond.width / 2), -1, 1) * 0.45;
	}

	/** How far the cast would land now, from 0 for near to 1 for far, swinging back and forth while you hold. */
	private swing(now: number): number {
		if (this.auto) {
			return 0.55 * pondEaseOut((now - this.start0) / autoCast);
		}
		const t = (now - this.start0) / swingTime;
		return 0.5 - 0.5 * Math.cos(Math.PI * t);
	}

	private cast(): void {
		if (this.phase !== 'swing') {
			return;
		}
		const now = this.pond.now();
		const swing = this.swing(now);
		this.castDepth = nearCast + (farCast - nearCast) * swing;
		this.castLateral = this.aim * this.castDepth;
		this.depth = this.castDepth;
		this.lateral = this.castLateral;
		this.castAt = now;
		this.phase = 'flying';
		this.pond.requestDraw();
	}

	/** A press while the bobber floats: in time if it has just gone under, too soon if not. */
	private strike(): void {
		const fish = this.fish;
		if (this.phase !== 'waiting' || !fish) {
			return;
		}
		const since = this.pond.now() - this.landedAt;
		if (since >= fish.bite && since <= fish.bite + fish.window) {
			this.hook();
		} else {
			this.lose('early');
		}
	}

	private hook(): void {
		const now = this.pond.now();
		this.phase = 'hooked';
		this.hookedAt = now;
		this.lastTick = now;
		this.tension = 0.42;
		this.slack = 0;
		this.good = 0;
		this.played = 0;
		const at = this.project(this.lateral, this.depth);
		this.pond.ripple(at.x, at.y, 0.7 / Math.sqrt(this.depth) + 0.3, PondTone.bright);
		this.burst(at.x, at.y, now, PondTone.bright, 6, 1 / Math.sqrt(this.depth));
	}

	/** How hard the fish pulls at a moment: steady, with bursts. */
	private pull(now: number): number {
		const fish = this.fish;
		if (!fish) {
			return 0;
		}
		const t = now - this.hookedAt - 0.5;
		if (t < 0) {
			return 0.2;
		}
		const index = Math.floor(t / fish.every);
		const offset = (0.15 + 0.45 * pondHash(index, 9, fish.seed)) * fish.every;
		const into = t - index * fish.every - offset;
		const inBurst = into >= 0 && into < fish.burst;
		return inBurst ? 0.55 + 0.45 * Math.sin(Math.PI * into / fish.burst) : 0.18;
	}

	private bursting(now: number): number {
		const fish = this.fish;
		if (!fish) {
			return -1;
		}
		const t = now - this.hookedAt - 0.5;
		const index = Math.floor(t / fish.every);
		const offset = (0.15 + 0.45 * pondHash(index, 9, fish.seed)) * fish.every;
		const into = t - index * fish.every - offset;
		return t >= 0 && into >= 0 && into < fish.burst ? index : -1;
	}

	tick(): void {
		const now = this.pond.now();
		const fish = this.fish;
		this.splashes = this.splashes.filter(splash => now - splash.born < splash.life);
		if (!fish) {
			return;
		}
		if (this.auto) {
			this.autoTick(now, fish);
			return;
		}
		switch (this.phase) {
			case 'flying':
				if (now - this.castAt >= flightTime) {
					this.land(now);
				}
				break;
			case 'waiting': {
				const since = now - this.landedAt;
				if (since > fish.bite + fish.window) {
					this.lose('missed');
				}
				break;
			}
			case 'hooked':
				this.reel(now, fish);
				break;
			case 'leap':
				if (now - this.leapStart >= leapTime) {
					const at = this.leapPoint(this.leapStart + leapTime * 0.5);
					this.win(at.x, at.y);
				}
				break;
		}
	}

	private land(now: number): void {
		this.phase = 'waiting';
		this.landedAt = now;
		const at = this.project(this.castLateral, this.castDepth);
		this.pond.ripple(at.x, at.y, 0.35 + 0.4 / Math.sqrt(this.castDepth), PondTone.mid);
	}

	/** Reeling: holding pulls the fish in and tightens the line, the fish pulls back in bursts, and letting go eases it. */
	private reel(now: number, fish: IFish): void {
		const dt = Math.min(0.05, Math.max(0, now - this.lastTick));
		this.lastTick = now;
		const holding = this.holding || now < this.holdUntil;
		const pull = this.pull(now) * fish.strength;
		if (holding) {
			this.tension += (0.3 + 0.62 * pull) * dt;
			this.depth -= 1.05 * (1 - 0.5 * Math.min(1, pull)) * dt;
		} else {
			this.tension -= (0.72 - 0.3 * pull) * dt;
			this.depth = Math.min(farCast + 0.5, this.depth + 0.2 * pull * dt);
		}
		this.tension = pondClamp(this.tension, 0, 1.1);
		this.lateral = this.castLateral * (this.depth / this.castDepth) + Math.sin(now * 1.6 + fish.seed) * 0.22 * this.depth * (0.4 + pull);
		this.played += dt;
		if (this.tension >= sweetLow && this.tension <= sweetHigh) {
			this.good += dt;
		}
		const burst = this.bursting(now);
		if (burst >= 0 && burst !== this.burstSplash) {
			this.burstSplash = burst;
			const at = this.project(this.lateral, this.depth);
			this.pond.ripple(at.x, at.y, 0.45 + 0.4 / Math.sqrt(this.depth), PondTone.mid);
			this.burst(at.x, at.y, now, PondTone.mid, 5, 1 / Math.sqrt(this.depth));
		}
		if (this.tension >= 1) {
			this.lose('snap');
		} else if (this.tension < 0.1) {
			this.slack += dt;
			if (this.slack > slackTime) {
				this.lose('slack');
			}
		} else {
			this.slack = 0;
		}
		if (this.phase === 'hooked' && this.depth <= landDepth) {
			this.depth = landDepth;
			const quality = this.played > 0 ? this.good / this.played : 0;
			const reach = (this.castDepth - nearCast) / (farCast - nearCast);
			this.weight = Math.max(1, Math.round(fish.weight * (0.7 + 0.45 * quality) * (0.85 + 0.3 * reach)));
			this.leap(now);
		}
	}

	private leap(now: number): void {
		const at = this.project(this.lateral, this.depth);
		this.leapFrom = { x: at.x, y: at.y, depth: this.depth };
		this.leapStart = now;
		this.phase = 'leap';
		this.pond.ripple(at.x, at.y, 0.9, PondTone.warm);
		this.burst(at.x, at.y, now, PondTone.bright, 7, 0.9);
	}

	/** The fish's arc out of the water and back in. */
	private leapPoint(now: number): { x: number; y: number } {
		const p = pondClamp((now - this.leapStart) / (this.auto ? autoLeap : leapTime));
		const { u } = this.unit();
		const side = this.leapFrom.x < this.pond.width / 2 ? 1 : -1;
		return {
			x: this.leapFrom.x + side * p * 16 * u,
			y: this.leapFrom.y - Math.sin(Math.PI * p) * 15 * u,
		};
	}

	/** The computer's round, played by the clock so it always takes the same time. */
	private autoTick(now: number, fish: IFish): void {
		const t = now - this.start0;
		if (this.phase === 'swing' && t >= autoCast) {
			this.cast();
		}
		if (this.phase === 'flying' && t >= autoCast + autoFlight) {
			this.land(now);
		}
		if (this.phase === 'waiting' && t >= autoCast + autoFlight + autoBite) {
			this.hook();
		}
		if (this.phase === 'hooked') {
			const p = pondClamp((t - autoCast - autoFlight - autoBite) / autoReel);
			const eased = p * p * (3 - 2 * p);
			this.depth = this.castDepth + (landDepth - this.castDepth) * eased;
			this.lateral = this.castLateral * (this.depth / this.castDepth) + Math.sin(now * 5 + fish.seed) * 0.1 * this.depth;
			this.tension = 0.5 + 0.12 * Math.sin(now * 9);
			if (p >= 1) {
				this.weight = Math.max(1, Math.round(fish.weight));
				this.leap(now);
			}
		}
		if (this.phase === 'leap' && now - this.leapStart >= autoLeap) {
			const at = this.leapPoint(now);
			this.win(at.x, at.y);
		}
	}

	private win(x: number, y: number): void {
		const fish = this.fish;
		const auto = this.auto;
		const weight = this.weight || Math.round(fish?.weight ?? 1);
		const name = kinds[fish?.kind ?? 0].name();
		this.phase = 'idle';
		this.auto = false;
		this.keyboard = false;
		this.holding = false;
		this.level += auto ? 0 : 1;
		this.pond.ripple(x, Math.max(y, this.pond.horizonY + 6), 0.8, PondTone.warm);
		this.lost = undefined;
		this.host.done({
			won: true,
			auto,
			score: weight * 10,
			message: localize('unwrapped.game.fishing.landed', "Landed a {0} lb {1}!", weight, name),
			x,
			y: Math.max(y, this.pond.horizonY + 6),
		});
	}

	private lose(loss: Loss): void {
		const now = this.pond.now();
		const at = this.project(this.lateral, this.depth);
		this.phase = 'idle';
		this.keyboard = false;
		this.holding = false;
		this.level++;
		this.lost = { loss, time: now, x: at.x, y: at.y };
		this.pond.ripple(at.x, at.y, 0.6, loss === 'snap' ? PondTone.red : PondTone.mid);
		if (loss === 'snap') {
			this.burst(at.x, at.y, now, PondTone.red, 6, 0.8);
		}
		const message = loss === 'early'
			? localize('unwrapped.game.fishing.early', "Too soon. It swam off.")
			: loss === 'missed'
				? localize('unwrapped.game.fishing.missed', "It got away.")
				: loss === 'snap'
					? localize('unwrapped.game.fishing.snap', "Snap! The line broke.")
					: localize('unwrapped.game.fishing.slack', "Too slack. It slipped the hook.");
		this.host.done({ won: false, auto: false, score: 0, message, x: at.x, y: at.y });
	}

	private burst(x: number, y: number, time: number, tone: number, count: number, scale: number): void {
		const { u } = this.unit();
		for (let i = 0; i < count; i++) {
			const angle = Math.PI * (0.15 + 0.7 * pondHash(this.seed * 31 + i, Math.round(time * 100), 5));
			const speed = (60 + 90 * pondHash(i, Math.round(time * 100), 6)) * scale;
			this.splashes.push({ x, y, vx: Math.cos(angle) * speed, vy: -Math.sin(angle) * speed * 1.4, born: time, life: 0.4 + 0.2 * pondHash(i, 3, Math.round(time * 100)), size: (1.5 + 1.8 * scale) * u, tone });
		}
	}

	// --- The water

	private unit(): { u: number } {
		return { u: this.pond.width / 100 };
	}

	private project(lateral: number, depth: number, lift = 0): { x: number; y: number } {
		const { width } = this.pond;
		return {
			x: width / 2 + lateral * (width / 2) / depth,
			y: this.pond.horizonY + this.water / depth - lift * this.water / depth,
		};
	}

	/** Where the line starts: a reel at the near shore, just below the middle of the card. */
	private reelPoint(): { x: number; y: number } {
		const { u } = this.unit();
		return { x: this.pond.width / 2 + 9 * u, y: this.pond.height - 5 * u };
	}

	// --- Drawing

	paint(frame: IPondFrame): void {
		const now = this.pond.now();
		this.paintSplashes(frame, now);
		if (this.lost && now - this.lost.time < 1.2) {
			this.paintLoss(frame, now, this.lost);
		}
		if (this.phase === 'idle' || !this.fish) {
			return;
		}
		const { u } = frame;
		const origin = this.reelPoint();
		if (this.phase === 'swing') {
			const swing = this.swing(now);
			const depth = nearCast + (farCast - nearCast) * swing;
			const land = this.project(this.aim * depth, depth);
			this.paintLine(frame, origin, land, 0.6, PondTone.bright, 0, true);
			frame.glyph('x', land.x, land.y, Math.max(2.6, 5.4 / Math.sqrt(depth)) * u, PondTone.bright, false, 700);
			this.paintReel(frame, origin, 0, now);
			return;
		}
		if (this.phase === 'flying') {
			const p = pondClamp((now - this.castAt) / (this.auto ? autoFlight : flightTime));
			const depth = 1 + (this.castDepth - 1) * p;
			const at = this.project(this.castLateral * p, depth, 0.55 * Math.sin(Math.PI * p) * (this.castDepth - 1) / depth);
			this.paintLine(frame, origin, at, 0.15, PondTone.dim, 0, false);
			paintBobber(frame, at.x, at.y, this.bobberSize(depth), 0);
			this.paintReel(frame, origin, 0, now);
			return;
		}
		const at = this.project(this.lateral, this.depth);
		if (this.phase === 'waiting') {
			const fish = this.fish;
			const since = now - this.landedAt;
			let dip = Math.sin(now * 2.6) * 0.12;
			for (const nibble of fish.nibbles) {
				const k = since - nibble;
				if (k >= 0 && k < 0.22) {
					dip = Math.sin(Math.PI * k / 0.22) * 0.55;
				}
			}
			const bitten = since >= fish.bite;
			if (bitten) {
				dip = 1.6;
				if (since - fish.bite < 0.05) {
					this.biteSplash(at.x, at.y, now);
				}
			}
			this.paintLine(frame, origin, at, 0.55, PondTone.dim, 0, false);
			paintBobber(frame, at.x, at.y, this.bobberSize(this.depth), dip);
			this.paintReel(frame, origin, 0, now);
			return;
		}
		if (this.phase === 'hooked') {
			const tension = this.tension;
			const tone = tension > 0.8 ? PondTone.red : tension > 0.45 ? PondTone.warm : PondTone.mid;
			// The fish under the line: a dark shape that thrashes when it pulls.
			const scale = 1 / Math.sqrt(this.depth);
			const pulling = this.bursting(now) >= 0;
			for (let i = -1; i <= 1; i++) {
				frame.glyph(pulling ? '~' : '-', at.x + i * 2.4 * u * scale + (pulling ? Math.sin(now * 30 + i) * 0.6 * u : 0), at.y + 0.6 * u * scale, Math.max(4, 4 * u * scale), PondTone.dim);
			}
			this.paintLine(frame, origin, at, 1 - tension, tone, tension, false);
			this.paintReel(frame, origin, tension, now);
			return;
		}
		if (this.phase === 'leap') {
			const p = pondClamp((now - this.leapStart) / (this.auto ? autoLeap : leapTime));
			const point = this.leapPoint(now);
			this.paintLine(frame, origin, point, 0.1, PondTone.warm, 0.5, false);
			paintFish(frame, point.x, point.y, 4.6 * u, kinds[this.fish.kind].tone, this.leapFrom.x < frame.width / 2 ? 1 : -1, p);
			this.paintReel(frame, origin, 0.5, now);
		}
	}

	private bobberSize(depth: number): number {
		return Math.max(1.5, 2.1 * this.unit().u / Math.sqrt(Math.max(1, depth)));
	}

	private biteSplash(x: number, y: number, now: number): void {
		if (this.splashes.some(splash => now - splash.born < 0.1)) {
			return;
		}
		this.pond.ripple(x, y, 0.5 + 0.4 / Math.sqrt(this.depth), PondTone.bright);
		this.burst(x, y, now, PondTone.bright, 5, 1 / Math.sqrt(this.depth));
	}

	/** The line from the reel to the bobber or the fish, in glyphs, sagging when slack and taut when tight. */
	private paintLine(frame: IPondFrame, from: { x: number; y: number }, to: { x: number; y: number }, sag: number, tone: number, tension: number, dotted: boolean): void {
		const { u } = frame;
		const length = Math.hypot(to.x - from.x, to.y - from.y);
		const steps = Math.max(4, Math.round(length / ((dotted ? 3.2 : 2.2) * u)));
		const droop = sag * Math.min(14 * u, length * 0.18);
		const shake = tension > 0.8 ? (tension - 0.8) * 4 : 0;
		for (let i = 1; i < steps; i++) {
			const p = i / steps;
			const x = from.x + (to.x - from.x) * p + (shake ? Math.sin(i * 2.1 + this.pond.now() * 40) * shake * 0.5 * u : 0);
			const y = from.y + (to.y - from.y) * p + droop * 4 * p * (1 - p);
			if (frame.quiet(x, y, 1)) {
				continue;
			}
			const size = (1.6 + 1.8 * (1 - p)) * u;
			frame.glyph(dotted || tension <= 0.45 ? '\u00b7' : '-', x, y, size, tone, false, 700);
		}
	}

	/** The reel at the near shore: a small arc of dots that fills as the line tightens. */
	private paintReel(frame: IPondFrame, at: { x: number; y: number }, tension: number, now: number): void {
		const { u } = frame;
		const dots = 13;
		const lit = Math.round(tension * dots);
		const spin = this.holding || now < this.holdUntil ? now * 9 : 0;
		frame.dot(at.x, at.y, 1.2 * u, PondTone.mid);
		for (let i = 0; i < dots; i++) {
			const angle = Math.PI * (1 + i / (dots - 1));
			const x = at.x + Math.cos(angle) * 4.6 * u;
			const y = at.y + Math.sin(angle) * 3.4 * u;
			const tone = i < lit ? (i >= dots * 0.8 ? PondTone.red : i >= dots * 0.45 ? PondTone.warm : PondTone.mid) : PondTone.faint;
			frame.dot(x, y, (i < lit ? 1 : 0.8) * u, tone);
		}
		if (spin) {
			frame.dot(at.x + Math.cos(spin) * 1.8 * u, at.y + Math.sin(spin) * 1.8 * u, 0.7 * u, PondTone.bright);
		}
	}

	private paintSplashes(frame: IPondFrame, now: number): void {
		for (const splash of this.splashes) {
			const age = now - splash.born;
			if (age < 0) {
				continue;
			}
			const fade = 1 - age / splash.life;
			const x = splash.x + splash.vx * age;
			const y = splash.y + splash.vy * age + 380 * age * age;
			if (y > this.pond.horizonY) {
				frame.glyph(fade > 0.66 ? '*' : fade > 0.33 ? '\'' : '\u00b7', x, y, splash.size, fade > 0.5 ? splash.tone : PondTone.mid);
			}
		}
	}

	/** What's left of a lost round for a moment: a snapped line falling slack, or rings where the fish went. */
	private paintLoss(frame: IPondFrame, now: number, lost: { loss: Loss; time: number; x: number; y: number }): void {
		const age = now - lost.time;
		const fade = 1 - age / 1.2;
		if (lost.loss === 'snap') {
			const origin = this.reelPoint();
			const end = { x: origin.x + (lost.x - origin.x) * 0.45, y: origin.y + (lost.y - origin.y) * 0.45 + age * 40 };
			this.paintLine(frame, origin, end, 1, fade > 0.5 ? PondTone.red : PondTone.dim, 0, false);
		} else if (lost.loss !== 'early' || age < 0.6) {
			paintBobber(frame, lost.x, lost.y, this.bobberSize(this.depth), lost.loss === 'missed' ? 0.3 * Math.sin(now * 3) : 0);
		}
	}
}

/** The bobber, a red and white float in square pixels. It dips when a fish nibbles and goes under when one bites. */
function paintBobber(frame: IPondFrame, x: number, y: number, p: number, dip: number): void {
	const sink = dip * p * 1.6;
	if (dip < 1.2) {
		frame.dot(x, y - p * 1.6 + sink, p * 1.1, PondTone.red);
		frame.dot(x, y - p * 0.6 + sink, p * 1.1, PondTone.bright);
		frame.dot(x, y - p * 2.5 + sink, p * 0.55, PondTone.mid);
	}
	frame.glyph('-', x - p * 2.2, y + p * 0.4, Math.max(4, p * 3), PondTone.mid, true);
	frame.glyph('-', x + p * 2.2, y + p * 0.4, Math.max(4, p * 3), PondTone.mid, true);
}

/** A little glyph fish, ><>, leaping out of the water and back in. */
function paintFish(frame: IPondFrame, x: number, y: number, size: number, tone: number, facing: number, p: number): void {
	const glyphs = facing > 0 ? ['>', '<', '>'] : ['<', '>', '<'];
	const tilt = (0.5 - p) * 0.6;
	for (let i = 0; i < 3; i++) {
		const offset = (i - 1) * size * 0.55 * facing;
		frame.glyph(glyphs[i], x + offset, y - offset * tilt, size, i === 2 ? PondTone.bright : tone, false, 700);
	}
	for (let i = 1; i <= 3; i++) {
		const back = i * size * 0.45;
		frame.dot(x - facing * (size * 0.6 + back), y + back * (0.4 + tilt) + Math.sin(p * TAU + i) * 0.5, Math.max(1, size * 0.12), PondTone.mid, 1 - i * 0.25);
	}
}
