/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IPondFrame, PondTone, pondClamp, pondHash } from './unwrappedPond.js';
import { IPondGame, IPondGameHost, PondGameKey, PondGameState, pondGameName } from './unwrappedPondGames.js';

/** Something drifting along a lane: a log, or a run of bits. */
interface IDrifter {
	/** Where it starts along the lane, and how long it is, in lanes' units across. */
	readonly at: number;
	readonly length: number;
	/** The bits it is made of, or empty for a log. */
	readonly bits: string;
	readonly tone: number;
}

/** A lane of traffic across the boat's path, nearer lanes first. */
interface ILane {
	/** Where it crosses, as a share of the way from the near shore to the far one. */
	readonly progress: number;
	/** Its speed across, in units per second: negative drifts left. */
	readonly speed: number;
	/** How long the lane is before it wraps around. */
	readonly span: number;
	readonly drifters: readonly IDrifter[];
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

type Phase = 'idle' | 'ready' | 'sailing' | 'capsized';

/** How far the boat can steer either side of the middle, in units where 1 is half the width at the near shore. */
const reach = 0.9;
/** Half the boat's width, in the same units. */
const beam = 0.065;
/** The boat starts here and lands here, as a share of the water from the near shore. */
const startShare = 0.1;
const endShare = 0.93;
/** Seconds the reader's boat takes to cross without a burst, and the computer's. */
const crossing = 12;
const autoCrossing = 1.9;
/** How fast the boat turns toward where it is steered, in units per second. */
const steerSpeed = 1.25;
const autoSteer = 4.2;
/** Each arrow press moves the course this far. */
const steerStep = 0.12;
/** A burst: how much faster, for how long, and how long before the next one. */
const burstBoost = 1.9;
const burstTime = 0.7;
const burstCooldown = 2.2;
const clickHold = 0.2;
const clickTravel = 8;
/** The cells the path finder tries across the lake. */
const cells = 41;

const bitRuns = ['0110', '10011', '======', '01011', '110010', '====', '0101', '1001'];
/** How long each bit of a run is, across. */
const bitLength = 0.062;
const bitTones = [PondTone.blue, PondTone.green, PondTone.purple, PondTone.mid];

/**
 * Ferry: a paper boat crosses the lake by itself, from the near shore to the far one, through lanes of logs and bits
 * drifting across its path. Steer left and right through the gaps, and burst ahead when a gap is closing. Lanes nearer
 * the far shore drift faster with narrower gaps, and the boat speeds up as it goes. Hitting anything capsizes it.
 */
export class PondFerry implements IPondGame {
	readonly id = 'ferry';
	readonly name = pondGameName('ferry');
	readonly howTo = localize('unwrapped.game.ferry.howTo', "Steer with the arrow keys or drag on the water, and press Up or tap ahead to speed up. Slip through the gaps to cross the lake.");
	private phase: Phase = 'idle';
	private auto = false;
	private seed = 11;
	private level = 0;
	private lanes: ILane[] = [];
	private shown = Number.NEGATIVE_INFINITY;
	private born = 0;
	private progress = 0;
	private lateral = 0;
	private course = 0;
	private lastTick = 0;
	private burstUntil = Number.NEGATIVE_INFINITY;
	private burstReady = 0;
	private passed = 0;
	private pressing = false;
	private press0 = { x: 0, y: 0, time: 0, course: 0 };
	private path: number[] = [];
	private splashes: ISplash[] = [];
	private wake: { x: number; y: number; born: number; size: number }[] = [];
	private wakeAt = 0;
	private sunk: { x: number; y: number; time: number; scale: number } | undefined;
	private ended = Number.NEGATIVE_INFINITY;
	private quiet: ((x: number, y: number, margin?: number) => boolean) | undefined;
	invite = false;

	constructor(private readonly host: IPondGameHost) { }

	private get pond() {
		return this.host.pond;
	}

	get state(): PondGameState {
		return this.phase === 'idle' || this.phase === 'capsized' ? 'idle' : this.phase === 'ready' ? 'ready' : 'playing';
	}

	get autoPlaying(): boolean {
		return this.auto && this.phase === 'sailing';
	}

	/** The lanes of this round, nearest first, and how many the boat has passed. */
	get laneCount(): number {
		return this.lanes.length;
	}

	get lanesPassed(): number {
		return this.passed;
	}

	canStart(x: number, y: number): boolean {
		return y > this.pond.horizonY + 8 && !this.quiet?.(x, y, 4);
	}

	press(x: number, y: number): void {
		if (this.auto) {
			return;
		}
		const now = this.pond.now();
		if (this.phase === 'idle' || this.phase === 'capsized') {
			this.begin(false);
			this.phase = 'ready';
			this.course = this.lateral = this.lateralAt(x, this.boatY());
		}
		this.pressing = true;
		this.press0 = { x, y, time: now, course: this.course };
	}

	move(x: number, _y: number): void {
		if (!this.pressing || this.auto) {
			return;
		}
		// Dragging steers: the course follows the pointer across, from where the press started.
		const scale = this.scaleAt(this.boatY()) * this.pond.width / 2;
		this.course = pondClamp(this.press0.course + (x - this.press0.x) / scale, -reach, reach);
		if (this.phase === 'ready') {
			this.lateral = this.course;
		}
	}

	release(x: number, y: number): 'click' | 'play' | 'none' {
		if (this.auto || !this.pressing) {
			return 'none';
		}
		this.pressing = false;
		const now = this.pond.now();
		const tap = now - this.press0.time < clickHold && Math.hypot(x - this.press0.x, y - this.press0.y) < clickTravel;
		if (this.phase === 'ready') {
			if (tap) {
				this.phase = 'idle';
				this.lanes = [];
				return 'click';
			}
			this.setOff();
			return 'play';
		}
		if (this.phase === 'sailing' && tap && y < this.boatY() - 3 * this.unit()) {
			this.burst();
		}
		return 'none';
	}

	key(key: PondGameKey): boolean {
		if (this.auto || this.phase !== 'sailing') {
			return false;
		}
		switch (key) {
			case 'left':
				this.course = Math.max(-reach, Math.min(this.course, this.lateral) - steerStep);
				return true;
			case 'right':
				this.course = Math.min(reach, Math.max(this.course, this.lateral) + steerStep);
				return true;
			case 'up':
			case 'action':
				this.burst();
				return true;
		}
		return false;
	}

	/** From the keyboard: the boat sets off from the middle of the near shore. */
	start(): void {
		if (this.phase !== 'idle' && this.phase !== 'capsized') {
			return;
		}
		this.begin(false);
		this.setOff();
	}

	/** The computer finds a way through the gaps and crosses quickly. */
	autoPlay(): void {
		this.reset();
		this.auto = true;
		const now = this.pond.now();
		for (let attempt = 0; attempt < 12; attempt++) {
			this.lanes = this.layout(++this.seed, 0);
			this.path = this.findPath(now, autoCrossing, autoSteer, 0);
			if (this.path.length) {
				break;
			}
		}
		this.shown = now;
		this.born = now;
		this.lateral = this.course = 0;
		this.progress = startShare;
		this.passed = 0;
		this.lastTick = now;
		this.phase = 'sailing';
		this.pond.requestDraw();
	}

	finish(): void {
		if (!this.auto || this.phase !== 'sailing') {
			return;
		}
		this.cross();
	}

	reset(): void {
		this.phase = 'idle';
		this.auto = false;
		this.pressing = false;
		this.lanes = [];
		this.path = [];
		this.splashes = [];
		this.wake = [];
		this.sunk = undefined;
		this.shown = Number.NEGATIVE_INFINITY;
		this.ended = Number.NEGATIVE_INFINITY;
	}

	/** Lays out the lanes for a round, checking there is a way across. */
	private begin(auto: boolean): void {
		const now = this.pond.now();
		this.auto = auto;
		this.sunk = undefined;
		this.splashes = [];
		this.wake = [];
		this.ended = Number.NEGATIVE_INFINITY;
		for (let attempt = 0; attempt < 10; attempt++) {
			this.lanes = this.layout(++this.seed, Math.max(0, this.level - (attempt >> 1)));
			if (this.findPath(now + 0.4, crossing, steerSpeed * 0.8, 0).length) {
				break;
			}
		}
		this.shown = now;
		this.lateral = this.course = 0;
		this.progress = startShare;
		this.passed = 0;
		this.burstUntil = Number.NEGATIVE_INFINITY;
		this.burstReady = now;
		this.pond.requestDraw();
	}

	private setOff(): void {
		const now = this.pond.now();
		// The lanes were checked for a departure a moment from when they appeared; check again for the real one, from
		// where the boat really is, and lay them out anew if that moment has no way across.
		if (!this.auto) {
			for (let attempt = 0; attempt < 10 && !this.findPath(now, crossing, steerSpeed * 0.8, this.lateral).length; attempt++) {
				this.lanes = this.layout(++this.seed, Math.max(0, this.level - (attempt >> 1)));
			}
		}
		this.phase = 'sailing';
		this.born = now;
		this.lastTick = now;
		this.burstReady = now + 0.4;
		const at = this.project(this.lateral, this.boatY());
		this.pond.ripple(at.x, at.y, 0.5, PondTone.mid);
		this.pond.requestDraw();
	}

	private burst(): void {
		const now = this.pond.now();
		if (now < this.burstReady) {
			return;
		}
		this.burstUntil = now + burstTime;
		this.burstReady = now + burstCooldown;
		const at = this.project(this.lateral, this.boatY());
		this.pond.ripple(at.x, at.y, 0.45, PondTone.bright);
	}

	/**
	 * The lanes: nearer ones drift slowly with wide gaps, farther ones faster with narrower gaps. Each is a few logs and
	 * runs of bits with gaps between them, wrapping around as they drift.
	 */
	private layout(seed: number, level: number): ILane[] {
		const count = 6;
		const lanes: ILane[] = [];
		const quick = 0.9 + 0.13 * Math.min(level, 5);
		for (let i = 0; i < count; i++) {
			const progress = 0.16 + 0.7 * (i + 0.5) / count;
			const k = this.scaleAtShare(progress);
			const span = 2 / k + 0.8;
			const direction = (i + (pondHash(seed, i, 41) < 0.3 ? 1 : 0)) % 2 === 0 ? 1 : -1;
			const speed = direction * (0.16 + 0.055 * i) * quick * (0.85 + 0.3 * pondHash(seed, i, 42));
			const gap = Math.max(0.28, (0.56 - 0.035 * i) * (1 - 0.04 * Math.min(level, 5)));
			const drifters: IDrifter[] = [];
			let at = pondHash(seed, i, 43) * span;
			let left = span;
			for (let n = 0; left > gap * 1.5 && n < 8; n++) {
				const log = pondHash(seed * 3 + i, n, 44) < 0.4;
				const bits = log ? '' : bitRuns[Math.floor(pondHash(seed * 3 + i, n, 45) * bitRuns.length)];
				const length = log ? 0.32 + 0.3 * pondHash(seed * 3 + i, n, 46) : bits.length * bitLength;
				const space = gap * (1 + 1.6 * pondHash(seed * 3 + i, n, 47));
				if (length + space > left) {
					break;
				}
				drifters.push({ at, length, bits, tone: log ? PondTone.dim : bitTones[Math.floor(pondHash(seed, i * 8 + n, 48) * bitTones.length)] });
				at += length + space;
				left -= length + space;
			}
			lanes.push({ progress, speed, span, drifters });
		}
		return lanes;
	}

	/** Where a drifter's left end is at a moment, wrapped around its lane so it is near `near`. */
	private static drifterAt(lane: ILane, drifter: IDrifter, time: number, near: number): number {
		const raw = drifter.at + lane.speed * time - lane.span / 2;
		const wrapped = ((raw - near + lane.span / 2) % lane.span + lane.span) % lane.span + near - lane.span / 2;
		return wrapped;
	}

	/** Whether the boat, at a place across, touches anything on a lane at a moment. */
	private static blocked(lane: ILane, lateral: number, time: number, margin: number): boolean {
		for (const drifter of lane.drifters) {
			const left = PondFerry.drifterAt(lane, drifter, time, lateral);
			if (lateral + beam + margin > left && lateral - beam - margin < left + drifter.length) {
				return true;
			}
		}
		return false;
	}

	/** When the boat crosses each lane, if it sails at the steady speed of a crossing that takes `duration`. */
	private crossingTimes(start: number, duration: number): number[] {
		return this.lanes.map(lane => start + this.timeTo(lane.progress, duration));
	}

	/** Seconds to sail to a share of the way across, speeding up as it goes. */
	private timeTo(progress: number, duration: number): number {
		// The speed rises from 1 to 1.6 times the start: progress = (t + 0.3 t^2) / 1.3, in shares of the duration.
		const p = pondClamp((progress - startShare) / (endShare - startShare));
		const t = (-1 + Math.sqrt(1 + 1.2 * 1.3 * p)) / 0.6;
		return t * duration;
	}

	private progressAt(elapsed: number, duration: number): number {
		const t = elapsed / duration;
		return startShare + (endShare - startShare) * pondClamp((t + 0.3 * t * t) / 1.3);
	}

	/**
	 * Finds a way across: for each lane, the places the boat can be as it crosses without touching anything, that it
	 * can steer to in time from the lane before. Returns where to be at each lane, or nothing if there is no way.
	 */
	private findPath(start: number, duration: number, steer: number, from: number): number[] {
		const times = this.crossingTimes(start, duration);
		const width = 2 * reach / (cells - 1);
		let reachable: number[] = new Array(cells).fill(-1);
		const startCell = Math.round((from + reach) / width);
		reachable[startCell] = startCell;
		const parents: number[][] = [];
		let previous = start;
		for (let i = 0; i < this.lanes.length; i++) {
			const lane = this.lanes[i];
			const band = this.bandTime(lane, duration);
			const time = times[i];
			const move = Math.floor(steer * Math.max(0, time - band - previous) / width);
			const next: number[] = new Array(cells).fill(-1);
			for (let c = 0; c < cells; c++) {
				const x = -reach + c * width;
				if (PondFerry.blocked(lane, x, time - band, 0.03) || PondFerry.blocked(lane, x, time, 0.03) || PondFerry.blocked(lane, x, time + band, 0.03)) {
					continue;
				}
				for (let d = 0; d <= move && next[c] < 0; d++) {
					if (c - d >= 0 && reachable[c - d] >= 0) {
						next[c] = c - d;
					} else if (c + d < cells && reachable[c + d] >= 0) {
						next[c] = c + d;
					}
				}
			}
			parents.push(next);
			reachable = next;
			previous = time + band;
			if (!next.some(cell => cell >= 0)) {
				return [];
			}
		}
		// Walk back from a cell near the middle of the last lane's open water.
		let cell = -1;
		for (let d = 0; d < cells && cell < 0; d++) {
			for (const c of [Math.floor(cells / 2) - d, Math.floor(cells / 2) + d]) {
				if (cell < 0 && c >= 0 && c < cells && reachable[c] >= 0) {
					cell = c;
				}
			}
		}
		const path: number[] = new Array(this.lanes.length);
		for (let i = this.lanes.length - 1; i >= 0; i--) {
			path[i] = -reach + cell * width;
			cell = parents[i][cell];
		}
		return path;
	}

	/** Half the time the boat's bow takes to cross a lane's band. */
	private bandTime(lane: ILane, duration: number): number {
		const share = this.bandShare(lane);
		return Math.abs(this.timeTo(lane.progress + share, duration) - this.timeTo(lane.progress - share, duration)) / 2;
	}

	/** Half a lane's thickness, with half the boat's length, as a share of the water: what is drawn there. */
	private bandShare(lane: ILane): number {
		return 0.012 + 0.03 * this.scaleAtShare(lane.progress);
	}

	tick(): void {
		const now = this.pond.now();
		this.splashes = this.splashes.filter(splash => now - splash.born < splash.life);
		this.wake = this.wake.filter(mark => now - mark.born < 1.1);
		if (this.phase !== 'sailing') {
			return;
		}
		const dt = Math.min(0.05, Math.max(0, now - this.lastTick));
		this.lastTick = now;
		const duration = this.auto ? autoCrossing : crossing;
		if (this.auto) {
			this.progress = this.progressAt(now - this.born, duration);
			this.course = this.autoCourse(now);
		} else {
			// The boat speeds up as it goes, from the same start as the path finder plans with, and faster in a burst.
			const share = pondClamp((this.progress - startShare) / (endShare - startShare));
			const speed = (endShare - startShare) / duration / 1.3 * Math.sqrt(1 + 1.56 * share) * (now < this.burstUntil ? burstBoost : 1);
			this.progress = Math.min(endShare, this.progress + speed * dt);
		}
		const steer = (this.auto ? autoSteer : steerSpeed) * dt;
		this.lateral += pondClamp(this.course - this.lateral, -steer, steer);
		// Lanes passed, and anything hit.
		while (this.passed < this.lanes.length && this.progress > this.lanes[this.passed].progress + this.bandShare(this.lanes[this.passed])) {
			this.passed++;
		}
		if (!this.auto) {
			for (const lane of this.lanes) {
				if (Math.abs(this.progress - lane.progress) <= this.bandShare(lane) && PondFerry.blocked(lane, this.lateral, now, 0)) {
					this.capsize(lane);
					return;
				}
			}
		}
		if (now - this.wakeAt > 0.07) {
			this.wakeAt = now;
			const at = this.project(this.lateral, this.boatY());
			this.wake.push({ x: at.x, y: at.y + 1.2 * this.unit() * this.scaleAt(at.y), born: now, size: this.scaleAt(at.y) });
		}
		if (this.progress >= endShare) {
			this.cross();
		}
	}

	/** The computer's course: toward the place it planned for the next lane. */
	private autoCourse(_now: number): number {
		const next = Math.min(this.passed, this.path.length - 1);
		return this.path.length ? this.path[next] : 0;
	}

	private capsize(lane: ILane): void {
		const now = this.pond.now();
		const at = this.project(this.lateral, this.boatY());
		const number = this.lanes.indexOf(lane) + 1;
		this.phase = 'capsized';
		this.ended = now;
		this.level++;
		this.sunk = { x: at.x, y: at.y, time: now, scale: this.scaleAt(at.y) };
		this.pond.ripple(at.x, at.y, 0.9, PondTone.bright);
		this.splash(at.x, at.y, now, PondTone.bright, 8, this.scaleAt(at.y));
		this.host.done({
			won: false,
			auto: false,
			score: 10 * this.passed,
			message: localize('unwrapped.game.ferry.capsized', "Capsized on lane {0}.", number),
			x: at.x,
			y: at.y,
		});
	}

	private cross(): void {
		const now = this.pond.now();
		const at = this.project(this.lateral, this.boatY());
		const auto = this.auto;
		this.passed = this.lanes.length;
		this.phase = 'idle';
		this.ended = now;
		this.auto = false;
		if (!auto) {
			this.level++;
		}
		this.pond.ripple(at.x, at.y + 2, 0.7, PondTone.warm);
		this.host.done({
			won: true,
			auto,
			score: 10 * this.lanes.length + 20,
			message: localize('unwrapped.game.ferry.crossed', "Made it across!"),
			x: at.x,
			y: Math.max(at.y, this.pond.horizonY + 4),
		});
	}

	private splash(x: number, y: number, time: number, tone: number, count: number, scale: number): void {
		const u = this.unit();
		for (let i = 0; i < count; i++) {
			const angle = Math.PI * (0.15 + 0.7 * pondHash(this.seed * 31 + i, Math.round(time * 100), 5));
			const speed = (50 + 80 * pondHash(i, Math.round(time * 100), 6)) * scale;
			this.splashes.push({ x, y, vx: Math.cos(angle) * speed, vy: -Math.sin(angle) * speed * 1.3, born: time, life: 0.45 + 0.2 * pondHash(i, 3, Math.round(time * 100)), size: (1.5 + 1.6 * scale) * u, tone });
		}
	}

	// --- The water

	private unit(): number {
		return this.pond.width / 100;
	}

	private shareY(share: number): number {
		const horizon = this.pond.horizonY;
		return this.pond.height - (this.pond.height - horizon) * share;
	}

	private boatY(): number {
		return this.shareY(Math.max(startShare, this.progress));
	}

	/** Things on the water are smaller toward the far shore. */
	private scaleAt(y: number): number {
		const horizon = this.pond.horizonY;
		const depth = pondClamp((y - horizon) / Math.max(1, this.pond.height - horizon));
		return 0.3 + 0.7 * depth;
	}

	private scaleAtShare(share: number): number {
		return 0.3 + 0.7 * (1 - share);
	}

	private project(lateral: number, y: number): { x: number; y: number } {
		return { x: this.pond.width / 2 + lateral * this.scaleAt(y) * this.pond.width / 2, y };
	}

	private lateralAt(x: number, y: number): number {
		return pondClamp((x - this.pond.width / 2) / (this.scaleAt(y) * this.pond.width / 2), -reach, reach);
	}

	// --- Drawing

	paint(frame: IPondFrame): void {
		this.quiet = frame.quiet;
		const now = this.pond.now();
		const show = this.lanes.length ? pondClamp((now - this.shown) / 0.3) * (this.phase === 'idle' || this.phase === 'capsized' ? 1 - pondClamp((now - this.ended - 0.5) / 0.7) : 1) : 0;
		if (show > 0) {
			this.paintLanes(frame, now, show);
		}
		this.paintWake(frame, now);
		if (this.phase === 'ready' || this.phase === 'sailing') {
			const at = this.project(this.lateral, this.boatY());
			paintBoat(frame, at.x, at.y, this.scaleAt(at.y) * frame.u, 0, now < this.burstUntil);
			if (!this.auto && this.phase === 'sailing' && now >= this.burstReady) {
				frame.dot(at.x, at.y - 5.2 * frame.u * this.scaleAt(at.y), Math.max(1, 0.7 * frame.u * this.scaleAt(at.y)), PondTone.mid, 0.8);
			}
		}
		if (this.sunk) {
			const age = now - this.sunk.time;
			if (age < 1.2) {
				paintBoat(frame, this.sunk.x, this.sunk.y + age * 4 * frame.u * this.sunk.scale, this.sunk.scale * frame.u, Math.min(1, age / 0.5), false);
			}
		}
		for (const splash of this.splashes) {
			const age = now - splash.born;
			const fade = 1 - age / splash.life;
			const y = splash.y + splash.vy * age + 360 * age * age;
			if (age >= 0 && y > this.pond.horizonY) {
				frame.glyph(fade > 0.6 ? '*' : '\u00b7', splash.x + splash.vx * age, y, splash.size, fade > 0.5 ? splash.tone : PondTone.mid);
			}
		}
	}

	private paintLanes(frame: IPondFrame, now: number, alpha: number): void {
		const { u, width } = frame;
		for (const lane of this.lanes) {
			const y = this.shareY(lane.progress);
			const k = this.scaleAt(y);
			const size = Math.max(4, 4.1 * u * k);
			for (const drifter of lane.drifters) {
				const left = PondFerry.drifterAt(lane, drifter, now, 0);
				const x0 = width / 2 + left * k * width / 2;
				const x1 = width / 2 + (left + drifter.length) * k * width / 2;
				if (x1 < -size || x0 > width + size) {
					continue;
				}
				if (drifter.bits) {
					const step = (x1 - x0) / drifter.bits.length;
					for (let i = 0; i < drifter.bits.length; i++) {
						const x = x0 + step * (i + 0.5);
						if (!frame.quiet(x, y, 1)) {
							frame.glyph(drifter.bits[i], x, y, size, drifter.tone, alpha < 0.6, 600);
						}
					}
				} else {
					paintLog(frame, x0, x1, y, k * u, alpha);
				}
			}
		}
	}

	private paintWake(frame: IPondFrame, now: number): void {
		for (const mark of this.wake) {
			const age = now - mark.born;
			const spread = age * 9 * frame.u * mark.size;
			const fade = 1 - age / 1.1;
			const size = Math.max(4, 2.6 * frame.u * mark.size);
			for (const side of [-1, 1]) {
				const x = mark.x + side * (1.6 * frame.u * mark.size + spread);
				const y = mark.y + age * 2 * frame.u * mark.size;
				if (!frame.quiet(x, y, 1)) {
					frame.glyph(fade > 0.6 ? '~' : '-', x, y, size, PondTone.dim, fade < 0.5);
				}
			}
		}
	}
}

/** A log floating along a lane, in square pixels, a little darker at the ends. */
function paintLog(frame: IPondFrame, x0: number, x1: number, y: number, scale: number, alpha: number): void {
	const p = Math.max(1, 1.05 * scale);
	const count = Math.max(2, Math.round((x1 - x0) / p));
	const step = (x1 - x0) / count;
	for (let i = 0; i < count; i++) {
		const x = x0 + step * (i + 0.5);
		if (frame.quiet(x, y, 1)) {
			continue;
		}
		const end = i === 0 || i === count - 1;
		frame.dot(x, y - p * 0.5, p * 1.02, end ? PondTone.dim : PondTone.mid, alpha);
		frame.dot(x, y + p * 0.5, p * 1.02, PondTone.dim, alpha);
		if (!end && pondHash(i, 3, 17) < 0.25) {
			frame.dot(x, y - p * 0.5, p * 0.5, PondTone.bright, alpha * 0.8);
		}
	}
}

/** The paper boat in square pixels: a folded hull and a sail. It tips over and sinks when it capsizes. */
function paintBoat(frame: IPondFrame, x: number, y: number, scale: number, tip: number, bursting: boolean): void {
	const p = Math.max(1, 1.05 * scale);
	const lean = tip * p * 1.6;
	const sink = tip * p * 2;
	const rows: [number, number, number][] = [[-4, 0, 0], [-3, 0, 1], [-2, -1, 1], [-1, -3, 3], [0, -2, 2]];
	for (const [row, from, to] of rows) {
		for (let col = from; col <= to; col++) {
			const yy = y + row * p * 0.9 + sink + col * tip * p * 0.5;
			if (tip > 0 && row < -1 && pondHash(col, row, 5) < tip) {
				continue;
			}
			frame.dot(x + col * p + lean * (-row) * 0.4, yy, p * 1.04, row < -1 ? (col === 0 ? PondTone.bright : PondTone.mid) : row === -1 ? PondTone.bright : PondTone.mid, 1 - tip * 0.5);
		}
	}
	if (bursting) {
		frame.glyph('\'', x - 3.6 * p, y + p, Math.max(4, 3 * p), PondTone.bright);
		frame.glyph('\'', x + 3.6 * p, y + p, Math.max(4, 3 * p), PondTone.bright);
	}
}
