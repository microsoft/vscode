/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color } from '../../../../../base/common/color.js';
import { localize } from '../../../../../nls.js';
import { formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedColors, IUnwrappedDay, IUnwrappedYear, unwrappedEase, unwrappedRandom } from './unwrappedCelebration.js';

/** An opaque color as red, green and blue from 0 to 255. */
export type SkylineRgb = readonly [number, number, number];

const black: SkylineRgb = [0, 0, 0];
const white: SkylineRgb = [255, 255, 255];

function parseRgb(css: string, over: SkylineRgb): SkylineRgb {
	let color: Color | null = null;
	try {
		color = Color.Format.CSS.parse(css);
	} catch {
		color = null;
	}
	if (!color) {
		return over;
	}
	const { r, g, b, a } = color.rgba;
	return [r * a + over[0] * (1 - a), g * a + over[1] * (1 - a), b * a + over[2] * (1 - a)];
}

export function mixRgb(from: SkylineRgb, to: SkylineRgb, amount: number): SkylineRgb {
	const t = Math.max(0, Math.min(1, amount));
	return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t];
}

export function cssRgb(color: SkylineRgb, alpha = 1): string {
	const r = Math.round(color[0]);
	const g = Math.round(color[1]);
	const b = Math.round(color[2]);
	return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${Math.max(0, alpha).toFixed(3)})`;
}

function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** The theme's colors, resolved for the city: inks for the floors, the ground, the sky by day and by night. */
export interface ISkylinePalette {
	readonly dark: boolean;
	readonly highContrast: boolean;
	readonly background: SkylineRgb;
	readonly foreground: SkylineRgb;
	readonly muted: SkylineRgb;
	readonly accent: SkylineRgb;
	readonly lineNumber: SkylineRgb;
	readonly cursor: SkylineRgb;
	readonly selection: SkylineRgb;
	readonly ghost: SkylineRgb;
	readonly inserted: SkylineRgb;
	readonly removed: SkylineRgb;
	readonly focus: SkylineRgb;
	/** Edges for every shape in high contrast themes. */
	readonly border: SkylineRgb | undefined;
	readonly inks: readonly SkylineRgb[];
	/** The theme's syntax colors: keyword, string, number, function, type, variable. */
	readonly syntax: readonly SkylineRgb[];
	/** Floor colors from the ground up: chat turns, saves, commits. */
	readonly floors: readonly SkylineRgb[];
	readonly window: SkylineRgb;
	readonly ground: SkylineRgb;
	readonly plinth: SkylineRgb;
	readonly tile: SkylineRgb;
	readonly shade: SkylineRgb;
	readonly dusk: SkylineRgb;
	readonly skyTop: SkylineRgb;
	readonly skyBottom: SkylineRgb;
	readonly nightTop: SkylineRgb;
	readonly nightBottom: SkylineRgb;
}

export function skylinePalette(colors: IUnwrappedColors): ISkylinePalette {
	const dark = colors.kind === 'dark' || colors.kind === 'hcDark';
	const highContrast = colors.highContrast;
	const background = parseRgb(colors.background, dark ? [31, 31, 31] : white);
	const parse = (css: string) => parseRgb(css, background);
	const foreground = parse(colors.foreground);
	const inks = colors.inks.map(parse);
	const accent = parse(colors.accent);
	const floors = highContrast || dark ? inks.slice(0, 3) : inks.slice(0, 3).map(ink => mixRgb(ink, foreground, 0.08));
	const base = {
		dark, highContrast, background, foreground, inks, floors, accent,
		muted: parse(colors.muted),
		lineNumber: parse(colors.lineNumber),
		cursor: parse(colors.cursor),
		selection: parse(colors.selection),
		ghost: parse(colors.ghost),
		inserted: parse(colors.inserted),
		removed: parse(colors.removed),
		focus: parse(colors.focus),
		border: highContrast ? parse(colors.border) : undefined,
		window: inks[4],
		syntax: [colors.syntax.keyword, colors.syntax.string, colors.syntax.number, colors.syntax.function, colors.syntax.type, colors.syntax.variable].map(parse),
	};
	if (highContrast) {
		return {
			...base,
			ground: background, plinth: background, tile: background, shade: background, dusk: background,
			skyTop: background, skyBottom: background, nightTop: background, nightBottom: background,
		};
	}
	if (dark) {
		const deep = mixRgb(background, black, 0.42);
		return {
			...base,
			ground: mixRgb(background, foreground, 0.06),
			plinth: mixRgb(background, black, 0.3),
			tile: mixRgb(background, foreground, 0.13),
			shade: mixRgb(background, black, 0.55),
			dusk: mixRgb(mixRgb(background, black, 0.3), accent, 0.1),
			skyTop: mixRgb(background, black, 0.2),
			skyBottom: mixRgb(background, accent, 0.1),
			nightTop: mixRgb(background, black, 0.66),
			nightBottom: mixRgb(deep, inks[1], 0.2),
		};
	}
	return {
		...base,
		ground: mixRgb(background, foreground, 0.045),
		plinth: mixRgb(background, foreground, 0.16),
		tile: mixRgb(background, foreground, 0.09),
		shade: mixRgb(foreground, background, 0.32),
		dusk: mixRgb(mixRgb(accent, foreground, 0.55), background, 0.2),
		skyTop: background,
		skyBottom: mixRgb(background, accent, 0.08),
		nightTop: mixRgb(background, mixRgb(accent, inks[1], 0.5), 0.34),
		nightBottom: mixRgb(background, inks[3], 0.3),
	};
}

/** The sky and the sun at an hour of the day. */
export interface ISkylineSky {
	readonly top: SkylineRgb;
	readonly bottom: SkylineRgb;
	/** Where the light comes from, around the vertical axis. */
	readonly azimuth: number;
	/** How high the light is, 0 at the horizon. */
	readonly elevation: number;
	/** How much light there is, 0 to 1. */
	readonly strength: number;
}

const defaultSun = { azimuth: 0.62, elevation: 0.92, strength: 1 };

type SkylineDaypart = 'morning' | 'afternoon' | 'evening' | 'night';

function skylineDaypart(hour: number): SkylineDaypart {
	return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 18 ? 'afternoon' : hour >= 18 && hour < 22 ? 'evening' : 'night';
}

/** The sky at an hour: morning gold, afternoon blue, evening orange, night deep. The sun moves with it. */
function skylineHourSky(palette: ISkylinePalette, hour: number): ISkylineSky {
	const { background: bg, inks } = palette;
	const daypart = skylineDaypart(hour);
	const arc = Math.max(0, Math.min(1, (hour - 6) / 12));
	const sun = { azimuth: -Math.PI / 2 + arc * Math.PI, elevation: 0.22 + Math.sin(arc * Math.PI) * 0.95, strength: 1 };
	if (palette.highContrast) {
		return { top: bg, bottom: bg, ...(daypart === 'night' ? { azimuth: 0.62, elevation: 1.2, strength: 0.6 } : sun) };
	}
	switch (daypart) {
		case 'morning': return { top: mixRgb(bg, inks[0], 0.1), bottom: mixRgb(bg, inks[4], palette.dark ? 0.3 : 0.3), ...sun };
		case 'afternoon': return { top: mixRgb(bg, inks[0], palette.dark ? 0.14 : 0.14), bottom: mixRgb(bg, inks[0], palette.dark ? 0.36 : 0.28), ...sun };
		case 'evening': return { top: mixRgb(bg, inks[1], palette.dark ? 0.2 : 0.16), bottom: mixRgb(bg, inks[3], palette.dark ? 0.42 : 0.36), ...sun };
		default: return { top: palette.nightTop, bottom: palette.nightBottom, azimuth: 0.62, elevation: 1.2, strength: 0.55 };
	}
}

/** Where the camera looks from: the point it looks at, its turn, its tilt, how far away it is and where on screen the point lands. */
export interface ISkylinePose {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	/** Turn around the vertical axis, in radians. 0 looks at the city from the Saturday side. */
	readonly yaw: number;
	/** Tilt above the ground, in radians. Near pi/2 looks straight down. */
	readonly pitch: number;
	readonly distance: number;
	/** Where the target lands on screen, as fractions of the width and height. */
	readonly ax: number;
	readonly ay: number;
}

function shortestAngle(delta: number): number {
	return Math.atan2(Math.sin(delta), Math.cos(delta));
}

/** Blends two poses. A hop pulls the camera back in the middle of the flight, like a plane climbing over the city. */
export function lerpSkylinePose(from: ISkylinePose, to: ISkylinePose, t: number, hop = 0): ISkylinePose {
	const lerp = (a: number, b: number) => a + (b - a) * t;
	const turn = shortestAngle(to.yaw - from.yaw);
	// Big turns rise over the city, like a crane, instead of skimming past it edge on.
	const lift = Math.min(0.55, Math.abs(turn) * 0.3) * Math.sin(Math.PI * t);
	return {
		x: lerp(from.x, to.x),
		y: lerp(from.y, to.y),
		z: lerp(from.z, to.z),
		yaw: from.yaw + turn * t,
		pitch: Math.min(1.45, lerp(from.pitch, to.pitch) + lift),
		distance: lerp(from.distance, to.distance) * (1 + hop * Math.sin(Math.PI * t)),
		ax: lerp(from.ax, to.ax),
		ay: lerp(from.ay, to.ay),
	};
}

const fieldOfView = 34 * Math.PI / 180;

/** A perspective camera: projects points of the city onto the screen. */
export class SkylineProjector {
	width = 1;
	height = 1;
	focal = 1;
	/** The camera position. */
	cx = 0;
	cy = 0;
	cz = 0;
	/** The last projected point and its depth. */
	sx = 0;
	sy = 0;
	depth = 1;
	private ax = 0;
	private ay = 0;
	private rx = 1;
	private rz = 0;
	private ux = 0;
	private uy = 1;
	private uz = 0;
	private fx = 0;
	private fy = 0;
	private fz = -1;

	set(pose: ISkylinePose, width: number, height: number): void {
		this.width = width;
		this.height = height;
		const cp = Math.cos(pose.pitch);
		const sp = Math.sin(pose.pitch);
		const cy = Math.cos(pose.yaw);
		const sy = Math.sin(pose.yaw);
		this.cx = pose.x + pose.distance * cp * sy;
		this.cy = pose.y + pose.distance * sp;
		this.cz = pose.z + pose.distance * cp * cy;
		this.fx = -cp * sy;
		this.fy = -sp;
		this.fz = -cp * cy;
		this.rx = cy;
		this.rz = -sy;
		this.ux = -sy * sp;
		this.uy = cp;
		this.uz = -cy * sp;
		this.focal = (height / 2) / Math.tan(fieldOfView / 2);
		this.ax = pose.ax * width;
		this.ay = pose.ay * height;
	}

	/** Projects a point into {@link sx}, {@link sy} and {@link depth}. Returns false behind the camera. */
	project(x: number, y: number, z: number): boolean {
		const vx = x - this.cx;
		const vy = y - this.cy;
		const vz = z - this.cz;
		const depth = vx * this.fx + vy * this.fy + vz * this.fz;
		this.depth = depth;
		const d = Math.max(depth, 0.05);
		this.sx = this.ax + this.focal * (vx * this.rx + vz * this.rz) / d;
		this.sy = this.ay - this.focal * (vx * this.ux + vy * this.uy + vz * this.uz) / d;
		return depth > 0.05;
	}

	/** How far in front of the camera a point is: negative behind it. */
	depthOf(x: number, y: number, z: number): number {
		return (x - this.cx) * this.fx + (y - this.cy) * this.fy + (z - this.cz) * this.fz;
	}

	/** The point on the ground under a point on screen, or undefined when the ray misses the ground. */
	ground(sx: number, sy: number): { x: number; z: number } | undefined {
		const x = (sx - this.ax) / this.focal;
		const y = -(sy - this.ay) / this.focal;
		const dx = this.fx + this.rx * x + this.ux * y;
		const dy = this.fy + this.uy * y;
		const dz = this.fz + this.rz * x + this.uz * y;
		if (dy >= -1e-4) {
			return undefined;
		}
		const t = -this.cy / dy;
		return { x: this.cx + dx * t, z: this.cz + dz * t };
	}

	/** Pixels per world unit at a depth. */
	scale(depth: number): number {
		return this.focal / Math.max(depth, 0.05);
	}
}

/** One day of the year, standing in its square. */
export interface ISkylineTower {
	readonly day: IUnwrappedDay;
	readonly column: number;
	readonly row: number;
	readonly x: number;
	readonly z: number;
	/** Floor heights from the ground up: chat turns, saves, commits. */
	readonly floors: readonly [number, number, number];
	readonly height: number;
	readonly active: boolean;
	/** Lit windows at night: one per chat turn, or one per save without chat. */
	readonly windows: number;
	/** When each window lights, from 0 to 1, in order. */
	readonly lights: Float32Array;
	/** How deep into the year the day is, 0 to 1, for waves that sweep the city. */
	readonly order: number;
	/** How busy the day looks on the flat graph, 0 to 4. */
	readonly shade: number;
}

/** A run of days. */
export interface ISkylineRun {
	readonly start: number;
	readonly length: number;
}

/** A step that visits every window slot once, so lit windows never land on the same slot twice. */
function coprimeStep(count: number): number {
	for (const step of [7, 11, 13, 17, 19, 23, 29, 31, 37]) {
		if (count % step !== 0) {
			return step;
		}
	}
	return 1;
}

/** The thinnest a saves or commits band gets, so a day with any shows it. */
const skylineBand = 0.12;

/** Half the width of a tower. Squares are one unit apart, so streets are a little over a quarter unit wide. */
export const skylineHalf = 0.36;
const maxWindows = 240;

/** The plinth the city stands on: from before January's column, the Sunday row to past the Saturday row, and its depth. */
const plinthX0 = -1.7;
const plinthZ0 = -0.5;
const plinthZ1 = 8.1;
const plinthDepth = -0.8;

/** How close to the camera anything is drawn, in world units. */
const nearPlane = 0.5;

/** The year as a city: 53 weeks by 7 weekdays, one tower per day, each built from that day's real activity. */
export class SkylineCity {
	readonly towers: readonly ISkylineTower[];
	readonly columns: number;
	/** The tallest tower with every floor in full. */
	readonly maxHeight: number;
	/** The tallest tower as the city usually stands, saves and commits as bands. */
	readonly skyline: number;
	readonly months: readonly { readonly label: string; readonly column: number }[];
	readonly weekdays: readonly string[];
	/** The longest run of days before the recap without a chat turn, or without a save when there is no chat. */
	readonly quiet: ISkylineRun | undefined;
	readonly hasChat: boolean;
	/** Sums of the days, and how many windows light up at night. */
	readonly totals: { readonly turns: number; readonly saves: number; readonly commits: number; readonly windows: number };

	constructor(readonly year: IUnwrappedYear) {
		const days = year.days;
		const hasChat = this.hasChat = year.hasChat;
		const first = new Date(year.year, 0, 1).getDay();
		const max = (pick: (day: IUnwrappedDay) => number) => days.reduce((best, day) => Math.max(best, pick(day)), 0);
		const maxTurns = max(day => day.turns);
		const maxSaves = max(day => day.saves);
		const maxCommits = max(day => day.commits);
		const scale = hasChat ? [8.6, 2.5, 1.5] : [0, 7.2, 2.2];
		const floor = (count: number, most: number, size: number) => count > 0 && most > 0 ? Math.max(0.14, size * Math.sqrt(count / most)) : 0;
		const today = Math.max(1, year.today);
		const random = unwrappedRandom(year.year * 7919 + days.length);
		const towers: ISkylineTower[] = [];
		let tallest = 0;
		const totals = { turns: 0, saves: 0, commits: 0, windows: 0 };
		for (const day of days) {
			const cell = day.index + first;
			const future = day.future;
			const floors: [number, number, number] = future ? [0, 0, 0] : [
				floor(day.turns, maxTurns, scale[0]),
				floor(day.saves, maxSaves, scale[1]),
				floor(day.commits, maxCommits, scale[2]),
			];
			const height = floors[0] + floors[1] + floors[2];
			tallest = Math.max(tallest, height);
			const windows = future ? 0 : Math.min(maxWindows, hasChat ? day.turns : day.saves);
			const order = Math.min(1, day.index / today);
			const lights = new Float32Array(windows);
			for (let i = 0; i < windows; i++) {
				lights[i] = order * 0.55 + random() * 0.45;
			}
			lights.sort();
			if (!future) {
				totals.turns += day.turns;
				totals.saves += day.saves;
				totals.commits += day.commits;
				totals.windows += windows;
			}
			const level = hasChat ? day.level : (maxSaves ? day.saves / maxSaves : 0);
			towers.push({
				day,
				column: Math.floor(cell / 7),
				row: cell % 7,
				x: Math.floor(cell / 7) + 0.5,
				z: cell % 7 + 0.5,
				floors,
				height,
				active: height > 0,
				windows,
				lights,
				order,
				shade: level > 0 && !future ? 1 + Math.min(3, Math.floor(Math.sqrt(level) * 3.2)) : 0,
			});
		}
		this.towers = towers;
		this.totals = totals;
		const main = hasChat ? 0 : 1;
		this.skyline = Math.max(1, ...towers.map(tower => tower.floors.reduce((sum, height, kind) => sum + (kind === main || !height ? height : Math.min(height, Math.max(skylineBand, height * 0.2))), 0)));
		this.columns = Math.floor((days.length - 1 + first) / 7) + 1;
		this.maxHeight = Math.max(1, tallest);
		const months: { label: string; column: number }[] = [];
		for (let month = 0; month < 12; month++) {
			const date = new Date(year.year, month, 1);
			const index = Math.round((date.getTime() - new Date(year.year, 0, 1).getTime()) / 86_400_000);
			if (index < days.length) {
				months.push({ label: date.toLocaleDateString(undefined, { month: 'short' }), column: Math.floor((index + first) / 7) });
			}
		}
		this.months = months;
		// 2023-01-01 was a Sunday, matching the rows.
		this.weekdays = Array.from({ length: 7 }, (_, day) => new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: 'short' }));
		// The longest run of days without a chat turn (or without a save, without chat) between two active days: a break,
		// not the weeks before someone started or the days since they last opened the editor.
		let quiet: ISkylineRun | undefined;
		let start = -1;
		let seen = false;
		const last = Math.min(year.today, days.length - 1);
		for (let i = 0; i <= last; i++) {
			const day = days[i];
			const empty = !(hasChat ? day.turns : day.saves);
			if (empty) {
				if (start < 0 && seen) {
					start = i;
				}
			} else {
				if (start >= 0 && (!quiet || i - start > quiet.length)) {
					quiet = { start, length: i - start };
				}
				start = -1;
				seen = true;
			}
		}
		// A breather is a gap in an otherwise busy year, not most of the year.
		const active = days.filter(day => !day.future && (hasChat ? day.turns : day.saves) > 0).length;
		this.quiet = quiet && quiet.length >= 4 && quiet.length <= 60 && active >= 14 ? quiet : undefined;
	}

	/** Whether a point on the ground is on the city's plinth. */
	contains(x: number, z: number): boolean {
		return x >= plinthX0 && x <= this.columns + 0.5 && z >= plinthZ0 && z <= plinthZ1;
	}

	/** The center of the city's ground, for cameras that take in the whole year. */
	get center(): { readonly x: number; readonly z: number } {
		return { x: this.columns / 2, z: 3.5 };
	}
}

/** How tall the caret on the busiest day stands above its tower. */
export function skylineBeam(city: SkylineCity): number {
	return Math.max(3, city.maxHeight * 0.5);
}

/** Fonts for text drawn in the scene. */
export interface ISkylineFonts {
	readonly code: string;
	readonly ui: string;
}

/** Everything that changes from frame to frame. Values from 0 to 1 unless noted. */
export interface ISkylineScene {
	pose: ISkylinePose;
	/** Seconds, for blinking carets. */
	time: number;
	/** Whether carets blink. Off for reduced motion and stills. */
	blink: boolean;
	/** Seconds into the flat graph drawing in; Infinity when it is all there. */
	grid: number;
	/** Seconds into the rise; negative keeps the city flat; Infinity when every tower stands. */
	rise: number;
	/** Dims the floors of each kind: chat turns, saves, commits. */
	dim: [number, number, number];
	/** How much of the longest streak is selected. */
	streak: number;
	/** How strongly the quiet stretch shows as ghost text. */
	quiet: number;
	/** The caret standing on the busiest day. */
	beam: number;
	/** Days the camera is looking at; the rest of the city steps back by {@link spot}. */
	spotlight: ISkylineRun | undefined;
	spot: number;
	night: number;
	/** How far the windows have lit, against each window's own time. */
	windows: number;
	/** Lights windows by each floor's height instead of one per chat turn, so no day's count can be read off the shared image. */
	plainWindows: boolean;
	/** The skyline traced in VS Code blue. */
	outline: number;
	/** Blends the day sky toward {@link hour}'s sky. */
	sky: number;
	hour: number;
	/** How far the sun has climbed its path toward the busiest hour, 0 to 1. */
	sun: number;
	/** Month and weekday labels. */
	labels: number;
	/** Days still to come, as ghost outlines. */
	ghosts: number;
	/** Shadows the towers cast on the ground, from the sun. */
	shadows: number;
	/** The caret running along the front of the city while it rises, 0 to 1 across the year, or -1. */
	wave: number;
	hover: number | undefined;
	focus: number | undefined;
	/** Keyboard focus is on the city. */
	ring: boolean;
	/** A tower someone clicked, and when, so it can bounce. */
	bounce: { readonly index: number; readonly time: number } | undefined;
	/** Whether data sparks float up as towers land. Off for reduced motion and stills. */
	sparks: boolean;
	/** Seconds since the city started its wave for the verdict, or negative for none. */
	cheer: number;
	/** Towers the pointer passed over, and when: each lifts a little and settles, like a key played. */
	lifts: Map<number, number>;
	/** A tap on the ground: towers bounce in a ring that spreads from it. */
	ripple: { readonly x: number; readonly z: number; readonly time: number } | undefined;
	/** Sinks every floor but the one the quiet stretch counts (chat turns, or saves without chat), 0 to 1. */
	solo: number;
	/**
	 * How much of each kind's full floor shows, 0 to 1. The main floor (chat turns, or saves without chat) always stands
	 * in full; the others are thin accent bands until their own stop raises them.
	 */
	full: [number, number, number];
}

export function createSkylineScene(pose: ISkylinePose): ISkylineScene {
	return {
		pose, time: 0, blink: false, grid: Infinity, rise: Infinity, dim: [0, 0, 0], streak: 0, quiet: 0, beam: 0, spotlight: undefined, spot: 0, night: 0,
		windows: 0, plainWindows: false, outline: 0, sky: 0, hour: 12, sun: 1, labels: 1, ghosts: 1, shadows: 1, wave: -1, hover: undefined, focus: undefined, ring: false, bounce: undefined, sparks: false, cheer: -1, lifts: new Map(), ripple: undefined, solo: 0, full: [0, 0, 0],
	};
}

/** How long the flat graph takes to draw in, and the rise to sweep the year, in seconds. */
const gridSpread = 1.05;
export const skylineRiseSpread = 3.6;
const riseEach = 0.62;
const gridEach = 0.24;

/** Text set in the scene, billboarded toward the camera and left aligned. */
export interface ISkylineSign {
	readonly id: string;
	/** A point in the city to hang from, on a thin pole. Signs without one sit in the sky. */
	readonly anchor?: { readonly x: number; readonly y: number; readonly z: number };
	readonly eyebrow?: string;
	readonly title?: string;
	readonly value?: string;
	/** The ink of the value: an index into the chart colors, or -1 for the foreground. */
	readonly ink?: number;
	readonly caption?: string;
	readonly rows?: readonly ISkylineRow[];
	/** The number behind {@link value}, so it can count up as the sign arrives. */
	readonly amount?: number;
	readonly format?: (value: number) => string;
	/** Big type for the signs that carry a moment, small for callouts, hero for the verdict. */
	readonly size?: 'hero' | 'large' | 'medium' | 'small';
	/** Where a sky sign sits. */
	readonly place?: 'left' | 'center';
}

/** A line of a sign: a value in the editor font and its label. */
export interface ISkylineRow {
	readonly value: string;
	readonly label: string;
	/** An index into the chart colors, -2 for inserted, -3 for removed, or -1 for the foreground. */
	readonly ink?: number;
	/** Draws a square of the ink before the value, like a legend. */
	readonly swatch?: boolean;
	/** A bar after the label, as long as this share of the longest, in a syntax color (an index into the palette's). */
	readonly bar?: { readonly share: number; readonly syntax: number };
}

/** A piece of a sign: text in one font and color at an offset, or a bar. */
interface ITextRun {
	readonly text: string;
	readonly font: string;
	readonly color: 'fg' | 'muted' | 'accent' | number;
	readonly x: number;
	readonly y: number;
	readonly size: number;
	readonly spacing?: number;
	readonly swatch?: number;
	/** The row a run belongs to, for rows that type in one by one. */
	readonly row?: number;
	/** Laid out but not drawn yet: the caption and rows wait for a typing title to finish. */
	readonly hidden?: boolean;
	/** A bar instead of text. */
	readonly bar?: { readonly width: number; readonly height: number; readonly syntax: number };
}

/** A measured sign, ready to draw at an offset. */
export interface ISkylineSignLayout {
	readonly sign: ISkylineSign;
	readonly width: number;
	readonly height: number;
	readonly runs: readonly ITextRun[];
	/** The baseline offset where the title ends, for a caret after typed text. */
	readonly titleEnd?: { readonly x: number; readonly y: number; readonly size: number };
}

/** The sizes text is set at for a stage, so a sign reads the same on a laptop and a big screen. */
export function skylineTextScale(width: number, height: number): number {
	return Math.max(0.6, Math.min(1.45, Math.min(width / 1280, height / 800)));
}

function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
	// Words too wide for a line (or languages written without spaces) break between characters.
	const words = text.split(' ').flatMap(word => {
		if (context.measureText(word).width <= width) {
			return [word];
		}
		const pieces: string[] = [];
		let piece = '';
		for (const character of word) {
			if (piece && context.measureText(piece + character).width > width) {
				pieces.push(piece);
				piece = character;
			} else {
				piece += character;
			}
		}
		return piece ? [...pieces, piece] : pieces;
	});
	const lines: string[] = [];
	let line = '';
	for (const word of words) {
		const next = line ? `${line} ${word}` : word;
		if (line && context.measureText(next).width > width) {
			lines.push(line);
			line = word;
		} else {
			line = next;
		}
	}
	if (line) {
		lines.push(line);
	}
	return lines;
}

/** Lays out a sign's text as runs, left aligned, within a width. */
export function layoutSkylineSign(context: CanvasRenderingContext2D, sign: ISkylineSign, fonts: ISkylineFonts, scale: number, maxWidth: number, typed = 1): ISkylineSignLayout {
	const size = sign.size ?? 'medium';
	const k = scale * (size === 'hero' || size === 'large' ? 1 : size === 'medium' ? 0.86 : 0.72);
	const runs: ITextRun[] = [];
	let y = 0;
	let width = 0;
	let titleEnd: ISkylineSignLayout['titleEnd'];
	const measure = (text: string, font: string, spacing = 0) => {
		context.font = font;
		context.letterSpacing = `${spacing}px`;
		const w = context.measureText(text).width;
		context.letterSpacing = '0px';
		return w;
	};
	if (sign.eyebrow) {
		const px = Math.round(12.5 * Math.max(k, 0.75));
		const font = `600 ${px}px ${fonts.ui}`;
		const text = sign.eyebrow.toLocaleUpperCase();
		runs.push({ text, font, color: 'muted', x: 0, y, size: px, spacing: 1.2 });
		width = Math.max(width, measure(text, font, 1.2));
		y += px * 1.5 + 4 * k;
	}
	if (sign.title) {
		const px = Math.round((size === 'hero' ? 60 : 32) * k);
		const font = `600 ${px}px ${fonts.ui}`;
		context.font = font;
		const lines = wrap(context, sign.title, maxWidth);
		let remaining = Math.round(sign.title.length * typed);
		for (const line of lines) {
			const shown = line.slice(0, Math.max(0, remaining));
			remaining -= line.length + 1;
			runs.push({ text: shown, font, color: 'fg', x: 0, y, size: px });
			const w = measure(line, font);
			width = Math.max(width, w);
			if (shown.length || !titleEnd) {
				titleEnd = { x: measure(shown, font), y, size: px };
			}
			y += px * 1.18;
		}
		y += 6 * k;
	}
	if (sign.value) {
		const px = Math.round((size === 'hero' || size === 'large' ? 92 : 84) * k);
		const font = `600 ${px}px ${fonts.code}`;
		runs.push({ text: sign.value, font, color: sign.ink ?? 0, x: -px * 0.04, y: y - px * 0.08, size: px });
		width = Math.max(width, measure(sign.value, font));
		y += px * 1.04;
	}
	if (sign.caption) {
		const px = Math.round((size === 'hero' ? 21 : 16) * Math.max(k, 0.8));
		const font = `${px}px ${fonts.ui}`;
		context.font = font;
		for (const line of wrap(context, sign.caption, maxWidth)) {
			runs.push({ text: line, font, color: 'muted', x: 0, y, size: px, hidden: typed < 1 });
			width = Math.max(width, measure(line, font));
			y += px * 1.4;
		}
	}
	if (sign.rows?.length) {
		y += 10 * k;
		const valuePx = Math.round(21 * Math.max(k, 0.78));
		const labelPx = Math.round(14.5 * Math.max(k, 0.82));
		const valueFont = `600 ${valuePx}px ${fonts.code}`;
		const labelFont = `${labelPx}px ${fonts.ui}`;
		const swatch = sign.rows.some(row => row.swatch) ? valuePx * 0.62 + 10 : 0;
		const valueWidth = Math.max(...sign.rows.map(row => measure(row.value, valueFont)));
		const labelX = swatch + valueWidth + 18 * k;
		const barX = labelX + Math.max(...sign.rows.map(row => measure(row.label, labelFont))) + 14 * k;
		const barMax = Math.max(60, Math.min(170 * k, maxWidth - barX));
		sign.rows.forEach((row, index) => {
			runs.push({ text: row.value, font: valueFont, color: row.ink ?? -1, x: swatch, y, size: valuePx, swatch: row.swatch ? row.ink ?? -1 : undefined, row: index, hidden: typed < 1 });
			runs.push({ text: row.label, font: labelFont, color: 'muted', x: labelX, y: y + (valuePx - labelPx) * 0.62, size: labelPx, row: index, hidden: typed < 1 });
			width = Math.max(width, labelX + measure(row.label, labelFont));
			if (row.bar) {
				const barHeight = Math.max(4, valuePx * 0.42);
				runs.push({ text: '', font: labelFont, color: 'muted', x: barX, y: y + (valuePx - barHeight) * 0.6, size: barHeight, row: index, hidden: typed < 1, bar: { width: Math.max(3, barMax * row.bar.share), height: barHeight, syntax: row.bar.syntax } });
				width = Math.max(width, barX + barMax);
			}
			y += valuePx * 1.42;
		});
	}
	return { sign, width: Math.min(width, maxWidth + 40), height: y, runs, titleEnd };
}

/** Draws and hit tests the city. Owns nothing but scratch buffers, so the poster can draw with its own. */
export class SkylineRenderer {
	readonly projector = new SkylineProjector();
	private readonly order: number[];
	private readonly distance: Float64Array;
	/** Each tower's outline on screen, up to eight points, for hit testing and outlines. */
	private readonly hulls: Float32Array;
	private readonly hullSizes: Uint8Array;
	private readonly drawnTowers: number[] = [];
	private readonly points = new Float32Array(64);
	private readonly hullScratch: number[] = [];
	private readonly sides: number[] = [];
	private readonly corners = [[0, 0], [0, 0], [0, 0], [0, 0]];
	private readonly ids = [0, 1, 2, 3, 4, 5, 6, 7];
	private readonly lower: number[] = [];
	private readonly upper: number[] = [];
	/** A face to clip: four corners, x, y and z each. */
	private readonly face = new Float64Array(12);
	/** The last clipped face on screen, x and y for each point, and whether the cut made each point. */
	private readonly clipped: number[] = [];
	private readonly cuts: boolean[] = [];
	/** Outline colors by alpha step, so the finale doesn't build a string per tower per frame. */
	private readonly tracedColors = new Map<number, string>();
	private tracedAccent: SkylineRgb | undefined;

	constructor(readonly city: SkylineCity) {
		this.order = city.towers.map((_, index) => index);
		this.distance = new Float64Array(city.towers.length);
		this.hulls = new Float32Array(city.towers.length * 16);
		this.hullSizes = new Uint8Array(city.towers.length);
	}

	/** How tall a tower stands at a moment of the rise, with a little spring at the top. */
	riseOf(tower: ISkylineTower, scene: ISkylineScene): number {
		let height = this.risen(tower, scene);
		const bounce = scene.bounce;
		if (bounce && bounce.index === tower.day.index) {
			const age = scene.time - bounce.time;
			if (age >= 0 && age < 1.6) {
				height *= 1 + 0.22 * Math.sin(age * Math.PI * 2.4) * Math.exp(-age * 3.2);
			}
		}
		const lifted = scene.lifts.get(tower.day.index);
		if (lifted !== undefined) {
			const age = scene.time - lifted;
			if (age >= 0 && age < 0.9) {
				height *= 1 + 0.12 * Math.sin(age / 0.9 * Math.PI) * (1 - age / 0.9);
			}
		}
		const ripple = scene.ripple;
		if (ripple) {
			const distance = Math.hypot(tower.x - ripple.x, tower.z - ripple.z);
			const phase = (scene.time - ripple.time - distance / 16) / 0.5;
			if (phase > 0 && phase < 1) {
				height *= 1 + 0.36 * Math.sin(phase * Math.PI) * Math.max(0.25, 1 - distance / 40);
			}
		}
		// The verdict: a wave runs through the city, January to December, like a stadium on its feet.
		if (scene.cheer > 0) {
			const phase = (scene.cheer - tower.order * 1.25) / 0.7;
			if (phase > 0 && phase < 1) {
				height *= 1 + 0.2 * Math.sin(phase * Math.PI);
			}
		}
		return height;
	}

	private risen(tower: ISkylineTower, scene: ISkylineScene): number {
		if (scene.rise === Infinity) {
			return 1;
		}
		if (scene.rise < 0) {
			return 0;
		}
		const t = (scene.rise - tower.order * skylineRiseSpread) / riseEach;
		return t <= 0 ? 0 : t >= 1 ? 1 : unwrappedEase.spring(t);
	}

	/** The floor that carries the skyline: chat turns, or saves without chat. */
	private get mainFloor(): number {
		return this.city.hasChat ? 0 : 1;
	}

	/** How tall a floor stands now: an accent band or its full height, after the rise, bounces and the quiet stretch's filter. */
	private floorOf(tower: ISkylineTower, kind: number, rise: number, scene: ISkylineScene): number {
		const height = tower.floors[kind];
		if (!height) {
			return 0;
		}
		if (kind === this.mainFloor) {
			return height * rise;
		}
		const band = Math.min(height, Math.max(skylineBand, height * 0.2));
		return (band + (height - band) * scene.full[kind]) * rise * (1 - scene.solo);
	}

	/** How tall a whole tower stands now. */
	private standing(tower: ISkylineTower, scene: ISkylineScene): number {
		const rise = this.riseOf(tower, scene);
		return this.floorOf(tower, 0, rise, scene) + this.floorOf(tower, 1, rise, scene) + this.floorOf(tower, 2, rise, scene);
	}

	private revealOf(tower: ISkylineTower, scene: ISkylineScene): number {
		if (scene.grid === Infinity) {
			return 1;
		}
		return clamp01((scene.grid - tower.order * gridSpread) / gridEach);
	}

	/** The top of a tower as it stands now, in world units. */
	topOf(index: number, scene: ISkylineScene): { x: number; y: number; z: number } {
		const tower = this.city.towers[index];
		return { x: tower.x, y: this.standing(tower, scene), z: tower.z };
	}

	draw(context: CanvasRenderingContext2D, width: number, height: number, scene: ISkylineScene, palette: ISkylinePalette, fonts: ISkylineFonts): void {
		const projector = this.projector;
		projector.set(scene.pose, width, height);
		const sky = this.skyOf(scene, palette);
		this.drawSky(context, width, height, sky);
		this.drawSunPath(context, width, height, scene, palette, fonts);
		this.drawPlinth(context, scene, palette);
		this.drawGround(context, scene, palette);
		this.drawRipple(context, scene, palette);
		this.drawShadows(context, scene, palette, sky);
		this.drawTowers(context, scene, palette, sky);
		this.drawWave(context, scene, palette);
		this.drawSparks(context, scene, palette, fonts);
		this.drawLabels(context, scene, palette, fonts, width, height, sky);
		this.drawMarks(context, scene, palette);
	}

	/** The sky right now: day, blended toward the hour, then toward night. */
	skyOf(scene: ISkylineScene, palette: ISkylinePalette): ISkylineSky {
		const hour = skylineHourSky(palette, scene.hour);
		const blend = scene.sky;
		const day: ISkylineSky = { top: palette.skyTop, bottom: palette.skyBottom, ...defaultSun };
		const lerp = (a: number, b: number) => a + (b - a) * blend;
		const top = mixRgb(mixRgb(day.top, hour.top, blend), palette.nightTop, scene.night);
		const bottom = mixRgb(mixRgb(day.bottom, hour.bottom, blend), palette.nightBottom, scene.night);
		return {
			top, bottom,
			azimuth: day.azimuth + shortestAngle(hour.azimuth - day.azimuth) * blend,
			elevation: lerp(day.elevation, hour.elevation) + (1.2 - lerp(day.elevation, hour.elevation)) * scene.night,
			strength: lerp(day.strength, hour.strength) * (1 - scene.night * 0.5),
		};
	}

	private drawSky(context: CanvasRenderingContext2D, width: number, height: number, sky: ISkylineSky): void {
		const gradient = context.createLinearGradient(0, 0, 0, height);
		gradient.addColorStop(0, cssRgb(sky.top));
		gradient.addColorStop(1, cssRgb(sky.bottom));
		context.fillStyle = gradient;
		context.fillRect(0, 0, width, height);
	}

	private quad(context: CanvasRenderingContext2D, points: Float32Array, a: number, b: number, c: number, d: number): void {
		context.moveTo(points[a * 2], points[a * 2 + 1]);
		context.lineTo(points[b * 2], points[b * 2 + 1]);
		context.lineTo(points[c * 2], points[c * 2 + 1]);
		context.lineTo(points[d * 2], points[d * 2 + 1]);
		context.closePath();
	}

	/** Projects the eight corners of a box into the scratch points: bottom 0 to 3, top 4 to 7. */
	private box(x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, offset = 0): boolean {
		const p = this.projector;
		const points = this.points;
		let visible = true;
		for (let i = 0; i < 4; i++) {
			const x = i === 0 || i === 3 ? x0 : x1;
			const z = i < 2 ? z0 : z1;
			visible = p.project(x, y0, z) && visible;
			points[(offset + i) * 2] = p.sx;
			points[(offset + i) * 2 + 1] = p.sy;
			visible = p.project(x, y1, z) && visible;
			points[(offset + i + 4) * 2] = p.sx;
			points[(offset + i + 4) * 2 + 1] = p.sy;
		}
		return visible;
	}

	private drawPlinth(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette): void {
		const sides = [...this.visibleSides(plinthX0, this.city.columns + 0.5, plinthZ0, plinthZ1)];
		context.beginPath();
		for (const side of sides) {
			const count = this.plinthFace(side);
			if (count >= 3) {
				this.facePath(context, count);
			}
		}
		context.fillStyle = cssRgb(mixRgb(palette.plinth, palette.nightTop, scene.night * 0.6));
		context.fill();
		const top = this.plinthFace(-1);
		if (top < 3) {
			return;
		}
		context.beginPath();
		this.facePath(context, top);
		context.fillStyle = cssRgb(mixRgb(palette.ground, palette.dusk, scene.night * 0.5));
		context.fill();
		if (palette.border) {
			context.beginPath();
			for (const side of sides) {
				const count = this.plinthFace(side);
				if (count >= 3) {
					this.faceEdges(context, count);
				}
			}
			this.faceEdges(context, this.plinthFace(-1));
			context.strokeStyle = cssRgb(palette.border);
			context.lineWidth = 1;
			context.stroke();
		}
		// Keyboard focus on the city: its ground is outlined in the focus color, under the towers like a real frame.
		if (scene.ring) {
			context.beginPath();
			this.faceEdges(context, this.plinthFace(-1));
			context.strokeStyle = cssRgb(palette.focus);
			context.lineWidth = 2.5;
			context.lineJoin = 'round';
			context.stroke();
		}
	}

	/** Clips a face of the plinth into {@link clipped}: a side (0 to 3, as in {@link visibleSides}) or the top (-1). */
	private plinthFace(side: number): number {
		const face = this.face;
		const x1 = this.city.columns + 0.5;
		for (let slot = 0; slot < 4; slot++) {
			// The top's corners in order; a side's two ground corners and the two below them.
			const corner = side < 0 ? slot : (side + (slot === 1 || slot === 2 ? 1 : 0)) % 4;
			face[slot * 3] = corner === 0 || corner === 3 ? plinthX0 : x1;
			face[slot * 3 + 1] = side < 0 || slot >= 2 ? 0 : plinthDepth;
			face[slot * 3 + 2] = corner < 2 ? plinthZ0 : plinthZ1;
		}
		return this.clipFace(face);
	}

	/**
	 * Projects a flat four-cornered face into {@link clipped} after cutting away whatever lies behind the camera, so a
	 * face the camera stands over still draws. {@link cuts} marks the points the cut made. Returns how many points are
	 * left: fewer than three when none of the face is in front of the camera.
	 */
	private clipFace(face: Float64Array): number {
		const p = this.projector;
		const out = this.clipped;
		const cuts = this.cuts;
		out.length = 0;
		cuts.length = 0;
		for (let i = 0; i < 4; i++) {
			const j = (i + 1) % 4;
			const xi = face[i * 3], yi = face[i * 3 + 1], zi = face[i * 3 + 2];
			const xj = face[j * 3], yj = face[j * 3 + 1], zj = face[j * 3 + 2];
			const di = p.depthOf(xi, yi, zi);
			const dj = p.depthOf(xj, yj, zj);
			if (di >= nearPlane) {
				p.project(xi, yi, zi);
				out.push(p.sx, p.sy);
				cuts.push(false);
			}
			if ((di >= nearPlane) !== (dj >= nearPlane)) {
				const t = (nearPlane - di) / (dj - di);
				p.project(xi + (xj - xi) * t, yi + (yj - yi) * t, zi + (zj - zi) * t);
				out.push(p.sx, p.sy);
				cuts.push(true);
			}
		}
		return cuts.length;
	}

	/** Adds the last clipped face to the path as a closed shape to fill. */
	private facePath(context: CanvasRenderingContext2D, count: number): void {
		const out = this.clipped;
		context.moveTo(out[0], out[1]);
		for (let k = 1; k < count; k++) {
			context.lineTo(out[k * 2], out[k * 2 + 1]);
		}
		context.closePath();
	}

	/** Adds the edges of the last clipped face to the path, leaving out the edge the cut made. */
	private faceEdges(context: CanvasRenderingContext2D, count: number): void {
		if (count < 3) {
			return;
		}
		const out = this.clipped;
		const cuts = this.cuts;
		let start = 0;
		let open = false;
		for (let k = 0; k < count; k++) {
			if (cuts[k] && cuts[(k + 1) % count]) {
				start = (k + 1) % count;
				open = true;
				break;
			}
		}
		context.moveTo(out[start * 2], out[start * 2 + 1]);
		for (let step = 1; step < count; step++) {
			const k = (start + step) % count;
			context.lineTo(out[k * 2], out[k * 2 + 1]);
		}
		if (!open) {
			context.closePath();
		}
	}

	/** Which sides of a box face the camera: 0 is the Sunday side (-z), 1 the December side (+x), 2 the Saturday side (+z), 3 the January side (-x). */
	private visibleSides(x0: number, x1: number, z0: number, z1: number): number[] {
		const p = this.projector;
		const sides = this.sides;
		sides.length = 0;
		if (p.cz < z0) {
			sides.push(0);
		}
		if (p.cx > x1) {
			sides.push(1);
		}
		if (p.cz > z1) {
			sides.push(2);
		}
		if (p.cx < x0) {
			sides.push(3);
		}
		return sides;
	}

	/** The quad of a side from the scratch box: bottom corners b, b+1 and the top corners above them. */
	private sideQuad(context: CanvasRenderingContext2D, side: number, bottom = 0, top = 4): void {
		const a = side;
		const b = (side + 1) % 4;
		this.quad(context, this.points, bottom + a, bottom + b, top + b, top + a);
	}

	private drawGround(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette): void {
		const towers = this.city.towers;
		const half = skylineHalf;
		// The longest streak, selected like text: the band runs through the streets and wraps to the next week.
		const streak = this.city.year.streak;
		if (streak && streak.length > 1 && scene.streak > 0) {
			const count = Math.ceil(scene.streak * streak.length);
			context.beginPath();
			for (let i = streak.start; i < streak.start + count && i < towers.length; i++) {
				const tower = towers[i];
				if (this.box(tower.x - 0.5, tower.x + 0.5, tower.z - 0.5, tower.z + 0.5, 0, 0)) {
					this.quad(context, this.points, 0, 1, 2, 3);
				}
			}
			context.fillStyle = cssRgb(palette.selection);
			context.fill();
		}
		// The flat graph: empty squares, and squares tinted by how busy the day was, before the towers rise.
		const tints = [palette.tile, ...[0.32, 0.52, 0.74, 1].map(amount => mixRgb(palette.tile, this.city.hasChat ? palette.floors[0] : palette.floors[1], amount))];
		for (let shade = 0; shade <= 4; shade++) {
			context.beginPath();
			let any = false;
			for (const tower of towers) {
				if (tower.shade !== shade || tower.day.future) {
					continue;
				}
				const reveal = this.revealOf(tower, scene);
				if (reveal <= 0) {
					continue;
				}
				const h = half * (reveal >= 1 ? 1 : unwrappedEase.spring(reveal));
				if (this.box(tower.x - h, tower.x + h, tower.z - h, tower.z + h, 0, 0)) {
					this.quad(context, this.points, 0, 1, 2, 3);
					any = true;
				}
			}
			if (!any) {
				continue;
			}
			const fill = shade === 0 ? palette.tile : mixRgb(tints[shade], palette.tile, scene.dim[this.city.hasChat ? 0 : 1] * 0.6);
			context.fillStyle = cssRgb(mixRgb(fill, palette.dusk, scene.night * 0.6));
			context.fill();
			if (palette.border) {
				context.strokeStyle = cssRgb(palette.border);
				context.lineWidth = 1;
				context.stroke();
			}
		}
		// The quiet stretch, as ghost text.
		const quiet = this.city.quiet;
		if (quiet && scene.quiet > 0) {
			context.beginPath();
			for (let i = quiet.start; i < quiet.start + quiet.length; i++) {
				const tower = towers[i];
				if (this.box(tower.x - half, tower.x + half, tower.z - half, tower.z + half, 0, 0.35 * scene.quiet)) {
					this.outlineBox(context);
				}
			}
			if (!palette.highContrast) {
				context.fillStyle = cssRgb(palette.ghost, 0.12 * clamp01(scene.quiet));
				context.fill();
			}
			context.setLineDash([4, 3]);
			context.strokeStyle = cssRgb(palette.ghost, palette.highContrast ? 1 : clamp01(scene.quiet));
			context.lineWidth = 1.6;
			context.stroke();
			context.setLineDash([]);
		}
	}

	/** The ring a tap sends across the ground, ahead of the towers it makes bounce. */
	private drawRipple(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette): void {
		const ripple = scene.ripple;
		const age = ripple ? scene.time - ripple.time : Infinity;
		if (!ripple || age < 0 || age > 2.6) {
			return;
		}
		const p = this.projector;
		const radius = age * 16;
		context.beginPath();
		let drawing = false;
		for (let i = 0; i <= 64; i++) {
			const a = i / 64 * Math.PI * 2;
			if (!p.project(ripple.x + Math.cos(a) * radius, 0.02, ripple.z + Math.sin(a) * radius) || p.depth < 1) {
				drawing = false;
				continue;
			}
			if (drawing) {
				context.lineTo(p.sx, p.sy);
			} else {
				context.moveTo(p.sx, p.sy);
				drawing = true;
			}
		}
		context.strokeStyle = cssRgb(palette.accent, palette.highContrast ? 1 : 0.85 * (1 - age / 2.6));
		context.lineWidth = palette.highContrast ? 1.5 : 2;
		context.stroke();
	}

	/** Shadows on the ground, away from the sun: short at noon, long in the evening, gone at night. */
	private drawShadows(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette, sky: ISkylineSky): void {
		const amount = scene.shadows * (1 - scene.night) * sky.strength;
		if (palette.highContrast || amount <= 0.01) {
			return;
		}
		const elevation = Math.max(0.12, sky.elevation);
		const reach = Math.min(2.4, 1 / Math.tan(elevation));
		const sx = -Math.sin(sky.azimuth) * reach;
		const sz = -Math.cos(sky.azimuth) * reach;
		const half = skylineHalf;
		const points = this.points;
		const hull: number[] = [];
		context.beginPath();
		for (const tower of this.city.towers) {
			if (!tower.active || tower.day.future) {
				continue;
			}
			const h = this.standing(tower, scene);
			if (h <= 0.02) {
				continue;
			}
			if (!this.box(tower.x - half, tower.x + half, tower.z - half, tower.z + half, 0, 0)) {
				continue;
			}
			const p = this.projector;
			let behind = false;
			for (let i = 0; i < 4; i++) {
				const x = (i === 0 || i === 3 ? tower.x - half : tower.x + half) + sx * h;
				const z = (i < 2 ? tower.z - half : tower.z + half) + sz * h;
				behind = !p.project(x, 0, z) || behind;
				points[(4 + i) * 2] = p.sx;
				points[(4 + i) * 2 + 1] = p.sy;
			}
			if (behind) {
				continue;
			}
			this.hullOf(hull);
			context.moveTo(points[hull[0] * 2], points[hull[0] * 2 + 1]);
			for (let i = 1; i < hull.length; i++) {
				context.lineTo(points[hull[i] * 2], points[hull[i] * 2 + 1]);
			}
			context.closePath();
		}
		context.fillStyle = cssRgb(palette.shade, (palette.dark ? 0.42 : 0.16) * amount);
		context.fill('nonzero');
	}

	/** Adds the edges of the scratch box to the path. */
	private outlineBox(context: CanvasRenderingContext2D): void {
		const points = this.points;
		const line = (a: number, b: number) => {
			context.moveTo(points[a * 2], points[a * 2 + 1]);
			context.lineTo(points[b * 2], points[b * 2 + 1]);
		};
		for (let i = 0; i < 4; i++) {
			line(i, (i + 1) % 4);
			line(i + 4, (i + 1) % 4 + 4);
			line(i, i + 4);
		}
	}

	private faceColors(palette: ISkylinePalette, scene: ISkylineScene, sky: ISkylineSky): SkylineRgb[][] {
		const lx = Math.cos(sky.elevation) * Math.sin(sky.azimuth);
		const ly = Math.sin(sky.elevation);
		const lz = Math.cos(sky.elevation) * Math.cos(sky.azimuth);
		// Sides in the order of visibleSides: -z, +x, +z, -x; then the roof.
		const light = [Math.max(0, -lz), Math.max(0, lx), Math.max(0, lz), Math.max(0, -lx)];
		return palette.floors.map((ink, kind) => {
			const faces: SkylineRgb[] = palette.highContrast
				? [ink, ink, ink, ink, ink]
				: [
					...light.map(l => mixRgb(palette.shade, ink, Math.min(1, (palette.dark ? 0.5 : 0.6) + 0.5 * l * sky.strength + (1 - sky.strength) * 0.1))),
					mixRgb(ink, white, (palette.dark ? 0.1 : 0.16) * ly * sky.strength),
				];
			return faces.map(face => {
				const dimmed = mixRgb(face, palette.highContrast ? palette.background : palette.ground, scene.dim[kind] * (palette.highContrast ? 1 : 0.8));
				return mixRgb(dimmed, palette.dusk, scene.night * (palette.highContrast ? 1 : 0.84));
			});
		});
	}

	private drawTowers(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette, sky: ISkylineSky): void {
		const p = this.projector;
		const towers = this.city.towers;
		const order = this.order;
		const distance = this.distance;
		for (let i = 0; i < towers.length; i++) {
			const dx = towers[i].x - p.cx;
			const dz = towers[i].z - p.cz;
			distance[i] = dx * dx + dz * dz;
		}
		order.sort((a, b) => distance[b] - distance[a]);
		const colors = this.faceColors(palette, scene, sky);
		const css = colors.map(faces => faces.map(face => cssRgb(face)));
		const spotlight = scene.spotlight && scene.spot > 0.001 ? scene.spotlight : undefined;
		const back = palette.highContrast ? palette.background : palette.ground;
		const stepBack = spotlight ? colors.map(faces => faces.map(face => cssRgb(mixRgb(face, back, scene.spot * (palette.highContrast ? 0.5 : 0.62))))) : css;
		const litTarget = palette.highContrast ? palette.focus : palette.dark ? white : palette.selection;
		const half = skylineHalf;
		const streak = this.city.year.streak;
		const streakLit = streak && streak.length > 1 ? scene.streak : 0;
		const busiest = this.city.year.busiestDay?.index;
		// Windows are chat turns, on the chat floor; without chat they are saves, on the saves floor.
		const windowFloor = this.city.hasChat ? 0 : 1;
		const ghostAlpha = scene.ghosts;
		const outline = scene.outline;
		const border = palette.border ? cssRgb(palette.border) : undefined;
		this.drawnTowers.length = 0;
		this.hullSizes.fill(0);
		if (this.tracedAccent !== palette.accent) {
			this.tracedColors.clear();
			this.tracedAccent = palette.accent;
		}
		for (const index of order) {
			const tower = towers[index];
			const x0 = tower.x - half;
			const x1 = tower.x + half;
			const z0 = tower.z - half;
			const z1 = tower.z + half;
			if (tower.day.future) {
				if (ghostAlpha > 0 && this.revealOf(tower, scene) > 0) {
					if (this.box(x0, x1, z0, z1, 0, 0.5)) {
						context.beginPath();
						this.outlineBox(context);
						context.setLineDash([2.5, 3]);
						context.strokeStyle = cssRgb(palette.ghost, palette.highContrast ? ghostAlpha : ghostAlpha * 0.9);
						context.lineWidth = 1;
						context.stroke();
						context.setLineDash([]);
						this.recordHull(index);
					}
				}
				continue;
			}
			const rise = this.riseOf(tower, scene);
			if (!tower.active || rise <= 0.001) {
				if (this.revealOf(tower, scene) > 0 && this.box(x0, x1, z0, z1, 0, 0)) {
					this.recordHull(index);
				}
				continue;
			}
			// Anything partly behind the camera would project to enormous shapes: leave it out.
			if (!this.box(x0, x1, z0, z1, 0, tower.height * Math.max(1, rise))) {
				continue;
			}
			const sides = this.visibleSides(x0, x1, z0, z1);
			const faces = !spotlight || (index >= spotlight.start && index < spotlight.start + spotlight.length) ? css : stepBack;
			const lit = streak && index >= streak.start && index < streak.start + Math.ceil(streakLit * streak.length) ? streakLit : 0;
			let y = 0;
			let topKind = 0;
			for (let kind = 0; kind < 3; kind++) {
				const h = this.floorOf(tower, kind, rise, scene);
				// A floor sinking away disappears before it is a sliver, so the roof shows the floor that is really there.
				if (h <= (tower.floors[kind] * rise > 0.08 ? 0.05 : 0.002)) {
					continue;
				}
				if (!this.box(x0, x1, z0, z1, y, y + h)) {
					y += h;
					continue;
				}
				for (const side of sides) {
					context.beginPath();
					this.sideQuad(context, side);
					context.fillStyle = lit ? cssRgb(mixRgb(colors[kind][side], litTarget, lit * (palette.highContrast ? 1 : 0.24))) : faces[kind][side];
					context.fill();
					if (border) {
						context.strokeStyle = border;
						context.lineWidth = 1;
						context.stroke();
					}
				}
				if (kind === windowFloor && scene.windows > 0 && scene.night > 0) {
					this.drawWindows(context, tower, sides, palette, scene, h);
				}
				y += h;
				topKind = kind;
			}
			if (y <= 0.002) {
				if (this.box(x0, x1, z0, z1, 0, 0)) {
					this.recordHull(index);
				}
				continue;
			}
			if (!this.box(x0, x1, z0, z1, 0, y)) {
				continue;
			}
			if (p.cy > y) {
				context.beginPath();
				this.quad(context, this.points, 4, 5, 6, 7);
				context.fillStyle = lit ? cssRgb(mixRgb(colors[topKind][4], litTarget, lit * (palette.highContrast ? 1 : 0.4))) : faces[topKind][4];
				context.fill();
				if (border) {
					context.strokeStyle = border;
					context.lineWidth = 1;
					context.stroke();
				}
			}
			this.recordHull(index);
			// The outline traces the skyline from January to December as it arrives.
			const traced = outline >= 1 ? 1 : clamp01((outline * 1.3 - tower.order) / 0.3);
			if (traced > 0) {
				const step = palette.highContrast ? 20 : Math.max(1, Math.round(traced * 20));
				let color = this.tracedColors.get(step);
				if (!color) {
					color = cssRgb(palette.accent, step / 20);
					this.tracedColors.set(step, color);
				}
				this.strokeHull(context, index, color, palette.highContrast ? 1.5 : 1.25);
			}
			// The longest streak is a selection; the cursor sits at its active end, moving as it grows.
			if (streak && streak.length > 1 && streakLit > 0 && index === streak.start + Math.max(0, Math.ceil(streakLit * streak.length) - 1)) {
				this.drawCaret(context, tower.x + half + 0.12, 0, tower.z, y + 1.4, 0.16, Math.min(1, streakLit * 3), scene, palette, streakLit >= 1);
			}
			if (index === busiest && scene.beam > 0) {
				this.drawBeam(context, tower, y, scene, palette);
			}
		}
	}

	/** One lit window per chat turn, in a grid on the faces of the chat floor that face the camera. */
	private drawWindows(context: CanvasRenderingContext2D, tower: ISkylineTower, sides: readonly number[], palette: ISkylinePalette, scene: ISkylineScene, height: number): void {
		const windows = scene.plainWindows && tower.windows ? Math.max(2, Math.round(height * 5)) : tower.windows;
		if (!windows || !sides.length) {
			return;
		}
		let lit = 0;
		if (scene.plainWindows) {
			lit = windows;
		} else {
			while (lit < windows && tower.lights[lit] <= scene.windows) {
				lit++;
			}
		}
		if (!lit) {
			return;
		}
		const points = this.points;
		const faceWidth = skylineHalf * 2;
		context.beginPath();
		const count = sides.length;
		const [c0, c1, c2, c3] = this.corners;
		for (let s = 0; s < count; s++) {
			const side = sides[s];
			const share = Math.floor(windows / count) + (s < windows % count ? 1 : 0);
			const litHere = Math.floor(lit / count) + (s < lit % count ? 1 : 0);
			if (!share || !litHere) {
				continue;
			}
			const columns = Math.max(1, Math.min(5, Math.round(Math.sqrt(share * faceWidth / Math.max(0.1, height)))));
			const rows = Math.ceil(share / columns);
			const step = coprimeStep(share);
			// Corners of the face on screen: bottom a, b and top a, b.
			const a = side;
			const b = (side + 1) % 4;
			const bax = points[a * 2], bay = points[a * 2 + 1];
			const bbx = points[b * 2], bby = points[b * 2 + 1];
			const tax = points[(a + 4) * 2], tay = points[(a + 4) * 2 + 1];
			const tbx = points[(b + 4) * 2], tby = points[(b + 4) * 2 + 1];
			const at = (u: number, v: number, out: number[]) => {
				const bx = bax + (bbx - bax) * u;
				const by = bay + (bby - bay) * u;
				const tx = tax + (tbx - tax) * u;
				const ty = tay + (tby - tay) * u;
				out[0] = bx + (tx - bx) * v;
				out[1] = by + (ty - by) * v;
			};
			for (let w = 0; w < litHere; w++) {
				const slot = (w * step + tower.day.index + s) % share;
				const column = slot % columns;
				const row = Math.floor(slot / columns);
				const u0 = (column + 0.24) / columns;
				const u1 = (column + 0.76) / columns;
				const v0 = (row + 0.22) / rows;
				const v1 = (row + 0.72) / rows;
				at(u0, v0, c0);
				at(u1, v0, c1);
				at(u1, v1, c2);
				at(u0, v1, c3);
				context.moveTo(c0[0], c0[1]);
				context.lineTo(c1[0], c1[1]);
				context.lineTo(c2[0], c2[1]);
				context.lineTo(c3[0], c3[1]);
				context.closePath();
			}
		}
		context.fillStyle = cssRgb(palette.window, palette.highContrast ? 1 : Math.min(1, scene.night * 1.2));
		context.fill();
	}

	/** The caret standing on the busiest day, blinking like the editor's. */
	private drawBeam(context: CanvasRenderingContext2D, tower: ISkylineTower, top: number, scene: ISkylineScene, palette: ISkylinePalette): void {
		this.drawCaret(context, tower.x, top, tower.z, skylineBeam(this.city) * unwrappedEase.out(clamp01(scene.beam)), 0.2, clamp01(scene.beam), scene, palette);
	}

	/** A caret standing in the city, in the editor's cursor color, blinking the way the editor's does. */
	private drawCaret(context: CanvasRenderingContext2D, x: number, y: number, z: number, height: number, thickness: number, alpha: number, scene: ISkylineScene, palette: ISkylinePalette, blinks = true): void {
		const p = this.projector;
		if (height <= 0 || !p.project(x, y, z)) {
			return;
		}
		const x0 = p.sx;
		const y0 = p.sy;
		const width = Math.max(3, p.scale(p.depth) * thickness);
		if (!p.project(x, y + height, z)) {
			return;
		}
		const blink = scene.blink && blinks ? 0.55 + 0.45 * Math.cos(scene.time * Math.PI * 2 / 1.1) : 1;
		context.beginPath();
		context.moveTo(x0 - width / 2, y0);
		context.lineTo(p.sx - width / 2, p.sy);
		context.lineTo(p.sx + width / 2, p.sy);
		context.lineTo(x0 + width / 2, y0);
		context.closePath();
		context.fillStyle = cssRgb(palette.cursor, palette.highContrast ? 1 : alpha * blink);
		context.fill();
	}

	/** The top of the busiest day's caret, where its sign hangs. */
	beamTop(scene: ISkylineScene): { x: number; y: number; z: number } | undefined {
		const day = this.city.year.busiestDay;
		if (!day) {
			return undefined;
		}
		const tower = this.city.towers[day.index];
		return { x: tower.x, y: this.standing(tower, scene) + skylineBeam(this.city), z: tower.z };
	}

	/**
	 * The busiest hour as the sun's path: an arc over the city, a bar for every hour of the day as tall as its share of
	 * turns, and the sun at the busiest one. Drawn behind the towers, like a real sky.
	 */
	private drawSunPath(context: CanvasRenderingContext2D, width: number, height: number, scene: ISkylineScene, palette: ISkylinePalette, fonts: ISkylineFonts): void {
		const amount = clamp01(scene.sky);
		const hours = this.city.year.hours;
		const peak = this.city.year.peakHour;
		if (amount <= 0.01 || hours.length !== 24 || peak === undefined) {
			return;
		}
		const most = Math.max(1, ...hours);
		const tall = width / Math.max(1, height) < 1.05;
		const cx = width * (tall ? 0.5 : 0.665);
		const cy = height * (tall ? 0.6 : 0.86);
		const radius = Math.min(width * (tall ? 0.42 : 0.3), height * (tall ? 0.34 : 0.66));
		const angleOf = (hour: number) => Math.PI + (hour + 0.5) / 24 * Math.PI;
		const alpha = palette.highContrast ? 1 : amount;
		context.save();
		context.lineCap = 'round';
		// The path itself, dotted like a guide.
		context.beginPath();
		context.arc(cx, cy, radius, Math.PI, Math.PI * 2);
		context.setLineDash([2, 6]);
		context.strokeStyle = cssRgb(palette.muted, alpha * 0.8);
		context.lineWidth = 1.5;
		context.stroke();
		context.setLineDash([]);
		const peakInk = palette.inks[skylineDaypart(peak) === 'night' ? 1 : skylineDaypart(peak) === 'evening' ? 3 : 4];
		const bar = Math.max(2, radius * 0.013);
		// The sun climbs from midnight to the busiest hour, each hour's bar growing as it passes; then the rest of the day fills in.
		const now = peak * unwrappedEase.inOut(clamp01(scene.sun / 0.8));
		const rest = clamp01((scene.sun - 0.8) / 0.2) * (24 - peak);
		for (let hour = 0; hour < 24; hour++) {
			const share = hours[hour] / most;
			const passed = scene.sun >= 1 ? 1 : hour <= peak ? clamp01((now - hour + 1) / 1.5) : clamp01(rest - (hour - peak - 1));
			if (share <= 0 || passed <= 0) {
				continue;
			}
			const angle = angleOf(hour);
			const length = radius * 0.22 * Math.sqrt(share) * unwrappedEase.out(amount) * unwrappedEase.out(passed);
			const x0 = cx + Math.cos(angle) * (radius + 8);
			const y0 = cy + Math.sin(angle) * (radius + 8);
			context.beginPath();
			context.moveTo(x0, y0);
			context.lineTo(x0 + Math.cos(angle) * length, y0 + Math.sin(angle) * length);
			context.strokeStyle = cssRgb(hour === peak ? peakInk : palette.muted, hour === peak || palette.highContrast ? alpha : alpha * 0.6);
			context.lineWidth = hour === peak ? bar * 2 : bar;
			context.stroke();
		}
		// The sun sits on the path at the busiest hour.
		const angle = angleOf(now);
		const sun = Math.max(9, radius * 0.06) * unwrappedEase.spring(amount);
		context.beginPath();
		context.arc(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, sun, 0, Math.PI * 2);
		context.fillStyle = cssRgb(peakInk, alpha);
		context.fill();
		if (palette.border) {
			context.strokeStyle = cssRgb(palette.border);
			context.lineWidth = 1;
			context.stroke();
		}
		// Hour marks along the path, in the editor font.
		const px = Math.round(11.5 * Math.max(skylineTextScale(width, height), 0.85));
		context.font = `${px}px ${fonts.code}`;
		context.textAlign = 'center';
		context.textBaseline = 'middle';
		context.fillStyle = cssRgb(palette.lineNumber, alpha);
		for (const hour of [0, 6, 12, 18]) {
			const a = Math.PI + hour / 24 * Math.PI;
			context.fillText(localize('unwrapped.skyline.hourMark', "{0}:00", String(hour).padStart(2, '0')), cx + Math.cos(a) * (radius - 22), cy + Math.sin(a) * (radius - 22) + (hour === 0 ? -10 : 0));
		}
		context.restore();
	}

	/**
	 * Sparks of data: as each tower lands in the rise, its day's count floats up from the roof in the editor font and
	 * fades. A clicked tower sends one up too.
	 */
	private drawSparks(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette, fonts: ISkylineFonts): void {
		const rising = scene.sparks && scene.rise !== Infinity && scene.rise > 0;
		const bounce = scene.bounce;
		const clicked = bounce && scene.time - bounce.time < 1.1 ? bounce : undefined;
		if (!rising && !clicked) {
			return;
		}
		const p = this.projector;
		const life = 1.05;
		const ink = this.city.hasChat ? 0 : 1;
		context.save();
		context.textAlign = 'center';
		context.textBaseline = 'alphabetic';
		const spark = (tower: ISkylineTower, age: number, big: boolean) => {
			const count = this.city.hasChat ? tower.day.turns : tower.day.saves;
			if (!count || age < 0 || age >= life) {
				return;
			}
			const top = this.standing(tower, scene);
			if (!p.project(tower.x, top + 0.4 + age * 2.6, tower.z)) {
				return;
			}
			const size = Math.max(10, Math.min(big ? 28 : 19, p.scale(p.depth) * (big ? 1.15 : 0.72)));
			context.font = `600 ${Math.round(size)}px ${fonts.code}`;
			context.fillStyle = cssRgb(palette.inks[ink], palette.highContrast ? 1 : 1 - unwrappedEase.inOut(age / life));
			context.fillText(localize('unwrapped.skyline.spark', "+{0}", formatUnwrappedNumber(count)), p.sx, p.sy);
		};
		if (rising) {
			for (const tower of this.city.towers) {
				if (tower.active) {
					spark(tower, scene.rise - tower.order * skylineRiseSpread - riseEach * 0.55, false);
				}
			}
		}
		if (clicked) {
			spark(this.city.towers[clicked.index], scene.time - clicked.time, true);
		}
		context.restore();
	}

	/** The caret that runs along the front of the city while it rises, like the year being typed. */
	private drawWave(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette): void {
		if (scene.wave < 0 || scene.wave > 1) {
			return;
		}
		// The editor's progress bar runs along the top of the stage while the year builds.
		context.fillStyle = cssRgb(palette.accent);
		context.fillRect(0, 0, this.projector.width * scene.wave, 2);
		const p = this.projector;
		const x = scene.wave * (this.city.columns) + 0.1;
		if (!p.project(x, 0, 7.7)) {
			return;
		}
		const x0 = p.sx;
		const y0 = p.sy;
		const width = Math.max(3, p.scale(p.depth) * 0.22);
		if (!p.project(x, this.city.maxHeight * 0.6, 7.7)) {
			return;
		}
		context.beginPath();
		context.moveTo(x0 - width / 2, y0);
		context.lineTo(p.sx - width / 2, p.sy);
		context.lineTo(p.sx + width / 2, p.sy);
		context.lineTo(x0 + width / 2, y0);
		context.closePath();
		context.fillStyle = cssRgb(palette.cursor);
		context.fill();
	}

	/** The convex hull of the eight scratch points, as point indices. */
	private hullOf(out: number[]): void {
		const points = this.points;
		out.length = 0;
		const ids = this.ids;
		for (let i = 0; i < 8; i++) {
			ids[i] = i;
		}
		// Insertion sort by x, then y: eight points.
		for (let i = 1; i < 8; i++) {
			const id = ids[i];
			let j = i - 1;
			while (j >= 0 && (points[ids[j] * 2] > points[id * 2] || (points[ids[j] * 2] === points[id * 2] && points[ids[j] * 2 + 1] > points[id * 2 + 1]))) {
				ids[j + 1] = ids[j];
				j--;
			}
			ids[j + 1] = id;
		}
		const cross = (o: number, a: number, b: number) => (points[a * 2] - points[o * 2]) * (points[b * 2 + 1] - points[o * 2 + 1]) - (points[a * 2 + 1] - points[o * 2 + 1]) * (points[b * 2] - points[o * 2]);
		const lower = this.lower;
		lower.length = 0;
		for (const id of ids) {
			while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], id) <= 0) {
				lower.pop();
			}
			lower.push(id);
		}
		const upper = this.upper;
		upper.length = 0;
		for (let i = ids.length - 1; i >= 0; i--) {
			const id = ids[i];
			while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], id) <= 0) {
				upper.pop();
			}
			upper.push(id);
		}
		lower.pop();
		upper.pop();
		for (const id of lower) {
			out.push(id);
		}
		for (const id of upper) {
			out.push(id);
		}
	}

	private recordHull(index: number): void {
		const points = this.points;
		const hull = this.hullScratch;
		this.hullOf(hull);
		const base = index * 16;
		const size = Math.min(8, hull.length);
		for (let i = 0; i < size; i++) {
			this.hulls[base + i * 2] = points[hull[i] * 2];
			this.hulls[base + i * 2 + 1] = points[hull[i] * 2 + 1];
		}
		this.hullSizes[index] = size;
		this.drawnTowers.push(index);
	}

	/** The highest point on screen of any tower between two x positions, so signs can sit in the sky above them. */
	skylineTop(x0: number, x1: number): number {
		let top = Infinity;
		for (const index of this.drawnTowers) {
			const size = this.hullSizes[index];
			if (size < 3 || !this.city.towers[index].active) {
				continue;
			}
			const base = index * 16;
			let minX = Infinity, maxX = -Infinity, minY = Infinity;
			for (let i = 0; i < size; i++) {
				const x = this.hulls[base + i * 2];
				minX = Math.min(minX, x);
				maxX = Math.max(maxX, x);
				minY = Math.min(minY, this.hulls[base + i * 2 + 1]);
			}
			if (maxX >= x0 && minX <= x1) {
				top = Math.min(top, minY);
			}
		}
		return top;
	}

	private hullPath(context: CanvasRenderingContext2D, index: number): boolean {
		const size = this.hullSizes[index];
		if (size < 3) {
			return false;
		}
		const base = index * 16;
		context.moveTo(this.hulls[base], this.hulls[base + 1]);
		for (let i = 1; i < size; i++) {
			context.lineTo(this.hulls[base + i * 2], this.hulls[base + i * 2 + 1]);
		}
		context.closePath();
		return true;
	}

	private strokeHull(context: CanvasRenderingContext2D, index: number, color: string, width: number): void {
		context.beginPath();
		if (this.hullPath(context, index)) {
			context.strokeStyle = color;
			context.lineWidth = width;
			context.lineJoin = 'round';
			context.stroke();
		}
	}

	/** The day under a point on screen, nearest first, or undefined. */
	hitTest(x: number, y: number): number | undefined {
		for (let i = this.drawnTowers.length - 1; i >= 0; i--) {
			const index = this.drawnTowers[i];
			const size = this.hullSizes[index];
			if (size < 3) {
				continue;
			}
			const base = index * 16;
			let inside = false;
			for (let a = 0, b = size - 1; a < size; b = a++) {
				const ax = this.hulls[base + a * 2], ay = this.hulls[base + a * 2 + 1];
				const bx = this.hulls[base + b * 2], by = this.hulls[base + b * 2 + 1];
				if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) {
					inside = !inside;
				}
			}
			if (inside) {
				return index;
			}
		}
		return undefined;
	}

	private haloText(context: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, halo: string, size: number): void {
		context.lineJoin = 'round';
		context.strokeStyle = halo;
		context.lineWidth = Math.max(3, Math.min(8, size * 0.22));
		context.strokeText(text, x, y);
		context.fillStyle = fill;
		context.fillText(text, x, y);
	}

	private haloAt(sky: ISkylineSky, palette: ISkylinePalette, y: number, height: number, alpha = 0.9): string {
		return palette.highContrast ? cssRgb(palette.background) : cssRgb(mixRgb(sky.top, sky.bottom, y / Math.max(1, height)), alpha);
	}

	/** Month names along the front edge in the editor font, weekdays down the side like line numbers. */
	private drawLabels(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette, fonts: ISkylineFonts, width: number, height: number, sky: ISkylineSky): void {
		if (scene.labels <= 0) {
			return;
		}
		const p = this.projector;
		const scale = skylineTextScale(width, height);
		const px = Math.round(12 * Math.max(scale, 0.85));
		context.font = `${px}px ${fonts.code}`;
		context.textBaseline = 'middle';
		const color = cssRgb(mixRgb(palette.lineNumber, palette.foreground, scene.night * 0.25), palette.highContrast ? 1 : scene.labels);
		const halo = this.haloAt(sky, palette, height * 0.8, height, 0.75 * scene.labels);
		context.textAlign = 'left';
		const placed: number[] = [];
		const free = (x: number, y: number, w: number) => {
			for (let i = 0; i < placed.length; i += 4) {
				if (x < placed[i] + placed[i + 2] + 6 && x + w + 6 > placed[i] && Math.abs(y - placed[i + 1]) < px * 1.2) {
					return false;
				}
			}
			return true;
		};
		// Labels go on the edges nearest the camera, so they never sit behind the towers.
		const monthZ = p.cz > 3.5 ? 7.55 : -0.55;
		const weekdayX = p.cx < this.city.columns * 0.62 ? -0.3 : this.city.columns + 0.3;
		for (const month of this.city.months) {
			if (p.project(month.column + 0.12, 0, monthZ) && p.sx > -40 && p.sx < width + 40 && p.sy > 0 && p.sy < height) {
				const w = context.measureText(month.label).width;
				if (p.sx >= 2 && p.sx + w <= width - 2 && free(p.sx, p.sy, w)) {
					placed.push(p.sx, p.sy, w, 0);
					this.haloText(context, month.label, p.sx, p.sy, color, halo, px);
				}
			}
		}
		// Weekdays like line numbers; when the rows crowd together, every other one, like the graph on GitHub.
		p.project(weekdayX, 0, 0.5);
		const fx = p.sx, fy = p.sy;
		p.project(weekdayX, 0, 6.5);
		// Right aligned against the city when it lies to the label's right on screen, like line numbers in a gutter.
		p.project(this.city.columns / 2, 0, 3.5);
		const cityX = p.sx;
		p.project(weekdayX, 0, 3.5);
		context.textAlign = cityX >= p.sx ? 'right' : 'left';
		p.project(weekdayX, 0, 6.5);
		const spacing = Math.hypot(p.sx - fx, p.sy - fy) / 6;
		const every = spacing >= px * 1.1 ? 1 : spacing >= px * 0.55 ? 2 : 0;
		if (every) {
			this.city.weekdays.forEach((label, row) => {
				if (row % every === every - 1 && p.project(weekdayX, 0, row + 0.5) && p.sy > 0 && p.sy < height) {
					const w = context.measureText(label).width;
					const left = context.textAlign === 'right' ? p.sx - w : p.sx;
					if (left < 2 || left + w > width - 2 || !free(left, p.sy, w)) {
						return;
					}
					placed.push(left, p.sy, w, 0);
					this.haloText(context, label, p.sx, p.sy, color, halo, px);
				}
			});
		}
		context.textAlign = 'left';
		context.textBaseline = 'alphabetic';
	}

	/** Outlines for the hovered and focused days, drawn over everything so they are never lost behind a tower. */
	private drawMarks(context: CanvasRenderingContext2D, scene: ISkylineScene, palette: ISkylinePalette): void {
		if (scene.hover !== undefined && scene.hover !== scene.focus) {
			this.strokeHull(context, scene.hover, cssRgb(palette.foreground, 0.9), 1.5);
		}
		if (scene.focus !== undefined) {
			this.strokeHull(context, scene.focus, cssRgb(palette.focus), 2);
		}
	}

	/** Where a tower's top lands on screen, or undefined when it is behind the camera. */
	screenOf(point: { x: number; y: number; z: number }): { x: number; y: number; depth: number } | undefined {
		const p = this.projector;
		return p.project(point.x, point.y, point.z) ? { x: p.sx, y: p.sy, depth: p.depth } : undefined;
	}

	/** Draws a laid-out sign with its top-left corner at x, y. */
	drawSign(context: CanvasRenderingContext2D, layout: ISkylineSignLayout, x: number, y: number, palette: ISkylinePalette, sky: ISkylineSky, height: number, alpha: number, caret: boolean, rows = Infinity, cursors = 0): void {
		if (alpha <= 0) {
			return;
		}
		context.save();
		context.globalAlpha = palette.highContrast ? 1 : alpha;
		context.textBaseline = 'top';
		context.textAlign = 'left';
		const inkOf = (color: ITextRun['color']) => {
			switch (color) {
				case 'fg': return cssRgb(palette.foreground);
				case 'muted': return cssRgb(palette.muted);
				case 'accent': return cssRgb(palette.accent);
				default: return cssRgb(color === -2 ? palette.inks[2] : color === -3 ? palette.inks[5] : color < 0 ? palette.foreground : palette.inks[color] ?? palette.foreground);
			}
		};
		for (const run of layout.runs) {
			if (run.hidden) {
				continue;
			}
			// Rows type in one at a time, each value ending in a caret of its own ink, like a cursor per line.
			let text = run.text;
			let typing = false;
			if (run.bar) {
				const grown = run.row !== undefined && rows !== Infinity ? clamp01((rows - run.row) / 1.6) : 1;
				if (grown > 0) {
					context.fillStyle = cssRgb(palette.syntax[run.bar.syntax] ?? palette.accent);
					context.fillRect(x + run.x, y + run.y, run.bar.width * unwrappedEase.out(grown), run.bar.height);
					if (palette.border) {
						context.strokeStyle = cssRgb(palette.border);
						context.lineWidth = 1;
						context.strokeRect(x + run.x, y + run.y, run.bar.width * unwrappedEase.out(grown), run.bar.height);
					}
				}
				continue;
			}
			if (run.row !== undefined && rows !== Infinity) {
				const shown = rows - run.row;
				if (shown <= 0) {
					continue;
				}
				if (shown < 1) {
					if (run.font === layout.runs.find(other => other.row === run.row)?.font) {
						text = run.text.slice(0, Math.max(1, Math.round(run.text.length * shown)));
						typing = true;
					} else {
						continue;
					}
				}
			}
			context.font = run.font;
			context.letterSpacing = `${run.spacing ?? 0}px`;
			const halo = this.haloAt(sky, palette, y + run.y, height);
			if (run.swatch !== undefined) {
				const s = run.size * 0.62;
				context.fillStyle = inkOf(run.swatch);
				context.fillRect(x, y + run.y + run.size * 0.2, s, s);
				if (palette.border) {
					context.strokeStyle = cssRgb(palette.border);
					context.lineWidth = 1;
					context.strokeRect(x, y + run.y + run.size * 0.2, s, s);
				}
			}
			if (text) {
				this.haloText(context, text, x + run.x, y + run.y, inkOf(run.color), halo, run.size);
			}
			// A caret at the end of a value that is typing, or resting there afterward like one of many cursors.
			const resting = !typing && cursors > 0 && run.row !== undefined && run.font === layout.runs.find(other => other.row === run.row)?.font;
			if (typing || resting) {
				context.save();
				context.globalAlpha *= typing ? 1 : cursors;
				context.fillStyle = inkOf(run.color === 'muted' || run.color === 'fg' || run.color === 'accent' ? -1 : run.color);
				context.fillRect(x + run.x + context.measureText(text).width + 2, y + run.y + run.size * 0.04, Math.max(2, run.size * 0.09), run.size * 1.05);
				context.restore();
			}
		}
		context.letterSpacing = '0px';
		if (caret && layout.titleEnd) {
			const end = layout.titleEnd;
			context.fillStyle = cssRgb(palette.cursor);
			context.fillRect(x + end.x + 3, y + end.y + end.size * 0.06, Math.max(2, end.size * 0.07), end.size * 1.02);
		}
		context.restore();
	}

	/** Draws a pole from a point in the city up to a sign. */
	drawPole(context: CanvasRenderingContext2D, fromX: number, fromY: number, toX: number, toY: number, palette: ISkylinePalette, alpha: number): void {
		context.save();
		context.globalAlpha = palette.highContrast ? 1 : alpha;
		context.beginPath();
		context.moveTo(fromX, fromY);
		context.lineTo(toX, toY);
		context.strokeStyle = cssRgb(palette.highContrast ? palette.foreground : palette.muted);
		context.lineWidth = 1;
		context.stroke();
		context.beginPath();
		context.arc(fromX, fromY, 2.5, 0, Math.PI * 2);
		context.fillStyle = cssRgb(palette.highContrast ? palette.foreground : palette.muted);
		context.fill();
		context.restore();
	}
}
