/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IPondFrame, IPondPalette, PondTone, pondClamp, pondCss, pondHash } from './unwrappedPond.js';
import { IPondGame, IPondGameHost, PondGameKey, PondGameState, pondGameName } from './unwrappedPondGames.js';

/** Bits it takes to win a round. */
const bitsToWin = 8;
/** The koi's speed in cells per second: calm when your round starts, and a little faster with every bit. */
const calmSpeed = 6;
const speedPerBit = 0.8;
/** The computer's koi swims briskly, eats three bits and dives. */
const autoBits = 3;
const autoSpeed = 14;
const autoSpeedPerBit = 1.5;
/** How long the koi is when a round starts, and how much each bit adds. */
const startLength = 5;
const growth = 2;
/** The size of a cell of the pond, in percent of the width. */
const cellUnits = 2.4;
/** Room kept at the bottom of the card for words, unless there are none there. */
const wordsMargin = 70;
/** A press that moves less than this, in CSS pixels, is a click. */
const clickTravel = 8;
/** The longest a dive takes, in seconds. */
const diveTime = 0.4;
/** How long a koi that bumped the shore stays on the water. */
const sinkTime = 1.4;
/** How much the pond quiets under the koi while it swims, so the round reads at a glance. */
const veilAlpha = 0.6;

const bodyGlyphs = '{}<>()=;';
/** Up, right, down, left. */
const stepX = [0, 1, 0, -1];
const stepY = [-1, 0, 1, 0];
/** What the koi's skin shows where it ate a bit. */
const skinZero = -1;
const skinOne = -2;

/** The koi's pond: a grid over the water, inside the shore and clear of words. */
interface IKoiField {
	readonly cols: number;
	readonly rows: number;
	/** The left and top edges of the first cell, in CSS pixels. */
	readonly left: number;
	readonly top: number;
	readonly cell: number;
	/** 1 for cells of open water the koi can reach. */
	readonly open: Uint8Array;
	/** Where the koi comes in from the near shore. */
	readonly start: number;
	/** Dots along the shore, as x and y pairs. */
	readonly shore: Float32Array;
	/** Runs of open water, as x, y, width and height, for quieting the pond under the round. */
	readonly runs: Float32Array;
}

interface IFloater {
	readonly text: string;
	readonly x: number;
	readonly y: number;
	readonly born: number;
}

type KoiPhase = 'idle' | 'ready' | 'swimming' | 'diving';

/**
 * Koi: Snake on the water. A koi of code glyphs swims on a grid over the pond, and bits appear one at a time; eating
 * one grows the koi and speeds it up. Bumping the shore or your own tail loses the round, and eight bits win it: the
 * koi dives, and the page turns from there. When the story moves on by itself, the computer's koi eats three bits
 * along a safe path and dives.
 */
export class PondKoi implements IPondGame {
	readonly id = 'koi';
	readonly name = pondGameName('koi');
	readonly howTo = localize('unwrapped.game.koi.howTo', "Swipe on the water or press Space, then steer with the arrow keys or by dragging. Eat {0} bits without bumping the shore or your tail.", bitsToWin);
	invite = false;
	private phase: KoiPhase = 'idle';
	private auto = false;
	private field: IKoiField | undefined;
	/** The koi's cells, head first, and where each part was before the last step. */
	private body: number[] = [];
	private before: number[] = [];
	/** What each part of the koi is drawn as: an index into its code glyphs, or a bit it ate. */
	private skin: number[] = [];
	private pending: number[] = [];
	private heading = 0;
	private turns: number[] = [];
	private grow = 0;
	private bits = 0;
	/** The bit on the water, as a cell, or -1. */
	private bit = -1;
	private bitOne = true;
	private bitShown = 0;
	private stepAt = 0;
	private interval = 1 / calmSpeed;
	private diveAt = 0;
	private diveRate = 30;
	private shownAt = 0;
	private endedAt = Number.NEGATIVE_INFINITY;
	private crashed = false;
	private floaters: IFloater[] = [];
	/** The computer's way to its next bit, as cells. */
	private plan: number[] = [];
	private seed = 1;
	private anchorX = 0;
	private anchorY = 0;
	private pointerX = 0;
	private pointerY = 0;
	private dragging = false;
	private reported = false;
	private quiet: ((x: number, y: number, margin?: number) => boolean) | undefined;
	private waterBottom = Number.POSITIVE_INFINITY;
	private distance = new Int32Array(0);
	private parent = new Int32Array(0);
	private queue = new Int32Array(0);
	private veilPalette: IPondPalette | undefined;
	private veilColor = '';

	constructor(private readonly host: IPondGameHost) { }

	private get pond() {
		return this.host.pond;
	}

	get state(): PondGameState {
		return this.phase === 'swimming' || this.phase === 'diving' ? 'playing' : this.phase === 'ready' ? 'ready' : 'idle';
	}

	get autoPlaying(): boolean {
		return this.auto && (this.phase === 'swimming' || this.phase === 'diving');
	}

	/** Where the bit is on the water, in CSS pixels, while there is one. */
	get bitAt(): { readonly x: number; readonly y: number } | undefined {
		return this.field && this.bit >= 0 ? { x: this.cellX(this.field, this.bit), y: this.cellY(this.field, this.bit) } : undefined;
	}

	/** Presses on the water start a round. */
	canStart(_x: number, y: number): boolean {
		return y > this.pond.horizonY + 10;
	}

	/** While you play, a press turns the koi toward it. Otherwise it may start a round, if it becomes a swipe. */
	press(x: number, y: number): void {
		if (this.phase === 'swimming' && !this.auto) {
			this.dragging = true;
			this.pointerX = x;
			this.pointerY = y;
			this.steer(true);
			return;
		}
		if (this.phase !== 'idle') {
			return;
		}
		this.phase = 'ready';
		this.anchorX = x;
		this.anchorY = y;
	}

	/** While you play, the koi follows the pointer as you drag. */
	move(x: number, y: number): void {
		if (this.dragging && this.phase === 'swimming' && !this.auto) {
			this.pointerX = x;
			this.pointerY = y;
		}
	}

	/** A press that barely moved is a click, and a swipe on the water starts your round. */
	release(x: number, y: number): 'click' | 'play' | 'none' {
		this.dragging = false;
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

	/** The arrows turn the koi. While you play every arrow is the game's, so Right Arrow never ends your round. */
	key(key: PondGameKey): boolean {
		if (this.auto || (this.phase !== 'swimming' && this.phase !== 'diving')) {
			return false;
		}
		if (this.phase === 'swimming' && key !== 'action') {
			this.turn(key === 'up' ? 0 : key === 'right' ? 1 : key === 'down' ? 2 : 3);
		}
		return true;
	}

	/** From the keyboard, the koi comes in from the near shore, heading up. */
	start(): void {
		if (this.phase === 'idle') {
			this.begin(false);
		}
	}

	/** The computer's koi eats a few bits along a safe path and dives, and the page turns where it went under. */
	autoPlay(): void {
		this.reset();
		this.begin(true);
	}

	/** Ends the computer's round now, from where the koi is, so a second click doesn't wait for the game. */
	finish(): void {
		if (!this.autoPlaying || !this.field) {
			return;
		}
		const head = this.body[0];
		this.end(true, this.cellX(this.field, head), this.cellY(this.field, head));
	}

	/** Stops everything without a result, such as when the story moves to another page. */
	reset(): void {
		this.phase = 'idle';
		this.auto = false;
		this.field = undefined;
		this.body.length = 0;
		this.before.length = 0;
		this.skin.length = 0;
		this.pending.length = 0;
		this.turns.length = 0;
		this.plan.length = 0;
		this.floaters.length = 0;
		this.bit = -1;
		this.crashed = false;
		this.endedAt = Number.NEGATIVE_INFINITY;
		this.dragging = false;
		this.reported = true;
	}

	/** Queues a turn. Turning back into yourself, or the way you already go, does nothing. */
	private turn(direction: number): void {
		const last = this.turns.length ? this.turns[this.turns.length - 1] : this.heading;
		if (direction === last || direction === (last + 2) % 4 || this.turns.length >= 2) {
			return;
		}
		this.turns.push(direction);
	}

	/**
	 * Turns toward the pointer, along whichever way it is further. When it is behind the koi, it turns to the side,
	 * toward it or toward open water, since the koi can't swim back into itself. While the pointer is over open water,
	 * the koi goes around its own tail and the shore rather than into them; pointing past the shore still bonks.
	 */
	private steer(now: boolean): void {
		const field = this.field;
		if (!field || this.phase !== 'swimming' || this.auto) {
			return;
		}
		const head = this.body[0];
		const dx = this.pointerX - this.cellX(field, head);
		const dy = this.pointerY - this.cellY(field, head);
		if (Math.abs(dx) < field.cell * 0.6 && Math.abs(dy) < field.cell * 0.6) {
			return;
		}
		const across = Math.abs(dx) >= Math.abs(dy);
		const major = across ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0);
		const minor = Math.abs(across ? dy : dx) < field.cell * 0.5 ? -1 : across ? (dy > 0 ? 2 : 0) : (dx > 0 ? 1 : 3);
		const heading = this.heading;
		const back = (heading + 2) % 4;
		const right = (heading + 1) % 4;
		const left = (heading + 3) % 4;
		const wider = this.run(field, head, right) >= this.run(field, head, left) ? right : left;
		const narrower = wider === right ? left : right;
		const options = major === back ? [minor, wider, narrower, heading] : [major, minor, heading, wider, narrower];
		const careful = this.isOpen(field, this.pointerX, this.pointerY);
		let want = heading;
		for (const option of options) {
			if (option >= 0 && option !== back && (!careful || this.run(field, head, option) > 0)) {
				want = option;
				break;
			}
		}
		this.turns.length = 0;
		if (want !== heading) {
			this.turns.push(want);
		}
		if (now) {
			this.pond.requestDraw();
		}
	}

	private isOpen(field: IKoiField, x: number, y: number): boolean {
		const c = Math.floor((x - field.left) / field.cell);
		const r = Math.floor((y - field.top) / field.cell);
		return c >= 0 && r >= 0 && c < field.cols && r < field.rows && !!field.open[r * field.cols + c];
	}

	/** How many cells of open water lie ahead of a cell in a direction. */
	private run(field: IKoiField, from: number, direction: number): number {
		let c = from % field.cols;
		let r = Math.floor(from / field.cols);
		let count = 0;
		for (; ;) {
			c += stepX[direction];
			r += stepY[direction];
			if (c < 0 || r < 0 || c >= field.cols || r >= field.rows || !field.open[r * field.cols + c] || this.body.includes(r * field.cols + c)) {
				return count;
			}
			count++;
		}
	}

	private begin(auto: boolean): void {
		const now = this.pond.now();
		const field = this.field = this.makeField();
		this.auto = auto;
		this.phase = 'swimming';
		this.seed++;
		this.body = [field.start];
		this.before = [field.start];
		this.skin = [0];
		this.pending.length = 0;
		this.heading = 0;
		this.turns.length = 0;
		this.plan.length = 0;
		this.grow = startLength - 1;
		this.bits = 0;
		this.interval = 1 / (auto ? autoSpeed : calmSpeed);
		this.stepAt = now;
		this.shownAt = now;
		this.endedAt = Number.NEGATIVE_INFINITY;
		this.crashed = false;
		this.floaters.length = 0;
		this.reported = false;
		this.dragging = false;
		this.placeBit(now);
		this.pond.requestDraw();
	}

	/**
	 * The pond the koi swims in: the water below the horizon, inside a margin, clear of words. Words that sit in the
	 * water, like the names the koi circle, become an island with a shore of their own.
	 */
	private makeField(): IKoiField {
		const { width, height } = this.pond;
		const horizon = this.pond.horizonY;
		const u = width / 100;
		const cell = cellUnits * u;
		const quiet = this.quiet;
		const top = horizon + cell * 0.9;
		let bottom = Math.min(height - cell * 2.5, this.waterBottom - cell * 0.5);
		if (quiet) {
			let clear = true;
			for (let y = height - wordsMargin; y < height && clear; y += cell / 2) {
				for (let x = 0; x < width; x += cell / 2) {
					if (quiet(x, y, 2)) {
						clear = false;
						break;
					}
				}
			}
			if (!clear) {
				bottom = Math.min(bottom, height - wordsMargin);
			}
		}
		const cols = Math.max(6, Math.floor((width - 5 * u) / cell));
		const rows = Math.max(6, Math.floor((bottom - top) / cell));
		const left = (width - cols * cell) / 2;
		const count = cols * rows;
		const water = new Uint8Array(count);
		for (let r = 0; r < rows; r++) {
			for (let c = 0; c < cols; c++) {
				water[r * cols + c] = quiet?.(left + (c + 0.5) * cell, top + (r + 0.5) * cell, cell * 0.7) ? 0 : 1;
			}
		}
		// Come in from the near shore, as close to the middle as there is a good run of water ahead.
		let start = -1;
		for (let r = rows - 1; r >= 0 && start < 0; r--) {
			let best = -1;
			for (let c = 0; c < cols; c++) {
				if (!water[r * cols + c]) {
					continue;
				}
				let ahead = 0;
				while (ahead < r && water[(r - ahead - 1) * cols + c]) {
					ahead++;
				}
				const score = Math.min(ahead, 10) * 100 - Math.abs(c - (cols - 1) / 2);
				if (score > best) {
					best = score;
					start = r * cols + c;
				}
			}
		}
		start = Math.max(0, start);
		// Only the water the koi can reach is its pond.
		const open = new Uint8Array(count);
		const queue = new Int32Array(count);
		let head = 0;
		let tail = 0;
		queue[tail++] = start;
		open[start] = 1;
		while (head < tail) {
			const at = queue[head++];
			const c = at % cols;
			const r = Math.floor(at / cols);
			for (let d = 0; d < 4; d++) {
				const nc = c + stepX[d];
				const nr = r + stepY[d];
				const next = nr * cols + nc;
				if (nc >= 0 && nr >= 0 && nc < cols && nr < rows && water[next] && !open[next]) {
					open[next] = 1;
					queue[tail++] = next;
				}
			}
		}
		const shore: number[] = [];
		const runs: number[] = [];
		for (let r = 0; r < rows; r++) {
			let runStart = -1;
			for (let c = 0; c <= cols; c++) {
				const isOpen = c < cols && open[r * cols + c];
				if (isOpen && runStart < 0) {
					runStart = c;
				} else if (!isOpen && runStart >= 0) {
					runs.push(left + runStart * cell, top + r * cell, (c - runStart) * cell, cell);
					runStart = -1;
				}
				if (!isOpen) {
					continue;
				}
				const x = left + (c + 0.5) * cell;
				const y = top + (r + 0.5) * cell;
				for (let d = 0; d < 4; d++) {
					const nc = c + stepX[d];
					const nr = r + stepY[d];
					if (nc < 0 || nr < 0 || nc >= cols || nr >= rows || !open[nr * cols + nc]) {
						shore.push(x + stepX[d] * cell / 2, y + stepY[d] * cell / 2);
					}
				}
			}
		}
		if (this.distance.length < count) {
			this.distance = new Int32Array(count);
			this.parent = new Int32Array(count);
			this.queue = new Int32Array(count);
		}
		return { cols, rows, left, top, cell, open, start, shore: new Float32Array(shore), runs: new Float32Array(runs) };
	}

	/** How far every cell is from a cell, swimming around the shore and the koi. Unreachable cells are -1. */
	private measure(field: IKoiField, from: number): Int32Array {
		const { cols, rows, open } = field;
		const distance = this.distance;
		const parent = this.parent;
		const queue = this.queue;
		distance.fill(-1);
		for (const part of this.body) {
			distance[part] = -2;
		}
		distance[from] = 0;
		parent[from] = -1;
		let head = 0;
		let tail = 0;
		queue[tail++] = from;
		while (head < tail) {
			const at = queue[head++];
			const c = at % cols;
			const r = Math.floor(at / cols);
			for (let d = 0; d < 4; d++) {
				const nc = c + stepX[d];
				const nr = r + stepY[d];
				const next = nr * cols + nc;
				if (nc >= 0 && nr >= 0 && nc < cols && nr < rows && open[next] && distance[next] === -1) {
					distance[next] = distance[at] + 1;
					parent[next] = at;
					queue[tail++] = next;
				}
			}
		}
		return distance;
	}

	/**
	 * Puts the next bit on the water, a fair swim away. The computer's bits lie close together along the middle of the
	 * pond, so its round is quick and always safe.
	 */
	private placeBit(now: number): void {
		const field = this.field;
		if (!field) {
			return;
		}
		const head = this.body[0];
		const distance = this.measure(field, head);
		const [near, far] = this.auto ? [6, 9] : this.bits === 0 ? [7, 14] : [9, 24];
		const { cols, rows, open } = field;
		let best = -1;
		let bestScore = Number.NEGATIVE_INFINITY;
		let farthest = -1;
		for (let i = 0; i < distance.length && i < cols * rows; i++) {
			const d = distance[i];
			if (d <= 0) {
				continue;
			}
			if (farthest < 0 || d > distance[farthest]) {
				farthest = i;
			}
			if (d < near || d > far) {
				continue;
			}
			const c = i % cols;
			const r = Math.floor(i / cols);
			let roomy = 0;
			for (let k = 0; k < 4; k++) {
				const nc = c + stepX[k];
				const nr = r + stepY[k];
				roomy += nc >= 0 && nr >= 0 && nc < cols && nr < rows && open[nr * cols + nc] ? 1 : 0;
			}
			let score = pondHash(i, this.seed, this.bits + 1) - (roomy < 4 ? 0.6 : 0);
			if (this.auto) {
				score += 0.8 * (1 - Math.abs(r / rows - 0.45));
			}
			if (score > bestScore) {
				bestScore = score;
				best = i;
			}
		}
		this.bit = best >= 0 ? best : farthest;
		this.bitOne = pondHash(this.bit, this.seed, 3) > 0.5;
		this.bitShown = now;
		this.plan.length = 0;
		if (this.auto && this.bit >= 0) {
			for (let at = this.bit; at >= 0 && at !== head; at = this.parent[at]) {
				this.plan.push(at);
			}
		}
	}

	/** Moves the koi along, once per frame: it steps from cell to cell on time, and dives when its round is won. */
	tick(): void {
		const now = this.pond.now();
		if (this.phase === 'swimming') {
			let steps = 0;
			while (this.phase === 'swimming' && now - this.stepAt >= this.interval) {
				if (++steps > 6) {
					// After a pause, such as the tab being hidden, pick up where the koi was instead of racing ahead.
					this.stepAt = now;
					break;
				}
				this.stepAt += this.interval;
				this.step(this.stepAt);
			}
		} else if (this.phase === 'diving' && this.field && now >= this.diveAt && (now - this.diveAt) * this.diveRate >= this.body.length) {
			const head = this.body[0];
			this.end(true, this.cellX(this.field, head), this.cellY(this.field, head));
		}
		while (this.floaters.length && now - this.floaters[0].born > 0.9) {
			this.floaters.shift();
		}
	}

	private step(time: number): void {
		const field = this.field;
		if (!field) {
			return;
		}
		if (this.auto) {
			const next = this.plan.pop();
			if (next !== undefined) {
				this.heading = this.directionTo(field, this.body[0], next);
			}
		} else {
			if (this.dragging) {
				this.steer(false);
			}
			const turn = this.turns.shift();
			if (turn !== undefined) {
				this.heading = turn;
			}
		}
		const head = this.body[0];
		const c = head % field.cols + stepX[this.heading];
		const r = Math.floor(head / field.cols) + stepY[this.heading];
		const x = this.cellX(field, head);
		const y = this.cellY(field, head);
		if (c < 0 || r < 0 || c >= field.cols || r >= field.rows || !field.open[r * field.cols + c]) {
			this.crash(x + stepX[this.heading] * field.cell * 0.5, y + stepY[this.heading] * field.cell * 0.5);
			return;
		}
		const next = r * field.cols + c;
		const tailMoves = this.grow === 0;
		const length = this.body.length - (tailMoves ? 1 : 0);
		for (let i = 0; i < length; i++) {
			if (this.body[i] === next) {
				this.crash(x + stepX[this.heading] * field.cell, y + stepY[this.heading] * field.cell);
				return;
			}
		}
		this.before.length = 0;
		for (const part of this.body) {
			this.before.push(part);
		}
		this.body.unshift(next);
		if (tailMoves) {
			this.body.pop();
		} else {
			this.grow--;
			this.skin.push(this.pending.shift() ?? this.skin.length);
		}
		if (next === this.bit) {
			this.eat(field, time);
		}
	}

	private directionTo(field: IKoiField, from: number, to: number): number {
		const dc = to % field.cols - from % field.cols;
		const dr = Math.floor(to / field.cols) - Math.floor(from / field.cols);
		return dr < 0 ? 0 : dc > 0 ? 1 : dr > 0 ? 2 : 3;
	}

	/** A bite: the koi grows by the bit and a little more code, and speeds up. The last bit sends it diving. */
	private eat(field: IKoiField, time: number): void {
		const x = this.cellX(field, this.bit);
		const y = this.cellY(field, this.bit);
		this.bits++;
		this.grow += growth;
		this.pending.push(this.bitOne ? skinOne : skinZero, this.skin.length + this.pending.length + 1);
		const goal = this.auto ? autoBits : bitsToWin;
		const across = this.heading === 1 || this.heading === 3;
		this.floaters.push({
			text: this.auto ? String(this.bits) : localize('unwrapped.game.koi.count', "{0}/{1}", this.bits, goal),
			x: across ? x : x + field.cell * 2.2, y: across ? y - field.cell * 1.8 : y, born: time,
		});
		this.bit = -1;
		if (this.bits >= goal) {
			this.phase = 'diving';
			this.diveAt = time + this.interval;
			this.diveRate = Math.max(2 / this.interval, this.body.length / diveTime);
			this.pond.ripple(x, y, 1.15, PondTone.warm);
			return;
		}
		this.pond.ripple(x, y, 0.4, PondTone.warm);
		this.interval = 1 / (this.auto ? autoSpeed + this.bits * autoSpeedPerBit : calmSpeed + this.bits * speedPerBit);
		this.placeBit(time);
	}

	/** Bonk: the koi hit the shore or its own tail, which ends your round. */
	private crash(x: number, y: number): void {
		this.crashed = true;
		this.pond.ripple(x, y, 1.15, PondTone.bright);
		this.end(false, x, y);
	}

	private end(won: boolean, x: number, y: number): void {
		if (this.reported) {
			return;
		}
		this.reported = true;
		const auto = this.auto;
		this.phase = 'idle';
		this.endedAt = this.pond.now();
		this.bit = -1;
		this.plan.length = 0;
		this.turns.length = 0;
		this.dragging = false;
		const bits = this.bits;
		const message = won
			? localize('unwrapped.game.koi.won', "{0} bits. Your koi made it!", bits)
			: bits === 0
				? localize('unwrapped.game.koi.none', "Bonk! No bits.")
				: bits === 1
					? localize('unwrapped.game.koi.one', "Bonk! 1 bit.")
					: localize('unwrapped.game.koi.lost', "Bonk! {0} bits.", bits);
		this.host.done({ won: won || auto, auto, score: bits * 10 + (won ? 5 : 0), message, x, y });
	}

	/** Draws the quiet pond under the round, its shore, the bit, the koi and the counts. */
	paint(frame: IPondFrame): void {
		this.quiet = frame.quiet;
		this.waterBottom = frame.layout.waterBottom;
		const field = this.field;
		const now = this.pond.now();
		if (!field) {
			if (this.invite && this.phase === 'idle' && !frame.reduced) {
				this.paintInvite(frame, now);
			}
			return;
		}
		const playing = this.phase === 'swimming' || this.phase === 'diving';
		const since = now - this.endedAt;
		const fade = playing ? pondClamp((now - this.shownAt) / 0.35) : 1 - pondClamp(since / 0.7);
		if (fade > 0) {
			this.paintVeil(frame, field, fade);
			this.paintShore(frame, field, fade);
		}
		if (this.bit >= 0) {
			this.paintBit(frame, field, now);
		}
		if (playing || (this.crashed && since < sinkTime)) {
			this.paintKoi(frame, field, now, playing ? 0 : since);
		}
		this.paintFloaters(frame, now);
	}

	/** Quiets the water inside the shore while the koi swims, so the round reads like an empty sky. */
	private paintVeil(frame: IPondFrame, field: IKoiField, fade: number): void {
		const { ctx, scale, palette } = frame;
		if (palette !== this.veilPalette) {
			this.veilPalette = palette;
			this.veilColor = pondCss(palette.bg);
		}
		ctx.globalAlpha = veilAlpha * fade;
		ctx.fillStyle = this.veilColor;
		const runs = field.runs;
		for (let i = 0; i < runs.length; i += 4) {
			const x0 = Math.round(runs[i] * scale);
			const y0 = Math.round(runs[i + 1] * scale);
			ctx.fillRect(x0, y0, Math.round((runs[i] + runs[i + 2]) * scale) - x0, Math.round((runs[i + 1] + runs[i + 3]) * scale) - y0);
		}
		ctx.globalAlpha = 1;
	}

	/** A faint dotted edge where the shore is, so you can see the walls. */
	private paintShore(frame: IPondFrame, field: IKoiField, fade: number): void {
		const size = Math.max(1, frame.u * 0.45);
		const shore = field.shore;
		for (let i = 0; i < shore.length; i += 2) {
			frame.dot(shore[i], shore[i + 1], size, PondTone.dim, fade);
		}
	}

	private paintBit(frame: IPondFrame, field: IKoiField, now: number): void {
		const x = this.cellX(field, this.bit);
		const y = this.cellY(field, this.bit);
		const pop = pondClamp((now - this.bitShown) / 0.2);
		frame.dot(x, y, field.cell * 1.1, PondTone.none, 0.85);
		frame.glyph(this.bitOne ? '1' : '0', x, y, field.cell * (0.5 + 0.8 * pop) * this.depthScale(field, y), PondTone.warm, false, 700);
	}

	/** The koi: a bright head pointing the way it swims, a body of code and the bits it ate, smaller toward the tail. */
	private paintKoi(frame: IPondFrame, field: IKoiField, now: number, sunk: number): void {
		const body = this.body;
		const n = body.length;
		const p = this.phase === 'swimming' || (this.phase === 'diving' && now < this.diveAt) ? pondClamp((now - this.stepAt) / this.interval) : 1;
		const dive = this.phase === 'diving' && now >= this.diveAt ? (now - this.diveAt) * this.diveRate : 0;
		const drift = sunk * field.cell * 0.4;
		const dim = sunk > 0.3;
		// The water is kept off the koi first, then the koi is drawn over it, tail first so the head is on top.
		for (let pass = 0; pass < 2; pass++) {
			for (let i = n - 1; i >= 0; i--) {
				let from: number;
				let to: number;
				let f: number;
				if (dive > 0) {
					const k = i - dive;
					if (k < 0) {
						continue;
					}
					from = body[Math.floor(k)];
					to = body[Math.min(n - 1, Math.floor(k) + 1)];
					f = k - Math.floor(k);
				} else {
					to = body[i];
					from = i < this.before.length ? this.before[i] : to;
					f = p;
				}
				const x = this.cellX(field, from) + (this.cellX(field, to) - this.cellX(field, from)) * f;
				const y = this.cellY(field, from) + (this.cellY(field, to) - this.cellY(field, from)) * f + drift;
				const scale = this.depthScale(field, y);
				if (pass === 0) {
					frame.dot(x, y, field.cell * scale, PondTone.none, 0.8);
					continue;
				}
				const s = i / Math.max(1, n - 1);
				const skin = this.skin[i] ?? i;
				if (i === 0) {
					frame.glyph(this.crashed ? 'x' : '@', x, y, field.cell * 1.6 * scale, this.crashed ? PondTone.red : PondTone.bright, dim, 700);
				} else if (skin < 0) {
					frame.glyph(skin === skinOne ? '1' : '0', x, y, field.cell * (1.3 - 0.35 * s) * scale, PondTone.mid, dim, 700);
				} else {
					const patch = (i % 6 === 2 || i % 6 === 3) && s < 0.8;
					frame.glyph(bodyGlyphs[skin % bodyGlyphs.length], x, y, field.cell * (1.35 - 0.4 * s * s) * scale, patch ? PondTone.red : PondTone.mid, dim || (s > 0.85 && i > 3), 700);
				}
			}
		}
	}

	private paintFloaters(frame: IPondFrame, now: number): void {
		for (const floater of this.floaters) {
			const age = now - floater.born;
			if (age >= 0 && age < 0.9) {
				frame.label(floater.text, floater.x, floater.y - age * 16, frame.u * 3.2, PondTone.mid, 'center', 600);
			}
		}
	}

	/** A small koi resting at the near shore. */
	private paintInvite(frame: IPondFrame, now: number): void {
		const cell = cellUnits * frame.u;
		const y = frame.height - 15 * frame.u + Math.sin(now * 2.2) * 0.3 * frame.u;
		for (let i = 4; i >= 0; i--) {
			const x = frame.width / 2 - (i - 2) * cell;
			frame.dot(x, y, cell, PondTone.none, 0.8);
			frame.glyph(i === 0 ? '@' : bodyGlyphs[i], x, y, cell * (i === 0 ? 1.6 : 1.3), i === 0 ? PondTone.bright : PondTone.mid, false, 700);
		}
	}

	/** Things are drawn a little smaller toward the far shore. */
	private depthScale(field: IKoiField, y: number): number {
		return 0.88 + 0.24 * pondClamp((y - field.top) / (field.rows * field.cell));
	}

	private cellX(field: IKoiField, cell: number): number {
		return field.left + (cell % field.cols + 0.5) * field.cell;
	}

	private cellY(field: IKoiField, cell: number): number {
		return field.top + (Math.floor(cell / field.cols) + 0.5) * field.cell;
	}
}
