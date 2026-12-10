/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';
import { unwrappedCardHeight, unwrappedCardWidth } from './unwrappedMotifs.js';
import { IUnwrappedStat, unwrappedShareHashtag } from './unwrappedPresentation.js';
import { wrapUnwrappedText } from './unwrappedImageExport.js';

/** The last page of the story, as people share it: 9:16, the size stories use. */
export const unwrappedStoryImageWidth = 1080;
export const unwrappedStoryImageHeight = 1920;

const uiFont = '"Segoe WPC", "Segoe UI", system-ui, -apple-system, sans-serif';

/** The theme colors the shared image is drawn with. */
export interface IUnwrappedStoryPalette {
	readonly accent: string;
	readonly fg: string;
	readonly muted: string;
	readonly lineNumber: string;
	/** The colors of the finale's cursors, one per line, in order. */
	readonly inks: readonly string[];
}

export interface IUnwrappedStoryImage {
	/** The product name at the top, as on the card. */
	readonly brand: string;
	readonly eyebrow: string;
	readonly title: string;
	readonly caption?: string;
	/** Totals and language names only, never projects, models or tools. */
	readonly stats: readonly IUnwrappedStat[];
	readonly palette: IUnwrappedStoryPalette;
	readonly background: string;
	readonly logo?: HTMLImageElement;
}

/**
 * Draws the closing card of the story at 1080 by 1920, with the same text and layout as the page: the totals as lines in
 * an editor, each ending in the colored cursor that typed it, so what people preview on the card is what they share.
 */
export function renderUnwrappedStoryImage(canvas: HTMLCanvasElement, image: IUnwrappedStoryImage): void {
	canvas.width = unwrappedStoryImageWidth;
	canvas.height = unwrappedStoryImageHeight;
	const context = canvas.getContext('2d');
	if (!context) {
		throw new Error('Canvas is unavailable');
	}
	const scale = unwrappedStoryImageWidth / unwrappedCardWidth;
	const offsetY = (unwrappedStoryImageHeight - unwrappedCardHeight * scale) / 2;
	const { palette } = image;

	context.fillStyle = image.background;
	context.fillRect(0, 0, canvas.width, canvas.height);
	const gradient = context.createRadialGradient(0, 0, 0, 0, 0, canvas.width * 1.1);
	gradient.addColorStop(0, palette.accent);
	gradient.addColorStop(1, 'transparent');
	context.globalAlpha = 0.16;
	context.fillStyle = gradient;
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.globalAlpha = 1;

	const u = (value: number) => value * scale;
	const logo = image.logo?.complete && image.logo.naturalWidth ? image.logo : undefined;

	// The product name, where the card shows it, so a cropped share still reads as VS Code.
	context.textBaseline = 'middle';
	context.fillStyle = palette.muted;
	context.font = `${u(12)}px ${uiFont}`;
	if (logo) {
		context.drawImage(logo, u(18), offsetY + u(24), u(16), u(16));
	}
	context.fillText(image.brand, u(logo ? 41 : 18), offsetY + u(32));

	// The words sit straight on the card, in the middle, where the page puts them.
	const x = u(36);
	const right = u(unwrappedCardWidth - 36);
	const textWidth = right - x;
	context.font = `600 ${u(40)}px ${uiFont}`;
	const titleLines = wrapUnwrappedText(image.title, text => context.measureText(text).width, textWidth);
	context.font = `${u(17)}px ${uiFont}`;
	const captionLines = image.caption ? wrapUnwrappedText(image.caption, text => context.measureText(text).width, textWidth) : [];
	const statsHeight = image.stats.length ? 26 + image.stats.length * (19.6 + 11) - 11 : 0;
	// Card units, matching unwrapped.css: eyebrow and gap, title lines, caption, totals, then the sign.
	const blockHeight = 15.4 + 8 + titleLines.length * 44.8 + (captionLines.length ? 8 + captionLines.length * 23.8 : 0) + statsHeight + 26 + 18;
	let y = offsetY + u((unwrappedCardHeight - blockHeight) / 2);
	context.textBaseline = 'top';
	context.fillStyle = palette.muted;
	context.font = `${u(11)}px ${uiFont}`;
	context.letterSpacing = `${u(1)}px`;
	context.fillText(image.eyebrow.toLocaleUpperCase(), x, y);
	context.letterSpacing = '0px';
	y += u(15.4 + 8);
	context.fillStyle = palette.fg;
	context.font = `600 ${u(40)}px ${uiFont}`;
	for (const line of titleLines) {
		context.fillText(line, x, y + u(2));
		y += u(44.8);
	}
	if (captionLines.length) {
		y += u(8);
		context.fillStyle = palette.accent;
		context.font = `${u(17)}px ${uiFont}`;
		for (const line of captionLines) {
			context.fillText(line, x, y + u(2));
			y += u(23.8);
		}
	}
	// The totals, one line each, with line numbers in the gutter and the cursor that typed each line at its end.
	const mono = EDITOR_FONT_DEFAULTS.fontFamily;
	if (image.stats.length) {
		y += u(26);
	}
	image.stats.forEach((stat, index) => {
		context.font = `${u(12)}px ${mono}`;
		context.fillStyle = palette.lineNumber;
		const number = String(index + 1);
		context.fillText(number, x - u(10) - context.measureText(number).width, y + u(3.5));
		context.font = `600 ${u(14)}px ${uiFont}`;
		const valueWidth = context.measureText(stat.value).width;
		context.fillStyle = palette.fg;
		context.fillText(stat.value, right - valueWidth, y + u(2));
		context.fillStyle = palette.inks[index % palette.inks.length] ?? palette.fg;
		context.fillRect(right + u(1), y + u(2.5), u(2), u(14));
		context.font = `${u(14)}px ${uiFont}`;
		const labelWidth = context.measureText(stat.label).width;
		context.fillStyle = palette.muted;
		context.fillText(stat.label, x, y + u(2));
		// The same dotted leader the page draws between a label and its value.
		context.globalAlpha = 0.3;
		context.fillStyle = palette.fg;
		for (let dot = x + labelWidth + u(8); dot < right - valueWidth - u(10); dot += u(3)) {
			context.fillRect(dot, y + u(14.5), u(1), u(1));
		}
		context.globalAlpha = 1;
		y += u(19.6 + 11);
	});
	y += u(image.stats.length ? 26 - 11 : 26);
	if (logo) {
		context.drawImage(logo, x, y, u(18), u(18));
	}
	context.fillStyle = palette.muted;
	context.font = `${u(13)}px ${uiFont}`;
	context.fillText(unwrappedShareHashtag, logo ? x + u(26) : x, y + u(2));
}
