/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Color } from '../../../../base/common/color.js';
import { clamp } from '../../../../base/common/numbers.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsYellow, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { isDark, isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';

const sky = '.`:;!+1x0#%@';
const water = '.,-:~=1+0#%@';
const cellWidth = 5;
const cellHeight = 9;

const enum Ink {
	Blue,
	Violet,
	Teal,
	Orange,
	Gold,
	Sun,
}

/** A fixed grain keeps the mountains and the sky still while the water moves. */
function grain(column: number, row: number): number {
	const seed = Math.imul(column, 374761393) + Math.imul(row, 668265263);
	return (Math.imul(seed ^ (seed >>> 13), 1274126177) >>> 0) / 0x100000000;
}

/** The same landscape is sampled at the size of the banner, the panel and the window. */
export class UnwrappedWater {
	readonly canvas = DOM.$<HTMLCanvasElement>('canvas.unwrapped-water', { 'aria-hidden': 'true', width: 0, height: 0 });
	private readonly context = this.canvas.getContext('2d');
	private readonly atlas = DOM.$<HTMLCanvasElement>('canvas');
	private ratio = 0;
	private width = 0;
	private height = 0;

	constructor(private theme: IColorTheme) { }

	setTheme(theme: IColorTheme): void {
		this.theme = theme;
		this.ratio = 0;
	}

	resize(width: number, height: number): void {
		this.width = width;
		this.height = height;
	}

	private prepare(ratio: number): void {
		const width = Math.round(this.width * ratio);
		const height = Math.round(this.height * ratio);
		if (this.canvas.width !== width || this.canvas.height !== height) {
			this.canvas.width = width;
			this.canvas.height = height;
		}
		if (this.ratio === ratio) {
			return;
		}
		this.ratio = ratio;
		const dark = isDark(this.theme.type);
		const ink = this.theme.getColor(foreground) ?? (dark ? Color.white : Color.black);
		const blue = this.theme.getColor(chartsBlue) ?? ink;
		const orange = this.theme.getColor(chartsOrange) ?? ink;
		const gold = dark ? this.theme.getColor(chartsYellow) ?? orange : orange;
		const colors = [
			dark ? blue : ink.transparent(0.28).blend(blue),
			this.theme.getColor(chartsPurple) ?? blue,
			(this.theme.getColor(chartsGreen) ?? blue).transparent(0.5).blend(blue),
			orange, gold, ink.transparent(dark ? 0.66 : 0.38).blend(gold),
		];

		// Stamp each glyph from a device-pixel atlas instead of shaping thousands of strings every frame.
		const glyphs = sky + water;
		const w = Math.ceil(cellWidth * ratio);
		const h = Math.ceil(cellHeight * ratio);
		this.atlas.width = glyphs.length * w;
		this.atlas.height = colors.length * h;
		const context = this.atlas.getContext('2d');
		if (context) {
			context.font = `${cellHeight * ratio}px ${EDITOR_FONT_DEFAULTS.fontFamily}`;
			context.textAlign = 'center';
			context.textBaseline = 'middle';
			for (let row = 0; row < colors.length; row++) {
				context.fillStyle = colors[row].toString();
				for (let column = 0; column < glyphs.length; column++) {
					context.fillText(glyphs[column], (column + 0.5) * w, (row + 0.5) * h, w);
				}
			}
		}
	}

	draw(time: number, pointer?: { x: number; y: number }, frame?: { width: number; height: number; expansion: number }): void {
		const { context } = this;
		const width = frame?.width ?? this.width;
		const height = frame?.height ?? this.height;
		if (!context || !width || !height) {
			return;
		}
		const ratio = DOM.getWindow(this.canvas).devicePixelRatio;
		this.prepare(ratio);
		context.clearRect(0, 0, this.canvas.width, this.canvas.height);
		const w = Math.ceil(cellWidth * ratio);
		const h = Math.ceil(cellHeight * ratio);
		const dark = isDark(this.theme.type);
		const contrast = isHighContrast(this.theme.type);
		const expansion = frame?.expansion ?? 0;
		const narrow = clamp((274 - width) / 30, 0, 1) * (1 - expansion);
		const horizon = Math.round(height * (0.55 + 0.1 * narrow) / cellHeight) * cellHeight;
		const sun = width * (0.78 + narrow * 0.02 - expansion * 0.28);
		const radius = Math.min(height * (0.24 - narrow * 0.07 - expansion * 0.09), width * 0.14);
		const seconds = time / 1000;

		for (let column = 0; column * cellWidth < width; column++) {
			const x = (column + 0.5) * cellWidth;
			const dx = x - sun;
			const shore = Math.min(1, Math.abs(dx) / (radius * 2.8));
			const ridge = x / (1 + 2 * expansion);
			const far = height * shore * (0.15 + 0.085 * Math.sin(ridge / 39) + 0.04 * Math.sin(ridge / 13) + 0.045 * grain(column, 2));
			const near = height * shore * (0.045 + 0.04 * Math.sin(ridge / 28) + 0.025 * grain(column, 3));
			for (let row = 0; row * cellHeight < height; row++) {
				const y = (row + 0.5) * cellHeight;
				const dy = y - horizon;
				const noise = grain(column, row);
				let light: number;
				let ink: Ink;
				if (dy < 0) {
					const altitude = -dy / horizon;
					const edge = Math.sqrt(dx * dx + (dy + radius * 0.86) ** 2) - radius;
					if (edge < 2) {
						ink = -dy > radius * 0.75 ? Ink.Sun : Ink.Gold;
						light = 0.79 - edge * 0.07;
					} else if (-dy < near) {
						ink = Ink.Blue;
						light = 0.08 + noise * 0.18;
					} else if (-dy < far) {
						ink = Ink.Violet;
						light = 0.22 + noise * 0.22;
					} else {
						ink = altitude < 0.28 ? Ink.Orange : altitude < 0.53 ? Ink.Violet : Ink.Blue;
						light = 0.76 - 0.62 * altitude + noise * 0.21;
					}
				} else {
					const depth = dy / (height - horizon);
					const swell = Math.sin(x / 22 + 2.3 * row - seconds) + Math.sin(x / 11 - 3.4 * row + 0.8 * seconds);
					const waves = Math.sin(x / 7 + 1.3 * row + seconds * 1.6) + swell;
					const reflected = Math.abs(dx + radius * depth * swell * 0.42) < radius * (1 - 0.4 * depth + 0.35 * waves);
					ink = reflected ? (waves > 0.5 ? Ink.Sun : Ink.Gold) : swell > 0.75 ? Ink.Teal : Ink.Blue;
					light = (reflected ? 0.96 : 0.45) - depth * 0.2 + 0.12 * waves + 0.16 * noise;
					if (pointer) {
						const distance = Math.hypot(x - pointer.x, (y - Math.max(horizon, pointer.y)) * 2);
						light += Math.max(0, 1 - distance / 90) * Math.sin(distance * 0.3 - seconds * 6) * 0.65;
					}
				}
				const value = clamp(light * (dark ? 1 : 0.87), 0, 1);
				const glyph = dy === cellHeight / 2 ? sky.length + water.indexOf('=') : Math.round(value * (sky.length - 1)) + (dy < 0 ? 0 : sky.length);
				const behindCopy = clamp((220 - x) / 52, 0, 1) * clamp((78 - 30 * narrow - y) / (24 - 14 * narrow), 0, 1) * (1 - expansion);
				context.globalAlpha = (0.36 + 0.64 * value) * (1 - behindCopy * (contrast ? 1 : 0.88));
				context.drawImage(this.atlas, glyph * w, ink * h, w, h, Math.round(column * cellWidth * ratio), Math.round(row * cellHeight * ratio), w, h);
			}
		}
	}
}
