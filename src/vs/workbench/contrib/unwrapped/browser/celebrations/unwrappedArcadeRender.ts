/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color } from '../../../../../base/common/color.js';
import { formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedColors, unwrappedEase, unwrappedRandom } from './unwrappedCelebration.js';
import { ArcadeBoard, ArcadeGame, arcadeMod, arcadeRows, IArcadePoint } from './unwrappedArcadeGame.js';

/** Where the board sits on the stage. Columns are unwrapped weeks, so the camera can follow the snake around the year. */
export interface IArcadeView {
	readonly cell: number;
	readonly gap: number;
	/** Screen x of the left edge of week 0. */
	readonly originX: number;
	/** Screen y of the top edge of Sunday. */
	readonly originY: number;
	/** How strongly the weeks repeat beyond the year, from 0 to 1. */
	readonly ring: number;
	/** The board is drawn between these; the gutter with weekday names sits left of `left`. */
	readonly left: number;
	readonly right: number;
	/** How strongly to draw the gutter, month names and current-line highlight, from 0 to 1. */
	readonly chrome: number;
}

/**
 * Moves between two views. A zoom changes the cell size geometrically around the week that sits at the same place
 * on screen in both views, so it feels even all the way and no months rush in at the end; a pan just slides.
 */
export function arcadeLerpView(a: IArcadeView, b: IArcadeView, t: number): IArcadeView {
	const mix = (from: number, to: number) => from + (to - from) * t;
	const pitchA = a.cell + a.gap;
	const pitchB = b.cell + b.gap;
	let cell = mix(a.cell, b.cell);
	let gap = mix(a.gap, b.gap);
	let originX = mix(a.originX, b.originX);
	if (pitchA > 0 && pitchB > 0 && Math.abs(pitchA - pitchB) > 0.5) {
		const pitch = pitchA * Math.pow(pitchB / pitchA, t);
		const fixedWeek = (b.originX - a.originX) / (pitchA - pitchB);
		originX = a.originX + fixedWeek * (pitchA - pitch);
		cell = pitch * mix(a.cell / pitchA, b.cell / pitchB);
		gap = pitch - cell;
	}
	return {
		cell, gap, originX, originY: mix(a.originY, b.originY),
		ring: mix(a.ring, b.ring), left: mix(a.left, b.left), right: mix(a.right, b.right), chrome: mix(a.chrome, b.chrome),
	};
}

/** A milestone, pinned to its day like an inlay hint. */
export interface IArcadeHint {
	readonly point: IArcadePoint;
	/** The big part, in the editor font. */
	readonly value?: string;
	readonly label: string;
	/** When it appeared, in the celebration's clock. */
	readonly at: number;
	/** A chart color for the hint's accent, or -1 for the theme's own. */
	readonly ink: number;
	/** When hints crowd, lower ranks get their place first; unranked ones come last, in order. */
	readonly rank?: number;
}

interface IArcadeBox {
	readonly x0: number;
	readonly y0: number;
	readonly x1: number;
	readonly y1: number;
}

/** A hover card for the day under the pointer. */
export interface IArcadeHover {
	readonly x: number;
	readonly y: number;
	readonly title: string;
	readonly lines: readonly string[];
}

/** Everything one frame shows. */
export interface IArcadeScene {
	readonly time: number;
	readonly view: IArcadeView;
	readonly game?: ArcadeGame;
	/** How far along the step in progress is, from 0 to 1, for smooth motion. */
	readonly progress: number;
	/** Weeks typed in so far while the board appears; everything when undefined. */
	readonly reveal?: number;
	/** The demo's days, un-lighting outward from the caret like an Undo when you take over. */
	readonly undo?: { readonly eaten: Uint8Array; readonly at: number; readonly origin: IArcadePoint };
	/** A path drawn as a selection behind the days, in runs that stay on the board: the demo's route or your trail. */
	readonly route?: readonly (readonly IArcadePoint[])[];
	/** Whether to draw the snake itself. */
	readonly snake: boolean;
	readonly caret: 'moving' | 'blink' | 'solid' | 'none';
	/** Time of the last bite, for the caret's pulse. */
	readonly biteAt: number;
	readonly crashAt?: number;
	/** When the streak lane lit up. */
	readonly laneAt?: number;
	readonly hints: readonly IArcadeHint[];
	/** How visible the hints are, from 0 to 1, for transitions that move them. */
	readonly hintAlpha?: number;
	readonly lenses: readonly IArcadeLens[];
	/** Your best game so far, replaying beside you like a collaborator's selection, with its cursor and name flag. */
	readonly ghost?: IArcadeGhost;
	/** The name flag that rides on the caret, like a collaborator's: the day under it and its count. */
	readonly headLabel?: { readonly title: string; readonly detail: string; readonly ink: number };
	readonly hover?: IArcadeHover;
	readonly minimap?: { readonly x: number; readonly y: number; readonly cell: number };
	readonly focus: boolean;
	readonly shake: number;
	/** How much to dim the board under a banner, from 0 to 1. */
	readonly dim: number;
	readonly callouts: readonly IArcadeCallout[];
	/** Hints never go above this, so they stay clear of the scoreboard. */
	readonly hintTop: number;
	/** When a wave of light starts running across the eaten days, week by week. */
	readonly wave?: number;
	/** When every eaten day flashed at once, for your busiest day. */
	readonly flashAt?: number;
}

/** A game replaying step for step: its body (unwrapped, tail first), where it's heading, and its name flag. */
export interface IArcadeGhost {
	readonly points: readonly IArcadePoint[];
	readonly direction: IArcadePoint;
	readonly label: string;
	/** It ran into its own tail at this step. */
	readonly crashed: boolean;
	/** From 1 down to 0 as it goes away. */
	readonly fade: number;
}

/** A month's totals, shown like a CodeLens next to its label once the demo has eaten the whole month. */
export interface IArcadeLens {
	readonly month: number;
	readonly text: string;
	readonly at: number;
}

/** A big arcade callout over the board, like "39 TURNS!", that springs in and fades. */
export interface IArcadeCallout {
	readonly text: string;
	readonly caption: string;
	readonly at: number;
	readonly ink: number;
	/** A running total, which gives way to a real milestone. */
	readonly minor?: boolean;
	/** The day it belongs to: as it fades it shrinks into that day's inlay hint. */
	readonly point?: IArcadePoint;
}

/** How long a callout lasts, and when it starts to leave. */
export const arcadeCalloutLife = 1900;
const calloutExit = 1400;

interface IArcadePalette {
	readonly highContrast: boolean;
	readonly light: boolean;
	readonly background: string;
	readonly foreground: string;
	readonly muted: string;
	readonly lineNumber: string;
	readonly cursor: string;
	readonly selection: string;
	readonly route: string;
	readonly removed: string;
	readonly error: string;
	readonly focus: string;
	readonly border: string;
	readonly lit: readonly string[];
	readonly litText: readonly string[];
	readonly ghostFill: readonly string[];
	readonly ghostStroke: readonly string[];
	readonly ghostText: string;
	readonly empty: string;
	readonly whitespace: string;
	readonly future: string;
	readonly lineHighlight: string;
	readonly hintBackground: string;
	readonly hintForeground: string;
	readonly widgetBackground: string;
	readonly widgetBorder: string;
	readonly shadow: string;
	readonly inks: readonly string[];
	readonly inkText: readonly string[];
	/** A collaborator's selection, in the second chart color. */
	readonly ghostSelection: string;
	readonly accent: string;
	readonly accentText: string;
}

function parse(css: string, fallback: Color): Color {
	return Color.Format.CSS.parse(css) ?? fallback;
}

function readable(fill: Color, dark: Color, light: Color): string {
	return fill.getRelativeLuminance() > 0.33 ? dark.toString() : light.toString();
}

/** The theme's darkest text: its background in dark themes, its foreground deepened in light ones. */
export function arcadeDarkText(colors: IUnwrappedColors): string {
	const light = colors.kind === 'light' || colors.kind === 'hcLight';
	const color = Color.Format.CSS.parse(light ? colors.foreground : colors.background);
	return color ? (light ? color.darken(0.5) : color).toString() : light ? colors.foreground : colors.background;
}

/** Whichever of two text colors reads best on a fill, for labels on the chart colors. */
export function arcadeTextOn(fill: string, first: string, second: string): string {
	const background = Color.Format.CSS.parse(fill);
	const a = Color.Format.CSS.parse(first);
	const b = Color.Format.CSS.parse(second);
	if (!background || !a || !b) {
		return first;
	}
	return background.getContrastRatio(a) >= background.getContrastRatio(b) ? first : second;
}

/** Resolves the theme's colors into everything the board draws with. */
export function arcadePalette(colors: IUnwrappedColors): IArcadePalette {
	const light = colors.kind === 'light' || colors.kind === 'hcLight';
	const hc = colors.highContrast;
	const background = parse(colors.background, light ? Color.white : Color.black);
	const foreground = parse(colors.foreground, light ? Color.black : Color.white);
	const dark = background.isDarker() ? background : foreground;
	const bright = background.isDarker() ? foreground : background;
	// Light themes get a deeper blue so the busiest days read as ink, not glow.
	const accent = light && !hc ? parse(colors.accent, Color.blue).darken(0.18) : parse(colors.accent, Color.blue);
	const ramp = light ? [0.22, 0.44, 0.7, 1] : [0.3, 0.5, 0.75, 1];
	const lit = ['', ...ramp.map(amount => hc ? accent.toString() : background.mix(accent, amount).toString())];
	const litText = ['', ...ramp.map(amount => hc ? readable(accent, dark, bright) : readable(background.mix(accent, amount), dark, bright))];
	const ghostFill = ['', ...ramp.map(amount => hc ? background.toString() : accent.transparent(light ? 0.03 + amount * 0.2 : 0.05 + amount * 0.26).toString())];
	const ghostStroke = ['', ...ramp.map(amount => hc ? foreground.toString() : accent.transparent(light ? 0.3 + amount * 0.5 : 0.35 + amount * 0.5).toString())];
	const selectionColor = parse(colors.selection, accent.transparent(0.4));
	const selection = hc ? selectionColor.toString() : selectionColor.isOpaque() ? selectionColor.transparent(light ? 0.72 : 0.78).toString() : selectionColor.toString();
	const inks = colors.inks.map(ink => parse(ink, accent));
	return {
		highContrast: hc,
		light,
		background: background.toString(),
		foreground: foreground.toString(),
		muted: colors.muted,
		lineNumber: colors.lineNumber,
		cursor: colors.cursor,
		selection,
		route: hc ? selectionColor.toString() : selectionColor.transparent(selectionColor.isOpaque() ? 0.5 : 1).toString(),
		removed: hc ? colors.inks[5] ?? colors.foreground : parse(colors.removed, Color.red).transparent(1).toString(),
		error: colors.inks[5] ?? colors.foreground,
		focus: colors.focus,
		border: hc ? colors.border : 'transparent',
		lit,
		litText,
		ghostFill,
		ghostStroke,
		ghostText: hc ? colors.foreground : colors.ghost,
		// Opaque, so a selection behind the days shows only between them.
		empty: hc ? background.toString() : background.mix(foreground, light ? 0.06 : 0.07).toString(),
		whitespace: hc ? colors.foreground : foreground.transparent(light ? 0.28 : 0.3).toString(),
		future: hc ? colors.foreground : foreground.transparent(light ? 0.22 : 0.2).toString(),
		lineHighlight: hc ? 'transparent' : foreground.transparent(light ? 0.035 : 0.04).toString(),
		hintBackground: hc ? colors.background : foreground.transparent(light ? 0.08 : 0.12).toString(),
		hintForeground: colors.foreground,
		widgetBackground: hc ? colors.background : background.mix(foreground, light ? 0.03 : 0.07).toString(),
		widgetBorder: hc ? colors.border : foreground.transparent(light ? 0.16 : 0.18).toString(),
		shadow: hc ? 'transparent' : `rgba(0, 0, 0, ${light ? 0.12 : 0.36})`,
		inks: inks.map(ink => ink.toString()),
		inkText: inks.map(ink => arcadeTextOn(ink.toString(), bright.toString(), arcadeDarkText(colors))),
		ghostSelection: (inks[1] ?? accent).transparent(light ? 0.28 : 0.34).toString(),
		accent: accent.toString(),
		accentText: arcadeTextOn(accent.toString(), bright.toString(), arcadeDarkText(colors)),
	};
}

/** A 0 or 1 that flies out of an eaten day: one per chat turn. */
interface ISpark {
	x: number;
	y: number;
	vx: number;
	vy: number;
	age: number;
	readonly life: number;
	readonly glyph: string;
	readonly color: string;
	readonly size: number;
}

/** A "+39" that flies from the eaten day to the score. */
interface IToken {
	readonly from: IArcadePoint;
	readonly text: string;
	readonly value: number;
	readonly color: string;
	age: number;
	readonly life: number;
}

const maxSparks = 260;
const maxTokens = 28;

/**
 * The little things that fly: sparks, one per chat turn on the day just eaten, and the day's value as a token flying
 * to the score. Both live in board coordinates so they ride along with the camera.
 */
export class ArcadeEffects {
	private sparks: ISpark[] = [];
	private tokens: IToken[] = [];
	private readonly random = unwrappedRandom(7);

	get busy(): boolean {
		return this.sparks.length > 0 || this.tokens.length > 0;
	}

	clear(): void {
		this.sparks = [];
		this.tokens = [];
	}

	burst(point: IArcadePoint, count: number, colors: readonly string[], power: number): void {
		for (let i = 0; i < count; i++) {
			const angle = this.random() * Math.PI * 2;
			const speed = (1.6 + this.random() * 3.4) * power;
			this.sparks.push({
				x: point.x + 0.5, y: point.y + 0.5,
				vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 0.6 * power,
				age: 0, life: 480 + this.random() * 420 * power,
				glyph: this.random() < 0.5 ? '0' : '1',
				color: colors[Math.floor(this.random() * colors.length)],
				size: 0.26 + this.random() * 0.16 * power,
			});
		}
		if (this.sparks.length > maxSparks) {
			this.sparks.splice(0, this.sparks.length - maxSparks);
		}
	}

	/** Sends a value to the score. Returns false when too many are in flight, so the caller adds it right away. */
	token(point: IArcadePoint, text: string, value: number, color: string): boolean {
		if (this.tokens.length >= maxTokens) {
			return false;
		}
		this.tokens.push({ from: point, text, value, color, age: 0, life: 640 });
		return true;
	}

	/** Advances everything and returns the value of tokens that reached the score. */
	update(delta: number): number {
		const seconds = delta / 1000;
		for (const spark of this.sparks) {
			spark.age += delta;
			spark.x += spark.vx * seconds;
			spark.y += spark.vy * seconds;
			spark.vx *= Math.pow(0.12, seconds);
			spark.vy = spark.vy * Math.pow(0.12, seconds) + 2.2 * seconds;
		}
		this.sparks = this.sparks.filter(spark => spark.age < spark.life);
		let arrived = 0;
		for (const token of this.tokens) {
			token.age += delta;
			if (token.age >= token.life) {
				arrived += token.value;
			}
		}
		this.tokens = this.tokens.filter(token => token.age < token.life);
		return arrived;
	}

	/** Lands every token now, returning their value. */
	flush(): number {
		const value = this.tokens.reduce((sum, token) => sum + token.value, 0);
		this.tokens = [];
		return value;
	}

	draw(ctx: CanvasRenderingContext2D, view: IArcadeView, codeFont: string, target: { readonly x: number; readonly y: number }): void {
		const pitch = view.cell + view.gap;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		let font = '';
		for (const spark of this.sparks) {
			const t = spark.age / spark.life;
			const size = Math.max(8, Math.round(view.cell * spark.size));
			const next = `600 ${size}px ${codeFont}`;
			if (next !== font) {
				ctx.font = font = next;
			}
			ctx.globalAlpha = Math.max(0, 1 - t * t);
			ctx.fillStyle = spark.color;
			ctx.fillText(spark.glyph, view.originX + spark.x * pitch - view.gap / 2, view.originY + spark.y * pitch - view.gap / 2);
		}
		const size = Math.max(11, Math.round(Math.min(28, view.cell * 0.3)));
		ctx.font = `700 ${size}px ${codeFont}`;
		for (const token of this.tokens) {
			const t = unwrappedEase.inOut(Math.min(1, token.age / token.life));
			const sx = view.originX + (token.from.x + 0.5) * pitch - view.gap / 2;
			const sy = view.originY + token.from.y * pitch - view.gap / 2;
			const cx = (sx + target.x) / 2;
			const cy = Math.min(sy, target.y) - 80;
			const x = (1 - t) * (1 - t) * sx + 2 * (1 - t) * t * cx + t * t * target.x;
			const y = (1 - t) * (1 - t) * sy + 2 * (1 - t) * t * cy + t * t * target.y;
			ctx.globalAlpha = t < 0.85 ? 1 : (1 - t) / 0.15;
			ctx.fillStyle = token.color;
			ctx.fillText(token.text, x, y);
		}
		ctx.globalAlpha = 1;
	}
}

function roundRect(ctx: CanvasRenderingContext2D | Path2D, x: number, y: number, w: number, h: number, r: number): void {
	const radius = Math.max(0, Math.min(r, w / 2, h / 2));
	ctx.moveTo(x + radius, y);
	ctx.arcTo(x + w, y, x + w, y + h, radius);
	ctx.arcTo(x + w, y + h, x, y + h, radius);
	ctx.arcTo(x, y + h, x, y, radius);
	ctx.arcTo(x, y, x + w, y, radius);
	ctx.closePath();
}

const weekdayNames = Array.from({ length: arcadeRows }, (_, day) => new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: 'short' }));

/** Draws the board and everything on it to a canvas. */
export class ArcadeRenderer {
	private palette: IArcadePalette;
	private readonly monthStarts: { readonly week: number; readonly label: string }[] = [];
	private readonly values: string[] = [];
	private readonly commits: number[] = [];

	constructor(private readonly board: ArcadeBoard, colors: IUnwrappedColors, private readonly codeFont: string, private readonly uiFont: string) {
		this.palette = arcadePalette(colors);
		const year = board.year;
		for (let month = 0; month < 12; month++) {
			const date = new Date(year.year, month, 1);
			const index = Math.round((date.getTime() - new Date(year.year, 0, 1).getTime()) / 86_400_000);
			const slot = board.offset + index;
			this.monthStarts.push({ week: Math.floor(slot / arcadeRows), label: date.toLocaleDateString(undefined, { month: 'short' }) });
		}
		for (let slot = 0; slot < board.slots; slot++) {
			const day = board.day(slot);
			this.values.push(day && board.kind(slot) === 'active' ? formatUnwrappedNumber(board.value(day)) : '');
			this.commits.push(day && !day.future ? day.commits : 0);
		}
	}

	setColors(colors: IUnwrappedColors): void {
		this.palette = arcadePalette(colors);
	}

	get colors(): IArcadePalette {
		return this.palette;
	}

	/** Where a board point is on screen: the top left corner of its cell. */
	screen(view: IArcadeView, point: IArcadePoint): { readonly x: number; readonly y: number } {
		const pitch = view.cell + view.gap;
		return { x: view.originX + point.x * pitch, y: view.originY + point.y * pitch };
	}

	/** The unwrapped cell under a screen position, if it is on the board. */
	hit(view: IArcadeView, x: number, y: number): IArcadePoint | undefined {
		const pitch = view.cell + view.gap;
		if (x < view.left || x > view.right) {
			return undefined;
		}
		const column = Math.floor((x - view.originX + view.gap / 2) / pitch);
		const row = Math.floor((y - view.originY + view.gap / 2) / pitch);
		if (row < 0 || row >= arcadeRows) {
			return undefined;
		}
		if (view.ring < 0.5 && (column < 0 || column >= this.board.weeks)) {
			return undefined;
		}
		return { x: column, y: row };
	}

	draw(ctx: CanvasRenderingContext2D, width: number, height: number, scene: IArcadeScene, effects: ArcadeEffects | undefined, scoreTarget: { readonly x: number; readonly y: number }): void {
		const p = this.palette;
		const view = scene.view;
		ctx.save();
		ctx.fillStyle = p.background;
		ctx.fillRect(0, 0, width, height);
		if (scene.shake) {
			ctx.translate(Math.round(Math.sin(scene.time / 18) * scene.shake), Math.round(Math.cos(scene.time / 23) * scene.shake * 0.6));
		}
		const pitch = view.cell + view.gap;
		const top = view.originY;
		const bottom = view.originY + arcadeRows * pitch - view.gap;
		const first = Math.floor((view.left - view.originX) / pitch) - 1;
		const last = Math.ceil((view.right - view.originX) / pitch) + 1;
		const game = scene.game;
		const headRow = game ? arcadeMod(game.head.y, arcadeRows) : -1;

		// The current-line highlight on the caret's weekday.
		if (game && view.chrome > 0 && !p.highContrast) {
			ctx.globalAlpha = view.chrome;
			ctx.fillStyle = p.lineHighlight;
			ctx.fillRect(view.left, top + headRow * pitch - view.gap / 2, view.right - view.left, pitch);
			ctx.globalAlpha = 1;
		}

		ctx.save();
		ctx.beginPath();
		ctx.rect(view.left, 0, view.right - view.left, height);
		ctx.clip();
		if (scene.route) {
			// The path sits behind the days, the way a selection sits behind text.
			for (const run of scene.route) {
				this.drawSelection(ctx, view, run, p.route, false);
			}
		}
		// In high contrast every day is solid, so the snake shows between them instead of over them.
		if (game && scene.snake && p.highContrast) {
			this.drawSnake(ctx, scene, game);
		}
		this.drawCells(ctx, scene, first, last, false);
		const ghost = scene.ghost && this.ghostPoints(scene.view, scene.ghost.points);
		if (ghost && scene.ghost && !p.highContrast) {
			// A collaborator's selection: see-through, in their color, under the text like yours.
			ctx.globalAlpha = scene.ghost.fade;
			this.drawSelection(ctx, view, ghost, p.ghostSelection, true);
			ctx.globalAlpha = 1;
		}
		if (game && scene.snake && !p.highContrast) {
			this.drawSnake(ctx, scene, game);
		}
		this.drawCells(ctx, scene, first, last, true);
		if (scene.laneAt !== undefined) {
			this.drawLane(ctx, scene);
		}
		if (ghost && scene.ghost) {
			this.drawGhostCursor(ctx, view, ghost, scene.ghost);
		}
		if (game && scene.caret !== 'none') {
			this.drawCaret(ctx, scene, game);
		}
		this.drawMonths(ctx, scene, first, last);
		this.drawSeams(ctx, view, first, last, top, bottom);
		if (scene.reveal !== undefined && scene.reveal > 0 && scene.reveal < this.board.weeks) {
			// The caret typing the year in.
			ctx.fillStyle = p.cursor;
			ctx.fillRect(Math.round(view.originX + scene.reveal * pitch - view.gap / 2), top - 3, Math.max(2, Math.round(view.cell * 0.16)), bottom - top + 6);
		}
		ctx.restore();
		if (scene.dim > 0) {
			ctx.globalAlpha = scene.dim * (p.highContrast ? 0.92 : 0.78);
			ctx.fillStyle = p.background;
			ctx.fillRect(0, top - view.gap - 40, width, bottom - top + view.gap * 2 + 80);
			ctx.globalAlpha = 1;
		}

		if (view.chrome > 0.01) {
			this.drawGutter(ctx, view, top, bottom, headRow);
		}
		effects?.draw(ctx, view, this.codeFont, scoreTarget);
		const placed = this.drawHints(ctx, scene, width);
		if (scene.headLabel && game) {
			this.drawHeadLabel(ctx, scene, game, width, placed);
		}
		this.drawCallouts(ctx, scene, top, bottom);
		if (scene.minimap) {
			this.drawMinimap(ctx, scene);
		}
		if (scene.hover) {
			this.drawHover(ctx, scene.hover, width, height);
		}
		if (scene.focus) {
			// Keyboard focus shows as a frame around the board, inside the scene.
			const right = view.ring >= 0.5 ? view.right - 8 : Math.min(view.right, view.originX + this.board.weeks * pitch - view.gap);
			ctx.strokeStyle = p.focus;
			ctx.lineWidth = 1;
			ctx.beginPath();
			roundRect(ctx, Math.round(view.left - 8) + 0.5, Math.round(top - 8) + 0.5, Math.round(right - view.left + 16), Math.round(bottom - top + 16), 6);
			ctx.stroke();
		}
		ctx.restore();
	}

	private cellState(scene: IArcadeScene, slot: number): 'void' | 'future' | 'empty' | 'ghost' | 'lit' {
		const kind = this.board.kind(slot);
		if (kind !== 'active') {
			return kind;
		}
		if (scene.game?.eaten[slot]) {
			return 'lit';
		}
		const undo = scene.undo;
		if (undo?.eaten[slot]) {
			const weeks = this.board.weeks;
			const point = this.board.pointOf(slot);
			const across = arcadeMod(point.x - undo.origin.x, weeks);
			const distance = Math.min(across, weeks - across) + Math.abs(point.y - arcadeMod(undo.origin.y, arcadeRows));
			if (scene.time < undo.at + distance * 22) {
				return 'lit';
			}
		}
		return 'ghost';
	}

	/** Fills in one pass, numbers in the other, so the selection sits between them like it does under text. */
	private drawCells(ctx: CanvasRenderingContext2D, scene: IArcadeScene, first: number, last: number, text: boolean): void {
		const p = this.palette;
		const view = scene.view;
		const board = this.board;
		const pitch = view.cell + view.gap;
		const s = view.cell;
		const radius = Math.max(1.5, s * 0.16);
		const showText = s >= 22;
		if (text) {
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
		}
		const fontSize = Math.round(s * 0.34);
		let font = '';
		for (let column = first; column <= last; column++) {
			const copy = Math.floor(column / board.weeks);
			const alpha = copy === 0 ? 1 : view.ring;
			if (alpha <= 0.01) {
				continue;
			}
			const week = arcadeMod(column, board.weeks);
			let typed = 1;
			if (scene.reveal !== undefined) {
				typed = Math.max(0, Math.min(1, scene.reveal - week));
				if (typed <= 0) {
					continue;
				}
			}
			const x = view.originX + column * pitch;
			for (let row = 0; row < arcadeRows; row++) {
				const slot = week * arcadeRows + row;
				const state = this.cellState(scene, slot);
				if (state === 'void') {
					continue;
				}
				const y = view.originY + row * pitch;
				let scale = 1;
				const eatenAt = scene.game?.eatenAt[slot];
				if (eatenAt && scene.time - eatenAt < 300 && scene.time >= eatenAt) {
					scale = 1 + 0.32 * Math.sin(Math.PI * (scene.time - eatenAt) / 300);
				}
				let glow = 0;
				if (scene.wave !== undefined && state === 'lit') {
					const local = scene.time - scene.wave - week * 18 - row * 6;
					if (local >= 0 && local < 300) {
						glow = Math.sin(Math.PI * local / 300);
						scale *= 1 + 0.3 * glow;
					}
				}
				if (scene.flashAt !== undefined && state === 'lit') {
					const local = scene.time - scene.flashAt;
					if (local >= 0 && local < 450) {
						glow = Math.max(glow, 0.7 * (1 - local / 450));
					}
				}
				if (typed < 1) {
					scale *= 0.6 + 0.4 * unwrappedEase.spring(typed);
				}
				const size = s * scale;
				const cx = x + (s - size) / 2;
				const cy = y + (s - size) / 2;
				ctx.globalAlpha = alpha * Math.min(1, typed * 1.5);
				const step = board.step(slot);
				if (!text) {
					if (state === 'future') {
						ctx.strokeStyle = p.future;
						ctx.lineWidth = 1;
						ctx.setLineDash([2, 3]);
						ctx.beginPath();
						roundRect(ctx, cx + 0.5, cy + 0.5, size - 1, size - 1, radius);
						ctx.stroke();
						ctx.setLineDash([]);
					} else if (state === 'empty') {
						ctx.fillStyle = p.empty;
						ctx.beginPath();
						roundRect(ctx, cx, cy, size, size, radius);
						ctx.fill();
						this.drawCommits(ctx, slot, cx, cy, size);
					} else if (state === 'ghost') {
						ctx.fillStyle = p.ghostFill[step];
						ctx.beginPath();
						roundRect(ctx, cx, cy, size, size, radius);
						ctx.fill();
						const line = Math.max(1, Math.min(2, s * 0.03));
						ctx.strokeStyle = p.ghostStroke[step];
						ctx.lineWidth = line;
						if (p.highContrast) {
							ctx.setLineDash([3, 2]);
						}
						ctx.beginPath();
						roundRect(ctx, cx + line / 2, cy + line / 2, size - line, size - line, radius);
						ctx.stroke();
						ctx.setLineDash([]);
						this.drawCommits(ctx, slot, cx, cy, size);
					} else {
						ctx.fillStyle = p.lit[step];
						ctx.beginPath();
						roundRect(ctx, cx, cy, size, size, radius);
						ctx.fill();
						this.drawCommits(ctx, slot, cx, cy, size);
						if (p.highContrast) {
							ctx.strokeStyle = glow > 0 ? p.focus : p.border;
							ctx.lineWidth = glow > 0 ? 2 : 1;
							ctx.stroke();
						} else if (glow > 0) {
							// The wave of light: each eaten day flares in gold as it passes.
							ctx.fillStyle = p.inks[4];
							if (p.light) {
								// See-through orange over blue turns muddy, so light themes flare from the middle in solid gold.
								const core = size * glow;
								ctx.globalAlpha = alpha * Math.min(1, glow * 3);
								ctx.beginPath();
								roundRect(ctx, cx + (size - core) / 2, cy + (size - core) / 2, core, core, radius * glow);
								ctx.fill();
							} else {
								ctx.globalAlpha = alpha * glow * 0.85;
								ctx.fill();
							}
						}
					}
				} else if (showText) {
					if (state === 'empty') {
						// Days off look like whitespace: a single dot.
						ctx.fillStyle = p.whitespace;
						ctx.beginPath();
						ctx.arc(x + s / 2, y + s / 2, Math.max(1, s * 0.035), 0, Math.PI * 2);
						ctx.fill();
					} else if (state === 'ghost' || state === 'lit') {
						const next = state === 'ghost' ? `italic ${Math.round(fontSize * scale)}px ${this.codeFont}` : `700 ${Math.round(fontSize * scale)}px ${this.codeFont}`;
						if (next !== font) {
							ctx.font = font = next;
						}
						ctx.fillStyle = state === 'ghost' ? p.ghostText : p.litText[step];
						ctx.fillText(this.values[slot], x + s / 2, y + s / 2 + 1);
					}
				}
			}
		}
		ctx.globalAlpha = 1;
	}

	/** Days with commits get a bar like the editor's source control gutter, taller for more commits. */
	private drawCommits(ctx: CanvasRenderingContext2D, slot: number, x: number, y: number, size: number): void {
		const commits = this.commits[slot];
		if (!commits || size < 34) {
			return;
		}
		const height = size * (0.28 + 0.44 * Math.min(commits, 4) / 4);
		const width = Math.max(2, Math.round(size * 0.05));
		const fill = ctx.fillStyle;
		ctx.fillStyle = this.palette.inks[2];
		ctx.fillRect(Math.round(x + Math.max(3, size * 0.07)), y + (size - height) / 2, width, height);
		ctx.fillStyle = fill;
	}

	/** The points the snake's body runs through, with its two ends moved along for smooth motion. */
	private snakePoints(scene: IArcadeScene, game: ArcadeGame): IArcadePoint[] {
		const t = scene.progress;
		const body = game.body;
		const points: IArcadePoint[] = [];
		if (game.previousTail) {
			const a = game.previousTail;
			const b = body[body.length - 1];
			points.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
		}
		for (let i = body.length - 1; i >= 1; i--) {
			points.push(body[i]);
		}
		const from = body.length > 1 ? body[1] : game.previousHead;
		const head = body[0];
		points.push(from === head ? head : { x: from.x + (head.x - from.x) * t, y: from.y + (head.y - from.y) * t });
		return points;
	}

	/**
	 * How many weeks to move something on an unwrapped week so it shows on the copy of the year the camera is on, or
	 * on the board itself when the board doesn't repeat.
	 */
	private lapOffset(view: IArcadeView, x: number): number {
		const weeks = this.board.weeks;
		if (view.ring < 0.5) {
			return arcadeMod(x, weeks) - x;
		}
		const center = ((view.left + view.right) / 2 - view.originX) / (view.cell + view.gap);
		return Math.round((center - x) / weeks) * weeks;
	}

	private drawSnake(ctx: CanvasRenderingContext2D, scene: IArcadeScene, game: ArcadeGame): void {
		const p = this.palette;
		let points = this.snakePoints(scene, game);
		// The whole body moves with its head, so it stays in one piece.
		const shift = this.lapOffset(scene.view, game.head.x);
		if (shift) {
			points = points.map(point => ({ x: point.x + shift, y: point.y }));
		}
		let color = p.selection;
		if (scene.crashAt !== undefined) {
			// The body flashes like a deleted line, then stays red.
			const t = (scene.time - scene.crashAt) / 110;
			color = t < 6 && Math.floor(t) % 2 === 1 ? p.selection : p.removed;
		}
		this.drawSelection(ctx, scene.view, points, color, true);
	}

	/**
	 * Draws a run of cells as one selection with VS Code's rounded corners, wrapping off one edge of the week and back
	 * in at the other.
	 */
	private drawSelection(ctx: CanvasRenderingContext2D, view: IArcadeView, points: readonly IArcadePoint[], color: string, wraps: boolean): void {
		if (!points.length) {
			return;
		}
		const pitch = view.cell + view.gap;
		const s = view.cell;
		// Leaves a hairline between folds of the body, so you can see where it turns.
		const pad = Math.max(0.5, view.gap * 0.3);
		const radius = Math.max(2, s * 0.14);
		let minY = Infinity;
		let maxY = -Infinity;
		for (const point of points) {
			minY = Math.min(minY, point.y);
			maxY = Math.max(maxY, point.y);
		}
		const path = new Path2D();
		const add = (a: IArcadePoint, b: IArcadePoint, dy: number, dx: number) => {
			const x0 = view.originX + (Math.min(a.x, b.x) + dx) * pitch - pad;
			const y0 = view.originY + (Math.min(a.y, b.y) + dy) * pitch - pad;
			const x1 = view.originX + (Math.max(a.x, b.x) + dx) * pitch + s + pad;
			const y1 = view.originY + (Math.max(a.y, b.y) + dy) * pitch + s + pad;
			roundRect(path, x0, y0, x1 - x0, y1 - y0, radius);
		};
		const copies: number[] = [];
		for (let k = Math.floor(-maxY / arcadeRows) - 1; k <= Math.ceil((arcadeRows - minY) / arcadeRows) + 1; k++) {
			const low = minY + k * arcadeRows;
			const high = maxY + k * arcadeRows;
			if (high > -1 && low < arcadeRows && (wraps || k === 0)) {
				copies.push(k * arcadeRows);
			}
		}
		const columns: number[] = [0];
		if (view.ring < 0.5 && wraps) {
			// Without the ring, a run that crosses New Year shows on both ends of the board.
			columns.push(-this.board.weeks, this.board.weeks);
		}
		for (const dy of copies) {
			for (const dx of columns) {
				if (points.length === 1) {
					add(points[0], points[0], dy, dx);
				}
				for (let i = 1; i < points.length; i++) {
					add(points[i - 1], points[i], dy, dx);
				}
			}
		}
		ctx.save();
		ctx.beginPath();
		const left = view.ring < 0.5 ? Math.max(view.left, view.originX - pitch * 0.5) : view.left;
		const right = view.ring < 0.5 ? Math.min(view.right, view.originX + this.board.weeks * pitch - view.gap + pitch * 0.5) : view.right;
		ctx.rect(left, view.originY - view.gap / 2 - pad, right - left, arcadeRows * pitch + pad * 2);
		ctx.clip();
		ctx.fillStyle = color;
		ctx.fill(path);
		ctx.restore();
	}

	private drawCaret(ctx: CanvasRenderingContext2D, scene: IArcadeScene, game: ArcadeGame): void {
		const p = this.palette;
		const view = scene.view;
		if (scene.caret === 'blink' && Math.floor(scene.time / 530) % 2 === 1) {
			return;
		}
		const pitch = view.cell + view.gap;
		const s = view.cell;
		const from = game.body.length > 1 ? game.body[1] : game.previousHead;
		const head = game.head;
		// The caret goes with the snake, onto the copy of the year the camera is on.
		const shift = this.lapOffset(view, head.x);
		const t = scene.progress;
		const x = from.x + (head.x - from.x) * t + shift;
		const y = from.y + (head.y - from.y) * t;
		const direction = game.direction;
		const since = scene.time - scene.biteAt;
		const pulse = since >= 0 && since < 260 ? Math.sin(Math.PI * since / 260) : 0;
		const width = Math.max(2, Math.round(s * 0.085 * (1 + pulse * 0.8)));
		const length = s * (0.9 + pulse * 0.1);
		ctx.save();
		ctx.beginPath();
		ctx.rect(view.left, view.originY - view.gap, view.right - view.left, arcadeRows * pitch + view.gap);
		ctx.clip();
		const color = scene.crashAt !== undefined ? p.error : p.cursor;
		for (const dy of [-arcadeRows, 0, arcadeRows]) {
			const cx = view.originX + x * pitch;
			const cy = view.originY + (arcadeMod(y, arcadeRows) + dy) * pitch;
			let rect: [number, number, number, number];
			if (direction.x > 0) {
				rect = [Math.round(cx + s + view.gap / 2 - width / 2), cy + (s - length) / 2, width, length];
			} else if (direction.x < 0) {
				rect = [Math.round(cx - view.gap / 2 - width / 2), cy + (s - length) / 2, width, length];
			} else if (direction.y > 0) {
				rect = [cx + (s - length) / 2, Math.round(cy + s + view.gap / 2 - width / 2), length, width];
			} else {
				rect = [cx + (s - length) / 2, Math.round(cy - view.gap / 2 - width / 2), length, width];
			}
			// A hairline of background keeps the caret crisp on top of the selection.
			ctx.fillStyle = p.background;
			ctx.fillRect(rect[0] - 1, rect[1] - 1, rect[2] + 2, rect[3] + 2);
			ctx.fillStyle = color;
			ctx.fillRect(rect[0], rect[1], rect[2], rect[3]);
		}
		ctx.restore();
		if (scene.crashAt !== undefined) {
			// The error squiggle under the day you ran into.
			const cx = view.originX + (head.x + shift) * pitch;
			const cy = view.originY + arcadeMod(head.y, arcadeRows) * pitch + s + Math.max(3, view.gap * 0.6);
			const grow = Math.min(1, (scene.time - scene.crashAt) / 240);
			ctx.strokeStyle = p.error;
			ctx.lineWidth = Math.max(1.5, s * 0.035);
			ctx.beginPath();
			const wave = Math.max(4, s * 0.09);
			for (let i = 0; i <= Math.ceil(s * grow / (wave / 2)); i++) {
				const px = cx + Math.min(s * grow, i * wave / 2);
				const py = cy + (i % 2 === 0 ? 0 : wave * 0.45);
				if (i === 0) {
					ctx.moveTo(px, py);
				} else {
					ctx.lineTo(px, py);
				}
			}
			ctx.stroke();
		}
	}

	/** Moves a replayed game to the copy of the year the camera is on, or to its head's lap on a board that doesn't repeat. */
	private ghostPoints(view: IArcadeView, points: readonly IArcadePoint[]): IArcadePoint[] | undefined {
		const head = points[points.length - 1];
		if (!head) {
			return undefined;
		}
		const weeks = this.board.weeks;
		const pitch = view.cell + view.gap;
		const center = ((view.left + view.right) / 2 - view.originX) / pitch;
		const shift = view.ring >= 0.5 ? Math.round((center - head.x) / weeks) * weeks : -Math.floor(head.x / weeks) * weeks;
		return shift ? points.map(point => ({ x: point.x + shift, y: point.y })) : [...points];
	}

	/** The replayed game's cursor with its name flag, like a collaborator's in a shared session. */
	private drawGhostCursor(ctx: CanvasRenderingContext2D, view: IArcadeView, points: readonly IArcadePoint[], ghost: IArcadeGhost): void {
		const p = this.palette;
		const pitch = view.cell + view.gap;
		const s = view.cell;
		const head = points[points.length - 1];
		const x = view.originX + head.x * pitch;
		const y = view.originY + arcadeMod(head.y, arcadeRows) * pitch;
		if (x + s < view.left || x > view.right) {
			return;
		}
		const ink = ghost.crashed ? p.error : p.highContrast ? p.foreground : p.inks[1];
		const bar = Math.max(2, Math.round(s * 0.06));
		ctx.save();
		ctx.globalAlpha = ghost.fade;
		const barX = Math.round(ghost.direction.x < 0 ? x - view.gap / 2 - bar / 2 : x + s + view.gap / 2 - bar / 2);
		ctx.fillStyle = ink;
		ctx.fillRect(barX, y, bar, s);
		const size = Math.round(Math.max(10, Math.min(13, s * 0.18)));
		ctx.font = `600 ${size}px ${this.uiFont}`;
		const width = Math.ceil(ctx.measureText(ghost.label).width) + 10;
		const height = size + 6;
		// The flag hangs off the top of the cursor, flipped toward the board's middle near an edge.
		const flagX = Math.round(barX + width > view.right - 4 ? barX + bar - width : barX);
		const flagY = Math.round(y - height);
		ctx.fillStyle = p.highContrast ? p.background : ink;
		ctx.fillRect(flagX, flagY, width, height);
		if (p.highContrast) {
			ctx.strokeStyle = p.border;
			ctx.lineWidth = 1;
			ctx.strokeRect(flagX + 0.5, flagY + 0.5, width - 1, height - 1);
		}
		ctx.fillStyle = p.highContrast ? p.foreground : ghost.crashed ? p.background : p.inkText[1];
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';
		ctx.fillText(ghost.label, flagX + 5, flagY + height / 2 + 1);
		ctx.restore();
	}

	/** Your longest streak lit as a lane: one caret per day, like multiple cursors. */
	private drawLane(ctx: CanvasRenderingContext2D, scene: IArcadeScene): void {
		const p = this.palette;
		const view = scene.view;
		const pitch = view.cell + view.gap;
		const s = view.cell;
		const slots = this.board.streakSlots;
		const since = scene.time - (scene.laneAt ?? 0);
		slots.forEach((slot, index) => {
			const local = since - index * 45;
			if (local < 0) {
				return;
			}
			const point = this.board.pointOf(slot);
			const x = point.x + this.lapOffset(view, point.x);
			const cx = view.originX + x * pitch;
			const cy = view.originY + point.y * pitch;
			const ink = p.inks[index % p.inks.length];
			const pop = Math.min(1, local / 200);
			ctx.globalAlpha = pop;
			ctx.strokeStyle = ink;
			ctx.lineWidth = Math.max(1.5, s * 0.05);
			ctx.beginPath();
			roundRect(ctx, cx - view.gap * 0.45, cy - view.gap * 0.45, s + view.gap * 0.9, s + view.gap * 0.9, Math.max(2, s * 0.18));
			ctx.stroke();
			const blink = scene.caret === 'moving' || scene.caret === 'solid' || Math.floor(scene.time / 530) % 2 === 0;
			if (blink) {
				ctx.fillStyle = ink;
				ctx.fillRect(Math.round(cx + s * 0.16), cy + s * 0.14, Math.max(2, Math.round(s * 0.05)), s * 0.72);
			}
		});
		ctx.globalAlpha = 1;
	}

	private drawMonths(ctx: CanvasRenderingContext2D, scene: IArcadeScene, first: number, last: number): void {
		const view = scene.view;
		if (view.chrome <= 0.01) {
			return;
		}
		const p = this.palette;
		const pitch = view.cell + view.gap;
		const size = Math.round(Math.max(10, Math.min(18, view.cell * 0.26)));
		const lensSize = Math.round(size * 0.86);
		const y = view.originY - Math.max(6, view.gap + size * 0.35);
		const lenses = view.cell >= 30 ? scene.lenses : [];
		ctx.textAlign = 'left';
		ctx.textBaseline = 'alphabetic';
		const weeks = this.board.weeks;
		for (let copy = Math.floor(first / weeks); copy <= Math.floor(last / weeks); copy++) {
			const alpha = (copy === 0 ? 1 : view.ring) * view.chrome;
			if (alpha <= 0.01) {
				continue;
			}
			for (let index = 0; index < this.monthStarts.length; index++) {
				const month = this.monthStarts[index];
				const column = month.week + copy * weeks;
				if (column < first || column > last) {
					continue;
				}
				const x = view.originX + column * pitch;
				ctx.font = `${size}px ${this.codeFont}`;
				ctx.globalAlpha = alpha;
				ctx.fillStyle = p.lineNumber;
				ctx.fillText(month.label, x, y);
				const lens = lenses.find(candidate => candidate.month === index);
				if (!lens || x < view.left) {
					// A month scrolled under the gutter takes its totals with it.
					continue;
				}
				const since = scene.time - lens.at;
				if (since < 700 && !p.highContrast) {
					// The month lights up as it resolves.
					ctx.globalAlpha = alpha * (1 - since / 700);
					ctx.fillStyle = p.accent;
					ctx.fillText(month.label, x, y);
				}
				// Its totals, typed in like a CodeLens resolving, as long as they fit before the next month.
				const labelWidth = ctx.measureText(month.label).width;
				const next = this.monthStarts[index + 1]?.week ?? weeks + this.monthStarts[0].week;
				const room = (next - month.week) * pitch - labelWidth - size * 1.6;
				ctx.font = `${lensSize}px ${this.codeFont}`;
				if (ctx.measureText(lens.text).width > room) {
					continue;
				}
				ctx.globalAlpha = alpha;
				ctx.fillStyle = p.highContrast ? p.foreground : p.muted;
				ctx.fillText(lens.text.slice(0, Math.ceil(lens.text.length * Math.min(1, Math.max(0, since) / 450))), x + labelWidth + size * 0.8, y);
			}
		}
		ctx.globalAlpha = 1;
	}

	/** Where the year loops back to January, a ruler like the editor's. */
	private drawSeams(ctx: CanvasRenderingContext2D, view: IArcadeView, first: number, last: number, top: number, bottom: number): void {
		if (view.ring < 0.5) {
			return;
		}
		const pitch = view.cell + view.gap;
		const weeks = this.board.weeks;
		ctx.fillStyle = this.palette.highContrast ? this.palette.border : this.palette.lineNumber;
		ctx.globalAlpha = this.palette.highContrast ? 1 : 0.55 * view.chrome;
		for (let copy = Math.ceil(first / weeks); copy * weeks <= last + 1; copy++) {
			const x = Math.round(view.originX + copy * weeks * pitch - view.gap / 2);
			ctx.fillRect(x, top - view.gap - Math.max(18, view.cell * 0.4), 1, bottom - top + view.gap * 2 + Math.max(18, view.cell * 0.4));
		}
		ctx.globalAlpha = 1;
	}

	/** How much a callout holds the stage right now, from 0 to 1: up as it springs in, down as it starts to land. */
	private calloutPresence(scene: IArcadeScene): number {
		let presence = 0;
		for (const callout of scene.callouts) {
			const since = scene.time - callout.at;
			if (since >= 0 && since < calloutExit) {
				presence = Math.max(presence, Math.min(1, since / 150, (calloutExit - since) / 200));
			}
		}
		return presence;
	}

	/** Big arcade callouts: they spring in over the board, hold, and fade. */
	private drawCallouts(ctx: CanvasRenderingContext2D, scene: IArcadeScene, top: number, bottom: number): void {
		const p = this.palette;
		const view = scene.view;
		const live = scene.callouts.filter(callout => scene.time >= callout.at && scene.time - callout.at < arcadeCalloutLife);
		if (!live.length) {
			return;
		}
		const callout = live[live.length - 1];
		const since = scene.time - callout.at;
		let scale = 0.55 + 0.45 * unwrappedEase.spring(Math.min(1, since / 320));
		const size = Math.round(Math.max(36, Math.min(132, view.cell * 1.15)));
		const captionSize = Math.round(Math.max(14, Math.min(30, view.cell * 0.3)));
		const ink = p.highContrast ? p.foreground : p.inks[callout.ink % p.inks.length];
		let cx = (view.left + Math.min(view.right, ctx.canvas.width)) / 2;
		let cy = (top + bottom) / 2 - captionSize * 0.6;
		const leaving = Math.max(0, (since - calloutExit) / (arcadeCalloutLife - calloutExit));
		let alpha = since < calloutExit ? Math.min(1, since / 90) : 1 - leaving;
		let captionAlpha = 1;
		const target = callout.point && leaving > 0 ? this.hintSpot(scene.view, callout.point, ctx.canvas.width) : undefined;
		if (target) {
			// It lands on its day: the hint pops in right where it shrinks to.
			const move = unwrappedEase.inOut(leaving);
			cx += (target.x - cx) * move;
			cy += (target.y - cy) * move;
			scale *= 1 + (target.size / size - 1) * move;
			alpha = 1 - Math.pow(leaving, 4);
			captionAlpha = Math.max(0, 1 - leaving * 3);
		}
		ctx.save();
		ctx.globalAlpha = alpha;
		ctx.translate(cx, cy);
		ctx.scale(scale, scale);
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.lineJoin = 'round';
		ctx.font = `800 ${size}px ${this.codeFont}`;
		ctx.strokeStyle = p.background;
		ctx.lineWidth = Math.max(6, size * 0.14);
		ctx.strokeText(callout.text, 0, 0);
		ctx.fillStyle = ink;
		ctx.fillText(callout.text, 0, 0);
		if (callout.caption && captionAlpha > 0) {
			ctx.globalAlpha = alpha * captionAlpha;
			ctx.font = `600 ${captionSize}px ${this.uiFont}`;
			ctx.lineWidth = Math.max(4, captionSize * 0.3);
			ctx.strokeText(callout.caption, 0, size * 0.62 + captionSize * 0.4);
			ctx.fillStyle = p.foreground;
			ctx.fillText(callout.caption, 0, size * 0.62 + captionSize * 0.4);
		}
		ctx.restore();
	}

	private drawGutter(ctx: CanvasRenderingContext2D, view: IArcadeView, top: number, bottom: number, headRow: number): void {
		const p = this.palette;
		const pitch = view.cell + view.gap;
		ctx.globalAlpha = view.chrome;
		const fadeFrom = view.originX < view.left - 1 ? 1 : 0;
		if (fadeFrom) {
			// Content scrolled under the gutter casts the editor's scroll shadow.
			ctx.fillStyle = p.background;
			ctx.fillRect(0, top - view.gap - 40, view.left - 1, bottom - top + view.gap * 2 + 40);
			if (p.highContrast) {
				ctx.fillStyle = p.border;
				ctx.fillRect(view.left - 1, top - view.gap, 1, bottom - top + view.gap * 2);
			} else {
				const shadow = ctx.createLinearGradient(view.left - 1, 0, view.left + 7, 0);
				shadow.addColorStop(0, p.shadow);
				shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
				ctx.fillStyle = shadow;
				ctx.fillRect(view.left - 1, top - view.gap, 8, bottom - top + view.gap * 2);
			}
		}
		const size = Math.round(Math.max(10, Math.min(16, view.cell * 0.24)));
		ctx.font = `${size}px ${this.codeFont}`;
		ctx.textAlign = 'right';
		ctx.textBaseline = 'middle';
		const all = view.cell >= 26;
		for (let row = 0; row < arcadeRows; row++) {
			if (!all && row % 2 === 0) {
				continue;
			}
			ctx.fillStyle = row === headRow ? p.foreground : p.lineNumber;
			ctx.fillText(weekdayNames[row], view.left - Math.max(8, view.gap + 4), top + row * pitch + view.cell / 2);
		}
		ctx.globalAlpha = 1;
	}

	/** Roughly where a day's hint sits, and its value's font size, so a callout can land there. */
	private hintSpot(view: IArcadeView, point: IArcadePoint, width: number): { readonly x: number; readonly y: number; readonly size: number } | undefined {
		const pitch = view.cell + view.gap;
		const column = point.x + this.lapOffset(view, point.x);
		const x = view.originX + column * pitch + view.cell / 2;
		if (x < view.left || x > Math.min(width, view.right)) {
			return undefined;
		}
		const row = arcadeMod(point.y, arcadeRows);
		const cellTop = view.originY + row * pitch;
		if (view.cell < 30) {
			return { x, y: view.originY - view.gap - 40, size: 12 };
		}
		const size = Math.round(Math.max(14, Math.min(30, view.cell * 0.36)));
		const labelSize = Math.round(Math.max(11, Math.min(17, view.cell * 0.2)));
		const height = size * 1.65 + labelSize * 1.3;
		const lift = Math.max(8, view.cell * 0.22);
		const y = row >= 2 ? cellTop - view.gap - lift - height / 2 : cellTop + view.cell + view.gap + lift + height / 2;
		return { x, y: y - height / 2 + size * 0.85, size };
	}

	/** Measures a hint and returns its box, so hints can be placed without overlapping. */
	private hintBox(ctx: CanvasRenderingContext2D, hint: IArcadeHint, compact: boolean, cell: number): { readonly width: number; readonly height: number; readonly valueSize: number; readonly labelSize: number } {
		const valueSize = compact ? 12 : Math.round(Math.max(14, Math.min(30, cell * 0.36)));
		const labelSize = compact ? 11 : Math.round(Math.max(11, Math.min(17, cell * 0.2)));
		const padX = compact ? 6 : Math.round(valueSize * 0.5);
		ctx.font = `700 ${valueSize}px ${this.codeFont}`;
		const valueWidth = hint.value ? ctx.measureText(hint.value).width : 0;
		ctx.font = `${labelSize}px ${this.uiFont}`;
		const labelWidth = ctx.measureText(hint.label).width;
		if (compact) {
			const gap = hint.value ? 6 : 0;
			return { width: padX * 2 + valueWidth + gap + labelWidth, height: 20, valueSize, labelSize };
		}
		const height = (hint.value ? valueSize * 1.15 : 0) + labelSize * 1.3 + valueSize * 0.5;
		return { width: padX * 2 + Math.max(valueWidth, labelWidth), height, valueSize, labelSize };
	}

	private drawHints(ctx: CanvasRenderingContext2D, scene: IArcadeScene, width: number): IArcadeBox[] {
		const placed: IArcadeBox[] = [];
		// Hints sink under a banner along with the board, and step back while a callout has the stage.
		const fade = (1 - scene.dim) * (1 - 0.7 * this.calloutPresence(scene)) * (scene.hintAlpha ?? 1);
		if (!scene.hints.length || fade <= 0.01) {
			return placed;
		}
		const p = this.palette;
		const view = scene.view;
		const pitch = view.cell + view.gap;
		const compact = view.cell < 30;
		const overlaps = (x0: number, y0: number, w: number, h: number) => placed.some(other => x0 < other.x1 + 6 && x0 + w > other.x0 - 6 && y0 < other.y1 + 4 && y0 + h > other.y0 - 4);
		let above = true;
		const ordered = scene.hints.length > 1 ? [...scene.hints].sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9)) : scene.hints;
		for (const hint of ordered) {
			const since = scene.time - hint.at;
			if (since < 0) {
				continue;
			}
			const box = this.hintBox(ctx, hint, compact, view.cell);
			const column = hint.point.x + this.lapOffset(view, hint.point.x);
			const anchorX = view.originX + column * pitch + view.cell / 2;
			if (anchorX < view.left || anchorX > Math.min(width, view.right)) {
				// Its day has scrolled away, and the hint goes with it.
				continue;
			}
			const row = arcadeMod(hint.point.y, arcadeRows);
			const cellTop = view.originY + row * pitch;
			const centered = Math.max(view.left, Math.min(width - box.width - 8, Math.round(anchorX - box.width / 2)));
			let x = centered;
			// Where a hint fits on a line: centered on its day, or slid beside a neighbor while it still covers its day.
			const fit = (yy: number): number | undefined => {
				if (!overlaps(centered, yy, box.width, box.height)) {
					return centered;
				}
				for (const other of placed) {
					for (const slid of [other.x1 + 7, other.x0 - 7 - box.width]) {
						const clamped = Math.max(view.left, Math.min(width - box.width - 8, slid));
						if (anchorX >= clamped + 6 && anchorX <= clamped + box.width - 6 && !overlaps(clamped, yy, box.width, box.height)) {
							return clamped;
						}
					}
				}
				return undefined;
			};
			let y: number;
			let lineFrom: number;
			let lineTo: number;
			if (compact) {
				const boardTop = view.originY - view.gap;
				const boardBottom = view.originY + arcadeRows * pitch;
				let placeAbove: boolean = above;
				const tryPlace = (up: boolean) => {
					const yy = up ? boardTop - 30 - box.height : boardBottom + 10;
					const xx = yy < scene.hintTop ? undefined : fit(yy);
					return xx === undefined ? undefined : { x: xx, y: yy };
				};
				let candidate = tryPlace(placeAbove);
				if (candidate === undefined) {
					placeAbove = !placeAbove;
					candidate = tryPlace(placeAbove);
				}
				if (candidate === undefined) {
					continue;
				}
				above = !placeAbove;
				x = candidate.x;
				y = candidate.y;
				lineFrom = placeAbove ? y + box.height : y;
				lineTo = placeAbove ? cellTop : cellTop + view.cell;
			} else {
				const lift = Math.max(8, view.cell * 0.22);
				const aboveY = cellTop - view.gap - box.height - lift;
				const belowY = cellTop + view.cell + view.gap + lift;
				let up = row >= 2;
				let slot = fit(up ? aboveY : belowY);
				if (slot === undefined) {
					up = !up;
					slot = fit(up ? aboveY : belowY);
					if (slot === undefined) {
						continue;
					}
				}
				x = slot;
				y = up ? aboveY : belowY;
				lineFrom = up ? y + box.height : y;
				lineTo = up ? cellTop - view.gap / 2 : cellTop + view.cell + view.gap / 2;
			}
			placed.push({ x0: x, x1: x + box.width, y0: y, y1: y + box.height });
			const pop = Math.min(1, since / 240);
			const scale = 0.86 + 0.14 * unwrappedEase.spring(pop);
			const ink = hint.ink >= 0 ? p.inks[hint.ink % p.inks.length] : p.foreground;
			ctx.save();
			ctx.globalAlpha = fade * Math.min(1, since / 140);
			// The leader from the hint to its day.
			ctx.strokeStyle = ink;
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(Math.round(anchorX) + 0.5, lineFrom);
			ctx.lineTo(Math.round(anchorX) + 0.5, lineTo);
			ctx.stroke();
			ctx.translate(x + box.width / 2, y + box.height / 2);
			ctx.scale(scale, scale);
			ctx.translate(-box.width / 2, -box.height / 2);
			ctx.fillStyle = p.hintBackground;
			if (!p.highContrast && !compact) {
				ctx.fillStyle = p.widgetBackground;
				ctx.shadowColor = p.shadow;
				ctx.shadowBlur = 8;
				ctx.shadowOffsetY = 2;
			}
			ctx.beginPath();
			roundRect(ctx, 0, 0, box.width, box.height, compact ? 4 : 6);
			ctx.fill();
			ctx.shadowColor = 'transparent';
			ctx.shadowBlur = 0;
			ctx.shadowOffsetY = 0;
			ctx.strokeStyle = p.highContrast ? p.border : ink;
			ctx.lineWidth = 1;
			ctx.stroke();
			const padX = compact ? 6 : Math.round(box.valueSize * 0.5);
			ctx.textAlign = 'left';
			if (compact) {
				ctx.textBaseline = 'middle';
				let tx = padX;
				if (hint.value) {
					ctx.font = `700 ${box.valueSize}px ${this.codeFont}`;
					ctx.fillStyle = ink;
					ctx.fillText(hint.value, tx, box.height / 2 + 1);
					tx += ctx.measureText(hint.value).width + 6;
				}
				ctx.font = `${box.labelSize}px ${this.uiFont}`;
				ctx.fillStyle = p.hintForeground;
				ctx.fillText(hint.label, tx, box.height / 2 + 1);
			} else {
				ctx.textBaseline = 'top';
				let ty = box.valueSize * 0.25;
				if (hint.value) {
					ctx.font = `700 ${box.valueSize}px ${this.codeFont}`;
					ctx.fillStyle = ink;
					ctx.fillText(hint.value, padX, ty);
					ty += box.valueSize * 1.15;
				}
				ctx.font = `${box.labelSize}px ${this.uiFont}`;
				ctx.fillStyle = p.hintForeground;
				ctx.fillText(hint.label, padX, ty);
			}
			ctx.restore();
		}
		return placed;
	}

	private drawHeadLabel(ctx: CanvasRenderingContext2D, scene: IArcadeScene, game: ArcadeGame, width: number, placed: readonly IArcadeBox[]): void {
		const label = scene.headLabel!;
		const p = this.palette;
		const view = scene.view;
		const pitch = view.cell + view.gap;
		const from = game.body.length > 1 ? game.body[1] : game.previousHead;
		const head = game.head;
		const t = scene.progress;
		const hx = view.originX + (from.x + (head.x - from.x) * t + this.lapOffset(view, head.x)) * pitch;
		const row = arcadeMod(head.y, arcadeRows);
		const size = Math.round(Math.max(11, Math.min(15, view.cell * 0.2)));
		ctx.font = `600 ${size}px ${this.uiFont}`;
		const titleWidth = ctx.measureText(label.title).width;
		ctx.font = `${size}px ${this.uiFont}`;
		const detailWidth = ctx.measureText(label.detail).width;
		const padX = 7;
		const boxWidth = padX * 2 + titleWidth + 7 + detailWidth;
		const boxHeight = size + 8;
		// The flag flicks up a little each time a day gets eaten.
		const since = scene.time - scene.biteAt;
		const flick = since >= 0 && since < 220 ? Math.sin(Math.PI * since / 220) : 0;
		const cellTop = view.originY + row * pitch;
		// Like a collaborator's cursor, the flag hangs off the caret's corner and reads to the right.
		const flipped = hx + boxWidth > width - 8;
		let x = Math.round(flipped ? hx + view.cell - boxWidth : hx);
		x = Math.max(view.left + 4, Math.min(width - boxWidth - 8, x));
		const aboveY = Math.round(cellTop - view.gap - boxHeight - 2);
		const belowY = Math.round(cellTop + view.cell + view.gap + 2);
		const clear = (y: number) => !placed.some(other => x < other.x1 + 4 && x + boxWidth > other.x0 - 4 && y < other.y1 + 2 && y + boxHeight > other.y0 - 2);
		// It rides above the caret, or below it when a milestone is in the way.
		const first = row >= 1 ? aboveY : belowY;
		const second = row >= 1 ? belowY : aboveY;
		const y = (clear(first) ? first : clear(second) ? second : first) - Math.round(flick * 4);
		ctx.save();
		if (flick) {
			ctx.translate(x + boxWidth / 2, y + boxHeight);
			ctx.scale(1 + flick * 0.08, 1 + flick * 0.08);
			ctx.translate(-(x + boxWidth / 2), -(y + boxHeight));
		}
		const ink = label.ink >= 0 ? p.inks[label.ink % p.inks.length] : p.accent;
		const inkText = label.ink >= 0 ? p.inkText[label.ink % p.inkText.length] : p.accentText;
		ctx.fillStyle = p.highContrast ? p.background : ink;
		ctx.beginPath();
		const corner = 3;
		if (flipped) {
			roundRect(ctx, x, y, boxWidth, boxHeight, corner);
		} else {
			// Square where it meets the caret, round elsewhere.
			ctx.moveTo(x, y);
			ctx.lineTo(x + boxWidth - corner, y);
			ctx.arcTo(x + boxWidth, y, x + boxWidth, y + corner, corner);
			ctx.lineTo(x + boxWidth, y + boxHeight - corner);
			ctx.arcTo(x + boxWidth, y + boxHeight, x + boxWidth - corner, y + boxHeight, corner);
			ctx.lineTo(x, y + boxHeight);
			ctx.closePath();
		}
		ctx.fill();
		if (p.highContrast) {
			ctx.strokeStyle = p.border;
			ctx.lineWidth = 1;
			ctx.stroke();
		}
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';
		ctx.font = `600 ${size}px ${this.uiFont}`;
		ctx.fillStyle = p.highContrast ? p.foreground : inkText;
		ctx.fillText(label.title, x + padX, y + boxHeight / 2 + 0.5);
		ctx.font = `${size}px ${this.uiFont}`;
		ctx.globalAlpha = p.highContrast ? 1 : 0.82;
		ctx.fillText(label.detail, x + padX + titleWidth + 7, y + boxHeight / 2 + 0.5);
		ctx.globalAlpha = 1;
		ctx.restore();
	}

	private drawMinimap(ctx: CanvasRenderingContext2D, scene: IArcadeScene): void {
		const minimap = scene.minimap!;
		const p = this.palette;
		const board = this.board;
		const m = minimap.cell;
		const pitch = m + 1;
		const game = scene.game;
		for (let slot = 0; slot < board.slots; slot++) {
			const state = this.cellState(scene, slot);
			if (state === 'void') {
				continue;
			}
			const point = board.pointOf(slot);
			const x = minimap.x + point.x * pitch;
			const y = minimap.y + point.y * pitch;
			if (p.highContrast) {
				// High contrast has one ink, so the states differ by shape: the snake in the focus color, eaten days
				// filled, days still to eat outlined and days off left empty.
				if (game?.occupies(slot) || state === 'lit') {
					ctx.fillStyle = game?.occupies(slot) ? p.focus : p.foreground;
					ctx.fillRect(x, y, m, m);
				} else if (state === 'ghost') {
					ctx.strokeStyle = p.foreground;
					ctx.lineWidth = 1;
					ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, m - 1), Math.max(1, m - 1));
				}
				continue;
			}
			let fill: string;
			if (game?.occupies(slot)) {
				fill = slot === board.slotOf(game.head) ? p.cursor : p.selection;
			} else if (state === 'lit') {
				fill = p.lit[board.step(slot)];
			} else if (state === 'ghost') {
				fill = p.highContrast ? p.foreground : p.ghostStroke[board.step(slot)];
			} else if (state === 'empty') {
				fill = p.highContrast ? p.lineNumber : p.empty;
			} else {
				continue;
			}
			ctx.fillStyle = fill;
			ctx.fillRect(x, y, m, m);
		}
		// The visible weeks, like the minimap's slider.
		const view = scene.view;
		const big = view.cell + view.gap;
		const from = (view.left - view.originX) / big;
		const to = (view.right - view.originX) / big;
		const span = Math.min(board.weeks, to - from);
		const start = arcadeMod(from, board.weeks);
		ctx.strokeStyle = p.highContrast ? p.focus : p.lineNumber;
		ctx.lineWidth = 1;
		const height = arcadeRows * pitch + 3;
		const drawWindow = (a: number, b: number) => {
			ctx.strokeRect(Math.round(minimap.x + a * pitch) - 1.5, minimap.y - 2.5, Math.round((b - a) * pitch) + 2, height);
		};
		if (start + span <= board.weeks) {
			drawWindow(start, start + span);
		} else {
			drawWindow(start, board.weeks);
			drawWindow(0, start + span - board.weeks);
		}
	}

	private drawHover(ctx: CanvasRenderingContext2D, hover: IArcadeHover, width: number, height: number): void {
		const p = this.palette;
		const size = 13;
		ctx.font = `600 ${size}px ${this.uiFont}`;
		let boxWidth = ctx.measureText(hover.title).width;
		ctx.font = `${size}px ${this.uiFont}`;
		for (const line of hover.lines) {
			boxWidth = Math.max(boxWidth, ctx.measureText(line).width);
		}
		boxWidth += 20;
		const lineHeight = 19;
		const boxHeight = 12 + lineHeight * (1 + hover.lines.length);
		let x = hover.x + 14;
		let y = hover.y + 18;
		if (x + boxWidth > width - 8) {
			x = hover.x - boxWidth - 10;
		}
		if (y + boxHeight > height - 30) {
			y = hover.y - boxHeight - 10;
		}
		ctx.fillStyle = p.widgetBackground;
		if (!p.highContrast) {
			ctx.shadowColor = p.shadow;
			ctx.shadowBlur = 10;
			ctx.shadowOffsetY = 2;
		}
		ctx.beginPath();
		roundRect(ctx, x, y, boxWidth, boxHeight, 4);
		ctx.fill();
		ctx.shadowColor = 'transparent';
		ctx.shadowBlur = 0;
		ctx.shadowOffsetY = 0;
		ctx.strokeStyle = p.widgetBorder;
		ctx.lineWidth = 1;
		ctx.stroke();
		ctx.textAlign = 'left';
		ctx.textBaseline = 'top';
		ctx.font = `600 ${size}px ${this.uiFont}`;
		ctx.fillStyle = p.foreground;
		ctx.fillText(hover.title, x + 10, y + 8);
		ctx.font = `${size}px ${this.uiFont}`;
		ctx.fillStyle = p.muted;
		hover.lines.forEach((line, index) => ctx.fillText(line, x + 10, y + 8 + lineHeight * (index + 1)));
	}
}
