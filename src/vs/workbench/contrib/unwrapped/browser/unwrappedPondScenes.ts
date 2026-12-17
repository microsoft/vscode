/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IPondFrame, IPondScene, PondPixels, PondTone, TAU, pondBayer, pondClamp, pondEaseOut, pondHash, pondSmooth } from './unwrappedPond.js';

/**
 * The pictures for each page of Reflections. They follow the recipes people liked most: a dark field, one subject in
 * dithered pixels or a few glyphs, and the water below reflecting it. Every picture is drawn from the page's own
 * numbers, so its texture says something.
 */

/** Whether the pointer is near a point, for readouts. */
function near(x: number, y: number, px: number, py: number, radius: number): boolean {
	return Math.hypot(x - px, y - py) <= radius;
}

/** A sun on the horizon in ordered dither: a warm core, a rim, and a haze that lies along the water, as in Last light. */
function paintSun(frame: IPondFrame, x: number, radius: number, rise: number): void {
	const { pixels, horizon, u, time } = frame;
	const phase = time / 12 * TAU;
	const cy = horizon + (1 - rise) * radius;
	const top = pixels.row(cy - radius * 1.8);
	const bottom = pixels.row(horizon) - 1;
	const shimmer = 0.035 * Math.sin(phase * 2);
	for (let row = Math.max(0, top); row <= bottom; row++) {
		const y = pixels.y(row);
		const fromHorizon = (horizon - y) / u;
		for (let col = 0; col < pixels.cols; col++) {
			const d = Math.hypot(pixels.x(col) - x, y - cy) / radius;
			const threshold = pondBayer(col, row);
			if (d < 1) {
				const heat = 0.035 * Math.sin(y / u * 1.7 - phase * 3);
				if (pondClamp(1.12 - d * 0.75 + heat + shimmer) > threshold) {
					pixels.put(col, row, d < 0.72 + heat * 2 ? PondTone.warm : PondTone.rim);
				}
			} else {
				const glow = (pondClamp((1.5 - d) * 0.5) * pondSmooth(40, 0, fromHorizon) * 0.55 + pondSmooth(8, 0, fromHorizon) * 0.12) * rise;
				if (glow > threshold) {
					pixels.put(col, row, PondTone.haze);
				}
			}
		}
	}
}

/**
 * A moon in ordered dither, lit from the right by `fullness`, from new to full, as in A year of moons. The dark side
 * keeps a faint texture so a new moon still reads as a moon.
 */
function paintMoon(pixels: PondPixels, cx: number, cy: number, radius: number, fullness: number, warm: boolean, light = false): void {
	// On a light sky the moon is a daytime moon: soft grays rather than ink, so it doesn't read as a dark disc.
	const bright = light ? PondTone.mid : PondTone.bright;
	const mid = light ? PondTone.dim : PondTone.mid;
	const angle = Math.acos(1 - 2 * pondClamp(fullness));
	const lx = Math.sin(angle);
	const lz = -Math.cos(angle);
	const c0 = pixels.col(cx - radius);
	const c1 = pixels.col(cx + radius);
	const r0 = pixels.row(cy - radius);
	const r1 = pixels.row(cy + radius);
	for (let row = r0; row <= r1; row++) {
		for (let col = c0; col <= c1; col++) {
			const nx = (pixels.x(col) - cx) / radius;
			const ny = (pixels.y(row) - cy) / radius;
			const rr = nx * nx + ny * ny;
			if (rr > 1) {
				continue;
			}
			const z = Math.sqrt(1 - rr);
			const lit = (nx * lx + z * lz) * (0.62 + 0.38 * z);
			const threshold = pondBayer(col, row);
			if (lit > threshold * 0.92) {
				pixels.put(col, row, lit > 0.62 ? (warm ? PondTone.warm : bright) : lit > 0.36 ? (warm ? PondTone.rim : mid) : PondTone.dim);
			} else if (threshold < 0.2 || (rr > 0.86 && threshold < 0.5)) {
				pixels.put(col, row, PondTone.faint);
			}
		}
	}
}

/** A full moon with a few darker seas and a faint halo, as in Cold moon. */
function paintFullMoon(frame: IPondFrame, cx: number, cy: number, radius: number, appear: number): void {
	const { pixels } = frame;
	const light = frame.palette.light;
	const reach = radius * 1.7;
	const c0 = pixels.col(cx - reach);
	const c1 = pixels.col(cx + reach);
	const r0 = pixels.row(cy - reach);
	const r1 = pixels.row(cy + reach);
	for (let row = r0; row <= r1; row++) {
		for (let col = c0; col <= c1; col++) {
			const nx = (pixels.x(col) - cx) / radius;
			const ny = (pixels.y(row) - cy) / radius;
			const d = Math.hypot(nx, ny);
			const threshold = pondBayer(col, row);
			if (d <= 1) {
				const seas = 0.22 * (Math.sin(nx * 4.1 + 1.3) * Math.sin(ny * 3.7 - 0.4) + 0.6 * Math.sin(nx * 7.3 - ny * 5.1));
				const level = (1.05 - Math.pow(d, 5) * 0.45 - Math.max(0, seas)) * appear;
				if (level > threshold) {
					pixels.put(col, row, level > 0.78 ? (light ? PondTone.dim : PondTone.bright) : level > 0.5 ? (light ? PondTone.faint : PondTone.mid) : light ? PondTone.faint : PondTone.dim);
				} else if (threshold < 0.25 * appear) {
					pixels.put(col, row, PondTone.faint);
				}
			} else if (d < 1.7) {
				const halo = (1 - (d - 1) / 0.7) * 0.32 * appear;
				if (halo > threshold) {
					pixels.put(col, row, PondTone.faint);
				}
			}
		}
	}
}

/** A ring on the water in perspective, dotted out in glyphs so it reads even where the water is sparse. */
function waterRing(frame: IPondFrame, x: number, y: number, radius: number, tone: number, fade: number, seed: number): void {
	const { horizon, height, width, u } = frame;
	if (fade <= 0.04 || radius <= 0) {
		return;
	}
	const span = Math.max(1, height - horizon);
	const depth = pondClamp((y - horizon) / span);
	const squash = 0.3 + 0.35 * depth;
	const size = (1.6 + 2.6 * depth) * u;
	const count = Math.max(8, Math.round(TAU * radius / (size * 1.2)));
	for (let i = 0; i < count; i++) {
		if (pondHash(i, seed, 3) < 0.2) {
			continue;
		}
		const angle = i / count * TAU;
		const px = x + Math.cos(angle) * radius;
		const py = y + Math.sin(angle) * radius * squash;
		if (py < horizon + 2 || px < 0 || px > width || py > height || frame.quiet(px, py, 2)) {
			continue;
		}
		const d = pondClamp((py - horizon) / span);
		frame.glyph(fade > 0.55 ? '~' : '-', px, py, (1.6 + 2.6 * d) * u * 0.92, fade > 0.35 ? tone : PondTone.dim, fade < 0.7);
	}
}

// --- Cover and loading

/** The cover: last light over the lake at Redmond. The sun settles onto the water as the story opens. */
export function pondCoverScene(): IPondScene {
	return {
		settle: 2,
		mood: 'warm',
		paint(frame) {
			const { u, layout } = frame;
			frame.stars(70, 61);
			const rise = frame.reduced ? 1 : pondEaseOut(frame.t / 2);
			const radius = Math.min(23 * u, layout.anchorSpan * 0.95, frame.horizon - layout.ceiling);
			paintSun(frame, layout.anchorX, radius, rise);
			frame.light(layout.anchorX, radius * rise, PondTone.warm, PondTone.rim, 1);
		},
	};
}

/** Loading, empty and error states: calm water under a few stars. */
export function pondCalmScene(): IPondScene {
	return {
		settle: 0,
		mood: 'cool',
		paint(frame) {
			frame.stars(40, 7);
		},
	};
}

// --- Year

export interface IPondMonth {
	/** The share of the month's days with activity, from 0 to 1. */
	readonly fullness: number;
	readonly description: string;
}

/** A year of moons: one per month, as full as the share of its days you showed up. The busiest month glows warm. */
export function pondMoonsScene(months: readonly IPondMonth[], busiest: number): IPondScene {
	const layout = (frame: IPondFrame) => {
		const { u } = frame;
		const art = frame.layout.art;
		const gapY = 4.2 * u;
		const margin = 8.5 * u;
		const diameter = Math.max(6 * u, Math.min(15.5 * u, (art.height - 3 * u - 2 * gapY) / 3, (art.width - 2 * margin - 3 * 4 * u) / 4));
		const gapX = (art.width - 2 * margin - 4 * diameter) / 3;
		const y0 = art.y + art.height - 3 * u - (3 * diameter + 2 * gapY);
		return months.map((_, i) => ({
			x: art.x + margin + (i % 4) * (diameter + gapX) + diameter / 2,
			y: y0 + Math.floor(i / 4) * (diameter + gapY) + diameter / 2,
			radius: diameter / 2,
		}));
	};
	return {
		pixel: 0.62,
		settle: 2.6,
		mood: 'cool',
		paint(frame) {
			frame.stars(24, 17);
			const positions = layout(frame);
			months.forEach((month, i) => {
				const arrive = frame.reduced ? 1 : pondEaseOut((frame.t - 0.2 - i * 0.08) / 1.2);
				const { x, y, radius } = positions[i];
				paintMoon(frame.pixels, x, y, radius, month.fullness * arrive, i === busiest && arrive > 0.6, frame.palette.light);
			});
		},
		describe(frame, x, y) {
			const positions = layout(frame);
			const index = positions.findIndex(position => near(x, y, position.x, position.y, position.radius * 1.15));
			return index < 0 ? undefined : { text: months[index].description, x: positions[index].x, y: positions[index].y - positions[index].radius - 6 };
		},
	};
}

// --- Tokens

/**
 * Ripples: tokens fall like drops and ring out across the water, blue for what you sent and purple for what came back,
 * in proportion. The rings spread and cross.
 */
export function pondTokensScene(inputShare: number): IPondScene {
	const interval = 0.34;
	const fall = 0.7;
	const life = 4.2;
	const drop = (k: number, frame: IPondFrame) => {
		const depth = 0.12 + 0.62 * pondHash(k, 2, 31);
		return {
			x: (0.1 + 0.8 * pondHash(k, 1, 31)) * frame.width,
			y: frame.horizon + depth * (frame.layout.waterBottom - frame.horizon),
			depth,
			tone: pondHash(k, 3, 31) < inputShare ? PondTone.blue : PondTone.purple,
		};
	};
	const window = (time: number) => {
		const last = Math.floor(time / interval);
		return { first: last - Math.ceil((fall + life) / interval) - 1, last };
	};
	return {
		settle: 4,
		mood: 'cool',
		paint(frame) {
			frame.stars(30, 23);
			const { first, last } = window(frame.time);
			const value = frame.layout.name === 'composed' ? frame.layout.anchors.get('value') : undefined;
			for (let k = first; k <= last; k++) {
				const age = frame.time - k * interval;
				if (age < 0 || age > fall) {
					continue;
				}
				const d = drop(k, frame);
				const p = age / fall;
				// Composed, the tokens fall out of the number itself.
				const startX = value ? value.x + 6 + pondHash(k, 5, 31) * (value.width - 12) : d.x;
				const start = value ? value.y + value.height * 0.85 : frame.top + 4 * frame.u;
				const x = startX + (d.x - startX) * p;
				const y = start + (d.y - start) * p * p;
				for (let s = 0; s < 4; s++) {
					frame.dot(x, y - s * 1.6 * frame.u, (1 - s * 0.18) * frame.u, d.tone, 1 - s * 0.24);
				}
			}
		},
		paintFront(frame) {
			const { first, last } = window(frame.time);
			for (let k = first; k <= last; k++) {
				const age = frame.time - k * interval - fall;
				if (age < 0 || age > life) {
					continue;
				}
				const d = drop(k, frame);
				const fade = 1 - age / life;
				const radius = age * (8 + 10 * d.depth) * frame.u;
				waterRing(frame, d.x, d.y, radius, d.tone, Math.min(1, fade * 1.25), k);
				if (age > 0.35) {
					waterRing(frame, d.x, d.y, radius * 0.6, d.tone, fade * 0.8, k + 7);
				}
			}
		},
	};
}

// --- Rhythm

/**
 * Solstice arcs: the day as a circle standing on the horizon. Daytime hours trace the sun's path through the sky and
 * night hours lie in the water below, each dot as big as that hour was busy. The busiest hour is a sun, or a moon.
 */
export function pondRhythmScene(hours: readonly number[], describe: (hour: number) => string): IPondScene {
	const max = Math.max(1, ...hours);
	const peak = hours.indexOf(Math.max(...hours));
	const geometry = (frame: IPondFrame) => {
		const { layout, u } = frame;
		const radius = Math.max(12 * u, Math.min(34 * u, frame.horizon - Math.max(frame.top, layout.ceiling) - 4 * u, (layout.waterBottom - frame.horizon) * 0.82, layout.anchorSpan - 12.5 * u));
		// The hour labels sit outside the circle, so keep room for them at the edge of the card.
		return { cx: Math.max(radius + 12.5 * u, Math.min(layout.anchorX, frame.width - radius - 12.5 * u)), radius };
	};
	const at = (frame: IPondFrame, hour: number) => {
		const { cx, radius } = geometry(frame);
		const theta = Math.PI - (hour - 6) / 12 * Math.PI;
		return { x: cx + Math.cos(theta) * radius, y: frame.horizon - Math.sin(theta) * radius };
	};
	const night = (hour: number) => hour < 6 || hour > 18;
	return {
		horizon: 0.6,
		pixel: 0.8,
		settle: 2.6,
		mood: 'warm',
		paint(frame) {
			const { u, pixels, reduced } = frame;
			frame.stars(26, 41);
			for (let i = 0; i < 96; i++) {
				const hour = i / 4;
				const p = at(frame, hour);
				if (i % 4 !== 0 && pondHash(i, 2, 5) > 0.3) {
					pixels.put(pixels.col(p.x), pixels.row(p.y), PondTone.faint);
				}
			}
			for (let hour = 0; hour < 24; hour++) {
				const order = (hour - 6 + 24) % 24;
				const appear = reduced ? 1 : pondEaseOut((frame.t - 0.15 - order * 0.05) / 0.6);
				const share = hours[hour] / max;
				const p = at(frame, hour);
				if (hour === peak) {
					const radius = 4.2 * u * appear;
					pixels.disk(p.x, p.y, radius, d => d < 0.68 ? PondTone.warm : PondTone.rim);
					if (!night(hour)) {
						frame.light(p.x, 6 * u * appear, PondTone.warm, PondTone.rim, 0.9);
					}
					continue;
				}
				const radius = (0.55 + 2.4 * Math.sqrt(share)) * u * appear;
				const tone = night(hour) ? (share > 0.55 ? PondTone.blue : PondTone.dim) : share > 0.55 ? PondTone.bright : share > 0.25 ? PondTone.mid : PondTone.dim;
				pixels.disk(p.x, p.y, Math.max(radius, 0.5 * u * appear), (d, col, row) => d < 0.7 || pondBayer(col, row) < 0.6 ? tone : 0);
			}
		},
		paintFront(frame) {
			const { u } = frame;
			const labelTone = PondTone.dim;
			for (const hour of [0, 6, 12, 18]) {
				const p = at(frame, hour);
				const { cx } = geometry(frame);
				const dx = Math.sign(p.x - cx);
				const dy = hour === 12 ? -1 : hour === 0 ? 1 : 0;
				frame.label(`${String(hour).padStart(2, '0')}:00`, p.x + dx * 4.6 * u, p.y + dy * 4.6 * u, 2.7 * u, labelTone, dx > 0 ? 'left' : dx < 0 ? 'right' : 'center');
			}
		},
		describe(frame, x, y) {
			let best = -1;
			let distance = 4.5 * frame.u;
			for (let hour = 0; hour < 24; hour++) {
				const p = at(frame, hour);
				const d = Math.hypot(x - p.x, y - p.y);
				if (d < distance) {
					distance = d;
					best = hour;
				}
			}
			if (best < 0) {
				return undefined;
			}
			const p = at(frame, best);
			return { text: describe(best), x: p.x, y: p.y - 4 * frame.u };
		},
	};
}

// --- The long run

/** An hourglass of bits standing at the water's edge, draining slowly while its reflection fills below it. */
export function pondHourglassScene(): IPondScene {
	const loop = 18;
	const cell = 1.7;
	return {
		pixel: 0.7,
		settle: 7,
		mood: 'warm',
		paint(frame) {
			const { u, horizon, pixels, reduced, layout } = frame;
			frame.stars(40, 53);
			const height = Math.max(20 * u, Math.min(46 * u, horizon - Math.max(frame.top, layout.ceiling) - 3 * u, (layout.anchorSpan - 2 * u) / 0.3));
			const width = height * 0.56;
			const cx = layout.anchorX;
			const bottom = horizon - 0.8 * u;
			const top = bottom - height;
			const cap = 1.4 * u;
			const inner = (height - 2 * cap) / 2;
			const mid = top + cap + inner;
			const half = (y: number) => width / 2 * (0.1 + 0.9 * Math.pow(pondClamp(Math.abs(y - mid) / inner), 0.8));
			for (const [y0, y1] of [[top, top + cap], [bottom - cap, bottom]]) {
				for (let row = pixels.row(y0); row <= pixels.row(y1); row++) {
					for (let col = pixels.col(cx - width / 2 - 1.5 * u); col <= pixels.col(cx + width / 2 + 1.5 * u); col++) {
						pixels.put(col, row, PondTone.mid);
					}
				}
			}
			for (let row = pixels.row(top + cap); row <= pixels.row(bottom - cap); row++) {
				const y = pixels.y(row);
				const w = half(y) + 0.6 * u;
				pixels.put(pixels.col(cx - w), row, PondTone.dim);
				pixels.put(pixels.col(cx + w), row, PondTone.dim);
			}
			const drained = reduced ? 0.42 : (frame.time % loop) / loop;
			const sandTop = mid - inner * (1 - drained) * 0.86;
			const pile = bottom - cap - inner * drained * 0.86;
			const step = cell * u;
			for (let y = top + cap + step / 2; y < bottom - cap; y += step) {
				const w = half(y) - 0.6 * u;
				for (let x = cx - w + step / 2; x < cx + w; x += step) {
					const upper = y < mid && y > sandTop;
					const lower = y > mid && y > pile + Math.abs(x - cx) * 0.5;
					if (!upper && !lower) {
						continue;
					}
					const col = Math.round(x / step);
					const row = Math.round(y / step);
					const bit = pondHash(col, row, Math.floor(frame.time * 2) % 2 === 0 || reduced ? 3 : 4) > 0.5 ? '1' : '0';
					frame.glyph(bit, x, y, step * 1.05, PondTone.warm, pondHash(col, row, 9) < 0.35);
					frame.mark(x, y, PondTone.warm);
				}
			}
			if (!reduced && drained < 0.98) {
				for (let y = mid; y < pile; y += step) {
					const flicker = pondHash(Math.round(y / step), Math.floor(frame.time * 12), 6) > 0.5 ? '1' : '0';
					frame.glyph(flicker, cx, y, step * 0.95, PondTone.warm, true);
				}
			}
		},
	};
}

// --- Models

export interface IPondLantern {
	readonly label: string;
	readonly share: number;
}

/** Lanterns over the water, one per model, as big as its share of your turns. Your favorite burns brightest. */
export function pondLanternsScene(lanterns: readonly IPondLantern[]): IPondScene {
	const shown = lanterns.slice(0, 4);
	// Everyone else's models float farther off, small and unlabeled, so the count on the page shows.
	const others = lanterns.slice(4, 16);
	const max = Math.max(0.0001, ...shown.map(item => item.share));
	const slots = [{ x: 0.3, y: 0.3 }, { x: 0.74, y: 0.12 }, { x: 0.26, y: 0.84 }, { x: 0.72, y: 0.66 }];
	const geometry = (frame: IPondFrame, i: number) => {
		const { u, time, reduced } = frame;
		const art = frame.layout.art;
		const slot = slots[i];
		const size = (3.4 + 6.6 * Math.sqrt(shown[i].share / max)) * u;
		const bob = reduced ? 0 : Math.sin(time * 0.9 + i * 1.7) * 0.9 * u;
		const y = art.y + 4 * u + slot.y * Math.max(0, art.height - 12 * u) + bob;
		return { x: art.x + slot.x * art.width, y, w: size, h: size * 1.25 };
	};
	return {
		pixel: 0.75,
		settle: 2.2,
		mood: 'warm',
		paint(frame) {
			const { pixels, u, reduced } = frame;
			frame.stars(30, 71);
			const art = frame.layout.art;
			others.forEach((_, i) => {
				const appear = reduced ? 1 : pondEaseOut((frame.t - 0.9 - i * 0.06) / 0.6);
				const x = art.x + (0.08 + 0.84 * pondHash(i, 1, 79)) * art.width;
				const y = art.y + (0.06 + 0.5 * pondHash(i, 2, 79)) * art.height + (reduced ? 0 : Math.sin(frame.time * 0.7 + i) * 0.6 * u);
				if (appear > 0.2 && !frame.quiet(x, y, 4)) {
					pixels.disk(x, y, 0.9 * u * appear, d => d < 0.6 ? PondTone.rim : PondTone.haze);
				}
			});
			shown.forEach((lantern, i) => {
				const appear = reduced ? 1 : pondEaseOut((frame.t - 0.2 - i * 0.18) / 0.9);
				if (appear <= 0) {
					return;
				}
				const { x, y, w, h } = geometry(frame, i);
				const first = i === 0;
				const core = first ? PondTone.warm : PondTone.bright;
				const rim = first ? PondTone.rim : PondTone.mid;
				for (let row = pixels.row(y - h / 2); row <= pixels.row(y + h / 2); row++) {
					const ny = (pixels.y(row) - y) / (h / 2);
					const bulge = 0.78 + 0.22 * Math.sqrt(Math.max(0, 1 - ny * ny));
					const halfWidth = w / 2 * bulge;
					for (let col = pixels.col(x - halfWidth); col <= pixels.col(x + halfWidth); col++) {
						const nx = (pixels.x(col) - x) / halfWidth;
						const level = (1.08 - 0.55 * nx * nx - 0.3 * Math.abs(ny)) * appear;
						if (Math.abs(ny) > 0.9) {
							pixels.put(col, row, PondTone.dim);
						} else if (level > pondBayer(col, row)) {
							pixels.put(col, row, level > 0.72 ? core : rim);
						}
					}
				}
				const glow = w * 1.25;
				for (let row = pixels.row(y - h / 2 - glow * 0.4); row <= pixels.row(y + h / 2 + glow * 0.3); row++) {
					for (let col = pixels.col(x - glow); col <= pixels.col(x + glow); col++) {
						if (pixels.at(col, row)) {
							continue;
						}
						const d = Math.hypot((pixels.x(col) - x) / glow, (pixels.y(row) - y) / (glow * 0.9));
						if (d < 1 && (1 - d) * 0.22 * appear > pondBayer(col, row)) {
							pixels.put(col, row, first ? PondTone.haze : PondTone.faint);
						}
					}
				}
				frame.light(x, w * 0.9 * appear, core, rim, 0.9);
				const strings = Math.max(1, Math.round(1.4 * u / pixels.size));
				for (let k = 1; k <= strings; k++) {
					pixels.put(pixels.col(x), pixels.row(y + h / 2) + k, PondTone.dim);
				}
			});
		},
		paintFront(frame) {
			const { u } = frame;
			shown.forEach((lantern, i) => {
				const appear = frame.reduced ? 1 : pondClamp((frame.t - 0.6 - i * 0.18) / 0.5);
				if (appear < 0.5) {
					return;
				}
				const { x, y, h } = geometry(frame, i);
				frame.label(lantern.label, Math.max(18 * u, Math.min(frame.width - 18 * u, x)), y + h / 2 + 4.4 * u, 3 * u, i === 0 ? PondTone.bright : PondTone.mid, 'center', i === 0 ? 600 : 400);
			});
		},
		describe(frame, x, y) {
			for (let i = 0; i < shown.length; i++) {
				const g = geometry(frame, i);
				if (Math.abs(x - g.x) < g.w && Math.abs(y - g.y) < g.h) {
					return { text: shown[i].label, x: g.x, y: g.y - g.h / 2 - 6 };
				}
			}
			return undefined;
		},
	};
}

// --- Languages

export interface IPondKoi {
	/** The characters of the language's syntax its body is drawn in. */
	readonly glyphs: string;
	readonly tone: number;
}

const syntaxGlyphs: Record<string, string> = {
	typescript: '<>{}:;=>',
	javascript: '(){};=>',
	typescriptreact: '</>{}:=',
	javascriptreact: '</>{}()',
	python: 'def:()#_',
	rust: 'fn&<>:!',
	go: 'func{}:=',
	java: '{};()@',
	csharp: '{};<>[]',
	cpp: '{}<>:*;',
	c: '{}*;#()',
	css: '{}:;#.',
	scss: '{}$:;&',
	html: '</>="',
	markdown: '#*-_[]',
	json: '{}[]:,"',
	jsonc: '{}[]:,/',
	shellscript: '$|>&-',
	powershell: '$|-{}',
	ruby: 'def|@:',
	php: '<?$->;',
	swift: 'func{}?',
	kotlin: 'fun{}:?',
	sql: '*=();',
	yaml: '-:#|',
	dart: '{}=>;',
	lua: 'end=()',
};

/** The characters to draw a language in: its own syntax when known, or code in general. */
export function pondSyntaxGlyphs(language: string): string {
	const key = language.toLowerCase().replace(/[^a-z+#]/g, '').replace('c++', 'cpp').replace('c#', 'csharp');
	return syntaxGlyphs[key] ?? '{}()<>;=';
}

/** Glyph koi, each drawn in its language's syntax, circling under the surface. */
export function pondKoiScene(koi: readonly IPondKoi[]): IPondScene {
	const segments = 16;
	return {
		horizon: 0.5,
		settle: 3,
		mood: 'cool',
		paint(frame) {
			const { u, width, height, horizon, reduced } = frame;
			frame.stars(28, 29);
			const cell = 1.45 * u;
			const cols = Math.ceil(width / cell);
			const rows = Math.ceil(height / cell);
			const marks = new Map<number, { level: number; fish: number; patch: boolean }>();
			const time = reduced ? 3 : frame.time;
			const cx = width / 2;
			const water = frame.layout.waterBottom - horizon;
			const cy = horizon + water * 0.4;
			koi.forEach((fish, index) => {
				const lane = index;
				const rx = width * (0.2 + 0.08 * lane);
				const ry = water * (0.14 + 0.06 * lane);
				const direction = index % 2 === 0 ? 1 : -1;
				const speed = 0.32 - 0.04 * lane;
				const phase = index * 2.3;
				const path = (back: number) => {
					const a = phase + direction * (time - back) * speed;
					return {
						x: cx + Math.cos(a) * rx + Math.sin(a * 2 + phase) * 2.2 * u,
						y: cy + Math.sin(a) * ry + Math.cos(a * 3 + phase) * 1.2 * u,
					};
				};
				const length = (22 - 3 * lane) * u;
				const lag = length / segments / (speed * rx);
				const spine = Array.from({ length: segments + 1 }, (_, i) => path(i * lag));
				const swim = Math.sin(time * 5 + index);
				for (let i = 0; i <= segments; i++) {
					const a = spine[Math.max(0, i - 1)];
					const b = spine[Math.min(segments, i + 1)];
					const dx = a.x - b.x;
					const dy = a.y - b.y;
					const norm = Math.hypot(dx, dy) || 1;
					const nx = -dy / norm;
					const ny = dx / norm;
					const s = i / segments;
					const wave = swim * s * s * 1.6 * u;
					const halfWidth = (s < 0.12 ? 0.55 + s * 3.5 : Math.pow(Math.sin(Math.PI * Math.min(1, (s + 0.05) / 1.02)), 0.8)) * (3 - 0.3 * lane) * u * (s > 0.85 ? 0.45 : 1);
					const centerX = spine[i].x + nx * wave;
					const centerY = spine[i].y + ny * wave;
					for (let k = -halfWidth; k <= halfWidth; k += cell * 0.7) {
						const x = centerX + nx * k;
						const y = centerY + ny * k;
						const col = Math.round(x / cell);
						const row = Math.round(y / cell);
						if (y < horizon + cell || col < 0 || col >= cols || row >= rows) {
							continue;
						}
						const level = 1 - Math.abs(k) / (halfWidth + 0.001);
						const key = row * cols + col;
						const current = marks.get(key);
						if (!current || current.level < level) {
							const noise = Math.sin(s * 9 + index * 1.7) * Math.sin(k / u * 0.9 + index) + 0.45 * Math.sin(s * 23 + index * 3.1);
							marks.set(key, { level, fish: index, patch: noise > 0.15 && s > 0.08 && s < 0.82 && level > 0.3 });
						}
					}
					if (i === segments) {
						for (const side of [-1, 1]) {
							for (let k = 1; k <= 3; k++) {
								const spread = side * (0.5 + 0.35 * Math.sin(time * 4 + index)) * k * 0.9 * u;
								const x = centerX + (b.x - a.x) / norm * k * cell * 0.9 + nx * spread;
								const y = centerY + (b.y - a.y) / norm * k * cell * 0.9 + ny * spread;
								const key = Math.round(y / cell) * cols + Math.round(x / cell);
								if (y > horizon + cell && !marks.has(key)) {
									marks.set(key, { level: 0.25, fish: index, patch: false });
								}
							}
						}
					}
				}
			});
			for (const [key, mark] of marks) {
				const col = key % cols;
				const row = Math.floor(key / cols);
				const x = col * cell;
				const y = row * cell;
				const fish = koi[mark.fish];
				const glyphs = fish.glyphs;
				const glyph = glyphs[Math.floor(pondHash(col, row, mark.fish) * glyphs.length)];
				const tone = mark.patch ? fish.tone : mark.level > 0.55 ? PondTone.bright : PondTone.mid;
				frame.glyph(glyph, x, y, cell * 1.15, tone, mark.level < 0.3, 600);
				frame.cover(x, y);
			}
		},
	};
}

// --- Commits

/**
 * A folder tree: a bonsai of glyphs on a rock in the lake. Its leaves are the lines you added, in green, and the
 * lines you removed fall from it in red and land on the water.
 */
export function pondTreeScene(removedShare: number, commits = 400): IPondScene {
	// A few commits grow a sapling, and thousands a full tree.
	const size = pondClamp(Math.log10(Math.max(1, commits)) / Math.log10(3000));
	const depthLimit = 2 + Math.round(size * 4);
	const fallInterval = 1.6 - 1.2 * pondClamp(removedShare);
	const fallTime = 1.9;
	const life = 3.4;
	/** Where each falling leaf lands, so its ring starts there. */
	const landings = new Map<number, { x: number; y: number }>();
	return {
		pixel: 0.9,
		settle: 2.8,
		paint(frame) {
			const { u, horizon, pixels, reduced } = frame;
			frame.stars(30, 83);
			const time = reduced ? 4 : frame.time;
			const grow = reduced ? 1 : pondEaseOut((frame.t - 0.1) / 1.6);
			const cx = frame.layout.anchorX;
			const rockTop = horizon - 3.2 * u;
			for (let row = pixels.row(rockTop); row <= pixels.row(horizon + 1.4 * u); row++) {
				const y = pixels.y(row);
				const half = (13 - 8 * Math.pow(pondClamp((horizon - y) / (3.2 * u)), 1.5)) * u;
				for (let col = pixels.col(cx - half); col <= pixels.col(cx + half); col++) {
					const edge = Math.abs(pixels.x(col) - cx) / half;
					const level = 0.95 - edge * 0.6 + (y > horizon ? -0.35 : 0);
					if (level > pondBayer(col, row)) {
						pixels.put(col, row, edge < 0.45 && y < horizon ? PondTone.mid : PondTone.dim);
					}
				}
			}
			const cell = 1.6 * u;
			const seen = new Set<number>();
			const put = (x: number, y: number, glyph: string, tone: number, dim = false) => {
				const col = Math.round(x / cell);
				const row = Math.round(y / cell);
				const key = row * 1000 + col;
				if (seen.has(key)) {
					return;
				}
				seen.add(key);
				frame.glyph(glyph, col * cell, row * cell, cell * 1.12, tone, dim, 600);
				frame.mark(col * cell, row * cell, tone);
			};
			const leaves: { x: number; y: number; id: number }[] = [];
			const available = rockTop - Math.max(frame.top, frame.layout.ceiling) - 3 * u;
			const trunk = Math.min(13 * u, available / 3.4, frame.layout.anchorSpan / 2.6) * grow * (0.55 + 0.45 * size);
			const branch = (x: number, y: number, angle: number, length: number, depth: number, id: number) => {
				angle += (0.012 + 0.014 * depth) * Math.sin(time * 0.5 * (depth % 2 ? 2 : 1) + id * 0.7 + depth * 0.9);
				const x1 = x + Math.cos(angle) * length;
				const y1 = y + Math.sin(angle) * length;
				const dx = Math.cos(angle);
				const dy = Math.sin(angle);
				const glyph = Math.abs(dx) < 0.38 ? '|' : Math.abs(dy) < 0.3 ? '_' : dx * dy < 0 ? '/' : '\\';
				const steps = Math.max(1, Math.ceil(length / (cell * 0.5)));
				const thick = depth === 0 ? 2 : 1;
				for (let s = 0; s <= steps; s++) {
					const p = s / steps;
					for (let k = 0; k < thick; k++) {
						put(x + (x1 - x) * p + (k - (thick - 1) / 2) * cell * -dy, y + (y1 - y) * p + (k - (thick - 1) / 2) * cell * dx, glyph, depth < 2 ? PondTone.mid : PondTone.dim);
					}
				}
				if (depth >= depthLimit) {
					leaves.push({ x: x1, y: y1, id });
					return;
				}
				const spread = 0.34 + 0.22 * pondHash(id, depth, 1);
				const shrink = 0.76 + 0.06 * pondHash(id, depth, 2);
				branch(x1, y1, angle - spread, length * shrink, depth + 1, id * 2 + 1);
				branch(x1, y1, angle + spread * (0.75 + 0.45 * pondHash(id, depth, 3)), length * shrink * (0.8 + 0.2 * pondHash(id, depth, 4)), depth + 1, id * 2 + 2);
			};
			if (trunk > cell) {
				branch(cx, rockTop, -Math.PI / 2 - 0.05, trunk, 0, 0);
			}
			const bloom = reduced ? 1 : pondClamp((frame.t - 1) / 1.2);
			for (const leaf of leaves) {
				for (let dr = -2; dr <= 2; dr++) {
					for (let dc = -3; dc <= 3; dc++) {
						const d = Math.hypot(dc / 1.4, dr);
						const h = pondHash(leaf.id * 7 + dc + 10, dr + 10, 5);
						if (d > 1.9 * bloom || h < 0.32) {
							continue;
						}
						const shimmer = 0.5 + 0.5 * Math.sin(time * TAU / 16 * (1 + Math.floor(h * 3)) + h * 9);
						const level = Math.max(0, Math.min(3, Math.floor((1 - d / 2.1) * 3.2 + shimmer * 0.9)));
						const red = pondHash(leaf.id, dc * 5 + dr, 13) < removedShare;
						put(leaf.x + dc * cell, leaf.y + dr * cell, ['\u00b7', ':', '+', '*'][level], red ? PondTone.red : PondTone.green, level < 1);
					}
				}
			}
			landings.clear();
			if (!reduced && removedShare > 0 && leaves.length) {
				const last = Math.floor(time / fallInterval);
				for (let k = last - Math.ceil(life / fallInterval); k <= last; k++) {
					const age = time - k * fallInterval;
					if (age < 0 || age > life) {
						continue;
					}
					const leaf = leaves[Math.floor(pondHash(k, 1, 17) * leaves.length)];
					const landY = horizon + (1.5 + 6 * pondHash(k, 2, 17)) * u;
					const drift = (pondHash(k, 3, 17) - 0.5) * 8 * u;
					const p = Math.min(1, age / fallTime);
					const x = leaf.x + Math.sin(Math.min(age, fallTime) * 3 + k) * 2.2 * u + drift * p;
					const y = leaf.y + (landY - leaf.y) * p * p;
					if (p < 1) {
						frame.glyph('*', x, y, cell, PondTone.red, false, 600);
					} else {
						landings.set(k, { x, y: landY });
					}
				}
			}
		},
		paintFront(frame) {
			if (frame.reduced || removedShare <= 0) {
				return;
			}
			const { u } = frame;
			for (const [k, landing] of landings) {
				const age = frame.time - k * fallInterval - fallTime;
				if (age >= 0 && age <= life - fallTime) {
					waterRing(frame, landing.x, landing.y, age * 8 * u, PondTone.red, 1 - age / (life - fallTime), k);
				}
			}
		},
	};
}

// --- GitHub

/** Fan in: a stream of bits for each repository, flowing down and merging before they reach the lake. */
export function pondStreamsScene(weights: readonly number[]): IPondScene {
	const streams = (weights.length ? weights : [1]).slice(0, 4);
	const total = streams.reduce((sum, weight) => sum + weight, 0) || 1;
	const tones = [PondTone.blue, PondTone.green, PondTone.purple, PondTone.bright];
	const route = (frame: IPondFrame, index: number, p: number) => {
		const { u, top, horizon, layout } = frame;
		const art = layout.art;
		const count = streams.length;
		const startX = count === 1 ? layout.anchorX : art.x + (0.16 + 0.68 * index / (count - 1)) * art.width;
		const start = { x: startX, y: top + 3 * u };
		// Composed, the streams merge into the number that stands on the water.
		const value = layout.name === 'composed' ? layout.anchors.get('value') : undefined;
		const merge = value ? { x: value.x + value.width / 2, y: value.y - 3 * u } : { x: layout.anchorX, y: horizon - 12 * u };
		const control = { x: startX, y: (start.y + merge.y) / 2 + 6 * u };
		if (p < 0.82) {
			const q = p / 0.82;
			return {
				x: (1 - q) * (1 - q) * start.x + 2 * (1 - q) * q * control.x + q * q * merge.x,
				y: (1 - q) * (1 - q) * start.y + 2 * (1 - q) * q * control.y + q * q * merge.y,
			};
		}
		const q = (p - 0.82) / 0.18;
		return { x: merge.x, y: merge.y + (Math.max(merge.y, value ? value.y : horizon) - merge.y) * q };
	};
	const speed = 0.09;
	return {
		pixel: 0.8,
		settle: 3,
		mood: 'cool',
		paint(frame) {
			const { pixels, u, reduced } = frame;
			frame.stars(26, 97);
			streams.forEach((_, index) => {
				for (let i = 0; i <= 60; i++) {
					const p = route(frame, index, i / 60);
					if (pondHash(i, index, 3) > 0.45) {
						pixels.put(pixels.col(p.x), pixels.row(p.y), PondTone.faint);
					}
				}
			});
			const time = reduced ? 3 : frame.time;
			streams.forEach((weight, index) => {
				const bits = Math.max(3, Math.round(4 + 14 * weight / total));
				for (let b = 0; b < bits; b++) {
					const p = ((time * speed + b / bits + index * 0.13) % 1);
					const at = route(frame, index, p);
					if (at.y >= frame.horizon - 0.5 * u) {
						continue;
					}
					const glyph = pondHash(b, index, Math.floor(time * 3)) > 0.5 ? '1' : '0';
					frame.glyph(glyph, at.x, at.y, 2.3 * u, tones[index % tones.length], p < 0.2, 600);
					frame.mark(at.x, at.y, tones[index % tones.length]);
				}
			});
		},
		paintFront(frame) {
			if (frame.reduced) {
				return;
			}
			const { u, horizon } = frame;
			const interval = 0.7;
			const life = 2.6;
			const last = Math.floor(frame.time / interval);
			for (let k = last - Math.ceil(life / interval); k <= last; k++) {
				const age = frame.time - k * interval;
				if (age >= 0 && age <= life) {
					waterRing(frame, frame.layout.anchorX, horizon + 3 * u, age * 9 * u, tones[k % streams.length], 1 - age / life, k);
				}
			}
		},
	};
}

// --- Verdict

/** A cold moon for night owls and most verdicts, or a sunrise for early birds, with its light on the water. */
export function pondVerdictScene(kind: 'moon' | 'sun'): IPondScene {
	return {
		pixel: kind === 'moon' ? 0.75 : 1.15,
		settle: 2.2,
		mood: kind === 'moon' ? 'cool' : 'warm',
		paint(frame) {
			const { u, layout } = frame;
			const art = layout.art;
			frame.stars(kind === 'moon' ? 80 : 40, 113);
			const appear = frame.reduced ? 1 : pondEaseOut((frame.t - 0.1) / 1.6);
			if (kind === 'sun') {
				const radius = Math.min(21 * u, layout.anchorSpan * 0.95);
				paintSun(frame, layout.anchorX, radius, appear);
				frame.light(layout.anchorX, radius * appear, PondTone.warm, PondTone.rim);
				return;
			}
			const radius = Math.min(16 * u, art.height * 0.36);
			const x = art.x + art.width / 2;
			const y = art.y + art.height * 0.5 + (1 - appear) * 6 * u;
			paintFullMoon(frame, x, y, radius, appear);
			const light = frame.palette.light;
			frame.light(x, radius * 0.9 * appear, light ? PondTone.mid : PondTone.bright, light ? PondTone.dim : PondTone.mid, 0.85);
		},
	};
}

// --- Next year

/** One drop for each idea for next year, falling into still water in turn. */
export function pondDropsScene(tones: readonly number[]): IPondScene {
	const interval = 2.2;
	const fall = 0.8;
	const life = 4;
	const spot = (frame: IPondFrame, index: number) => ({
		x: frame.width * (0.22 + 0.56 * (tones.length > 1 ? index / (tones.length - 1) : 0.5)),
		y: frame.horizon + (frame.layout.waterBottom - frame.horizon) * (0.22 + 0.12 * (index % 2)),
	});
	const each = (frame: IPondFrame, draw: (index: number, age: number) => void) => {
		const cycle = interval * tones.length;
		for (let index = 0; index < tones.length; index++) {
			for (const lap of [0, 1]) {
				const start = index * interval + (Math.floor(frame.time / cycle) - lap) * cycle;
				const age = frame.time - start;
				if (age >= 0 && age <= fall + life) {
					draw(index, age);
				}
			}
		}
	};
	return {
		settle: 5.4,
		mood: 'cool',
		paint(frame) {
			frame.stars(24, 131);
			each(frame, (index, age) => {
				if (age > fall) {
					return;
				}
				const target = spot(frame, index);
				const start = frame.top + 2 * frame.u;
				const p = age / fall;
				frame.dot(target.x, start + (target.y - start) * p * p, 0.7 * frame.u, tones[index]);
			});
		},
		paintFront(frame) {
			each(frame, (index, age) => {
				if (age <= fall) {
					return;
				}
				const target = spot(frame, index);
				const ringAge = age - fall;
				const fade = 1 - ringAge / life;
				waterRing(frame, target.x, target.y, ringAge * 7 * frame.u, tones[index], fade, index + 1);
				if (ringAge > 0.5) {
					waterRing(frame, target.x, target.y, (ringAge - 0.5) * 7 * frame.u, tones[index], fade * 0.55, index + 11);
				}
			});
		},
	};
}

// --- Finale

const fireGlyphs = ['\u00b7', ':', '=', '+', '*', '#'];

interface IShell {
	readonly at: number;
	/** A share of the width, or CSS pixels for shells launched by a tap. */
	readonly x: number;
	/** A share of the open sky from its top, or CSS pixels for shells launched by a tap. */
	readonly apex: number;
	readonly tone: number;
	readonly sparks: number;
	readonly tapped?: boolean;
}

/** The old town of Zurich on the far shore: the two towers of the Grossmuenster and the spire of the Fraumuenster. */
function paintZurich(frame: IPondFrame, x0: number): void {
	const { pixels, u, horizon } = frame;
	const shapes: { x: number; w: number; h: number; spire?: boolean; dome?: boolean }[] = [
		{ x: 0, w: 9, h: 3.2 },
		{ x: 2.2, w: 1.5, h: 9.5, dome: true },
		{ x: 4.6, w: 1.5, h: 9.5, dome: true },
		{ x: 9.5, w: 6, h: 2.4 },
		{ x: 13, w: 1.1, h: 11.5, spire: true },
		{ x: 16.5, w: 7, h: 2.8 },
		{ x: 19.5, w: 1.8, h: 7.5, spire: true },
	];
	for (const shape of shapes) {
		const left = x0 + shape.x * u;
		const right = left + shape.w * u;
		const top = horizon - shape.h * u;
		for (let row = pixels.row(top); row < pixels.row(horizon); row++) {
			const y = pixels.y(row);
			let l = left;
			let r = right;
			if (shape.spire && y < top + shape.h * u * 0.45) {
				const k = (y - top) / (shape.h * u * 0.45);
				const mid = (left + right) / 2;
				l = mid - (right - left) / 2 * k;
				r = mid + (right - left) / 2 * k;
			} else if (shape.dome && y < top + 1.6 * u) {
				const k = Math.sqrt(pondClamp((y - top) / (1.6 * u)));
				const mid = (left + right) / 2;
				l = mid - (right - left) / 2 * k;
				r = mid + (right - left) / 2 * k;
			}
			for (let col = pixels.col(l); col <= pixels.col(r); col++) {
				if (0.62 > pondBayer(col, row)) {
					pixels.put(col, row, PondTone.dim);
				}
			}
		}
	}
}

/**
 * Glyph fireworks over Lake Zurich at midnight: shells rise from the water and burst into sparks of glyphs that cool
 * as they fall, leaving the sky empty between them. Each burst lights the water in its color. Tap the sky for more.
 */
export function pondFireworksScene(): IPondScene {
	const loop = 10;
	const rise = 0.8;
	const fade = 2.2;
	const tones = [PondTone.red, PondTone.orange, PondTone.yellow, PondTone.green, PondTone.blue, PondTone.purple, PondTone.warm];
	const scheduled: IShell[] = [
		{ at: 0.2, x: 0.32, apex: 0.32, tone: PondTone.blue, sparks: 58 },
		{ at: 1.6, x: 0.7, apex: 0.24, tone: PondTone.warm, sparks: 66 },
		{ at: 3.1, x: 0.5, apex: 0.4, tone: PondTone.purple, sparks: 54 },
		{ at: 4.6, x: 0.24, apex: 0.22, tone: PondTone.orange, sparks: 60 },
		{ at: 6.0, x: 0.64, apex: 0.36, tone: PondTone.green, sparks: 58 },
		{ at: 7.6, x: 0.4, apex: 0.26, tone: PondTone.red, sparks: 64 },
	];
	const launched: IShell[] = [];
	let horizonY = Number.POSITIVE_INFINITY;
	return {
		settle: 3.3,
		mood: 'cool',
		paint(frame) {
			const { u, width, horizon, top, reduced } = frame;
			horizonY = horizon;
			frame.stars(20, 151);
			paintZurich(frame, 6 * u);
			const cols = 58;
			const cell = width / cols;
			const rows = Math.ceil(horizon / cell);
			const heat = new Float32Array(cols * rows);
			const hue = new Uint8Array(cols * rows);
			const light = (x: number, y: number, amount: number, tone: number) => {
				const col = Math.floor(x / cell);
				const row = Math.floor(y / cell);
				if (col < 0 || col >= cols || row < 0 || row >= rows) {
					return;
				}
				amount *= 1 - pondSmooth(horizon - 8 * u, horizon - 2 * u, y);
				const i = row * cols + col;
				if (amount > heat[i]) {
					heat[i] = amount;
					hue[i] = tone;
				}
			};
			const sky = horizon - top;
			const burst = (shell: IShell, age0: number) => {
				if (age0 < 0 || age0 > rise + fade) {
					return;
				}
				const x0 = shell.tapped ? shell.x : shell.x * width;
				const apexY = shell.tapped ? shell.apex : top + shell.apex * sky;
				if (age0 < rise) {
					for (let k = 0; k < 6; k++) {
						const a = Math.max(0, age0 - k * 0.045);
						const p = 1 - Math.pow(1 - a / rise, 2);
						light(x0 + Math.sin(a * 9) * 0.3 * u, horizon + (apexY - horizon) * p, k === 0 ? 0.75 : 0.5 - k * 0.07, shell.tone);
					}
					return;
				}
				const age = age0 - rise;
				const life = age / fade;
				let brightness = 0;
				for (let i = 0; i < shell.sparks; i++) {
					const angle = (i + pondHash(i, shell.sparks, 3) * 0.4) / shell.sparks * TAU;
					const v = 22 * u * (0.28 + 0.82 * Math.pow(pondHash(i, shell.sparks, 4), 0.7));
					const drag = (1 - Math.exp(-age * 2.4)) / 2.4;
					const x = x0 + Math.cos(angle) * v * drag;
					const y = apexY + Math.sin(angle) * v * drag + 5 * u * age * age;
					const crackle = life > 0.55 && pondHash(i, Math.floor(age * 14), 5) < 0.4 ? 0 : 1;
					const amount = Math.pow(1 - life, 1.4) * crackle;
					light(x, y, amount, shell.tone);
					brightness += amount;
				}
				if (age < 0.12) {
					light(x0, apexY, 1, shell.tone);
				}
				const glow = brightness / shell.sparks;
				if (glow > 0.08) {
					frame.light(x0, 16 * u * glow, shell.tone, shell.tone, Math.min(1, glow * 1.4));
				}
			};
			const time = reduced ? 3.3 : frame.time;
			const t = ((time % loop) + loop) % loop;
			for (const shell of scheduled) {
				burst(shell, t - shell.at);
				burst(shell, t + loop - shell.at);
			}
			for (let i = launched.length - 1; i >= 0; i--) {
				const age = time - launched[i].at;
				if (age > rise + fade) {
					launched.splice(i, 1);
				} else {
					burst(launched[i], age);
				}
			}
			for (let i = 0; i < heat.length; i++) {
				const amount = heat[i];
				if (amount < 0.05) {
					continue;
				}
				const level = Math.min(fireGlyphs.length - 1, Math.floor(amount * fireGlyphs.length));
				const x = (i % cols + 0.5) * cell;
				const y = (Math.floor(i / cols) + 0.5) * cell;
				frame.glyph(fireGlyphs[level], x, y, cell * 1.1, amount > 0.82 ? PondTone.bright : hue[i], amount < 0.4, 600);
				frame.mark(x, y, hue[i]);
			}
		},
		tap(x, y, time) {
			if (launched.length > 6 || y > horizonY - 6) {
				return false;
			}
			launched.push({ at: time, x, apex: y, tone: tones[Math.floor(pondHash(Math.round(time * 10), 1, 7) * tones.length)], sparks: 56, tapped: true });
			return true;
		},
	};
}

// --- From the team

/**
 * Notes from the team: a few lights on the far shore, one for each note, where the team builds VS Code. Their light
 * reaches across the water.
 */
export function pondTeamScene(count: number): IPondScene {
	return {
		pixel: 0.7,
		settle: 2,
		mood: 'warm',
		paint(frame) {
			const { u, horizon, width, pixels, reduced } = frame;
			frame.stars(60, 173);
			for (let i = 0; i < count; i++) {
				const x = width * (0.3 + 0.4 * (count > 1 ? i / (count - 1) : 0.5)) + (i % 2 ? 3 : -2) * u;
				const y = horizon - (2.4 + 1.2 * (i % 2)) * u;
				const appear = reduced ? 1 : pondEaseOut((frame.t - 0.2 - i * 0.25) / 0.8);
				if (appear <= 0) {
					continue;
				}
				const flicker = reduced ? 1 : 0.92 + 0.08 * Math.sin(frame.time * 3.1 + i * 2);
				pixels.disk(x, y, 1.5 * u * appear, d => d < 0.6 ? PondTone.warm : PondTone.rim);
				pixels.disk(x, y, 3.6 * u * appear, (d, col, row) => !pixels.at(col, row) && (1 - d) * 0.4 > pondBayer(col, row) ? PondTone.haze : 0);
				frame.light(x, 3.4 * u * appear * flicker, PondTone.warm, PondTone.rim, 0.9);
			}
		},
	};
}
