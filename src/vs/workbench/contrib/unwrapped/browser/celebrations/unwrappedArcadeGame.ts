/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IUnwrappedDay, IUnwrappedYear } from './unwrappedCelebration.js';

/**
 * A cell on the board: x counts weeks and y counts weekdays, Sunday first. Points are unwrapped: the board repeats
 * in both directions, so x and y can run past its edges and still name a day.
 */
export interface IArcadePoint {
	readonly x: number;
	readonly y: number;
}

/** Days in a week, the board's height. */
export const arcadeRows = 7;

export type ArcadeCellKind = 'void' | 'future' | 'empty' | 'active';

export const arcadeUp: IArcadePoint = { x: 0, y: -1 };
export const arcadeDown: IArcadePoint = { x: 0, y: 1 };
export const arcadeLeft: IArcadePoint = { x: -1, y: 0 };
export const arcadeRight: IArcadePoint = { x: 1, y: 0 };

export function arcadeMod(value: number, size: number): number {
	return ((value % size) + size) % size;
}

/** The selection's length after eating a number of days: it grows quickly at first, then more slowly. */
export function arcadeLength(daysEaten: number): number {
	return 3 + Math.floor(2.5 * Math.sqrt(daysEaten));
}

/**
 * The year laid out like the contribution graph: one column per week, one row per weekday. Slots before January 1
 * and after December 31 are void. Days you showed up are food; their value is the day's chat turns, or saves for a
 * year without chat.
 */
export class ArcadeBoard {
	readonly weeks: number;
	/** The weekday of January 1, which is also its row. */
	readonly offset: number;
	readonly slots: number;
	readonly hasChat: boolean;
	/** Everything there is to eat: the year's chat turns (or saves) by day. */
	readonly total: number;
	readonly activeDays: number;
	readonly todaySlot: number;
	readonly busiestSlot: number | undefined;
	/** The days of the longest streak, in calendar order. */
	readonly streakSlots: readonly number[];
	/** The 100th day you showed up, when there was one. */
	readonly hundredthSlot: number | undefined;
	readonly firstSlot: number | undefined;
	/** Each month's chat turns (or saves) and the days you showed up in it, from January; ended once its last day is past. */
	readonly months: readonly { readonly total: number; readonly days: number; readonly ended: boolean }[];
	private readonly kinds: ArcadeCellKind[] = [];
	private readonly streakSet = new Set<number>();

	constructor(readonly year: IUnwrappedYear) {
		this.hasChat = year.hasChat;
		this.offset = year.days.length ? new Date(year.days[0].date).getDay() : 0;
		this.weeks = Math.max(1, Math.ceil((this.offset + year.days.length) / arcadeRows));
		this.slots = this.weeks * arcadeRows;
		let total = 0;
		let active = 0;
		let hundredth: number | undefined;
		let first: number | undefined;
		const months = Array.from({ length: 12 }, () => ({ total: 0, days: 0, ended: false }));
		for (let slot = 0; slot < this.slots; slot++) {
			const day = this.day(slot);
			const month = day ? months[new Date(day.date).getMonth()] : undefined;
			if (day && month) {
				// Days come in order, so the month's last day decides.
				month.ended = !day.future;
			}
			let kind: ArcadeCellKind;
			if (!day) {
				kind = 'void';
			} else if (day.future) {
				kind = 'future';
			} else if (this.value(day) > 0) {
				kind = 'active';
				total += this.value(day);
				active++;
				if (month) {
					month.total += this.value(day);
					month.days++;
				}
				first ??= slot;
				if (active === 100) {
					hundredth = slot;
				}
			} else {
				kind = 'empty';
			}
			this.kinds.push(kind);
		}
		this.total = total;
		this.activeDays = active;
		this.months = months;
		this.firstSlot = first;
		this.hundredthSlot = hundredth;
		this.todaySlot = this.offset + year.today;
		this.busiestSlot = year.busiestDay ? this.offset + year.busiestDay.index : undefined;
		const streak = year.streak;
		const slots: number[] = [];
		if (streak && streak.length > 1) {
			for (let i = 0; i < streak.length; i++) {
				slots.push(this.offset + streak.start + i);
				this.streakSet.add(this.offset + streak.start + i);
			}
		}
		this.streakSlots = slots;
	}

	/** Chat turns, or saves for a year without chat. */
	value(day: IUnwrappedDay): number {
		return this.hasChat ? day.turns : day.saves;
	}

	/** The month of a day, 0 for January, or undefined off the year. */
	monthOf(slot: number): number | undefined {
		const day = this.day(slot);
		return day ? new Date(day.date).getMonth() : undefined;
	}

	day(slot: number): IUnwrappedDay | undefined {
		const index = slot - this.offset;
		return index >= 0 && index < this.year.days.length ? this.year.days[index] : undefined;
	}

	kind(slot: number): ArcadeCellKind {
		return this.kinds[slot] ?? 'void';
	}

	/** How busy the day was in contribution graph steps: 0 for none, then 1 to 4. */
	step(slot: number): number {
		const day = this.day(slot);
		if (!day || this.kind(slot) !== 'active') {
			return 0;
		}
		return Math.max(1, Math.min(4, Math.ceil(day.level * 4)));
	}

	isStreak(slot: number): boolean {
		return this.streakSet.has(slot);
	}

	slotOf(point: IArcadePoint): number {
		return arcadeMod(point.x, this.weeks) * arcadeRows + arcadeMod(point.y, arcadeRows);
	}

	pointOf(slot: number): IArcadePoint {
		return { x: Math.floor(slot / arcadeRows), y: slot % arcadeRows };
	}
}

/** A day the snake ate, with everything the celebration needs to make a fuss about it. */
export interface IArcadeEat {
	readonly slot: number;
	readonly day: IUnwrappedDay;
	readonly value: number;
	/** Where the head ate it, unwrapped. */
	readonly point: IArcadePoint;
	/** Days eaten back to back, this one included. */
	readonly chain: number;
	/** Days eaten so far this game, this one included. */
	readonly count: number;
	readonly busiest: boolean;
	readonly streakDay: boolean;
	/** The last day of the longest streak still to eat. */
	readonly streakComplete: boolean;
}

export interface IArcadeStep {
	readonly eat?: IArcadeEat;
	readonly crashed: boolean;
	readonly won: boolean;
}

/**
 * One game of Snake on the year. The snake is a list of unwrapped points, head first. Every day you showed up is
 * food once; the score is what you ate. Running into your own body ends the game, eating every day wins it.
 */
export class ArcadeGame {
	readonly eaten: Uint8Array;
	/** When each slot was eaten, in the celebration's clock, for the pop. */
	readonly eatenAt: Float64Array;
	readonly body: IArcadePoint[] = [];
	/** Every cell the head has been, in order, unwrapped. */
	readonly trail: IArcadePoint[] = [];
	/** The body's length at each point of the trail, so the game can be replayed. */
	readonly lengths: number[] = [];
	/** Where the head was before the last step. */
	previousHead: IArcadePoint;
	/** Where the tail was before the last step, when the tail moved. */
	previousTail: IArcadePoint | undefined;
	direction: IArcadePoint;
	score = 0;
	daysEaten = 0;
	chain = 0;
	bestChain = 0;
	streakEaten = 0;
	steps = 0;
	over = false;
	won = false;
	/** The day under the start, eaten as the game begins, for the caller to celebrate like any other. */
	readonly startEat: IArcadeEat | undefined;
	private readonly occupied: Uint16Array;
	private readonly queue: IArcadePoint[] = [];
	private grow = 0;

	constructor(readonly board: ArcadeBoard, start: IArcadePoint, direction: IArcadePoint, length: number, now: number) {
		this.eaten = new Uint8Array(board.slots);
		this.eatenAt = new Float64Array(board.slots);
		this.occupied = new Uint16Array(board.slots);
		this.direction = direction;
		this.body.push(start);
		this.trail.push(start);
		this.occupied[board.slotOf(start)]++;
		this.previousHead = start;
		this.grow = Math.max(0, length - 1);
		this.lengths.push(1);
		this.startEat = this.eatAt(start, now);
		this.won = !!this.startEat && this.daysEaten === board.activeDays;
	}

	get head(): IArcadePoint {
		return this.body[0];
	}

	get tail(): IArcadePoint {
		return this.body[this.body.length - 1];
	}

	/** The direction the snake will take next, after any turns already asked for. */
	get heading(): IArcadePoint {
		return this.queue.length ? this.queue[this.queue.length - 1] : this.direction;
	}

	/** Queues a turn. Turning back on yourself, or the way you already go, does nothing. Returns whether it queued. */
	turn(direction: IArcadePoint): boolean {
		const last = this.heading;
		if ((direction.x === last.x && direction.y === last.y) || (direction.x === -last.x && direction.y === -last.y) || this.queue.length >= 2) {
			return false;
		}
		this.queue.push(direction);
		return true;
	}

	/** Points the snake a new way right now, for the demo, which never turns back on itself. */
	steer(direction: IArcadePoint): void {
		this.queue.length = 0;
		this.direction = direction;
	}

	occupies(slot: number): boolean {
		return this.occupied[slot] > 0;
	}

	step(now: number): IArcadeStep {
		if (this.over) {
			return { crashed: false, won: false };
		}
		const queued = this.queue.shift();
		if (queued) {
			this.direction = queued;
		}
		const head = this.head;
		const next = { x: head.x + this.direction.x, y: head.y + this.direction.y };
		const slot = this.board.slotOf(next);
		const tailMoves = this.grow === 0;
		const leaving = tailMoves && this.board.slotOf(this.tail) === slot ? 1 : 0;
		this.previousHead = head;
		if (this.occupied[slot] - leaving > 0) {
			this.over = true;
			this.previousTail = undefined;
			return { crashed: true, won: false };
		}
		this.body.unshift(next);
		this.trail.push(next);
		this.occupied[slot]++;
		if (tailMoves) {
			const removed = this.body.pop()!;
			this.occupied[this.board.slotOf(removed)]--;
			this.previousTail = removed;
		} else {
			this.grow--;
			this.previousTail = undefined;
		}
		this.steps++;
		this.lengths.push(this.body.length);
		const eat = this.eatAt(next, now);
		if (!eat) {
			this.chain = 0;
		}
		// Eating the last day wins; the caller decides whether that ends the game.
		const won = !!eat && this.daysEaten === this.board.activeDays;
		this.won ||= won;
		return { eat, crashed: false, won };
	}

	private eatAt(point: IArcadePoint, now: number): IArcadeEat | undefined {
		const slot = this.board.slotOf(point);
		if (this.board.kind(slot) !== 'active' || this.eaten[slot]) {
			return undefined;
		}
		const day = this.board.day(slot)!;
		const value = this.board.value(day);
		this.eaten[slot] = 1;
		this.eatenAt[slot] = now;
		this.score += value;
		this.daysEaten++;
		this.chain++;
		this.bestChain = Math.max(this.bestChain, this.chain);
		this.grow += arcadeLength(this.daysEaten) - arcadeLength(this.daysEaten - 1);
		const streakDay = this.board.isStreak(slot);
		if (streakDay) {
			this.streakEaten++;
		}
		return {
			slot, day, value, point,
			chain: this.chain,
			count: this.daysEaten,
			busiest: slot === this.board.busiestSlot,
			streakDay,
			streakComplete: streakDay && this.streakEaten === this.board.streakSlots.length,
		};
	}
}

/**
 * Splits a path of unwrapped points into runs that stay on the board, breaking it wherever it wraps around an edge,
 * so it can be drawn on a board that doesn't repeat.
 */
export function arcadeBoardRuns(board: ArcadeBoard, path: readonly IArcadePoint[]): IArcadePoint[][] {
	const runs: IArcadePoint[][] = [];
	let run: IArcadePoint[] = [];
	let previous: IArcadePoint | undefined;
	for (const point of path) {
		const local = { x: arcadeMod(point.x, board.weeks), y: arcadeMod(point.y, arcadeRows) };
		if (previous && Math.abs(local.x - previous.x) + Math.abs(local.y - previous.y) !== 1) {
			runs.push(run);
			run = [];
		}
		run.push(local);
		previous = local;
	}
	if (run.length) {
		runs.push(run);
	}
	return runs;
}

/**
 * Every cell from January 1 through today, down one week and up the next, so every day up to today gets eaten and
 * the route ends on today. When today's week would run upward, through days that haven't happened, the two weeks
 * before it are eaten together like a ladder, a row at a time from Saturday up, so today's week runs down instead.
 */
export function arcadeRoutePoints(board: ArcadeBoard): IArcadePoint[] {
	const points: IArcadePoint[] = [];
	const start = board.offset;
	const end = Math.max(start, Math.min(board.todaySlot, board.slots - 1));
	const endWeek = Math.floor(end / arcadeRows);
	const ladder = endWeek % 2 === 1 && endWeek >= 3 ? endWeek - 2 : -1;
	for (let week = 0; week <= endWeek; week++) {
		if (week === ladder) {
			for (let row = arcadeRows - 1; row >= 0; row--) {
				const rightward = (arcadeRows - 1 - row) % 2 === 0;
				points.push({ x: rightward ? week : week + 1, y: row }, { x: rightward ? week + 1 : week, y: row });
			}
			week++;
			continue;
		}
		const down = week % 2 === 0 || week === endWeek && ladder >= 0;
		for (let i = 0; i < arcadeRows; i++) {
			const row = down ? i : arcadeRows - 1 - i;
			if (week * arcadeRows + row >= start) {
				points.push({ x: week, y: row });
			}
		}
	}
	while (points.length > 1) {
		const kind = board.kind(board.slotOf(points[points.length - 1]));
		if (kind !== 'future' && kind !== 'void') {
			break;
		}
		points.pop();
	}
	return points;
}

/** How long the demo lingers on each step, in milliseconds. */
export interface IArcadeDemoStep {
	readonly point: IArcadePoint;
	readonly duration: number;
}

/**
 * The demo's route: the year week by week, down one week and up the next, from January 1 to today. Every move is a
 * legal one, so the demo plays by the same rules as you. It speeds through empty stretches and slows down into your
 * busiest day.
 */
export function arcadeDemoRoute(board: ArcadeBoard): IArcadeDemoStep[] {
	const points = arcadeRoutePoints(board);
	const busiest = board.busiestSlot === undefined ? -1 : points.findIndex(point => board.slotOf(point) === board.busiestSlot);
	return points.map((point, index) => {
		const kind = board.kind(board.slotOf(point));
		// Days that haven't happened yet only get a glance.
		let duration = kind === 'active' ? 86 : kind === 'future' ? 34 : 52;
		if (busiest >= 0 && index < busiest && index >= busiest - 5) {
			// Slow motion into the busiest day.
			duration = 120 + (6 - (busiest - index)) * 45;
		}
		return { point, duration };
	});
}
