/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';
import { IUnwrappedGlyph, UnwrappedPalette, unwrappedCardHeight, unwrappedCardWidth, unwrappedCellHeight, unwrappedCellWidth, unwrappedCols, unwrappedRows } from './unwrappedField.js';
import { IUnwrappedStat, unwrappedShareHashtag } from './unwrappedPresentation.js';
import { unwrappedFrameScene } from './unwrappedScenes.js';
import { wrapUnwrappedText } from './unwrappedImageExport.js';

/** The last page of the story, as people share it: 9:16, the size stories use. */
export const unwrappedStoryImageWidth = 1080;
export const unwrappedStoryImageHeight = 1920;

const uiFont = '"Segoe WPC", "Segoe UI", system-ui, -apple-system, sans-serif';

export interface IUnwrappedStoryImage {
	/** The product name at the top, as on the card. */
	readonly brand: string;
	readonly eyebrow: string;
	readonly title: string;
	readonly caption?: string;
	/** Totals and language names only, never projects, models or tools. */
	readonly stats: readonly IUnwrappedStat[];
	readonly palette: UnwrappedPalette;
	readonly background: string;
	readonly logo?: HTMLImageElement;
}

/**
 * Draws the closing card of the story at 1080 by 1920, from the same frame of bits and the same text as the page, so
 * what people preview on the card is what they share.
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
	for (const [x, y, strength] of [[0, 0, 0.22], [canvas.width, canvas.height, 0.16]] as const) {
		const gradient = context.createRadialGradient(x, y, 0, x, y, canvas.width * 1.1);
		gradient.addColorStop(0, palette.accent);
		gradient.addColorStop(1, 'transparent');
		context.globalAlpha = strength;
		context.fillStyle = gradient;
		context.fillRect(0, 0, canvas.width, canvas.height);
	}
	context.globalAlpha = 1;

	// The frame of bits that spells HAPPY CODING!, exactly as the page draws it once it settles, in the same rows.
	const scene = unwrappedFrameScene({ top: 5, bottom: unwrappedRows - 3 });
	const glyph: IUnwrappedGlyph = { ch: '', a: 0, tone: 'accent' };
	context.font = `${(unwrappedCellHeight - 2) * scale}px ${EDITOR_FONT_DEFAULTS.fontFamily}`;
	context.textBaseline = 'top';
	for (let r = 0; r < unwrappedRows; r++) {
		for (let c = 0; c < unwrappedCols; c++) {
			if (scene.glyph(c, r, scene.settle, glyph, { pointer: undefined, reduced: true })) {
				context.globalAlpha = glyph.a;
				context.fillStyle = palette[glyph.tone];
				context.fillText(glyph.ch, (c * unwrappedCellWidth + 0.5) * scale, offsetY + (r * unwrappedCellHeight + 1) * scale);
			}
		}
	}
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

	// The words sit straight on the card inside the frame, where the page puts them.
	const x = u(36);
	const right = u(unwrappedCardWidth - 36);
	const textWidth = right - x;
	let y = offsetY + u(90);
	context.textBaseline = 'top';
	context.fillStyle = palette.muted;
	context.font = `${u(11)}px ${uiFont}`;
	context.letterSpacing = `${u(1)}px`;
	context.fillText(image.eyebrow.toLocaleUpperCase(), x, y);
	context.letterSpacing = '0px';
	y += u(15.4 + 8);
	context.fillStyle = palette.fg;
	context.font = `600 ${u(40)}px ${uiFont}`;
	for (const line of wrapUnwrappedText(image.title, text => context.measureText(text).width, textWidth)) {
		context.fillText(line, x, y + u(2));
		y += u(44.8);
	}
	if (image.caption) {
		y += u(8);
		context.fillStyle = palette.accent;
		context.font = `${u(17)}px ${uiFont}`;
		for (const line of wrapUnwrappedText(image.caption, text => context.measureText(text).width, textWidth)) {
			context.fillText(line, x, y + u(2));
			y += u(23.8);
		}
	}
	y += u(28);
	for (const stat of image.stats) {
		context.font = `600 ${u(14)}px ${uiFont}`;
		const valueWidth = context.measureText(stat.value).width;
		context.fillStyle = palette.fg;
		context.fillText(stat.value, right - valueWidth, y + u(2));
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
		y += u(19.6 + 12);
	}
	y += u(28 - 12);
	if (logo) {
		context.drawImage(logo, x, y, u(18), u(18));
	}
	context.fillStyle = palette.muted;
	context.font = `${u(13)}px ${uiFont}`;
	context.fillText(unwrappedShareHashtag, logo ? x + u(26) : x, y + u(2));
}
