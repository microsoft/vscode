/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';
import { drawUnwrappedShape, IUnwrappedGlyph, IUnwrappedScene, UnwrappedPalette, unwrappedCardHeight, unwrappedCardWidth, unwrappedCellHeight, unwrappedCellWidth, unwrappedCols, unwrappedRows } from './unwrappedField.js';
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

/** A line of text as the page lays it out, in card pixels, with the style the page draws it in. */
export interface IUnwrappedImageText {
	readonly text: string;
	/** The left edge of the line. */
	readonly x: number;
	/** The vertical middle of the line. */
	readonly y: number;
	readonly fontStyle: string;
	readonly fontWeight: string;
	/** In card pixels. */
	readonly fontSize: number;
	readonly fontFamily: string;
	readonly color: string;
	/** In card pixels. */
	readonly letterSpacing: number;
}

export interface IUnwrappedPageImage {
	readonly brand: string;
	readonly palette: UnwrappedPalette;
	readonly background: string;
	readonly logo?: HTMLImageElement;
	/** The page's artwork, drawn as it settles. */
	readonly scene: IUnwrappedScene;
	readonly text: readonly IUnwrappedImageText[];
}

interface ICardImage {
	readonly context: CanvasRenderingContext2D;
	/** Card pixels to image pixels. */
	readonly scale: number;
	/** Where the card's top sits in the image. */
	readonly offsetY: number;
	readonly logo: HTMLImageElement | undefined;
}

/** Fills the image with the card's background and glow, and draws the scene's settled bits and the product name. */
function drawCard(canvas: HTMLCanvasElement, image: { readonly brand: string; readonly palette: UnwrappedPalette; readonly background: string; readonly logo?: HTMLImageElement }, scene: IUnwrappedScene): ICardImage {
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

	const glyph: IUnwrappedGlyph = { ch: '', a: 0, tone: 'accent' };
	context.font = `${(unwrappedCellHeight - 2) * scale}px ${EDITOR_FONT_DEFAULTS.fontFamily}`;
	context.textBaseline = 'top';
	for (let r = 0; r < unwrappedRows; r++) {
		for (let c = 0; c < unwrappedCols; c++) {
			if (!scene.glyph(c, r, scene.settle, glyph, { pointer: undefined, reduced: true }) || glyph.a <= 0.01) {
				continue;
			}
			// Blocks and lines are shapes on the card, so they are drawn the same way here.
			context.translate(0, offsetY);
			const drawn = drawUnwrappedShape(context, c * unwrappedCellWidth, r * unwrappedCellHeight, glyph.ch, palette[glyph.tone], glyph.a, scale);
			context.translate(0, -offsetY);
			if (!drawn) {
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
	return { context, scale, offsetY, logo };
}

/** The hashtag, with the logo before it, with its top at `y` in image pixels. */
function drawSign(card: ICardImage, palette: UnwrappedPalette, x: number, y: number): void {
	const { context, logo } = card;
	const u = (value: number) => value * card.scale;
	context.textBaseline = 'top';
	if (logo) {
		context.drawImage(logo, x, y, u(18), u(18));
	}
	context.fillStyle = palette.muted;
	context.font = `${u(13)}px ${uiFont}`;
	context.fillText(unwrappedShareHashtag, logo ? x + u(26) : x, y + u(2));
}

/**
 * Draws any page of the story at 1080 by 1920: its settled artwork, and its words where the page lays them out, so
 * the image matches what is on the card. The hashtag signs the card's foot.
 */
export function renderUnwrappedPageImage(canvas: HTMLCanvasElement, image: IUnwrappedPageImage): void {
	const card = drawCard(canvas, image, image.scene);
	const { context, scale, offsetY } = card;
	context.textBaseline = 'middle';
	for (const line of image.text) {
		context.font = `${line.fontStyle} ${line.fontWeight} ${line.fontSize * scale}px ${line.fontFamily}`;
		context.letterSpacing = `${line.letterSpacing * scale}px`;
		context.fillStyle = line.color;
		context.fillText(line.text, line.x * scale, offsetY + line.y * scale);
	}
	context.letterSpacing = '0px';
	drawSign(card, image.palette, 18 * scale, offsetY + (unwrappedCardHeight - 30) * scale);
}

/**
 * Draws the closing card of the story at 1080 by 1920, from the same frame of bits and the same text as the page, so
 * what people preview on the card is what they share.
 */
export function renderUnwrappedStoryImage(canvas: HTMLCanvasElement, image: IUnwrappedStoryImage): void {
	// The frame of bits that spells HAPPY CODING!, exactly as the page draws it once it settles, in the same rows.
	const card = drawCard(canvas, image, unwrappedFrameScene({ top: 5, bottom: unwrappedRows - 3 }));
	const { context, scale, offsetY } = card;
	const { palette } = image;
	const u = (value: number) => value * scale;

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
	drawSign(card, palette, x, y);
}
