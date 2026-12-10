/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedSkyline.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { formatUnwrappedNumber, unwrappedShareHashtag } from '../unwrappedPresentation.js';
import { IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor, UnwrappedCanvas, unwrappedEase, UnwrappedLoop, UnwrappedPoster } from './unwrappedCelebration.js';
import { createSkylineScene, cssRgb, ISkylineFonts, ISkylinePalette, ISkylinePose, ISkylineScene, ISkylineSign, ISkylineSignLayout, layoutSkylineSign, lerpSkylinePose, mixRgb, SkylineCity, skylinePalette, SkylineRenderer, skylineRiseSpread, skylineTextScale } from './unwrappedSkylineScene.js';
import { buildSkylineOverview, buildSkylineStops, fitSkylinePose, ISkylineStop, skylineCount, skylineDayPose, skylineFinaleSign, skylineIsTall, skylineTrackPose } from './unwrappedSkylineTour.js';

const moments = ['grid', 'rise', 'busiest', 'streak', 'hour', 'quiet', 'saves', 'commits', 'languages', 'github', 'verdict', 'finale'] as const;

/** The pill in the top left corner, with room around it. Key text and controls stay out of it. */
const cornerWidth = 228;
const cornerHeight = 56;

/** Seconds of the rise stop before the first tower moves, while the camera starts to tilt. */
const riseDelay = 0.55;

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
	return clamp(value, 0, 1);
}

/** The camera flying from a pose to wherever it is headed. */
interface IFlight {
	readonly from: ISkylinePose;
	readonly start: number;
	readonly duration: number;
	readonly hop: number;
}

/** A sign laid out and placed on screen, with the pole that ties it to the city. */
interface IPlacedSign {
	readonly layout: ISkylineSignLayout;
	/** The width the layout wrapped to, so a changing value can be laid out the same way. */
	readonly maxWidth: number;
	readonly x: number;
	readonly y: number;
	readonly pole?: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };
}

/**
 * Skyline: the year as a city. The contribution graph rises into 3D, one tower per day built from that day's chat
 * turns, saves and commits. A flyover visits the busiest day, the longest streak, the busiest hour, the quiet stretch
 * and the chapters, then night falls and every chat turn becomes a lit window. People can turn, tilt and zoom the
 * city, point at any day, and walk the days with the keyboard.
 */
class UnwrappedSkyline extends Disposable implements IUnwrappedExperience {
	readonly moments: readonly string[] = moments;
	readonly help: readonly string[];
	private readonly element: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly canvas: UnwrappedCanvas;
	private readonly loop: UnwrappedLoop;
	private readonly shareHost: HTMLElement;
	private readonly share = this._register(new MutableDisposable());
	private readonly transport: HTMLElement;
	private readonly playButton: HTMLButtonElement;
	private readonly playIcon: HTMLElement;
	private readonly nextButton: HTMLButtonElement;
	private readonly city: SkylineCity;
	private readonly renderer: SkylineRenderer;
	private readonly stops: readonly ISkylineStop[];
	private readonly overview: ISkylineStop;
	private readonly fonts: ISkylineFonts;
	private readonly scene: ISkylineScene;
	/** Running totals of the floor the rise counts, by day, for the readout. */
	private readonly running: Float64Array;
	private palette: ISkylinePalette;
	private reduced: boolean;
	private width = 0;
	private height = 0;

	private stop: ISkylineStop;
	private stopIndex = -1;
	/** Seconds since arriving at the stop. Keeps running while paused, so a stop always finishes arriving. */
	private local = 0;
	/** Seconds the camera has drifted at this stop: only while the tour plays. */
	private drifted = 0;
	private playing = false;
	/** Seconds since the experience started, for blinking and flights. */
	private clock = 0;
	/** Seconds since anything changed, so a paused city stops drawing. */
	private idle = 0;
	/** Inside a frame of the loop. */
	private ticking = false;

	private flight: IFlight | undefined;
	private basePose: ISkylinePose;
	private readonly poses = new Map<string, ISkylinePose>();
	private dayTarget: number | undefined;
	private dayYaw = 0;
	private yawOffset = 0;
	private yawGoal = 0;
	private pitchOffset = 0;
	private pitchGoal = 0;
	private zoom = 1;
	private zoomGoal = 1;
	private yawVelocity = 0;
	private pitchVelocity = 0;
	private drag: { readonly id: number; readonly x: number; readonly y: number; lastX: number; lastY: number; lastTime: number; moved: boolean } | undefined;
	private leaving: { readonly signs: readonly ISkylineSign[]; readonly start: number } | undefined;
	private readonly layouts = new Map<string, ISkylineSignLayout>();
	private sharePlaced: string | undefined;
	/** The VS Code logo for the poster. It loads with CORS where it is served over the web, so the image stays exportable. */
	private readonly logo: HTMLImageElement;
	/** Where the pointer rests over the city, so the hover can follow a moving camera without reading layout. */
	private pointer: { x: number; y: number } | undefined;
	/** The stop's signs step aside while the camera holds a day. */
	private signPresence = 1;
	/** The camera's pitch on screen before the lift over the city, so a flight can start from it without lifting twice. */
	private viewPitch = 0;
	/** The tour controls' width, read once per layout, so the paused hint can sit beside them. */
	private transportWidth = 120;
	private shareShown = false;
	private announcedDay: number | undefined;

	constructor(
		container: HTMLElement,
		private readonly context: IUnwrappedExperienceContext,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		const year = context.year;
		this.city = new SkylineCity(year);
		this.renderer = new SkylineRenderer(this.city);
		this.stops = buildSkylineStops(year, this.city);
		this.overview = buildSkylineOverview(year, this.city);
		this.fonts = { code: context.codeFont, ui: context.uiFont };
		this.palette = skylinePalette(context.colors.get());
		this.reduced = context.reducedMotion.get();
		this.stop = this.stops[0];
		this.basePose = this.stop.pose(1280, 800);
		this.scene = createSkylineScene(this.basePose);
		this.scene.hour = year.peakHour ?? 12;
		this.running = new Float64Array(this.city.towers.length);
		let total = 0;
		for (const tower of this.city.towers) {
			total += this.city.hasChat ? tower.day.turns : tower.day.saves;
			this.running[tower.day.index] = total;
		}

		this.logo = DOM.$<HTMLImageElement>('img');
		this.logo.crossOrigin = /^https?:/.test(context.logoUrl) ? 'anonymous' : null;
		this.logo.src = context.logoUrl;

		this.element = DOM.append(container, DOM.$('.unwrapped-skyline'));
		this._register(toDisposable(() => this.element.remove()));
		this.stage = DOM.append(this.element, DOM.$('.unwrapped-skyline-stage'));
		this.stage.tabIndex = 0;
		this.stage.setAttribute('role', 'application');
		this.stage.setAttribute('aria-roledescription', localize('unwrapped.skyline.roledescription', "city"));
		this.stage.setAttribute('aria-label', localize('unwrapped.skyline.aria', "Your {0} as a city, one tower for every day. Drag or use the arrow keys to turn it, and Shift with the arrow keys to walk the days.", year.year));
		this.canvas = this._register(new UnwrappedCanvas(this.stage, 'unwrapped-skyline-canvas'));
		this.loop = this._register(new UnwrappedLoop(this.stage, (_time, delta) => this.tick(delta)));

		this.shareHost = DOM.append(this.element, DOM.$('.unwrapped-skyline-share'));
		this.shareHost.hidden = true;

		this.transport = DOM.append(this.element, DOM.$('.unwrapped-skyline-transport'));
		this.transport.setAttribute('role', 'group');
		this.transport.setAttribute('aria-label', localize('unwrapped.skyline.transport', "Tour"));
		const button = (icon: ThemeIcon, label: string, run: () => void) => {
			const item = DOM.append(this.transport, DOM.$<HTMLButtonElement>('button.unwrapped-skyline-transport-button'));
			item.type = 'button';
			item.setAttribute('aria-label', label);
			const glyph = DOM.append(item, DOM.$(ThemeIcon.asCSSSelector(icon), { 'aria-hidden': 'true' }));
			this._register(this.hoverService.setupDelayedHover(item, () => ({ content: item.getAttribute('aria-label') ?? label })));
			this._register(DOM.addDisposableListener(item, DOM.EventType.CLICK, () => run()));
			return { item, glyph };
		};
		const play = button(Codicon.debugPause, localize('unwrapped.skyline.pause', "Pause Tour (Space)"), () => this.togglePlay());
		this.playButton = play.item;
		this.playIcon = play.glyph;
		this.playButton.classList.add('play');
		button(Codicon.debugStepBack, localize('unwrapped.skyline.previous', "Previous Stop (Page Up)"), () => this.step(-1)).item.classList.add('back');
		this.nextButton = button(Codicon.debugStepOver, localize('unwrapped.skyline.next', "Next Stop (Page Down)"), () => this.step(1)).item;
		this.nextButton.classList.add('over');
		button(Codicon.debugRestart, localize('unwrapped.skyline.replay', "Replay Tour (Home)"), () => this.restart()).item.classList.add('restart');

		this.help = [
			this.city.hasChat
				? localize('unwrapped.skyline.help.city', "Every day of your year is a tower: chat turns at the base, saves in the middle and commits on top. Days with nothing are flat squares and days still to come are outlines.")
				: localize('unwrapped.skyline.help.cityNoChat', "Every day of your year is a tower: saves at the base and commits on top. Days with nothing are flat squares and days still to come are outlines."),
			this.city.hasChat
				? localize('unwrapped.skyline.help.tour', "A tour flies over your busiest day, your longest streak, your busiest hour, your quiet stretch and your chapters, then night falls and your chat turns light the windows. Space pauses and resumes it, Page Down and Page Up step between stops, Home replays it and End jumps to the end.")
				: localize('unwrapped.skyline.help.tourNoChat', "A tour flies over your busiest day, your longest streak, your busiest hour, your quiet stretch and your chapters, then night falls and your saves light the windows. Space pauses and resumes it, Page Down and Page Up step between stops, Home replays it and End jumps to the end."),
			localize('unwrapped.skyline.help.camera', "Drag, or use Left and Right Arrow, to turn the city. Drag up and down, or use Up and Down Arrow, to tilt it. Scroll, or press + and -, to zoom. Double-click or press 0 to reset the view."),
			localize('unwrapped.skyline.help.days', "Shift with Left and Right Arrow walks one day at a time, and Shift with Up and Down Arrow a week at a time; each day is read out. Enter flies to that day and Escape lets go of it. Point at a tower to see its day, and click it to fly there."),
			localize('unwrapped.skyline.help.ripple', "Click the ground between the towers, or press Shift+Enter, to send a ripple through the city from there."),
			localize('unwrapped.skyline.help.share', "The end of the tour has Copy Image, Save Image, Copy Text and Replay. The image is your city at night with your totals and verdict. Like a contribution graph it shows the shape of your year, with no dates, no numbers for single days and no names of projects, models or tools."),
		];

		this.registerInput();
		this._register(autorun(reader => {
			this.palette = skylinePalette(this.context.colors.read(reader));
			this.layouts.clear();
			this.element.classList.toggle('high-contrast', this.palette.highContrast);
			this.render();
		}));
		let first = true;
		this._register(autorun(reader => {
			const reduced = this.context.reducedMotion.read(reader);
			if (first) {
				first = false;
				return;
			}
			this.reduced = reduced;
			if (reduced) {
				this.loop.stop();
				this.cut(this.stop, this.stopIndex);
			} else {
				// Motion is back: the still stays until the person plays it, with the controls to do so.
				this.element.classList.remove('reduced');
				this.signPresence = this.dayTarget === undefined ? 1 : 0;
				this.updateTransport();
				this.render();
			}
		}));
		this.restart();
	}

	// #region Timeline

	private get last(): number {
		return this.stops.length - 1;
	}

	/** Flies to a stop of the tour. */
	private enter(index: number): void {
		const stop = this.stops[clamp(index, 0, this.last)];
		this.leaving = this.stop && this.stop !== stop ? { signs: this.signsOf(this.stop), start: this.clock } : undefined;
		this.stop = stop;
		this.stopIndex = this.stops.indexOf(stop);
		this.local = 0;
		this.drifted = 0;
		this.flight = { from: this.basePose, start: this.clock, duration: stop.flight, hop: stop.hop };
		this.dayTarget = undefined;
		this.scene.focus = undefined;
		this.announcedDay = undefined;
		this.yawGoal = 0;
		this.pitchGoal = 0;
		this.zoomGoal = 1;
		this.yawVelocity = this.pitchVelocity = 0;
		this.idle = 0;
		if (stop.announce) {
			this.context.announce(stop.announce);
		}
		this.updateTransport();
		this.wake();
	}

	/** Shows a stop settled and still: no flight, no growth, everything in its place. */
	private cut(stop: ISkylineStop, index: number): void {
		this.element.classList.toggle('reduced', this.reduced);
		this.scene.ripple = undefined;
		this.scene.bounce = undefined;
		this.scene.lifts.clear();
		this.stop = stop;
		this.stopIndex = index;
		this.local = stop.id === 'finale' || stop.id === 'overview' ? 1000 : stop.duration;
		this.drifted = 0;
		this.playing = false;
		this.flight = undefined;
		this.leaving = undefined;
		this.dayTarget = undefined;
		this.scene.focus = undefined;
		this.announcedDay = undefined;
		this.yawOffset = this.yawGoal;
		this.pitchOffset = this.pitchGoal;
		this.zoom = this.zoomGoal;
		this.yawVelocity = 0;
		this.pitchVelocity = 0;
		const scene = this.scene;
		const targets = stop.targets;
		scene.dim = [...targets.dim];
		scene.quiet = targets.quiet;
		scene.beam = targets.beam;
		scene.spot = targets.spot;
		scene.spotlight = stop.run;
		scene.night = targets.night;
		scene.outline = targets.outline;
		scene.sky = targets.sky;
		scene.labels = targets.labels;
		scene.ghosts = targets.ghosts;
		scene.solo = targets.solo;
		scene.full = [...targets.full];
		scene.streak = targets.streak;
		scene.windows = stop.id === 'finale' ? 1 : 0;
		scene.grid = Infinity;
		scene.rise = stop.id === 'grid' ? -1 : Infinity;
		scene.wave = -1;
		this.basePose = this.poseOf(stop);
		this.updateTransport();
		this.render();
	}

	private step(direction: 1 | -1): void {
		if (this.reduced) {
			// The still starts on the overview; stepping walks the stops from there.
			const index = this.stopIndex + direction;
			if (index < 0) {
				this.cut(this.overview, -1);
				this.context.announce(this.overview.announce);
			} else if (index <= this.last) {
				this.cut(this.stops[index], index);
				this.context.announce(this.stops[index].announce);
			}
			return;
		}
		const index = clamp(this.stopIndex + direction, 0, this.last);
		if (index !== this.stopIndex || direction < 0) {
			this.enter(index);
		}
	}

	private togglePlay(): void {
		if (this.reduced) {
			this.step(1);
			return;
		}
		if (this.stopIndex < 0) {
			// From the still overview, play the tour from the start.
			this.playing = true;
			this.enter(0);
			return;
		}
		if (this.stop.id === 'finale') {
			return;
		}
		if (this.dayTarget !== undefined) {
			this.release();
		}
		this.playing = !this.playing;
		if (this.playing) {
			this.scene.focus = undefined;
			this.announcedDay = undefined;
			this.yawGoal = 0;
			this.pitchGoal = 0;
			this.zoomGoal = 1;
			this.yawVelocity = this.pitchVelocity = 0;
			this.flight = { from: this.basePose, start: this.clock, duration: 1.2, hop: 0 };
		}
		this.idle = 0;
		this.context.announce(this.playing ? localize('unwrapped.skyline.resumed', "Tour resumed.") : localize('unwrapped.skyline.paused', "Tour paused."));
		this.updateTransport();
		this.wake();
	}

	/** Lets the person take the camera: the tour waits until they press Space or Continue. */
	private pause(): void {
		if (this.playing && this.stop.id !== 'finale') {
			this.playing = false;
			this.updateTransport();
			this.context.announce(localize('unwrapped.skyline.paused', "Tour paused."));
		}
	}

	private updateTransport(): void {
		// At the end of the tour there is nothing left to play or step to, like the debug toolbar's actions that don't apply.
		const ended = this.stopIndex === this.last;
		const playing = this.playing && !this.reduced && !ended;
		const label = this.reduced
			? localize('unwrapped.skyline.stepNext', "Next Stop (Space)")
			: playing ? localize('unwrapped.skyline.pause', "Pause Tour (Space)") : localize('unwrapped.skyline.continue', "Continue Tour (Space)");
		this.playButton.setAttribute('aria-label', label);
		this.playButton.classList.toggle('paused', !playing);
		for (const item of [this.playButton, this.nextButton]) {
			item.classList.toggle('disabled', ended);
			if (ended) {
				item.setAttribute('aria-disabled', 'true');
			} else {
				item.removeAttribute('aria-disabled');
			}
		}
		this.playIcon.className = '';
		this.playIcon.classList.add(...ThemeIcon.asClassNameArray(playing ? Codicon.debugPause : Codicon.debugContinue));
	}

	restart(): void {
		this.reduced = this.context.reducedMotion.get();
		this.clock = 0;
		this.idle = 0;
		this.dayTarget = undefined;
		this.yawOffset = this.yawGoal = 0;
		this.pitchOffset = this.pitchGoal = 0;
		this.zoom = this.zoomGoal = 1;
		this.yawVelocity = this.pitchVelocity = 0;
		this.scene.hover = undefined;
		this.scene.focus = undefined;
		this.scene.bounce = undefined;
		this.scene.ripple = undefined;
		this.scene.lifts.clear();
		this.leaving = undefined;
		if (this.reduced) {
			this.loop.stop();
			this.cut(this.overview, -1);
			return;
		}
		this.scene.dim = [0, 0, 0];
		this.scene.night = this.scene.outline = this.scene.windows = this.scene.streak = this.scene.quiet = this.scene.beam = this.scene.sky = this.scene.spot = this.scene.solo = 0;
		this.scene.full = [0, 0, 0];
		this.scene.labels = 0;
		this.element.classList.remove('reduced');
		this.stop = this.stops[0];
		this.basePose = this.poseOf(this.stop);
		this.playing = true;
		this.enter(0);
	}

	// #endregion

	// #region Frame

	private wake(): void {
		if (this.reduced) {
			this.render();
		} else if (!this.ticking) {
			// Starting the loop from inside its own frame would schedule a second frame chain.
			this.loop.start();
		}
	}

	private tick(delta: number): boolean {
		this.ticking = true;
		try {
			return this.frame(delta);
		} finally {
			this.ticking = false;
		}
	}

	private frame(delta: number): boolean {
		const dt = Math.min(0.064, delta / 1000);
		this.clock += dt;
		this.idle += dt;
		if (this.playing || this.stop.id === 'finale') {
			this.local += dt;
			// The camera drifts while the tour plays; the finale's turntable turns from rest however the finale was reached.
			if (this.local > this.driftStart()) {
				this.drifted += dt;
			}
			if (this.playing && this.local >= this.stop.duration && this.stopIndex < this.last) {
				this.enter(this.stopIndex + 1);
			}
		} else {
			// Paused: the stop still finishes arriving (its sign, its highlights), but the tour waits.
			this.local = Math.max(this.local, Math.min(this.local + dt, this.stop.duration - 0.001));
		}
		this.update(dt);
		const settled = this.settled();
		this.render(settled);
		return !settled;
	}

	/** When the camera starts to drift at the current stop. */
	private driftStart(): number {
		return this.stop.id === 'rise' ? riseDelay + skylineRiseSpread + 2.05 : this.stop.flight;
	}

	/** When a stop has finished arriving: its counts, lists, growth and typing all done. */
	private arrivalEnd(): number {
		switch (this.stop.id) {
			case 'grid': return 1.7;
			case 'rise': return riseDelay + skylineRiseSpread + 2.1;
			case 'overview': return 0;
			default: return this.stop.flight + 3;
		}
	}

	private settled(): boolean {
		if (this.drag || this.flight || (this.playing && this.stop.id !== 'finale')) {
			return false;
		}
		if (!this.reduced && this.local < Math.min(this.stop.duration - 0.01, this.arrivalEnd())) {
			return false;
		}
		// The finale holds until its turntable comes to rest, timed from when it started turning.
		if (this.stop.id === 'finale' && this.drifted < 46 - this.stop.flight) {
			return false;
		}
		if (Math.abs(this.yawVelocity) > 0.0005 || Math.abs(this.pitchVelocity) > 0.0005 || Math.abs(this.yawGoal - this.yawOffset) > 0.0005 || Math.abs(this.pitchGoal - this.pitchOffset) > 0.0005 || Math.abs(this.zoomGoal - this.zoom) > 0.0005) {
			return false;
		}
		const stop = this.stop;
		const targets = stop.targets;
		const scene = this.scene;
		const near = (a: number, b: number) => Math.abs(a - b) < 0.003;
		const values = [scene.night, scene.outline, scene.sky, scene.quiet, scene.beam, scene.spot, scene.labels, scene.ghosts, scene.solo, ...scene.dim, ...scene.full];
		const goals = [targets.night, targets.outline, targets.sky, targets.quiet, targets.beam, stop.run ? targets.spot : 0, targets.labels, targets.ghosts, targets.solo, ...targets.dim, ...targets.full];
		if (values.some((value, i) => !near(value, goals[i]))) {
			return false;
		}
		if (this.stop.id !== 'streak' && !near(scene.streak, targets.streak)) {
			return false;
		}
		if (this.leaving && this.clock - this.leaving.start < 0.4) {
			return false;
		}
		if (Math.abs(this.signPresence - (this.dayTarget === undefined ? 1 : 0)) > 0.01) {
			return false;
		}
		if (this.scene.bounce && this.clock - this.scene.bounce.time < 1.7) {
			return false;
		}
		if (this.scene.ripple && this.clock - this.scene.ripple.time < 4.5) {
			return false;
		}
		for (const time of this.scene.lifts.values()) {
			if (this.clock - time < 0.95) {
				return false;
			}
		}
		return this.idle > (scene.beam > 0.01 || this.stop.id === 'verdict' ? 8 : 1.5);
	}

	private update(dt: number): void {
		const scene = this.scene;
		const stop = this.stop;
		const targets = stop.targets;
		const smooth = (current: number, target: number, tau: number) => current + (target - current) * (1 - Math.exp(-dt / tau));
		const arrived = this.local > stop.flight * 0.6;
		scene.dim = [0, 1, 2].map(kind => smooth(scene.dim[kind], arrived ? targets.dim[kind] : 0, 0.45)) as [number, number, number];
		scene.quiet = smooth(scene.quiet, arrived ? targets.quiet : 0, 0.4);
		scene.beam = smooth(scene.beam, arrived ? targets.beam : 0, 0.35);
		if (stop.run) {
			scene.spotlight = stop.run;
		}
		scene.spot = smooth(scene.spot, arrived && stop.run ? targets.spot : 0, 0.45);
		scene.sky = smooth(scene.sky, arrived ? targets.sky : 0, 0.8);
		scene.night = smooth(scene.night, this.local > stop.flight * 0.3 ? targets.night : 0, 0.9);
		scene.outline = targets.outline > 0 && this.local > stop.flight + 0.9
			? Math.min(1, scene.outline + dt / 2.2)
			: smooth(scene.outline, 0, 0.5);
		scene.labels = smooth(scene.labels, stop.id === 'grid' ? clamp01((this.local - 0.6) / 0.8) : targets.labels, 0.3);
		scene.ghosts = smooth(scene.ghosts, targets.ghosts, 0.4);
		scene.solo = smooth(scene.solo, arrived ? targets.solo : 0, 0.5);
		scene.full = [0, 1, 2].map(kind => smooth(scene.full[kind], arrived ? targets.full[kind] : 0, 0.55)) as [number, number, number];
		scene.streak = stop.id === 'streak'
			? clamp01((this.local - stop.flight * 0.75) / 1.6)
			: smooth(scene.streak, targets.streak, 0.3);
		scene.windows = stop.id === 'finale'
			? clamp01((this.local - stop.flight * 0.9) / 3.4)
			: smooth(scene.windows, 0, 0.3);
		if (stop.id === 'grid') {
			scene.grid = this.local;
			scene.rise = -1;
			scene.wave = -1;
		} else if (stop.id === 'rise') {
			scene.grid = Infinity;
			scene.rise = this.local - riseDelay;
			const wave = scene.rise / skylineRiseSpread;
			scene.wave = wave > 0 && wave < 1.04 ? Math.min(1, wave) : -1;
		} else {
			scene.grid = Infinity;
			scene.rise = Infinity;
			scene.wave = -1;
		}
		// The camera: the stop's pose (or a day's), the flight in, then the person's own turn, tilt and zoom.
		if (!this.drag) {
			this.yawGoal += this.yawVelocity * dt;
			this.pitchGoal += this.pitchVelocity * dt;
			this.yawVelocity *= Math.exp(-dt * 3.4);
			this.pitchVelocity *= Math.exp(-dt * 4);
			this.yawOffset = smooth(this.yawOffset, this.yawGoal, 0.16);
			this.pitchOffset = smooth(this.pitchOffset, this.pitchGoal, 0.16);
		}
		this.zoom = smooth(this.zoom, this.zoomGoal, 0.16);
		this.signPresence = smooth(this.signPresence, this.dayTarget === undefined ? 1 : 0, 0.18);
	}

	private poseOf(stop: ISkylineStop): ISkylinePose {
		const key = `${stop.id}:${this.width}x${this.height}`;
		let pose = this.poses.get(key);
		if (!pose) {
			pose = stop.pose(this.width || 1280, this.height || 800);
			this.poses.set(key, pose);
		}
		return pose;
	}

	private cameraPose(): ISkylinePose {
		let base: ISkylinePose;
		if (this.dayTarget !== undefined) {
			base = skylineDayPose(this.city, this.dayTarget, this.dayYaw, this.width || 1280, this.height || 800);
		} else if (this.stop.id === 'rise' && !this.reduced) {
			// The rise: fly low along the city just ahead of the wave, then pull back to show the whole year.
			const width = this.width || 1280;
			const height = this.height || 800;
			const wave = clamp01((this.local - riseDelay) / skylineRiseSpread);
			const back = unwrappedEase.inOut(clamp01((this.local - riseDelay - skylineRiseSpread - 0.15) / 1.9));
			const overview = this.poseOf(this.stop);
			base = lerpSkylinePose(skylineTrackPose(this.city, wave, width, height), { ...overview, yaw: overview.yaw + this.stop.drift * this.drifted }, back, 0.12);
		} else if (this.stop.id === 'grid' && !this.reduced) {
			// The flat graph eases in toward the camera while it draws, so the opening never sits still.
			const pose = this.poseOf(this.stop);
			base = { ...pose, distance: pose.distance * (1 + 0.16 * (1 - unwrappedEase.out(clamp01(this.local / this.stop.duration)))) };
		} else {
			const pose = this.poseOf(this.stop);
			// The finale turns slowly, like a model on a turntable, and comes to rest. It starts from rest however the
			// finale was reached, so a still that gets its motion back eases into the turn instead of jumping.
			const turn = this.reduced ? 0 : this.stop.id === 'finale'
				? 0.05 * 14 * (1 - Math.exp(-Math.max(0, this.drifted - 3) / 14))
				: this.stop.drift * this.drifted;
			base = { ...pose, yaw: pose.yaw + turn };
		}
		if (this.flight) {
			const t = (this.clock - this.flight.start) / Math.max(0.01, this.flight.duration);
			if (t >= 1 || this.reduced) {
				this.flight = undefined;
			} else {
				base = lerpSkylinePose(this.flight.from, base, unwrappedEase.inOut(t), this.flight.hop);
			}
		}
		this.basePose = base;
		let pitch = clamp(base.pitch + this.pitchOffset, 0.22, 1.52);
		this.viewPitch = pitch;
		// Never zoom into the city itself: towers that close fill the screen with walls.
		const distance = Math.max(Math.min(base.distance, 18), base.distance * this.zoom);
		const yaw = base.yaw + this.yawOffset;
		// Over the city, stay above the skyline: tilt up rather than fly through towers. The lift fades in over a few
		// units around the city, so crossing its edge never snaps the camera.
		const camX = base.x + distance * Math.cos(pitch) * Math.sin(yaw);
		const camZ = base.z + distance * Math.cos(pitch) * Math.cos(yaw);
		const clearance = this.city.maxHeight + 1.5 - base.y;
		if (clearance > 0 && clearance < distance) {
			const outside = Math.hypot(Math.max(-3 - camX, 0, camX - this.city.columns - 2), Math.max(-2 - camZ, 0, camZ - 9.6));
			const near = clamp01(1 - outside / 5);
			const lifted = Math.asin(clearance / distance);
			if (near > 0 && lifted > pitch) {
				pitch = Math.min(1.52, pitch + (lifted - pitch) * near * near * (3 - 2 * near));
			}
		}
		return { ...base, yaw, pitch, distance };
	}

	/** Draws a frame. The last frame before the city comes to rest draws carets solid, the way the editor leaves them. */
	private render(settled = false): void {
		if (!this.width || !this.height) {
			return;
		}
		const scene = this.scene;
		scene.pose = this.cameraPose();
		scene.time = this.clock;
		scene.blink = !this.reduced && !settled && (this.loop.running || this.ticking) && this.idle < 8;
		scene.sparks = !this.reduced;
		scene.sun = this.stop.id === 'hour' && !this.reduced ? clamp01((this.local - this.stop.flight * 0.7) / 2.4) : 1;
		scene.cheer = this.stop.id === 'verdict' && !this.reduced ? this.local - this.stop.flight - 1.3 : -1;
		const context = this.canvas.context;
		context.save();
		this.renderer.draw(context, this.width, this.height, scene, this.palette, this.fonts);
		// The camera may have moved under a resting pointer: point at whatever is there now.
		if (this.pointer && !this.drag) {
			const hover = this.renderer.hitTest(this.pointer.x, this.pointer.y);
			if (hover !== scene.hover) {
				scene.hover = hover;
				this.stage.classList.toggle('pointing', hover !== undefined);
			}
		}
		this.drawSigns(context);
		context.restore();
	}

	// #endregion

	// #region Signs

	/** The signs a stop shows right now. The rise counts its way up to the year's chapter. */
	private signsOf(stop: ISkylineStop): readonly ISkylineSign[] {
		if (stop.id === 'rise') {
			const rise = this.local - riseDelay;
			if (rise < skylineRiseSpread + 0.7 && !this.reduced) {
				const year = this.context.year;
				const progress = clamp01(rise / skylineRiseSpread);
				const index = Math.min(this.city.towers.length - 1, Math.round(progress * year.today));
				const count = progress <= 0 ? 0 : this.running[index];
				const date = new Date(year.days[index].date).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
				const chapter = year.chapter('year') ?? year.chapter('editor');
				return [{
					id: 'rise-readout', size: 'large',
					eyebrow: chapter?.label,
					title: date,
					value: formatUnwrappedNumber(count),
					ink: this.city.hasChat ? 0 : 1,
					caption: this.city.hasChat ? localize('unwrapped.skyline.rise.turns', "chat turns so far") : localize('unwrapped.skyline.rise.saves', "saves so far"),
				}];
			}
		}

		return stop.signs;
	}

	private layoutOf(sign: ISkylineSign, maxWidth: number, typed: number, context: CanvasRenderingContext2D): ISkylineSignLayout {
		const scale = skylineTextScale(this.width, this.height);
		// Quantize first, so the cache key and the layout agree (0.9996 must not be cached as finished).
		const steps = Math.min(1000, Math.floor(typed * 1000));
		const key = `${sign.id}|${sign.title}|${sign.value}|${maxWidth}|${scale}|${steps}`;
		let layout = this.layouts.get(key);
		if (!layout) {
			layout = layoutSkylineSign(context, sign, this.fonts, scale, maxWidth, steps / 1000);
			if (this.layouts.size > 200) {
				this.layouts.clear();
			}
			this.layouts.set(key, layout);
		}
		return layout;
	}

	/** Places a sign: sky signs in the open sky, others on a pole near the point they belong to, clear of signs already placed. */
	private place(sign: ISkylineSign, context: CanvasRenderingContext2D, typed: number, taken: { x: number; y: number; width: number; height: number }[] = []): IPlacedSign | undefined {
		const width = this.width;
		const height = this.height;
		const tall = skylineIsTall(width, height);
		const margin = Math.round(Math.max(20, Math.min(56, width * 0.035)));
		const top = Math.max(cornerHeight + 8, Math.round(height * 0.08));
		if (!sign.anchor) {
			// Words sit at the bottom left, clear of the switcher, so the city can rise into the open sky above.
			const maxWidth = tall ? width - margin * 2 : Math.min(500, width * 0.3);
			const layout = this.layoutOf(sign, maxWidth, typed, context);
			const reserve = sign.id === 'finale' || sign.id === 'overview' ? 48 : 0;
			// Tall stages keep the bottom row for the tour controls.
			const bottom = tall ? 60 : margin;
			const placed = { layout, maxWidth, x: margin, y: Math.max(top, height - bottom - reserve - layout.height) };
			taken.push({ x: placed.x, y: placed.y, width: layout.width, height: layout.height + reserve });
			return placed;
		}
		const small = sign.size === 'small';
		const maxWidth = tall ? width - margin * 2 : Math.min(small ? 260 : 430, width * 0.34);
		const layout = this.layoutOf(sign, maxWidth, typed, context);
		const point = this.renderer.screenOf(this.anchorOf(sign));
		if (!point) {
			return undefined;
		}
		const gap = small ? 8 : 14;
		const pole = small ? Math.max(18, height * 0.035) : Math.max(28, height * 0.07);
		const fit = (x: number, y: number) => {
			x = clamp(x, margin, Math.max(margin, width - margin - layout.width));
			y = clamp(y, top, Math.max(top, height - layout.height - margin));
			if (x < cornerWidth && y < cornerHeight) {
				y = cornerHeight;
			}
			return { x, y };
		};
		const right = point.x + gap;
		const left = point.x - gap - layout.width;
		const preferRight = right + layout.width <= width - margin;
		const sides = preferRight ? [right, left] : [left, right];
		// First choice: in the open sky above the towers around the anchor.
		const above = (x: number) => {
			const sky = this.renderer.skylineTop(x, x + layout.width);
			return fit(x, Math.min(point.y - pole, sky - 16) - layout.height);
		};
		const candidates = [
			...sides.map(above),
			...sides.map(x => fit(x, point.y - pole - layout.height)),
			...sides.map(x => fit(x, point.y - pole * 2.6 - layout.height)),
			...sides.map(x => fit(x, point.y + pole)),
		];
		const clear = (c: { x: number; y: number }) => taken.every(r => c.x > r.x + r.width + 12 || c.x + layout.width + 12 < r.x || c.y > r.y + r.height + 10 || c.y + layout.height + 10 < r.y);
		const open = (c: { x: number; y: number }) => c.y + layout.height <= this.renderer.skylineTop(c.x, c.x + layout.width) - 4;
		const { x, y } = candidates.find(c => clear(c) && open(c)) ?? candidates.find(clear) ?? candidates[0];
		taken.push({ x, y, width: layout.width, height: layout.height });
		const bottom = y + layout.height;
		const below = y > point.y;
		const poleX = x > point.x ? x - gap * 0.5 : x + layout.width + gap * 0.5;
		const reach = below ? y - point.y : point.y - bottom;
		return {
			layout, maxWidth, x, y,
			pole: reach > 6 && sign.id !== 'busiest' && sign.id !== 'overview-busiest' ? { x0: point.x, y0: point.y, x1: poleX, y1: below ? y : bottom } : undefined,
		};
	}

	private anchorOf(sign: ISkylineSign): { x: number; y: number; z: number } {
		const anchor = sign.anchor!;
		if (sign.id === 'busiest' || sign.id === 'overview-busiest') {
			return this.renderer.beamTop(this.scene) ?? anchor;
		}
		return anchor;
	}

	private drawSigns(context: CanvasRenderingContext2D): void {
		const stop = this.stop;
		const sky = this.renderer.skyOf(this.scene, this.palette);
		const arrival = this.reduced || stop.id === 'grid' ? 1 : stop.id === 'rise' ? clamp01((this.local - riseDelay) / 0.4) : clamp01((this.local - stop.flight * 0.85) / 0.5);
		// The opening title and the verdict type in with the editor's caret.
		const types = (stop.id === 'verdict' || stop.id === 'grid') && !this.reduced;
		const start = stop.id === 'grid' ? 0.05 : stop.flight + 0.1;
		const typed = types ? clamp01((this.local - start) / (stop.id === 'grid' ? 0.75 : 1.1)) : 1;
		const caret = types && this.local - start < 4 && (typed < 1 || !this.scene.blink || Math.cos(this.clock * Math.PI * 2 / 1.1) > -0.2);
		let shareAt: { x: number; y: number; width: number } | undefined;
		const taken: { x: number; y: number; width: number; height: number }[] = [];
		if (this.leaving) {
			const fade = 1 - (this.clock - this.leaving.start) / 0.35;
			if (fade > 0) {
				for (const sign of this.leaving.signs) {
					const placed = this.place(sign, context, 1);
					if (placed) {
						this.renderer.drawSign(context, placed.layout, placed.x, placed.y, this.palette, sky, this.height, fade, false);
					}
				}
			} else {
				this.leaving = undefined;
			}
		}
		const presence = this.reduced ? (this.dayTarget === undefined ? 1 : 0) : this.signPresence;
		const counting = this.reduced ? 1 : clamp01((this.local - stop.flight * 0.85) / 0.9);
		for (const sign of presence > 0.02 ? this.signsOf(stop) : []) {
			const typing = sign.id === 'verdict' || sign.id === 'grid';
			const placed = this.place(sign, context, typing ? typed : 1, taken);
			if (!placed) {
				continue;
			}
			// Big numbers roll up as the sign arrives, in the place the final number takes.
			const layout = sign.amount !== undefined && counting < 1 && stop.id !== 'rise'
				? this.layoutOf({ ...sign, value: (sign.format ?? formatUnwrappedNumber)(Math.round(sign.amount * unwrappedEase.out(counting))) }, placed.maxWidth, 1, context)
				: placed.layout;
			const lift = (1 - unwrappedEase.out(arrival)) * 12;
			if (placed.pole) {
				this.renderer.drawPole(context, placed.pole.x0, placed.pole.y0, placed.pole.x1, placed.pole.y1 + lift, this.palette, arrival * presence * 0.9);
			}
			let rows = Infinity;
			let cursors = 0;
			if (!this.reduced && sign.rows?.length && sign.id !== 'finale' && sign.id !== 'verdict' && stop.id !== 'rise') {
				// Lists type in line by line once the sign has arrived.
				rows = Math.max(0, (this.local - stop.flight * 0.85 - 0.45) / 0.3);
			}
			if (sign.id === 'finale' && !this.reduced) {
				const typedRows = (this.local - stop.flight - 0.4) / 0.42;
				if (typedRows < (sign.rows?.length ?? 0)) {
					rows = Math.max(0, typedRows);
				} else if (this.local < 40) {
					// Every line keeps its own cursor, blinking together, until the city comes to rest.
					cursors = this.scene.blink ? 0.5 + 0.5 * Math.cos(this.clock * Math.PI * 2 / 1.1) : 0;
				}
			}
			this.renderer.drawSign(context, layout, placed.x, placed.y + lift, this.palette, sky, this.height, arrival * presence, typing && caret, rows, cursors);
			if (sign.id === 'finale' || sign.id === 'overview') {
				shareAt = { x: placed.x, y: placed.y + placed.layout.height + 10, width: placed.layout.width };
				taken.push({ x: placed.x, y: shareAt.y, width: Math.min(this.width - placed.x, 380), height: 34 });
			}
		}
		const readout = this.scene.focus ?? this.scene.hover;
		if (readout !== undefined) {
			const sign = this.readoutOf(readout);
			const placed = this.place(sign, context, 1, taken);
			if (placed) {
				if (placed.pole) {
					this.renderer.drawPole(context, placed.pole.x0, placed.pole.y0, placed.pole.x1, placed.pole.y1, this.palette, 1);
				}
				this.renderer.drawSign(context, placed.layout, placed.x, placed.y, this.palette, sky, this.height, 1, false);
			}
		}
		this.placeShare(shareAt, stop.id === 'overview' || (stop.id === 'finale' && (this.reduced || this.local > stop.flight + 0.7 + 0.42 * this.context.year.finale.length)));
		if (this.scene.ring && this.scene.focus === undefined) {
			this.drawHint(context, localize('unwrapped.skyline.keysHint', "Shift and the arrow keys walk the days. Enter flies there."));
		} else if (!this.reduced && !this.playing && stop.id !== 'finale') {
			this.drawHint(context, localize('unwrapped.skyline.pausedHint', "Paused. Press Space or Continue to fly on."));
		}
	}

	/** A quiet line of text beside the tour controls. */
	private drawHint(context: CanvasRenderingContext2D, text: string): void {
		const scale = skylineTextScale(this.width, this.height);
		const size = Math.round(13 * Math.max(scale, 0.85));
		context.save();
		context.font = `${size}px ${this.fonts.ui}`;
		context.textAlign = 'right';
		context.textBaseline = 'middle';
		const x = this.width - this.transportWidth - 28;
		const y = this.height - 30;
		if (x > context.measureText(text).width + 16) {
			context.lineJoin = 'round';
			context.lineWidth = 4;
			context.strokeStyle = cssRgb(this.palette.highContrast ? this.palette.background : this.renderer.skyOf(this.scene, this.palette).bottom, 0.9);
			context.strokeText(text, x, y);
			context.fillStyle = cssRgb(this.palette.muted);
			context.fillText(text, x, y);
		}
		context.restore();
	}

	/** A day's own readout: its date and what happened, anchored to its tower. */
	private readoutOf(index: number): ISkylineSign {
		const tower = this.city.towers[index];
		const day = tower.day;
		const title = new Date(day.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
		const top = this.renderer.topOf(index, this.scene);
		const anchor = { x: tower.x, y: top.y + 0.15, z: tower.z };
		if (day.future) {
			return { id: `day-${index}`, size: 'small', anchor, title, caption: localize('unwrapped.skyline.future', "Still to come") };
		}
		if (!day.turns && !day.saves && !day.commits) {
			return { id: `day-${index}`, size: 'small', anchor, title, caption: localize('unwrapped.skyline.nothing', "Nothing recorded") };
		}
		const n = formatUnwrappedNumber;
		return {
			id: `day-${index}`, size: 'small', anchor, title,
			rows: [
				...(this.city.hasChat ? [{ value: n(day.turns), label: day.turns === 1 ? localize('unwrapped.skyline.rowTurn', "chat turn") : localize('unwrapped.skyline.rowTurns', "chat turns"), ink: 0, swatch: true }] : []),
				{ value: n(day.saves), label: day.saves === 1 ? localize('unwrapped.skyline.rowSave', "save") : localize('unwrapped.skyline.rowSaves', "saves"), ink: 1, swatch: true },
				{ value: n(day.commits), label: day.commits === 1 ? localize('unwrapped.skyline.rowCommit', "commit") : localize('unwrapped.skyline.rowCommits', "commits"), ink: 2, swatch: true },
			],
		};
	}

	private placeShare(at: { x: number; y: number; width: number } | undefined, show: boolean): void {
		const visible = !!at && show;
		if (visible && !this.share.value) {
			this.share.value = this.context.renderShareActions(this.shareHost, {
				poster: this.poster, onReplay: () => {
					this.restart();
					this.focus();
				},
			});
		}
		if (visible !== this.shareShown) {
			this.shareShown = visible;
			this.shareHost.hidden = !visible;
		}
		if (at && visible) {
			const key = `${Math.round(at.x)},${Math.round(at.y)},${Math.round(at.width)}`;
			if (key !== this.sharePlaced) {
				this.sharePlaced = key;
				this.shareHost.style.left = `${Math.round(at.x)}px`;
				this.shareHost.style.top = `${Math.round(Math.min(at.y, this.height - 44))}px`;
				this.shareHost.style.maxWidth = `${Math.max(260, Math.round(this.width - at.x - 24))}px`;
			}
		}
	}

	// #endregion

	// #region Input

	private registerInput(): void {
		const stage = this.stage;
		this._register(DOM.addDisposableListener(stage, DOM.EventType.KEY_DOWN, e => this.onKey(e)));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.POINTER_DOWN, e => {
			if (e.button !== 0) {
				return;
			}
			stage.setPointerCapture(e.pointerId);
			this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, lastTime: performance.now(), moved: false };
			this.yawVelocity = this.pitchVelocity = 0;
		}));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.POINTER_MOVE, e => {
			const point = this.pointOf(e);
			this.pointer = point;
			const drag = this.drag;
			if (drag && drag.id === e.pointerId && e.buttons === 0) {
				// The button came up somewhere we never heard about: the drag is over.
				this.endDrag();
			} else if (drag && drag.id === e.pointerId) {
				const dx = e.clientX - drag.lastX;
				const dy = e.clientY - drag.lastY;
				if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
					drag.moved = true;
					stage.classList.add('dragging');
					this.pause();
					this.scene.hover = undefined;
				}
				if (drag.moved) {
					const now = performance.now();
					const elapsed = Math.max(1, now - drag.lastTime) / 1000;
					this.yawGoal -= dx * 0.0055;
					this.pitchGoal = this.clampPitchGoal(this.pitchGoal + dy * 0.004);
					this.yawOffset = this.yawGoal;
					this.pitchOffset = this.pitchGoal;
					this.yawVelocity = -dx * 0.0055 / elapsed;
					this.pitchVelocity = dy * 0.004 / elapsed;
					drag.lastTime = now;
					this.idle = 0;
					this.wake();
				}
				drag.lastX = e.clientX;
				drag.lastY = e.clientY;
				return;
			}
			this.setHover(this.renderer.hitTest(point.x, point.y));
		}));
		const end = (e: PointerEvent, cancelled: boolean) => {
			const drag = this.drag;
			if (!drag || drag.id !== e.pointerId) {
				return;
			}
			// After a drag, the readout points at whatever is under the pointer now, not where the drag began.
			this.pointer = cancelled ? undefined : this.pointOf(e);
			this.endDrag();
			if (stage.hasPointerCapture(e.pointerId)) {
				stage.releasePointerCapture(e.pointerId);
			}
			if (!drag.moved && !cancelled) {
				const at = this.pointOf(e);
				const index = this.renderer.hitTest(at.x, at.y);
				if (index !== undefined && this.city.towers[index].active) {
					this.flyTo(index, true);
				} else {
					// A tap on the ground between the towers sends a ripple through the city; a still city flies to the day.
					const point = this.renderer.projector.ground(at.x, at.y);
					if (point && this.city.contains(point.x, point.z) && !this.reduced) {
						this.rippleAt(point.x, point.z);
					} else if (index !== undefined) {
						this.flyTo(index, true);
					}
				}
			}
		};
		this._register(DOM.addDisposableListener(stage, DOM.EventType.POINTER_UP, e => end(e, false)));
		this._register(DOM.addDisposableListener(stage, 'pointercancel', (e: PointerEvent) => end(e, true)));
		this._register(DOM.addDisposableListener(stage, 'lostpointercapture', (e: PointerEvent) => end(e, true)));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.POINTER_LEAVE, () => {
			this.pointer = undefined;
			if (this.scene.hover !== undefined) {
				this.scene.hover = undefined;
				stage.classList.remove('pointing');
				this.wake();
			}
		}));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.DBLCLICK, () => this.resetView()));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.MOUSE_WHEEL, (e: WheelEvent) => {
			// Only vertical scrolling zooms; a sideways swipe leaves the tour alone.
			if (!e.deltaY) {
				return;
			}
			e.preventDefault();
			const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * this.height : e.deltaY;
			this.zoomBy(Math.exp(delta * 0.0016));
		}, { passive: false }));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.FOCUS, () => {
			this.scene.ring = stage.matches(':focus-visible');
			this.wake();
		}));
		this._register(DOM.addDisposableListener(stage, DOM.EventType.BLUR, () => {
			this.scene.ring = false;
			this.wake();
		}));
	}

	private clampPitchGoal(goal: number): number {
		const base = this.basePose.pitch;
		return clamp(goal, 0.22 - base, 1.52 - base);
	}

	/** Ends a drag, wherever it ends: a quick release flings the city, a slow one leaves it where it is. */
	private endDrag(): void {
		const drag = this.drag;
		if (!drag) {
			return;
		}
		this.drag = undefined;
		this.stage.classList.remove('dragging');
		if (this.reduced || !drag.moved || performance.now() - drag.lastTime > 80) {
			this.yawVelocity = this.pitchVelocity = 0;
		} else {
			this.yawVelocity = clamp(this.yawVelocity, -2.6, 2.6);
			this.pitchVelocity = clamp(this.pitchVelocity, -1.2, 1.2);
		}
		this.wake();
	}

	/** Where a pointer is on the stage. */
	private pointOf(e: PointerEvent | MouseEvent): { x: number; y: number } {
		const rect = this.stage.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	}

	/** Points at a day; in motion, the tower lifts a little as the pointer passes, like a key played. */
	private setHover(index: number | undefined): void {
		if (index === this.scene.hover) {
			return;
		}
		this.scene.hover = index;
		this.stage.classList.toggle('pointing', index !== undefined);
		if (index !== undefined && !this.reduced) {
			const lifts = this.scene.lifts;
			if (lifts.size > 48) {
				for (const [key, time] of lifts) {
					if (this.clock - time > 1) {
						lifts.delete(key);
					}
				}
			}
			lifts.set(index, this.clock);
			this.idle = 0;
		}
		this.wake();
	}

	private zoomBy(factor: number): void {
		const closest = Math.min(1, 18 / Math.max(1, this.basePose.distance));
		this.zoomGoal = clamp(this.zoomGoal * factor, closest, 2.6);
		if (this.reduced) {
			this.zoom = this.zoomGoal;
		}
		this.pause();
		this.idle = 0;
		this.wake();
	}

	private turnBy(yaw: number, pitch: number): void {
		this.yawGoal += yaw;
		this.pitchGoal = this.clampPitchGoal(this.pitchGoal + pitch);
		if (this.reduced) {
			this.yawOffset = this.yawGoal;
			this.pitchOffset = this.pitchGoal;
		}
		this.pause();
		this.idle = 0;
		this.wake();
	}

	private resetView(): void {
		this.yawGoal = this.pitchGoal = 0;
		this.zoomGoal = 1;
		this.yawVelocity = this.pitchVelocity = 0;
		if (this.dayTarget !== undefined) {
			this.release();
		}
		if (this.reduced) {
			this.yawOffset = this.pitchOffset = 0;
			this.zoom = 1;
		}
		this.idle = 0;
		this.wake();
	}

	/** Flies to one day and keeps its readout up. */
	private flyTo(index: number, bounce = false): void {
		this.pause();
		this.scene.focus = index;
		if (bounce && !this.reduced) {
			this.scene.bounce = { index, time: this.clock };
		}
		this.dayYaw = this.basePose.yaw + this.yawOffset;
		// Fly from what is on screen, offsets included, so nothing jumps; the lift over the city applies again on the way.
		const from = { ...this.scene.pose, pitch: this.viewPitch };
		this.yawGoal = this.yawOffset = 0;
		this.pitchGoal = this.pitchOffset = 0;
		this.zoomGoal = this.zoom = 1;
		this.yawVelocity = this.pitchVelocity = 0;
		this.flight = { from, start: this.clock, duration: 1.1, hop: 0.08 };
		this.dayTarget = index;
		this.idle = 0;
		this.announceDay(index);
		this.wake();
	}

	/** Towers bounce in a ring that spreads from a point on the ground. */
	private rippleAt(x: number, z: number): void {
		if (this.reduced) {
			return;
		}
		this.scene.ripple = { x, z, time: this.clock };
		this.idle = 0;
		this.wake();
	}

	/** Lets go of a day the camera flew to, and goes back to the stop. */
	private release(): void {
		if (this.dayTarget === undefined) {
			return;
		}
		this.flight = { from: this.basePose, start: this.clock, duration: 1.1, hop: 0.08 };
		this.dayTarget = undefined;
		this.wake();
	}

	private announceDay(index: number): void {
		if (this.announcedDay === index) {
			return;
		}
		this.announcedDay = index;
		const day = this.city.towers[index].day;
		const date = new Date(day.date).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
		if (day.future) {
			this.context.announce(localize('unwrapped.skyline.dayFuture', "{0}: still to come", date));
		} else if (this.city.hasChat) {
			this.context.announce(localize('unwrapped.skyline.dayAll', "{0}: {1}, {2}, {3}", date, skylineCount(0, day.turns), skylineCount(1, day.saves), skylineCount(2, day.commits)));
		} else {
			this.context.announce(localize('unwrapped.skyline.dayEditor', "{0}: {1}, {2}", date, skylineCount(1, day.saves), skylineCount(2, day.commits)));
		}
	}

	/** Moves the focus outline to another day, and follows it with the camera when it leaves the screen. */
	private walk(days: number): void {
		const count = this.city.towers.length;
		const from = this.scene.focus ?? this.stop.day ?? Math.min(this.context.year.today, count - 1);
		const index = this.scene.focus === undefined ? from : clamp(from + days, 0, count - 1);
		this.scene.focus = index;
		// Pause first, so the day is the last thing read out.
		this.pause();
		this.announcedDay = undefined;
		this.announceDay(index);
		const point = this.renderer.screenOf(this.renderer.topOf(index, this.scene));
		const inset = 60;
		if (!point || point.x < inset || point.x > this.width - inset || point.y < cornerHeight || point.y > this.height - inset) {
			this.flyTo(index);
			return;
		}
		this.idle = 0;
		this.wake();
	}

	private onKey(e: KeyboardEvent): void {
		if (e.ctrlKey || e.metaKey || e.altKey || this.context.isChordPending()) {
			return;
		}
		let handled = true;
		switch (e.key) {
			case 'ArrowLeft':
				if (e.shiftKey) {
					this.walk(-1);
				} else {
					this.turnBy(0.2, 0);
				}
				break;
			case 'ArrowRight':
				if (e.shiftKey) {
					this.walk(1);
				} else {
					this.turnBy(-0.2, 0);
				}
				break;
			case 'ArrowUp':
				if (e.shiftKey) {
					this.walk(-7);
				} else {
					this.turnBy(0, 0.09);
				}
				break;
			case 'ArrowDown':
				if (e.shiftKey) {
					this.walk(7);
				} else {
					this.turnBy(0, -0.09);
				}
				break;
			case '+':
			case '=':
				this.zoomBy(1 / 1.18);
				break;
			case '-':
			case '_':
				this.zoomBy(1.18);
				break;
			case '0':
				this.resetView();
				break;
			case 'Enter':
				if (e.shiftKey) {
					const tower = this.city.towers[this.scene.focus ?? this.stop.day ?? Math.min(this.context.year.today, this.city.towers.length - 1)];
					this.rippleAt(tower.x, tower.z);
				} else if (this.scene.focus !== undefined) {
					this.flyTo(this.scene.focus);
				} else {
					this.walk(0);
				}
				break;
			case 'Escape':
				if (this.scene.focus === undefined && this.dayTarget === undefined) {
					handled = false;
				}
				this.scene.focus = undefined;
				this.announcedDay = undefined;
				this.release();
				this.wake();
				break;
			case ' ':
				this.togglePlay();
				break;
			case 'PageDown':
				this.step(1);
				break;
			case 'PageUp':
				this.step(-1);
				break;
			case 'Home':
				this.restart();
				break;
			case 'End':
				if (this.reduced) {
					this.cut(this.stops[this.last], this.last);
					this.context.announce(this.stops[this.last].announce);
				} else {
					this.playing = true;
					this.enter(this.last);
				}
				break;
			default:
				handled = false;
		}
		if (handled) {
			DOM.EventHelper.stop(e, true);
		}
	}

	// #endregion

	// #region Share

	/**
	 * The city at night with the totals and verdict, 1080 by 1920. Like a contribution graph, it shows the shape of the
	 * year but no dates, no numbers for single days and no names of projects, models or tools. Its windows follow each
	 * floor's height rather than its chat turns, and days still to come aren't drawn, so neither a day's count nor the day
	 * the image was made can be read off it.
	 */
	private readonly poster: UnwrappedPoster = (canvas, colors) => {
		const width = 1080;
		const height = 1920;
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		const palette = skylinePalette(colors);
		const renderer = new SkylineRenderer(this.city);
		const center = this.city.center;
		const pose = fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw: -1.02, pitch: 0.3 },
			{ x0: -1.7, x1: this.city.columns + 0.5, y0: -0.8, y1: this.city.maxHeight, z0: -0.5, z1: 8.1 },
			{ left: -0.02, top: 0.43, right: 1.02, bottom: 0.94 }, width, height);
		const scene = createSkylineScene(pose);
		scene.night = 1;
		scene.windows = 1;
		scene.plainWindows = true;
		scene.outline = 1;
		scene.labels = 0;
		scene.ghosts = 0;
		renderer.draw(context, width, height, scene, palette, this.fonts);
		const sky = renderer.skyOf(scene, palette);
		const sign = skylineFinaleSign(this.context.year, this.city, false);
		const layout = layoutSkylineSign(context, sign, this.fonts, 2.05, width - 160);
		renderer.drawSign(context, layout, 80, 190, palette, sky, height, 1, false);
		const logo = this.logo.complete && this.logo.naturalWidth ? this.logo : undefined;
		context.textBaseline = 'middle';
		context.font = `${34}px ${this.fonts.ui}`;
		context.fillStyle = cssRgb(mixRgb(palette.muted, palette.foreground, 0.25));
		if (logo) {
			context.drawImage(logo, 80, 86, 44, 44);
		}
		context.fillText(localize('unwrapped.skyline.poster.brand', "VS Code Unwrapped"), logo ? 140 : 80, 108);
		context.fillText(unwrappedShareHashtag, 80, height - 72);
	};

	// #endregion

	layout(width: number, height: number): void {
		this.width = Math.max(1, Math.round(width));
		this.height = Math.max(1, Math.round(height));
		const canvas = this.canvas;
		canvas.resize(this.width, this.height);
		// Keep very large stages smooth: cap the backing store at about five million pixels.
		const ratio = Math.min(canvas.ratio, Math.sqrt(5_200_000 / (this.width * this.height)));
		if (ratio < canvas.ratio) {
			canvas.ratio = ratio;
			canvas.element.width = Math.round(this.width * ratio);
			canvas.element.height = Math.round(this.height * ratio);
			canvas.context.setTransform(ratio, 0, 0, ratio, 0, 0);
		}
		this.poses.clear();
		this.layouts.clear();
		this.sharePlaced = undefined;
		this.transportWidth = this.transport.offsetWidth || this.transportWidth;
		if (this.reduced || !this.loop.running) {
			this.basePose = this.flight ? this.basePose : this.poseOf(this.stop);
		}
		this.render();
	}

	focus(): void {
		this.stage.focus();
	}

	setVisible(visible: boolean): void {
		if (!visible) {
			this.endDrag();
			this.yawVelocity = this.pitchVelocity = 0;
		}
		this.loop.setVisible(visible);
		if (visible) {
			this.render();
		}
	}

	showMoment(moment: string): boolean {
		if (!(moments as readonly string[]).includes(moment)) {
			return false;
		}
		this.loop.stop();
		this.reduced = true;
		this.scene.hover = undefined;
		this.scene.focus = undefined;
		this.yawOffset = this.yawGoal = 0;
		this.pitchOffset = this.pitchGoal = 0;
		this.zoom = this.zoomGoal = 1;
		// A year without that chapter shows the closest stop it has.
		const index = this.stops.findIndex(stop => stop.id === moment);
		const fallback = index >= 0 ? index : this.last;
		this.cut(this.stops[fallback], fallback);
		return true;
	}
}

export const unwrappedSkyline: IUnwrappedExperienceDescriptor = {
	id: 'skyline',
	label: localize('unwrapped.skyline.label', "Skyline"),
	description: localize('unwrapped.skyline.description', "Your year as a city, one tower for every day. Fly over it, turn it and point at any day."),
	create: (instantiationService, container, context) => instantiationService.createInstance(UnwrappedSkyline, container, context),
};
