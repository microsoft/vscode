/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Snake on your year: the Arcade game from the celebrations exploration, rebuilt for the story's calendar, with one
 * row per month and one column per date. Every day you showed up is food once, worth its chat turns (or saves).
 */

/** A cell of the calendar. Points wrap around both edges, so the snake leaves one side and comes back on the other. */
export interface IUnwrappedSnakePoint {
	/** The date, 0 for the 1st. */
	readonly x: number;
	/** The month, 0 for January. */
	readonly y: number;
}

export const unwrappedSnakeColumns = 31;
export const unwrappedSnakeRows = 12;

export type UnwrappedSnakeCell = 'void' | 'future' | 'empty' | 'active';

export const unwrappedSnakeUp: IUnwrappedSnakePoint = { x: 0, y: -1 };
export const unwrappedSnakeDown: IUnwrappedSnakePoint = { x: 0, y: 1 };
export const unwrappedSnakeLeft: IUnwrappedSnakePoint = { x: -1, y: 0 };
export const unwrappedSnakeRight: IUnwrappedSnakePoint = { x: 1, y: 0 };

function mod(value: number, size: number): number {
	return ((value % size) + size) % size;
}

/** The snake's length after eating a number of days: it grows quickly at first, then more slowly. */
export function unwrappedSnakeLength(daysEaten: number): number {
	return 3 + Math.floor(2.5 * Math.sqrt(daysEaten));
}

/** The year as a board: dates that don't exist (like February 30) are void, days after today are still to come. */
export class UnwrappedSnakeBoard {
	readonly slots = unwrappedSnakeColumns * unwrappedSnakeRows;
	/** Everything there is to eat. */
	readonly total: number;
	readonly activeDays: number;
	/** The busiest day, by day of the year. */
	readonly busiest: number | undefined;
	private readonly days = new Int16Array(this.slots).fill(-1);
	private readonly kinds: UnwrappedSnakeCell[] = [];

	constructor(readonly daily: readonly number[], readonly year: number, readonly last: number, readonly streak?: { readonly start: number; readonly length: number }) {
		let total = 0;
		let active = 0;
		let busiest: number | undefined;
		for (let y = 0; y < unwrappedSnakeRows; y++) {
			const length = new Date(Date.UTC(year, y + 1, 0)).getUTCDate();
			for (let x = 0; x < unwrappedSnakeColumns; x++) {
				if (x >= length) {
					this.kinds.push('void');
					continue;
				}
				const day = Math.round((Date.UTC(year, y, x + 1) - Date.UTC(year, 0, 1)) / 86400000);
				this.days[y * unwrappedSnakeColumns + x] = day;
				const count = daily[day] ?? 0;
				if (day > last || day >= daily.length) {
					this.kinds.push('future');
				} else if (count > 0) {
					this.kinds.push('active');
					total += count;
					active++;
					if (busiest === undefined || count > daily[busiest]) {
						busiest = day;
					}
				} else {
					this.kinds.push('empty');
				}
			}
		}
		this.total = total;
		this.activeDays = active;
		this.busiest = busiest;
	}

	slotOf(point: IUnwrappedSnakePoint): number {
		return mod(point.y, unwrappedSnakeRows) * unwrappedSnakeColumns + mod(point.x, unwrappedSnakeColumns);
	}

	kind(slot: number): UnwrappedSnakeCell {
		return this.kinds[slot] ?? 'void';
	}

	/** The day of the year in a slot, or undefined for a date that doesn't exist. */
	day(slot: number): number | undefined {
		const day = this.days[slot];
		return day >= 0 ? day : undefined;
	}

	value(slot: number): number {
		const day = this.day(slot);
		return day === undefined ? 0 : this.daily[day] ?? 0;
	}

	isStreak(day: number): boolean {
		return !!this.streak && this.streak.length > 1 && day >= this.streak.start && day < this.streak.start + this.streak.length;
	}
}

/** A day the snake ate, with what the card needs to make a fuss about it. */
export interface IUnwrappedSnakeEat {
	readonly slot: number;
	readonly day: number;
	readonly value: number;
	/** Days eaten so far this game, this one included. */
	readonly count: number;
	readonly busiest: boolean;
	readonly streakDay: boolean;
	/** The last day of the longest streak still to eat. */
	readonly streakComplete: boolean;
}

export interface IUnwrappedSnakeStep {
	readonly eat?: IUnwrappedSnakeEat;
	readonly crashed: boolean;
	readonly won: boolean;
}

/** One game of Snake on the year. Running into yourself ends it; eating every day you showed up wins it. */
export class UnwrappedSnakeGame {
	readonly eaten: Uint8Array;
	/** The snake, head first. */
	readonly body: IUnwrappedSnakePoint[] = [];
	direction: IUnwrappedSnakePoint;
	score = 0;
	daysEaten = 0;
	steps = 0;
	over = false;
	won = false;
	private streakEaten = 0;
	private readonly occupied: Uint16Array;
	private readonly queue: IUnwrappedSnakePoint[] = [];
	private grow: number;

	constructor(readonly board: UnwrappedSnakeBoard, start: IUnwrappedSnakePoint, direction: IUnwrappedSnakePoint, length = unwrappedSnakeLength(0)) {
		this.eaten = new Uint8Array(board.slots);
		this.occupied = new Uint16Array(board.slots);
		this.direction = direction;
		this.body.push(start);
		this.occupied[board.slotOf(start)]++;
		this.grow = Math.max(0, length - 1);
		this.eatAt(start);
	}

	get head(): IUnwrappedSnakePoint {
		return this.body[0];
	}

	/** The way the snake will go next, after any turns already asked for. */
	get heading(): IUnwrappedSnakePoint {
		return this.queue.length ? this.queue[this.queue.length - 1] : this.direction;
	}

	/** Queues a turn. Turning back on yourself, or the way you already go, does nothing. */
	turn(direction: IUnwrappedSnakePoint): boolean {
		const last = this.heading;
		if ((direction.x === last.x && direction.y === last.y) || (direction.x === -last.x && direction.y === -last.y) || this.queue.length >= 2) {
			return false;
		}
		this.queue.push(direction);
		return true;
	}

	/** Points the snake a new way right away, for the demo, which never turns back on itself. */
	steer(direction: IUnwrappedSnakePoint): void {
		this.queue.length = 0;
		this.direction = direction;
	}

	occupies(slot: number): boolean {
		return this.occupied[slot] > 0;
	}

	step(): IUnwrappedSnakeStep {
		if (this.over) {
			return { crashed: false, won: false };
		}
		const queued = this.queue.shift();
		if (queued) {
			this.direction = queued;
		}
		const head = this.head;
		const next = { x: mod(head.x + this.direction.x, unwrappedSnakeColumns), y: mod(head.y + this.direction.y, unwrappedSnakeRows) };
		const slot = this.board.slotOf(next);
		const tailMoves = this.grow === 0;
		const leaving = tailMoves && this.board.slotOf(this.body[this.body.length - 1]) === slot ? 1 : 0;
		if (this.occupied[slot] - leaving > 0) {
			this.over = true;
			return { crashed: true, won: false };
		}
		this.body.unshift(next);
		this.occupied[slot]++;
		if (tailMoves) {
			this.occupied[this.board.slotOf(this.body.pop()!)]--;
		} else {
			this.grow--;
		}
		this.steps++;
		const eat = this.eatAt(next);
		const won = !!eat && this.daysEaten === this.board.activeDays;
		if (won) {
			this.won = true;
			this.over = true;
		}
		return { eat, crashed: false, won };
	}

	private eatAt(point: IUnwrappedSnakePoint): IUnwrappedSnakeEat | undefined {
		const slot = this.board.slotOf(point);
		const day = this.board.day(slot);
		if (day === undefined || this.board.kind(slot) !== 'active' || this.eaten[slot]) {
			return undefined;
		}
		const value = this.board.value(slot);
		this.eaten[slot] = 1;
		this.score += value;
		this.daysEaten++;
		this.grow += unwrappedSnakeLength(this.daysEaten) - unwrappedSnakeLength(this.daysEaten - 1);
		const streakDay = this.board.isStreak(day);
		if (streakDay) {
			this.streakEaten++;
		}
		return {
			slot, day, value,
			count: this.daysEaten,
			busiest: day === this.board.busiest,
			streakDay,
			streakComplete: streakDay && !!this.board.streak && this.streakEaten === this.board.streak.length,
		};
	}
}

/**
 * The demo's route: January left to right, February right to left, and so on, from January 1 to today. It never
 * crosses itself, so the demo plays by the same rules as you and eats every day you showed up.
 */
export function unwrappedSnakeRoute(board: UnwrappedSnakeBoard): IUnwrappedSnakePoint[] {
	const points: IUnwrappedSnakePoint[] = [];
	for (let y = 0; y < unwrappedSnakeRows; y++) {
		for (let i = 0; i < unwrappedSnakeColumns; i++) {
			const x = y % 2 === 0 ? i : unwrappedSnakeColumns - 1 - i;
			points.push({ x, y });
		}
	}
	// End on the last day there is to eat, so the demo stops where the year does.
	let end = points.length - 1;
	while (end > 0 && board.kind(board.slotOf(points[end])) !== 'active') {
		end--;
	}
	return points.slice(0, end + 1);
}
