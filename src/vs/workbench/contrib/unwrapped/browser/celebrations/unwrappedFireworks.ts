/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedFireworks.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IUnwrappedColors, IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor, UnwrappedCanvas, UnwrappedLoop, unwrappedRandom } from './unwrappedCelebration.js';
import { fireworksPoster } from './unwrappedFireworksPoster.js';
import { fireworksCode, fireworksLanguages, fireworksPalette, fireworksShow, IFireworksBeat, IFireworksLanguage, IFireworksPalette, IFireworksRocket } from './unwrappedFireworksShow.js';
import { FireworksSky, IFireworksFormation, IFireworksGlyph, IFireworksLanding, IFireworksPoint, IFireworksRun, IFireworksWord } from './unwrappedFireworksSky.js';

/** The beat each named moment shows, settled. */
const momentBeats: Readonly<Record<string, string>> = { year: 'opener', turns: 'year', streak: 'streak', languages: 'languages', verdict: 'verdict', finale: 'finale' };

interface IRocketPlan {
	readonly landings: IFireworksLanding[];
	readonly glitter: number[];
	/** Landing sparks that show a character; blank ones only select their cell. */
	visible?: number;
}

interface ICopyLayout {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly titleSize: number;
}

interface IBoardItem {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	readonly labelTop: number;
}

interface IBoardLayout {
	readonly left: number;
	readonly top: number;
	readonly titleSize: number;
	readonly items: readonly IBoardItem[];
	readonly shareTop: number;
}

/** One part of a value: numerals, which form from sparks, or a unit or word, which is crisp text. */
interface IValuePart {
	readonly text: string;
	readonly numeral: boolean;
	readonly x: number;
	readonly width: number;
	readonly size: number;
}

interface IValueLayout {
	readonly parts: readonly IValuePart[];
	readonly width: number;
	readonly height: number;
	readonly ascent: number;
	/** No numerals at all, like a language's name. */
	readonly words: boolean;
	/** Numerals too small to carry code: crisp text, without the space a formation adds between digits. */
	readonly crisp: boolean;
}

interface ILayout {
	readonly formations: readonly IFireworksFormation[];
	readonly words?: readonly IFireworksWord[];
	readonly copy?: ICopyLayout;
	readonly board?: IBoardLayout;
}

/** A beat on stage: the spark groups of its numbers, its scheduled launches, and when its words show. */
interface IRun {
	readonly beat: IFireworksBeat;
	readonly index: number;
	readonly start: number;
	readonly layout: ILayout;
	readonly groups: readonly number[];
	readonly events: { readonly at: number; readonly run: () => void }[];
	readonly textAt: number;
	readonly settleAt: number;
	nextAt: number;
	typed: number;
	readonly announce: boolean;
	announced: boolean;
	boardShown: boolean;
}

/** Picks `count` items spread evenly across `items`, or all of them. */
function spread<T>(items: readonly T[], count: number): readonly T[] {
	if (count >= items.length) {
		return items;
	}
	const picked: T[] = [];
	for (let i = 0; i < count; i++) {
		picked.push(items[Math.floor((i + 0.5) * items.length / count)]);
	}
	return picked;
}

function centerOf(formation: IFireworksFormation): IFireworksPoint {
	return { x: (formation.left + formation.right) / 2, y: (formation.top + formation.bottom) / 2 };
}

/** The most glitter one shell drops, so a huge count never floods the sky. */
const maxGlitter = 1400;

/** Numerals shorter than this, in pixels, are crisp text: too small to carry a texture of code. */
const crispBelow = 120;
/** Seconds from blasting a number apart until it has landed again, so the show waits for it. */
const landAgain = 1.8;

/** The most characters the launch line keeps, like a short line of code. */
const maxTyped = 24;

/**
 * Fireworks: the editor becomes a night sky. Every number of the year goes up from the editor's caret, trailing ghost
 * text, and bursts into characters of code in the person's top language that land as lines of code shaped like the number.
 */
class UnwrappedFireworks extends Disposable implements IUnwrappedExperience {
	readonly moments: readonly string[] = ['launch', 'year', 'turns', 'streak', 'languages', 'verdict', 'finale'];
	get help(): readonly string[] {
		return [
			localize('unwrapped.fireworks.help.idea', "Every number from your year goes up as a firework and bursts into characters of code that land as the number. Sparks count real things: one for every chat turn, one for every day, and a pop for every day you committed."),
			localize('unwrapped.fireworks.help.launch', "Press Space or Enter, or click the sky, to launch your own firework in the colors of your languages."),
			localize('unwrapped.fireworks.help.type', "Type anything: every key goes up as a firework of itself, and Enter sends the whole line up to land in the sky as code. Backspace erases."),
			localize('unwrapped.fireworks.help.move', "Press Right Arrow or Left Arrow for the next or previous firework, Home to start over, and End to go to the finale."),
			// With reduced motion nothing scatters, so the keys that scatter aren't offered.
			...(this.reduced ? [] : [localize('unwrapped.fireworks.help.scatter', "Move the pointer through a number to scatter it, or click it to blow it apart. Press Up Arrow or Down Arrow to scatter every number. They always land again.")]),
			localize('unwrapped.fireworks.help.finale', "On the finale, press Tab to reach each total and the share actions. Press Enter on a total to launch it again."),
		];
	}
	private readonly element: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly focusLine: HTMLElement;
	private readonly sky: FireworksSky;
	private readonly loop: UnwrappedLoop;
	private readonly copy: HTMLElement;
	private readonly copyLabel: HTMLElement;
	private readonly copyTitle: HTMLElement;
	private readonly copyText: HTMLElement;
	private readonly copyCaption: HTMLElement;
	private readonly copyNote: HTMLElement;
	private readonly copyExtra: HTMLElement;
	private readonly board: HTMLElement;
	private readonly boardStore = this._register(new DisposableStore());
	/** The finale's total buttons and the host of its share actions, while the board is up. */
	private totals: HTMLElement[] = [];
	private shareHost: HTMLElement | undefined;
	private readonly random = unwrappedRandom(1873);
	private palette: IFireworksPalette;
	private beats: IFireworksBeat[] = [];
	private languages: IFireworksLanguage[] = [];
	private run: IRun | undefined;
	private width = 0;
	private height = 0;
	private reduced: boolean;
	private started = false;
	private autoplay = true;
	private clock = 0;
	private nextGroup = 0;
	private stampGroup: number | undefined;
	private playedAt = -10;
	private launches = 0;
	private moment: string | undefined;
	private typed = '';

	constructor(container: HTMLElement, private readonly context: IUnwrappedExperienceContext) {
		super();
		this.element = DOM.append(container, DOM.$('.unwrapped-fireworks'));
		this._register(toDisposable(() => this.element.remove()));
		this.stage = DOM.append(this.element, DOM.$('.unwrapped-fireworks-stage'));
		this.stage.tabIndex = 0;
		this.stage.setAttribute('role', 'application');
		this.stage.setAttribute('aria-roledescription', localize('unwrapped.fireworks.roledescription', "fireworks"));
		this.stage.setAttribute('aria-label', localize('unwrapped.fireworks.stage', "Your year in fireworks. Press Space to launch one, or type to send up your own words. Use Left Arrow and Right Arrow to move between them."));
		const canvas = this._register(new UnwrappedCanvas(this.stage, 'unwrapped-fireworks-sky'));
		this.focusLine = DOM.append(this.stage, DOM.$('.unwrapped-fireworks-focus', { 'aria-hidden': 'true' }));
		this.sky = new FireworksSky(canvas, context.codeFont, context.uiFont);

		this.copy = DOM.append(this.element, DOM.$('.unwrapped-fireworks-copy', { 'aria-hidden': 'true' }));
		this.copyLabel = DOM.append(this.copy, DOM.$('.unwrapped-fireworks-label'));
		this.copyTitle = DOM.append(this.copy, DOM.$('.unwrapped-fireworks-title'));
		this.copyText = DOM.append(this.copyTitle, DOM.$('span'));
		DOM.append(this.copyTitle, DOM.$('span.unwrapped-fireworks-caret'));
		this.copyCaption = DOM.append(this.copy, DOM.$('.unwrapped-fireworks-caption'));
		this.copyNote = DOM.append(this.copy, DOM.$('.unwrapped-fireworks-note'));
		this.copyExtra = DOM.append(this.copy, DOM.$('.unwrapped-fireworks-extra'));
		this.board = DOM.append(this.element, DOM.$('.unwrapped-fireworks-board'));

		this.loop = this._register(new UnwrappedLoop(this.element, (_time, delta) => this.tick(delta)));
		this.palette = fireworksPalette(context.colors.get());
		this.reduced = context.reducedMotion.get();
		this.autoplay = !context.screenReader;

		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button === 0) {
				this.clickAt(e.offsetX, e.offsetY);
			}
		}));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.POINTER_MOVE, (e: PointerEvent) => this.pointerMove(e.offsetX, e.offsetY)));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.POINTER_LEAVE, () => {
			this.sky.aim(undefined);
			this.wake();
		}));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.ctrlKey || e.metaKey || e.altKey || this.context.isChordPending()) {
				return;
			}
			switch (e.key) {
				case ' ':
					this.launchAt(this.width * (0.15 + 0.7 * this.random()), this.height * (0.14 + 0.32 * this.random()));
					if (this.typed) {
						this.type(' ');
					}
					break;
				case 'Enter':
					if (this.typed.trim()) {
						this.runTyped();
					} else {
						this.launchAt(this.width * (0.15 + 0.7 * this.random()), this.height * (0.14 + 0.32 * this.random()));
					}
					break;
				case 'Backspace':
					if (!this.typed) {
						return;
					}
					this.typed = this.sky.typed = this.typed.slice(0, -1);
					this.wake();
					break;
				case 'ArrowRight':
					this.go(1);
					break;
				case 'ArrowLeft':
					this.go(-1);
					break;
				case 'Home':
					this.reduced ? this.startBeat(0, true, true) : this.restart();
					break;
				case 'End':
					this.moment = undefined;
					this.startBeat(this.beats.length - 1, this.reduced, true);
					break;
				case 'ArrowUp':
				case 'ArrowDown':
					if (this.reduced) {
						return;
					}
					this.scatterAll();
					break;
				default:
					// The switcher owns [ and ]. Every other character types, like in the editor.
					if (e.key.length !== 1 || e.key === '[' || e.key === ']') {
						return;
					}
					this.type(e.key);
			}
			DOM.EventHelper.stop(e, true);
		}));
		// Typing on the finale's buttons goes to the launch line, so Enter then runs it.
		this._register(DOM.addDisposableListener(this.board, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !e.key.trim() || e.key === '[' || e.key === ']' || this.context.isChordPending()) {
				return;
			}
			this.stage.focus();
			this.type(e.key);
			DOM.EventHelper.stop(e, true);
		}));

		this._register(autorun(reader => this.applyColors(context.colors.read(reader))));
		this._register(autorun(reader => this.applyReduced(context.reducedMotion.read(reader))));
	}

	layout(width: number, height: number): void {
		if (width === this.width && height === this.height) {
			return;
		}
		this.width = width;
		this.height = height;
		this.sky.resize(width, height);
		const line = this.sky.lineHeight;
		this.focusLine.style.left = `${this.sky.gutter - 6}px`;
		this.focusLine.style.top = `${this.sky.launchY - line / 2}px`;
		this.focusLine.style.width = `${Math.max(0, width - this.sky.gutter + 2)}px`;
		this.focusLine.style.height = `${line}px`;
		if (this.moment) {
			this.renderMoment(this.moment);
		} else if (!this.started) {
			this.restart();
		} else if (this.run) {
			this.resume(this.run.index);
		}
	}

	focus(): void {
		this.stage.focus();
	}

	restart(): void {
		this.moment = undefined;
		this.reduced = this.context.reducedMotion.get();
		this.autoplay = !this.context.screenReader;
		this.playedAt = -10;
		if (!this.width) {
			return;
		}
		this.started = true;
		this.loop.stop();
		this.reset();
		this.sky.aim(undefined);
		if (this.reduced) {
			this.startBeat(this.beats.length - 1, true, false);
			return;
		}
		this.clock = 0;
		this.startBeat(0, false, false);
	}

	setVisible(visible: boolean): void {
		this.loop.setVisible(visible);
	}

	showMoment(moment: string): boolean {
		if (!this.moments.includes(moment)) {
			return false;
		}
		this.moment = moment;
		this.autoplay = false;
		this.loop.stop();
		if (this.width) {
			this.renderMoment(moment);
		}
		return true;
	}

	private applyColors(colors: IUnwrappedColors): void {
		this.palette = fireworksPalette(colors);
		this.beats = fireworksShow(this.context.year, this.palette);
		this.languages = fireworksLanguages(this.context.year, this.palette);
		this.element.classList.toggle('high-contrast', colors.highContrast);
		this.sky.setColors(colors);
		this.sky.hint = '';
		if (!this.width) {
			return;
		}
		if (this.moment) {
			this.renderMoment(this.moment);
		} else if (this.run) {
			this.resume(Math.min(this.run.index, this.beats.length - 1));
		} else {
			this.still();
		}
	}

	private applyReduced(reduced: boolean): void {
		if (reduced === this.reduced) {
			return;
		}
		this.reduced = reduced;
		if (reduced && this.width && !this.moment) {
			this.loop.stop();
			this.startBeat(this.beats.length - 1, true, false);
		}
	}

	/** Shows a beat settled where it is, then lets the show carry on from it. */
	private resume(index: number): void {
		this.startBeat(index, true, false);
		if (!this.reduced && this.autoplay && !this.beats[index]?.board) {
			this.loop.start();
		}
	}

	private reset(): void {
		this.sky.clear();
		this.typed = this.sky.typed = '';
		this.sky.hint = '';
		this.sky.words = [];
		this.sky.setTint(undefined);
		this.run = undefined;
		this.hideBoard();
		this.copy.classList.remove('visible', 'complete');
	}

	private renderMoment(moment: string): void {
		this.reset();
		if (moment === 'launch') {
			this.renderLaunch();
			return;
		}
		const index = this.beats.findIndex(beat => beat.id === momentBeats[moment]);
		this.startBeat(index >= 0 ? index : this.beats.length - 1, true, false);
	}

	/** The first moment: the year's shell a breath after it bursts, carets and bits flying, its ghost trail fading below. */
	private renderLaunch(): void {
		this.clock = 0;
		this.startBeat(0, false, false);
		this.loop.stop();
		const beat = this.beats[0];
		const burstAt = beat.rockets[0].delay + beat.rockets[0].rise;
		while (this.clock < burstAt + 0.2) {
			this.advance(1 / 60);
		}
		this.still();
	}

	private go(direction: number): void {
		const index = (this.run?.index ?? -1) + direction;
		if (index < 0 || index >= this.beats.length) {
			return;
		}
		this.moment = undefined;
		this.autoplay = !this.reduced && !this.context.screenReader;
		this.startBeat(index, this.reduced, true);
	}

	private group(): number {
		this.nextGroup = this.nextGroup >= 65000 ? 1 : this.nextGroup + 1;
		return this.nextGroup;
	}

	private glyph(glyph: IFireworksGlyph): number {
		return this.sky.glyph(glyph.char, glyph.color);
	}

	private startBeat(index: number, instant: boolean, announce: boolean, override?: IFireworksBeat): void {
		const beat = override ?? this.beats[index];
		if (!beat || !this.width) {
			return;
		}
		const previous = this.run;
		if (instant) {
			this.sky.clear();
		} else if (previous) {
			for (const group of previous.groups) {
				this.sky.dissolve(group);
			}
		}
		// A finale rebuilt in place (after a resize or a theme change) puts keyboard focus back on the same control.
		const refocus = instant && beat.board ? this.boardFocus() : -1;
		this.hideBoard(refocus >= 0);
		this.sky.hint = '';
		this.sky.setTint(beat.tint);
		const layout = beat.board ? this.layoutBoard(beat) : this.layoutBeat(beat);
		this.sky.words = layout.words ?? [];
		this.sky.wordAlpha = instant ? 1 : 0;
		const groups = layout.formations.map(() => this.group());
		const plans = this.plan(beat, layout.formations);
		const start = this.clock;
		let last = 0;
		for (const rocket of beat.rockets) {
			if (rocket.lands !== false && rocket.sparks > 0) {
				last = Math.max(last, rocket.delay + rocket.rise);
			}
		}
		const textAt = instant ? start : start + last + 0.6;
		const settleAt = instant ? start : textAt + 0.9;
		const run: IRun = { beat, index, start, layout, groups, events: [], textAt, settleAt, nextAt: settleAt + beat.hold, typed: 0, announce, announced: instant, boardShown: false };
		this.run = run;
		this.showCopy(run, instant);
		if (instant) {
			layout.formations.forEach((formation, f) => {
				const landings = beat.rockets.flatMap((rocket, r) => (rocket.formation ?? 0) === f ? plans[r].landings : []);
				this.sky.place(groups[f], landings, this.landSize(formation), { width: formation.cellWidth, height: formation.cellHeight });
			});
			if (beat.board) {
				this.showBoard(run);
				if (refocus >= 0) {
					const controls = this.boardControls();
					(controls[Math.min(refocus, controls.length - 1)] ?? this.stage).focus();
				}
			}
			if (announce) {
				this.context.announce(beat.announcement);
			}
			this.still();
			return;
		}
		beat.rockets.forEach((rocket, r) => run.events.push({ at: start + rocket.delay, run: () => this.fire(run, rocket, plans[r]) }));
		run.events.sort((a, b) => a.at - b.at);
		this.loop.start();
	}

	private landSize(formation: IFireworksFormation): number {
		return formation.charSize * 1.1;
	}

	/** Shares each number's cells between the rockets that land in it, and gives every spark its character. */
	private plan(beat: IFireworksBeat, formations: readonly IFireworksFormation[]): IRocketPlan[] {
		const plans: IRocketPlan[] = beat.rockets.map(() => ({ landings: [], glitter: [] }));
		// The finale lands five numbers at once, so it drops less glitter.
		const glitter = beat.board ? 260 : maxGlitter;
		const fill = (rocket: IFireworksRocket, plan: IRocketPlan) => {
			const landed = plan.visible ?? plan.landings.length;
			const end = Math.min(rocket.sparks, landed + glitter);
			for (let j = landed; j < end; j++) {
				plan.glitter.push(this.glyph(rocket.glyph(j)));
			}
		};
		formations.forEach((formation, f) => {
			const number = beat.numbers[f];
			const members = beat.rockets.map((rocket, r) => ({ rocket, plan: plans[r] })).filter(({ rocket }) => (rocket.formation ?? 0) === f && rocket.lands !== false && rocket.sparks > 0);
			const total = members.reduce((sum, { rocket }) => sum + rocket.sparks, 0);
			if (!total) {
				return;
			}
			if (number.order === 'reading') {
				// Read the number's cells like lines of code. Spaces land as blank characters that still highlight their
				// cell, in the tint of the character before them, as spaces do in highlighted code.
				let visible = 0;
				let row = -1;
				let lastY = Number.NaN;
				const cells = formation.cells.map((cell, k) => {
					if (cell.y !== lastY) {
						row++;
						lastY = cell.y;
					}
					const glyph = number.cell?.(k, visible, row);
					if (glyph) {
						visible++;
					}
					return { cell, glyph };
				});
				const blank = this.sky.glyph(' ', this.palette.foreground);
				const fill = Math.max(0.5, number.fill ?? 1);
				let offset = 0;
				members.forEach(({ rocket, plan }, m) => {
					const share = m === members.length - 1 ? cells.length - offset : Math.round(cells.length * rocket.sparks / total);
					let lastHighlight = rocket.highlight ?? beat.ink;
					let j = 0;
					for (const { cell, glyph } of spread(cells.slice(offset, offset + share), Math.ceil(rocket.sparks / fill))) {
						if (glyph) {
							lastHighlight = glyph.highlight ?? rocket.highlight ?? beat.ink;
							plan.landings.push({ glyph: this.glyph(glyph), cell, flight: this.glyph(rocket.glyph(j++)), highlight: lastHighlight });
						} else {
							plan.landings.push({ glyph: blank, cell, highlight: lastHighlight });
						}
					}
					plan.visible = j;
					offset += share;
				});
			} else {
				const cells = [...formation.cells].sort((a, b) => a.x - b.x || a.y - b.y);
				let offset = 0;
				members.forEach(({ rocket, plan }, m) => {
					const share = m === members.length - 1 ? cells.length - offset : Math.round(cells.length * rocket.sparks / total);
					const band = [...spread(cells.slice(offset, offset + share), rocket.sparks)];
					if (!number.timeline) {
						band.sort((a, b) => a.y - b.y || a.x - b.x);
					}
					band.forEach((cell, j) => {
						const land = rocket.land?.(j);
						const flight = rocket.glyph(j);
						plan.landings.push({ glyph: this.glyph(land ?? flight), cell, flight: this.glyph(flight), highlight: land?.highlight ?? rocket.highlight ?? beat.ink });
					});
					offset += share;
				});
			}
		});
		beat.rockets.forEach((rocket, r) => fill(rocket, plans[r]));
		return plans;
	}

	private fire(run: IRun, rocket: IFireworksRocket, plan: IRocketPlan): void {
		if (this.run !== run) {
			return;
		}
		this.sky.hint = '';
		const formation = run.layout.formations[rocket.formation ?? 0];
		const target = rocket.at ? { x: rocket.at.x * this.width, y: rocket.at.y * this.height } : centerOf(formation);
		const burst = () => this.burst(run, rocket, plan, target, formation);
		if (rocket.rise <= 0) {
			burst();
			return;
		}
		this.sky.launch({ from: { x: rocket.from * this.width, y: this.sky.launchY }, to: target, rise: rocket.rise, ink: rocket.ink, trail: rocket.trail, trailLife: rocket.trailLife, spread: rocket.spread, caret: rocket.caret, flag: rocket.flag, onBurst: burst });
	}

	private burst(run: IRun, rocket: IFireworksRocket, plan: IRocketPlan, at: IFireworksPoint, formation: IFireworksFormation | undefined): void {
		const current = this.run === run;
		const size = Math.max(13, Math.min(22, Math.min(this.width, this.height) * 0.022)) * (rocket.size ?? 1);
		const palette = this.palette;
		this.sky.burst({
			x: at.x,
			y: at.y,
			radius: (rocket.radius ?? 0.3) * Math.min(this.width, this.height) * 1.25,
			group: current ? run.groups[rocket.formation ?? 0] : 0,
			land: current ? plan.landings : [],
			glitter: current ? plan.glitter : [...plan.glitter, ...plan.landings.map(landing => landing.glyph)].slice(0, maxGlitter),
			ring: rocket.ring ? Array.from({ length: 22 }, (_, k) => this.sky.glyph('|', k % 2 ? palette.cursor : palette.inks[k % palette.inks.length])) : undefined,
			size,
			landSize: formation ? this.landSize(formation) : size,
			cell: formation && current ? { width: formation.cellWidth, height: formation.cellHeight } : undefined,
			home: 0.72,
			sweep: 0.45,
			gravity: rocket.gravity,
		});
	}

	private tick(delta: number): boolean {
		const alive = this.advance(Math.min(0.05, delta / 1000));
		this.sky.draw(alive);
		return alive;
	}

	/** Moves the show forward by `seconds`. Returns whether anything still moves or waits. */
	private advance(seconds: number): boolean {
		this.clock += seconds;
		const run = this.run;
		let busy = false;
		if (run) {
			while (run.events.length && run.events[0].at <= this.clock) {
				run.events.shift()!.run();
			}
			if (this.run !== run) {
				return true;
			}
			const prelude = run.beat.prelude;
			if (prelude && run.events.length && run.index === 0) {
				const first = run.events[0].at - run.start;
				this.sky.hint = prelude.slice(0, Math.ceil(prelude.length * Math.min(1, (this.clock - run.start) / Math.max(0.1, first * 0.8))));
			}
			this.updateCopy(run);
			if (this.sky.wordAlpha < 1 && this.clock >= run.textAt) {
				this.sky.wordAlpha = Math.min(1, (this.clock - run.textAt) / 0.35);
			}
			if (!run.announced && this.clock >= run.settleAt) {
				run.announced = true;
				if (run.announce || this.context.screenReader || run.beat.id === 'verdict' || run.beat.board) {
					this.context.announce(run.beat.announcement);
				}
			}
			if (run.beat.board && !run.boardShown && this.clock >= run.settleAt - 0.4) {
				this.showBoard(run);
				this.encore(run);
			}
			if (!run.beat.board && this.autoplay && this.clock >= run.nextAt) {
				if (this.clock - this.playedAt < 1.4) {
					run.nextAt = this.clock + 0.4;
				} else {
					// After your own words, the show picks up where it was; after the finale, it comes back to it.
					this.startBeat(Math.min(run.index + (run.beat.id === 'typed' && run.index === this.beats.length - 1 ? 0 : 1), this.beats.length - 1), false, false);
				}
			}
			// Without autoplay (a screen reader), keep going until the title has typed in and its words show.
			busy = run.events.length > 0 || (!run.beat.board && this.autoplay) || this.clock < run.settleAt + 0.3 || (!!run.layout.copy && run.typed < run.beat.title.length);
		}
		return this.sky.step(seconds) || busy;
	}

	/** Holds the next beat back while someone plays, for `seconds` more than usual. It never shortens a hold. */
	private play(seconds = 0): void {
		this.playedAt = Math.max(this.playedAt, this.clock + seconds);
	}

	/** Draws a still frame: the tint and the caret where they are heading, and the caret steady. */
	private still(): void {
		this.sky.settle();
		this.sky.draw(false);
	}

	/** With reduced motion a launch is a still burst. Only the latest one stays, so the sky never fills up. */
	private stampStill(x: number, y: number, radius: number, glyphs: readonly number[], size: number): void {
		if (this.stampGroup !== undefined) {
			this.sky.remove(this.stampGroup);
		}
		this.stampGroup = this.group();
		this.sky.stamp(x, y, radius, glyphs, size, this.stampGroup);
		this.still();
	}

	private wake(): void {
		if (this.reduced) {
			this.still();
		} else {
			this.loop.start();
		}
	}

	private pickLanguage(): IFireworksLanguage {
		const total = this.languages.reduce((sum, language) => sum + language.weight, 0);
		let roll = this.random() * total;
		for (const language of this.languages) {
			roll -= language.weight;
			if (roll <= 0) {
				return language;
			}
		}
		return this.languages[0];
	}

	/** Types a character on the launch line, as in the editor, and sends it up as a little firework of itself. */
	private type(char: string): void {
		this.typed = this.sky.typed = (this.typed + char).slice(-maxTyped);
		this.play();
		if (!char.trim()) {
			this.wake();
			return;
		}
		const language = this.pickLanguage();
		const x = Math.min(this.width - 24, this.sky.typedEnd);
		const top = this.height * (0.16 + 0.3 * this.random());
		const glyphs = Array.from({ length: 46 }, () => this.sky.glyph(char, language?.ink ?? this.palette.inks[0]));
		if (this.reduced) {
			this.stampStill(x, top, Math.min(this.width, this.height) * 0.09, glyphs, 14);
			return;
		}
		this.sky.launch({
			from: { x, y: this.sky.launchY },
			to: { x: x + (this.random() - 0.5) * 120, y: top },
			rise: 0.55,
			ink: this.palette.cursor,
			trail: char,
			onBurst: () => this.sky.burst({ x, y: top, radius: Math.min(this.width, this.height) * 0.09, group: 0, glitter: glyphs, size: 18, gravity: 110, glitterLife: 0.7 }),
		});
		this.loop.start();
	}

	/** Runs the typed line: it goes up as one big shell and lands in the sky as your words, made of code. */
	private runTyped(): void {
		const text = this.typed.trim();
		const from = Math.min(this.width - 24, this.sky.typedEnd) / this.width;
		this.typed = this.sky.typed = '';
		const code = fireworksCode(this.context.year, this.palette);
		const letters = text.replace(/\s+/g, '') || '*';
		const palette = this.palette;
		const beat: IFireworksBeat = {
			id: 'typed',
			label: '',
			title: '',
			caption: '',
			ink: palette.inks[1],
			announcement: text,
			hold: 3,
			numbers: [{ text, order: 'reading', cell: index => code(index), fill: 0.82, whole: true }],
			rockets: [{
				delay: 0, from, rise: 0.9, sparks: 900, glyph: index => ({ char: letters[index % letters.length], color: palette.inks[index % palette.inks.length] }),
				ink: palette.cursor, trail: text, ring: true, radius: 0.4, highlight: palette.inks[1],
			}],
		};
		this.moment = undefined;
		this.autoplay = !this.reduced && !this.context.screenReader;
		this.startBeat(this.run?.index ?? 0, this.reduced, true, beat);
	}

	/** Launches a shell of code in one of the year's languages from the launch line under the point, bursting at the point. */
	private launchAt(x: number, y: number): void {
		this.play();
		const language = this.pickLanguage();
		if (language) {
			this.launchLanguage(language, x, y);
		}
	}

	/** A click on a settled number blasts it apart where you clicked, and it lands again. Anywhere else launches a shell. */
	private clickAt(x: number, y: number): void {
		const run = this.run;
		if (run && !run.beat.board && this.clock >= run.settleAt) {
			const margin = 12;
			const index = run.layout.formations.findIndex(formation => formation.right > formation.left && x >= formation.left - margin && x <= formation.right + margin && y >= formation.top - margin && y <= formation.bottom + margin);
			if (index >= 0) {
				this.blast(run, index, run.beat.numbers[index]?.text ?? '', run.beat.ink, { x, y });
				return;
			}
		}
		this.launchAt(x, y);
	}

	private launchLanguage(language: IFireworksLanguage, x: number, y: number): void {
		const top = Math.max(56, Math.min(y, this.sky.launchY - 70));
		const offset = this.launches++ * 13;
		const glyphs = Array.from({ length: 90 }, (_, k) => this.glyph(language.spark(offset + k)));
		if (this.reduced) {
			this.stampStill(x, top, Math.min(this.width, this.height) * 0.12, glyphs.slice(0, 70), 13);
			return;
		}
		const radius = Math.min(this.width, this.height) * (0.13 + 0.06 * this.random());
		const palette = this.palette;
		this.sky.launch({
			from: { x, y: this.sky.launchY },
			to: { x, y: top },
			rise: 0.4 + 0.45 * (this.sky.launchY - top) / this.height,
			ink: language.ink,
			trail: language.trail,
			flag: language.name || undefined,
			onBurst: () => this.sky.burst({
				x, y: top, radius, group: 0, glitter: glyphs, size: 16, gravity: 90, glitterLife: 0.9,
				ring: Array.from({ length: 14 }, (_, k) => this.sky.glyph('|', k % 2 ? language.ink : palette.cursor)),
			}),
		});
		this.loop.start();
	}

	/** After the finale lands, every language of the year goes up once more, like the last salvo of a show. */
	private encore(run: IRun): void {
		const languages = this.languages;
		languages.forEach((language, i) => {
			const t = languages.length > 1 ? i / (languages.length - 1) : 0.5;
			run.events.push({ at: this.clock + 0.3 + i * 0.22, run: () => this.launchLanguage(language, this.width * (0.1 + 0.8 * t), this.height * (0.1 + 0.12 * (i % 2))) });
		});
	}

	private pointerMove(x: number, y: number): void {
		if (this.reduced) {
			return;
		}
		this.sky.aim(x);
		const run = this.run;
		if (run && this.clock >= run.settleAt - 0.5) {
			let moved = false;
			for (const group of run.groups) {
				moved = this.sky.scatter(x, y, 72, 900, group) || moved;
			}
			if (moved) {
				this.play();
			}
		}
		this.loop.start();
	}

	private scatterAll(): void {
		const run = this.run;
		if (!run || this.reduced) {
			return;
		}
		run.layout.formations.forEach((formation, f) => {
			const center = centerOf(formation);
			this.sky.explode(run.groups[f], center.x, center.y, 420);
		});
		this.play(landAgain - 0.55);
		this.loop.start();
	}

	/** Launches a finale total again: a shell climbs to it and the number blasts apart and lands again. */
	private relaunch(index: number): void {
		const run = this.run;
		const formation = run?.layout.formations[index];
		const stat = run?.beat.board?.[index];
		if (!run || !formation || !stat) {
			return;
		}
		this.context.announce(localize('unwrapped.fireworks.relaunched', "{0}: {1}", stat.label, stat.value));
		this.blast(run, index, stat.value, this.boardInk(run.beat, index), centerOf(formation));
	}

	/**
	 * A shell climbs to a number and blasts it apart at a point, and the number lands again. A number too small to show
	 * its code is crisp text: it pops into its own digits instead.
	 */
	private blast(run: IRun, index: number, value: string, ink: string, at: IFireworksPoint): void {
		const formation = run.layout.formations[index];
		if (!formation) {
			return;
		}
		this.play(landAgain);
		const language = this.pickLanguage();
		const crisp = !formation.cells.length;
		const digits = value.replace(/\D+/g, '');
		const glyphs = Array.from({ length: crisp ? 90 : 60 }, (_, k) => crisp && digits && k % 3 !== 2
			? this.sky.glyph(digits[k % digits.length], ink)
			: this.glyph(language.spark(index * 17 + k)));
		if (this.reduced) {
			this.stampStill(at.x, at.y, Math.min(this.width, this.height) * 0.16, glyphs, 12);
			return;
		}
		const group = run.groups[index];
		this.sky.launch({
			from: { x: at.x, y: this.sky.launchY },
			to: at,
			rise: 0.55,
			ink: this.palette.cursor,
			trail: '',
			onBurst: () => {
				if (crisp) {
					this.sky.pop(index);
				} else {
					this.sky.explode(group, at.x, at.y, 520);
				}
				this.sky.burst({ x: at.x, y: at.y, radius: Math.min(this.width, this.height) * (crisp ? 0.11 : 0.14), group: 0, glitter: glyphs, size: crisp ? 16 : 14, gravity: 90 });
			},
		});
		this.loop.start();
	}

	/** The color of a finale total: the hero takes the finale's ink and the rest take the palette in turn. */
	private boardInk(beat: IFireworksBeat, index: number): string {
		return index ? this.palette.inks[index % this.palette.inks.length] : beat.ink;
	}

	private countFor(beat: IFireworksBeat, index: number): number {
		const number = beat.numbers[index];
		const sparks = beat.rockets.reduce((total, rocket) => (rocket.formation ?? 0) === index && rocket.lands !== false ? total + rocket.sparks : total, 0);
		return Math.max(1, Math.round(sparks / (number.order === 'reading' ? Math.max(0.5, number.fill ?? 1) : 1)));
	}

	/**
	 * Numerals and the units or words between them, measured at a size: "51m 55s" is "51", "m ", "55" and "s". Numerals
	 * shorter than `crispBelow` are crisp text, unless `crisp` decides for a whole row of values.
	 */
	private layoutValue(text: string, fontSize: number, whole = false, crisp?: boolean): IValueLayout {
		const formed = this.measureValue(text, fontSize, whole, true);
		if (formed.words || !(crisp ?? formed.height < crispBelow)) {
			return formed;
		}
		return this.measureValue(text, fontSize, whole, false);
	}

	private measureValue(text: string, fontSize: number, whole: boolean, tracked: boolean): IValueLayout {
		const crisp = !tracked;
		if (whole) {
			const ink = this.sky.measure(text, fontSize, tracked);
			return { parts: [{ text, numeral: true, x: 0, width: ink.width, size: fontSize }], width: ink.width, height: ink.height, ascent: ink.ascent, words: false, crisp };
		}
		const unitSize = Math.max(12, Math.round(fontSize * 0.34));
		const parts: IValuePart[] = [];
		let x = 0;
		let height = 0;
		let ascent = 0;
		for (const match of text.matchAll(/(?<numeral>\d(?:[\d.,:]*\d)?)|(?<other>\D+)/g)) {
			const part = match[0];
			if (match.groups?.numeral) {
				const ink = this.sky.measure(part, fontSize, tracked);
				parts.push({ text: part, numeral: true, x, width: ink.width, size: fontSize });
				x += ink.width;
				height = Math.max(height, ink.height);
				ascent = Math.max(ascent, ink.ascent);
			} else {
				const gap = parts[parts.length - 1]?.numeral ? fontSize * 0.04 : 0;
				const width = this.sky.measureWord(part, unitSize, true);
				parts.push({ text: part, numeral: false, x: x + gap, width, size: unitSize });
				x += gap + width;
			}
		}
		if (!height) {
			// Words only, like a language's name: crisp, about as tall as the numerals' capitals.
			const size = Math.round(fontSize * 0.62);
			const width = this.sky.measureWord(text, size, true);
			// Tall enough for descenders, so nothing under it touches the y and p of a name like TypeScript.
			return { parts: [{ text, numeral: false, x: 0, width, size }], width, height: Math.round(size * 0.98), ascent: Math.round(size * 0.76), words: true, crisp: true };
		}
		return { parts, width: x, height, ascent, words: false, crisp };
	}

	/**
	 * Places a value: its numerals become a formation for sparks, its units and words crisp text on the same baseline.
	 * Numerals too small to carry code are crisp too, in `ink`.
	 */
	private placeValue(value: IValueLayout, fontSize: number, left: number, top: number, count: number, words: IFireworksWord[], ink: string, formation: number): IFireworksFormation {
		const runs: IFireworksRun[] = [];
		for (const part of value.parts) {
			if (part.numeral && value.crisp) {
				words.push({ text: part.text, x: left + part.x, y: top + value.ascent, size: part.size, color: ink, code: true, formation });
			} else if (part.numeral) {
				runs.push({ text: part.text, x: part.x });
			} else if (part.text.trim()) {
				words.push({ text: part.text, x: left + part.x, y: top + value.ascent, size: part.size, color: value.words ? this.palette.syntax.type : this.palette.foreground, code: true, formation });
			}
		}
		if (!runs.length) {
			return { fontSize, charSize: 0, cells: [], cellWidth: 0, cellHeight: 0, left, top, right: left + value.width, bottom: top + value.height };
		}
		return this.sky.formation(runs, fontSize, left, top, count, Math.max(4.5, fontSize * 0.026), Math.max(8, fontSize * 0.13));
	}

	/** One number, as big as the sky allows, with its words under it, left aligned to it. The group is centered. */
	private layoutBeat(beat: IFireworksBeat): ILayout {
		if (beat.stats?.length) {
			return this.layoutVerdict(beat);
		}
		const width = this.width;
		const height = this.height;
		const narrow = width < 720;
		const scale = this.sizeScale;
		const titleSize = Math.round(Math.max(20, Math.min(44 * Math.min(1.35, scale), width * 0.032)));
		const copyWidth = Math.min(narrow ? width - 48 : 680 * Math.min(1.35, scale), width - 48);
		const copyHeight = this.copyHeight(beat, titleSize, Math.min(copyWidth, width - this.sky.gutter - 34));
		const top = 60;
		const bottom = this.sky.launchY - this.sky.lineHeight - 16;
		const gap = Math.round(Math.max(14, height * 0.022));
		const text = beat.numbers[0].text;
		const whole = !!beat.numbers[0].whole;
		if (!whole && !narrow && beat.title && text.replace(/\D+/g, '').length === 1) {
			return this.layoutSide(beat, text, titleSize, top, bottom);
		}
		// One or two digits stand taller, like a poster, so their code is big enough to read.
		const short = !whole && text.replace(/\D+/g, '').length <= 2;
		let fontSize = Math.max(28, Math.min(height * (whole ? 0.3 : short ? 0.46 : 0.36), (short ? 440 : 340) * scale, (bottom - top - copyHeight - gap) / 0.82));
		let value = this.layoutValue(text, fontSize, whole);
		const maxWidth = Math.min(width * (narrow ? 0.9 : 0.84), width - this.sky.gutter - 34);
		if (value.width > maxWidth) {
			fontSize *= maxWidth / value.width;
			value = this.layoutValue(text, fontSize, whole);
		}
		const groupWidth = Math.max(value.width, Math.min(copyWidth, narrow ? copyWidth : 560));
		const left = Math.max(this.sky.gutter + 10, Math.round((width - groupWidth) / 2));
		const numberTop = Math.round(top + Math.max(0, bottom - top - value.height - gap - copyHeight) * 0.42);
		const words: IFireworksWord[] = [];
		const formation = this.placeValue(value, fontSize, left, numberTop, this.countFor(beat, 0), words, beat.ink, 0);
		const copy = beat.title ? { left, top: numberTop + value.height + gap, width: Math.max(160, Math.min(copyWidth, width - left - 24)), titleSize } : undefined;
		return { formations: [formation], words, copy };
	}

	/** A single digit, as tall as the sky allows, with its words beside it, like a poster. The group is centered. */
	private layoutSide(beat: IFireworksBeat, text: string, titleSize: number, top: number, bottom: number): ILayout {
		const width = this.width;
		const gap = Math.round(Math.max(40, width * 0.05));
		const scale = this.sizeScale;
		const copyWidth = Math.round(Math.min(560 * Math.min(1.35, scale), width * 0.44));
		const copyHeight = this.copyHeight(beat, titleSize, copyWidth);
		let fontSize = Math.max(28, Math.min(this.height * 0.66, 620 * scale, (bottom - top) / 0.82));
		let value = this.layoutValue(text, fontSize);
		const room = width - this.sky.gutter - 34 - gap - copyWidth;
		if (value.width > room) {
			fontSize *= room / value.width;
			value = this.layoutValue(text, fontSize);
		}
		const left = Math.max(this.sky.gutter + 10, Math.round((width - value.width - gap - copyWidth) / 2));
		const numberTop = Math.round(top + Math.max(0, bottom - top - value.height) * 0.45);
		const words: IFireworksWord[] = [];
		const formation = this.placeValue(value, fontSize, left, numberTop, this.countFor(beat, 0), words, beat.ink, 0);
		const copyLeft = left + value.width + gap;
		const copyTop = Math.round(Math.max(top, Math.min(numberTop + (value.height - copyHeight) / 2, bottom - copyHeight)));
		return { formations: [formation], words, copy: { left: copyLeft, top: copyTop, width: Math.min(copyWidth, width - copyLeft - 24), titleSize } };
	}

	/**
	 * How tall a beat's words stand at a width, counting wrapped lines, so the number above or beside them leaves them
	 * room. Text is measured semibold, which errs a little toward more room.
	 */
	private copyHeight(beat: IFireworksBeat, titleSize: number, width: number): number {
		const room = Math.max(1, width);
		const lines = (text: string, size: number) => Math.max(1, Math.ceil(this.sky.measureWord(text, size, false) / room));
		const gap = 6;
		let height = 16 + gap + lines(beat.title, titleSize) * titleSize * 1.15;
		if (beat.caption) {
			height += gap + lines(beat.caption, 18) * 18 * 1.35;
		}
		if (beat.note) {
			height += gap + lines(beat.note, 13) * 13 * 1.4;
		}
		if (beat.legend?.length) {
			// Legend entries wrap like words: a swatch, the name and the count, 20 px apart, in rows 8 px apart.
			let rows = 1;
			let x = 0;
			for (const item of beat.legend) {
				const entry = 16 + this.sky.measureWord(item.name, 13, false) + 6 + this.sky.measureWord(item.value, 13, true);
				if (x && x + entry > room) {
					rows++;
					x = 0;
				}
				x += entry + 20;
			}
			height += gap + 4 + rows * 18 + (rows - 1) * 8;
		}
		return Math.ceil(height);
	}

	/** The verdict: its title is the hero, in the biggest type, and the numbers behind it land from sparks under the words. */
	private layoutVerdict(beat: IFireworksBeat): ILayout {
		const width = this.width;
		const height = this.height;
		const stats = beat.stats ?? [];
		const narrow = width < 720;
		const titleSize = Math.round(Math.max(34, Math.min(96, width * 0.062)));
		const copyHeight = 24 + titleSize * 1.2 + (beat.caption ? 30 : 0);
		const top = 60;
		const bottom = this.sky.launchY - this.sky.lineHeight - 16;
		const left = Math.max(this.sky.gutter + 10, Math.round(width * (narrow ? 0.06 : 0.1)));
		const columnGap = Math.round(Math.max(24, width * 0.045));
		const columnWidth = (width - left * 2 - columnGap * (stats.length - 1)) / Math.max(1, stats.length);
		let fontSize = Math.min(height * 0.15, 140 * this.sizeScale);
		for (const stat of stats) {
			const value = this.layoutValue(stat.value, fontSize);
			if (value.width > columnWidth * 0.95) {
				fontSize *= columnWidth * 0.95 / value.width;
			}
		}
		// One decision for the row: every number is crisp, or every number is made of code.
		const crisp = Math.max(0, ...stats.map(stat => this.layoutValue(stat.value, fontSize).height)) < crispBelow;
		const values = stats.map(stat => this.layoutValue(stat.value, fontSize, false, crisp));
		const valueHeight = Math.max(0, ...values.map(value => value.height));
		const ascent = Math.max(0, ...values.map(value => value.ascent));
		const labelSize = 15;
		const labels = stats.map(stat => this.wrapLabel(stat.label, labelSize, columnWidth - 8));
		const labelLines = Math.max(1, ...labels.map(lines => lines.length));
		const space = 34;
		const block = copyHeight + space + valueHeight + 12 + labelSize * 1.25 * labelLines;
		const copyTop = Math.round(top + Math.max(0, bottom - top - block) * 0.42);
		const numbersTop = Math.round(copyTop + copyHeight + space);
		// Every stat's numerals make one formation, so the grand shell lands them all together.
		const runs: IFireworksRun[] = [];
		const words: IFireworksWord[] = [];
		values.forEach((value, i) => {
			const x = i * (columnWidth + columnGap);
			for (const part of value.parts) {
				if (part.numeral && crisp) {
					words.push({ text: part.text, x: left + x + part.x, y: numbersTop + ascent, size: part.size, color: beat.ink, code: true });
				} else if (part.numeral) {
					runs.push({ text: part.text, x: x + part.x });
				} else if (part.text.trim()) {
					words.push({ text: part.text, x: left + x + part.x, y: numbersTop + ascent, size: part.size, color: this.palette.foreground, code: true });
				}
			}
			labels[i].forEach((line, l) => words.push({ text: line, x: left + x, y: numbersTop + valueHeight + 12 + labelSize * (1 + 1.25 * l), size: labelSize, color: this.palette.muted, code: false }));
		});
		const formation = runs.length
			? this.sky.formation(runs, fontSize, left, numbersTop, this.countFor(beat, 0), Math.max(4.5, fontSize * 0.03), Math.max(8, fontSize * 0.13))
			: { fontSize, charSize: 0, cells: [], cellWidth: 0, cellHeight: 0, left, top: numbersTop, right: left, bottom: numbersTop };
		return { formations: [formation], words, copy: { left, top: copyTop, width: width - left * 2, titleSize } };
	}

	/** Breaks a label into lines that fit a column, at spaces. */
	private wrapLabel(text: string, size: number, room: number): string[] {
		const lines: string[] = [];
		for (const word of text.split(' ')) {
			const last = lines[lines.length - 1];
			if (last !== undefined && this.sky.measureWord(`${last} ${word}`, size, false) <= room) {
				lines[lines.length - 1] = `${last} ${word}`;
			} else {
				lines.push(word);
			}
		}
		return lines;
	}

	/**
	 * The finale: the verdict as the heading and your chat turns as the hero number, then the other totals smaller in a
	 * clean grid, each with a readable label, and the share actions under them.
	 */
	private layoutBoard(beat: IFireworksBeat): ILayout {
		const stats = beat.board ?? [];
		const width = this.width;
		const height = this.height;
		const scale = this.sizeScale;
		const side = Math.round(Math.max(24, width * 0.06));
		// Never over the gutter's line numbers.
		const start = Math.max(this.sky.gutter + 10, side);
		const room = width - start - side;
		const titleSize = Math.round(Math.max(26, Math.min(60 * Math.min(1.35, scale), width * 0.042)));
		const headerTop = 60;
		const heroTop = Math.round(headerTop + 24 + titleSize * 1.2 + Math.max(18, height * 0.035));
		const shareTop = Math.round(this.sky.launchY - this.sky.lineHeight / 2 - 18 - 30);
		const bottom = shareTop - Math.max(16, height * 0.03);
		const labelRoom = 34;
		const rest = stats.slice(1);
		const columns = Math.max(1, width >= 900 ? rest.length : Math.min(2, rest.length));
		const rows = Math.ceil(rest.length / columns);
		const columnGap = Math.round(Math.max(20, width * 0.03));
		const columnWidth = (room - columnGap * (columns - 1)) / columns;
		// The other totals are always crisp: only the hero carries code.
		const fit = (text: string, size: number, room: number, crisp?: boolean) => {
			const value = this.layoutValue(text, size, false, crisp);
			return value.width > room ? size * room / value.width : size;
		};
		const gridCap = Math.min(height * 0.13, 110 * scale);
		let heroSize = fit(stats[0]?.value ?? '', Math.min(height * 0.32, 290 * scale), room * 0.8);
		let gridSize = Math.min(gridCap, ...rest.map(stat => fit(stat.value, gridCap, columnWidth * 0.94, true)));
		// Every row of the grid shares one baseline, so words like a language's name line up with the numbers.
		const gridRow = () => {
			const values = rest.map(stat => this.layoutValue(stat.value, gridSize, false, true));
			const ascent = Math.max(0, ...values.map(value => value.ascent));
			return { ascent, height: ascent + Math.max(0, ...values.map(value => value.height - value.ascent)) };
		};
		const heights = () => {
			const hero = this.layoutValue(stats[0]?.value ?? '', heroSize).height + labelRoom;
			const grid = rest.length ? rows * (gridRow().height + labelRoom) + (rows - 1) * 16 : 0;
			return hero + (rest.length ? 28 : 0) + grid;
		};
		let total = heights();
		if (total > bottom - heroTop) {
			const shrink = (bottom - heroTop) / total;
			heroSize *= shrink;
			gridSize *= shrink;
			total = heights();
		}
		const formations: IFireworksFormation[] = [];
		const items: IBoardItem[] = [];
		const words: IFireworksWord[] = [];
		const place = (i: number, size: number, left: number, top: number, room: number, row?: { readonly ascent: number; readonly height: number }) => {
			const value = this.layoutValue(stats[i].value, size, false, row ? true : undefined);
			const valueHeight = row?.height ?? value.height;
			formations[i] = this.placeValue(value, size, left, row ? top + row.ascent - value.ascent : top, this.countFor(beat, i), words, this.boardInk(beat, i), i);
			items[i] = { left: left - 10, top: top - 10, width: Math.min(room, Math.max(value.width, 150)) + 20, height: valueHeight + labelRoom + 12, labelTop: top + valueHeight + 8 };
			return valueHeight;
		};
		let top = Math.round(heroTop + Math.max(0, bottom - heroTop - total) * 0.4);
		if (stats.length) {
			top += place(0, heroSize, start, top, room) + labelRoom + 28;
		}
		const row = gridRow();
		rest.forEach((_, k) => {
			const column = k % columns;
			const line = Math.floor(k / columns);
			place(k + 1, gridSize, Math.round(start + column * (columnWidth + columnGap)), Math.round(top + line * (row.height + labelRoom + 16)), columnWidth, row);
		});
		return { formations, words, board: { left: start, top: headerTop, titleSize, items, shareTop } };
	}

	/** How much bigger than a laptop editor (1280 x 800) the sky is, so caps on type sizes grow on big screens. */
	private get sizeScale(): number {
		return Math.max(1, Math.min(this.width / 1280, this.height / 800));
	}

	private showCopy(run: IRun, instant: boolean): void {
		const { beat, layout } = run;
		const copy = layout.copy;
		this.copy.classList.remove('visible', 'complete');
		if (!copy) {
			return;
		}
		this.copyLabel.textContent = beat.label;
		this.copyLabel.style.color = this.palette.highContrast ? '' : beat.ink;
		this.copyText.textContent = instant ? beat.title : '';
		this.copyTitle.style.fontSize = `${copy.titleSize}px`;
		this.copyCaption.textContent = beat.caption;
		this.copyCaption.hidden = !beat.caption;
		this.copyNote.textContent = beat.note ?? '';
		this.copyNote.hidden = !beat.note;
		this.renderExtra(beat);
		this.copy.style.left = `${copy.left}px`;
		this.copy.style.top = `${copy.top}px`;
		this.copy.style.maxWidth = `${copy.width}px`;
		run.typed = instant ? beat.title.length : 0;
		if (instant) {
			this.copy.classList.add('visible', 'complete');
		}
	}

	private renderExtra(beat: IFireworksBeat): void {
		DOM.clearNode(this.copyExtra);
		if (beat.legend?.length) {
			const legend = DOM.append(this.copyExtra, DOM.$('.unwrapped-fireworks-legend'));
			for (const item of beat.legend) {
				const entry = DOM.append(legend, DOM.$('span.unwrapped-fireworks-legend-item'));
				const swatch = DOM.append(entry, DOM.$('span.unwrapped-fireworks-swatch'));
				if (item.glyph) {
					swatch.textContent = item.glyph;
					swatch.classList.add('glyph');
					swatch.style.color = item.ink;
					swatch.style.fontFamily = this.context.codeFont;
				} else {
					swatch.style.backgroundColor = item.ink;
				}
				DOM.append(entry, DOM.$('span.unwrapped-fireworks-legend-name')).textContent = item.name;
				const value = DOM.append(entry, DOM.$('span.unwrapped-fireworks-legend-value'));
				value.textContent = item.value;
				value.style.fontFamily = this.context.codeFont;
			}
		}
		this.copyExtra.hidden = !beat.legend?.length;
	}

	private updateCopy(run: IRun): void {
		if (!run.layout.copy || this.clock < run.textAt) {
			return;
		}
		if (!this.copy.classList.contains('visible')) {
			this.copy.classList.add('visible');
		}
		const title = run.beat.title;
		if (run.typed < title.length) {
			const typed = Math.min(title.length, Math.floor((this.clock - run.textAt) * 42));
			if (typed !== run.typed) {
				run.typed = typed;
				this.copyText.textContent = title.slice(0, typed);
			}
			if (typed >= title.length) {
				this.copy.classList.add('complete');
			}
		}
	}

	private showBoard(run: IRun): void {
		const board = run.layout.board;
		const stats = run.beat.board;
		if (!board || !stats) {
			return;
		}
		run.boardShown = true;
		this.boardStore.clear();
		const header = DOM.append(this.board, DOM.$('.unwrapped-fireworks-board-header'));
		header.style.left = `${board.left}px`;
		header.style.top = `${board.top}px`;
		const eyebrow = DOM.append(header, DOM.$('.unwrapped-fireworks-label'));
		eyebrow.textContent = run.beat.label;
		eyebrow.style.color = this.palette.highContrast ? '' : run.beat.ink;
		const heading = DOM.append(header, DOM.$('h2.unwrapped-fireworks-board-title'));
		heading.textContent = run.beat.title;
		heading.style.fontSize = `${board.titleSize}px`;
		stats.forEach((stat, i) => {
			const item = board.items[i];
			const button = DOM.append(this.board, DOM.$<HTMLButtonElement>('button.unwrapped-fireworks-total'));
			button.type = 'button';
			button.setAttribute('aria-label', localize('unwrapped.fireworks.total', "{0}: {1}. Launch it again", stat.label, stat.value));
			button.style.left = `${item.left}px`;
			button.style.top = `${item.top}px`;
			button.style.width = `${item.width}px`;
			button.style.height = `${item.height}px`;
			const label = DOM.append(button, DOM.$('span.unwrapped-fireworks-total-label'));
			label.textContent = stat.label;
			label.style.top = `${item.labelTop - item.top}px`;
			this.boardStore.add(DOM.addDisposableListener(button, DOM.EventType.CLICK, () => this.relaunch(i)));
			this.totals.push(button);
		});
		const share = this.shareHost = DOM.append(this.board, DOM.$('.unwrapped-fireworks-share'));
		share.style.left = `${board.left}px`;
		share.style.top = `${board.shareTop}px`;
		this.boardStore.add(this.context.renderShareActions(share, {
			poster: fireworksPoster(this.context.year, this.context.codeFont, this.context.uiFont, this.context.logoImage),
			onReplay: () => {
				this.restart();
				this.focus();
			},
		}));
		this.boardStore.add(toDisposable(() => {
			DOM.clearNode(this.board);
			this.totals = [];
			this.shareHost = undefined;
		}));
		this.board.classList.add('visible');
		this.sky.hint = this.width < 640
			? localize('unwrapped.fireworks.hintShort', "// Type or click to launch")
			: localize('unwrapped.fireworks.hint', "// Type anything, or click the sky, to launch your own");
	}

	/** Takes the finale board down. Focus on it moves to the sky, unless the caller puts it back on a rebuilt board. */
	private hideBoard(keepFocus = false): void {
		if (!this.board.classList.contains('visible')) {
			return;
		}
		const focused = DOM.isAncestorOfActiveElement(this.board);
		this.boardStore.clear();
		this.board.classList.remove('visible');
		if (focused && !keepFocus) {
			this.stage.focus();
		}
	}

	/** The finale's controls in tab order: each total, then the share actions. */
	private boardControls(): HTMLElement[] {
		const bar = this.shareHost?.firstElementChild;
		return [...this.totals, ...(bar ? Array.from(bar.children).filter(DOM.isHTMLElement) : [])];
	}

	/** The index of the finale control with keyboard focus, or -1. */
	private boardFocus(): number {
		const active = DOM.getActiveElement();
		return DOM.isHTMLElement(active) ? this.boardControls().indexOf(active) : -1;
	}
}

export const unwrappedFireworks: IUnwrappedExperienceDescriptor = {
	id: 'fireworks',
	label: localize('unwrapped.fireworks.label', "Fireworks"),
	description: localize('unwrapped.fireworks.description', "Every number launches from a cursor and bursts into sparks of code. Click anywhere to launch another."),
	create: (instantiationService, container, context) => instantiationService.createInstance(UnwrappedFireworks, container, context),
};
