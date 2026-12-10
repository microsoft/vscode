/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedColors, UnwrappedCanvas, unwrappedEase } from './unwrappedCelebration.js';
import { IMixtapeIntro, IMixtapeMilestone, IMixtapeRow, IMixtapeScore, mixtapeNoteName, MixtapeDrum } from './unwrappedMixtapeScore.js';

/** The tracker's channels, left to right. */
export type MixtapeChannel = 'lead' | 'hats' | 'drums' | 'bass' | 'chord';

const channels: readonly MixtapeChannel[] = ['lead', 'hats', 'drums', 'bass', 'chord'];

export interface IMixtapeColumn {
	readonly kind: MixtapeChannel | 'date' | 'comment';
	readonly x: number;
	readonly width: number;
}

/** Where everything sits, worked out from the stage size. */
export interface IMixtapeLayout {
	readonly width: number;
	readonly height: number;
	/** Top of the channel headers. */
	readonly top: number;
	readonly headerHeight: number;
	/** Top and bottom of the rows. */
	readonly rowsTop: number;
	readonly rowsBottom: number;
	readonly rowHeight: number;
	readonly fontSize: number;
	readonly charWidth: number;
	/** Top of the current row's band. */
	readonly band: number;
	readonly meterX: number;
	readonly lineRight: number;
	readonly columns: readonly IMixtapeColumn[];
	/** Right edge of the rows, where the minimap starts. */
	readonly rowsRight: number;
	readonly minimap: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
	/** Labels next to the minimap's milestone marks, in the still composition. */
	readonly labels: boolean;
}

/** One frame of the tracker. */
export interface IMixtapeFrame {
	/** The playhead in rows, fractional while playing; negative in the count-in. */
	readonly position: number;
	/** Page time in milliseconds, for animation. */
	readonly time: number;
	readonly playing: boolean;
	/** Reduced motion: rows step by pages and nothing sweeps. */
	readonly reduced: boolean;
	/** Keyboard focus is on the tracker. */
	readonly focused: boolean;
	readonly hover: number | undefined;
	/** The live output level, from 0 to 1. */
	readonly level: number;
	/** Before the first Play: the song's title fills the tracker. */
	readonly ready: boolean;
	/** The ready title is leaving, from 0 to 1. */
	readonly readyExit: number;
}

interface ICell {
	readonly note: string;
	readonly detail: string;
}

interface IParticle {
	readonly text: string;
	readonly color: string;
	readonly born: number;
	x: number;
	y: number;
	readonly vx: number;
	readonly vy: number;
}

interface ITitleCard {
	readonly value: string;
	readonly title: string;
	readonly caption: string;
	/** A line under the caption: the tempo in the count-in, or a milestone that landed right after this one. */
	readonly extra?: string;
	readonly extraInk?: number;
	readonly ink: number;
	readonly start: number;
	readonly hold: number;
	/** Shown in place without moving: for reduced motion, and pinned for stills. */
	readonly mode: MixtapeCardMode;
}

/** How big type arrives: sweeping in, shown in place for a while, or pinned in place for a still. */
export type MixtapeCardMode = 'sweep' | 'static' | 'pinned';

const maxParticles = 60;
const particleLife = 520;
const flashLife = 420;
const punchLife = 130;

function hex(velocity: number): string {
	return Math.round(Math.max(0, Math.min(1, velocity)) * 127).toString(16).toUpperCase().padStart(2, '0');
}

/** A color with an alpha, for CSS colors in #rgb, #rrggbb, #rrggbbaa or rgba() form. */
export function mixtapeAlpha(color: string, alpha: number): string {
	if (color.startsWith('#')) {
		let value = color.slice(1);
		if (value.length === 3 || value.length === 4) {
			value = value.split('').map(c => c + c).join('');
		}
		const base = value.length === 8 ? parseInt(value.slice(6, 8), 16) / 255 : 1;
		const r = parseInt(value.slice(0, 2), 16);
		const g = parseInt(value.slice(2, 4), 16);
		const b = parseInt(value.slice(4, 6), 16);
		return `rgba(${r}, ${g}, ${b}, ${(base * alpha).toFixed(3)})`;
	}
	const match = /rgba?\(([^)]+)\)/.exec(color);
	if (match) {
		const [r, g, b, a] = match[1].split(',').map(part => parseFloat(part));
		return `rgba(${r}, ${g}, ${b}, ${((isNaN(a) ? 1 : a) * alpha).toFixed(3)})`;
	}
	return color;
}

/**
 * The tracker: the editor turned into a music tracker. One row per day with line numbers for the day of the year,
 * notes in syntax colors, the current row highlighted like the current line, a minimap of the whole song, a level
 * meter in the gutter, the month pinned like sticky scroll, and big type when a milestone lands.
 */
export class MixtapeTracker extends Disposable {
	private readonly canvas: UnwrappedCanvas;
	private readonly cells: readonly (readonly (ICell | undefined)[])[];
	private readonly monthOf: readonly number[];
	private readonly monthTotals: readonly string[];
	private readonly monthNames: readonly string[];
	private layoutInfo: IMixtapeLayout | undefined;
	private colors: IUnwrappedColors | undefined;
	private minimapImage: HTMLCanvasElement | undefined;
	private readonly flashes = new Map<MixtapeChannel, { readonly row: number; readonly time: number; readonly velocity: number }>();
	private readonly meters = new Map<MixtapeChannel, number>();
	private particles: IParticle[] = [];
	private card: ITitleCard | undefined;
	private wipe: { readonly row: number; readonly start: number; readonly ink: number } | undefined;
	private strobe: { readonly time: number; readonly ink: number } | undefined;
	private jams: { readonly index: number; readonly note: string; readonly time: number }[] = [];
	private hintText: { readonly text: string; readonly time: number } | undefined;
	private beatTime = 0;
	private monthFlash: { readonly month: number; readonly time: number } | undefined;
	private bump = 0;
	private lastFrameTime = 0;

	constructor(parent: HTMLElement, private readonly score: IMixtapeScore, private readonly codeFont: string, private readonly uiFont: string) {
		super();
		this.canvas = this._register(new UnwrappedCanvas(parent, 'unwrapped-mixtape-canvas'));
		this.cells = score.rows.map(row => this.cellsFor(row));
		const months: number[] = [];
		const totals = new Map<number, { turns: number; saves: number; commits: number }>();
		for (const row of score.rows) {
			const month = row.day ? new Date(row.day.date).getMonth() : (months[months.length - 1] ?? 0);
			months.push(month);
			const total = totals.get(month) ?? { turns: 0, saves: 0, commits: 0 };
			if (row.day) {
				total.turns += row.day.turns;
				total.saves += row.day.saves;
				total.commits += row.day.commits;
			}
			totals.set(month, total);
		}
		this.monthOf = months;
		const n = formatUnwrappedNumber;
		this.monthNames = Array.from({ length: 12 }, (_, month) => new Date(score.year, month, 1).toLocaleDateString(undefined, { month: 'long' }));
		this.monthTotals = Array.from({ length: 12 }, (_, month) => {
			const total = totals.get(month);
			if (!total) {
				return '';
			}
			const turns = total.turns === 1 ? localize('unwrapped.mixtape.month.turn', "1 turn") : localize('unwrapped.mixtape.month.turns', "{0} turns", n(total.turns));
			const saves = total.saves === 1 ? localize('unwrapped.mixtape.month.save', "1 save") : localize('unwrapped.mixtape.month.saves', "{0} saves", n(total.saves));
			const commits = total.commits === 1 ? localize('unwrapped.mixtape.month.commit', "1 commit") : localize('unwrapped.mixtape.month.commits', "{0} commits", n(total.commits));
			return score.hasChat
				? localize('unwrapped.mixtape.month.chat', "{0}, {1}, {2}", turns, saves, commits)
				: localize('unwrapped.mixtape.month.editor', "{0}, {1}", saves, commits);
		});
	}

	get element(): HTMLCanvasElement {
		return this.canvas.element;
	}

	get layout(): IMixtapeLayout | undefined {
		return this.layoutInfo;
	}

	private cellsFor(row: IMixtapeRow): (ICell | undefined)[] {
		const cell = (note: number | undefined, instrument: string, velocity: number | undefined): ICell | undefined =>
			note === undefined || velocity === undefined ? undefined : { note: mixtapeNoteName(note), detail: `${instrument} ${hex(velocity)}` };
		const drum = row.drum;
		return [
			cell(row.lead?.note, '01', row.lead?.velocity),
			cell(row.hat?.note, '02', row.hat?.velocity),
			drum ? cell(drum.note, drum.kind === MixtapeDrum.Kick ? '03' : '04', drum.velocity) : undefined,
			cell(row.bass?.note, '05', row.bass?.velocity),
			row.chordChange ? { note: row.chord.name, detail: '' } : undefined,
		];
	}

	setColors(colors: IUnwrappedColors): void {
		this.colors = colors;
		this.minimapImage = undefined;
	}

	/** Lays the tracker out for the stage. `top` is where the channel headers start; `panel` keeps room on the right. */
	resize(width: number, height: number, top: number, panel: number): IMixtapeLayout {
		this.canvas.resize(width, height);
		const context = this.canvas.context;
		const compact = width - panel < 720;
		const rowHeight = Math.round(Math.max(20, Math.min(44, height / 27)));
		const fontSize = Math.round(rowHeight * 0.56);
		context.font = `${fontSize}px ${this.codeFont}`;
		const charWidth = context.measureText('0000000000').width / 10;
		const headerHeight = Math.round(rowHeight * 1.25);
		const minimapWidth = compact ? 44 : Math.round(Math.max(64, Math.min(120, width * 0.075)));
		// The still composition labels each milestone beside the minimap, so the rows leave room for them.
		const labelLane = panel > 0 ? Math.round(Math.min(130, (width - panel) * 0.16)) : 0;
		const rowsRight = width - panel - minimapWidth - (compact ? 8 : 16) - labelLane;
		const meterX = compact ? 10 : 16;
		const lineRight = meterX + 12 + charWidth * 3;
		const columns: IMixtapeColumn[] = [];
		let x = lineRight + charWidth * 1.4;
		const add = (kind: IMixtapeColumn['kind'], chars: number, gap: number) => {
			const columnWidth = chars * charWidth;
			if (x + columnWidth <= rowsRight) {
				columns.push({ kind, x, width: columnWidth });
				x += columnWidth + gap * charWidth;
				return true;
			}
			return false;
		};
		// Dates follow the display language, so the column fits the longest one.
		let dateWidth = charWidth * 6;
		for (const row of this.score.rows) {
			dateWidth = Math.max(dateWidth, context.measureText(row.date).width);
		}
		add('date', Math.ceil(dateWidth / charWidth), 2);
		// Channels in order of importance; once one doesn't fit, the rest are left out.
		const kinds: MixtapeChannel[] = compact ? ['lead', 'drums', 'hats'] : ['lead', 'hats', 'drums', 'bass'];
		let fits = true;
		for (const kind of kinds) {
			fits = fits && add(kind, 9, 2.5);
		}
		if (!compact && fits) {
			fits = add('chord', 5, 2);
			const remaining = Math.floor((rowsRight - x) / charWidth);
			if (fits && remaining >= 24) {
				add('comment', Math.min(40, remaining), 0);
			}
		}
		const rowsTop = top + headerHeight;
		const rowsBottom = height;
		const band = Math.round(rowsTop + rowHeight + (rowsBottom - rowsTop - rowHeight) * 0.38);
		this.layoutInfo = {
			width, height, top, headerHeight, rowsTop, rowsBottom, rowHeight, fontSize, charWidth, band, meterX, lineRight, columns, rowsRight,
			minimap: { x: width - panel - minimapWidth - (compact ? 4 : 8), y: top, width: minimapWidth, height: height - top - 8 },
			labels: panel > 0,
		};
		this.minimapImage = undefined;
		return this.layoutInfo;
	}

	/** The first row shown on a page, when rows step by pages instead of scrolling. */
	private pageStart(position: number): number {
		const layout = this.layoutInfo!;
		const perPage = Math.max(1, Math.floor((layout.rowsBottom - layout.rowsTop) / layout.rowHeight) - 2);
		const row = Math.max(0, Math.floor(position));
		return Math.max(0, Math.min(Math.floor(row / perPage) * perPage, this.score.end - perPage + 1));
	}

	/** The y of a row's top edge for a playhead position. */
	rowY(row: number, position: number, reduced: boolean): number {
		const layout = this.layoutInfo!;
		if (reduced) {
			return layout.rowsTop + layout.rowHeight * (1 + row - this.pageStart(position));
		}
		return layout.band + (row - Math.max(0, position)) * layout.rowHeight;
	}

	/** The row under a point on the rows, or undefined outside the song. */
	rowAt(y: number, position: number, reduced: boolean): number | undefined {
		const layout = this.layoutInfo;
		if (!layout || y < layout.rowsTop + layout.rowHeight) {
			return undefined;
		}
		const base = this.rowY(0, position, reduced);
		const row = Math.floor((y - base) / layout.rowHeight);
		return row >= 0 && row <= this.score.end ? row : undefined;
	}

	/** The row a point on the minimap stands for. */
	minimapRowAt(y: number): number {
		const layout = this.layoutInfo!;
		const { minimap } = layout;
		const t = (y - minimap.y) / minimap.height;
		return Math.max(0, Math.min(this.score.last, Math.floor(t * (this.score.end + 1))));
	}

	/** Lights the cells of a row that just played, throws their notes and bumps the meters. */
	trigger(row: number, time: number, reduced: boolean): void {
		const current = this.score.rows[row];
		const cells = this.cells[row];
		if (!current || !cells || current.breath) {
			return;
		}
		const velocities = [current.lead?.velocity, current.hat?.velocity, current.drum?.velocity, current.bass?.velocity, current.chordChange ? 0.8 : undefined];
		channels.forEach((channel, index) => {
			const velocity = velocities[index];
			if (velocity === undefined || !cells[index]) {
				return;
			}
			this.flashes.set(channel, { row, time, velocity });
			this.meters.set(channel, Math.max(this.meters.get(channel) ?? 0, velocity));
			if (!reduced && channel !== 'chord') {
				this.launch(channel, cells[index]!.note, time, velocity);
			}
		});
		if (row % 4 === 0) {
			this.beatTime = time;
		}
		if (!reduced && current.day && row > 0 && this.monthOf[row] !== this.monthOf[row - 1]) {
			this.monthFlash = { month: this.monthOf[row], time };
		}
		if (current.drum?.kind === MixtapeDrum.Kick && !reduced) {
			this.bump = Math.max(this.bump, 2.5 * current.drum.velocity);
		}
	}

	private launch(channel: MixtapeChannel, text: string, time: number, velocity: number): void {
		const layout = this.layoutInfo;
		const colors = this.colors;
		const column = layout?.columns.find(item => item.kind === channel);
		if (!layout || !colors || !column || colors.highContrast) {
			return;
		}
		if (this.particles.length >= maxParticles) {
			this.particles.shift();
		}
		this.particles.push({
			text, born: time,
			color: this.channelColor(channel),
			x: column.x,
			y: layout.band + layout.rowHeight / 2,
			vx: 0,
			vy: -(30 + 50 * velocity),
		});
	}

	/** A note you played: a cursor with its note on a flag, like a collaborator's cursor, rising off the current row. */
	jam(index: number, note: number, time: number): void {
		if (this.jams.length > 24) {
			this.jams.shift();
		}
		this.jams.push({ index, note: mixtapeNoteName(note), time });
		// Playing along answers the hint.
		this.hintText = undefined;
	}

	/** A quiet hint on the current row, like ghost text the editor suggests, that fades after a few seconds. */
	hint(text: string, time: number): void {
		this.hintText = { text, time };
	}

	/** Lands a milestone: big type sweeps across while the rows light up in its ink. */
	drop(milestone: IMixtapeMilestone, time: number, mode: MixtapeCardMode): void {
		const card = this.card;
		if (milestone.minor && card && time - card.start < card.hold) {
			// Right after another milestone: it joins that one as a line instead of sweeping it away.
			this.card = { ...card, extra: milestone.label, extraInk: milestone.ink, hold: Math.max(card.hold, time - card.start + 1300) };
			return;
		}
		this.card = {
			value: milestone.value, title: milestone.title, caption: milestone.caption, ink: milestone.ink, start: time,
			hold: milestone.id === 'last' ? 2600 : 1500, mode,
		};
		this.wipe = mode === 'sweep' ? { row: milestone.row, start: time, ink: milestone.ink } : undefined;
		if (mode === 'sweep') {
			this.bump = 12;
			this.strobe = { time, ink: milestone.ink };
		}
	}

	/** The count-in: the busiest hour, which sets the tempo. */
	intro(intro: IMixtapeIntro, time: number, mode: MixtapeCardMode): void {
		this.card = { value: intro.value, title: intro.title, caption: intro.caption, extra: intro.tempo, ink: 0, start: time, hold: this.score.countIn * this.score.rowSeconds * 1000, mode };
		this.wipe = undefined;
	}

	/** Clears flashes, particles and type, for a fresh start or a jump. */
	reset(): void {
		this.flashes.clear();
		this.meters.clear();
		this.particles = [];
		this.card = undefined;
		this.wipe = undefined;
		this.strobe = undefined;
		this.jams = [];
		this.hintText = undefined;
		this.monthFlash = undefined;
		this.bump = 0;
	}

	/** Clears effects that only make sense in motion, like a month arriving, so a still shows the settled state. */
	settle(): void {
		this.monthFlash = undefined;
		this.strobe = undefined;
	}

	/** Whether notes you played are still on screen. */
	get jamming(): boolean {
		return this.jams.length > 0;
	}

	/** Whether anything is still moving on its own. */
	get busy(): boolean {
		return this.particles.length > 0 || this.jams.length > 0 || !!this.hintText || !!this.card || !!this.wipe || !!this.strobe || !!this.monthFlash || this.bump > 0.05 || [...this.meters.values()].some(value => value > 0.01);
	}

	private channelColor(channel: MixtapeChannel): string {
		const syntax = this.colors!.syntax;
		switch (channel) {
			case 'lead': return syntax.function;
			case 'hats': return syntax.string;
			case 'drums': return syntax.keyword;
			case 'bass': return syntax.type;
			case 'chord': return syntax.variable;
		}
	}

	draw(frame: IMixtapeFrame): void {
		const layout = this.layoutInfo;
		const colors = this.colors;
		if (!layout || !colors) {
			return;
		}
		const context = this.canvas.context;
		const delta = this.lastFrameTime ? Math.min(64, Math.max(0, frame.time - this.lastFrameTime)) : 16;
		this.lastFrameTime = frame.time;
		context.clearRect(0, 0, layout.width, layout.height);
		context.fillStyle = colors.background;
		context.fillRect(0, 0, layout.width, layout.height);
		const shake = frame.reduced ? 0 : this.bump;
		this.bump = Math.max(0, this.bump - delta * 0.03);
		context.save();
		context.translate(0, Math.round(shake));
		this.drawRows(frame, layout, colors);
		context.restore();
		this.drawChannelHeaders(frame, layout, colors, delta);
		this.drawSticky(frame, layout, colors);
		this.drawMeter(frame, layout, colors);
		this.drawMinimap(frame, layout, colors);
		if (!frame.reduced && !colors.highContrast) {
			this.drawParticles(frame, layout, colors);
		} else {
			this.particles = [];
		}
		if (frame.ready) {
			this.drawReady(frame, layout, colors);
		}
		this.drawBreath(frame, layout, colors);
		this.drawCard(frame, layout, colors);
		this.drawHint(frame, layout, colors);
		this.drawJams(frame, layout, colors);
		if (frame.position < 0 && frame.playing && !frame.reduced) {
			this.drawCount(frame, layout, colors);
		}
	}

	private drawRows(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		const context = this.canvas.context;
		const { rowHeight, rowsTop, rowsBottom, band, charWidth } = layout;
		const position = frame.position;
		const current = Math.max(0, Math.floor(position));
		const top = rowsTop + rowHeight;
		context.save();
		context.beginPath();
		context.rect(0, top, layout.rowsRight + 4, rowsBottom - top);
		context.clip();

		// The current line: fixed while the rows scroll through it, or on the playhead's row when rows step by pages.
		const bandY = frame.reduced ? this.rowY(current, position, true) : band;
		const beat = frame.playing && !frame.reduced ? Math.max(0, 1 - (frame.time - this.beatTime) / 180) : 0;
		// High contrast themes outline the current line instead of filling it, the way the editor does.
		if (colors.highContrast) {
			context.strokeStyle = colors.border;
			context.lineWidth = 2;
			context.strokeRect(1, bandY + 1, layout.rowsRight + 2, rowHeight - 2);
		} else {
			context.fillStyle = colors.selection;
			context.fillRect(0, bandY, layout.rowsRight + 4, rowHeight);
			if (beat > 0) {
				context.fillStyle = mixtapeAlpha(colors.accent, 0.18 * beat);
				context.fillRect(0, bandY, layout.rowsRight + 4, rowHeight);
			}
		}
		context.fillStyle = colors.highContrast ? colors.border : colors.accent;
		context.fillRect(0, bandY, 3, rowHeight);

		// The milestone wipe: a selection of the milestone's ink spreading out row by row.
		if (this.wipe && !frame.reduced) {
			const elapsed = frame.time - this.wipe.start;
			const ink = colors.inks[this.wipe.ink % colors.inks.length];
			let alive = false;
			for (let offset = -14; offset <= 22; offset++) {
				const local = elapsed - Math.abs(offset) * 22;
				if (local < 0 || local > 520) {
					alive ||= local < 0;
					continue;
				}
				alive = true;
				const strength = local < 90 ? local / 90 : 1 - (local - 90) / 430;
				const y = band + offset * rowHeight;
				context.fillStyle = mixtapeAlpha(ink, (colors.highContrast ? 0.6 : 0.34) * strength);
				const reach = (layout.rowsRight + 4) * Math.min(1, local / 160);
				context.fillRect(0, y, reach, rowHeight);
			}
			if (!alive) {
				this.wipe = undefined;
			}
		}

		const first = Math.max(0, Math.floor(position - (band - top) / rowHeight) - 1);
		const startRow = frame.reduced ? this.pageStart(position) : first;
		this.drawWatermarks(frame, layout, colors, startRow);
		const fontSize = layout.fontSize;
		context.textBaseline = 'middle';
		context.font = `${fontSize}px ${this.codeFont}`;
		const streak = this.score.streak;
		for (let row = startRow; row <= this.score.end; row++) {
			const y = this.rowY(row, position, frame.reduced);
			if (y > rowsBottom) {
				break;
			}
			if (y + rowHeight < top) {
				continue;
			}
			const data = this.score.rows[row];
			const mid = y + rowHeight / 2 + 1;
			const isCurrent = row === current;
			const isHover = row === frame.hover;
			if (isHover && !isCurrent) {
				context.fillStyle = mixtapeAlpha(colors.foreground, colors.highContrast ? 0 : 0.07);
				context.fillRect(0, y, layout.rowsRight + 4, rowHeight);
				if (colors.highContrast) {
					context.strokeStyle = colors.focus;
					context.strokeRect(0.5, y + 0.5, layout.rowsRight + 3, rowHeight - 1);
				}
			}
			// Gutter: the streak as a range, commit days like source control decorations, then the day of the year.
			if (streak && row >= streak.start && row <= streak.end) {
				context.fillStyle = colors.inks[2];
				context.fillRect(layout.lineRight + charWidth * 0.45, y, 3, rowHeight);
			} else if (data.day?.commits) {
				context.fillStyle = colors.inserted;
				context.fillRect(layout.lineRight + charWidth * 0.45, y + 3, 3, rowHeight - 6);
			}
			context.textAlign = 'right';
			context.fillStyle = isCurrent ? colors.foreground : colors.lineNumber;
			if (data.day) {
				context.fillText(String(row + 1), layout.lineRight, mid);
			}
			context.textAlign = 'left';
			for (const column of layout.columns) {
				if (column.kind === 'date') {
					context.fillStyle = isCurrent ? colors.foreground : colors.muted;
					context.fillText(data.date || (row === this.score.end ? localize('unwrapped.mixtape.endRow', "End") : ''), column.x, mid);
					continue;
				}
				if (column.kind === 'comment') {
					const milestone = data.milestone;
					if (milestone) {
						const ink = colors.inks[milestone.ink % colors.inks.length];
						context.fillStyle = ink;
						context.font = `600 ${fontSize}px ${this.uiFont}`;
						context.fillText(milestone.label, column.x, mid);
						context.font = `${fontSize}px ${this.codeFont}`;
					} else if (data.comment) {
						context.fillStyle = colors.syntax.comment;
						context.fillText(`// ${data.comment}`, column.x, mid);
					}
					continue;
				}
				const index = channels.indexOf(column.kind);
				const cell = this.cells[row][index];
				const flash = this.flashes.get(column.kind);
				let punched = false;
				if (flash && flash.row === row && cell) {
					const elapsed = frame.time - flash.time;
					const age = elapsed / flashLife;
					if (age < 1 || frame.reduced) {
						const color = this.channelColor(column.kind);
						// A note that just played lights up like a find match, then settles into a tint.
						punched = !frame.reduced && elapsed < punchLife && !colors.highContrast;
						if (colors.highContrast) {
							context.strokeStyle = color;
							context.lineWidth = 2;
							context.strokeRect(column.x - 4, y + 2, column.width + 8, rowHeight - 4);
						} else {
							context.fillStyle = punched ? color : mixtapeAlpha(color, 0.34 * (frame.reduced ? 1 : 1 - age));
							context.fillRect(column.x - 4, y + 2, column.width + 8, rowHeight - 4);
						}
					}
				}
				if (!cell) {
					context.fillStyle = colors.ghost;
					context.fillText(column.kind === 'chord' ? '' : '--- .. ..', column.x, mid);
					continue;
				}
				context.fillStyle = punched ? colors.background : data.breath ? colors.ghost : this.channelColor(column.kind);
				context.fillText(cell.note, column.x, mid);
				if (cell.detail) {
					context.fillStyle = punched ? colors.background : data.breath ? colors.ghost : colors.syntax.number;
					context.fillText(cell.detail, column.x + charWidth * 4, mid);
				}
			}
			// Month boundaries, like the start of a block of code.
			if (data.day && row > 0 && this.monthOf[row] !== this.monthOf[row - 1]) {
				context.fillStyle = mixtapeAlpha(colors.foreground, colors.highContrast ? 1 : 0.16);
				context.fillRect(layout.lineRight + charWidth, y, layout.rowsRight - layout.lineRight - charWidth, 1);
			}
		}
		// Focus: a ring on the current row when the tracker has keyboard focus.
		if (frame.focused) {
			context.strokeStyle = colors.focus;
			context.lineWidth = 2;
			context.strokeRect(1, bandY + 1, layout.rowsRight + 2, rowHeight - 2);
		}
		context.restore();
	}

	/** Each month's name, big and faint behind its rows, scrolling with them like a section of code. */
	private drawWatermarks(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors, startRow: number): void {
		if (colors.highContrast) {
			return;
		}
		const context = this.canvas.context;
		const size = Math.round(Math.min(layout.rowHeight * 4.2, layout.rowsRight * 0.14));
		const right = layout.rowsRight - layout.charWidth;
		context.save();
		context.font = `800 ${size}px ${this.uiFont}`;
		context.textAlign = 'right';
		context.textBaseline = 'top';
		context.fillStyle = mixtapeAlpha(colors.foreground, colors.kind === 'light' ? 0.07 : 0.06);
		let month = this.monthOf[Math.max(0, startRow)];
		let row = Math.max(0, startRow);
		while (row > 0 && this.monthOf[row - 1] === month) {
			row--;
		}
		for (; row <= this.score.last; row++) {
			if (row > 0 && this.monthOf[row] === this.monthOf[row - 1]) {
				continue;
			}
			const y = this.rowY(row, frame.position, frame.reduced) + layout.rowHeight * 0.5;
			if (y > layout.rowsBottom) {
				break;
			}
			month = this.monthOf[row];
			context.fillText(this.monthNames[month].toLocaleUpperCase(), right, y);
		}
		context.restore();
	}

	private drawChannelHeaders(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors, delta: number): void {
		const context = this.canvas.context;
		const y = layout.top;
		context.fillStyle = colors.background;
		context.fillRect(0, y, layout.rowsRight + 4, layout.headerHeight);
		context.fillStyle = colors.highContrast ? colors.border : mixtapeAlpha(colors.foreground, 0.14);
		context.fillRect(0, y + layout.headerHeight - 1, layout.rowsRight + 4, 1);
		// Each channel's meter: a bar under its name that jumps with every note and falls back. Reduced motion keeps
		// them still.
		for (const column of layout.columns) {
			if (column.kind === 'date' || column.kind === 'comment' || frame.reduced) {
				continue;
			}
			const value = this.meters.get(column.kind) ?? 0;
			if (value > 0.005) {
				context.fillStyle = this.channelColor(column.kind);
				context.fillRect(column.x, y + layout.headerHeight - 4, column.width * value, 3);
			}
		}
		// Every meter falls, shown or not (small stages drop columns), so nothing keeps the frames running.
		const decay = Math.pow(0.0035, delta / 1000);
		for (const [channel, value] of this.meters) {
			this.meters.set(channel, value * decay);
		}
	}

	private drawSticky(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		// The month the playhead is in, pinned at the top like sticky scroll. A new month slides in on its chord change,
		// lit in its ink, and settles.
		const context = this.canvas.context;
		const { rowHeight, rowsTop } = layout;
		const top = rowsTop;
		const row = Math.max(0, Math.min(this.score.end, Math.floor(frame.position)));
		const month = this.monthOf[row];
		const since = this.monthFlash && this.monthFlash.month === month && !frame.reduced ? frame.time - this.monthFlash.time : Number.POSITIVE_INFINITY;
		if (this.monthFlash && frame.time - this.monthFlash.time > 700) {
			this.monthFlash = undefined;
		}
		const flash = Math.max(0, 1 - since / 650);
		const slide = since < 260 ? 1 - unwrappedEase.out(since / 260) : 0;
		const ink = colors.inks[month % colors.inks.length];
		context.save();
		context.beginPath();
		context.rect(0, top, layout.rowsRight + 4, rowHeight);
		context.clip();
		context.fillStyle = colors.background;
		context.fillRect(0, top, layout.rowsRight + 4, rowHeight);
		if (flash > 0) {
			context.fillStyle = colors.highContrast ? ink : mixtapeAlpha(ink, 0.32 * flash);
			context.fillRect(0, top, (layout.rowsRight + 4) * Math.min(1, (1 - flash) * 4 + 0.25), rowHeight);
		}
		const x = layout.lineRight + layout.charWidth * 1.4;
		context.textBaseline = 'middle';
		context.textAlign = 'left';
		const drawMonth = (value: number, y: number, lit: boolean) => {
			context.font = `${lit ? 700 : 600} ${layout.fontSize}px ${this.uiFont}`;
			context.fillStyle = lit ? (colors.highContrast ? colors.background : ink) : colors.foreground;
			const name = this.monthNames[value];
			context.fillText(name, x, y + rowHeight / 2 + 1);
			const nameWidth = context.measureText(name).width;
			context.font = `${layout.fontSize}px ${this.codeFont}`;
			context.fillStyle = lit && colors.highContrast ? colors.background : colors.syntax.comment;
			context.fillText(`// ${this.monthTotals[value]}`, x + nameWidth + layout.charWidth * 1.5, y + rowHeight / 2 + 1);
		};
		if (slide > 0 && row > 0) {
			drawMonth(this.monthOf[row - 1] === month ? (month + 11) % 12 : this.monthOf[row - 1], top - (1 - slide) * rowHeight, false);
		}
		drawMonth(month, top + slide * rowHeight, flash > 0.2);
		context.restore();
		context.fillStyle = colors.highContrast ? colors.border : mixtapeAlpha(colors.foreground, 0.1);
		context.fillRect(0, top + rowHeight - 1, layout.rowsRight + 4, 1);
	}

	private drawMeter(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		// The gutter's level meter: segments from the bottom, green, then gold, then red at the very top.
		const context = this.canvas.context;
		const top = layout.rowsTop + layout.rowHeight + 4;
		const bottom = layout.rowsBottom - 8;
		const segment = 6;
		const count = Math.floor((bottom - top) / segment);
		const lit = Math.round(count * Math.min(1, frame.level));
		for (let i = 0; i < count; i++) {
			const y = bottom - (i + 1) * segment;
			const share = i / count;
			const on = i < lit;
			const color = share > 0.88 ? colors.inks[5] : share > 0.68 ? colors.inks[4] : colors.inks[2];
			context.fillStyle = on ? color : mixtapeAlpha(colors.foreground, colors.highContrast ? 0 : 0.06);
			context.fillRect(layout.meterX, y, 6, segment - 2);
			if (colors.highContrast && !on) {
				context.strokeStyle = colors.border;
				context.lineWidth = 1;
				context.strokeRect(layout.meterX + 0.5, y + 0.5, 5, segment - 3);
			}
		}
	}

	private renderMinimap(layout: IMixtapeLayout, colors: IUnwrappedColors): HTMLCanvasElement {
		// The whole song in small, drawn the way the minimap draws code: a block per cell in its syntax color.
		const { minimap } = layout;
		const ratio = this.canvas.ratio;
		const image = this.canvas.element.ownerDocument.createElement('canvas');
		image.width = Math.round(minimap.width * ratio);
		image.height = Math.round(minimap.height * ratio);
		const context = image.getContext('2d')!;
		context.scale(ratio, ratio);
		const rows = this.score.end + 1;
		const rowHeight = minimap.height / rows;
		const unit = minimap.width / 34;
		const spans: [number, number, MixtapeChannel][] = [[2, 6, 'lead'], [9, 6, 'hats'], [16, 6, 'drums'], [23, 6, 'bass'], [30, 3, 'chord']];
		for (let row = 0; row < rows; row++) {
			const y = row * rowHeight;
			const height = Math.max(1, rowHeight * 0.8);
			const data = this.score.rows[row];
			const cells = this.cells[row];
			spans.forEach(([start, length, channel], index) => {
				if (cells[index]) {
					const velocity = [data.lead?.velocity, data.hat?.velocity, data.drum?.velocity, data.bass?.velocity, 1][index] ?? 1;
					context.fillStyle = mixtapeAlpha(this.channelColor(channel), colors.highContrast ? 1 : 0.45 + 0.55 * velocity);
					context.fillRect(start * unit, y, length * unit * (index === 0 ? 0.4 + 0.6 * data.level : 1), height);
				}
			});
		}
		return image;
	}

	private drawMinimap(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		const context = this.canvas.context;
		const { minimap } = layout;
		if (!this.minimapImage) {
			this.minimapImage = this.renderMinimap(layout, colors);
		}
		context.fillStyle = colors.background;
		context.fillRect(minimap.x, minimap.y, minimap.width, minimap.height);
		context.drawImage(this.minimapImage, minimap.x, minimap.y, minimap.width, minimap.height);
		const rows = this.score.end + 1;
		const scale = minimap.height / rows;
		// The visible rows, as the minimap's slider.
		const visible = (layout.rowsBottom - layout.rowsTop) / layout.rowHeight;
		const first = frame.reduced ? this.pageStart(frame.position) : Math.max(0, frame.position) - (layout.band - layout.rowsTop) / layout.rowHeight;
		const sliderY = minimap.y + Math.max(0, first) * scale;
		const sliderHeight = Math.max(8, visible * scale);
		if (colors.highContrast) {
			context.strokeStyle = colors.border;
			context.lineWidth = 1;
			context.strokeRect(minimap.x + 0.5, sliderY + 0.5, minimap.width - 1, sliderHeight - 1);
		} else {
			context.fillStyle = mixtapeAlpha(colors.foreground, 0.1);
			context.fillRect(minimap.x, sliderY, minimap.width, sliderHeight);
		}
		// The playhead.
		const playheadY = minimap.y + Math.max(0, frame.position) * scale;
		context.fillStyle = colors.highContrast ? colors.foreground : colors.accent;
		context.fillRect(minimap.x - 4, playheadY - 1, minimap.width + 8, 3);
		// Milestones, marked like the overview ruler marks search results.
		context.textBaseline = 'middle';
		context.textAlign = 'right';
		context.font = `600 ${Math.max(11, layout.fontSize - 3)}px ${this.uiFont}`;
		let lastLabelY = -Infinity;
		for (const milestone of this.score.milestones) {
			const y = minimap.y + (milestone.row + 0.5) * scale;
			const ink = colors.inks[milestone.ink % colors.inks.length];
			context.fillStyle = ink;
			context.fillRect(minimap.x + minimap.width - 6, y - 2, 6, 5);
			if (layout.labels && y - lastLabelY > 16) {
				context.fillRect(minimap.x - 10, y - 0.5, 8, 1);
				context.fillText(milestone.short, minimap.x - 14, y);
				lastLabelY = y;
			}
		}
		if (colors.highContrast) {
			context.strokeStyle = colors.border;
			context.lineWidth = 1;
			context.strokeRect(minimap.x + 0.5, minimap.y + 0.5, minimap.width - 1, minimap.height - 1);
		}
	}

	private drawParticles(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		const context = this.canvas.context;
		context.textBaseline = 'middle';
		context.textAlign = 'left';
		const alive: IParticle[] = [];
		for (const particle of this.particles) {
			const age = Math.max(0, (frame.time - particle.born) / particleLife);
			if (age >= 1) {
				continue;
			}
			alive.push(particle);
			// The note pops out of its cell: it grows and lifts away as it fades.
			const t = age * particleLife / 1000;
			const grow = 1 + unwrappedEase.out(age) * 1.6;
			const y = particle.y + particle.vy * t;
			context.font = `700 ${Math.round(layout.fontSize * grow)}px ${this.codeFont}`;
			context.globalAlpha = 0.75 * Math.pow(1 - age, 1.6);
			context.fillStyle = particle.color;
			context.fillText(particle.text, particle.x - layout.fontSize * 0.3 * (grow - 1), y);
		}
		context.globalAlpha = 1;
		this.particles = alive;
	}

	/** Before the first Play, the rows rest dimmed under the song's title and its Play button. */
	private drawReady(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		const context = this.canvas.context;
		const exit = unwrappedEase.inOut(Math.min(1, frame.readyExit));
		const top = layout.rowsTop + layout.rowHeight;
		context.fillStyle = mixtapeAlpha(colors.background, (colors.highContrast ? 1 : 0.9) * (1 - exit));
		context.fillRect(0, top, layout.rowsRight + 4, layout.rowsBottom - top);
	}

	private drawHint(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		const hint = this.hintText;
		if (!hint || this.card) {
			return;
		}
		const age = Math.max(0, frame.time - hint.time);
		const life = 4200;
		// The breath before a drop is for the drop: the hint bows out.
		if (age > life || this.score.rows[Math.floor(frame.position)]?.breath) {
			this.hintText = undefined;
			return;
		}
		const context = this.canvas.context;
		const last = layout.columns[layout.columns.length - 1];
		const comment = layout.columns.find(column => column.kind === 'comment');
		const x = comment ? comment.x : last ? last.x + last.width + layout.charWidth * 2 : layout.lineRight + layout.charWidth * 2;
		if (x >= layout.rowsRight - layout.charWidth * 4) {
			return;
		}
		const y = frame.reduced ? this.rowY(Math.max(0, Math.floor(frame.position)), frame.position, true) : layout.band;
		const fade = colors.highContrast || frame.reduced ? 1 : Math.min(1, age / 250, (life - age) / 500);
		context.save();
		context.beginPath();
		context.rect(0, layout.rowsTop, layout.rowsRight, layout.rowsBottom - layout.rowsTop);
		context.clip();
		context.globalAlpha = fade;
		context.fillStyle = colors.highContrast ? colors.background : colors.selection;
		context.fillRect(x - layout.charWidth, y + 2, layout.rowsRight - x + layout.charWidth, layout.rowHeight - 4);
		context.font = `italic ${layout.fontSize}px ${this.codeFont}`;
		context.textBaseline = 'middle';
		context.textAlign = 'left';
		context.fillStyle = colors.ghost;
		context.fillText(hint.text, x, y + layout.rowHeight / 2 + 1);
		context.restore();
	}

	private drawJams(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		if (!this.jams.length) {
			return;
		}
		const context = this.canvas.context;
		const life = frame.reduced ? 700 : 1400;
		const lead = layout.columns.find(column => column.kind === 'lead');
		const left = lead?.x ?? layout.lineRight + layout.charWidth * 8;
		const span = Math.max(layout.charWidth * 24, (layout.rowsRight - left) * 0.6);
		const fontSize = Math.max(11, layout.fontSize - 3);
		context.save();
		context.font = `600 ${fontSize}px ${this.codeFont}`;
		context.textBaseline = 'middle';
		context.textAlign = 'left';
		this.jams = this.jams.filter(jam => {
			const age = Math.max(0, (frame.time - jam.time) / life);
			if (age >= 1) {
				return false;
			}
			const ink = colors.inks[jam.index % colors.inks.length];
			const rise = frame.reduced ? 0 : unwrappedEase.out(age) * layout.rowHeight * 4;
			const x = left + (jam.index / 7) * span;
			const y = layout.band - rise;
			context.globalAlpha = colors.highContrast || frame.reduced ? 1 : Math.min(1, (1 - age) * 2.2);
			// The caret, then the name flag above it, like another person's cursor in a shared editor.
			context.fillStyle = ink;
			context.fillRect(x, y, 2, layout.rowHeight);
			const width = context.measureText(jam.note).width + 12;
			const flagHeight = fontSize + 8;
			context.fillRect(x, y - flagHeight, width, flagHeight);
			context.fillStyle = colors.background;
			context.fillText(jam.note, x + 6, y - flagHeight / 2 + 1);
			return true;
		});
		context.restore();
	}

	/** The breath before a drop goes dark, and the drop itself lands with a flash of its ink. */
	private drawBreath(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		if (frame.reduced || colors.highContrast) {
			this.strobe = undefined;
			return;
		}
		const context = this.canvas.context;
		const top = layout.rowsTop;
		const row = Math.floor(frame.position);
		const current = this.score.rows[row];
		if (frame.playing && current?.breath) {
			let start = row;
			while (this.score.rows[start - 1]?.breath) {
				start--;
			}
			const dark = Math.min(1, (frame.position - start) * 3);
			context.fillStyle = mixtapeAlpha(colors.background, 0.82 * dark);
			context.fillRect(0, top, layout.rowsRight + 4, layout.rowsBottom - top);
		}
		const strobe = this.strobe;
		if (strobe) {
			const age = Math.max(0, (frame.time - strobe.time) / 220);
			if (age >= 1) {
				this.strobe = undefined;
			} else {
				context.fillStyle = mixtapeAlpha(colors.inks[strobe.ink % colors.inks.length], (colors.kind === 'light' ? 0.3 : 0.4) * (1 - age));
				context.fillRect(0, top, layout.rowsRight + 4, layout.rowsBottom - top);
			}
		}
	}

	private drawCount(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		// One, two, three, four: big beat numbers like line numbers counting in.
		const context = this.canvas.context;
		const rowsIn = frame.position + this.score.countIn;
		const beat = Math.floor(rowsIn / 4);
		const local = (rowsIn - beat * 4) / 4;
		if (beat < 0 || beat > 3) {
			return;
		}
		const top = layout.rowsTop + layout.rowHeight;
		const size = Math.round(Math.min((layout.rowsBottom - top) * 0.62, layout.rowsRight * 0.3, 380));
		const scale = 1.25 - 0.25 * unwrappedEase.out(Math.min(1, local * 3));
		context.save();
		context.textBaseline = 'middle';
		context.textAlign = 'center';
		context.font = `700 ${Math.round(size * scale)}px ${this.codeFont}`;
		context.globalAlpha = colors.highContrast ? 1 : 1 - local * 0.6;
		context.fillStyle = colors.inks[(beat + 1) % colors.inks.length];
		context.fillText(String(beat + 1), layout.rowsRight - size * 0.5, top + (layout.rowsBottom - top) * 0.5);
		context.restore();
	}

	private drawCard(frame: IMixtapeFrame, layout: IMixtapeLayout, colors: IUnwrappedColors): void {
		const card = this.card;
		if (!card) {
			return;
		}
		const moving = card.mode === 'sweep' && !frame.reduced;
		const elapsed = Math.max(0, frame.time - card.start);
		const exitStart = card.hold;
		const exitLength = moving ? 280 : 0;
		if (card.mode !== 'pinned' && elapsed > exitStart + exitLength) {
			this.card = undefined;
			return;
		}
		const context = this.canvas.context;
		const top = layout.rowsTop + layout.rowHeight;
		const height = layout.rowsBottom - top;
		const left = layout.lineRight + layout.charWidth * 1.4;
		const width = layout.rowsRight - left;
		const enter = moving ? Math.min(1, elapsed / 260) : 1;
		const exit = moving ? Math.max(0, (elapsed - exitStart) / exitLength) : 0;
		const ink = colors.inks[card.ink % colors.inks.length];
		context.save();
		context.fillStyle = mixtapeAlpha(colors.background, colors.highContrast ? 1 : 0.9 * Math.min(1, enter * 1.5) * (1 - exit));
		context.fillRect(0, top, layout.rowsRight + 4, height);
		// The milestone's ink runs along the bottom of the type like a selection.
		if (!colors.highContrast) {
			const reach = (layout.rowsRight + 4) * (moving ? unwrappedEase.out(Math.min(1, elapsed / 420)) : 1);
			context.fillStyle = mixtapeAlpha(colors.inks[card.ink % colors.inks.length], (colors.kind === 'light' ? 0.07 : 0.09) * (1 - exit));
			context.fillRect(0, top, reach, height);
		}
		context.fillStyle = colors.inks[card.ink % colors.inks.length];
		context.globalAlpha = 1 - exit;
		context.fillRect(0, top, 6, height);
		context.globalAlpha = 1;
		if (colors.highContrast) {
			context.globalAlpha = 1 - exit;
		}
		// The count-in shares the stage with the beat numbers on the right, so its value stays on the left half.
		const valueSize = Math.round(card.extra && card.extraInk === undefined ? Math.min(height * 0.4, width * 0.17, 220) : Math.min(height * 0.46, width * 0.25, 300));
		context.font = `700 ${valueSize}px ${this.codeFont}`;
		const valueWidth = context.measureText(card.value).width;
		const fit = Math.min(1, (width - 16) / valueWidth);
		const size = Math.round(valueSize * fit);
		context.font = `700 ${size}px ${this.codeFont}`;
		const titleSize = Math.round(Math.max(18, Math.min(size * 0.3, 54)));
		const captionSize = Math.round(Math.max(13, titleSize * 0.46));
		const blockHeight = size * 0.86 + titleSize * 1.5 + captionSize * (card.extra ? 3.2 : 1.8);
		let y = top + Math.max(12, (height - blockHeight) * 0.42);
		const slide = (1 - unwrappedEase.spring(enter)) * width * 0.5 - unwrappedEase.inOut(exit) * width * 0.7;
		context.textBaseline = 'alphabetic';
		context.textAlign = 'left';
		// The value, a character at a time, each landing a moment after the one before it.
		let x = left;
		y += size * 0.86;
		context.fillStyle = ink;
		for (let i = 0; i < card.value.length; i++) {
			const character = card.value[i];
			const local = moving ? Math.max(0, Math.min(1, (elapsed - i * 35) / 240)) : 1;
			const offset = (1 - unwrappedEase.spring(local)) * size * 0.5;
			context.globalAlpha = (colors.highContrast ? 1 : Math.min(1, local * 2)) * (1 - exit);
			context.fillText(character, x + slide, y + offset);
			x += context.measureText(character).width;
		}
		context.globalAlpha = 1 - exit;
		const textLeft = left + slide * 0.7;
		y += titleSize * 1.4;
		context.font = `600 ${titleSize}px ${this.uiFont}`;
		context.fillStyle = colors.foreground;
		context.fillText(card.title, textLeft, y);
		y += captionSize * 1.7;
		context.font = `${captionSize}px ${this.uiFont}`;
		context.fillStyle = colors.muted;
		context.fillText(card.caption, textLeft, y);
		if (card.extra) {
			y += captionSize * 1.6;
			context.fillStyle = card.extraInk !== undefined ? colors.inks[card.extraInk % colors.inks.length] : ink;
			context.font = `600 ${Math.round(captionSize * 1.15)}px ${this.uiFont}`;
			context.fillText(card.extra, textLeft, y);
		}
		context.restore();
	}
}
