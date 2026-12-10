/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedCrowd.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedDay, IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor, UnwrappedCanvas, UnwrappedLoop, unwrappedRandom } from './unwrappedCelebration.js';
import { ICrowdBeat, crowdActiveDays, crowdBeats, crowdDayAnnouncement, crowdDayDetails, crowdFlagLabels, crowdStreakIsFinale } from './unwrappedCrowdBeats.js';
import { CrowdCursor, CrowdLine, CrowdScene, ICrowdPoint, ICrowdRect, ICrowdTextStyle } from './unwrappedCrowdScene.js';
import { CrowdIcon, crowdAudience, crowdCalendar, crowdRing, crowdShape, crowdSpiral, drawCrowdIcon, ICrowdCalendar } from './unwrappedCrowdShapes.js';

/** The text a beat shows: a label, the number the crowd types, a title and a caption. */
interface ICrowdBlock {
	readonly eyebrow?: CrowdLine;
	readonly value?: CrowdLine;
	readonly title?: CrowdLine;
	readonly captions: readonly CrowdLine[];
	readonly rect: ICrowdRect;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function inflate(rect: ICrowdRect, by: number): ICrowdRect {
	return { x: rect.x - by, y: rect.y - by, width: rect.width + by * 2, height: rect.height + by * 2 };
}

/**
 * Cursor Crowd: every day you showed up is a colored text cursor with a name flag, like a collaborator in a shared
 * editor. The crowd arrives day by day, fills your calendar, types your numbers one character per day, does stadium
 * waves, surrounds your busiest day, spells your top language and your verdict, and settles back into your year next to
 * the totals. Pointer and keys play with it: scatter it, gather it, start waves, visit any day.
 */
class UnwrappedCrowd extends Disposable implements IUnwrappedExperience {
	readonly moments: readonly string[];
	readonly help: readonly string[];
	private readonly element: HTMLElement;
	private readonly canvas: UnwrappedCanvas;
	private readonly loop: UnwrappedLoop;
	private readonly scene: CrowdScene;
	private readonly cursors: readonly CrowdCursor[];
	private readonly byDay = new Map<number, CrowdCursor>();
	private readonly beats: readonly ICrowdBeat[];
	private readonly shareHost: HTMLElement;
	private readonly share = this._register(new MutableDisposable());
	private readonly random = unwrappedRandom(2026);
	private beat = 0;
	private beatStartedAt = 0;
	private autoplay = true;
	private reduced: boolean;
	private started = false;
	private width = 0;
	private height = 0;
	private pointer: { x: number; y: number; at: number; time: number } | undefined;
	/** When someone last pressed a key or moved the pointer, in scene time. A crowd left alone settles down. */
	private inputAt = Number.NEGATIVE_INFINITY;
	private gatherAllowed = false;
	/** What someone typed for the crowd to spell, and where everyone stood before, to go back to. */
	private word = '';
	private wordLine: CrowdLine | undefined;
	private wordUntil = 0;
	private wordEndsAt = Number.POSITIVE_INFINITY;
	/** What screen readers hear once the crowd has spelled the word. */
	private wordSaid = '';
	private beforeWord: Map<CrowdCursor, { readonly x: number; readonly y: number; readonly scale: number; readonly stiffness: number; readonly wander: number; readonly pinned: boolean; readonly detail: boolean; readonly orbit: CrowdCursor['orbit'] }> | undefined;

	constructor(container: HTMLElement, private readonly context: IUnwrappedExperienceContext) {
		super();
		const year = context.year;
		this.element = DOM.append(container, DOM.$('.unwrapped-crowd'));
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'application');
		this.element.setAttribute('aria-label', localize('unwrapped.crowd.aria', "Cursor Crowd: every day you showed up is a cursor. Press Space for the next number."));
		this._register(toDisposable(() => this.element.remove()));
		this.canvas = this._register(new UnwrappedCanvas(this.element, 'unwrapped-crowd-canvas'));
		this.shareHost = DOM.append(this.element, DOM.$('.unwrapped-crowd-share'));
		this.shareHost.style.display = 'none';
		this.scene = new CrowdScene({ code: context.codeFont, ui: context.uiFont }, this.canvas.context);

		const active = crowdActiveDays(year);
		const maxLevel = Math.max(0.0001, ...active.map(day => day.level));
		const cursors = active.map((day, order) => {
			const cursor = new CrowdCursor(day, order, new Date(day.date).getMonth() % 6, crowdFlagLabels(day), crowdDayDetails(day), 0.86 + 0.42 * day.level / maxLevel, this.random());
			this.byDay.set(day.index, cursor);
			return cursor;
		});
		this.cursors = cursors;
		this.scene.setCursors(cursors);
		this.beats = crowdBeats(year, active);
		this.moments = this.beats.map(beat => beat.id);
		this.help = [
			localize('unwrapped.crowd.help.idea', "Every cursor is a day you showed up, with its date on its flag. The crowd types your numbers, one character per day, and cheers."),
			localize('unwrapped.crowd.help.keys', "Press Space for the next number. Left Arrow and Right Arrow go back and forth and stop the autoplay. Home plays from the start, and End goes to your totals."),
			localize('unwrapped.crowd.help.days', "Up Arrow and Down Arrow visit your days one at a time and read each day's counts, and the crowd gathers around the day you're on. Enter starts a wave from it. Escape stops visiting."),
			localize('unwrapped.crowd.help.pointer', "With a pointer, move fast to scatter the crowd, hold still to gather it, click for a wave, and hover a cursor to see that day."),
			localize('unwrapped.crowd.help.spell', "Type letters or numbers and the crowd spells them. Backspace takes one away, and Escape sends everyone back."),
		];

		this.loop = this._register(new UnwrappedLoop(this.element, (_time, delta) => this.tick(delta)));
		this.reduced = context.reducedMotion.get();
		this._register(autorun(reader => {
			this.scene.setColors(context.colors.read(reader));
			this.draw();
		}));
		this._register(autorun(reader => {
			const reduced = context.reducedMotion.read(reader);
			if (reduced === this.reduced) {
				return;
			}
			this.reduced = reduced;
			if (reduced && this.started) {
				this.autoplay = false;
				this.loop.stop();
				this.enter(this.beat, true);
			}
		}));
		this.registerInput();
	}

	// #region Lifecycle

	layout(width: number, height: number): void {
		width = Math.max(1, width);
		height = Math.max(1, height);
		if (this.started && width === this.width && height === this.height) {
			return;
		}
		this.width = width;
		this.height = height;
		this.canvas.resize(width, height);
		this.scene.layout(this.canvas.width, this.canvas.height);
		if (!this.started) {
			this.started = true;
			this.restart();
		} else {
			// The composition follows the new size at once; autoplay carries on where it was in the beat, and a share
			// button with focus keeps it.
			const elapsed = this.scene.time - this.beatStartedAt;
			const shareFocus = this.shareButtonIndex();
			this.enter(this.beat, true);
			this.beatStartedAt = this.scene.time - elapsed;
			const button = shareFocus >= 0 ? this.shareHost.firstElementChild?.children[shareFocus] : undefined;
			if (DOM.isHTMLElement(button)) {
				button.focus();
			}
			this.wake();
		}
	}

	focus(): void {
		this.element.focus();
	}

	restart(): void {
		if (!this.started || !this.beats.length) {
			return;
		}
		this.scene.inspected = undefined;
		this.scene.hovered = undefined;
		if (this.reduced) {
			this.autoplay = false;
			this.enter(this.beats.length - 1, true);
			return;
		}
		this.autoplay = true;
		this.enter(0, false);
	}

	setVisible(visible: boolean): void {
		this.loop.setVisible(visible);
	}

	showMoment(moment: string): boolean {
		const index = this.beats.findIndex(beat => beat.id === moment);
		if (index < 0) {
			return false;
		}
		this.autoplay = false;
		this.loop.stop();
		this.enter(index, true);
		return true;
	}

	/** Advances the scene one frame. Returns false once nothing moves, which stops the loop. */
	private tick(delta: number): boolean {
		const scene = this.scene;
		const pointer = this.pointer;
		const beat = this.beats[this.beat];
		// Left alone, the crowd settles: a few seconds after the beat ends and the last key or pointer move, the
		// fidgeting, hops and carousels ease to a stop, and so does the loop. Autoplay and spelling keep it lively.
		const steering = this.autoplay && this.beat < this.beats.length - 1;
		const quiet = !steering && !this.beforeWord && scene.time - Math.max(this.inputAt, this.beatStartedAt + (beat?.duration ?? 0)) > 4000;
		scene.lively = quiet ? Math.max(0, scene.lively - delta / 1500) : Math.min(1, scene.lively + delta / 400);
		if (!this.gatherAllowed || this.beforeWord || this.reduced) {
			scene.gather = undefined;
		} else if (pointer && scene.time - pointer.time > 380) {
			scene.gather = { x: pointer.x, y: pointer.y };
		} else if (scene.inspected && !pointer) {
			// The keyboard's way to gather: the crowd comes around the day being visited.
			scene.gather = { x: scene.inspected.x, y: scene.inspected.y };
		}
		if (this.beforeWord) {
			// The beat waits while the crowd spells: autoplay and the beat's own timeline both hold.
			this.beatStartedAt += delta;
			scene.delayEvents(delta);
		}
		const busy = scene.step(delta);
		if (this.beforeWord) {
			if (scene.time > this.wordUntil) {
				this.finishWord();
			} else if (scene.time > this.wordEndsAt) {
				this.endWord();
			}
		}
		if (steering && beat && scene.time - this.beatStartedAt >= beat.duration) {
			this.enter(this.beat + 1, false);
			const next = this.beats[this.beat];
			if (next.id === 'verdict' || next.kind === 'finale') {
				this.context.announce(next.text);
			}
			this.draw();
			return true;
		}
		this.draw();
		const pointerAwake = !!pointer && scene.time - pointer.time < 2500;
		return busy || pointerAwake || !!this.beforeWord || steering;
	}

	private wake(): void {
		if (this.reduced) {
			this.scene.settle();
			this.draw();
		} else if (!this.loop.running) {
			this.loop.start();
		}
	}

	private draw(): void {
		if (this.started) {
			this.scene.draw(this.canvas.context);
		}
	}

	// #endregion

	// #region Input

	private registerInput(): void {
		const element = this.element;
		this._register(DOM.addDisposableListener(element, DOM.EventType.KEY_DOWN, e => this.onKeyDown(new StandardKeyboardEvent(e))));
		this._register(DOM.addDisposableListener(element, DOM.EventType.FOCUS, () => {
			this.scene.focusVisible = element.matches(':focus-visible');
			this.draw();
		}));
		this._register(DOM.addDisposableListener(element, DOM.EventType.BLUR, () => {
			this.scene.focusVisible = false;
			this.draw();
		}));
		this._register(DOM.addDisposableListener(this.canvas.element, DOM.EventType.POINTER_MOVE, e => this.onPointerMove(e)));
		this._register(DOM.addDisposableListener(this.canvas.element, DOM.EventType.POINTER_DOWN, e => this.onPointerDown(e)));
		this._register(DOM.addDisposableListener(this.canvas.element, DOM.EventType.POINTER_LEAVE, () => {
			this.pointer = undefined;
			this.scene.gather = undefined;
			this.scene.hovered = undefined;
			this.wake();
		}));
	}

	private point(e: PointerEvent): ICrowdPoint {
		return { x: e.offsetX, y: e.offsetY };
	}

	private onPointerMove(e: PointerEvent): void {
		const scene = this.scene;
		const point = this.point(e);
		const previous = this.pointer;
		const now = e.timeStamp;
		if (previous && !this.reduced) {
			const speed = Math.hypot(point.x - previous.x, point.y - previous.y) / Math.max(8, now - previous.at);
			if (speed > 1.1) {
				scene.scatter(point, speed);
			}
		}
		this.pointer = { x: point.x, y: point.y, at: now, time: scene.time };
		this.inputAt = scene.time;
		scene.gather = undefined;
		const hovered = scene.cursorAt(point);
		if (hovered !== scene.hovered) {
			scene.hovered = hovered;
			if (this.reduced) {
				this.wake();
			}
		}
		if (!this.reduced) {
			this.wake();
		}
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.button !== 0) {
			return;
		}
		this.scene.focusVisible = false;
		this.inputAt = this.scene.time;
		const point = this.point(e);
		if (this.reduced) {
			this.revealAround(point);
		} else {
			this.scene.waveFrom(point);
		}
		this.wake();
	}

	/** Without motion, a wave becomes the flags around a point opening, nearest first, none covering another. */
	private revealAround(point: ICrowdPoint): void {
		const radius = 150 * this.scene.unit;
		const near = this.cursors
			.filter(cursor => cursor.appear > 0.5 && Math.hypot(cursor.x - point.x, cursor.y - point.y) < radius)
			.sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y));
		for (const cursor of this.cursors) {
			cursor.pinned = cursor.star;
		}
		this.pinApart(near, 10);
	}

	private onKeyDown(e: StandardKeyboardEvent): void {
		// Keys on the share buttons belong to the buttons, and the second key of a chord belongs to the workbench.
		if (e.ctrlKey || e.metaKey || e.altKey || e.target !== this.element || this.context.isChordPending()) {
			return;
		}
		const scene = this.scene;
		const key = e.browserEvent.key;
		let handled = true;
		if (key.length === 1 && /[\p{L}\p{N}]/u.test(key)) {
			handled = this.spell(key);
		} else {
			switch (e.keyCode) {
				case KeyCode.Space:
					// A space belongs to a word being typed; otherwise Space goes to the next number.
					if (this.beforeWord && this.word && !this.reduced) {
						this.spell(' ');
					} else {
						this.go(this.beat < this.beats.length - 1 ? this.beat + 1 : 0, this.autoplay);
					}
					break;
				case KeyCode.Backspace:
					handled = !!this.beforeWord && this.spell(undefined);
					break;
				case KeyCode.RightArrow:
					this.go(Math.min(this.beats.length - 1, this.beat + 1), false);
					break;
				case KeyCode.LeftArrow:
					this.go(Math.max(0, this.beat - 1), false);
					break;
				case KeyCode.Home:
					if (this.reduced) {
						this.go(0, false);
					} else {
						this.restart();
						this.context.announce(this.beats[this.beat]?.text ?? '');
					}
					break;
				case KeyCode.End:
					this.go(this.beats.length - 1, false);
					break;
				case KeyCode.UpArrow:
				case KeyCode.DownArrow:
					this.visit(e.keyCode === KeyCode.DownArrow ? 1 : -1);
					break;
				case KeyCode.Enter: {
					const from = scene.inspected ?? { x: this.width / 2, y: this.height / 2 };
					if (this.reduced) {
						this.revealAround({ x: from.x, y: from.y });
					} else {
						scene.waveFrom({ x: from.x, y: from.y });
					}
					break;
				}
				case KeyCode.Escape:
					handled = !!scene.inspected || !!this.beforeWord;
					scene.inspected = undefined;
					scene.gather = undefined;
					this.endWord();
					break;
				default:
					handled = false;
			}
		}
		if (handled) {
			e.preventDefault();
			e.stopPropagation();
			this.inputAt = scene.time;
			scene.focusVisible = this.element.matches(':focus-visible');
			this.wake();
			this.draw();
		}
	}

	/** Goes to a beat, announcing it. */
	private go(index: number, autoplay: boolean): void {
		const beat = this.beats[index];
		if (!beat) {
			return;
		}
		this.autoplay = autoplay && !this.reduced;
		this.enter(index, this.reduced);
		this.context.announce(beat.text);
	}

	/** Visits the previous or next day: its flag opens with the day's counts. */
	private visit(direction: 1 | -1): void {
		const scene = this.scene;
		const visible = this.cursors.filter(cursor => cursor.appearTo > 0);
		if (!visible.length) {
			return;
		}
		const current = scene.inspected;
		let next: CrowdCursor;
		if (!current || !visible.includes(current)) {
			// Start from the busiest day, if this beat shows it.
			const busiest = this.context.year.busiestDay;
			const start = busiest && this.byDay.get(busiest.index);
			next = start && visible.includes(start) ? start : visible[0];
		} else {
			const index = visible.indexOf(current);
			next = visible[(index + direction + visible.length) % visible.length];
		}
		scene.inspected = next;
		this.context.announce(crowdDayAnnouncement(next.day, this.context.year.hasChat));
	}

	/** Adds a character to the word the crowd spells, or takes the last one away. Returns whether it spelled. */
	private spell(change: string | undefined): boolean {
		const scene = this.scene;
		const kind = this.beats[this.beat]?.kind;
		if (kind === 'first' || kind === 'crowd' || !this.cursors.length) {
			return false;
		}
		if (!this.beforeWord) {
			// The beat finishes at once, its text complete, so the crowd spells from where the beat ends, without the
			// beat's own cheer.
			scene.flushEvents();
			for (const cursor of this.cursors) {
				cursor.jumps.length = 0;
				cursor.flagUntil = 0;
			}
			this.beforeWord = new Map(this.cursors.map(cursor => [cursor, { x: cursor.homeX, y: cursor.homeY, scale: cursor.restScale, stiffness: cursor.restStiffness, wander: cursor.restWander, pinned: cursor.pinned, detail: cursor.detail, orbit: cursor.orbit }]));
		}
		this.wordEndsAt = Number.POSITIVE_INFINITY;
		this.word = change === undefined ? this.word.slice(0, -1) : (this.word + change).slice(-12);
		if (this.wordLine) {
			this.wordLine.selectedAt = scene.time - 200;
			this.wordLine = undefined;
		}
		if (!this.word.trim()) {
			this.endWord();
			return true;
		}
		const unit = scene.unit;
		const word = this.word;
		const textBottom = scene.focusRect ? scene.focusRect.y + scene.focusRect.height : this.height * 0.4;
		const area = { x: this.margin, y: Math.max(this.height * 0.38, textBottom + 16 * unit), width: this.width - this.margin * 2, height: 0 };
		const height = this.height - area.y - 24 * unit;
		let x: number;
		let top: number;
		let shape: { readonly points: readonly ICrowdPoint[]; readonly step: number };
		if (/^(vs ?code|code)$/i.test(word.trim())) {
			// Typing the product's name makes the crowd form the VS Code logo out of your days.
			const size = Math.min(height * 0.94, area.width);
			x = area.x + (area.width - size) / 2;
			top = area.y + (height - size) / 2;
			shape = crowdShape(size, size, this.cursors.length, context => drawCrowdIcon(context, 'logo', size));
			this.wordSaid = localize('unwrapped.crowd.logo', "Your crowd made the VS Code logo.");
		} else {
			const style = { family: 'code', size: 100, weight: 700 } as const;
			const size = this.fit(word, 'code', 700, area.width, height * 0.82);
			const width = scene.measure({ ...style, size }, word);
			// A deliberately centered focal word.
			x = area.x + (area.width - width) / 2;
			const baseline = area.y + height / 2 + size * 0.34;
			const line = this.wordLine = scene.addLine(word, { family: 'code', size, weight: 700, tone: 'fg' }, x, baseline, 'shape');
			line.faint = true;
			scene.suggest(line);
			if (this.reduced) {
				// Without motion there is no wait: the word is written at once.
				scene.accept(line);
			}
			top = baseline - size * 0.82;
			shape = crowdShape(width + 4, size * 1.02, this.cursors.length, context => {
				context.font = scene.font({ family: 'code', size, weight: 700 });
				context.textBaseline = 'alphabetic';
				context.fillText(word, 0, baseline - top);
			});
			this.wordSaid = localize('unwrapped.crowd.spelled', "The crowd spelled {0}.", word);
		}
		const count = this.cursors.length;
		const chosen = new Set<CrowdCursor>();
		shape.points.forEach((_, i) => chosen.add(this.cursors[Math.min(count - 1, Math.round(i * (count - 1) / Math.max(1, shape.points.length - 1)))]));
		const spellers = this.cursors.filter(cursor => chosen.has(cursor));
		const scale = clamp(shape.step * 1.7 * 0.74 / scene.caret, 0.5, 1.3);
		spellers.forEach((cursor, index) => {
			const point = shape.points[index];
			cursor.rest(scale, 90, 0);
			cursor.goHome(x + point.x, top + point.y, 90, index * 2, scene.time);
			// Spellers leave any carousel and fold their flags, so the letters read.
			cursor.orbit = undefined;
			cursor.pinned = false;
			cursor.detail = false;
		});
		for (const [cursor, home] of this.beforeWord) {
			if (!chosen.has(cursor)) {
				cursor.rest(home.scale, home.stiffness, home.wander);
				cursor.goHome(home.x, home.y, home.stiffness, 0, scene.time);
				cursor.pinned = home.pinned;
				cursor.detail = home.detail;
				cursor.orbit = home.orbit;
			}
		}
		this.wordUntil = scene.time + 2600;
		if (this.reduced) {
			// Without motion the word is already written, so it is announced right away.
			this.context.announce(this.wordSaid);
		}
		this.wake();
		return true;
	}

	/** The word is done: accepted like a suggestion, cheered, and everyone goes back to where they were. */
	private finishWord(): void {
		const scene = this.scene;
		this.wordUntil = Number.POSITIVE_INFINITY;
		this.wordEndsAt = scene.time + 1100;
		// A letter typed during the cheer starts a new word.
		this.word = '';
		if (this.wordLine) {
			scene.accept(this.wordLine);
		}
		if (this.wordSaid) {
			this.context.announce(this.wordSaid);
		}
		scene.cheer(700);
	}

	/** Sends everyone back from spelling to where the beat had them. */
	private endWord(): void {
		const before = this.beforeWord;
		if (!before) {
			return;
		}
		const scene = this.scene;
		this.beforeWord = undefined;
		this.word = '';
		this.wordEndsAt = Number.POSITIVE_INFINITY;
		if (this.wordLine) {
			this.wordLine.selectedAt = scene.time;
			this.wordLine = undefined;
		}
		for (const [cursor, home] of before) {
			cursor.rest(home.scale, home.stiffness, home.wander);
			cursor.goHome(home.x, home.y, Math.max(home.stiffness, 30), 0, scene.time);
			cursor.pinned = home.pinned;
			cursor.detail = home.detail;
			// Back into the carousel where it is now.
			cursor.orbit = home.orbit;
		}
		scene.at(900, () => {
			for (const [cursor, home] of before) {
				if (!cursor.held && !this.beforeWord) {
					cursor.stiffness = home.stiffness;
				}
			}
		});
		this.wake();
	}

	// #endregion

	// #region Layout helpers

	private get margin(): number {
		return Math.round(clamp(this.width * 0.075, 24, 120));
	}

	private get top(): number {
		return Math.round(Math.max(64, this.height * 0.12));
	}

	private get wide(): boolean {
		return this.width >= 720;
	}

	/** The largest font size up to `max` at which `text` fits in `width`. */
	private fit(text: string, family: 'code' | 'ui', weight: number, width: number, max: number): number {
		const measured = this.scene.measure({ family, size: 100, weight }, text);
		return Math.max(12, Math.floor(Math.min(max, measured > 0 ? width / measured * 100 : max)));
	}

	/** Wraps text to `width`, then narrows the lines while the count stays the same, so the last line isn't a lone word. */
	private wrap(text: string, style: ICrowdTextStyle, width: number): string[] {
		const lines = this.greedyWrap(text, style, width);
		if (lines.length < 2) {
			return lines;
		}
		let low = width * 0.5;
		let high = width;
		for (let i = 0; i < 12; i++) {
			const middle = (low + high) / 2;
			if (this.greedyWrap(text, style, middle).length > lines.length) {
				low = middle;
			} else {
				high = middle;
			}
		}
		return this.greedyWrap(text, style, high);
	}

	private greedyWrap(text: string, style: ICrowdTextStyle, width: number): string[] {
		// A separator such as a middle dot stays at the end of the line before it, never starting the next one.
		const words: string[] = [];
		for (const word of text.split(' ')) {
			if (words.length && !/[\p{L}\p{N}]/u.test(word)) {
				words[words.length - 1] += ` ${word}`;
			} else {
				words.push(word);
			}
		}
		const lines: string[] = [];
		let line = '';
		for (const word of words) {
			const candidate = line ? `${line} ${word}` : word;
			if (line && this.scene.measure(style, candidate) > width) {
				lines.push(line);
				line = word;
			} else {
				line = candidate;
			}
		}
		if (line) {
			lines.push(line);
		}
		return lines;
	}

	/** Where a cursor typing on a line sits: centered on the text, from ascender to descender. */
	private caretY(line: CrowdLine): number {
		return line.y - line.style.size * 0.33;
	}

	private caretScale(line: CrowdLine): number {
		return line.style.size * 0.98 / this.scene.caret;
	}

	/** Lays out a beat's text from the top of `area`: label, number, title and caption. Nothing is typed yet. */
	private block(beat: ICrowdBeat, area: ICrowdRect, valueMax: number): ICrowdBlock {
		const scene = this.scene;
		const unit = scene.unit;
		const x = area.x;
		let y = area.y;
		let right = x;
		let eyebrow: CrowdLine | undefined;
		let value: CrowdLine | undefined;
		let title: CrowdLine | undefined;
		const captions: CrowdLine[] = [];
		if (beat.eyebrow) {
			const size = Math.max(12, Math.round(14 * unit));
			y += size;
			eyebrow = scene.addLine(beat.eyebrow, { family: 'ui', size, weight: 600, tone: 'muted' }, x, y);
			right = Math.max(right, x + eyebrow.width);
			y += size * 0.5;
		}
		if (beat.value) {
			const size = this.fit(beat.value, 'code', 600, area.width, valueMax);
			y += size * 0.84;
			value = scene.addLine(beat.value, { family: 'code', size, weight: 600, tone: 'fg' }, x, y);
			right = Math.max(right, x + value.width);
			y += size * 0.2;
		}
		if (beat.title) {
			const size = this.fit(beat.title, 'ui', 600, area.width, Math.round(40 * unit));
			y += size * 1.08;
			title = scene.addLine(beat.title, { family: 'ui', size, weight: 600, tone: 'fg' }, x, y);
			right = Math.max(right, x + title.width);
			y += size * 0.28;
		}
		if (beat.caption) {
			const style: ICrowdTextStyle = { family: 'ui', size: Math.max(13, Math.round(18 * unit)), weight: 400, tone: 'fg' };
			for (const text of this.wrap(beat.caption, style, Math.min(area.width * 0.96, 620 * unit))) {
				y += style.size * 1.42;
				const line = scene.addLine(text, style, x, y);
				right = Math.max(right, x + line.width);
				captions.push(line);
			}
		}
		return { eyebrow, value, title, captions, rect: { x, y: area.y, width: right - x, height: y - area.y + 8 * unit } };
	}

	/** The upper left, where most beats put their text. */
	private textArea(width = this.wide ? this.width * 0.58 : this.width - this.margin * 2): ICrowdRect {
		return { x: this.margin, y: this.top, width: Math.min(width, this.width - this.margin * 2), height: this.height * 0.6 };
	}

	/** Seats cursors loosely around the text, months running left to right. */
	private seatAudience(cursors: readonly CrowdCursor[], avoid: readonly ICrowdRect[], area?: ICrowdRect, wander = 60): void {
		const unit = this.scene.unit;
		// Flags open to the right of their cursors, so the right edge keeps room for them.
		const flagRoom = 58 * Math.max(unit, 0.9);
		const stage = area ?? { x: 18 * unit, y: 50 * unit, width: this.width - 18 * unit * 2 - flagRoom, height: this.height - 68 * unit };
		const switcher = { x: 0, y: 0, width: 232, height: 52 };
		const homes = crowdAudience(cursors.length, stage, [...avoid, switcher], 7 + this.beat);
		cursors.forEach((cursor, index) => {
			const home = homes[index] ?? { x: this.width / 2, y: this.height - 30 * unit };
			cursor.rest(1.2, 6, wander);
			cursor.goHome(home.x, home.y, 6, this.random() * 260, this.scene.time);
		});
	}

	// #endregion

	// #region Typing

	/**
	 * Types a line one character at a time, each by its typist: the typist flies in, grows to the height of the text,
	 * types, moves one character along and goes back to its spot. A typist with several characters in a row stays on.
	 */
	private typeLine(line: CrowdLine, typists: readonly (CrowdCursor | undefined)[], start: number, interval: number): number {
		const scene = this.scene;
		const scale = this.caretScale(line);
		const y = this.caretY(line);
		const pad = 3 * scene.unit;
		const count = line.text.length;
		let i = 0;
		while (i < count) {
			const typist = typists[i];
			let last = i;
			while (last + 1 < count && typists[last + 1] === typist) {
				last++;
			}
			const first = i;
			const at = start + first * interval;
			if (typist) {
				const flyFrom = Math.max(0, at - 420);
				scene.at(flyFrom, () => {
					typist.front = true;
					typist.appearTo = 1;
					typist.scaleTo = scale;
					typist.dimTo = 0;
					typist.openFlag(Number.POSITIVE_INFINITY);
					scene.moveTo(typist, line.offset(first) + pad, y, Math.max(140, at - flyFrom));
				});
			}
			for (let k = first; k <= last; k++) {
				scene.at(start + k * interval, () => {
					scene.typeNext(line);
					if (typist) {
						scene.moveTo(typist, line.offset(k + 1) + pad, y, 80);
					}
				});
			}
			if (typist) {
				scene.at(start + last * interval + 130, () => this.sendHome(typist));
			}
			i = last + 1;
		}
		return start + count * interval;
	}

	/** Types a line by a relay of the nearest cursors, one character each. */
	private relay(line: CrowdLine, start: number, interval = 38): number {
		const scene = this.scene;
		const lead = 360;
		const base = Math.max(0, start - lead);
		scene.at(base, () => {
			const y = this.caretY(line);
			const used = new Set<CrowdCursor>();
			const typists: (CrowdCursor | undefined)[] = [];
			for (let i = 0; i < line.text.length; i++) {
				if (line.text[i] === ' ') {
					typists.push(undefined);
					continue;
				}
				const typist = this.nearest(line.offset(i), y, used);
				if (typist) {
					used.add(typist);
				}
				typists.push(typist);
			}
			this.typeLine(line, typists, start - base, interval);
		});
		return start + line.text.length * interval;
	}

	private nearest(x: number, y: number, used: ReadonlySet<CrowdCursor>): CrowdCursor | undefined {
		let best: CrowdCursor | undefined;
		let distance = Number.POSITIVE_INFINITY;
		for (const cursor of this.cursors) {
			if (cursor.appearTo <= 0 || cursor.front || cursor.held || cursor.dimTo > 0.5 || used.has(cursor)) {
				continue;
			}
			const d = Math.hypot(cursor.x - x, cursor.y - y);
			if (d < distance) {
				distance = d;
				best = cursor;
			}
		}
		return best;
	}

	/** Keeps the flags of the busiest days open, so the crowd shows its biggest days by name. Flags never cover each other. */
	private pinBusiest(cursors: readonly CrowdCursor[], score: (cursor: CrowdCursor) => number, share: number): void {
		const ranked = [...cursors].sort((a, b) => score(b) - score(a) || a.order - b.order);
		const candidates = ranked.slice(0, Math.round(ranked.length * share));
		this.pinApart(candidates, candidates.length);
	}

	/** Opens the flags of the year's milestones, each naming what it was: day one, the busiest day and the streak. */
	private pinMilestones(): void {
		const year = this.context.year;
		const n = formatUnwrappedNumber;
		const milestones: [CrowdCursor | undefined, string][] = [];
		const busiest = year.busiestDay ? this.byDay.get(year.busiestDay.index) : undefined;
		if (busiest) {
			milestones.push([busiest, localize('unwrapped.crowd.milestone.busiest', "{0}: busiest day", busiest.labels.date)]);
		}
		const streak = year.streak && year.streak.length > 1 ? this.byDay.get(year.streak.start) : undefined;
		if (streak && year.streak) {
			const length = n(year.streak.length);
			milestones.push([streak, crowdStreakIsFinale(year)
				? localize('unwrapped.crowd.milestone.streak', "{0}: {1} days in a row", streak.labels.date, length)
				: localize('unwrapped.crowd.milestone.chatStreak', "{0}: {1} chat days in a row", streak.labels.date, length)]);
		}
		const first = this.cursors[0];
		if (first) {
			milestones.push([first, localize('unwrapped.crowd.milestone.first', "{0}: day one", first.labels.date)]);
		}
		const pinned: CrowdCursor[] = [];
		for (const [cursor, note] of milestones) {
			if (cursor && !pinned.includes(cursor)) {
				this.scene.setNote(cursor, note);
				cursor.flagBoost = 1.3 / cursor.size;
				pinned.push(cursor);
			}
		}
		this.pinApart(pinned, pinned.length);
	}

	/** Opens the flag of each month's busiest day, which labels a calendar with real days. */
	private pinMonthly(cursors: readonly CrowdCursor[]): void {
		const best = new Map<number, CrowdCursor>();
		for (const cursor of cursors) {
			const month = new Date(cursor.day.date).getMonth();
			const current = best.get(month);
			if (!current || cursor.day.level > current.day.level) {
				best.set(month, cursor);
			}
		}
		this.pinApart([...best.values()].sort((a, b) => b.day.level - a.day.level), 12);
	}

	/** Pins flags in order of priority, skipping any whose flag would overlap one already open. */
	private pinApart(ranked: readonly CrowdCursor[], limit: number): void {
		const taken: ICrowdRect[] = [];
		const gap = 3 * this.scene.unit;
		for (const cursor of ranked) {
			if (taken.length >= limit) {
				break;
			}
			const bounds = inflate(this.scene.restingBounds(cursor), gap);
			if (!taken.some(other => bounds.x < other.x + other.width && other.x < bounds.x + bounds.width && bounds.y < other.y + other.height && other.y < bounds.y + bounds.height)) {
				taken.push(bounds);
				cursor.pinned = true;
			}
		}
	}

	/** A typist goes back to its spot in the formation, shrinking as it goes. */
	private sendHome(cursor: CrowdCursor): void {
		const scene = this.scene;
		scene.release(cursor);
		cursor.scaleTo = cursor.restScale;
		cursor.flagUntil = scene.time + 500;
		if (!cursor.star) {
			cursor.front = false;
		}
		cursor.stiffness = Math.max(cursor.restStiffness, 34);
		cursor.wander = 0;
		scene.at(900, () => {
			if (!cursor.held) {
				cursor.stiffness = cursor.restStiffness;
				cursor.wander = cursor.restWander;
			}
		});
	}

	/** Shows caption lines as ghost text, then accepts them, as Tab does. Returns when they were accepted. */
	private suggest(lines: readonly CrowdLine[], at: number): number {
		const scene = this.scene;
		scene.at(at, () => lines.forEach(line => scene.suggest(line)));
		scene.at(at + 520, () => lines.forEach(line => scene.accept(line)));
		return at + 520;
	}

	private show(line: CrowdLine | undefined, at: number): void {
		if (line) {
			this.scene.at(at, () => this.scene.show(line));
		}
	}

	// #endregion

	// #region Beats

	/** Starts a beat. Settled shows it complete and still, for stills and reduced motion. */
	private enter(index: number, settled: boolean): void {
		const scene = this.scene;
		const beat = this.beats[index];
		if (!beat) {
			return;
		}
		scene.clearEvents();
		this.beforeWord = undefined;
		this.word = '';
		this.wordLine = undefined;
		this.wordEndsAt = Number.POSITIVE_INFINITY;
		scene.gather = undefined;
		if (DOM.isAncestorOfActiveElement(this.shareHost)) {
			this.element.focus();
		}
		this.share.clear();
		this.shareHost.style.display = 'none';
		scene.selection = undefined;
		scene.focusRect = undefined;
		scene.flagMode = beat.flags ?? 'date';
		scene.dots = [];
		this.gatherAllowed = false;
		this.beat = index;
		this.beatStartedAt = scene.time;
		if (settled) {
			scene.lines.length = 0;
		} else {
			scene.deleteAll();
		}
		for (const cursor of this.cursors) {
			cursor.front = false;
			cursor.star = false;
			cursor.pinned = false;
			cursor.detail = false;
			cursor.inserted = false;
			cursor.dimTo = 0;
			cursor.blinkFrom = -1;
			cursor.flagUntil = 0;
			if (cursor.note) {
				scene.setNote(cursor, undefined);
			}
			cursor.flagBoost = 1;
			cursor.bare = false;
			cursor.weight = 1;
			cursor.orbit = undefined;
			cursor.jumps.length = 0;
			if (beat.kind !== 'first') {
				cursor.appearTo = 1;
			}
			if (cursor.held) {
				scene.release(cursor);
			}
		}
		switch (beat.kind) {
			case 'first': this.playFirst(beat); break;
			case 'crowd': this.playCrowd(beat); break;
			case 'busiest': this.playBusiest(beat); break;
			case 'streak': this.playStreak(beat); break;
			case 'dial': this.playDial(beat); break;
			case 'spell': this.playSpell(beat, settled); break;
			case 'finale': this.playFinale(beat); break;
			default: this.playChapter(beat); break;
		}
		// A day being visited that this beat hides stops being visited.
		if (scene.inspected && scene.inspected.appearTo <= 0) {
			scene.inspected = undefined;
		}
		if (settled) {
			scene.settle();
			this.draw();
		} else {
			this.wake();
		}
	}

	/** One cursor, the first day you showed up, blinks and types the year. */
	private playFirst(beat: ICrowdBeat): void {
		const scene = this.scene;
		const unit = scene.unit;
		const x = this.margin;
		const width = this.width - x * 2;
		const size = this.fit(beat.value ?? '', 'code', 600, width * 0.8, Math.min(this.height * 0.34, this.width * 0.22));
		const baseline = Math.round(this.height * 0.46 + size * 0.3);
		const value = scene.addLine(beat.value ?? '', { family: 'code', size, weight: 600, tone: 'fg' }, x, baseline);
		const titleSize = this.fit(beat.title ?? '', 'ui', 600, width, Math.round(36 * unit));
		const title = scene.addLine(beat.title ?? '', { family: 'ui', size: titleSize, weight: 600, tone: 'fg' }, x, baseline + size * 0.22 + titleSize * 1.3);
		scene.focusRect = inflate({ x, y: baseline - size * 0.85, width: Math.max(value.width, title.width), height: size * 1.07 + titleSize * 1.3 }, 12 * unit);
		for (const cursor of this.cursors) {
			cursor.appear = cursor.appearTo = 0;
			cursor.appearVelocity = 0;
			cursor.rest(1, 60, 0);
			cursor.x = cursor.homeX = this.width / 2;
			cursor.y = cursor.homeY = this.height / 2;
			cursor.vx = cursor.vy = 0;
		}
		const lone = this.cursors[0];
		if (!lone) {
			return;
		}
		const y = this.caretY(value);
		lone.x = lone.homeX = value.offset(0) + 3 * unit;
		lone.y = lone.homeY = y;
		lone.held = true;
		lone.scale = lone.scaleTo = this.caretScale(value);
		lone.appearTo = 1;
		lone.front = lone.star = lone.pinned = true;
		lone.blinkFrom = scene.time;
		scene.at(1060, () => lone.blinkFrom = -1);
		const interval = 200;
		for (let i = 0; i < value.text.length; i++) {
			scene.at(1060 + i * interval, () => {
				scene.typeNext(value);
				scene.moveTo(lone, value.offset(i + 1) + 3 * unit, y, 90);
			});
		}
		const typed = 1060 + value.text.length * interval;
		scene.at(typed + 100, () => lone.blinkFrom = scene.time);
		scene.at(typed + 400, () => scene.suggest(title));
		scene.at(typed + 1100, () => {
			scene.accept(title);
			lone.blinkFrom = -1;
		});
	}

	/** The year fills in: every day you showed up pops into its calendar cell, in order, then they do the wave. */
	private playCrowd(beat: ICrowdBeat): void {
		const scene = this.scene;
		const unit = scene.unit;
		const margin = this.margin;
		const year = this.context.year;
		const block = this.block(beat, this.textArea(), Math.min(this.height * 0.2, this.width * 0.13, 170 * unit));
		scene.focusRect = inflate(block.rect, 12 * unit);
		const calendarTop = block.rect.y + block.rect.height + 28 * unit;
		const calendar = crowdCalendar(year.year, year.days.length, { x: margin, y: calendarTop, width: this.width - margin * 2, height: this.height - calendarTop - 16 * unit }, scene.caret, unit);
		this.labelCalendar(calendar, 200);
		scene.at(150, () => {
			scene.dots = calendar.cells;
			scene.dotsShownAt = scene.time;
		});
		const count = this.cursors.length;
		const span = 5000;
		const value = block.value;
		const eyebrow = block.eyebrow;
		if (value) {
			scene.setText(value, '0');
		}
		this.cursors.forEach((cursor, order) => {
			const cell = calendar.cells[cursor.day.index];
			cursor.rest(calendar.scale, 120, 0);
			cursor.bare = true;
			cursor.weight = 1.6;
			if (order === 0 && cursor.appear > 0.5) {
				cursor.goHome(cell.x, cell.y, 90, 120, scene.time);
			} else {
				cursor.appear = cursor.appearTo = 0;
				cursor.appearVelocity = 0;
			}
			const at = order === 0 ? 300 : 300 + span * Math.pow(order / Math.max(1, count - 1), 0.62);
			scene.at(at, () => {
				if (order > 0) {
					cursor.x = cell.x;
					cursor.y = cell.y - 22 * unit;
					cursor.vx = cursor.vy = 0;
				}
				cursor.goHome(cell.x, cell.y, 120, 0, scene.time);
				cursor.appearTo = 1;
				cursor.openFlag(scene.time + (order === count - 1 ? 1400 : 380));
				if (value) {
					scene.setText(value, (order + 1).toLocaleString());
					value.typed = value.text.length;
					value.typedAt[value.typed - 1] = scene.time;
				}
				if (eyebrow) {
					scene.setText(eyebrow, cursor.labels.date);
					eyebrow.typed = eyebrow.text.length;
				}
			});
		});
		for (const cursor of this.cursors) {
			const cell = calendar.cells[cursor.day.index];
			cursor.homeX = cell.x;
			cursor.homeY = cell.y;
		}
		this.pinMonthly(this.cursors);
		const done = 300 + span + 300;
		// Once everyone is here, the label above the count goes from the latest date back to the year.
		scene.at(done, () => {
			if (eyebrow) {
				scene.setText(eyebrow, String(year.year));
				eyebrow.typed = eyebrow.text.length;
			}
		});
		const titled = block.title ? this.relay(block.title, done) : done;
		this.suggest(block.captions, titled + 150);
		const bySeat = [...this.cursors].sort((a, b) => a.homeX - b.homeX || a.homeY - b.homeY);
		scene.at(titled + 500, () => scene.waveAlong(bySeat, 1700));
	}

	/** A chapter: the crowd stands around the text; its busiest days type the number, the nearest ones type the title. */
	private playChapter(beat: ICrowdBeat): void {
		const scene = this.scene;
		const unit = scene.unit;
		const block = this.block(beat, this.textArea(), Math.min(this.height * 0.26, this.width * 0.15, 230 * unit));
		scene.focusRect = inflate(block.rect, 12 * unit);
		if (beat.plot) {
			this.plotCrowd(beat.plot, block.rect);
		} else if (beat.icon) {
			this.formIcon(beat.icon, beat.iconDays ?? (() => true), block.rect);
		} else {
			this.seatAudience(this.cursors, [inflate(block.rect, 26 * unit)]);
		}
		this.gatherAllowed = true;
		const lit = beat.lit;
		if (lit) {
			for (const cursor of this.cursors) {
				cursor.inserted = lit(cursor.day);
				cursor.dimTo = cursor.inserted ? 0 : 0.6;
			}
		}
		if (!beat.icon) {
			this.pinBusiest(lit ? this.cursors.filter(cursor => cursor.inserted) : this.cursors, cursor => beat.flags === 'saves' ? cursor.day.saves : beat.flags === 'commits' ? cursor.day.commits : cursor.day.level, lit ? 0.2 : 0.18);
		}
		this.show(block.eyebrow, 250);
		let at = 450;
		if (block.value) {
			const typists = (beat.typists ?? []).map(index => this.byDay.get(index));
			at = this.typeLine(block.value, typists, at, 200) + 140;
		}
		if (block.title) {
			at = this.relay(block.title, at) + 120;
		}
		const accepted = this.suggest(block.captions, at);
		scene.at(accepted, () => scene.cheer(900));
	}

	/** Plots every day under the text: across the stage by date, and as high as its count, so the year's shape shows. */
	private plotCrowd(count: (day: IUnwrappedDay) => number, text: ICrowdRect): void {
		const scene = this.scene;
		const unit = scene.unit;
		const year = this.context.year;
		const left = this.margin;
		const right = this.width - this.margin - 44 * unit;
		const top = text.y + text.height + 40 * unit;
		const bottom = this.height - 40 * unit;
		const max = Math.max(1, ...this.cursors.map(cursor => count(cursor.day)));
		const days = year.days.length;
		for (const cursor of this.cursors) {
			const x = left + (cursor.day.index + 0.5) / days * (right - left);
			const y = bottom - count(cursor.day) / max * Math.max(0, bottom - top);
			cursor.rest(1.1, 40, 0);
			cursor.goHome(x, y, 40, 150 + cursor.order * 3, scene.time);
		}
		const labelStyle: ICrowdTextStyle = { family: 'ui', size: Math.max(10, Math.round(11 * unit)), weight: 400, tone: 'lineNumber' };
		for (let month = 0; month < 12; month++) {
			const day = Math.round((new Date(year.year, month, 1).getTime() - new Date(year.year, 0, 1).getTime()) / 86_400_000);
			const label = new Date(year.year, month, 1).toLocaleDateString(undefined, { month: 'short' });
			this.show(scene.addLine(label, labelStyle, left + day / days * (right - left), bottom + 30 * unit, 'label'), 300);
		}
	}

	/** The crowd forms a VS Code icon beside the text, built left to right; days that don't belong stand back, dimmed. */
	private formIcon(icon: CrowdIcon, belongs: (day: IUnwrappedDay) => boolean, text: ICrowdRect): void {
		const scene = this.scene;
		const unit = scene.unit;
		const margin = this.margin;
		const textBottom = text.y + text.height;
		const left = Math.max(text.x + text.width + 48 * unit, this.width * 0.5);
		const area = this.wide
			? { x: left, y: 48 * unit, width: this.width - left - margin * 0.6, height: this.height - 84 * unit }
			: { x: margin, y: textBottom + 24 * unit, width: this.width - margin * 2, height: this.height - textBottom - 44 * unit };
		const size = Math.max(40, Math.min(area.width, area.height) * 0.86);
		const origin = { x: area.x + (area.width - size) / 2, y: area.y + (area.height - size) / 2 };
		const members = this.cursors.filter(cursor => belongs(cursor.day));
		const shape = crowdShape(size, size, members.length, context => drawCrowdIcon(context, icon, size));
		const chosen = new Set<CrowdCursor>();
		shape.points.forEach((_, i) => chosen.add(members[Math.min(members.length - 1, Math.round(i * (members.length - 1) / Math.max(1, shape.points.length - 1)))]));
		const formers = members.filter(cursor => chosen.has(cursor));
		const scale = clamp(shape.step * 1.7 * 0.74 / scene.caret, 0.5, 1.4);
		formers.forEach((cursor, index) => {
			const point = shape.points[index];
			cursor.rest(scale, 70, 0);
			cursor.goHome(origin.x + point.x, origin.y + point.y, 70, 120 + point.x / size * 700, scene.time);
		});
		const rest = this.cursors.filter(cursor => !chosen.has(cursor));
		this.seatAudience(rest, [inflate(text, 26 * unit), inflate({ x: origin.x, y: origin.y, width: size, height: size }, 20 * unit)], undefined, 30);
		for (const cursor of rest) {
			if (!belongs(cursor.day)) {
				cursor.dimTo = 0.6;
			}
		}
	}

	/** The busiest day in the middle of a ring of everyone else. It types its own date. */
	private playBusiest(beat: ICrowdBeat): void {
		const scene = this.scene;
		this.gatherAllowed = true;
		const unit = scene.unit;
		const wide = this.wide;
		const block = this.block(beat, this.textArea(wide ? this.width * 0.44 : undefined), Math.min(this.height * 0.2, this.width * 0.1, 170 * unit));
		scene.focusRect = inflate(block.rect, 12 * unit);
		const busiest = this.context.year.busiestDay;
		const star = busiest ? this.byDay.get(busiest.index) : undefined;
		const area = wide
			? { x: this.width * 0.5, y: 44 * unit, width: this.width * 0.5 - this.margin * 0.6, height: this.height - 70 * unit }
			: { x: this.margin, y: block.rect.y + block.rect.height + 30 * unit, width: this.width - this.margin * 2, height: this.height - block.rect.y - block.rect.height - 50 * unit };
		const center = { x: area.x + area.width / 2, y: area.y + area.height / 2 + 6 * unit };
		const radius = Math.min(area.width, area.height) * 0.42;
		const others = this.cursors.filter(cursor => cursor !== star);
		let inner = radius * 0.42;
		if (star) {
			star.rest(3.2, 60, 0);
			star.goHome(center.x, center.y, 60, 0, scene.time);
			const bounds = scene.restingBounds(star, true);
			star.goHome(center.x - (bounds.x + bounds.width / 2 - center.x), center.y - (bounds.y + bounds.height / 2 - center.y), 60, 0, scene.time);
			star.star = star.front = star.pinned = true;
			inner = Math.max(inner, Math.hypot(bounds.width, bounds.height) / 2 + 18 * unit);
		}
		const spiral = crowdSpiral(others.length, center, Math.min(inner, radius * 0.75), radius, 2.3, 0.94);
		others.forEach((cursor, index) => {
			cursor.rest(1, 46, 0);
			cursor.goHome(spiral[index].x, spiral[index].y, 46, index * 3, scene.time);
			// The whole crowd turns slowly around the star, like a carousel.
			if (!this.reduced) {
				const dx = spiral[index].x - center.x;
				const dy = (spiral[index].y - center.y) / 0.94;
				cursor.orbit = { x: center.x, y: center.y, radius: Math.hypot(dx, dy), angle: Math.atan2(dy, dx), speed: 0.22, squash: 0.94, start: scene.orbitTime + 900 };
			}
		});
		this.show(block.eyebrow, 250);
		let at = 600;
		if (block.value) {
			at = this.typeLine(block.value, Array.from(block.value.text, () => star), at, 150) + 200;
		}
		// Back in the middle, the star's flag shows the day's counts.
		scene.at(at, () => {
			if (star) {
				star.detail = true;
			}
		});
		if (block.title) {
			at = this.relay(block.title, at) + 100;
		}
		const accepted = this.suggest(block.captions, at);
		scene.at(accepted, () => {
			scene.waveAlong(others, 1500);
			scene.waveAlong(others, 1500, 1600);
		});
	}

	/** The weeks around the longest streak, as one line; the streak is selected like text and does the wave. */
	private playStreak(beat: ICrowdBeat): void {
		const scene = this.scene;
		this.gatherAllowed = true;
		const unit = scene.unit;
		const year = this.context.year;
		const streak = year.streak;
		const block = this.block(beat, this.textArea(), Math.min(this.height * 0.24, this.width * 0.14, 210 * unit));
		scene.focusRect = inflate(block.rect, 12 * unit);
		if (!streak) {
			return;
		}
		const margin = this.margin;
		const width = this.width - margin * 2;
		const cells = clamp(Math.floor(width / (26 * unit)), streak.length + 2, 63);
		const pad = Math.floor((cells - streak.length) / 2);
		const from = clamp(streak.start - pad, 0, Math.max(0, year.today - cells + 1));
		const to = Math.min(year.today, from + cells - 1);
		const cellWidth = width / (to - from + 1);
		const lineY = Math.max(block.rect.y + block.rect.height + 80 * unit, this.height * 0.6);
		const scale = clamp(cellWidth * 0.075, 1.3, 2.1);
		const inLine: CrowdCursor[] = [];
		const rest: CrowdCursor[] = [];
		for (const cursor of this.cursors) {
			if (cursor.day.index >= from && cursor.day.index <= to) {
				inLine.push(cursor);
			} else {
				rest.push(cursor);
			}
		}
		inLine.forEach(cursor => {
			const x = margin + (cursor.day.index - from + 0.5) * cellWidth;
			cursor.rest(scale, 70, 0);
			cursor.goHome(x, lineY, 70, (cursor.day.index - from) * 18, scene.time);
		});
		const floor = { x: margin * 0.5, y: lineY + 46 * unit, width: this.width - margin, height: this.height - lineY - 58 * unit };
		this.seatAudience(rest, [], floor, 24);
		for (const cursor of rest) {
			cursor.rest(0.8, 6, 24);
			cursor.dimTo = 0.55;
		}
		const runners = inLine.filter(cursor => cursor.day.index >= streak.start && cursor.day.index < streak.start + streak.length);
		const height = scene.caret * scale;
		scene.at(500, () => {
			scene.selectionAt = scene.time;
			scene.selection = {
				x: margin + (streak.start - from) * cellWidth,
				y: lineY - height / 2 - 6 * unit,
				width: streak.length * cellWidth,
				height: height + 12 * unit,
			};
		});
		const firstRunner = runners[0];
		const lastRunner = runners[runners.length - 1];
		if (firstRunner && lastRunner) {
			// The ends of the streak keep their full dates; the wave between them shows each day of the month.
			firstRunner.pinned = lastRunner.pinned = true;
			firstRunner.star = lastRunner.star = true;
			scene.setNote(firstRunner, firstRunner.labels.date);
			scene.setNote(lastRunner, lastRunner.labels.date);
		}
		this.show(block.eyebrow, 250);
		let at = 650;
		if (block.value) {
			at = this.typeLine(block.value, (beat.typists ?? []).map(index => this.byDay.get(index)), at, 300) + 200;
		}
		if (block.title) {
			at = this.relay(block.title, at) + 100;
		}
		const accepted = this.suggest(block.captions, at);
		for (let pass = 0; pass < 3; pass++) {
			scene.at(accepted + pass * 1100, () => scene.waveAlong(runners, 700));
		}
	}

	/** The crowd as a clock that reads your busiest hour: everyone on the rim, your busiest days as its hands. */
	private playDial(beat: ICrowdBeat): void {
		const scene = this.scene;
		this.gatherAllowed = true;
		const unit = scene.unit;
		const wide = this.wide;
		const block = this.block(beat, this.textArea(wide ? this.width * 0.44 : undefined), Math.min(this.height * 0.24, this.width * 0.13, 200 * unit));
		scene.focusRect = inflate(block.rect, 12 * unit);
		const area = wide
			? { x: this.width * 0.53, y: 40 * unit, width: this.width * 0.47 - this.margin * 0.5, height: this.height - 64 * unit }
			: { x: this.margin, y: block.rect.y + block.rect.height + 24 * unit, width: this.width - this.margin * 2, height: this.height - block.rect.y - block.rect.height - 40 * unit };
		const center = { x: area.x + area.width / 2, y: area.y + area.height / 2 + 8 * unit };
		const radius = Math.min(area.width, area.height) * 0.44;
		const peak = beat.peakHour ?? 12;
		const ranked = [...this.cursors].sort((a, b) => b.day.level - a.day.level || a.order - b.order);
		const hands: CrowdCursor[] = [];
		const handHomes: ICrowdPoint[] = [];
		const hand = (angle: number, length: number) => {
			const dx = Math.cos(angle);
			const dy = Math.sin(angle);
			// Cursors are tall and thin: tighter side by side, looser stacked.
			const spacing = (9 * Math.abs(dx) + 21 * Math.abs(dy)) * unit;
			for (let along = radius * 0.1; along <= length && hands.length < ranked.length; along += spacing) {
				hands.push(ranked[hands.length]);
				handHomes.push({ x: center.x + dx * along, y: center.y + dy * along });
			}
		};
		hand(-Math.PI / 2 + (peak % 12) / 12 * Math.PI * 2, radius * 0.5);
		hand(-Math.PI / 2, radius * 0.76);
		const rim = this.cursors.filter(cursor => !hands.includes(cursor));
		const ring = crowdRing(rim.length, center, radius, radius);
		rim.forEach((cursor, index) => {
			cursor.rest(1, 50, 0);
			cursor.goHome(ring[index].x, ring[index].y, 50, index * 4, scene.time);
		});
		hands.forEach((cursor, index) => {
			cursor.rest(1, 60, 0);
			cursor.goHome(handHomes[index].x, handHomes[index].y, 60, 700 + index * 25, scene.time);
		});
		const labelStyle: ICrowdTextStyle = { family: 'code', size: Math.max(11, Math.round(14 * unit)), weight: 400, tone: 'lineNumber' };
		for (const hour of [12, 3, 6, 9]) {
			const angle = -Math.PI / 2 + (hour % 12) / 12 * Math.PI * 2;
			const label = String(hour);
			const width = scene.measure(labelStyle, label);
			const r = radius - 34 * unit;
			this.show(scene.addLine(label, labelStyle, center.x + Math.cos(angle) * r - width / 2, center.y + Math.sin(angle) * r + labelStyle.size * 0.35, 'label'), 300);
		}
		this.show(block.eyebrow, 250);
		let at = 600;
		if (block.value) {
			at = this.typeLine(block.value, (beat.typists ?? []).map(index => this.byDay.get(index)), at, 210) + 160;
		}
		if (block.title) {
			at = this.relay(block.title, at) + 100;
		}
		const accepted = this.suggest(block.captions, at);
		scene.at(accepted, () => {
			scene.waveAlong(rim, 1500);
			scene.waveAlong(rim, 1500, 1600);
		});
	}

	/** The crowd spells a word over its ghost text, the text is accepted, and they cheer and step off it. */
	private playSpell(beat: ICrowdBeat, settled: boolean): void {
		const scene = this.scene;
		const unit = scene.unit;
		const margin = this.margin;
		const word = beat.spell ?? '';
		const family = beat.spellFamily ?? 'ui';
		const width = this.width - margin * 2;
		const eyebrowSize = Math.max(12, Math.round(14 * unit));
		const top = this.top;
		const areaHeight = Math.min(this.height * 0.34, 300 * unit);
		const size = this.fit(word, family, 700, width, areaHeight * 0.92);
		const baseline = top + eyebrowSize + 18 * unit + size * 0.8;
		const eyebrow = beat.eyebrow ? scene.addLine(beat.eyebrow, { family: 'ui', size: eyebrowSize, weight: 600, tone: 'muted' }, margin, top + eyebrowSize) : undefined;
		const underlay = scene.addLine(word, { family, size, weight: 700, tone: 'fg' }, margin, baseline, 'shape');
		underlay.faint = true;
		const below = { x: margin, y: baseline + size * 0.3, width: this.wide ? width * 0.7 : width, height: this.height * 0.3 };
		const verdict = beat.id === 'verdict';
		const rest = this.block({ ...beat, eyebrow: undefined, value: undefined }, below, Math.min(this.height * 0.1, 80 * unit));
		const textRect = { x: margin, y: top, width: Math.max(underlay.width, rest.rect.width), height: rest.rect.y + rest.rect.height - top };
		scene.focusRect = inflate(textRect, 12 * unit);
		const shapeTop = baseline - size * 0.82;
		const shapeHeight = size * 1.02;
		const shape = crowdShape(underlay.width + 4, shapeHeight, Math.round(this.cursors.length * (verdict ? 1 : 0.75)), context => {
			context.font = scene.font({ family, size, weight: 700 });
			context.textBaseline = 'alphabetic';
			context.fillText(word, 0, baseline - shapeTop);
		});
		const points = shape.points;
		const count = this.cursors.length;
		const chosen = new Set<CrowdCursor>();
		for (let i = 0; i < points.length; i++) {
			chosen.add(this.cursors[Math.min(count - 1, Math.round(i * (count - 1) / Math.max(1, points.length - 1)))]);
		}
		const spellers = this.cursors.filter(cursor => chosen.has(cursor));
		const extras = this.cursors.filter(cursor => !chosen.has(cursor));
		const scale = clamp(shape.step * 1.7 * 0.74 / scene.caret, 0.5, 1.3);
		spellers.forEach((cursor, index) => {
			const point = points[index];
			cursor.rest(scale, 80, 0);
			cursor.goHome(margin + point.x, shapeTop + point.y, 80, point.x / Math.max(1, underlay.width) * 800, scene.time);
		});
		this.seatAudience(extras, [inflate(textRect, 24 * unit)], undefined, 40);
		this.show(eyebrow, 150);
		scene.at(120, () => scene.suggest(underlay));
		const formed = 2000;
		let at = formed + 400;
		if (rest.title) {
			at = this.relay(rest.title, at) + 100;
		}
		const accepted = this.suggest(rest.captions, at);
		if (settled) {
			if (verdict) {
				// The verdict's still is the cheer: the title accepted, the crowd under it with flags up.
				scene.at(formed, () => scene.accept(underlay));
				this.seatAudience(spellers, [inflate(textRect, 24 * unit)], undefined, 60);
				this.pinBusiest(this.cursors, cursor => cursor.day.level, 0.2);
			} else {
				this.pinBusiest(extras, cursor => cursor.day.level, 0.3);
			}
			// The language's still keeps the crowd on the word, over its ghost text.
			return;
		}
		scene.at(formed, () => scene.accept(underlay));
		// They step off the word as it is accepted, so it reads clearly, and cheer around it.
		scene.at(formed + 160, () => {
			this.seatAudience(spellers, [inflate(textRect, 24 * unit)], undefined, 60);
			for (const cursor of spellers) {
				cursor.stiffness = 30;
			}
			this.gatherAllowed = true;
			if (verdict) {
				// The loudest moment: every flag up, three rounds of jumping.
				for (const cursor of this.cursors) {
					cursor.openFlag(scene.time + 2600);
				}
				for (let round = 0; round < 3; round++) {
					scene.at(450 + round * 760, () => scene.cheer(700, false, round % 2 === 1));
				}
			} else {
				scene.at(500, () => scene.cheer(800));
			}
		});
		scene.at(Math.max(accepted, formed + 1600), () => {
			for (const cursor of spellers) {
				cursor.stiffness = cursor.restStiffness;
			}
		});
	}

	/** The totals, each typed by a day, over the year's calendar. The share actions sit under the totals. */
	private playFinale(beat: ICrowdBeat): void {
		const scene = this.scene;
		const unit = scene.unit;
		const year = this.context.year;
		const margin = this.margin;
		const width = this.width - margin * 2;
		const wide = this.wide;
		let y = this.top;
		const eyebrowSize = Math.max(12, Math.round(14 * unit));
		y += eyebrowSize;
		const eyebrow = scene.addLine(beat.eyebrow ?? '', { family: 'ui', size: eyebrowSize, weight: 600, tone: 'muted' }, margin, y);
		const titleSize = this.fit(beat.title ?? '', 'ui', 600, width, Math.round(40 * unit));
		y += titleSize * 1.3;
		const title = scene.addLine(beat.title ?? '', { family: 'ui', size: titleSize, weight: 600, tone: 'fg' }, margin, y);
		// The totals are the hero: as big as the stage allows, on one line or two, whichever makes them bigger.
		const stats = year.finale;
		const labelSize = Math.max(12, Math.round(15 * unit));
		const labelStyle: ICrowdTextStyle = { family: 'ui', size: labelSize, weight: 400, tone: 'muted' };
		const valueWidths = stats.map(stat => scene.measure({ family: 'code', size: 100, weight: 600 }, stat.value) / 100);
		const labelWidths = stats.map(stat => scene.measure(labelStyle, stat.label));
		const gap = 44 * unit;
		const largest = Math.round(Math.min(96 * unit, this.height * 0.12));
		const sizeFor = (rows: readonly (readonly number[])[], available: number) => {
			let size = largest;
			const fits = () => rows.every(row => row.reduce((sum, i) => sum + Math.max(valueWidths[i] * size, labelWidths[i]), 0) + gap * (row.length - 1) <= available);
			while (size > 16 && !fits()) {
				size--;
			}
			return size;
		};
		const all = stats.map((_, i) => i);
		const split = Math.ceil(stats.length / 2);
		let rows: number[][];
		let valueSize: number;
		if (wide) {
			const one = sizeFor([all], width);
			const two = sizeFor([all.slice(0, split), all.slice(split)], width);
			rows = two >= one * 1.3 ? [all.slice(0, split), all.slice(split)] : [all];
			valueSize = Math.max(one, rows.length > 1 ? two : one);
		} else {
			rows = [];
			for (let i = 0; i < stats.length; i += 2) {
				rows.push(all.slice(i, i + 2));
			}
			valueSize = Math.min(sizeFor(rows, width), Math.round(44 * unit));
		}
		const rowHeight = valueSize * 1.1 + labelSize * 2;
		y += valueSize * 0.12 + 14 * unit;
		const values: CrowdLine[] = [];
		const labels: CrowdLine[] = [];
		rows.forEach((row, rowIndex) => {
			let x = margin;
			for (const index of row) {
				const stat = stats[index];
				const baseline = y + rowIndex * rowHeight + valueSize * 0.8;
				values[index] = scene.addLine(stat.value, { family: 'code', size: valueSize, weight: 600, tone: 'fg' }, x, baseline);
				labels[index] = scene.addLine(stat.label, labelStyle, x, baseline + valueSize * 0.24 + labelSize * 1.05);
				x += wide ? Math.max(valueWidths[index] * valueSize, labelWidths[index]) + gap : width / 2;
			}
		});
		y += rows.length * rowHeight;
		const shareTop = y + 6 * unit;
		this.shareHost.style.left = `${margin}px`;
		this.shareHost.style.top = `${shareTop}px`;
		scene.focusRect = inflate({ x: margin, y: this.top, width, height: y - this.top }, 12 * unit);
		const calendarTop = shareTop + 44 * unit;
		const calendar = crowdCalendar(year.year, year.days.length, { x: margin, y: calendarTop, width, height: this.height - calendarTop - 12 * unit }, scene.caret, unit);
		this.labelCalendar(calendar, 400);
		this.cursors.forEach(cursor => {
			const cell = calendar.cells[cursor.day.index];
			cursor.rest(calendar.scale, 70, 0);
			cursor.goHome(cell.x, cell.y, 70, 200 + cursor.order * 4, scene.time);
			cursor.bare = true;
			cursor.weight = 1.6;
		});
		scene.at(200, () => {
			scene.dots = calendar.cells;
			scene.dotsShownAt = scene.time;
		});
		this.pinMilestones();
		this.show(eyebrow, 200);
		let at = this.relay(title, 450) + 200;
		const typists = this.finaleTypists();
		values.forEach((line, index) => {
			const typist = typists[index];
			const end = this.typeLine(line, Array.from(line.text, () => typist), at, 70);
			this.show(labels[index], end);
			// Totals overlap a little, unless the same day types the next one too.
			at = typist && typists[index + 1] === typist ? end + 260 : end - 150;
		});
		scene.at(at + 500, () => this.showShare());
		// A quiet invitation to play, under the year.
		const hintStyle: ICrowdTextStyle = { family: 'ui', size: Math.max(12, Math.round(13 * unit)), weight: 400, tone: 'muted' };
		const hint = this.reduced
			? localize('unwrapped.crowd.hint.still', "Type a word and your crowd spells it. Click to open the flags nearby.")
			: localize('unwrapped.crowd.hint', "Type a word and your crowd spells it. Click for a wave.");
		const hintY = Math.min(this.height - 14 * unit, calendar.rect.y + calendar.rect.height + 30 * unit);
		if (this.cursors.length) {
			this.show(scene.addLine(hint, hintStyle, margin, hintY), at + 1600);
		}
		// One last cheer as everyone lands back in the year, January to December.
		const bySeat = [...this.cursors].sort((a, b) => a.homeX - b.homeX || a.homeY - b.homeY);
		scene.at(at + 900, () => scene.waveAlong(bySeat, 1500));
	}

	/** Month names above the calendar and weekday names beside it, in the line number color. */
	private labelCalendar(calendar: ICrowdCalendar, at: number): void {
		const style: ICrowdTextStyle = { family: 'ui', size: Math.max(10, Math.round(11 * this.scene.unit)), weight: 400, tone: 'lineNumber' };
		for (const mark of [...calendar.months, ...calendar.weekdays]) {
			this.show(this.scene.addLine(mark.label, style, mark.x, mark.y, 'label'), at);
		}
	}

	/**
	 * Who types each total: the busiest day the turns, the first day the days, the streak's first day the streak (when
	 * the finale's streak is the one the crowd stands for).
	 */
	private finaleTypists(): (CrowdCursor | undefined)[] {
		const year = this.context.year;
		const busiest = year.busiestDay ? this.byDay.get(year.busiestDay.index) : undefined;
		const streak = year.streak && crowdStreakIsFinale(year) ? this.byDay.get(year.streak.start) : undefined;
		const commits = [...this.cursors].sort((a, b) => b.day.commits - a.day.commits)[0];
		const middle = this.cursors[Math.floor(this.cursors.length / 2)];
		return year.finale.map(stat => {
			switch (stat.icon.id) {
				case 'comment-discussion':
				case 'save': return busiest;
				case 'calendar': return this.cursors[0];
				case 'flame': return streak ?? middle;
				case 'git-commit': return commits;
				default: return middle;
			}
		});
	}

	/** Which share button has focus, by position, or -1. */
	private shareButtonIndex(): number {
		const active = DOM.getActiveElement();
		const bar = this.shareHost.firstElementChild;
		return active && bar ? Array.prototype.indexOf.call(bar.children, active) : -1;
	}

	private showShare(): void {
		this.shareHost.style.display = '';
		this.share.value = this.context.renderShareActions(this.shareHost, { onReplay: () => this.restart() });
	}

	// #endregion
}

export const unwrappedCrowd: IUnwrappedExperienceDescriptor = {
	id: 'crowd',
	label: localize('unwrapped.crowd.label', "Cursor Crowd"),
	description: localize('unwrapped.crowd.description', "One cursor for every day you showed up. They follow you, type your numbers together and cheer."),
	create: (instantiationService, container, context) => instantiationService.createInstance(UnwrappedCrowd, container, context),
};
