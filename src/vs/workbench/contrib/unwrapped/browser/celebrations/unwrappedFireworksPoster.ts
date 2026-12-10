/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { unwrappedShareHashtag } from '../unwrappedPresentation.js';
import { IUnwrappedColors, IUnwrappedYear, UnwrappedPoster, unwrappedRandom } from './unwrappedCelebration.js';
import { fireworksCode, fireworksPalette, IFireworksCell, IFireworksPalette } from './unwrappedFireworksShow.js';
import { FireworksFormationBuilder, fireworksMix, fireworksOpaque, IFireworksRun } from './unwrappedFireworksSky.js';

const posterWidth = 1080;
const posterHeight = 1920;
const line = 44;
const gutter = 92;
const left = gutter + 40;
/** Numerals shorter than this are crisp text in their color: on a poster seen small, code that size reads as noise. */
const crispBelow = 160;

interface IPosterContext {
	readonly context: CanvasRenderingContext2D;
	readonly builder: FireworksFormationBuilder;
	readonly colors: IUnwrappedColors;
	readonly palette: IFireworksPalette;
	readonly code: (index: number) => IFireworksCell | undefined;
	readonly codeFont: string;
	readonly uiFont: string;
	readonly highlight: string;
}

/**
 * The share image for Fireworks: the editor as a night sky, the year and every total made of highlighted code, the
 * verdict, and a few bursts frozen mid-air. Like every shared image it shows only the year's totals, the top language
 * and the verdict's title, never project, model, tool or repository names.
 */
export function fireworksPoster(year: IUnwrappedYear, codeFont: string, uiFont: string, logo: HTMLImageElement): UnwrappedPoster {
	return (canvas, colors) => drawPoster(canvas, colors, year, codeFont, uiFont, logo);
}

function drawPoster(canvas: HTMLCanvasElement, colors: IUnwrappedColors, year: IUnwrappedYear, codeFont: string, uiFont: string, logo: HTMLImageElement): void {
	canvas.width = posterWidth;
	canvas.height = posterHeight;
	const context = canvas.getContext('2d');
	if (!context) {
		return;
	}
	const palette = fireworksPalette(colors);
	const background = fireworksOpaque(colors.background);
	const poster: IPosterContext = {
		context,
		builder: new FireworksFormationBuilder(canvas.ownerDocument, codeFont),
		colors,
		palette,
		code: fireworksCode(year, palette),
		codeFont,
		uiFont,
		highlight: colors.highContrast ? palette.foreground : fireworksMix(background, palette.inks[0], colors.kind === 'dark' ? 0.42 : 0.3),
	};
	drawSky(poster, background);
	drawBursts(poster, year.year);

	context.textAlign = 'left';
	context.textBaseline = 'alphabetic';
	context.font = `600 38px ${uiFont}`;
	context.fillStyle = colors.highContrast ? palette.foreground : palette.inks[0];
	// The logo is drawn only once it has loaded; the kit loads it so it never taints the canvas.
	const hasLogo = logo.complete && logo.naturalWidth > 0;
	if (hasLogo) {
		context.drawImage(logo, left, 155, 44, 44);
	}
	context.fillText(localize('unwrapped.fireworks.poster.brand', "VS Code Unwrapped"), hasLogo ? left + 58 : left, 190);

	drawValue(poster, String(year.year), 340, left, 232, 0, palette.inks[0], posterWidth - left - 170);

	const heading = year.verdict ? localize('unwrapped.fireworks.finale.verdict', "You're {0}.", year.verdict.title) : localize('unwrapped.fireworks.finale.title', "Happy coding!");
	let headingSize = 78;
	context.font = `600 ${headingSize}px ${uiFont}`;
	const room = posterWidth - left - 60;
	const headingWidth = context.measureText(heading).width;
	if (headingWidth > room) {
		headingSize = Math.floor(headingSize * room / headingWidth);
		context.font = `600 ${headingSize}px ${uiFont}`;
	}
	context.fillStyle = palette.foreground;
	context.fillText(heading, left, 680);

	const [hero, ...rest] = year.finale;
	let top = 760;
	if (hero) {
		top += drawValue(poster, hero.value, 260, left, top, 400, palette.inks[0]);
		drawLabel(poster, hero.label, left, top + 50);
		top += 110;
	}
	const column = (posterWidth - left - 40) / 2;
	rest.slice(0, 4).forEach((stat, i) => {
		const x = left + (i % 2) * column;
		const y = top + Math.floor(i / 2) * 262;
		const height = drawValue(poster, stat.value, 150, x, y, 800 + i * 211, palette.inks[(i + 1) % palette.inks.length], column - 40);
		drawLabel(poster, stat.label, x, y + height + 46);
	});

	drawLaunchLine(poster);
}

function drawSky(poster: IPosterContext, background: string): void {
	const { context, colors, palette } = poster;
	if (colors.highContrast) {
		context.fillStyle = background;
	} else {
		const deep = colors.kind === 'dark' ? fireworksMix(background, '#000000', 0.42) : fireworksMix(background, palette.foreground, 0.05);
		const gradient = context.createLinearGradient(0, 0, 0, posterHeight);
		gradient.addColorStop(0, deep);
		gradient.addColorStop(0.7, fireworksMix(deep, background, 0.7));
		gradient.addColorStop(1, background);
		context.fillStyle = gradient;
	}
	context.fillRect(0, 0, posterWidth, posterHeight);
	context.font = `22px ${poster.codeFont}`;
	context.textAlign = 'right';
	context.textBaseline = 'middle';
	const rows = Math.floor(posterHeight / line);
	for (let row = 0; row < rows; row++) {
		const active = row === rows - 3;
		context.globalAlpha = active || colors.highContrast ? 1 : colors.kind === 'dark' ? 0.42 : 0.55;
		context.fillStyle = active ? palette.foreground : fireworksOpaque(colors.lineNumber);
		context.fillText(String(row + 1), gutter - 26, row * line + line / 2);
	}
	context.globalAlpha = 1;
}

/** A few bursts frozen mid-air: a ring of carets and two rings of bits. Decoration only; they carry no numbers. */
function drawBursts(poster: IPosterContext, seed: number): void {
	const { context, colors, palette } = poster;
	const random = unwrappedRandom(seed);
	const bursts = [{ x: 910, y: 118, r: 92 }, { x: 905, y: 1665, r: 115 }, { x: 465, y: 1638, r: 94 }];
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	bursts.forEach((burst, b) => {
		const carets = 20;
		for (let k = 0; k < carets; k++) {
			const angle = k / carets * Math.PI * 2 + b;
			context.fillStyle = k % 2 ? palette.cursor : palette.inks[k % palette.inks.length];
			context.fillRect(burst.x + Math.cos(angle) * burst.r * 1.15 - 2, burst.y + Math.sin(angle) * burst.r * 1.15 - 14, 4, 28);
		}
		for (let k = 0; k < 90; k++) {
			const angle = random() * Math.PI * 2;
			const distance = burst.r * (0.25 + 0.75 * Math.sqrt(random()));
			const ink = palette.inks[(b + k) % palette.inks.length];
			context.globalAlpha = colors.highContrast ? 1 : 0.45 + 0.55 * distance / burst.r;
			context.font = `600 ${Math.round(18 + 10 * random())}px ${poster.codeFont}`;
			context.fillStyle = ink;
			context.fillText(random() < 0.5 ? '0' : '1', burst.x + Math.cos(angle) * distance, burst.y + Math.sin(angle) * distance);
		}
	});
	context.globalAlpha = 1;
}

/**
 * Draws a value with its numerals made of highlighted code, or crisp in `ink` when they are small, and its units as
 * crisp text on the same baseline. Returns the height of its ink.
 */
function drawValue(poster: IPosterContext, text: string, fontSize: number, x: number, top: number, offset: number, ink: string, maxWidth = posterWidth - x - 60): number {
	const { context, builder, palette, colors, codeFont } = poster;
	const measured = layoutParts(poster, text, fontSize, true).filter(part => part.numeral).map(part => builder.measure(part.text, fontSize));
	const ascent = Math.max(0, ...measured.map(metrics => metrics.ascent));
	const height = Math.max(0, ...measured.map(metrics => metrics.height));
	const crisp = height < crispBelow;
	const parts = layoutParts(poster, text, fontSize, !crisp);
	const width = parts.reduce((end, part) => Math.max(end, part.x + part.width), 0);
	if (width > maxWidth) {
		return drawValue(poster, text, Math.floor(fontSize * maxWidth / width), x, top, offset, ink, maxWidth);
	}
	const numerals = parts.filter(part => part.numeral);
	if (!numerals.length) {
		// Words only, like a language's name: as tall as the numerals' capitals, but never wider than the room.
		const wordWidth = builder.measureWord(text, fontSize * 0.62, codeFont);
		const size = Math.floor(fontSize * 0.62 * Math.min(1, maxWidth / Math.max(1, wordWidth)));
		context.font = `600 ${size}px ${codeFont}`;
		context.textAlign = 'left';
		context.textBaseline = 'alphabetic';
		context.fillStyle = palette.syntax.type;
		context.fillText(text, x, top + size * 0.76);
		return Math.round(size * 0.8);
	}
	if (crisp) {
		context.textAlign = 'left';
		context.textBaseline = 'alphabetic';
		for (const part of parts) {
			if (part.numeral || part.text.trim()) {
				context.font = `600 ${part.size}px ${codeFont}`;
				context.fillStyle = part.numeral ? ink : palette.foreground;
				context.fillText(part.text, x + part.x, top + ascent);
			}
		}
		return height;
	}
	const runs: IFireworksRun[] = numerals.map(part => ({ text: part.text, x: part.x }));
	const charSize = Math.max(12, fontSize * 0.06);
	const formation = builder.build(runs, fontSize, x, top, 1, charSize, charSize);
	const weight = colors.kind === 'light' || colors.kind === 'hcLight' ? 700 : 600;
	context.font = `${weight} ${formation.charSize}px ${codeFont}`;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	formation.cells.forEach((cell, k) => {
		context.fillStyle = poster.highlight;
		context.fillRect(cell.x - formation.cellWidth / 2 - 0.5, cell.y - formation.cellHeight / 2 - 0.5, formation.cellWidth + 1, formation.cellHeight + 1);
		const glyph = poster.code(offset + k);
		if (glyph) {
			context.fillStyle = colors.highContrast ? fireworksOpaque(colors.background) : glyph.color;
			context.fillText(glyph.char, cell.x, cell.y);
		}
	});
	context.textAlign = 'left';
	context.textBaseline = 'alphabetic';
	for (const part of parts) {
		if (!part.numeral && part.text.trim()) {
			context.font = `600 ${part.size}px ${codeFont}`;
			context.fillStyle = palette.foreground;
			context.fillText(part.text, x + part.x, top + ascent);
		}
	}
	return formation.bottom - formation.top;
}

interface IPart {
	readonly text: string;
	readonly numeral: boolean;
	readonly x: number;
	readonly width: number;
	readonly size: number;
}

function layoutParts(poster: IPosterContext, text: string, fontSize: number, tracked: boolean): IPart[] {
	const unitSize = Math.round(fontSize * 0.34);
	const parts: IPart[] = [];
	let x = 0;
	for (const match of text.matchAll(/(?<numeral>\d(?:[\d.,:]*\d)?)|(?<other>\D+)/g)) {
		const part = match[0];
		if (match.groups?.numeral) {
			const width = poster.builder.measure(part, fontSize, tracked).width;
			parts.push({ text: part, numeral: true, x, width, size: fontSize });
			x += width;
		} else {
			const gap = parts[parts.length - 1]?.numeral ? fontSize * 0.04 : 0;
			const width = poster.builder.measureWord(part, unitSize, poster.codeFont);
			parts.push({ text: part, numeral: false, x: x + gap, width, size: unitSize });
			x += gap + width;
		}
	}
	return parts;
}

function drawLabel(poster: IPosterContext, text: string, x: number, y: number): void {
	const { context, palette, uiFont } = poster;
	context.font = `34px ${uiFont}`;
	context.textAlign = 'left';
	context.textBaseline = 'alphabetic';
	context.fillStyle = palette.muted;
	context.fillText(text, x, y);
}

/** The editor's current line at the foot of the sky: the caret, and the hashtag waiting as ghost text. */
function drawLaunchLine(poster: IPosterContext): void {
	const { context, colors, palette, codeFont } = poster;
	const rows = Math.floor(posterHeight / line);
	const top = (rows - 3) * line;
	if (colors.highContrast) {
		context.fillStyle = fireworksOpaque(colors.border);
		context.fillRect(gutter - 8, top, posterWidth, 2);
		context.fillRect(gutter - 8, top + line - 2, posterWidth, 2);
	} else {
		context.globalAlpha = colors.kind === 'dark' ? 0.06 : 0.045;
		context.fillStyle = palette.foreground;
		context.fillRect(0, top, posterWidth, line);
		context.globalAlpha = 1;
	}
	context.fillStyle = palette.cursor;
	context.fillRect(left, top + 7, 3, line - 14);
	context.font = `26px ${codeFont}`;
	context.textAlign = 'left';
	context.textBaseline = 'middle';
	context.fillStyle = colors.ghost;
	context.fillText(unwrappedShareHashtag, left + 10, top + line / 2 + 1);
}
