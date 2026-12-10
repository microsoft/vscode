/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { unwrappedRandom } from './unwrappedCelebration.js';
import { ICrowdPoint, ICrowdRect } from './unwrappedCrowdScene.js';

/** A label beside the calendar: a month's name above its first week, or a weekday's name beside its row. */
export interface ICrowdMonthMark {
	readonly label: string;
	readonly x: number;
	readonly y: number;
}

/** The year as a contribution graph: one column per week, one row per weekday, two bands on narrow stages. */
export interface ICrowdCalendar {
	/** Where each day of the year sits, by day index. */
	readonly cells: readonly ICrowdPoint[];
	/** Month names above their first week. */
	readonly months: readonly ICrowdMonthMark[];
	/** Weekday names beside every other row, when there is room. */
	readonly weekdays: readonly ICrowdMonthMark[];
	/** The space the grid and its labels take. */
	readonly rect: ICrowdRect;
	/** The cursor size that fits a cell. */
	readonly scale: number;
	readonly cellWidth: number;
	readonly rowHeight: number;
}

/**
 * Lays out the year's calendar inside `area`, centered vertically: 53 weeks across and 7 weekdays down like a
 * contribution graph, with month names on top and weekday names on the left. Narrow stages split the year into two
 * bands, January to June and July to December. `caret` is the height of a resting cursor.
 */
export function crowdCalendar(year: number, dayCount: number, area: ICrowdRect, caret: number, unit: number): ICrowdCalendar {
	const offset = new Date(year, 0, 1).getDay();
	const weeks = Math.ceil((dayCount + offset) / 7);
	const bands = area.width < 720 ? 2 : 1;
	const columns = Math.ceil(weeks / bands);
	const labelHeight = Math.round(18 * unit);
	const bandGap = Math.round(10 * unit);
	const weekdayColumn = area.width >= 720 ? Math.round(34 * unit) : 0;
	const cellWidth = (area.width - weekdayColumn) / columns;
	const rowHeight = Math.max(caret * 0.7, Math.min(cellWidth * 1.15, caret * 2, (area.height - bands * labelHeight - (bands - 1) * bandGap) / (7 * bands)));
	const bandHeight = labelHeight + 7 * rowHeight;
	const height = bands * bandHeight + (bands - 1) * bandGap;
	const top = area.y + Math.max(0, (area.height - height) / 2);
	const gridX = area.x + weekdayColumn;
	const bandTop = (band: number) => top + band * (bandHeight + bandGap) + labelHeight;
	const cells: ICrowdPoint[] = [];
	for (let day = 0; day < dayCount; day++) {
		const slot = day + offset;
		const week = Math.floor(slot / 7);
		const band = Math.min(bands - 1, Math.floor(week / columns));
		cells.push({
			x: gridX + (week - band * columns + 0.5) * cellWidth,
			y: bandTop(band) + (slot % 7 + 0.5) * rowHeight,
		});
	}
	const months: ICrowdMonthMark[] = [];
	for (let month = 0; month < 12; month++) {
		const date = new Date(year, month, 1);
		const day = Math.round((date.getTime() - new Date(year, 0, 1).getTime()) / 86_400_000);
		if (day >= dayCount) {
			break;
		}
		const week = Math.floor((day + offset) / 7);
		const band = Math.min(bands - 1, Math.floor(week / columns));
		months.push({ label: date.toLocaleDateString(undefined, { month: 'short' }), x: gridX + (week - band * columns) * cellWidth, y: bandTop(band) - labelHeight * 0.35 });
	}
	const weekdays: ICrowdMonthMark[] = [];
	if (weekdayColumn) {
		// Monday, Wednesday and Friday, like a contribution graph. January 4, 1970 was a Sunday.
		for (const row of [1, 3, 5]) {
			weekdays.push({ label: new Date(1970, 0, 4 + row).toLocaleDateString(undefined, { weekday: 'short' }), x: area.x, y: bandTop(0) + (row + 0.5) * rowHeight + 4 * unit });
		}
	}
	const scale = Math.min(1.4, rowHeight * 0.64 / caret, cellWidth * 1.4 / caret);
	return { cells, months, weekdays, rect: { x: area.x, y: top, width: area.width, height }, scale, cellWidth, rowHeight };
}

function inside(point: ICrowdPoint, rect: ICrowdRect): boolean {
	return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}

/**
 * Spots for a loose crowd: spread over `area`, clear of the text in `avoid`, sorted left to right so the crowd's months
 * run across the stage. Deterministic for a given seed, so stills always match.
 */
export function crowdAudience(count: number, area: ICrowdRect, avoid: readonly ICrowdRect[], seed: number): ICrowdPoint[] {
	if (count <= 0 || area.width <= 0 || area.height <= 0) {
		return [];
	}
	const free = (step: number) => {
		const cells: ICrowdPoint[] = [];
		const rowStep = step * 0.9;
		for (let row = 0, y = area.y + rowStep / 2; y < area.y + area.height; y += rowStep, row++) {
			for (let x = area.x + (row % 2 ? step : step / 2); x < area.x + area.width; x += step) {
				const point = { x, y };
				if (!avoid.some(rect => inside(point, rect))) {
					cells.push(point);
				}
			}
		}
		return cells;
	};
	// The largest spacing that still seats everyone, with a little spare room so the spread looks natural.
	let low = 4;
	let high = Math.max(8, Math.sqrt(area.width * area.height / count) * 1.6);
	for (let i = 0; i < 18; i++) {
		const middle = (low + high) / 2;
		if (free(middle).length >= count * 1.12) {
			low = middle;
		} else {
			high = middle;
		}
	}
	const cells = free(low);
	const random = unwrappedRandom(seed);
	const picked: ICrowdPoint[] = [];
	const stride = cells.length / count;
	for (let i = 0; i < count && cells.length; i++) {
		const cell = cells[Math.min(cells.length - 1, Math.floor(i * stride + random() * stride * 0.6))];
		picked.push({ x: cell.x + (random() - 0.5) * low * 0.5, y: cell.y + (random() - 0.5) * low * 0.4 });
	}
	return picked.sort((a, b) => a.x - b.x);
}

/** Points evenly around an ellipse, clockwise from the top. */
export function crowdRing(count: number, center: ICrowdPoint, radiusX: number, radiusY: number): ICrowdPoint[] {
	const points: ICrowdPoint[] = [];
	for (let i = 0; i < count; i++) {
		const angle = -Math.PI / 2 + i / Math.max(1, count) * Math.PI * 2;
		points.push({ x: center.x + Math.cos(angle) * radiusX, y: center.y + Math.sin(angle) * radiusY });
	}
	return points;
}

/**
 * Points evenly spaced along a spiral that winds clockwise out from `inner` to `outer`, starting at the top, so a
 * crowd in date order winds out from January to December.
 */
export function crowdSpiral(count: number, center: ICrowdPoint, inner: number, outer: number, turns: number, squash = 1): ICrowdPoint[] {
	const samples = 2000;
	const sweep = turns * Math.PI * 2;
	const at = (t: number) => {
		const angle = -Math.PI / 2 + t * sweep;
		const radius = inner + (outer - inner) * t;
		return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius * squash };
	};
	const lengths = [0];
	let previous = at(0);
	for (let i = 1; i <= samples; i++) {
		const point = at(i / samples);
		lengths.push(lengths[i - 1] + Math.hypot(point.x - previous.x, point.y - previous.y));
		previous = point;
	}
	const total = lengths[samples];
	const points: ICrowdPoint[] = [];
	let sample = 0;
	for (let i = 0; i < count; i++) {
		const target = total * i / Math.max(1, count - 1);
		while (sample < samples && lengths[sample + 1] < target) {
			sample++;
		}
		points.push(at(sample / samples));
	}
	return points;
}

/** An icon the crowd can form: the VS Code logo, or one drawn after the codicons (save, commit and merge). */
export type CrowdIcon = 'logo' | 'save' | 'commit' | 'merge';

/** The VS Code logo's silhouette, from media/vscode-icon.svg, in its 96 by 96 box. */
const logoPath = 'M65.566 89.4264C66.889 89.9418 68.3976 89.9087 69.7329 89.2662L87.0271 80.9446C88.8444 80.0701 90 78.231 90 76.2132V19.7872C90 17.7695 88.8444 15.9303 87.0271 15.0559L69.7329 6.73395C67.9804 5.89069 65.9295 6.09724 64.3914 7.21543C64.1716 7.37517 63.9624 7.55352 63.7659 7.75007L30.6583 37.9548L16.2372 27.0081C14.8948 25.9891 13.0171 26.0726 11.7702 27.2067L7.14495 31.4141C5.61986 32.8014 5.61811 35.2007 7.14117 36.5902L19.6476 48.0001L7.14117 59.4099C5.61811 60.7995 5.61986 63.1988 7.14495 64.5861L11.7702 68.7934C13.0171 69.9276 14.8948 70.0111 16.2372 68.9921L30.6583 58.0453L63.7659 88.2501C64.2897 88.7741 64.9046 89.1688 65.566 89.4264ZM69.0128 28.9311L43.8917 48.0001L69.0128 67.069V28.9311Z';

/** Fills an icon into a `size` square at the origin of `context`, for sampling into points. */
export function drawCrowdIcon(context: CanvasRenderingContext2D, icon: CrowdIcon, size: number): void {
	const u = size / 100;
	context.save();
	if (icon === 'logo') {
		context.scale(size / 96, size / 96);
		context.fill(new Path2D(logoPath), 'evenodd');
		context.restore();
		return;
	}
	context.scale(u, u);
	if (icon === 'save') {
		// The body with its clipped corner, then the shutter and the label cut out of it.
		context.beginPath();
		context.moveTo(10, 4);
		context.lineTo(78, 4);
		context.lineTo(96, 22);
		context.lineTo(96, 88);
		context.quadraticCurveTo(96, 96, 88, 96);
		context.lineTo(12, 96);
		context.quadraticCurveTo(4, 96, 4, 88);
		context.lineTo(4, 12);
		context.quadraticCurveTo(4, 4, 12, 4);
		context.closePath();
		context.fill();
		context.globalCompositeOperation = 'destination-out';
		context.fillRect(24, 4, 46, 28);
		context.fillRect(18, 56, 64, 30);
		context.globalCompositeOperation = 'source-over';
		context.fillRect(54, 10, 10, 18);
	} else if (icon === 'commit') {
		// A commit: a ring on a line.
		context.lineWidth = 13;
		context.lineCap = 'round';
		context.strokeStyle = context.fillStyle;
		context.beginPath();
		context.moveTo(6, 50);
		context.lineTo(28, 50);
		context.moveTo(72, 50);
		context.lineTo(94, 50);
		context.stroke();
		context.beginPath();
		context.arc(50, 50, 21, 0, Math.PI * 2);
		context.stroke();
	} else {
		// Two commits on the left joined by a line, and a branch curving in from the right.
		context.lineWidth = 11;
		context.lineCap = 'round';
		context.strokeStyle = context.fillStyle;
		context.beginPath();
		context.moveTo(26, 28);
		context.lineTo(26, 72);
		context.moveTo(26, 30);
		context.bezierCurveTo(26, 58, 50, 62, 66, 62);
		context.stroke();
		for (const [x, y] of [[26, 18], [26, 82], [76, 62]]) {
			context.beginPath();
			context.arc(x, y, 13, 0, Math.PI * 2);
			context.fill();
		}
	}
	context.restore();
}

/**
 * Samples a shape drawn by `draw` into a `width` by `height` area: as many grid points inside it as fit `count`
 * cursors, spaced wider vertically because cursors are tall. Returns the points sorted left to right, and the spacing.
 */
export function crowdShape(width: number, height: number, count: number, draw: (context: CanvasRenderingContext2D) => void): { readonly points: ICrowdPoint[]; readonly step: number } {
	const canvas = DOM.$<HTMLCanvasElement>('canvas');
	canvas.width = Math.max(1, Math.ceil(width));
	canvas.height = Math.max(1, Math.ceil(height));
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context || count <= 0) {
		return { points: [], step: 0 };
	}
	context.fillStyle = '#fff';
	draw(context);
	const alpha = context.getImageData(0, 0, canvas.width, canvas.height).data;
	const filled = (x: number, y: number) => {
		const px = Math.round(x);
		const py = Math.round(y);
		return px >= 0 && py >= 0 && px < canvas.width && py < canvas.height && alpha[(py * canvas.width + px) * 4 + 3] > 120;
	};
	const sample = (step: number) => {
		const points: ICrowdPoint[] = [];
		const rowStep = step * 1.7;
		for (let row = 0, y = rowStep / 2; y < canvas.height; y += rowStep, row++) {
			for (let x = (row % 2 ? step : step / 2); x < canvas.width; x += step) {
				if (filled(x, y)) {
					points.push({ x, y });
				}
			}
		}
		return points;
	};
	// The tightest spacing that still has a cursor for every point.
	let low = 1;
	let high = Math.max(4, Math.max(width, height) / 2);
	for (let i = 0; i < 20; i++) {
		const middle = (low + high) / 2;
		if (sample(middle).length > count) {
			low = middle;
		} else {
			high = middle;
		}
	}
	const points = sample(high).sort((a, b) => a.x - b.x || a.y - b.y);
	return { points, step: high };
}
