/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { IUnwrappedFinaleStat } from '../unwrappedStory.js';
import { formatUnwrappedNumber, formatUnwrappedRankingCount, IUnwrappedChapter } from '../unwrappedPresentation.js';
import { IUnwrappedYear } from './unwrappedCelebration.js';
import { ISkylinePose, ISkylineRow, ISkylineRun, ISkylineSign, skylineBeam, SkylineCity, SkylineProjector, skylineHalf } from './unwrappedSkylineScene.js';

export type SkylineStopId = 'grid' | 'rise' | 'busiest' | 'streak' | 'hour' | 'quiet' | 'saves' | 'commits' | 'languages' | 'github' | 'verdict' | 'finale' | 'overview';

/** Where the scene settles at a stop. */
export interface ISkylineTargets {
	readonly dim: readonly [number, number, number];
	readonly streak: number;
	readonly quiet: number;
	readonly beam: number;
	/** How far the rest of the city steps back from the stop's {@link ISkylineStop.run}. */
	readonly spot: number;
	readonly night: number;
	readonly outline: number;
	readonly sky: number;
	readonly labels: number;
	readonly ghosts: number;
	/** Sinks every floor but the quiet stretch's own. */
	readonly solo: number;
	/** Raises the saves or commits bands to full floors. */
	readonly full: readonly [number, number, number];
}

const neutral: ISkylineTargets = { dim: [0, 0, 0], streak: 0, quiet: 0, beam: 0, spot: 0, night: 0, outline: 0, sky: 0, labels: 1, ghosts: 1, solo: 0, full: [0, 0, 0] };

/** One stop of the flyover. */
export interface ISkylineStop {
	readonly id: SkylineStopId;
	/** A short name, for the transport and announcements. */
	readonly label: string;
	/** What screen readers hear on arrival. */
	readonly announce: string;
	/** Seconds the tour stays here, the flight in included. */
	readonly duration: number;
	/** Seconds the flight in takes. */
	readonly flight: number;
	/** How far the camera climbs in the middle of the flight in. */
	readonly hop: number;
	/** Radians per second the camera turns while it stays. */
	readonly drift: number;
	readonly targets: ISkylineTargets;
	readonly signs: readonly ISkylineSign[];
	/** A day the stop is about, where Shift+Arrow keys start walking. */
	readonly day?: number;
	/** The days the stop is about; the rest of the city steps back. */
	readonly run?: ISkylineRun;
	/** The camera, for a stage size. */
	pose(width: number, height: number): ISkylinePose;
}

/** A box in the city, in world units. */
interface IBox {
	readonly x0: number;
	readonly x1: number;
	readonly y0: number;
	readonly y1: number;
	readonly z0: number;
	readonly z1: number;
}

/** A rectangle of the screen, as fractions of the width and height. */
interface IRect {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/** Moves and scales a camera until a box in the city fills a rectangle of the screen. */
export function fitSkylinePose(base: { x: number; y: number; z: number; yaw: number; pitch: number }, box: IBox, rect: IRect, width: number, height: number): ISkylinePose {
	const projector = new SkylineProjector();
	let pose: ISkylinePose = { ...base, distance: 80, ax: (rect.left + rect.right) / 2, ay: (rect.top + rect.bottom) / 2 };
	for (let i = 0; i < 7; i++) {
		projector.set(pose, width, height);
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const x of [box.x0, box.x1]) {
			for (const y of [box.y0, box.y1]) {
				for (const z of [box.z0, box.z1]) {
					projector.project(x, y, z);
					minX = Math.min(minX, projector.sx);
					maxX = Math.max(maxX, projector.sx);
					minY = Math.min(minY, projector.sy);
					maxY = Math.max(maxY, projector.sy);
				}
			}
		}
		const targetWidth = (rect.right - rect.left) * width;
		const targetHeight = (rect.bottom - rect.top) * height;
		const ratio = Math.max((maxX - minX) / targetWidth, (maxY - minY) / targetHeight);
		const shiftX = ((rect.left + rect.right) / 2 * width - (minX + maxX) / 2) / width;
		const shiftY = ((rect.top + rect.bottom) / 2 * height - (minY + maxY) / 2) / height;
		pose = { ...pose, distance: Math.max(6, Math.min(400, pose.distance * ratio)), ax: pose.ax + shiftX, ay: pose.ay + shiftY };
	}
	return pose;
}

function shortDate(date: number): string {
	return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function longDate(date: number): string {
	return new Date(date).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

/** "82 chat turns", "1 save", "no commits": a day's counts as words. */
export function skylineCount(kind: 0 | 1 | 2, count: number): string {
	const n = formatUnwrappedNumber(count);
	switch (kind) {
		case 0: return count === 1 ? localize('unwrapped.skyline.turn', "1 chat turn") : localize('unwrapped.skyline.turns', "{0} chat turns", n);
		case 1: return count === 1 ? localize('unwrapped.skyline.save', "1 save") : localize('unwrapped.skyline.saves', "{0} saves", n);
		default: return count === 1 ? localize('unwrapped.skyline.commit', "1 commit") : localize('unwrapped.skyline.commits', "{0} commits", n);
	}
}

function announceOf(title: string | undefined, value: string | undefined, caption: string | undefined): string {
	return localize('unwrapped.skyline.announce', "{0} {1} {2}", title ?? '', value ?? '', caption ?? '').trim();
}

function chapterSign(id: string, chapter: IUnwrappedChapter, ink: number, extra: Partial<ISkylineSign> = {}): ISkylineSign {
	return { id, eyebrow: chapter.label, title: chapter.title, value: chapter.value, amount: chapter.amount, format: chapter.format, ink, caption: chapter.caption, ...extra };
}

/** The stage's shape decides the layout: the city on the right with words at the bottom left when wide, the city on top with words below when tall. */
export function skylineIsTall(width: number, height: number): boolean {
	return width / Math.max(1, height) < 1.05;
}

/** Builds the flyover from the year, skipping what the year doesn't have. */
export function buildSkylineStops(year: IUnwrappedYear, city: SkylineCity): ISkylineStop[] {
	const stops: ISkylineStop[] = [];
	const columns = city.columns;
	const whole: IBox = { x0: -1.7, x1: columns + 0.5, y0: -0.8, y1: city.skyline, z0: -0.5, z1: 8.1 };
	const tallest: IBox = { ...whole, y1: city.maxHeight };
	const center = city.center;
	// Most stops: the city leads, filling the right of the stage with open sky above it; the words sit at the bottom left.
	const stage: IRect = { left: 0.3, top: 0.04, right: 1.0, bottom: 0.98 };
	const stageTall: IRect = { left: -0.02, top: 0.06, right: 1.02, bottom: 0.56 };
	const wideCity = (yaw: number, pitch: number, wide: IRect, tall: IRect, box: IBox = whole) => (width: number, height: number) =>
		fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw, pitch }, box, skylineIsTall(width, height) ? tall : wide, width, height);
	const around = (index: number, reach: number, top: number): IBox => {
		const tower = city.towers[index];
		return { x0: tower.x - reach, x1: tower.x + reach, y0: 0, y1: top, z0: -0.5, z1: 7.5 };
	};
	const focusOn = (index: number, yaw: number, pitch: number, box: IBox, wide: IRect, tall: IRect) => (width: number, height: number) => {
		const tower = city.towers[index];
		return fitSkylinePose({ x: tower.x, y: 0, z: tower.z, yaw, pitch }, box, skylineIsTall(width, height) ? tall : wide, width, height);
	};
	const n = formatUnwrappedNumber;
	const hasChat = city.hasChat;

	// The flat graph, drawing in.
	const gridSign: ISkylineSign = {
		id: 'grid', size: 'large',
		eyebrow: localize('unwrapped.skyline.grid.eyebrow', "Your {0}", year.year),
		title: localize('unwrapped.skyline.grid.title', "Every square is a day."),
		caption: localize('unwrapped.skyline.grid.caption', "Let's see what you built."),
	};
	stops.push({
		id: 'grid', label: localize('unwrapped.skyline.stop.grid', "Every square is a day"), announce: announceOf(gridSign.title, undefined, gridSign.caption),
		duration: 1.75, flight: 0.01, hop: 0, drift: 0, signs: [gridSign], targets: { ...neutral },
		pose: (width, height) => skylineIsTall(width, height)
			? fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw: -Math.PI / 2, pitch: 1.5 }, { ...whole, y0: 0, y1: 0 }, { left: 0.08, top: 0.06, right: 0.92, bottom: 0.6 }, width, height)
			: fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw: 0, pitch: 1.08 }, { ...whole, y0: 0, y1: 0 }, { left: 0.01, top: 0.08, right: 0.99, bottom: 0.72 }, width, height),
	});

	// The rise, then the year in one number.
	const yearChapter = year.chapter('year') ?? year.chapter('editor');
	const yearSign: ISkylineSign | undefined = yearChapter ? chapterSign('year', yearChapter, hasChat ? 0 : 1, { size: 'large' }) : undefined;
	stops.push({
		id: 'rise', label: yearChapter?.title ?? localize('unwrapped.skyline.stop.rise', "Your year rises"), announce: yearChapter ? announceOf(yearChapter.title, yearChapter.value, yearChapter.caption) : '',
		duration: 9.2, flight: 1.5, hop: 0, drift: 0.035, signs: yearSign ? [yearSign] : [], targets: { ...neutral },
		pose: wideCity(1.0, 0.42, stage, stageTall),
	});

	// The busiest day, with a caret standing on its tower.
	const busiest = year.busiestDay;
	if (busiest) {
		const tower = city.towers[busiest.index];
		const beam = skylineBeam(city);
		const rows: ISkylineRow[] = [];
		if (hasChat && busiest.saves) {
			rows.push({ value: n(busiest.saves), label: localize('unwrapped.skyline.rowSaves', "saves"), ink: 1, swatch: true });
		}
		if (busiest.commits) {
			rows.push({ value: n(busiest.commits), label: localize('unwrapped.skyline.rowCommits', "commits"), ink: 2, swatch: true });
		}
		const value = n(hasChat ? busiest.turns : busiest.saves);
		const caption = hasChat ? localize('unwrapped.skyline.busiest.caption', "chat turns on your busiest day") : localize('unwrapped.skyline.busiest.captionSaves', "saves on your busiest day");
		const sign: ISkylineSign = {
			id: 'busiest', anchor: { x: tower.x, y: tower.height + beam, z: tower.z },
			eyebrow: localize('unwrapped.skyline.busiest.eyebrow', "Your busiest day"), title: longDate(busiest.date), value, amount: hasChat ? busiest.turns : busiest.saves, ink: hasChat ? 0 : 1, caption, rows,
		};
		stops.push({
			id: 'busiest', label: localize('unwrapped.skyline.stop.busiest', "Your busiest day"), announce: announceOf(sign.title, value, caption), day: busiest.index, run: { start: busiest.index, length: 1 },
			duration: 4.8, flight: 1.6, hop: 0.22, drift: 0.045, signs: [sign], targets: { ...neutral, beam: 1, spot: 1, labels: 0.7 },
			pose: focusOn(busiest.index, 0.34, 0.42, around(busiest.index, 12, city.skyline + beam), { left: 0.28, top: 0.05, right: 1.0, bottom: 0.99 }, { left: 0.02, top: 0.05, right: 0.98, bottom: 0.62 }),
		});
	}

	// The longest streak, selected like a run of lines.
	const streak = year.streak;
	if (streak && streak.length > 1) {
		const first = city.towers[streak.start];
		const last = city.towers[streak.start + streak.length - 1];
		const highest = Math.max(...city.towers.slice(streak.start, streak.start + streak.length).map(tower => tower.height));
		const middle = city.towers[streak.start + Math.floor(streak.length / 2)];
		const value = n(streak.length);
		const caption = localize('unwrapped.skyline.streak.caption', "days in a row, {0} to {1}", shortDate(first.day.date), shortDate(last.day.date));
		const sign: ISkylineSign = {
			id: 'streak', anchor: { x: last.x, y: last.height + 0.6, z: last.z },
			eyebrow: localize('unwrapped.skyline.streak.eyebrow', "Your longest streak"), title: localize('unwrapped.skyline.streak.title', "On a roll."), value, amount: streak.length, ink: 0, caption,
		};
		stops.push({
			id: 'streak', label: localize('unwrapped.skyline.stop.streak', "Your longest streak"), announce: announceOf(sign.title, value, caption), day: last.day.index, run: streak,
			duration: 4.8, flight: 1.6, hop: 0.25, drift: -0.04, signs: [sign], targets: { ...neutral, streak: 1, spot: 0.8, labels: 0.7 },
			pose: focusOn(middle.day.index, 0.52, 0.46, { x0: first.x - 9, x1: last.x + 9, y0: 0, y1: highest + 1, z0: -0.5, z1: 7.5 }, { left: 0.28, top: 0.16, right: 1.0, bottom: 0.99 }, { left: 0.02, top: 0.08, right: 0.98, bottom: 0.62 }),
		});
	}

	// The busiest hour: the sky turns to it and the light moves.
	const rhythm = year.chapter('rhythm') ?? year.chapter('editorRhythm');
	if (rhythm && year.peakHour !== undefined) {
		const sign = chapterSign('hour', rhythm, 3, { size: 'large' });
		stops.push({
			id: 'hour', label: rhythm.title, announce: announceOf(rhythm.title, rhythm.value, rhythm.caption),
			duration: 4.8, flight: 1.7, hop: 0.12, drift: 0.05, signs: [sign], targets: { ...neutral, sky: 1, labels: 0.5 },
			pose: wideCity(0.66, 0.22, { left: 0.3, top: 0.34, right: 1.02, bottom: 1 }, { left: -0.04, top: 0.24, right: 1.04, bottom: 0.6 }),
		});
	}

	// The quiet stretch, said kindly.
	const quiet = city.quiet;
	if (quiet) {
		const first = city.towers[quiet.start];
		const last = city.towers[quiet.start + quiet.length - 1];
		const middle = city.towers[quiet.start + Math.floor(quiet.length / 2)];
		const value = n(quiet.length);
		const caption = hasChat
			? localize('unwrapped.skyline.quiet.caption', "days in a row without a chat turn, {0} to {1}. Rest counts too.", shortDate(first.day.date), shortDate(last.day.date))
			: localize('unwrapped.skyline.quiet.captionSaves', "days in a row without a save, {0} to {1}. Rest counts too.", shortDate(first.day.date), shortDate(last.day.date));
		const sign: ISkylineSign = {
			id: 'quiet', anchor: { x: middle.x, y: 0.5, z: middle.z },
			eyebrow: localize('unwrapped.skyline.quiet.eyebrow', "Your quiet stretch"), title: localize('unwrapped.skyline.quiet.title', "A breather."), value, ink: -1, caption,
		};
		stops.push({
			id: 'quiet', label: localize('unwrapped.skyline.stop.quiet', "Your quiet stretch"), announce: announceOf(sign.title, value, caption), day: middle.day.index,
			duration: 4.4, flight: 1.5, hop: 0.2, drift: 0.04, signs: [sign], targets: { ...neutral, quiet: 1, solo: 1, labels: 0.8 },
			pose: focusOn(middle.day.index, 0.2, 1.0, { x0: first.x - 8, x1: last.x + 8, y0: 0, y1: 2, z0: -0.5, z1: 7.5 }, { left: 0.3, top: 0.1, right: 1.0, bottom: 0.96 }, { left: 0.02, top: 0.08, right: 0.98, bottom: 0.6 }),
		});
	}

	// Saves: the purple floors stay lit.
	const editor = year.chapter('editor');
	if (editor && hasChat) {
		const sign = chapterSign('saves', editor, 1, { size: 'large' });
		stops.push({
			id: 'saves', label: editor.title, announce: announceOf(editor.title, editor.value, editor.caption),
			duration: 4.4, flight: 1.5, hop: 0.15, drift: -0.045, signs: [sign], targets: { ...neutral, dim: [1, 0, 1], full: [0, 1, 0], labels: 0.6 },
			pose: wideCity(1.22, 0.5, stage, stageTall, tallest),
		});
	}

	// Commits: the green floors stay lit, with lines added and removed in diff colors.
	const commits = year.chapter('commits');
	if (commits) {
		const [added, removed] = commits.split ?? [];
		const rows: ISkylineRow[] = [];
		if (added) {
			rows.push({ value: localize('unwrapped.skyline.added', "+{0}", added.value), label: added.label, ink: -2 });
		}
		if (removed) {
			rows.push({ value: localize('unwrapped.skyline.removed', "-{0}", removed.value), label: removed.label, ink: -3 });
		}
		const sign = chapterSign('commits', commits, 2, { size: 'large', rows });
		stops.push({
			id: 'commits', label: commits.title, announce: announceOf(commits.title, commits.value, commits.caption),
			duration: 4.6, flight: 1.5, hop: 0.15, drift: 0.045, signs: [sign], targets: { ...neutral, dim: [1, 1, 0], full: [0, 0, 1], labels: 0.6 },
			pose: wideCity(0.5, 0.9, stage, stageTall, tallest),
		});
	}

	// Languages: the ranking, like a list in the editor.
	const languages = year.chapter('languages');
	if (languages) {
		const ranking = (languages.ranking ?? []).slice(0, 5);
		const most = Math.max(1, ...ranking.map(item => item.count));
		// Each language gets a bar in one of the theme's syntax colors, as long as its share of the leader.
		const rows = ranking.map((item, index): ISkylineRow => ({ value: formatUnwrappedRankingCount(languages, item.count), label: item.name, ink: index === 0 ? 4 : -1, bar: { share: item.count / most, syntax: index } }));
		const sign = chapterSign('languages', languages, 4, { size: 'large', rows });
		stops.push({
			id: 'languages', label: languages.title, announce: announceOf(languages.title, languages.value, languages.caption),
			duration: 4.6, flight: 1.5, hop: 0.15, drift: -0.04, signs: [sign], targets: { ...neutral, labels: 0.6 },
			pose: wideCity(0.3, 0.74, { left: 0.3, top: 0.04, right: 1.0, bottom: 0.98 }, stageTall),
		});
	}

	// GitHub: from the end of the city, looking back over the year.
	const github = year.chapter('github');
	if (github) {
		const facts = (github.facts ?? []).filter(fact => fact.label.length <= 32).map((fact): ISkylineRow => ({ value: fact.value, label: fact.label, ink: -1 }));
		const sign = chapterSign('github', github, 0, { size: 'large', rows: facts });
		stops.push({
			id: 'github', label: github.title, announce: announceOf(github.title, github.value, github.caption),
			duration: 4.4, flight: 1.6, hop: 0.2, drift: 0.03, signs: [sign], targets: { ...neutral, labels: 0.5 },
			pose: (width, height) => fitSkylinePose({ x: columns * 0.72, y: 0, z: 3.5, yaw: 0.78, pitch: 0.2 }, { x0: columns * 0.5, x1: columns + 0.5, y0: 0, y1: city.skyline, z0: -0.5, z1: 8.1 },
				skylineIsTall(width, height) ? stageTall : { left: 0.3, top: 0.04, right: 1.02, bottom: 1.0 }, width, height),
		});
	}

	// The verdict, set over the whole city.
	const verdict = year.verdict;
	if (verdict) {
		const title = localize('unwrapped.skyline.verdict.title', "You're {0}.", verdict.title);
		const sign: ISkylineSign = {
			id: 'verdict', size: 'hero',
			eyebrow: localize('unwrapped.skyline.verdict.eyebrow', "So, who were you this year?"), title, caption: verdict.tagline,
			rows: verdict.evidence.map(item => ({ value: item.value, label: item.label, ink: -1 })),
		};
		stops.push({
			id: 'verdict', label: verdict.title, announce: announceOf(title, undefined, verdict.tagline),
			duration: 5.6, flight: 1.8, hop: 0.3, drift: 0.03, signs: [sign], targets: { ...neutral, labels: 0.4 },
			pose: wideCity(1.04, 0.2, { left: 0.3, top: 0.02, right: 1.02, bottom: 0.9 }, stageTall),
		});
	}

	// The finale: night falls and every chat turn is a lit window.
	stops.push({
		id: 'finale', label: localize('unwrapped.skyline.stop.finale', "Happy coding!"),
		announce: !city.totals.windows
			? localize('unwrapped.skyline.finale.announcePlain', "Night falls on your {0}.", year.year)
			: hasChat
				? localize('unwrapped.skyline.finale.announce', "Night falls on your {0}. {1} lit windows, one for every chat turn.", year.year, n(city.totals.windows))
				: localize('unwrapped.skyline.finale.announceSaves', "Night falls on your {0}. {1} lit windows, one for every save.", year.year, n(city.totals.windows)),
		duration: Infinity, flight: 2.4, hop: 0.18, drift: 0, signs: [skylineFinaleSign(year, city)], targets: { ...neutral, night: 1, outline: 1, labels: 0.45, ghosts: 0.7 },
		pose: (width, height) => skylineIsTall(width, height)
			? fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw: 0.95, pitch: 0.2 }, whole, { left: -0.02, top: 0.04, right: 1.02, bottom: 0.46 }, width, height)
			: fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw: 0.98, pitch: 0.15 }, whole, { left: 0.27, top: 0.02, right: 1.03, bottom: 0.94 }, width, height),
	});
	return stops;
}

/** The ink a finale total is set in: the floor color for what the floors count, gold for the top language. */
function finaleInk(stat: IUnwrappedFinaleStat): number {
	switch (stat.icon.id) {
		case Codicon.commentDiscussion.id: return 0;
		case Codicon.save.id: return 1;
		case Codicon.gitCommit.id: return 2;
		case Codicon.flame.id: return 3;
		case Codicon.fileCode.id: return 4;
		default: return -1;
	}
}

/** The finale's sign: the totals, and the verdict. Only what is safe to share. */
export function skylineFinaleSign(year: IUnwrappedYear, city: SkylineCity): ISkylineSign {
	const verdict = year.verdict;
	const windows = !city.totals.windows ? undefined : city.hasChat
		? localize('unwrapped.skyline.finale.windows', "Every lit window is a chat turn.")
		: localize('unwrapped.skyline.finale.windowsSaves', "Every lit window is a save.");
	const you = verdict ? localize('unwrapped.skyline.finale.verdict', "You're {0}.", verdict.title) : undefined;
	return {
		id: 'finale', size: 'large',
		eyebrow: localize('unwrapped.skyline.finale.eyebrow', "{0} Unwrapped", year.year),
		title: localize('unwrapped.skyline.finale.title', "Happy coding!"),
		caption: you && windows ? localize('unwrapped.skyline.finale.caption', "{0} {1}", you, windows) : you ?? windows,
		rows: year.finale.map(stat => ({ value: stat.value, label: stat.label, ink: finaleInk(stat) })),
	};
}

/** The still for reduced motion: the whole city by day, with its legend, totals and callouts all in place. */
export function buildSkylineOverview(year: IUnwrappedYear, city: SkylineCity): ISkylineStop {
	const n = formatUnwrappedNumber;
	const center = city.center;
	const whole: IBox = { x0: -1.7, x1: city.columns + 0.5, y0: -0.8, y1: city.skyline, z0: -0.5, z1: 8.1 };
	const rows: ISkylineRow[] = [];
	if (city.hasChat) {
		rows.push({ value: n(city.totals.turns), label: localize('unwrapped.skyline.legend.turns', "chat turns"), ink: 0, swatch: true });
	}
	if (city.totals.saves) {
		rows.push({ value: n(city.totals.saves), label: localize('unwrapped.skyline.legend.saves', "saves"), ink: 1, swatch: true });
	}
	if (city.totals.commits) {
		rows.push({ value: n(city.totals.commits), label: localize('unwrapped.skyline.legend.commits', "commits"), ink: 2, swatch: true });
	}
	// The legend already has the totals the floors count.
	const legend = new Set([Codicon.commentDiscussion.id, Codicon.save.id, Codicon.gitCommit.id]);
	for (const stat of year.finale) {
		if (!legend.has(stat.icon.id)) {
			rows.push({ value: stat.value, label: stat.label, ink: finaleInk(stat) });
		}
	}
	const verdict = year.verdict;
	const signs: ISkylineSign[] = [{
		id: 'overview', size: 'large',
		eyebrow: localize('unwrapped.skyline.finale.eyebrow', "{0} Unwrapped", year.year),
		title: localize('unwrapped.skyline.overview.title', "Your year as a city."),
		caption: verdict
			? localize('unwrapped.skyline.overview.caption', "One tower for every day, built from what you did. You're {0}.", verdict.title)
			: localize('unwrapped.skyline.overview.captionPlain', "One tower for every day, built from what you did."),
		rows,
	}];
	const busiest = year.busiestDay;
	if (busiest) {
		const tower = city.towers[busiest.index];
		signs.push({
			id: 'overview-busiest', size: 'small', anchor: { x: tower.x, y: tower.height + skylineBeam(city), z: tower.z },
			eyebrow: localize('unwrapped.skyline.busiest.eyebrow', "Your busiest day"), title: shortDate(busiest.date),
			caption: city.hasChat ? skylineCount(0, busiest.turns) : skylineCount(1, busiest.saves),
		});
	}
	const streak = year.streak;
	if (streak && streak.length > 1) {
		const last = city.towers[streak.start + streak.length - 1];
		signs.push({
			id: 'overview-streak', size: 'small', anchor: { x: last.x, y: last.height + 0.4, z: last.z },
			eyebrow: localize('unwrapped.skyline.streak.eyebrow', "Your longest streak"),
			title: localize('unwrapped.skyline.overview.streak', "{0} days in a row", n(streak.length)),
		});
	}
	const quiet = city.quiet;
	if (quiet) {
		const middle = city.towers[quiet.start + Math.floor(quiet.length / 2)];
		signs.push({
			id: 'overview-quiet', size: 'small', anchor: { x: middle.x, y: 0.4, z: middle.z },
			eyebrow: localize('unwrapped.skyline.quiet.eyebrow', "Your quiet stretch"),
			title: localize('unwrapped.skyline.overview.quiet', "{0} quiet days", n(quiet.length)),
		});
	}
	return {
		id: 'overview', label: localize('unwrapped.skyline.stop.overview', "Your year as a city"),
		announce: localize('unwrapped.skyline.overview.announce', "Your {0} as a city, one tower for every day.", year.year),
		duration: Infinity, flight: 0.01, hop: 0, drift: 0, signs, targets: { ...neutral, beam: 1, streak: 1, quiet: 1, labels: 1 },
		pose: (width, height) => fitSkylinePose({ x: center.x, y: 0, z: center.z, yaw: 0.92, pitch: 0.42 }, whole,
			skylineIsTall(width, height) ? { left: -0.02, top: 0.12, right: 1.02, bottom: 0.5 } : { left: 0.34, top: 0.3, right: 1.0, bottom: 0.98 }, width, height),
	};
}

/**
 * The camera that flies low along the city while it rises, a little ahead of the wave, from January (0) to December
 * (1), turning as it goes.
 */
export function skylineTrackPose(city: SkylineCity, progress: number, width: number, height: number): ISkylinePose {
	const tall = skylineIsTall(width, height);
	const reach = tall ? 9 : 13;
	const t = progress * progress * (3 - 2 * progress);
	const x = reach - 1 + (city.columns - reach * 2 + 2) * t;
	const yaw = tall ? 0.95 - 0.2 * t : 0.7 + 0.24 * t;
	return fitSkylinePose({ x, y: 0, z: 3.5, yaw, pitch: 0.32 }, { x0: x - reach, x1: x + reach, y0: 0, y1: city.skyline * 0.9, z0: -0.5, z1: 8.1 },
		tall ? { left: 0.0, top: 0.04, right: 1.0, bottom: 0.62 } : { left: 0.22, top: 0.04, right: 1.0, bottom: 0.98 }, width, height);
}

/** The camera for flying to one day: close, with the tower a little right of center. */
export function skylineDayPose(city: SkylineCity, index: number, yaw: number, width: number, height: number): ISkylinePose {
	const tower = city.towers[index];
	const top = Math.max(1.5, tower.height);
	return fitSkylinePose({ x: tower.x, y: 0, z: tower.z, yaw, pitch: 0.86 }, { x0: tower.x - 7, x1: tower.x + 7, y0: 0, y1: top + 2, z0: tower.z - 3.5 - skylineHalf, z1: tower.z + 3.5 + skylineHalf },
		skylineIsTall(width, height) ? { left: 0.1, top: 0.4, right: 0.9, bottom: 0.95 } : { left: 0.34, top: 0.16, right: 0.9, bottom: 0.94 }, width, height);
}
