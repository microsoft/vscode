/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color } from '../../../../../base/common/color.js';
import { IUnwrappedColors, IUnwrappedDay, unwrappedRandom } from './unwrappedCelebration.js';

/** A rectangle on the stage, in CSS pixels. */
export interface ICrowdRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/** A point on the stage, in CSS pixels. */
export interface ICrowdPoint {
	readonly x: number;
	readonly y: number;
}

/** The fonts the scene draws with, as CSS font families. */
export interface ICrowdFonts {
	readonly code: string;
	readonly ui: string;
}

/** How a run of text looks: numbers in the editor font, words in the workbench font. */
export interface ICrowdTextStyle {
	readonly family: 'code' | 'ui';
	readonly size: number;
	readonly weight: number;
	readonly tone: 'fg' | 'muted' | 'accent' | 'lineNumber';
}

/** What resting flags show: the date, the day of the month alone, or the date with one of the day's counts. */
export type CrowdFlagMode = 'date' | 'day' | 'turns' | 'saves' | 'commits';

/** A day's flag text for each mode, measured once per layout. */
export interface ICrowdFlagLabels {
	readonly date: string;
	readonly day: string;
	readonly turns: string;
	readonly saves: string;
	readonly commits: string;
}

/** A cursor's planned move, which overrides its physics until it lands. */
interface ICrowdTween {
	readonly fromX: number;
	readonly fromY: number;
	readonly toX: number;
	readonly toY: number;
	readonly start: number;
	readonly duration: number;
}

const flagOpenStiffness = 320;
const flagOpenDamping = 2 * 0.5 * Math.sqrt(flagOpenStiffness);
const appearStiffness = 260;
const appearDamping = 2 * 0.45 * Math.sqrt(appearStiffness);
const gravity = 2600;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function easeOut(t: number): number {
	return 1 - Math.pow(1 - t, 3);
}

/** A line of text on the stage. Characters appear as they are typed; ghost text waits to be accepted. */
export class CrowdLine {
	typed = 0;
	readonly typedAt: number[] = [];
	ghost = false;
	/** Ghost text drawn lighter still, so the cursors forming it lead. */
	faint = false;
	acceptedAt = Number.NEGATIVE_INFINITY;
	/** When select all started; the line goes away a moment later, as if deleted. */
	selectedAt = -1;
	shownAt = Number.NEGATIVE_INFINITY;
	offsets: readonly number[] = [0];

	constructor(
		public text: string,
		readonly style: ICrowdTextStyle,
		public x: number,
		public y: number,
		/** Text the crowd keeps clear of, a quiet label like a month name, or the ghost word the crowd forms. */
		readonly role: 'text' | 'label' | 'shape' = 'text',
	) { }

	get width(): number {
		return this.offsets[this.offsets.length - 1] ?? 0;
	}

	/** The left edge of a character, or the end of the line. */
	offset(index: number): number {
		return this.x + (this.offsets[clamp(index, 0, this.offsets.length - 1)] ?? 0);
	}
}

/**
 * One day you showed up, drawn as a colored text cursor with a name flag, like a collaborator in a shared editor. The
 * flag shows the date; it folds down to a small tab while the cursor rests and flips open when it moves, types or cheers.
 */
export class CrowdCursor {
	x = 0;
	y = 0;
	vx = 0;
	vy = 0;
	homeX = 0;
	homeY = 0;
	/** How firmly the cursor springs back home. Low values let it wander. */
	stiffness = 60;
	/** How hard the cursor wanders around its home, in pixels per second squared. */
	wander = 0;
	/** Scene time before which the cursor ignores its home, so a formation fills in one cursor at a time. */
	waitUntil = 0;
	heading: number;
	/** Stays where it is, ignoring its home, until released. */
	held = false;
	tween: ICrowdTween | undefined;
	scale = 1;
	scaleTo = 1;
	appear = 0;
	appearVelocity = 0;
	appearTo = 0;
	flag = 0;
	flagVelocity = 0;
	flagUntil = 0;
	/** Keeps the flag open, as in a settled still. */
	pinned = false;
	/** Shows the day's counts under the date. */
	detail = false;
	jumpY = 0;
	jumpVelocity = 0;
	/** Scene times of jumps still to come, earliest first. */
	readonly jumps: number[] = [];
	dim = 0;
	dimTo = 0;
	/** Draws the cursor in the diff inserted color instead of its ink. */
	inserted = false;
	/** Draws above the crowd, for typists and stars. */
	front = false;
	/** The beat's star keeps its place in front and its flag open, even after it types. */
	star = false;
	blinkFrom = -1;
	readonly labelWidths: Record<CrowdFlagMode, number> = { date: 0, day: 0, turns: 0, saves: 0, commits: 0 };
	detailWidth = 0;
	/** A milestone the flag names instead of the plain date, such as "Oct 22: busiest day". */
	note: string | undefined;
	noteWidth = 0;
	/** Grows the flag, for milestones. */
	flagBoost = 1;
	/** Hides the folded tab, for tidy grids where only open flags should show. */
	bare = false;
	/** Thickens the caret, for grids. */
	weight = 1;
	/** Where the open flag was last drawn, above or below the caret, or undefined while folded. */
	flagRect: ICrowdRect | undefined;
	/** Turns the cursor's home around a center, like a carousel, from `start` on the scene's orbit clock. */
	orbit: { readonly x: number; readonly y: number; readonly radius: number; readonly angle: number; readonly speed: number; readonly squash: number; readonly start: number } | undefined;
	/** How the cursor rests in the current formation, restored after it types. */
	restScale = 1;
	restStiffness = 60;
	restWander = 0;

	constructor(
		readonly day: IUnwrappedDay,
		/** Position among the active days, in date order. */
		readonly order: number,
		/** Index into the theme's chart inks, by month. */
		readonly ink: number,
		/** The date, as the flag shows it, alone or with one of the day's counts. */
		readonly labels: ICrowdFlagLabels,
		/** The day's counts, shown under the date on hover. */
		readonly details: readonly string[],
		/** The flag's size, from how busy the day was. */
		readonly size: number,
		seed: number,
	) {
		this.heading = seed * Math.PI * 2;
	}

	/** Moves home, waiting `wait` milliseconds first. */
	goHome(x: number, y: number, stiffness: number, wait = 0, now = 0): void {
		this.homeX = x;
		this.homeY = y;
		this.stiffness = stiffness;
		this.waitUntil = now + wait;
		this.held = false;
		this.tween = undefined;
	}

	openFlag(until: number): void {
		this.flagUntil = Math.max(this.flagUntil, until);
	}

	/** Sets how the cursor rests in a formation: its size, how firmly it holds its spot and how much it wanders. */
	rest(scale: number, stiffness: number, wander: number): void {
		this.restScale = this.scaleTo = scale;
		this.restStiffness = this.stiffness = stiffness;
		this.restWander = this.wander = wander;
	}
}

/** The scene's colors, resolved once per theme. */
interface ICrowdPalette {
	readonly colors: IUnwrappedColors;
	readonly inkText: readonly string[];
	readonly insertedText: string;
}

/**
 * The crowd and everything it writes: cursors with springs and jumps, typed lines, ghost text, waves and cheers, on a
 * timeline that runs only while the loop asks it to. Settling runs the timeline to its end and snaps every cursor
 * home, which is how stills and reduced motion get a complete, calm composition.
 */
export class CrowdScene {
	readonly cursors: CrowdCursor[] = [];
	readonly lines: CrowdLine[] = [];
	time = 0;
	width = 1;
	height = 1;
	unit = 1;
	/** Height of a resting cursor. */
	caret = 18;
	/** A text selection behind part of the scene, like the streak. It grows from the left, as if dragged. */
	selection: ICrowdRect | undefined;
	selectionAt = Number.NEGATIVE_INFINITY;
	hovered: CrowdCursor | undefined;
	inspected: CrowdCursor | undefined;
	/** Draws a focus ring, because focus came from the keyboard. */
	focusVisible = false;
	/** What the focus ring surrounds when no day is being visited. */
	focusRect: ICrowdRect | undefined;
	/** Free cursors circle the pointer while it holds still. */
	gather: ICrowdPoint | undefined;
	/**
	 * How lively a loose crowd is, from 0 to 1: its fidgeting, hops, chatter and jostling, how it circles the pointer
	 * and how fast a carousel turns. At 0 everyone sits still in their seats, so the loop can stop.
	 */
	lively = 1;
	/** How far carousels have fallen behind the scene's time while the crowd was settling. */
	private orbitLag = 0;
	/** What resting flags show in the current beat. */
	flagMode: CrowdFlagMode = 'date';
	/** Every day of the calendar as a whitespace dot, so the year reads whole; cursors stand on their days. */
	dots: readonly ICrowdPoint[] = [];
	dotsShownAt = Number.NEGATIVE_INFINITY;
	/** Boxes around every line of text, held for the whole beat: cursors and flags keep out of them. */
	private readonly textBoxes: ICrowdRect[] = [];
	/** Boxes around quiet labels, like month names: flags keep out of them. */
	private readonly labelBoxes: ICrowdRect[] = [];
	private readonly events: { readonly at: number; readonly run: () => void }[] = [];
	private readonly random = unwrappedRandom(1873);
	private palette: ICrowdPalette | undefined;
	private flagFont = 11;
	private fx = new Float32Array(0);
	private fy = new Float32Array(0);

	constructor(private readonly fonts: ICrowdFonts, private readonly measurer: CanvasRenderingContext2D) { }

	/** The clock carousels turn by: the scene's time, less the time the crowd spent settling. */
	get orbitTime(): number {
		return this.time - this.orbitLag;
	}

	// #region Timeline

	/** Runs `run` after `delay` milliseconds of scene time. */
	at(delay: number, run: () => void): void {
		const at = this.time + Math.max(0, delay);
		let index = this.events.length;
		while (index > 0 && this.events[index - 1].at > at) {
			index--;
		}
		this.events.splice(index, 0, { at, run });
	}

	clearEvents(): void {
		this.events.length = 0;
	}

	/** Runs every scheduled event now, in order, without moving the clock: the beat jumps to how it ends. */
	flushEvents(): void {
		let guard = 0;
		while (this.events.length && guard++ < 10000) {
			this.events.shift()!.run();
		}
	}

	/** Pushes every scheduled event later, which holds the timeline while something else has the stage. */
	delayEvents(delay: number): void {
		for (let i = 0; i < this.events.length; i++) {
			const event = this.events[i];
			this.events[i] = { at: event.at + delay, run: event.run };
		}
	}

	get pending(): boolean {
		return this.events.length > 0;
	}

	private runDue(): void {
		while (this.events.length && this.events[0].at <= this.time) {
			this.events.shift()!.run();
		}
	}

	/** Runs every scheduled event and snaps everything to where it ends up: a settled still. */
	settle(): void {
		let guard = 0;
		while (this.events.length && guard++ < 10000) {
			const event = this.events.shift()!;
			this.time = Math.max(this.time, event.at);
			event.run();
		}
		this.time += 2000;
		for (const cursor of this.cursors) {
			const tween = cursor.tween;
			if (tween) {
				cursor.x = tween.toX;
				cursor.y = tween.toY;
				cursor.tween = undefined;
			}
			if (cursor.orbit) {
				this.orbitHome(cursor, this.orbitTime);
			}
			if (!cursor.held) {
				cursor.x = cursor.homeX;
				cursor.y = cursor.homeY;
			}
			cursor.vx = cursor.vy = 0;
			cursor.jumpY = cursor.jumpVelocity = 0;
			cursor.jumps.length = 0;
			cursor.scale = cursor.scaleTo;
			cursor.appear = cursor.appearTo;
			cursor.appearVelocity = 0;
			cursor.dim = cursor.dimTo;
			cursor.flagUntil = 0;
			cursor.flag = this.flagTarget(cursor);
			cursor.flagVelocity = 0;
			cursor.blinkFrom = -1;
		}
		for (let i = this.lines.length - 1; i >= 0; i--) {
			if (this.lines[i].selectedAt >= 0) {
				this.lines.splice(i, 1);
			}
		}
	}

	// #endregion

	// #region Text

	font(style: Pick<ICrowdTextStyle, 'family' | 'size' | 'weight'>): string {
		return `${style.weight} ${style.size}px ${style.family === 'code' ? this.fonts.code : this.fonts.ui}`;
	}

	measure(style: Pick<ICrowdTextStyle, 'family' | 'size' | 'weight'>, text: string): number {
		this.measurer.font = this.font(style);
		return this.measurer.measureText(text).width;
	}

	/** Adds a line of text, nothing typed yet. */
	addLine(text: string, style: ICrowdTextStyle, x: number, y: number, role: 'text' | 'label' | 'shape' = 'text'): CrowdLine {
		const line = new CrowdLine(text, style, x, y, role);
		this.setText(line, text);
		this.lines.push(line);
		return line;
	}

	/** Changes a line's text, keeping what has been typed. */
	setText(line: CrowdLine, text: string): void {
		line.text = text;
		this.measurer.font = this.font(line.style);
		const offsets = [0];
		for (let i = 1; i <= text.length; i++) {
			offsets.push(this.measurer.measureText(text.slice(0, i)).width);
		}
		line.offsets = offsets;
		line.typed = Math.min(line.typed, text.length);
	}

	/** Types the next character of a line. */
	typeNext(line: CrowdLine): void {
		if (line.typed < line.text.length) {
			line.typedAt[line.typed] = this.time;
			line.typed++;
		}
	}

	/** Shows a line all at once as ghost text, the way an inline suggestion appears. */
	suggest(line: CrowdLine): void {
		line.ghost = true;
		line.typed = line.text.length;
	}

	/** Accepts ghost text, as Tab does. */
	accept(line: CrowdLine): void {
		line.ghost = false;
		line.acceptedAt = this.time;
	}

	/** Shows a line at once, fading in. */
	show(line: CrowdLine): void {
		line.typed = line.text.length;
		line.shownAt = this.time;
	}

	/** Selects every line; each goes away a moment later, as if deleted. */
	deleteAll(): void {
		for (const line of this.lines) {
			if (line.selectedAt < 0) {
				line.selectedAt = this.time;
			}
		}
	}

	private pruneDeleted(): void {
		for (let i = this.lines.length - 1; i >= 0; i--) {
			const line = this.lines[i];
			if (line.selectedAt >= 0 && this.time - line.selectedAt >= 200) {
				this.lines.splice(i, 1);
			}
		}
	}

	// #endregion

	// #region Cursors

	setCursors(cursors: readonly CrowdCursor[]): void {
		this.cursors.length = 0;
		this.cursors.push(...cursors);
		this.fx = new Float32Array(cursors.length);
		this.fy = new Float32Array(cursors.length);
		this.measureFlags();
	}

	layout(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.unit = clamp(Math.min(width / 1280, height / 800), 0.62, 1.7);
		this.caret = Math.round(18 * this.unit);
		this.flagFont = Math.max(10, Math.round(11 * this.unit));
		this.measureFlags();
	}

	private measureFlags(): void {
		const bold = { family: 'ui', size: this.flagFont, weight: 600 } as const;
		for (const cursor of this.cursors) {
			for (const mode of ['date', 'day', 'turns', 'saves', 'commits'] as const) {
				cursor.labelWidths[mode] = this.measure(bold, cursor.labels[mode]);
			}
			let detail = 0;
			for (const line of cursor.details) {
				detail = Math.max(detail, this.measure({ family: 'ui', size: this.flagFont, weight: 400 }, line));
			}
			cursor.detailWidth = Math.max(cursor.labelWidths.date, detail);
			cursor.noteWidth = cursor.note ? this.measure(bold, cursor.note) : 0;
		}
	}

	/** Names a milestone on a cursor's flag, or clears it. */
	setNote(cursor: CrowdCursor, note: string | undefined): void {
		cursor.note = note;
		cursor.noteWidth = note ? this.measure({ family: 'ui', size: this.flagFont, weight: 600 }, note) : 0;
	}

	/** Moves a cursor along a planned path, then holds it there until it is released. */
	moveTo(cursor: CrowdCursor, x: number, y: number, duration: number): void {
		cursor.tween = { fromX: cursor.x, fromY: cursor.y + cursor.jumpY, toX: x, toY: y, start: this.time, duration: Math.max(1, duration) };
		cursor.jumpY = cursor.jumpVelocity = 0;
		cursor.held = true;
	}

	/** Lets a held cursor spring back to its home. */
	release(cursor: CrowdCursor): void {
		cursor.held = false;
		cursor.tween = undefined;
	}

	/** The crowd cheers as a stadium wave: each cursor jumps and flips its flag open as the wave passes. */
	cheer(duration = 900, onlyBright = true, fromRight = false): void {
		const cheering = this.cursors.filter(cursor => cursor.appearTo > 0 && (!onlyBright || cursor.dimTo < 0.5));
		const left = Math.min(...cheering.map(cursor => cursor.x));
		const right = Math.max(...cheering.map(cursor => cursor.x));
		const span = Math.max(1, right - left);
		for (const cursor of cheering) {
			const along = (cursor.x - left) / span;
			this.jump(cursor, this.time + (fromRight ? 1 - along : along) * duration + this.random() * 40);
		}
	}

	jump(cursor: CrowdCursor, at: number): void {
		let index = cursor.jumps.length;
		while (index > 0 && cursor.jumps[index - 1] > at) {
			index--;
		}
		cursor.jumps.splice(index, 0, at);
	}

	/** A stadium wave from a point: each cursor jumps as the ring passes it. */
	waveFrom(point: ICrowdPoint, speed = 900): void {
		const pxPerMs = speed * this.unit / 1000;
		for (const cursor of this.cursors) {
			if (cursor.appearTo > 0) {
				const distance = Math.hypot(cursor.x - point.x, cursor.y - point.y);
				this.jump(cursor, this.time + distance / pxPerMs);
			}
		}
	}

	/** A wave along a list of cursors in order, like a stadium wave around the seats. */
	waveAlong(cursors: readonly CrowdCursor[], duration: number, delay = 0): void {
		cursors.forEach((cursor, index) => this.jump(cursor, this.time + delay + duration * index / Math.max(1, cursors.length - 1)));
	}

	/** Pushes cursors away from a fast pointer. */
	scatter(point: ICrowdPoint, speed: number): void {
		const radius = 150 * this.unit;
		const strength = clamp(speed, 0, 3) * 420 * this.unit;
		for (const cursor of this.cursors) {
			if (cursor.appear <= 0.2 || cursor.tween) {
				continue;
			}
			const dx = cursor.x - point.x;
			const dy = cursor.y - point.y;
			const distance = Math.hypot(dx, dy);
			if (distance < radius && distance > 0.01) {
				const push = (1 - distance / radius) * strength;
				cursor.vx += dx / distance * push;
				cursor.vy += dy / distance * push;
				cursor.held = cursor.held && !!cursor.tween;
				cursor.openFlag(this.time + 700);
			}
		}
	}

	/** The cursor under a point, if any: its caret or its flag. */
	cursorAt(point: ICrowdPoint): CrowdCursor | undefined {
		let best: CrowdCursor | undefined;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (const cursor of this.cursors) {
			if (cursor.appear < 0.5) {
				continue;
			}
			const height = this.caret * cursor.scale;
			const top = cursor.y + cursor.jumpY - height / 2;
			const flag = cursor.flagRect;
			const inFlag = cursor.flag > 0.5 && !!flag && point.x >= flag.x && point.x <= flag.x + flag.width && point.y >= flag.y && point.y <= flag.y + flag.height;
			const dx = Math.abs(point.x - cursor.x);
			const inCaret = dx <= 7 * this.unit && point.y >= top - 6 * this.unit && point.y <= top + height + 4 * this.unit;
			if (inFlag || inCaret) {
				const distance = dx + (inFlag ? 0 : 1);
				if (distance < bestDistance) {
					bestDistance = distance;
					best = cursor;
				}
			}
		}
		return best;
	}

	private flagTarget(cursor: CrowdCursor): number {
		return cursor.pinned || cursor.flagUntil > this.time || cursor === this.hovered || cursor === this.inspected ? 1 : 0;
	}

	// #endregion

	// #region Motion

	/** Advances the scene by `delta` milliseconds. Returns whether anything is still moving. */
	step(delta: number): boolean {
		const steps = Math.max(1, Math.ceil(delta / 10));
		const h = delta / steps;
		for (let i = 0; i < steps; i++) {
			this.time += h;
			this.orbitLag += h * (1 - this.lively);
			this.runDue();
			this.updateObstacles();
			this.integrate(h / 1000);
		}
		this.pruneDeleted();
		return this.busy();
	}

	/**
	 * Reserves a padded box around every line of text for the whole beat, typed yet or not, from cap height to just
	 * under the baseline. A typist's flag may sit right above the line it types, never on it.
	 */
	private updateObstacles(): void {
		const pad = Math.max(5, 7 * this.unit);
		this.textBoxes.length = 0;
		this.labelBoxes.length = 0;
		for (const line of this.lines) {
			if (line.role === 'shape' || line.selectedAt >= 0 || !line.text) {
				continue;
			}
			const size = line.style.size;
			const p = line.role === 'label' ? 2 : pad;
			const box = { x: line.x - p, y: line.y - size * 0.74 - p, width: line.width + p * 2, height: size * 0.98 + p * 2 };
			(line.role === 'label' ? this.labelBoxes : this.textBoxes).push(box);
		}
	}

	private collides(rect: ICrowdRect): boolean {
		const hit = (other: ICrowdRect) => rect.x < other.x + other.width && other.x < rect.x + rect.width && rect.y < other.y + other.height && other.y < rect.y + rect.height;
		return this.textBoxes.some(hit) || this.labelBoxes.some(hit);
	}

	private integrate(s: number): void {
		const cursors = this.cursors;
		const count = cursors.length;
		const unit = this.unit;
		const fx = this.fx;
		const fy = this.fy;
		fx.fill(0);
		fy.fill(0);
		// Wandering cursors keep a little room around each other, like people in a crowd.
		const room = 24 * unit;
		const room2 = room * room;
		for (let i = 0; i < count; i++) {
			const a = cursors[i];
			if (a.wander <= 0 || a.held || a.appear < 0.3) {
				continue;
			}
			for (let j = i + 1; j < count; j++) {
				const b = cursors[j];
				if (b.wander <= 0 || b.held || b.appear < 0.3) {
					continue;
				}
				const dx = a.x - b.x;
				const dy = (a.y - b.y) * 1.6;
				const d2 = dx * dx + dy * dy;
				if (d2 < room2 && d2 > 0.0001) {
					const d = Math.sqrt(d2);
					const push = (1 - d / room) * 520 * unit * this.lively;
					fx[i] += dx / d * push;
					fy[i] += dy / d * push;
					fx[j] -= dx / d * push;
					fy[j] -= dy / d * push;
				}
			}
		}
		const time = this.time;
		const orbitTime = this.orbitTime;
		const lively = this.lively;
		const gather = this.gather;
		for (let i = 0; i < count; i++) {
			const c = cursors[i];
			// Arriving pops the caret up with a small overshoot.
			c.appearVelocity += (appearStiffness * (c.appearTo - c.appear) - appearDamping * c.appearVelocity) * s;
			c.appear += c.appearVelocity * s;
			if (Math.abs(c.appearTo - c.appear) < 0.001 && Math.abs(c.appearVelocity) < 0.01) {
				c.appear = c.appearTo;
				c.appearVelocity = 0;
			}
			while (c.jumps.length && c.jumps[0] <= time) {
				c.jumps.shift();
				if (c.jumpY > -4 * unit && !c.tween) {
					c.jumpVelocity = -(330 + 140 * c.size) * unit * (c.front ? 0.7 : 1);
					c.flag = Math.min(c.flag, 0.2);
					c.openFlag(time + 700);
				}
			}
			// A loose crowd dances a little between cheers: now and then someone hops.
			if (c.restWander > 0 && !c.held && c.jumpY === 0 && c.dimTo < 0.5 && c !== this.hovered && this.random() < s * 0.06 * lively) {
				c.jumpVelocity = -150 * unit;
			}
			if (c.jumpVelocity !== 0 || c.jumpY !== 0) {
				c.jumpVelocity += gravity * unit * s;
				c.jumpY += c.jumpVelocity * s;
				if (c.jumpY >= 0) {
					c.jumpY = 0;
					c.jumpVelocity = 0;
				}
			}
			const flagTarget = this.flagTarget(c);
			c.flagVelocity += (flagOpenStiffness * (flagTarget - c.flag) - flagOpenDamping * c.flagVelocity) * s;
			c.flag += c.flagVelocity * s;
			if (Math.abs(flagTarget - c.flag) < 0.002 && Math.abs(c.flagVelocity) < 0.02) {
				c.flag = flagTarget;
				c.flagVelocity = 0;
			}
			const ease = 1 - Math.exp(-s * 11);
			c.scale += (c.scaleTo - c.scale) * ease;
			if (Math.abs(c.scaleTo - c.scale) < 0.002) {
				c.scale = c.scaleTo;
			}
			c.dim += (c.dimTo - c.dim) * (1 - Math.exp(-s * 7));
			if (Math.abs(c.dimTo - c.dim) < 0.004) {
				c.dim = c.dimTo;
			}
			// A loose crowd chatters: flags pop open now and then, busier days more often, like collaborators typing.
			if (c.restWander > 0 && !c.held && c.dimTo < 0.5 && c.flagUntil < time && this.random() < s * (0.12 + 0.5 * (c.size - 0.86)) * lively) {
				c.openFlag(time + 900 + this.random() * 1200);
			}
			const tween = c.tween;
			if (tween) {
				const t = clamp((time - tween.start) / tween.duration, 0, 1);
				const e = easeOut(t);
				c.x = tween.fromX + (tween.toX - tween.fromX) * e;
				c.y = tween.fromY + (tween.toY - tween.fromY) * e;
				c.vx = c.vy = 0;
				if (t >= 1) {
					c.tween = undefined;
				}
				continue;
			}
			if (c.held) {
				c.vx = c.vy = 0;
				continue;
			}
			if (c.orbit) {
				this.orbitHome(c, orbitTime);
			}
			let ax = 0;
			let ay = 0;
			const target = this.target(c);
			if (time >= c.waitUntil) {
				// A formation leans toward a resting pointer: spots within reach slide in around it, then spring back.
				ax += c.stiffness * (target.x - c.x);
				ay += c.stiffness * (target.y - c.y);
			}
			// Text is off limits: a cursor that drifts into a text box heads out on the side its spot is on, nudged along
			// with its own spring, so nobody gets stuck between two lines on the way to their seat. A cursor whose spot is
			// behind the text is pushed back out by the nearest edge, harder the deeper it is.
			let insideText = false;
			if (!c.front) {
				const half = this.caret * c.scale / 2 + 4 * unit;
				const edge = 6 * unit;
				for (const r of this.textBoxes) {
					const left = c.x - (r.x - edge);
					const right = r.x + r.width + edge - c.x;
					const up = c.y + half - r.y;
					const down = r.y + r.height + half - c.y;
					if (left > 0 && right > 0 && up > 0 && down > 0) {
						insideText = true;
						let push = 400 * unit;
						let exitX = 0;
						let exitY = 0;
						if (target.y > r.y + r.height + half) {
							exitY = 1;
						} else if (target.y < r.y - half) {
							exitY = -1;
						} else if (target.x < r.x - edge) {
							exitX = -1;
						} else if (target.x > r.x + r.width + edge) {
							exitX = 1;
						} else {
							const depth = Math.min(left, right, up, down);
							push += 140 * depth;
							if (depth === left) {
								exitX = -1;
							} else if (depth === right) {
								exitX = 1;
							} else {
								exitY = depth === up ? -1 : 1;
							}
						}
						ax += exitX * push;
						ay += exitY * push;
					}
				}
			}
			// Inside text, only its own spring and the way out count: no jostling or gathering pulls it in deeper.
			if (!insideText) {
				ax += fx[i];
				ay += fy[i];
			}
			const damping = 2 * 0.8 * Math.sqrt(Math.max(c.stiffness, 9)) * (c === this.hovered || c === this.inspected ? 6 : 1);
			ax -= damping * c.vx;
			ay -= damping * c.vy;
			// The day being read holds still under the pointer.
			if (c.wander > 0 && c !== this.hovered && c !== this.inspected) {
				c.heading += (this.random() - 0.5) * 7 * s;
				ax += Math.cos(c.heading) * c.wander * unit * lively;
				ay += Math.sin(c.heading) * c.wander * unit * 0.55 * lively;
				if (gather && !insideText) {
					const dx = c.x - gather.x;
					const dy = c.y - gather.y;
					const d = Math.hypot(dx, dy);
					const reach = 300 * unit;
					if (d < reach && d > 0.01) {
						const ring = 58 * unit;
						const pull = (d - ring) * 16 * (1 - d / reach) * lively;
						const swirl = 26 * unit * lively;
						ax -= dx / d * pull - dy / d * swirl;
						ay -= dy / d * pull + dx / d * swirl;
					}
				}
			}
			c.vx += ax * s;
			c.vy += ay * s;
			c.x += c.vx * s;
			c.y += c.vy * s;
		}
	}

	/**
	 * Whether a cursor is still on its way. One whose spot is behind text rests against the text once it gets there,
	 * nudged back and forth a little, which doesn't count.
	 */
	private moving(c: CrowdCursor): boolean {
		if (!c.front && this.time >= c.waitUntil && this.inText(c, this.target(c), 0) && this.inText(c, c, 3 * this.unit)) {
			return Math.hypot(c.vx, c.vy) > 20;
		}
		return Math.abs(c.vx) > 1 || Math.abs(c.vy) > 1 || this.away(c);
	}

	/** Whether a point is within `margin` of a line of text's padded box, given the cursor's height: where it may not go. */
	private inText(c: CrowdCursor, point: ICrowdPoint, margin: number): boolean {
		const half = this.caret * c.scale / 2 + 4 * this.unit + margin;
		const edge = 6 * this.unit + margin;
		return this.textBoxes.some(r => point.x > r.x - edge && point.x < r.x + r.width + edge && point.y > r.y - half && point.y < r.y + r.height + half);
	}

	private away(c: CrowdCursor): boolean {
		const target = this.target(c);
		return Math.abs(target.x - c.x) > 0.3 || Math.abs(target.y - c.y) > 0.3;
	}

	/** Where a cursor is headed: its home, leaning toward a resting pointer when it's part of a formation. */
	private target(c: CrowdCursor): ICrowdPoint {
		const gather = this.gather;
		if (gather && c.wander <= 0 && !c.front && c !== this.hovered && c !== this.inspected) {
			const dx = c.homeX - gather.x;
			const dy = c.homeY - gather.y;
			const d = Math.hypot(dx, dy);
			const reach = 260 * this.unit;
			if (d < reach && d > 0.01) {
				const pull = Math.pow(1 - d / reach, 0.6) * 0.85;
				const radius = 44 * this.unit + d * 0.4;
				return { x: c.homeX + (gather.x + dx / d * radius - c.homeX) * pull, y: c.homeY + (gather.y + dy / d * radius - c.homeY) * pull };
			}
		}
		return { x: c.homeX, y: c.homeY };
	}

	private orbitHome(c: CrowdCursor, time: number): void {
		const orbit = c.orbit;
		if (orbit) {
			const angle = orbit.angle + orbit.speed * Math.max(0, time - orbit.start) / 1000;
			c.homeX = orbit.x + Math.cos(angle) * orbit.radius;
			c.homeY = orbit.y + Math.sin(angle) * orbit.radius * orbit.squash;
		}
	}

	private busy(): boolean {
		if (this.events.length || this.selection && this.time - this.selectionAt < 700) {
			return true;
		}
		for (const line of this.lines) {
			if (line.selectedAt >= 0 || this.time - line.acceptedAt < 600 || this.time - line.shownAt < 400 || line.typedAt.some(at => this.time - at < 600)) {
				return true;
			}
		}
		const lively = this.lively > 0;
		for (const c of this.cursors) {
			if (c.tween || c.orbit && lively || c.wander > 0 && c.appearTo > 0 && lively || c.jumps.length || c.jumpY !== 0 || c.blinkFrom >= 0
				|| c.flag !== this.flagTarget(c) || c.flagUntil > this.time || c.scale !== c.scaleTo || c.dim !== c.dimTo || c.appear !== c.appearTo
				|| !c.held && this.moving(c)) {
				return true;
			}
		}
		return false;
	}

	// #endregion

	// #region Drawing

	setColors(colors: IUnwrappedColors): void {
		const parse = (value: string) => Color.Format.CSS.parse(value) ?? Color.black;
		const light = parse(colors.kind === 'light' || colors.kind === 'hcLight' ? colors.background : colors.foreground);
		const dark = parse(colors.kind === 'light' || colors.kind === 'hcLight' ? colors.foreground : colors.background);
		const lightText = Color.Format.CSS.formatHexA(light);
		const darkText = Color.Format.CSS.formatHexA(dark);
		const textOn = (ink: string) => {
			const color = parse(ink);
			return color.getContrastRatio(light) >= color.getContrastRatio(dark) ? lightText : darkText;
		};
		this.palette = { colors, inkText: colors.inks.map(textOn), insertedText: textOn(this.insertedInk(colors)) };
	}

	/** The solid green the commit days wear: the theme's inserted color, without its transparency. */
	private insertedInk(colors: IUnwrappedColors): string {
		const inserted = Color.Format.CSS.parse(colors.inserted);
		return inserted && inserted.rgba.a > 0.85 ? colors.inserted : colors.inks[2];
	}

	private flagSize(cursor: CrowdCursor): { width: number; height: number; scale: number; rows: number } {
		const detail = cursor.detail || cursor === this.hovered || cursor === this.inspected;
		return this.flagSizeAt(cursor, cursor.scale, detail);
	}

	private flagSizeAt(cursor: CrowdCursor, caretScale: number, detail: boolean): { width: number; height: number; scale: number; rows: number } {
		const rows = detail ? 1 + cursor.details.length : 1;
		const scale = cursor.size * cursor.flagBoost * Math.min(detail ? 2 : 2.4, Math.sqrt(caretScale)) * (detail ? 1.18 : 1);
		const pad = 5;
		const lineHeight = this.flagFont * 1.32;
		const label = cursor.note ? cursor.noteWidth : cursor.labelWidths[this.flagMode];
		const width = ((detail ? Math.max(cursor.detailWidth, label) : label) + pad * 2) * scale;
		const height = (rows * lineHeight + 3) * scale;
		return { width, height, scale, rows };
	}

	/** Where a cursor and its open flag would sit at its home, at the size it rests at. */
	restingBounds(cursor: CrowdCursor, detail = false): ICrowdRect {
		const height = this.caret * cursor.restScale;
		const flag = this.flagSizeAt(cursor, cursor.restScale, detail);
		const top = cursor.homeY - height / 2 - flag.height;
		return { x: cursor.homeX - 2, y: top, width: flag.width + 2, height: flag.height + height };
	}

	draw(context: CanvasRenderingContext2D): void {
		const palette = this.palette;
		if (!palette) {
			return;
		}
		const { colors } = palette;
		context.clearRect(0, 0, this.width, this.height);
		if (this.selection) {
			const s = this.selection;
			const width = s.width * easeOut(clamp((this.time - this.selectionAt) / 700, 0, 1));
			if (width > 0.5) {
				context.fillStyle = colors.selection;
				context.fillRect(s.x, s.y, width, s.height);
				if (colors.highContrast) {
					context.strokeStyle = colors.border;
					context.lineWidth = 1;
					context.strokeRect(s.x + 0.5, s.y + 0.5, width - 1, s.height - 1);
				}
			}
		}
		this.updateObstacles();
		for (const line of this.lines) {
			if (line.role === 'shape') {
				this.drawLine(context, line, colors);
			}
		}
		this.drawDots(context, colors);
		// Dimmed cursors first, then the crowd, then open flags so neighbors never cross them, then typists and stars.
		// Text goes over all of them, so it always wins.
		const layer = (cursor: CrowdCursor) => cursor.front || cursor === this.hovered || cursor === this.inspected ? 3 : cursor.dim > 0.5 ? 0 : cursor.flag > 0.05 ? 2 : 1;
		for (let pass = 0; pass < 4; pass++) {
			for (const cursor of this.cursors) {
				if (layer(cursor) === pass && cursor.appear > 0.01) {
					this.drawCursor(context, cursor, palette);
				}
			}
		}
		for (const line of this.lines) {
			if (line.role !== 'shape') {
				this.drawLine(context, line, colors);
			}
		}
		this.drawFocus(context, colors);
	}

	/** Days without a cursor, drawn the way the editor renders whitespace. */
	private drawDots(context: CanvasRenderingContext2D, colors: IUnwrappedColors): void {
		if (!this.dots.length) {
			return;
		}
		const size = Math.max(2, Math.round(2 * this.unit));
		const fade = clamp((this.time - this.dotsShownAt) / 500, 0, 1);
		context.fillStyle = colors.lineNumber;
		context.globalAlpha = colors.highContrast ? 1 : 0.55 * fade;
		for (const dot of this.dots) {
			context.fillRect(Math.round(dot.x - size / 2), Math.round(dot.y - size / 2), size, size);
		}
		context.globalAlpha = 1;
	}

	private drawLine(context: CanvasRenderingContext2D, line: CrowdLine, colors: IUnwrappedColors): void {
		if (line.typed <= 0) {
			return;
		}
		const { size } = line.style;
		const top = line.y - size * 0.84;
		const height = size * 1.08;
		const time = this.time;
		const text = line.text.slice(0, line.typed);
		const width = line.offsets[line.typed] ?? line.width;
		if (line.selectedAt >= 0) {
			context.fillStyle = colors.selection;
			context.fillRect(line.x - 2, top, width + 4, height);
		} else if (!colors.highContrast) {
			context.fillStyle = colors.inserted;
			const accepted = time - line.acceptedAt;
			if (accepted < 600) {
				context.globalAlpha = 1 - accepted / 600;
				context.fillRect(line.x - 2, top, width + 4, height);
			}
			for (let i = 0; i < line.typed; i++) {
				const age = time - (line.typedAt[i] ?? Number.NEGATIVE_INFINITY);
				if (age < 600) {
					context.globalAlpha = 1 - age / 600;
					const left = line.offsets[i] ?? 0;
					context.fillRect(line.x + left - 1, top, (line.offsets[i + 1] ?? left) - left + 2, height);
				}
			}
			context.globalAlpha = 1;
		}
		context.font = this.font(line.style);
		context.textBaseline = 'alphabetic';
		const tone = line.ghost ? colors.ghost : line.style.tone === 'muted' ? colors.muted : line.style.tone === 'accent' ? colors.accent : line.style.tone === 'lineNumber' ? colors.lineNumber : colors.foreground;
		context.fillStyle = tone;
		const fade = time - line.shownAt;
		if (fade < 400 && !colors.highContrast) {
			context.globalAlpha = clamp(fade / 400, 0, 1);
		}
		if (line.ghost && line.faint && !colors.highContrast) {
			context.globalAlpha *= 0.5;
		}
		// The newest characters drop in a few pixels as they land.
		const newest = line.typedAt[line.typed - 1];
		const age = newest === undefined ? Number.POSITIVE_INFINITY : time - newest;
		if (age < 140 && line.typed > 0 && line.typed <= line.text.length) {
			const settled = line.text.slice(0, line.typed - 1);
			context.fillText(settled, line.x, line.y);
			const drop = (1 - easeOut(age / 140)) * size * 0.12;
			context.fillText(line.text[line.typed - 1], line.x + (line.offsets[line.typed - 1] ?? 0), line.y - drop);
		} else {
			context.fillText(text, line.x, line.y);
		}
		context.globalAlpha = 1;
	}

	private drawCursor(context: CanvasRenderingContext2D, cursor: CrowdCursor, palette: ICrowdPalette): void {
		const { colors } = palette;
		const unit = this.unit;
		const highContrast = colors.highContrast;
		const pop = clamp(cursor.appear, 0, 1.4);
		const dimmed = cursor.dim > 0.5;
		const height = this.caret * cursor.scale * pop * (highContrast && dimmed ? 0.55 : 1);
		if (height < 0.5) {
			return;
		}
		const caretWidth = Math.max(2, Math.round(2 * unit * Math.sqrt(cursor.scale) * cursor.weight));
		const x = Math.round(cursor.x - caretWidth / 2);
		const top = cursor.y + cursor.jumpY - height / 2;
		const ink = cursor.inserted ? this.insertedInk(colors) : colors.inks[cursor.ink % colors.inks.length];
		const fill = highContrast && dimmed ? colors.muted : ink;
		if (!highContrast) {
			context.globalAlpha = clamp(pop, 0, 1) * (1 - 0.72 * cursor.dim);
		}
		const alpha = context.globalAlpha;
		if (cursor.blinkFrom >= 0) {
			// A smooth blink, like the editor's `smooth` cursor style. Only the caret blinks; the flag stays up.
			const phase = ((this.time - cursor.blinkFrom) % 1060) / 1060;
			context.globalAlpha = alpha * (highContrast ? (phase < 0.5 ? 1 : 0.35) : 0.55 + 0.45 * Math.cos(phase * Math.PI * 2));
		}
		if (cursor.front && cursor.scale > 2.5 && !highContrast) {
			context.shadowColor = 'rgba(0, 0, 0, 0.28)';
			context.shadowBlur = 10 * unit;
			context.shadowOffsetY = 3 * unit;
		}
		context.fillStyle = fill;
		context.fillRect(x, top, caretWidth, height);
		context.globalAlpha = alpha;
		// The flag: a small tab at rest, the date when it flips open. Like a collaborator's name in a shared editor, it
		// hangs below the cursor when there is no room above, and stays folded when text is in the way either side.
		const size = this.flagSize(cursor);
		let open = highContrast && dimmed ? 0 : cursor.flag;
		let below = false;
		if (open > 0.02) {
			const above = { x, y: top - size.height, width: size.width, height: size.height };
			if (above.y < 0 || this.collides(above)) {
				const under = { x, y: top + height, width: size.width, height: size.height };
				if (under.y + under.height <= this.height && !this.collides(under)) {
					below = true;
				} else {
					open = 0;
				}
			}
		}
		const nub = Math.max(3, 4 * unit * Math.min(2.2, Math.sqrt(cursor.scale)) * cursor.size);
		const widthOpen = clamp(open * 2.2, 0, 1);
		const heightOpen = clamp((open - 0.3) / 0.7, 0, 1.12);
		const flagWidth = nub + (size.width - nub) * widthOpen;
		const flagHeight = nub + (size.height - nub) * heightOpen;
		cursor.flagRect = undefined;
		if (!(highContrast && dimmed) && !(cursor.bare && open < 0.02)) {
			const radius = Math.min(4 * size.scale, flagHeight / 2, flagWidth / 2);
			const flagTop = below ? top + height : top - flagHeight;
			if (open > 0.02) {
				cursor.flagRect = { x, y: flagTop, width: flagWidth, height: flagHeight };
			}
			context.beginPath();
			context.roundRect(x, flagTop, flagWidth, flagHeight, below ? [0, radius, radius, radius] : [radius, radius, radius, 0]);
			context.fill();
			context.shadowColor = 'transparent';
			context.shadowBlur = 0;
			context.shadowOffsetY = 0;
			if (highContrast) {
				context.strokeStyle = colors.border;
				context.lineWidth = 1;
				context.stroke();
			}
			if (heightOpen > 0.72 && widthOpen >= 1) {
				const textAlpha = highContrast ? 1 : clamp((heightOpen - 0.72) / 0.25, 0, 1);
				context.globalAlpha = context.globalAlpha * textAlpha;
				context.fillStyle = cursor.inserted ? palette.insertedText : palette.inkText[cursor.ink % palette.inkText.length];
				context.save();
				context.translate(x + 5 * size.scale, flagTop + 2 * size.scale);
				context.scale(size.scale, size.scale);
				context.textBaseline = 'top';
				const lineHeight = this.flagFont * 1.32;
				context.font = this.font({ family: 'ui', size: this.flagFont, weight: 600 });
				context.fillText(cursor.note ?? (size.rows > 1 ? cursor.labels.date : cursor.labels[this.flagMode]), 0, lineHeight * 0.12);
				if (size.rows > 1) {
					context.font = this.font({ family: 'ui', size: this.flagFont, weight: 400 });
					cursor.details.forEach((line, index) => context.fillText(line, 0, lineHeight * (index + 1.12)));
				}
				context.restore();
			}
		}
		context.shadowColor = 'transparent';
		context.shadowBlur = 0;
		context.shadowOffsetY = 0;
		context.globalAlpha = 1;
	}

	private drawFocus(context: CanvasRenderingContext2D, colors: IUnwrappedColors): void {
		if (!this.focusVisible) {
			return;
		}
		context.strokeStyle = colors.focus;
		context.lineWidth = 1;
		const inspected = this.inspected;
		if (inspected) {
			// Around the caret and wherever its flag was drawn, above or below.
			const height = this.caret * inspected.scale;
			const top = inspected.y + inspected.jumpY - height / 2;
			const pad = 4 * this.unit;
			let left = inspected.x - 3;
			let right = inspected.x + 3;
			let upper = top;
			let lower = top + height;
			const flag = inspected.flagRect;
			if (flag) {
				left = Math.min(left, flag.x);
				right = Math.max(right, flag.x + flag.width);
				upper = Math.min(upper, flag.y);
				lower = Math.max(lower, flag.y + flag.height);
			}
			context.strokeRect(left - pad, upper - pad, right - left + pad * 2, lower - upper + pad * 2);
		} else if (this.focusRect) {
			// A slim bar beside the text the keys act on, like the editor's gutter marks a line, not a box around it.
			const r = this.focusRect;
			context.fillStyle = colors.focus;
			context.beginPath();
			context.roundRect(Math.round(r.x - 4 * this.unit), Math.round(r.y), 2, Math.round(r.height), 1);
			context.fill();
		}
	}

	// #endregion
}
