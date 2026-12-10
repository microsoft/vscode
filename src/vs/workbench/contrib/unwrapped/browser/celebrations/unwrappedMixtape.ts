/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedMixtape.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor, UnwrappedLoop } from './unwrappedCelebration.js';
import { MixtapeAlbum } from './unwrappedMixtapeAlbum.js';
import { MixtapePlayer, MixtapeTransport } from './unwrappedMixtapeAudio.js';
import { createMixtapeScore, IMixtapeScore } from './unwrappedMixtapeScore.js';
import { IMixtapeLayout, MixtapeChannel, MixtapeTracker } from './unwrappedMixtapeTracker.js';

type MixtapeMoment = 'ready' | 'playing' | 'drop' | 'album';

/** The switcher in the top left corner, with its margin: keep controls and key text out of it. */
const switcherRight = 232;

interface IScratch {
	readonly pointerId: number;
	readonly startY: number;
	readonly startPosition: number;
	readonly wasPlaying: boolean;
	readonly minimap: boolean;
	moved: boolean;
	lastRow: number;
}

/**
 * Mixtape: your year as a song. Press Play and VS Code plays the year, generated live from your data, while the editor
 * turns into a music tracker: a row per day, notes in syntax colors, and big type when a milestone lands. The song
 * ends on an album: a cover from the shape of the year, the verdict as the artist, and the chapters as tracks.
 */
class UnwrappedMixtape extends Disposable implements IUnwrappedExperience {
	readonly moments: readonly string[] = ['ready', 'playing', 'drop', 'album'];
	readonly help: readonly string[];
	private readonly element: HTMLElement;
	private readonly score: IMixtapeScore;
	private readonly player: MixtapePlayer;
	private readonly tracker: MixtapeTracker;
	private readonly album: MixtapeAlbum;
	private readonly loop: UnwrappedLoop;
	private readonly header: HTMLElement;
	private readonly playButton: HTMLButtonElement;
	private readonly readyPanel: HTMLElement;
	private readonly readyYear: HTMLElement;
	private readonly heroButton: HTMLButtonElement;
	private readonly playIcon: HTMLElement;
	private readonly playLabel: HTMLElement;
	private readonly muteButton: HTMLButtonElement;
	private readonly muteIcon: HTMLElement;
	private readonly position: HTMLElement;
	private readonly surface: HTMLElement;
	private readonly minimapTarget: HTMLElement;
	private readonly channelHeaders: HTMLElement;
	private readonly hoverCard: HTMLElement;
	private width = 0;
	private height = 0;
	private reduced = false;
	private started = false;
	private readyExitStart = 0;
	private triggered = Number.NEGATIVE_INFINITY;
	private albumShown = false;
	private albumStart = 0;
	private moment: MixtapeMoment | undefined;
	private momentTime = 0;
	private hover: number | undefined;
	private pointer: { readonly x: number; readonly y: number } | undefined;
	private hoverCardRow: number | undefined;
	private focusVisible = false;
	private lastFocus: HTMLElement | undefined;
	private headerHeight = 0;
	private scratch: IScratch | undefined;
	private shownRow = Number.NaN;
	private spokenRow = Number.NaN;
	private wheelRows = 0;
	private introShown = false;
	private jamHintShown = false;

	constructor(container: HTMLElement, private readonly context: IUnwrappedExperienceContext) {
		super();
		const { year } = context;
		const score = this.score = createMixtapeScore(year);
		const element = this.element = DOM.append(container, DOM.$('.unwrapped-mixtape'));
		this._register(toDisposable(() => element.remove()));
		const targetWindow = DOM.getWindow(container);
		this.player = this._register(new MixtapePlayer(score, targetWindow));
		this.tracker = this._register(new MixtapeTracker(element, score, context.codeFont, context.uiFont));

		// The rows: a slider over the song for the keyboard and screen readers, and the surface you click and scratch.
		const surface = this.surface = DOM.append(element, DOM.$('.unwrapped-mixtape-surface'));
		surface.tabIndex = 0;
		surface.setAttribute('role', 'slider');
		surface.setAttribute('aria-label', localize('unwrapped.mixtape.surface', "Your year, a row per day"));
		surface.setAttribute('aria-valuemin', '1');
		surface.setAttribute('aria-valuemax', String(score.last + 1));
		this.minimapTarget = DOM.append(element, DOM.$('.unwrapped-mixtape-minimap', { 'aria-hidden': 'true' }));
		this.channelHeaders = DOM.append(element, DOM.$('.unwrapped-mixtape-channels', { 'aria-hidden': 'true' }));

		// The header: Play, the song's title and where its key and tempo come from, the position and mute.
		const header = this.header = DOM.append(element, DOM.$('.unwrapped-mixtape-header'));
		const playButton = this.playButton = DOM.append(header, DOM.$<HTMLButtonElement>('button.unwrapped-mixtape-play'));
		playButton.type = 'button';
		this.playIcon = DOM.append(playButton, DOM.$('span', { 'aria-hidden': 'true' }));
		this.playLabel = DOM.append(playButton, DOM.$('span.unwrapped-mixtape-play-label'));
		const heading = DOM.append(header, DOM.$('.unwrapped-mixtape-heading'));
		DOM.append(heading, DOM.$('h2.unwrapped-mixtape-title')).textContent = localize('unwrapped.mixtape.title', "{0}, the mixtape", year.year);
		DOM.append(heading, DOM.$('p.unwrapped-mixtape-meta')).textContent = this.metaText();
		const transport = DOM.append(header, DOM.$('.unwrapped-mixtape-transport'));
		this.position = DOM.append(transport, DOM.$('span.unwrapped-mixtape-position', { 'aria-hidden': 'true' }));
		this.position.style.fontFamily = context.codeFont;
		const muteButton = this.muteButton = DOM.append(transport, DOM.$<HTMLButtonElement>('button.unwrapped-mixtape-mute'));
		muteButton.type = 'button';
		this.muteIcon = DOM.append(muteButton, DOM.$('span', { 'aria-hidden': 'true' }));

		this.hoverCard = DOM.append(element, DOM.$('.unwrapped-mixtape-hover', { 'aria-hidden': 'true' }));

		// The ready screen: the song's title, big, with Play right under it.
		const readyPanel = this.readyPanel = DOM.append(element, DOM.$('.unwrapped-mixtape-ready'));
		this.readyYear = DOM.append(readyPanel, DOM.$('.unwrapped-mixtape-ready-year', { 'aria-hidden': 'true' }));
		this.readyYear.textContent = String(year.year);
		this.readyYear.style.fontFamily = context.codeFont;
		DOM.append(readyPanel, DOM.$('.unwrapped-mixtape-ready-title', { 'aria-hidden': 'true' })).textContent = localize('unwrapped.mixtape.ready.title', "the mixtape");
		DOM.append(readyPanel, DOM.$('p.unwrapped-mixtape-ready-caption')).textContent = localize('unwrapped.mixtape.ready.caption', "Every day of your year is a row. The days you showed up play the notes.");
		const heroButton = this.heroButton = DOM.append(readyPanel, DOM.$<HTMLButtonElement>('button.unwrapped-mixtape-hero'));
		heroButton.type = 'button';
		DOM.append(heroButton, DOM.$(ThemeIcon.asCSSSelector(Codicon.play), { 'aria-hidden': 'true' }));
		DOM.append(heroButton, DOM.$('span')).textContent = localize('unwrapped.mixtape.play', "Play Your Year");
		DOM.append(heroButton, DOM.$('kbd.unwrapped-mixtape-hero-key', { 'aria-hidden': 'true' })).textContent = localize('unwrapped.mixtape.spaceKey', "Space");
		this.album = this._register(new MixtapeAlbum(element, context, score, () => this.replay()));
		this.album.element.classList.add('hidden');

		this.help = [
			localize('unwrapped.mixtape.help.play', "Press Space or the Play button to play your year as a song, and again to pause. Nothing plays until you do."),
			localize('unwrapped.mixtape.help.rows', "Each row is a day. Chat turns play the melody, saves play the hi-hats and commits play the drums. The key comes from your top language and the tempo from your busiest hour."),
			localize('unwrapped.mixtape.help.keys', "Left and Right Arrow jump a week, Up and Down Arrow move a day, Page Up and Page Down move a month, Home starts over, End goes to the last day, and M mutes."),
			localize('unwrapped.mixtape.help.pointer', "Click a row to jump to that day and hear it. Drag the rows or the minimap to scratch through the year. While the song is paused, hover a row to see that day's numbers."),
			localize('unwrapped.mixtape.help.jam', "Press 1 to 8 to play along. The notes come from your song's own scale, so they always fit."),
			localize('unwrapped.mixtape.help.album', "When the song ends, the album lists every chapter as a track, with Copy Image, Save Image, Copy Text and Replay."),
		];

		this.loop = this._register(new UnwrappedLoop(element, () => this.tick()));
		this.registerListeners();
		this._register(this.player.onDidChange(() => this.updateTransport()));
		this._register(autorun(reader => {
			const colors = context.colors.read(reader);
			this.tracker.setColors(colors);
			this.album.setColors(colors);
			this.redraw();
		}));
		this._register(autorun(reader => {
			const reduced = context.reducedMotion.read(reader);
			if (reduced !== this.reduced) {
				this.reduced = reduced;
				element.classList.toggle('reduced', reduced);
				this.relayout();
			}
		}));
		this.reduced = context.reducedMotion.get();
		element.classList.toggle('reduced', this.reduced);
		this.updateTransport();
	}

	/** Reduced motion shows the still composition. Stills of moments show the full experience, frozen. */
	private get still(): boolean {
		return this.reduced && !this.moment;
	}

	private metaText(): string {
		const { score } = this;
		const hour = score.peakHour === undefined ? undefined : `${String(score.peakHour).padStart(2, '0')}:00`;
		if (score.language && hour) {
			return localize('unwrapped.mixtape.meta', "{0}, from {1}. {2} BPM, from your busiest hour, {3}.", score.keyName, score.language, score.bpm, hour);
		}
		if (hour) {
			return localize('unwrapped.mixtape.metaHour', "{0}. {1} BPM, from your busiest hour, {2}.", score.keyName, score.bpm, hour);
		}
		return localize('unwrapped.mixtape.metaPlain', "{0}. {1} BPM.", score.keyName, score.bpm);
	}

	private registerListeners(): void {
		const element = this.element;
		this._register(DOM.addDisposableListener(this.playButton, DOM.EventType.CLICK, () => this.toggle()));
		this._register(DOM.addDisposableListener(this.heroButton, DOM.EventType.CLICK, () => this.toggle()));
		this._register(DOM.addDisposableListener(this.muteButton, DOM.EventType.CLICK, () => this.player.setMuted(!this.player.isMuted)));
		this._register(DOM.addDisposableListener(element, DOM.EventType.KEY_DOWN, e => this.onKeyDown(e)));
		// The header wraps or unwraps as its labels change (Play to Pause) or the editor narrows; the rows follow it.
		const headerObserver = this._register(new DOM.DisposableResizeObserver('unwrappedMixtapeHeader', () => {
			if (this.header.offsetHeight !== this.headerHeight) {
				this.relayout();
			}
		}, DOM.getWindow(element)));
		this._register(headerObserver.observe(this.header));
		this._register(DOM.addDisposableListener(element, DOM.EventType.FOCUS_IN, e => {
			const target = e.target;
			if (!DOM.isHTMLElement(target)) {
				return;
			}
			this.lastFocus = target;
			// Focus coming back to a control under the album (closing Help, for one) goes onto the album.
			if (this.albumShown && !this.album.element.classList.contains('side') && !this.album.element.contains(target)) {
				this.album.focus();
			}
			this.updateInert();
		}));
		this._register(DOM.addDisposableListener(this.surface, DOM.EventType.FOCUS, () => {
			this.focusVisible = this.surface.matches(':focus-visible');
			this.redraw();
		}));
		this._register(DOM.addDisposableListener(this.surface, DOM.EventType.BLUR, () => {
			this.focusVisible = false;
			this.updateHover();
			this.redraw();
		}));
		for (const [target, minimap] of [[this.surface, false], [this.minimapTarget, true]] as const) {
			this._register(DOM.addDisposableListener(target, DOM.EventType.POINTER_DOWN, e => this.onPointerDown(e, minimap)));
			this._register(DOM.addDisposableListener(target, DOM.EventType.POINTER_MOVE, e => this.onPointerMove(e)));
			this._register(DOM.addDisposableListener(target, DOM.EventType.POINTER_UP, e => this.onPointerUp(e)));
			this._register(DOM.addDisposableListener(target, 'pointercancel', e => this.onPointerUp(e)));
		}
		this._register(DOM.addDisposableListener(this.surface, DOM.EventType.POINTER_LEAVE, () => {
			this.pointer = undefined;
			this.updateHover();
			this.redraw();
		}));
		this._register(DOM.addDisposableListener(this.surface, DOM.EventType.MOUSE_WHEEL, (e: WheelEvent) => {
			if (this.player.transport === MixtapeTransport.Playing || this.moment) {
				return;
			}
			e.preventDefault();
			// Trackpads send many small deltas: they add up to rows instead of rounding away.
			const rowHeight = this.tracker.layout?.rowHeight ?? 24;
			this.wheelRows += e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? e.deltaY * 30 : e.deltaY / rowHeight;
			const rows = Math.trunc(this.wheelRows);
			if (rows) {
				this.wheelRows -= rows;
				this.jump(rows, false);
			}
		}, { passive: false }));
	}

	// --- Transport

	private toggle(): void {
		if (this.player.transport === MixtapeTransport.Playing) {
			this.player.pause();
			return;
		}
		this.leaveMoment();
		if (this.player.transport === MixtapeTransport.Ended || this.albumShown) {
			this.replay();
			return;
		}
		this.begin();
		this.player.play();
	}

	/** Leaves the ready title and the album, and starts the frame loop. */
	private begin(): void {
		if (!this.started) {
			// The hero leaves with the title; Play in the header takes over its focus.
			const heroFocused = DOM.getActiveElement() === this.heroButton;
			this.started = true;
			this.readyExitStart = DOM.getWindow(this.element).performance.now();
			this.element.classList.remove('ready');
			if (heroFocused) {
				this.playButton.focus();
			}
			// Opening on the album, the song takes the stage.
			if (this.album.element.classList.contains('intro')) {
				this.relayout();
			}
		}
		this.hideAlbum();
		this.loop.start();
	}

	/** Plays the song again from the count-in. */
	private replay(): void {
		this.leaveMoment();
		this.tracker.reset();
		this.triggered = Number.NEGATIVE_INFINITY;
		this.introShown = false;
		this.begin();
		this.player.play(-this.score.countIn);
	}

	private jump(rows: number, preview = true): void {
		this.leaveMoment();
		const from = Math.max(0, Math.floor(this.player.position()));
		this.seekTo(from + rows, preview);
	}

	private seekTo(row: number, preview: boolean): void {
		const target = Math.max(0, Math.min(this.score.last, row));
		const playing = this.player.transport === MixtapeTransport.Playing;
		this.begin();
		this.tracker.reset();
		this.triggered = target - 1;
		this.introShown = true;
		this.player.seek(target);
		if (!playing) {
			this.tracker.trigger(target, this.now(), this.still);
			if (preview) {
				this.player.preview(target);
			}
		}
		this.updatePosition(true);
		this.updateHover();
		this.redraw();
	}

	private month(direction: 1 | -1): void {
		// After the last day (the final chord ringing, or the end), months count from the last day.
		const from = Math.max(0, Math.min(this.score.last, Math.floor(this.player.position())));
		const rows = this.score.rows;
		const month = (row: number) => rows[row].day ? new Date(rows[row].day!.date).getMonth() : 12;
		let row = from;
		if (direction > 0) {
			while (row < this.score.last && month(row) === month(from)) {
				row++;
			}
		} else {
			const start = (r: number) => r === 0 || month(r) !== month(r - 1);
			row = start(row) && row > 0 ? row - 1 : row;
			while (row > 0 && !start(row)) {
				row--;
			}
		}
		this.seekTo(row, true);
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (e.ctrlKey || e.metaKey || e.altKey || this.context.isChordPending()) {
			return;
		}
		const onButton = DOM.isHTMLButtonElement(e.target) || DOM.isHTMLAnchorElement(e.target);
		switch (e.key) {
			case ' ':
				if (onButton) {
					return;
				}
				if (!e.repeat) {
					this.toggle();
				}
				break;
			case 'ArrowLeft': this.jump(-7); break;
			case 'ArrowRight': this.jump(7); break;
			case 'ArrowUp': this.jump(-1); break;
			case 'ArrowDown': this.jump(1); break;
			case 'PageUp': this.month(-1); break;
			case 'PageDown': this.month(1); break;
			case 'Home':
				this.leaveMoment();
				if (this.player.transport === MixtapeTransport.Playing) {
					this.replay();
				} else {
					this.seekTo(0, false);
				}
				break;
			case 'End': this.leaveMoment(); this.seekTo(this.score.last, true); break;
			case 'm':
			case 'M':
				if (!e.repeat) {
					this.player.setMuted(!this.player.isMuted);
				}
				break;
			default: {
				// 1 to 8 play along: notes from the song's own scale, so anything you play fits.
				const index = '12345678'.indexOf(e.key);
				if (index < 0 || e.repeat) {
					return;
				}
				this.leaveMoment();
				this.jamHintShown = true;
				this.player.jam(index);
				this.tracker.jam(index, this.score.jam[index], this.now());
				this.loop.start();
				break;
			}
		}
		e.preventDefault();
		e.stopPropagation();
	}

	// --- Pointer: click a day, scratch through the year, hover for the numbers

	private onPointerDown(e: PointerEvent, minimap: boolean): void {
		if (e.button !== 0) {
			return;
		}
		this.leaveMoment();
		const target = e.currentTarget as HTMLElement;
		target.setPointerCapture(e.pointerId);
		const wasPlaying = this.player.transport === MixtapeTransport.Playing;
		this.scratch = { pointerId: e.pointerId, startY: e.offsetY, startPosition: Math.max(0, this.player.position()), wasPlaying, minimap, moved: false, lastRow: Math.floor(this.player.position()) };
		if (minimap) {
			const row = this.tracker.minimapRowAt(this.minimapY(e));
			if (wasPlaying) {
				this.player.pause();
			}
			this.scratchTo(row);
			this.scratch.moved = true;
		}
		e.preventDefault();
	}

	private onPointerMove(e: PointerEvent): void {
		const scratch = this.scratch;
		// Only the rows show a day's card; the minimap is a map of the whole year.
		if (e.currentTarget === this.surface) {
			this.pointer = { x: this.stageX(e), y: this.stageY(e) };
		}
		if (!scratch || scratch.pointerId !== e.pointerId) {
			this.updateHover();
			this.redraw();
			return;
		}
		const layout = this.tracker.layout;
		if (!layout) {
			return;
		}
		if (scratch.minimap) {
			this.scratchTo(this.tracker.minimapRowAt(this.minimapY(e)));
			return;
		}
		const dy = e.offsetY - scratch.startY;
		if (!scratch.moved && Math.abs(dy) < 5) {
			return;
		}
		if (!scratch.moved) {
			scratch.moved = true;
			this.tracker.reset();
			if (scratch.wasPlaying) {
				this.player.pause();
			}
		}
		this.scratchTo(Math.round(scratch.startPosition - dy / layout.rowHeight));
	}

	/** Moves the playhead under a scratch, playing each day it passes. */
	private scratchTo(row: number): void {
		const scratch = this.scratch;
		const target = Math.max(0, Math.min(this.score.last, row));
		if (!scratch || target === scratch.lastRow) {
			return;
		}
		const step = target > scratch.lastRow ? 1 : -1;
		const passed: number[] = [];
		for (let r = scratch.lastRow + step; r !== target + step; r += step) {
			passed.push(r);
		}
		scratch.lastRow = target;
		this.begin();
		this.player.seek(target);
		this.triggered = target;
		const now = this.now();
		const heard = passed.length > 4 ? passed.filter((_, index) => index % Math.ceil(passed.length / 4) === 0) : passed;
		heard.forEach((r, index) => {
			this.player.preview(r, index * 0.018);
			this.tracker.trigger(r, now, this.still);
		});
		this.updatePosition();
		this.updateHover();
		this.redraw();
	}

	private onPointerUp(e: PointerEvent): void {
		const scratch = this.scratch;
		if (!scratch || scratch.pointerId !== e.pointerId) {
			return;
		}
		this.scratch = undefined;
		if (!scratch.moved && !scratch.minimap) {
			const row = this.tracker.rowAt(this.stageY(e), this.player.position(), this.still);
			if (row !== undefined) {
				this.seekTo(row, true);
			}
			return;
		}
		if (scratch.wasPlaying) {
			this.player.play(Math.max(0, Math.floor(this.player.position())));
		}
	}

	private stageX(e: PointerEvent): number {
		return e.offsetX + (e.currentTarget as HTMLElement).offsetLeft;
	}

	private stageY(e: PointerEvent): number {
		return e.offsetY + (e.currentTarget as HTMLElement).offsetTop;
	}

	private minimapY(e: PointerEvent): number {
		return e.offsetY + (this.tracker.layout?.minimap.y ?? 0);
	}

	private updateHover(): void {
		const layout = this.tracker.layout;
		let row: number | undefined;
		let anchor: { x: number; y: number } | undefined;
		// While the song plays the rows run under the pointer too fast to read, so the card waits for a pause; the row
		// under the pointer still lights up.
		const playing = this.player.transport === MixtapeTransport.Playing;
		if (layout && this.pointer && !this.scratch && !this.albumShown) {
			row = this.tracker.rowAt(this.pointer.y, this.player.position(), this.still);
			anchor = playing ? undefined : { x: this.pointer.x + 18, y: this.pointer.y + 14 };
		} else if (layout && this.focusVisible && !this.albumShown) {
			row = Math.max(0, Math.floor(this.player.position()));
			const y = this.tracker.rowY(row, this.player.position(), this.still);
			anchor = playing ? undefined : { x: layout.columns[1]?.x ?? 120, y: y + layout.rowHeight + 6 };
		}
		const card = anchor ? row : undefined;
		this.hover = row;
		if (card !== this.hoverCardRow) {
			this.hoverCardRow = card;
			const data = card !== undefined ? this.score.rows[card] : undefined;
			if (data?.description) {
				DOM.clearNode(this.hoverCard);
				DOM.append(this.hoverCard, DOM.$('strong')).textContent = data.description;
				if (data.milestone) {
					DOM.append(this.hoverCard, DOM.$('span.unwrapped-mixtape-hover-milestone')).textContent = localize('unwrapped.mixtape.hover.milestone', "{0}: {1}", data.milestone.label, data.milestone.value);
				}
			}
			this.hoverCard.classList.toggle('visible', !!data?.description);
		}
		if (anchor && layout) {
			const cardWidth = 340;
			const x = Math.min(anchor.x, layout.rowsRight - cardWidth);
			const y = Math.min(anchor.y, this.height - 72);
			this.hoverCard.style.transform = `translate(${Math.round(Math.max(8, x))}px, ${Math.round(y)}px)`;
		}
	}

	// --- Frames

	private now(): number {
		return DOM.getWindow(this.element).performance.now();
	}

	private tick(): boolean {
		if (this.moment) {
			return false;
		}
		// One clock for everything: events and frames both read the page clock, so nothing starts in the past.
		const time = this.now();
		const position = this.player.position();
		const playing = this.player.transport === MixtapeTransport.Playing;
		if (playing) {
			const current = Math.floor(position);
			if (current < this.triggered) {
				this.triggered = current - 1;
			}
			for (let row = Math.max(this.triggered + 1, current - 3); row <= current; row++) {
				this.onRow(row, time);
			}
			this.triggered = Math.max(this.triggered, current);
			// The album comes in while the final chord rings, after the last number has had its moment.
			if (position >= this.score.end + 14 && !this.albumShown) {
				this.showAlbum(!this.still);
			}
		}
		if (this.pointer) {
			this.updateHover();
		}
		this.draw(time);
		const readyLeaving = this.started && time - this.readyExitStart < 700;
		return playing || readyLeaving || (this.still ? this.tracker.jamming : this.tracker.busy) || (this.albumShown && time - this.albumStart < 900);
	}

	private onRow(row: number, time: number): void {
		const score = this.score;
		if (row < 0) {
			if (!this.introShown && score.intro) {
				this.introShown = true;
				this.tracker.intro(score.intro, time, this.still ? 'static' : 'sweep');
				this.context.announce(localize('unwrapped.mixtape.announce.intro', "{0} {1}. {2}", score.intro.title, score.intro.value, score.intro.tempo));
			}
			return;
		}
		if (row > score.end) {
			return;
		}
		this.tracker.trigger(row, time, this.still);
		if (!this.jamHintShown && row >= 16 && row < 40) {
			this.jamHintShown = true;
			this.tracker.hint(localize('unwrapped.mixtape.jamHint', "Press 1 to 8 to play along"), time);
		}
		const milestone = score.rows[row].milestone;
		if (milestone) {
			this.tracker.drop(milestone, time, this.still ? 'static' : 'sweep');
			this.context.announce(milestone.announcement);
		}
	}

	private updatePosition(seeking = false): void {
		const row = Math.max(0, Math.min(this.score.last, Math.floor(this.player.position())));
		const data = this.score.rows[row];
		if (row !== this.shownRow) {
			this.shownRow = row;
			this.position.textContent = localize('unwrapped.mixtape.position', "Day {0}, {1}", row + 1, data.date);
		}
		// While the song plays the slider keeps still unless you move it, so a screen reader doesn't read every day
		// over the milestones.
		if (row !== this.spokenRow && (seeking || this.player.transport !== MixtapeTransport.Playing)) {
			this.spokenRow = row;
			this.surface.setAttribute('aria-valuenow', String(row + 1));
			this.surface.setAttribute('aria-valuetext', data.description);
		}
	}

	private updateTransport(): void {
		const playing = this.player.transport === MixtapeTransport.Playing;
		const ended = this.player.transport === MixtapeTransport.Ended;
		this.playIcon.className = ThemeIcon.asClassName(playing ? Codicon.debugPause : ended ? Codicon.debugRestart : Codicon.play);
		this.playLabel.textContent = playing
			? localize('unwrapped.mixtape.pause', "Pause")
			: ended ? localize('unwrapped.mixtape.playAgain', "Play Again") : this.started ? localize('unwrapped.mixtape.resume', "Play") : localize('unwrapped.mixtape.play', "Play Your Year");
		this.playButton.setAttribute('aria-pressed', String(playing));
		const muted = this.player.isMuted;
		this.muteIcon.className = ThemeIcon.asClassName(muted ? Codicon.mute : Codicon.unmute);
		this.muteButton.setAttribute('aria-label', muted ? localize('unwrapped.mixtape.unmute', "Unmute (M)") : localize('unwrapped.mixtape.mute', "Mute (M)"));
		this.muteButton.setAttribute('aria-pressed', String(muted));
		this.muteButton.title = muted ? localize('unwrapped.mixtape.unmute', "Unmute (M)") : localize('unwrapped.mixtape.mute', "Mute (M)");
		this.element.classList.toggle('playing', playing);
		this.element.classList.toggle('ready', !this.started && !this.still);
		if (playing) {
			this.loop.start();
		}
		// The album comes in a moment after the last day; if no frames ran meanwhile (a covered window), the end
		// still brings it.
		if (ended && !this.albumShown && !this.moment) {
			this.showAlbum(!this.still);
		}
		this.updatePosition();
		this.updateHover();
		this.redraw();
	}

	private showAlbum(animate: boolean): void {
		const hadFocus = DOM.isAncestorOfActiveElement(this.element);
		this.albumShown = true;
		this.albumStart = this.now();
		this.album.element.classList.remove('hidden');
		const covers = !this.album.element.classList.contains('side');
		this.album.element.classList.toggle('entering', animate && covers);
		this.element.classList.add('album');
		this.hover = undefined;
		this.hoverCardRow = undefined;
		this.hoverCard.classList.remove('visible');
		this.relayout();
		if (!this.moment) {
			const verdict = this.context.year.verdict;
			this.context.announce(verdict
				? localize('unwrapped.mixtape.announce.album', "The album: {0}, the mixtape, by {1}.", this.context.year.year, verdict.title)
				: localize('unwrapped.mixtape.announce.albumYou', "The album: {0}, the mixtape.", this.context.year.year));
		}
		// The album covers the controls, so focus moves onto it.
		if (hadFocus && covers) {
			this.album.focus();
		}
	}

	private hideAlbum(): void {
		if (!this.albumShown) {
			return;
		}
		const covers = !this.album.element.classList.contains('side');
		const hadFocus = covers && DOM.isAncestorOfActiveElement(this.album.element);
		this.albumShown = false;
		this.album.element.classList.toggle('hidden', covers);
		this.element.classList.remove('album');
		this.relayout();
		// Focus leaves with the album, to Play, where every key keeps working.
		if (hadFocus) {
			this.playButton.focus();
		}
	}

	private draw(time: number): void {
		const playing = this.player.transport === MixtapeTransport.Playing;
		const position = this.player.position();
		this.updatePosition();
		const still = this.still;
		this.tracker.draw({
			position: still && playing ? Math.floor(position) : position,
			time,
			playing,
			reduced: still,
			focused: this.focusVisible && DOM.getActiveElement() === this.surface,
			hover: this.hover,
			// Reduced motion keeps the meters still.
			level: still ? 0 : playing ? this.player.level() : this.moment === 'playing' || this.moment === 'drop' ? 0.62 : 0,
			ready: !still && (!this.started || time - this.readyExitStart < 700),
			readyExit: this.started ? (time - this.readyExitStart) / 600 : 0,
		});
	}

	private redraw(): void {
		if (!this.width) {
			return;
		}
		if (this.moment) {
			this.draw(this.momentTime);
		} else if (!this.loop.running) {
			this.draw(this.now());
		}
	}

	// --- Layout and lifecycle

	layout(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.relayout();
	}

	private relayout(): void {
		const { width, height } = this;
		if (!width || !height) {
			return;
		}
		const compact = width < 720;
		this.element.classList.toggle('compact', compact);
		this.element.classList.toggle('ready', !this.started && !this.still);
		// Reduced motion keeps the album beside the tracker, so the whole year is readable at once.
		const panel = this.still && !compact ? Math.round(Math.min(480, width * 0.34)) : 0;
		this.header.style.left = `${compact ? 12 : switcherRight}px`;
		this.header.style.right = `${panel + 16}px`;
		this.header.classList.toggle('beside', panel > 0);
		// The rows start below the header, which wraps onto more lines in narrow editors.
		this.headerHeight = this.header.offsetHeight;
		const top = Math.max(compact ? 112 : 84, this.header.offsetTop + this.headerHeight + 8);
		const layout = this.tracker.resize(width, height, top, panel);
		this.layoutChannels(layout);
		const readyLeft = Math.round(layout.lineRight + layout.charWidth * 1.4);
		const readyTop = layout.rowsTop + layout.rowHeight;
		const readyWidth = layout.rowsRight - readyLeft - 16;
		const readyHeight = layout.rowsBottom - readyTop;
		this.readyPanel.style.left = `${readyLeft}px`;
		this.readyPanel.style.top = `${readyTop}px`;
		this.readyPanel.style.width = `${readyWidth}px`;
		this.readyPanel.style.height = `${readyHeight}px`;
		this.readyYear.style.fontSize = `${Math.round(Math.min(readyWidth * 0.34, readyHeight * 0.3, 230))}px`;
		this.surface.style.top = `${layout.rowsTop}px`;
		this.surface.style.width = `${layout.rowsRight}px`;
		this.surface.style.height = `${layout.rowsBottom - layout.rowsTop}px`;
		const { minimap } = layout;
		this.minimapTarget.style.left = `${minimap.x}px`;
		this.minimapTarget.style.top = `${minimap.y}px`;
		this.minimapTarget.style.width = `${minimap.width}px`;
		this.minimapTarget.style.height = `${minimap.height}px`;
		const album = this.album.element;
		// Reduced motion in a small editor opens on the album, under Play, so the still composition is whole there too.
		const intro = this.still && compact && !this.started && !this.albumShown;
		album.classList.toggle('side', panel > 0);
		album.classList.toggle('intro', intro);
		album.classList.toggle('hidden', !this.albumShown && panel === 0 && !intro);
		album.style.width = panel > 0 ? `${panel}px` : '';
		// (A few pixels above the rows, so nothing of them peeks out above it.)
		album.style.top = intro ? `${top - 4}px` : '';
		this.updateInert();
		// The album: a big cover, at least half the stage tall, with the track list beside it. Big stages scale it all up.
		const zoom = panel > 0 || compact ? 1 : Math.max(1, Math.min(1.75, height / 820, width / 1300));
		const albumWidth = width / zoom;
		const albumHeight = height / zoom;
		const coverSize = panel > 0
			? panel - 48
			: compact ? Math.min(width - 32, (height - (intro ? top : 0)) * 0.5) : Math.min(albumHeight * 0.68, albumWidth * 0.46, 760);
		const bodyWidth = albumWidth - coverSize - 160;
		// Beside the tracker, the cover takes the height the title, tracks and actions leave (padding, gap and some air).
		this.album.layout(coverSize, panel === 0 && !compact && bodyWidth >= 900 && this.context.year.chapters.length >= 9 ? 2 : 1, zoom, panel > 0 ? height - 72 : undefined);
		this.redraw();
		// A control that just went under the album or out of sight (a resize, reduced motion turning on or off) hands
		// focus to the experience. Check the element itself: the browser lets go of it only later.
		const active = DOM.getActiveElement();
		if (DOM.isHTMLElement(active) && this.element.contains(active) && (!!active.closest('[inert]') || !active.checkVisibility({ visibilityProperty: true }))) {
			this.focus();
		}
	}

	/**
	 * While the album covers the stage, the controls under it leave the tab order. If focus is away meanwhile (in Help,
	 * say), the control it will come back to stays focusable, and hands focus to the album when it gets there.
	 */
	private updateInert(): void {
		const album = this.album.element;
		const covers = this.albumShown && !album.classList.contains('side');
		// Opening on the album, only the rows are under it; Play stays in the header above.
		const rowsCovered = covers || album.classList.contains('intro');
		const away = !DOM.isAncestorOfActiveElement(this.element);
		const keep = (control: HTMLElement) => away && !!this.lastFocus && control.contains(this.lastFocus);
		this.header.inert = covers && !keep(this.header);
		for (const control of [this.surface, this.minimapTarget, this.readyPanel]) {
			control.inert = rowsCovered && !keep(control);
		}
	}

	private layoutChannels(layout: IMixtapeLayout): void {
		DOM.clearNode(this.channelHeaders);
		this.channelHeaders.style.top = `${layout.top}px`;
		this.channelHeaders.style.height = `${layout.headerHeight}px`;
		const labels: Record<string, [ThemeIcon, string]> = {
			date: [Codicon.calendar, localize('unwrapped.mixtape.channel.date', "Day")],
			lead: this.score.hasChat ? [Codicon.commentDiscussion, localize('unwrapped.mixtape.channel.lead', "Chat turns")] : [Codicon.save, localize('unwrapped.mixtape.channel.leadSaves', "Saves")],
			hats: [Codicon.save, localize('unwrapped.mixtape.channel.hats', "Saves")],
			drums: [Codicon.gitCommit, localize('unwrapped.mixtape.channel.drums', "Commits")],
			bass: [Codicon.piano, localize('unwrapped.mixtape.channel.bass', "Bass")],
			chord: [Codicon.music, localize('unwrapped.mixtape.channel.chord', "Chord")],
			comment: [Codicon.note, localize('unwrapped.mixtape.channel.comment', "That day")],
		};
		for (const column of layout.columns) {
			const [icon, label] = labels[column.kind];
			const item = DOM.append(this.channelHeaders, DOM.$('.unwrapped-mixtape-channel'));
			item.style.left = `${column.x}px`;
			item.style.maxWidth = `${Math.max(column.width, 80)}px`;
			item.dataset.channel = column.kind as MixtapeChannel;
			DOM.append(item, DOM.$(ThemeIcon.asCSSSelector(icon)));
			DOM.append(item, DOM.$('span')).textContent = label;
		}
	}

	focus(): void {
		if (this.albumShown && !this.album.element.classList.contains('side')) {
			this.album.focus();
		} else if (!this.started && !this.still) {
			this.heroButton.focus();
		} else {
			this.playButton.focus();
		}
	}

	restart(): void {
		const hadFocus = DOM.isAncestorOfActiveElement(this.element);
		this.moment = undefined;
		this.element.classList.remove('moment');
		this.player.reset();
		this.tracker.reset();
		this.started = false;
		this.triggered = Number.NEGATIVE_INFINITY;
		this.introShown = false;
		this.jamHintShown = false;
		this.scratch = undefined;
		this.wheelRows = 0;
		this.hover = undefined;
		this.hoverCardRow = undefined;
		this.hoverCard.classList.remove('visible');
		this.hideAlbum();
		this.relayout();
		this.updateTransport();
		this.redraw();
		// Back on the ready screen, focus returns to its Play.
		if (hadFocus) {
			this.focus();
		}
	}

	setVisible(visible: boolean): void {
		if (!visible) {
			this.player.pause();
			this.player.rest();
		}
		this.loop.setVisible(visible);
		if (visible) {
			this.redraw();
		}
	}

	/** Leaves a still moment, so the next play starts from a clean state. */
	private leaveMoment(): void {
		if (this.moment) {
			this.moment = undefined;
			this.element.classList.remove('moment');
			this.tracker.reset();
			this.relayout();
		}
	}

	showMoment(moment: string): boolean {
		if (!this.moments.includes(moment)) {
			return false;
		}
		this.loop.stop();
		this.player.reset();
		this.tracker.reset();
		this.hideAlbum();
		this.moment = moment as MixtapeMoment;
		this.element.classList.add('moment');
		this.relayout();
		const time = this.momentTime = this.now();
		const score = this.score;
		this.started = moment !== 'ready';
		this.readyExitStart = time - 10_000;
		this.hover = undefined;
		this.hoverCardRow = undefined;
		this.hoverCard.classList.remove('visible');
		if (moment === 'playing') {
			// Mid-song in the busy autumn: the last rows still lit, their notes in the air.
			const row = Math.min(score.last, (score.streak?.start ?? Math.floor(score.last * 0.85)) + 6);
			this.player.seek(row);
			for (let r = row - 7; r <= row; r++) {
				this.tracker.trigger(r, time - (row - r) * score.rowSeconds * 1000, false);
			}
		} else if (moment === 'drop') {
			const milestone = score.milestones.find(item => item.id === 'busiest') ?? score.milestones[0];
			this.player.seek(milestone.row);
			for (let r = milestone.row - 3; r <= milestone.row; r++) {
				this.tracker.trigger(r, time - (milestone.row - r) * score.rowSeconds * 1000, false);
			}
			this.tracker.drop(milestone, time, 'pinned');
		} else if (moment === 'album') {
			this.player.seek(score.last);
			this.showAlbum(false);
		}
		this.tracker.settle();
		this.updateTransport();
		this.draw(time);
		return true;
	}
}

export const unwrappedMixtape: IUnwrappedExperienceDescriptor = {
	id: 'mixtape',
	label: localize('unwrapped.mixtape.label', "Mixtape"),
	description: localize('unwrapped.mixtape.description', "Your year as a song. Press Play to hear it while the editor plays along."),
	create: (instantiationService, container, context) => instantiationService.createInstance(UnwrappedMixtape, container, context),
};
