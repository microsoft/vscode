/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow, contrastBorder, descriptionForeground, diffInserted, diffRemoved, editorBackground, editorForeground, editorSelectionBackground, focusBorder, foreground } from '../../../../../platform/theme/common/colorRegistry.js';
import { ColorScheme, isHighContrast } from '../../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../../platform/theme/common/themeService.js';
import { editorCursorForeground, editorLineNumbers, ghostTextForeground } from '../../../../../editor/common/core/editorColorRegistry.js';
import { UnwrappedCelebrationId } from '../../common/unwrappedConfiguration.js';
import { daysInYear, dayOfYear, IUnwrappedRanking } from '../../common/unwrapped.js';
import { IUnwrappedHistory } from '../unwrappedHistory.js';
import { IUnwrappedChapter, IUnwrappedVerdict, unwrappedChapterText, unwrappedVerdict } from '../unwrappedPresentation.js';
import { IUnwrappedFinaleStat, unwrappedFinaleStats } from '../unwrappedStory.js';

/** One calendar day of the recap year. */
export interface IUnwrappedDay {
	/** 0 for January 1. */
	readonly index: number;
	/** Local midnight at the start of the day. */
	readonly date: number;
	/** Chat turns started that day. */
	readonly turns: number;
	/** Files saved that day, from Local History. */
	readonly saves: number;
	/** Commits by the user that day, from local repositories. */
	readonly commits: number;
	/**
	 * How busy the day was compared with the busiest day, from 0 to 1, linear. Chat turns when the year has any,
	 * otherwise saves.
	 */
	readonly level: number;
	/** The day comes after the recap was made, so it has no activity yet. */
	readonly future: boolean;
}

/** The longest run of consecutive active days, by day index. */
export interface IUnwrappedStreak {
	readonly start: number;
	readonly length: number;
}

/**
 * Everything a celebration can show, derived once from the recap. Chapters keep their titles, values and captions.
 * Project, model, skill, MCP server and repository names may appear on screen, but never in anything people share:
 * shared images and text use {@link IUnwrappedYear.finale} only (totals and the top language).
 */
export interface IUnwrappedYear {
	readonly year: number;
	readonly history: IUnwrappedHistory;
	/** The recap's chapters in order, without the summary. */
	readonly chapters: readonly IUnwrappedChapter[];
	chapter(id: string): IUnwrappedChapter | undefined;
	readonly verdict: IUnwrappedVerdict | undefined;
	/** Totals and the top language: the only numbers allowed on shared images and text. */
	readonly finale: readonly IUnwrappedFinaleStat[];
	/** Every day of the year, January 1 to December 31. */
	readonly days: readonly IUnwrappedDay[];
	/** The index of the day the recap was made. */
	readonly today: number;
	readonly hasChat: boolean;
	/** The day with the most chat turns (or saves, without chat). */
	readonly busiestDay: IUnwrappedDay | undefined;
	readonly streak: IUnwrappedStreak | undefined;
	/** Turn starts (or saves, without chat) by local hour, midnight first. */
	readonly hours: readonly number[];
	readonly peakHour: number | undefined;
	/** Languages ranked by distinct files saved. */
	readonly languages: readonly IUnwrappedRanking[];
	/** Every chapter as plain text, for screen readers and the Accessible View. */
	readonly text: string;
}

/** The theme's colors, resolved for drawing. Re-read whenever the color theme changes. */
export interface IUnwrappedColors {
	readonly kind: 'dark' | 'light' | 'hcDark' | 'hcLight';
	readonly highContrast: boolean;
	readonly background: string;
	readonly foreground: string;
	readonly muted: string;
	/** A border for shapes in high contrast themes, transparent elsewhere. */
	readonly border: string;
	/** VS Code blue (charts.blue); the foreground in high contrast themes. */
	readonly accent: string;
	/** The chart colors in a fixed order: blue, purple, green, orange, yellow (orange in light themes), red. */
	readonly inks: readonly string[];
	readonly lineNumber: string;
	readonly cursor: string;
	readonly selection: string;
	readonly ghost: string;
	readonly inserted: string;
	readonly removed: string;
	readonly focus: string;
	/** Syntax colors from the theme's token rules, with chart colors as fallbacks. */
	readonly syntax: {
		readonly keyword: string;
		readonly string: string;
		readonly number: string;
		readonly comment: string;
		readonly function: string;
		readonly type: string;
		readonly variable: string;
	};
}

/** Draws an experience's own share image. It must follow the privacy rule in {@link IUnwrappedYear}. */
export type UnwrappedPoster = (canvas: HTMLCanvasElement, colors: IUnwrappedColors) => void;

export interface IUnwrappedShareOptions {
	/** Draws the image to copy or save. Defaults to the standard share image of the totals. */
	readonly poster?: UnwrappedPoster;
	/** Called by Replay. */
	readonly onReplay?: () => void;
}

/** What the host gives a celebration. */
export interface IUnwrappedExperienceContext {
	readonly year: IUnwrappedYear;
	readonly colors: IObservable<IUnwrappedColors>;
	/**
	 * True when motion is reduced (the OS, `workbench.reduceMotion`, or a still for fixtures). Experiences then show a
	 * complete, readable still composition with no travel and no loops.
	 */
	readonly reducedMotion: IObservable<boolean>;
	readonly screenReader: boolean;
	/** CSS font-family of the editor font, for code drawn on a canvas. */
	readonly codeFont: string;
	/** CSS font-family of the workbench, for text drawn on a canvas. */
	readonly uiFont: string;
	/** The VS Code logo, as a URL an image can load. */
	readonly logoUrl: string;
	/** The VS Code logo, loaded so a poster can draw it without tainting the canvas. Check `complete` before drawing. */
	readonly logoImage: HTMLImageElement;
	/** Speaks a short update to screen readers. */
	announce(text: string): void;
	/** True while a keybinding chord, such as Cmd+K Z, waits for its next key. That key belongs to the workbench, so let it pass. */
	isChordPending(): boolean;
	/** Opens a chapter's learn-more link in the browser. */
	openLink(link: string): void;
	copyImage(poster?: UnwrappedPoster): void;
	saveImage(poster?: UnwrappedPoster): void;
	/** Copies a short post about the year, with totals only. */
	copyText(): void;
	/** Renders the real share actions (Copy Image, Save Image..., Copy Text, and Replay when given) as buttons. */
	renderShareActions(parent: HTMLElement, options?: IUnwrappedShareOptions): IDisposable;
}

/** One way to celebrate the year. It fills the editor and owns everything inside it. */
export interface IUnwrappedExperience extends IDisposable {
	/** Sizes the experience to its stage in CSS pixels. Called on every resize. */
	layout(width: number, height: number): void;
	/** Puts keyboard focus on the experience's main control. */
	focus(): void;
	/** Plays from the beginning. */
	restart(): void;
	/** Pauses timers, loops and sound while the editor is hidden, and resumes when it shows again. */
	setVisible(visible: boolean): void;
	/** Named moments in order, for fixtures and stills. The last is the settled finale. */
	readonly moments: readonly string[];
	/** Shows a moment settled and still, with no timers running. Returns false for an unknown moment. */
	showMoment(moment: string): boolean;
	/** Lines for the Accessible Help dialog: what the experience is and every key it takes. */
	readonly help: readonly string[];
}

export interface IUnwrappedExperienceDescriptor {
	readonly id: UnwrappedCelebrationId;
	/** A short name, like "Fireworks". */
	readonly label: string;
	/** The idea in one sentence. */
	readonly description: string;
	/** Creates the experience inside `container`, usually with `instantiationService.createInstance`. */
	create(instantiationService: IInstantiationService, container: HTMLElement, context: IUnwrappedExperienceContext): IUnwrappedExperience;
}

function streakOf(days: readonly IUnwrappedDay[], active: (day: IUnwrappedDay) => boolean): IUnwrappedStreak | undefined {
	let best: IUnwrappedStreak | undefined;
	let start = -1;
	for (let i = 0; i <= days.length; i++) {
		if (i < days.length && active(days[i])) {
			if (start < 0) {
				start = i;
			}
		} else if (start >= 0) {
			const length = i - start;
			if (!best || length > best.length) {
				best = { start, length };
			}
			start = -1;
		}
	}
	return best;
}

/** Builds the year from the recap and its chapters. */
export function createUnwrappedYear(history: IUnwrappedHistory, chapters: readonly IUnwrappedChapter[]): IUnwrappedYear {
	const { snapshot } = history;
	const year = snapshot.year;
	const editor = snapshot.editor;
	const count = daysInYear(year);
	const hasChat = snapshot.turns > 0;
	const today = Math.max(0, Math.min(dayOfYear(snapshot.asOf, year), count - 1));
	const turns = snapshot.daily ?? [];
	const saves = editor?.daily ?? [];
	const commits = editor?.git?.daily ?? [];
	const raw = (i: number) => hasChat ? turns[i] ?? 0 : saves[i] ?? 0;
	let max = 0;
	for (let i = 0; i < count; i++) {
		max = Math.max(max, raw(i));
	}
	const days: IUnwrappedDay[] = [];
	for (let i = 0; i < count; i++) {
		days.push({
			index: i,
			date: new Date(year, 0, 1 + i).getTime(),
			turns: turns[i] ?? 0,
			saves: saves[i] ?? 0,
			commits: commits[i] ?? 0,
			level: max ? raw(i) / max : 0,
			future: i > today,
		});
	}
	let busiestDay: IUnwrappedDay | undefined;
	for (const day of days) {
		if (raw(day.index) > 0 && (!busiestDay || raw(day.index) > raw(busiestDay.index))) {
			busiestDay = day;
		}
	}
	const visible = chapters.filter(chapter => chapter.id !== 'summary');
	const hours = hasChat ? snapshot.hours : editor?.hours ?? [];
	let peakHour: number | undefined;
	hours.forEach((value, hour) => {
		if (value > 0 && (peakHour === undefined || value > hours[peakHour])) {
			peakHour = hour;
		}
	});
	return {
		year,
		history,
		chapters: visible,
		chapter: id => visible.find(chapter => chapter.id === id),
		verdict: unwrappedVerdict(snapshot),
		finale: unwrappedFinaleStats(history),
		days,
		today,
		hasChat,
		busiestDay,
		streak: streakOf(days, day => hasChat ? day.turns > 0 : day.saves > 0),
		hours,
		peakHour,
		languages: editor?.languages ?? [],
		text: chapters.map(unwrappedChapterText).join('\n\n'),
	};
}

/** Reads the colors a celebration draws with from the current theme. */
export function resolveUnwrappedColors(theme: IColorTheme): IUnwrappedColors {
	const color = (id: string, fallback: string) => theme.getColor(id)?.toString() ?? fallback;
	const highContrast = isHighContrast(theme.type);
	const light = theme.type === ColorScheme.LIGHT || theme.type === ColorScheme.HIGH_CONTRAST_LIGHT;
	const fg = color(editorForeground, color(foreground, light ? '#3b3b3b' : '#cccccc'));
	const charts = {
		blue: color(chartsBlue, '#3794ff'),
		purple: color(chartsPurple, '#b180d7'),
		green: color(chartsGreen, '#89d185'),
		orange: color(chartsOrange, '#d18616'),
		yellow: color(chartsYellow, '#cca700'),
		red: color(chartsRed, '#f14c4c'),
	};
	// Light themes' yellow reads as olive, so gold becomes orange there.
	const gold = theme.type === ColorScheme.LIGHT ? charts.orange : charts.yellow;
	const token = (type: string, fallback: string) => {
		try {
			const style = theme.getTokenStyleMetadata(type, [], 'typescript');
			const value = style?.foreground !== undefined ? theme.tokenColorMap[style.foreground] : undefined;
			return value ?? fallback;
		} catch {
			return fallback;
		}
	};
	return {
		kind: theme.type === ColorScheme.HIGH_CONTRAST_DARK ? 'hcDark' : theme.type === ColorScheme.HIGH_CONTRAST_LIGHT ? 'hcLight' : light ? 'light' : 'dark',
		highContrast,
		background: color(editorBackground, light ? '#ffffff' : '#1f1f1f'),
		foreground: fg,
		muted: color(descriptionForeground, fg),
		border: highContrast ? color(contrastBorder, fg) : 'transparent',
		accent: highContrast ? fg : charts.blue,
		inks: [charts.blue, charts.purple, charts.green, charts.orange, gold, charts.red],
		lineNumber: color(editorLineNumbers, fg),
		cursor: color(editorCursorForeground, fg),
		selection: color(editorSelectionBackground, charts.blue),
		ghost: color(ghostTextForeground, color(descriptionForeground, fg)),
		inserted: color(diffInserted, charts.green),
		removed: color(diffRemoved, charts.red),
		focus: color(focusBorder, charts.blue),
		syntax: {
			keyword: token('keyword', charts.purple),
			string: token('string', charts.orange),
			number: token('number', charts.green),
			comment: token('comment', color(descriptionForeground, fg)),
			function: token('function', gold),
			type: token('type', charts.green),
			variable: token('variable', charts.blue),
		},
	};
}

/** A seeded random number generator, so a celebration draws the same way every time for the same year. */
export function unwrappedRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Easing curves matching the motion tokens: quick out, symmetric, and a small spring overshoot. */
export const unwrappedEase = {
	out: (t: number) => 1 - Math.pow(1 - t, 3),
	inOut: (t: number) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
	spring: (t: number) => {
		const c = 1.70158 * 1.2;
		return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
	},
};

/** A canvas that draws crisply at the device pixel ratio. Call {@link resize} from the experience's layout. */
export class UnwrappedCanvas extends Disposable {
	readonly element: HTMLCanvasElement;
	readonly context: CanvasRenderingContext2D;
	width = 0;
	height = 0;
	ratio = 1;

	constructor(parent: HTMLElement, className = 'unwrapped-canvas') {
		super();
		this.element = DOM.append(parent, DOM.$<HTMLCanvasElement>(`canvas.${className}`, { 'aria-hidden': 'true' }));
		const context = this.element.getContext('2d');
		if (!context) {
			throw new Error('Canvas is not available.');
		}
		this.context = context;
		this._register({ dispose: () => this.element.remove() });
	}

	resize(width: number, height: number): void {
		this.width = Math.max(1, Math.round(width));
		this.height = Math.max(1, Math.round(height));
		this.ratio = Math.min(2, DOM.getWindow(this.element).devicePixelRatio || 1);
		this.element.width = Math.round(this.width * this.ratio);
		this.element.height = Math.round(this.height * this.ratio);
		this.element.style.width = `${this.width}px`;
		this.element.style.height = `${this.height}px`;
		this.context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
	}
}

/**
 * An animation frame loop on the element's own window. The callback gets the time and the milliseconds since the
 * last frame (capped, so a hidden window never jumps), and returns false to stop. Pauses while hidden.
 */
export class UnwrappedLoop extends Disposable {
	private handle: IDisposable | undefined;
	private last = 0;
	private visible = true;
	private wanted = false;
	/** True while the tick runs, so a start() from inside it never adds a second chain of frames. */
	private inFrame = false;

	constructor(private readonly element: HTMLElement, private readonly tick: (time: number, delta: number) => boolean | void) {
		super();
		this._register({ dispose: () => this.cancel() });
	}

	get running(): boolean {
		return this.wanted;
	}

	start(): void {
		this.wanted = true;
		this.schedule();
	}

	stop(): void {
		this.wanted = false;
		this.cancel();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			this.schedule();
		} else {
			this.cancel();
		}
	}

	private schedule(): void {
		if (this.handle || this.inFrame || !this.wanted || !this.visible) {
			return;
		}
		this.last = 0;
		const frame = (time: number) => {
			this.handle = undefined;
			if (!this.wanted || !this.visible) {
				return;
			}
			const delta = this.last ? Math.min(64, time - this.last) : 16;
			this.last = time;
			this.inFrame = true;
			let keep: boolean | void;
			try {
				keep = this.tick(time, delta);
			} finally {
				this.inFrame = false;
			}
			if (keep === false) {
				this.wanted = false;
				return;
			}
			if (!this.handle && this.wanted && this.visible) {
				this.requestFrame(frame);
			}
		};
		this.requestFrame(frame);
	}

	private requestFrame(frame: (time: number) => void): void {
		const targetWindow = DOM.getWindow(this.element);
		const id = targetWindow.requestAnimationFrame(frame);
		this.handle = { dispose: () => targetWindow.cancelAnimationFrame(id) };
	}

	private cancel(): void {
		this.handle?.dispose();
		this.handle = undefined;
	}
}
