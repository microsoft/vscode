/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color } from '../../../../../base/common/color.js';
import { localize } from '../../../../../nls.js';
import { unwrappedShareHashtag } from '../unwrappedPresentation.js';
import { IUnwrappedColors, IUnwrappedYear } from './unwrappedCelebration.js';

const posterWidth = 1080;
const posterHeight = 1920;

function fit(ctx: CanvasRenderingContext2D, text: string, font: (size: number) => string, size: number, maxWidth: number): number {
	let current = size;
	ctx.font = font(current);
	while (current > 12 && ctx.measureText(text).width > maxWidth) {
		current -= 2;
		ctx.font = font(current);
	}
	return current;
}

/**
 * The arcade's share image: the year's high score table at 1080 by 1920. Like every shared image it holds only the
 * year's totals, the top language and the verdict, never project, model or tool names.
 */
export function renderArcadePoster(canvas: HTMLCanvasElement, colors: IUnwrappedColors, year: IUnwrappedYear, codeFont: string, uiFont: string, logoImage: HTMLImageElement | undefined): void {
	canvas.width = posterWidth;
	canvas.height = posterHeight;
	const ctx = canvas.getContext('2d');
	if (!ctx) {
		return;
	}
	const background = Color.Format.CSS.parse(colors.background) ?? Color.black;
	const foreground = Color.Format.CSS.parse(colors.foreground) ?? Color.white;
	const light = colors.kind === 'light' || colors.kind === 'hcLight';
	ctx.fillStyle = colors.background;
	ctx.fillRect(0, 0, posterWidth, posterHeight);

	const x = 112;
	const right = posterWidth - 96;
	ctx.textBaseline = 'alphabetic';
	ctx.textAlign = 'left';

	// The product and year, small, with the logo when it has loaded, so a cropped share still reads as VS Code.
	const logo = logoImage?.complete && logoImage.naturalWidth ? logoImage : undefined;
	if (logo) {
		ctx.drawImage(logo, x, 140, 40, 40);
	}
	ctx.fillStyle = colors.muted;
	ctx.font = `500 30px ${uiFont}`;
	ctx.fillText(localize('unwrapped.arcade.poster.brand', "VS Code Unwrapped {0}", year.year), logo ? x + 56 : x, 170);

	// The marquee.
	ctx.fillStyle = colors.foreground;
	const title = localize('unwrapped.arcade.highScores', "High scores").toLocaleUpperCase();
	const titleSize = fit(ctx, title, size => `700 ${size}px ${codeFont}`, 104, right - x);
	ctx.font = `700 ${titleSize}px ${codeFont}`;
	ctx.fillText(title, x, 300);
	if (year.verdict) {
		ctx.fillStyle = colors.accent;
		const verdict = localize('unwrapped.arcade.verdict', "You're {0}.", year.verdict.title);
		const size = fit(ctx, verdict, s => `600 ${s}px ${uiFont}`, 50, right - x);
		ctx.font = `600 ${size}px ${uiFont}`;
		ctx.fillText(verdict, x, 384);
	}

	// One row per total, each signed with a colored cursor, like a collaborator's.
	const stats = year.finale;
	const top = 520;
	const rowHeight = Math.min(220, Math.floor(1100 / Math.max(1, stats.length)));
	const you = localize('unwrapped.arcade.you', "You {0}", year.year).toLocaleUpperCase();
	stats.forEach((stat, index) => {
		const y = top + index * rowHeight;
		const ink = colors.highContrast ? colors.foreground : colors.inks[index % colors.inks.length];
		if (index === 0 && !colors.highContrast) {
			const selection = Color.Format.CSS.parse(colors.selection) ?? foreground.transparent(0.2);
			ctx.fillStyle = selection.isOpaque() ? selection.transparent(0.55).toString() : selection.toString();
			ctx.fillRect(x - 28, y - 12, right - x + 56, rowHeight - 24);
		}
		ctx.fillStyle = colors.lineNumber;
		ctx.font = `400 34px ${codeFont}`;
		ctx.textAlign = 'right';
		ctx.fillText(String(index + 1), x - 44, y + 82);
		ctx.textAlign = 'left';
		const valueSize = fit(ctx, stat.value, size => `700 ${size}px ${codeFont}`, 96, right - x - 220);
		ctx.font = `700 ${valueSize}px ${codeFont}`;
		ctx.fillStyle = colors.foreground;
		ctx.fillText(stat.value, x, y + 86);
		const valueWidth = ctx.measureText(stat.value).width;
		// The cursor that typed it, with its name flag.
		const caretX = x + valueWidth + 14;
		ctx.fillStyle = ink;
		ctx.fillRect(caretX, y + 6, 6, 98);
		ctx.font = `700 26px ${uiFont}`;
		const flagWidth = ctx.measureText(you).width + 28;
		ctx.fillStyle = colors.highContrast ? colors.background : ink;
		ctx.fillRect(caretX, y - 30, flagWidth, 40);
		if (colors.highContrast) {
			ctx.strokeStyle = colors.border;
			ctx.lineWidth = 2;
			ctx.strokeRect(caretX, y - 30, flagWidth, 40);
		}
		const inkColor = Color.Format.CSS.parse(ink) ?? foreground;
		ctx.fillStyle = colors.highContrast ? colors.foreground : inkColor.getRelativeLuminance() > 0.33 ? (background.isDarker() ? colors.background : colors.foreground) : (background.isDarker() ? colors.foreground : colors.background);
		ctx.fillText(you, caretX + 14, y - 1);
		ctx.fillStyle = colors.muted;
		ctx.font = `500 32px ${uiFont}`;
		ctx.fillText(stat.label.toLocaleUpperCase(), x, y + 146);
	});

	// The sign-off.
	ctx.fillStyle = colors.muted;
	ctx.font = `400 34px ${uiFont}`;
	ctx.fillText(localize('unwrapped.arcade.poster.play', "Play your year in VS Code."), x, posterHeight - 210);
	ctx.fillStyle = light ? colors.foreground : colors.accent;
	ctx.font = `600 34px ${uiFont}`;
	ctx.fillText(unwrappedShareHashtag, x, posterHeight - 150);
}
