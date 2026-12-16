/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../editor/common/config/fontInfo.js';
import { buttonBackground, chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow, descriptionForeground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { ColorScheme, isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';

/** A color as red, green and blue from 0 to 255. */
export type LakeRgb = readonly [number, number, number];

/**
 * The lake is drawn in layers, back to front, for depth: the far layer in the finest glyphs, fading into the night;
 * the main layer, where the page's subject is; and the near layer, in bolder glyphs, for the shore up close.
 */
export type LakeLayer = 'far' | 'main' | 'near';
export const lakeLayers: readonly LakeLayer[] = ['far', 'main', 'near'];
/** Each layer's glyph size in CSS pixels, before the view's size adjusts them. */
const defaultFontSizes: Readonly<Record<LakeLayer, number>> = { far: 4.4, main: 6, near: 8 };
/** How far each layer drifts with the pointer, in CSS pixels, so nearer layers move more. */
const parallax: Readonly<Record<LakeLayer, number>> = { far: 4, main: 0, near: 12 };
/** How much each layer fades into the night. */
const fade: Readonly<Record<LakeLayer, number>> = { far: 1, main: 0, near: 0 };

/** Every printable ASCII character, in code order: glyph `i` is character `32 + i`. */
const glyphCount = 95;
const atlasColumns = 16;
const atlasRows = Math.ceil(glyphCount / atlasColumns);
/**
 * The art's glyphs. At the small size the art is drawn at, letters and symbols read as fine texture rather than words.
 * Fills come from a long ramp of marks that grow denser, sorted by their real ink in the editor font at runtime, so
 * shading is smooth. Where a cell holds a clear edge, a line glyph that matches its shape takes over.
 */
const toneCandidates: Readonly<Record<LakeLayer, string>> = {
	// The distance is drawn in fine marks only.
	far: '.\'`,:;-~=+*#%@',
	// The page's subject gets a long, dense ramp, letters included, so it reads as a solid, shaded form.
	main: '.\'`,:;-~+=*xzcvsunoea23CZOQ0XUS%8&#$BMW@',
	// Up close, symbols that read as foliage and stone: needles, boughs and blocks.
	near: '.\'`,:;^*+xAXYH#%@',
};
const edgeCandidates = '/\\|-_()^v<>\'`,';
const maxTones = 28;
const maxShapes = 48;
/** Each cell is matched as a grid of 3 by 6 samples of the picture. Must match the shader. */
const subColumns = 3;
const subRows = 6;
const maxRipples = 16;
/** How long a ripple lasts, in seconds. Must match the shader. */
const rippleLife = 3.2;
/** How fast a page turn spreads across the lake, in CSS pixels per second. */
export const lakeWipeSpeed = 1500;
/** Cell height as a multiple of the font size. */
const lineHeight = 1.18;

export function lakeRgb(color: string | undefined, fallback: LakeRgb = [204, 204, 204]): LakeRgb {
	if (!color) {
		return fallback;
	}
	const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim());
	if (hex) {
		const value = hex[1];
		if (value.length === 3 || value.length === 4) {
			return [parseInt(value[0] + value[0], 16), parseInt(value[1] + value[1], 16), parseInt(value[2] + value[2], 16)];
		}
		if (value.length === 6 || value.length === 8) {
			return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
		}
	}
	const rgb = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
	if (rgb) {
		const [r, g, b] = rgb[1].split(/[,\s/]+/).map(part => parseFloat(part));
		if ([r, g, b].every(part => Number.isFinite(part))) {
			return [r, g, b];
		}
	}
	return fallback;
}

export function lakeMix(a: LakeRgb, b: LakeRgb, t: number): LakeRgb {
	return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** A canvas color with the given amount of ink. */
export function lakeInk(color: LakeRgb, ink: number): string {
	return `rgba(${Math.round(color[0])}, ${Math.round(color[1])}, ${Math.round(color[2])}, ${Math.max(0, Math.min(1, ink))})`;
}

/** The lake's colors, from the theme, so the invitation, the mirage and the story share one palette. */
export function lakePalette(theme: IColorTheme): ILakePalette {
	const color = (id: string, fallback: string) => lakeRgb(theme.getColor(id)?.toString(), lakeRgb(fallback));
	const light = theme.type === ColorScheme.LIGHT || theme.type === ColorScheme.HIGH_CONTRAST_LIGHT;
	const highContrast = isHighContrast(theme.type);
	const fg = color(foreground, light ? '#3b3b3b' : '#cccccc');
	const blue = color(chartsBlue, '#3794ff');
	const brand = highContrast ? fg : color(buttonBackground, '#0078d4');
	return {
		fg,
		muted: color(descriptionForeground, light ? '#717171' : '#9d9d9d'),
		brand: light ? brand : lakeMix(brand, blue, 0.45),
		blue: highContrast ? fg : blue,
		// Light themes' yellow reads as olive, so gold becomes orange there.
		gold: light ? color(chartsOrange, '#d18616') : lakeMix(color(chartsYellow, '#cca700'), color(chartsOrange, '#d18616'), 0.3),
		purple: color(chartsPurple, '#b180d7'),
		green: color(chartsGreen, '#89d185'),
		orange: color(chartsOrange, '#d18616'),
		red: color(chartsRed, '#f14c4c'),
		water: lakeMix(blue, fg, light ? 0.2 : 0.3),
		glint: lakeMix(fg, blue, light ? 0.5 : 0.15),
		light,
		highContrast,
	};
}

/** The lake's grid: its cells, their size in CSS pixels, and the row where the water starts. */
export interface ILakeGrid {
	readonly cols: number;
	readonly rows: number;
	readonly cellWidth: number;
	readonly cellHeight: number;
	/** Where the grid starts, in CSS pixels from the canvas's top left corner. */
	readonly left: number;
	readonly top: number;
	/** The first row of water. The water mirrors the rows above it. */
	readonly horizon: number;
	/** Where the water starts, in CSS pixels. */
	readonly horizonY: number;
	readonly width: number;
	readonly height: number;
}

export interface ILakePalette {
	readonly fg: LakeRgb;
	readonly muted: LakeRgb;
	/** VS Code blue, from the theme. */
	readonly brand: LakeRgb;
	readonly blue: LakeRgb;
	readonly gold: LakeRgb;
	readonly purple: LakeRgb;
	readonly green: LakeRgb;
	readonly orange: LakeRgb;
	readonly red: LakeRgb;
	readonly water: LakeRgb;
	/** The color of light caught on the water. */
	readonly glint: LakeRgb;
	readonly light: boolean;
	readonly highContrast: boolean;
}

export interface ILakeFrame {
	/** The layer being drawn, and its grid. */
	readonly layer: LakeLayer;
	readonly grid: ILakeGrid;
	/** The main layer's cell height, in CSS pixels: a unit for placing things the same way on every layer. */
	readonly unit: number;
	readonly palette: ILakePalette;
	/** Milliseconds since the scene arrived. */
	readonly t: number;
	/** Seconds since the lake started, for ambient motion that should not restart with each page. */
	readonly clock: number;
	readonly reduced: boolean;
	/** The cell under the pointer, if any. */
	readonly pointer: { readonly c: number; readonly r: number; readonly x: number; readonly y: number } | undefined;
	/** The art stays below this line, in CSS pixels, so it does not crowd the page's words. */
	readonly safeTop: number;
	/** The workbench's UI font, for type drawn into the art. */
	readonly font: string;
}

export interface ILakeReadout {
	readonly text: string;
	/** Where the readout points, in CSS pixels. */
	readonly x: number;
	readonly y: number;
}

/**
 * One page's art. For each layer, it paints that layer's part of the sky in CSS pixel coordinates: a pixel's color
 * becomes its glyph's color and its alpha becomes how much ink the glyph has. Whatever a nearer layer paints hides the
 * layers behind it. The water reflects every layer.
 */
export interface ILakeScene {
	paint(ctx: CanvasRenderingContext2D, frame: ILakeFrame): void;
	/** Layers that stop changing once the scene has settled, so they are not drawn again every frame. */
	readonly still?: readonly LakeLayer[];
	/** Exact glyphs on top of the art, such as stars and labels. They are not reflected. */
	overlay?(overlay: LakeOverlay, frame: ILakeFrame): void;
	/** Reads out what is under the pointer. */
	describe?(frame: ILakeFrame): ILakeReadout | undefined;
	/** How long the scene's entrance takes, in milliseconds. Reduced motion shows it as it is then. */
	readonly settle: number;
	/** A light in the sky that lays a glittering path across the water, in CSS pixels, with its strength from 0 to 1. */
	light?(frame: ILakeFrame): { readonly x: number; readonly radius: number; readonly strength: number } | undefined;
}

/** Glyphs placed exactly, by cell, over the art: a color, a glyph, and how strongly it shows. */
export class LakeOverlay {
	readonly glyphs: Uint8Array;
	readonly ink: Uint8Array;
	/** While a page turns, each page's glyphs only show on its side of the ripple. */
	mask: ((c: number, r: number) => boolean) | undefined;

	constructor(readonly cols: number, readonly rows: number) {
		this.glyphs = new Uint8Array(cols * rows * 4);
		this.ink = new Uint8Array(cols * rows);
	}

	clear(): void {
		this.glyphs.fill(0);
		this.ink.fill(0);
	}

	/** Places a character, at a strength from 0 to 1. Characters outside printable ASCII are skipped. */
	put(c: number, r: number, ch: string, color: LakeRgb, strength = 1): void {
		// A space clears the cell, so labels can keep a quiet gap around them.
		const code = ch.charCodeAt(0) - 32;
		if (code < 0 || code >= glyphCount) {
			return;
		}
		this.set(c, r, color, code + 1, strength);
	}

	/** Writes a line of text from a cell, left to right. */
	text(c: number, r: number, text: string, color: LakeRgb, strength = 1): void {
		for (let i = 0; i < text.length; i++) {
			this.put(c + i, r, text[i], color, strength);
		}
	}

	private set(c: number, r: number, color: LakeRgb, code: number, amount: number): void {
		c = Math.round(c);
		r = Math.round(r);
		if (c < 0 || r < 0 || c >= this.cols || r >= this.rows || amount <= 0 || (this.mask && !this.mask(c, r))) {
			return;
		}
		const i = r * this.cols + c;
		this.glyphs[i * 4] = color[0];
		this.glyphs[i * 4 + 1] = color[1];
		this.glyphs[i * 4 + 2] = color[2];
		this.glyphs[i * 4 + 3] = code;
		this.ink[i] = Math.round(Math.min(1, amount) * 255);
	}
}

export interface ILakeRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

const vertexSource = `#version 300 es
in vec2 aPosition;
void main() {
	gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

/**
 * Picks every cell's glyph and color, for one layer. Each cell looks at a 3 by 6 grid of samples of the picture: the
 * sky as the scene painted it, the water as a mirror of the sky with waves, and, on the main layer, the water's own
 * streaks, ripples and moonlight. Fills take the mark from a measured ramp whose ink matches the cell's; clear edges
 * take the line glyph that matches their shape. Cells hidden behind a nearer layer stay empty.
 */
const cellSource = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uScene;
uniform sampler2D uNext;
uniform sampler2D uGlyphs;
uniform sampler2D uInk;
uniform sampler2D uCalm;
uniform sampler2D uPatterns;
uniform sampler2D uFrontA;
uniform sampler2D uFrontB;
uniform sampler2D uFrontNextA;
uniform sampler2D uFrontNextB;
uniform int uFronts;
uniform vec4 uFrontGeomA;
uniform vec4 uFrontGeomB;
uniform ivec3 uFrontSizeA;
uniform ivec3 uFrontSizeB;
uniform ivec2 uGrid;
uniform int uHorizon;
uniform vec2 uCell;
uniform vec2 uLeftTop;
uniform float uUnit;
uniform float uTime;
uniform float uMotion;
uniform float uSurface;
uniform float uFade;
uniform vec4 uRipples[${maxRipples}];
uniform int uRippleCount;
uniform vec4 uWipe;
uniform float uShapes[${maxShapes}];
uniform float uShapeMeans[${maxShapes}];
uniform int uToneCount;
uniform int uShapeCount;
uniform float uGain;
uniform float uTone;
uniform vec3 uWater;
uniform vec3 uGlint;
uniform vec3 uLight;
uniform vec3 uNight;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outGlyph;

const int SX = ${subColumns};
const int SY = ${subRows};
const int SN = ${subColumns * subRows};

float hash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float sq(float x) {
	return x * x;
}

vec4 sky(int col, int row, bool next) {
	if (row < 0 || row >= uHorizon * SY) {
		return vec4(0.0);
	}
	ivec2 at = ivec2(clamp(col, 0, uGrid.x * SX - 1), row);
	return next ? texelFetch(uNext, at, 0) : texelFetch(uScene, at, 0);
}

float frontInk(sampler2D tex, vec4 geom, ivec3 size, vec2 p) {
	int col = int(floor((p.x - geom.x) / geom.z * float(SX)));
	int row = int(floor((p.y - geom.y) / geom.w * float(SY)));
	if (col < 0 || row < 0 || col >= size.x * SX || row >= size.z * SY) {
		return 0.0;
	}
	return texelFetch(tex, ivec2(col, row), 0).a;
}

/** How the water moves a reflection sideways at a height, in CSS pixels, the same on every layer. */
float waveShift(float y, float horizonY, float waterHeight) {
	float depth = clamp((y - horizonY) / waterHeight, 0.0, 1.0);
	float r = y / uUnit;
	float w1 = sin(r * (2.2 - 1.4 * depth) + uTime * 1.5);
	float w2 = sin(r * 0.73 - uTime * 0.85 + 1.7);
	return uMotion * uUnit * 0.55 * (0.35 + 2.8 * depth * depth) * (0.65 * w1 + 0.35 * w2);
}

void main() {
	ivec2 cell = ivec2(gl_FragCoord.xy);
	vec4 o = texelFetch(uGlyphs, cell, 0);
	float code = floor(o.a * 255.0 + 0.5);
	float calm = texelFetch(uCalm, cell, 0).r;
	if (code > 0.5) {
		float amount = texelFetch(uInk, cell, 0).r * (1.0 - 0.75 * calm);
		outColor = vec4(o.rgb * amount, amount);
		outGlyph = vec4(code / 255.0, 0.0, 0.0, 1.0);
		return;
	}
	vec2 block = vec2(uCell.x / float(SX), uCell.y / float(SY));
	float horizonY = uLeftTop.y + float(uHorizon) * uCell.y;
	float waterHeight = max(1.0, float(uGrid.y - uHorizon)) * uCell.y;
	vec2 center = uLeftTop + (vec2(cell) + 0.5) * uCell;
	bool cellWater = cell.y >= uHorizon;
	// Hidden behind a nearer layer: its sky here, or its reflection in the water.
	if (uFronts > 0) {
		vec2 at = cellWater ? vec2(center.x - waveShift(center.y, horizonY, waterHeight), 2.0 * horizonY - center.y) : center;
		// While a page turns, the cells the ripple has passed are hidden by the next page's layers.
		bool turned = uWipe.w > 0.0 && distance(center, uWipe.xy) < uWipe.z;
		float front = turned ? frontInk(uFrontNextA, uFrontGeomA, uFrontSizeA, at) : frontInk(uFrontA, uFrontGeomA, uFrontSizeA, at);
		if (uFronts > 1) {
			front = max(front, turned ? frontInk(uFrontNextB, uFrontGeomB, uFrontSizeB, at) : frontInk(uFrontB, uFrontGeomB, uFrontSizeB, at));
		}
		if (front > 0.3) {
			outColor = vec4(0.0);
			outGlyph = vec4(0.0);
			return;
		}
	}
	// Ripples, once per cell: their rings on the main layer's water, and the way they bend every reflection.
	float ripple = 0.0;
	float push = 0.0;
	if (cellWater) {
		for (int i = 0; i < ${maxRipples}; i++) {
			if (i >= uRippleCount) {
				break;
			}
			vec4 rp = uRipples[i];
			float age = uTime - rp.z;
			if (age < 0.0 || age > ${rippleLife.toFixed(1)}) {
				continue;
			}
			float at = clamp((rp.y - horizonY) / waterHeight, 0.0, 1.0);
			float roundness = 0.14 + 0.62 * at;
			vec2 offset = vec2(center.x - rp.x, (center.y - rp.y) / roundness);
			float dist = length(offset);
			float radius = age * (60.0 + 110.0 * at);
			float width = 2.5 + 6.0 * age;
			float fadeOut = sq(1.0 - age / ${rippleLife.toFixed(1)});
			float ring = exp(-sq((dist - radius) / width));
			float inner = exp(-sq((dist - radius * 0.62) / (width * 0.8))) * 0.55;
			ripple += (ring + inner) * fadeOut * rp.w;
			push += (ring - inner) * fadeOut * rp.w * sign(offset.x) * uUnit * 0.9;
		}
		ripple = min(ripple, 1.2);
	}
	float quiet = 1.0 - 0.86 * calm;
	float v[SN];
	vec3 rgb = vec3(0.0);
	float total = 0.0;
	for (int by = 0; by < SY; by++) {
		int row = cell.y * SY + by;
		float y = uLeftTop.y + (float(row) + 0.5) * block.y;
		bool water = row >= uHorizon * SY;
		float depth = water ? clamp((y - horizonY) / waterHeight, 0.0, 1.0) : 0.0;
		float shift = water ? waveShift(y, horizonY, waterHeight) : 0.0;
		float r = y / uUnit;
		float w1 = sin(r * (2.2 - 1.4 * depth) + uTime * 1.5);
		float w2 = sin(r * 0.73 - uTime * 0.85 + 1.7);
		for (int bx = 0; bx < SX; bx++) {
			int col = cell.x * SX + bx;
			vec2 p = vec2(uLeftTop.x + (float(col) + 0.5) * block.x, y);
			bool next = false;
			float front = 0.0;
			if (uWipe.w > 0.0) {
				float d = distance(p, uWipe.xy);
				next = d < uWipe.z;
				front = exp(-sq((d - uWipe.z) / 12.0)) * uWipe.w * uSurface;
			}
			float ink;
			vec3 color;
			if (!water) {
				vec4 s = sky(col + int(round(sin(y * 0.09 + uTime * 9.0) * front * 4.0)), row, next);
				ink = s.a;
				color = s.rgb;
			} else {
				int sx = int(floor((p.x - shift - push - uLeftTop.x) / block.x));
				vec4 s = sky(sx, 2 * uHorizon * SY - 1 - row, next);
				float reflected = s.a * mix(0.8, 0.4, depth);
				ink = reflected;
				color = mix(s.rgb, uWater, 0.16 + 0.34 * depth);
				if (uSurface > 0.0) {
					float streak = noise(vec2(p.x * 0.012 + uTime * 0.12 * uMotion, y / uUnit * 2.4));
					float surface = (0.07 + 0.14 * depth) * smoothstep(0.72, 0.97, streak) + ripple * 0.85;
					float glitter = 0.0;
					if (uLight.z > 0.0) {
						float spread = uLight.y * (0.5 + 2.6 * depth);
						float across = abs(p.x - uLight.x - shift * 1.5);
						float crest = 0.6 * w1 + 0.4 * w2 + (hash(vec2(floor(p.x / 9.0), float(row)) + floor(uTime * 3.0) * uMotion) - 0.5) * 0.9;
						glitter = exp(-sq(across / spread)) * smoothstep(0.35, 0.95, crest) * uLight.z;
					}
					if (max(surface, glitter * 0.85) >= reflected) {
						ink = max(surface, glitter);
						color = mix(uWater, uGlint, clamp(ripple * 0.6 + glitter * 1.4, 0.0, 0.9));
					}
				}
			}
			if (front > 0.18) {
				ink = max(ink, front);
				color = mix(color, uGlint, 0.7);
			}
			ink *= quiet;
			v[by * SX + bx] = ink;
			rgb += color * ink;
			total += ink;
		}
	}
	float mean = total / float(SN);
	if (mean < 0.004) {
		outColor = vec4(0.0);
		outGlyph = vec4(0.0);
		return;
	}
	// The fill: the ramp's mark whose ink is closest to the cell's. Faint enough, and the cell stays blank.
	float target = mean * uGain;
	int chosen = -1;
	// Faint ink stays dark: a mark needs a little more ink than the faintest glyph has, so haze never turns into fog.
	float nearest = target < uShapeMeans[0] * 1.1 ? 0.0 : target;
	for (int g = 0; g < ${maxShapes}; g++) {
		if (g >= uToneCount) {
			break;
		}
		float d = abs(uShapeMeans[g] - target);
		if (d < nearest) {
			nearest = d;
			chosen = g;
		}
	}
	// An edge: where the samples split into light and dark, a line glyph that clearly fits their shape better wins.
	float low = 1.0;
	float high = 0.0;
	for (int k = 0; k < SN; k++) {
		low = min(low, v[k]);
		high = max(high, v[k]);
	}
	if (high - low > 0.34) {
		float fill = 0.0;
		for (int k = 0; k < SN; k++) {
			fill += sq(v[k] * uGain - (chosen >= 0 ? texelFetch(uPatterns, ivec2(k, chosen), 0).r : 0.0));
		}
		float best = fill * 0.72;
		for (int g = 0; g < ${maxShapes}; g++) {
			if (g < uToneCount) {
				continue;
			}
			if (g >= uShapeCount) {
				break;
			}
			float e = uTone * float(SN) * sq(target - uShapeMeans[g]);
			for (int k = 0; k < SN; k++) {
				e += sq(v[k] * uGain - texelFetch(uPatterns, ivec2(k, g), 0).r);
			}
			if (e < best) {
				best = e;
				chosen = g;
			}
		}
	}
	if (chosen < 0) {
		outColor = vec4(0.0);
		outGlyph = vec4(0.0);
		return;
	}
	vec3 color = rgb / max(total, 1e-4);
	float strength = 0.5 + 0.5 * clamp(mean * 1.8, 0.0, 1.0);
	// Far layers fade into the night, for depth.
	color = mix(color, uNight, 0.3 * uFade);
	strength *= 1.0 - 0.3 * uFade;
	outColor = vec4(color * strength, strength);
	outGlyph = vec4((uShapes[chosen] + 1.0) / 255.0, 0.0, 0.0, 1.0);
}`;

/** Draws each cell's glyph from the atlas, pixel by pixel, for one layer, over the layers behind it. */
const pixelSource = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uColor;
uniform sampler2D uGlyph;
uniform sampler2D uAtlas;
uniform ivec2 uGrid;
uniform ivec2 uCellPixels;
uniform ivec2 uOrigin;
uniform float uCanvasHeight;

out vec4 outColor;

void main() {
	ivec2 p = ivec2(int(gl_FragCoord.x), int(uCanvasHeight - gl_FragCoord.y)) - uOrigin;
	if (p.x < 0 || p.y < 0) {
		discard;
	}
	ivec2 cell = p / uCellPixels;
	if (cell.x >= uGrid.x || cell.y >= uGrid.y) {
		discard;
	}
	float code = floor(texelFetch(uGlyph, cell, 0).r * 255.0 + 0.5);
	if (code < 0.5) {
		discard;
	}
	int glyph = int(code) - 1;
	ivec2 local = p - cell * uCellPixels;
	ivec2 at = ivec2((glyph % ${atlasColumns}) * uCellPixels.x, (glyph / ${atlasColumns}) * uCellPixels.y) + local;
	outColor = texelFetch(uAtlas, at, 0).a * texelFetch(uColor, cell, 0);
}`;

interface IAtlas {
	readonly key: string;
	readonly cellWidth: number;
	readonly cellHeight: number;
	/** The atlas index of each glyph the art can use. */
	readonly shapes: Float32Array;
	/** How much ink each of those glyphs has, on average over its cell. */
	readonly means: Float32Array;
	/** The first glyphs are the fill ramp, from faint to dense; the rest are line glyphs for edges. */
	readonly toneCount: number;
	readonly shapeCount: number;
	/** How much glyph ink a fully inked part of the picture asks for. */
	readonly gain: number;
}

type LayerTexture = 'scene' | 'next' | 'glyphs' | 'ink' | 'calm' | 'atlas' | 'patterns' | 'color' | 'glyph';

interface ILayerState {
	readonly id: LakeLayer;
	readonly textures: Record<LayerTexture, WebGLTexture | null>;
	framebuffer: WebGLFramebuffer | null;
	atlas: IAtlas | undefined;
	grid: ILakeGrid | undefined;
	/** Where the grid starts, in device pixels. */
	origin: { x: number; y: number };
	readonly sceneCanvas: HTMLCanvasElement;
	readonly nextCanvas: HTMLCanvasElement;
	overlay: LakeOverlay | undefined;
	calm: Uint8Array | undefined;
	/** What the scene canvas last held, so a still layer is not painted again. */
	painted: string;
}

interface IRipple {
	readonly x: number;
	readonly y: number;
	readonly at: number;
	readonly strength: number;
}

interface IWipe {
	readonly x: number;
	readonly y: number;
	readonly start: number;
	readonly duration: number;
	readonly radius: number;
}

function glyphIndex(ch: string): number {
	return ch.charCodeAt(0) - 32;
}

/**
 * A lake of glyphs, drawn on the GPU in three layers for depth: every cell of a fine grid holds one character chosen
 * to match the picture's shape and shade, finer and fainter in the distance and bolder up close. The sky is painted by
 * a scene; the water below the horizon mirrors every layer, with calm waves, ripples, and page turns that spread
 * across it like a ripple. Nearer layers drift more with the pointer.
 */
export class UnwrappedLake extends Disposable {
	/** Whether this window can draw the lake. Checked with a context that is released right away. */
	static isSupported(targetWindow: Window): boolean {
		try {
			const probe = targetWindow.document.createElement('canvas');
			const gl = probe.getContext('webgl2');
			gl?.getExtension('WEBGL_lose_context')?.loseContext();
			return !!gl;
		} catch {
			return false;
		}
	}

	readonly canvas: HTMLCanvasElement;
	private readonly window: Window;
	private gl: WebGL2RenderingContext | undefined;
	private cellProgram: WebGLProgram | undefined;
	private pixelProgram: WebGLProgram | undefined;
	private readonly uniforms = new Map<string, WebGLUniformLocation | null>();
	private readonly layers: Record<LakeLayer, ILayerState>;
	private dpr = 1;
	private calmRects: readonly ILakeRect[] = [];
	private scene: ILakeScene | undefined;
	private sceneStart = 0;
	private next: ILakeScene | undefined;
	private nextStart = 0;
	private wipe: IWipe | undefined;
	private ripples: IRipple[] = [];
	private readonly epoch: number;
	private pointer: { x: number; y: number } | undefined;
	/** The pointer's share of the width, eased, for parallax. */
	private drift = 0;
	private safeTop = 0;
	private font = 'system-ui, sans-serif';
	private paletteValue: ILakePalette | undefined;
	private visible = true;
	private horizonFraction = 0.6;
	private fontSizes: Partial<Record<LakeLayer, number>> = {};
	/** Changes whenever everything must be painted again: a new size, palette, font or safe area. */
	private version = 0;
	private size = { width: 0, height: 0 };
	private readonly frame = this._register(new MutableDisposable());
	private dirty = true;
	private contextLost = false;
	/** Kept for games that want to say they are animating; the lake always draws every frame while it moves. */
	busy = false;
	/** Runs once before each frame is drawn, for games to move their pieces along. */
	onWillDraw: (() => void) | undefined;
	/** Draws glyphs over a layer, after the scene's own, such as a game's pieces. Called once per layer. */
	overlayPainter: ((overlay: LakeOverlay, frame: ILakeFrame) => void) | undefined;
	/** Runs after each frame is drawn, with the main layer's frame. */
	onDidDraw: ((frame: ILakeFrame) => void) | undefined;

	constructor(container: HTMLElement, private readonly reduced: () => boolean) {
		super();
		this.window = DOM.getWindow(container);
		this.epoch = this.now();
		this.canvas = DOM.append(container, DOM.$<HTMLCanvasElement>('canvas.unwrapped-lake-canvas', { 'aria-hidden': 'true' }));
		const layer = (id: LakeLayer): ILayerState => ({
			id,
			textures: { scene: null, next: null, glyphs: null, ink: null, calm: null, atlas: null, patterns: null, color: null, glyph: null },
			framebuffer: null,
			atlas: undefined,
			grid: undefined,
			origin: { x: 0, y: 0 },
			sceneCanvas: this.window.document.createElement('canvas'),
			nextCanvas: this.window.document.createElement('canvas'),
			overlay: undefined,
			calm: undefined,
			painted: '',
		});
		this.layers = { far: layer('far'), main: layer('main'), near: layer('near') };
		this._register(DOM.addDisposableListener(this.canvas, 'webglcontextlost', e => {
			e.preventDefault();
			this.contextLost = true;
			this.frame.clear();
		}));
		this._register(DOM.addDisposableListener(this.canvas, 'webglcontextrestored', () => {
			this.contextLost = false;
			this.initialize();
			this.layout(this.size.width, this.size.height);
		}));
		this.initialize();
		this._register(toDisposable(() => {
			const gl = this.gl;
			if (gl) {
				for (const id of lakeLayers) {
					for (const texture of Object.values(this.layers[id].textures)) {
						gl.deleteTexture(texture);
					}
					gl.deleteFramebuffer(this.layers[id].framebuffer);
				}
				gl.deleteProgram(this.cellProgram ?? null);
				gl.deleteProgram(this.pixelProgram ?? null);
			}
		}));
	}

	/** The main layer's grid, where the page's subject is drawn. */
	get grid(): ILakeGrid | undefined {
		return this.layers.main.grid;
	}

	get palette(): ILakePalette | undefined {
		return this.paletteValue;
	}

	get supported(): boolean {
		return !!this.gl;
	}

	private now(): number {
		return this.window.performance.now();
	}

	private initialize(): void {
		const gl = this.canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
		if (!gl) {
			return;
		}
		this.gl = gl;
		this.uniforms.clear();
		this.cellProgram = this.program(gl, vertexSource, cellSource);
		this.pixelProgram = this.program(gl, vertexSource, pixelSource);
		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		for (const program of [this.cellProgram, this.pixelProgram]) {
			if (program) {
				const location = gl.getAttribLocation(program, 'aPosition');
				gl.enableVertexAttribArray(location);
				gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
			}
		}
		for (const id of lakeLayers) {
			const layer = this.layers[id];
			for (const key of Object.keys(layer.textures) as LayerTexture[]) {
				const texture = gl.createTexture();
				gl.bindTexture(gl.TEXTURE_2D, texture);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
				layer.textures[key] = texture;
			}
			layer.framebuffer = gl.createFramebuffer();
			layer.atlas = undefined;
			layer.painted = '';
		}
	}

	private program(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | undefined {
		const compile = (type: number, source: string) => {
			const shader = gl.createShader(type);
			if (!shader) {
				return undefined;
			}
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
				const log = gl.getShaderInfoLog(shader);
				gl.deleteShader(shader);
				throw new Error(`Reflections lake shader failed: ${log}`);
			}
			return shader;
		};
		const program = gl.createProgram();
		const vs = compile(gl.VERTEX_SHADER, vertex);
		const fs = compile(gl.FRAGMENT_SHADER, fragment);
		if (!program || !vs || !fs) {
			return undefined;
		}
		gl.attachShader(program, vs);
		gl.attachShader(program, fs);
		gl.bindAttribLocation(program, 0, 'aPosition');
		gl.linkProgram(program);
		gl.deleteShader(vs);
		gl.deleteShader(fs);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			throw new Error(`Reflections lake program failed: ${gl.getProgramInfoLog(program)}`);
		}
		return program;
	}

	private uniform(program: WebGLProgram, name: string): WebGLUniformLocation | null {
		const key = `${program === this.cellProgram ? 'cell' : 'pixel'}:${name}`;
		if (!this.uniforms.has(key)) {
			this.uniforms.set(key, this.gl!.getUniformLocation(program, name));
		}
		return this.uniforms.get(key) ?? null;
	}

	/**
	 * Measures the font and draws every glyph into a layer's atlas once, at the device's pixel size, then measures each
	 * art glyph's shape as a 3 by 6 grid of ink, so cells can be matched against it whatever the monospace font is.
	 */
	private buildAtlas(layer: ILayerState, dpr: number, fontSize: number): IAtlas {
		const canvas = this.window.document.createElement('canvas');
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const fontFamily = EDITOR_FONT_DEFAULTS.fontFamily;
		const cellHeight = Math.max(5, Math.round(fontSize * lineHeight * dpr));
		const fontPixels = cellHeight / lineHeight;
		const font = `500 ${fontPixels}px ${fontFamily}`;
		context.font = font;
		const cellWidth = Math.max(3, Math.round(context.measureText('M').width));
		canvas.width = cellWidth * atlasColumns;
		canvas.height = cellHeight * atlasRows;
		context.font = font;
		context.textBaseline = 'alphabetic';
		context.fillStyle = '#ffffff';
		const metrics = context.measureText('Mg|');
		const ascent = metrics.fontBoundingBoxAscent || fontPixels * 0.78;
		const descent = metrics.fontBoundingBoxDescent || fontPixels * 0.22;
		const baseline = Math.round((cellHeight - (ascent + descent)) / 2 + ascent);
		for (let i = 1; i < glyphCount; i++) {
			const ch = String.fromCharCode(32 + i);
			const x = (i % atlasColumns) * cellWidth;
			const y = Math.floor(i / atlasColumns) * cellHeight;
			context.save();
			context.beginPath();
			context.rect(x, y, cellWidth, cellHeight);
			context.clip();
			context.fillText(ch, x + (cellWidth - context.measureText(ch).width) / 2, y + baseline);
			context.restore();
		}
		const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
		const coverage = (ch: string) => {
			const i = glyphIndex(ch);
			const x0 = (i % atlasColumns) * cellWidth;
			const y0 = Math.floor(i / atlasColumns) * cellHeight;
			let ink = 0;
			for (let y = y0; y < y0 + cellHeight; y++) {
				for (let x = x0; x < x0 + cellWidth; x++) {
					ink += pixels[(y * canvas.width + x) * 4 + 3];
				}
			}
			return ink;
		};
		// The ramp keeps glyphs that step evenly in ink, so shading has no jumps.
		const sorted = [...new Set(toneCandidates[layer.id])].sort((a, b) => coverage(a) - coverage(b));
		const low = coverage(sorted[0]);
		const high = coverage(sorted[sorted.length - 1]);
		const tones: string[] = [];
		for (let k = 0; k < maxTones; k++) {
			const target = low + (high - low) * k / (maxTones - 1);
			const ch = sorted.reduce((best, candidate) => Math.abs(coverage(candidate) - target) < Math.abs(coverage(best) - target) ? candidate : best, sorted[0]);
			if (!tones.includes(ch)) {
				tones.push(ch);
			}
		}
		const glyphs = [...tones, ...edgeCandidates].slice(0, maxShapes);
		const blocks = subColumns * subRows;
		const patterns = new Uint8Array(blocks * glyphs.length);
		const shapes = new Float32Array(maxShapes);
		const means = new Float32Array(maxShapes);
		let densest = 0;
		glyphs.forEach((ch, g) => {
			const i = glyphIndex(ch);
			const x0 = (i % atlasColumns) * cellWidth;
			const y0 = Math.floor(i / atlasColumns) * cellHeight;
			let sum = 0;
			for (let by = 0; by < subRows; by++) {
				for (let bx = 0; bx < subColumns; bx++) {
					const xa = x0 + Math.floor(bx * cellWidth / subColumns);
					const xb = x0 + Math.floor((bx + 1) * cellWidth / subColumns);
					const ya = y0 + Math.floor(by * cellHeight / subRows);
					const yb = y0 + Math.floor((by + 1) * cellHeight / subRows);
					let ink = 0;
					for (let y = ya; y < yb; y++) {
						for (let x = xa; x < xb; x++) {
							ink += pixels[(y * canvas.width + x) * 4 + 3];
						}
					}
					const value = ink / Math.max(1, (xb - xa) * (yb - ya) * 255);
					patterns[g * blocks + by * subColumns + bx] = Math.round(value * 255);
					sum += value;
				}
			}
			shapes[g] = i;
			means[g] = sum / blocks;
			densest = Math.max(densest, means[g]);
		});
		const gl = this.gl!;
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.bindTexture(gl.TEXTURE_2D, layer.textures.atlas);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
		gl.bindTexture(gl.TEXTURE_2D, layer.textures.patterns);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, blocks, glyphs.length, 0, gl.RED, gl.UNSIGNED_BYTE, patterns);
		return { key: `${layer.id}:${dpr}:${fontSize}`, cellWidth, cellHeight, shapes, means, toneCount: tones.length, shapeCount: glyphs.length, gain: densest };
	}

	setPalette(palette: ILakePalette): void {
		this.paletteValue = palette;
		this.version++;
		this.requestDraw();
	}

	/** The workbench font, for type drawn into the art. */
	setFont(font: string): void {
		if (this.font !== font) {
			this.font = font;
			this.version++;
			this.requestDraw();
		}
	}

	/** Each layer's glyph size in CSS pixels, for small surfaces like the invitation. Leave out to pick them from the width. */
	setFontSizes(sizes: Partial<Record<LakeLayer, number>>): void {
		this.fontSizes = sizes;
	}

	/** Where the water starts, as a share of the height. */
	setHorizon(fraction: number): void {
		this.horizonFraction = fraction;
		this.layout(this.size.width, this.size.height);
	}

	/** The art stays below this line, in CSS pixels. */
	setSafeTop(y: number): void {
		if (this.safeTop !== y) {
			this.safeTop = y;
			this.version++;
			this.requestDraw();
		}
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			this.requestDraw();
		} else {
			this.frame.clear();
		}
	}

	private fontSize(id: LakeLayer, width: number): number {
		const base = this.fontSizes[id] ?? defaultFontSizes[id];
		// Narrow views get slightly larger glyphs, so a small panel is still a picture rather than noise.
		return this.fontSizes[id] !== undefined ? base : width < 520 ? base * 1.15 : width > 1800 ? base * 1.08 : base;
	}

	layout(width: number, height: number): void {
		const gl = this.gl;
		this.size = { width, height };
		if (!gl || width <= 0 || height <= 0) {
			return;
		}
		const dpr = this.window.devicePixelRatio || 1;
		this.dpr = dpr;
		const pixelWidth = Math.max(1, Math.round(width * dpr));
		const pixelHeight = Math.max(1, Math.round(height * dpr));
		this.canvas.width = pixelWidth;
		this.canvas.height = pixelHeight;
		this.canvas.style.width = `${width}px`;
		this.canvas.style.height = `${height}px`;
		// Every layer meets the water at the same line, so their reflections line up.
		const horizonY = Math.round(height * this.horizonFraction);
		for (const id of lakeLayers) {
			const layer = this.layers[id];
			const fontSize = this.fontSize(id, width);
			if (layer.atlas?.key !== `${id}:${dpr}:${fontSize}`) {
				layer.atlas = this.buildAtlas(layer, dpr, fontSize);
			}
			const atlas = layer.atlas;
			const cols = Math.max(1, Math.floor(pixelWidth / atlas.cellWidth) + 2);
			const rows = Math.max(2, Math.floor(pixelHeight / atlas.cellHeight));
			const cellWidth = atlas.cellWidth / dpr;
			const cellHeight = atlas.cellHeight / dpr;
			// A spare column on each side covers the parallax drift.
			layer.origin = { x: -atlas.cellWidth, y: Math.floor((pixelHeight - rows * atlas.cellHeight) / 2) };
			const left = layer.origin.x / dpr;
			const top = layer.origin.y / dpr;
			const horizon = Math.max(1, Math.min(rows - 1, Math.round((horizonY - top) / cellHeight)));
			layer.grid = { cols, rows, cellWidth, cellHeight, left, top, horizon, horizonY: top + horizon * cellHeight, width, height };
			for (const canvas of [layer.sceneCanvas, layer.nextCanvas]) {
				canvas.width = cols * subColumns;
				canvas.height = rows * subRows;
			}
			if (layer.overlay?.cols !== cols || layer.overlay.rows !== rows) {
				layer.overlay = new LakeOverlay(cols, rows);
			}
			layer.calm = new Uint8Array(cols * rows);
			for (const texture of [layer.textures.color, layer.textures.glyph]) {
				gl.bindTexture(gl.TEXTURE_2D, texture);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
			}
			gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
			gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layer.textures.color, 0);
			gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, layer.textures.glyph, 0);
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		}
		this.paintCalm();
		this.version++;
		this.draw();
	}

	/** Shows a scene. From a point, it spreads across the lake like a ripple, and the returned time is how long that takes. */
	show(scene: ILakeScene, from?: { readonly x: number; readonly y: number }): number {
		const now = this.now();
		const grid = this.grid;
		if (!from || this.reduced() || !this.scene || !grid) {
			this.scene = scene;
			this.sceneStart = now;
			this.next = undefined;
			this.wipe = undefined;
			this.requestDraw();
			return 0;
		}
		if (this.next && this.wipe) {
			// A page turn in progress finishes at once, so the new one starts from a settled lake.
			this.scene = this.next;
			this.sceneStart = this.nextStart;
		}
		const { width, height } = grid;
		const radius = Math.max(...[[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => Math.hypot(x - from.x, y - from.y))) + 40;
		const duration = radius / lakeWipeSpeed * 1000;
		this.next = scene;
		this.nextStart = now;
		this.wipe = { x: from.x, y: from.y, start: now, duration, radius };
		this.ripple(from.x, from.y, 1.2);
		this.requestDraw();
		return duration;
	}

	/** Drops a ripple at a point on the water, in CSS pixels. Points in the sky are ignored. */
	ripple(x: number, y: number, strength = 1): void {
		const grid = this.grid;
		if (!grid || this.reduced() || y < grid.horizonY) {
			return;
		}
		const at = (this.now() - this.epoch) / 1000;
		this.ripples = this.ripples.filter(ripple => at - ripple.at < rippleLife);
		this.ripples.push({ x, y, at, strength });
		if (this.ripples.length > maxRipples) {
			this.ripples.splice(0, this.ripples.length - maxRipples);
		}
		this.requestDraw();
	}

	/** Quiets the art behind these areas, in CSS pixels, so the words over it stay easy to read. */
	setCalm(rects: readonly ILakeRect[]): void {
		this.calmRects = rects;
		this.paintCalm();
		this.requestDraw();
	}

	private paintCalm(): void {
		const gl = this.gl;
		for (const id of lakeLayers) {
			const layer = this.layers[id];
			const grid = layer.grid;
			const calm = layer.calm;
			if (!grid || !calm) {
				continue;
			}
			calm.fill(0);
			for (const rect of this.calmRects) {
				const c0 = Math.floor((rect.x - grid.left) / grid.cellWidth) - 1;
				const c1 = Math.ceil((rect.x + rect.width - grid.left) / grid.cellWidth) + 1;
				const r0 = Math.floor((rect.y - grid.top) / grid.cellHeight);
				const r1 = Math.ceil((rect.y + rect.height - grid.top) / grid.cellHeight);
				for (let r = Math.max(0, r0 - 1); r < Math.min(grid.rows, r1 + 1); r++) {
					for (let c = Math.max(0, c0 - 1); c < Math.min(grid.cols, c1 + 1); c++) {
						// A soft edge one cell wide, so the quiet area fades in rather than cutting a box out of the art.
						const inside = r >= r0 && r < r1 && c >= c0 && c < c1;
						const i = r * grid.cols + c;
						calm[i] = Math.max(calm[i], inside ? 255 : 120);
					}
				}
			}
			if (gl) {
				gl.bindTexture(gl.TEXTURE_2D, layer.textures.calm);
				gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, grid.cols, grid.rows, 0, gl.RED, gl.UNSIGNED_BYTE, calm);
			}
		}
	}

	/** Where the pointer is, in CSS pixels, or undefined once it leaves. */
	setPointer(point: { readonly x: number; readonly y: number } | undefined): void {
		this.pointer = point ? { x: point.x, y: point.y } : undefined;
		this.requestDraw();
	}

	/** The main layer's cell at a point, in CSS pixels. */
	cellAt(x: number, y: number): { c: number; r: number } | undefined {
		const grid = this.grid;
		if (!grid) {
			return undefined;
		}
		const c = Math.floor((x - grid.left) / grid.cellWidth);
		const r = Math.floor((y - grid.top) / grid.cellHeight);
		return c >= 0 && r >= 0 && c < grid.cols && r < grid.rows ? { c, r } : undefined;
	}

	private frameFor(layer: ILayerState, scene: ILakeScene | undefined, start: number, now: number, reduced: boolean): ILakeFrame {
		const grid = layer.grid!;
		const cell = this.pointer && {
			c: Math.floor((this.pointer.x - grid.left) / grid.cellWidth),
			r: Math.floor((this.pointer.y - grid.top) / grid.cellHeight),
		};
		return {
			layer: layer.id,
			grid,
			unit: this.layers.main.grid?.cellHeight ?? grid.cellHeight,
			palette: this.paletteValue!,
			t: reduced ? Math.max(scene?.settle ?? 0, 1e6) : now - start,
			clock: reduced ? 0 : (now - this.epoch) / 1000,
			reduced,
			pointer: cell && this.pointer ? { ...cell, x: this.pointer.x, y: this.pointer.y } : undefined,
			safeTop: this.safeTop,
			font: this.font,
		};
	}

	requestDraw(): void {
		this.dirty = true;
		this.schedule();
	}

	private schedule(): void {
		if (this.frame.value || !this.visible || this.contextLost) {
			return;
		}
		this.frame.value = DOM.scheduleAtNextAnimationFrame(this.window, () => {
			this.frame.clear();
			if (this.dirty || !this.reduced()) {
				this.draw();
			}
			if (!this.reduced() && this.visible) {
				this.schedule();
			}
		});
	}

	/** Draws a frame right away, for example to copy it into an image. */
	draw(): void {
		const gl = this.gl;
		const palette = this.paletteValue;
		const main = this.layers.main.grid;
		if (!gl || !main || !palette || !this.cellProgram || !this.pixelProgram || this.contextLost || lakeLayers.some(id => !this.layers[id].atlas)) {
			return;
		}
		const now = this.now();
		this.dirty = false;
		const reduced = this.reduced();
		if (this.wipe && (reduced || now - this.wipe.start >= this.wipe.duration)) {
			this.scene = this.next;
			this.sceneStart = this.nextStart;
			this.next = undefined;
			this.wipe = undefined;
		}
		const clock = (now - this.epoch) / 1000;
		this.ripples = this.ripples.filter(ripple => clock - ripple.at < rippleLife);
		// The pointer's place across the view, eased, so the layers drift apart as it moves.
		const target = this.pointer && !reduced ? this.pointer.x / Math.max(1, main.width) - 0.5 : 0;
		this.drift += (target - this.drift) * 0.08;
		this.onWillDraw?.();
		const wipe = this.wipe;
		const radius = wipe ? Math.min(1, (now - wipe.start) / wipe.duration) * wipe.radius : 0;
		const ripples = new Float32Array(maxRipples * 4);
		this.ripples.forEach((ripple, i) => ripples.set([ripple.x, ripple.y, ripple.at, ripple.strength], i * 4));
		let mainFrame: ILakeFrame | undefined;

		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		const upload = (texture: WebGLTexture | null, source: HTMLCanvasElement) => {
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
		};
		// Each layer's scene first, so nearer layers can hide what is behind them.
		const frames = new Map<LakeLayer, { frame: ILakeFrame; next: ILakeFrame | undefined }>();
		for (const id of lakeLayers) {
			const layer = this.layers[id];
			const frame = this.frameFor(layer, this.scene, this.sceneStart, now, reduced);
			const key = `${this.version}:${id}`;
			const still = !!this.scene?.still?.includes(id) && frame.t > (this.scene?.settle ?? 0) + 100 && !this.next;
			const paintedKey = `${key}:${this.sceneStart}`;
			if (!still || layer.painted !== paintedKey) {
				this.paintScene(layer.sceneCanvas, this.scene, frame);
				upload(layer.textures.scene, layer.sceneCanvas);
				layer.painted = still ? paintedKey : '';
			}
			let next: ILakeFrame | undefined;
			if (this.next) {
				next = this.frameFor(layer, this.next, this.nextStart, now, reduced);
				this.paintScene(layer.nextCanvas, this.next, next);
				upload(layer.textures.next, layer.nextCanvas);
			}
			frames.set(id, { frame, next });
			if (id === 'main') {
				mainFrame = next ?? frame;
			}
		}

		gl.clearColor(0, 0, 0, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, this.canvas.width, this.canvas.height);
		gl.clear(gl.COLOR_BUFFER_BIT);
		const bind = (program: WebGLProgram, name: string, unit: number, texture: WebGLTexture | null) => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.uniform1i(this.uniform(program, name), unit);
		};
		for (const id of lakeLayers) {
			const layer = this.layers[id];
			const grid = layer.grid!;
			const atlas = layer.atlas!;
			const { frame, next } = frames.get(id)!;
			const overlay = layer.overlay!;
			overlay.clear();
			if (wipe && this.next && next) {
				const inside = (c: number, r: number) => Math.hypot(grid.left + (c + 0.5) * grid.cellWidth - wipe.x, grid.top + (r + 0.5) * grid.cellHeight - wipe.y) < radius;
				overlay.mask = (c, r) => !inside(c, r);
				this.scene?.overlay?.(overlay, frame);
				overlay.mask = inside;
				this.next.overlay?.(overlay, next);
				overlay.mask = undefined;
			} else {
				this.scene?.overlay?.(overlay, frame);
			}
			this.overlayPainter?.(overlay, next ?? frame);
			gl.bindTexture(gl.TEXTURE_2D, layer.textures.glyphs);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, grid.cols, grid.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, overlay.glyphs);
			gl.bindTexture(gl.TEXTURE_2D, layer.textures.ink);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, grid.cols, grid.rows, 0, gl.RED, gl.UNSIGNED_BYTE, overlay.ink);

			// The cell pass: one fragment per cell picks its glyph and color.
			const cell = this.cellProgram;
			gl.useProgram(cell);
			gl.disable(gl.BLEND);
			gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
			gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
			gl.viewport(0, 0, grid.cols, grid.rows);
			bind(cell, 'uScene', 0, layer.textures.scene);
			bind(cell, 'uNext', 1, this.next ? layer.textures.next : layer.textures.scene);
			bind(cell, 'uGlyphs', 2, layer.textures.glyphs);
			bind(cell, 'uInk', 3, layer.textures.ink);
			bind(cell, 'uCalm', 4, layer.textures.calm);
			bind(cell, 'uPatterns', 5, layer.textures.patterns);
			// The layers in front of this one, whose art hides it.
			const fronts = lakeLayers.slice(lakeLayers.indexOf(id) + 1).map(front => this.layers[front]);
			const frontTexture = (front: ILayerState | undefined, next: boolean) => front ? (next && this.next ? front.textures.next : front.textures.scene) : layer.textures.scene;
			bind(cell, 'uFrontA', 6, frontTexture(fronts[0], false));
			bind(cell, 'uFrontB', 7, frontTexture(fronts[1], false));
			bind(cell, 'uFrontNextA', 8, frontTexture(fronts[0], true));
			bind(cell, 'uFrontNextB', 9, frontTexture(fronts[1], true));
			gl.uniform1i(this.uniform(cell, 'uFronts'), fronts.length);
			const geometry = (front: ILayerState | undefined, name: string) => {
				const g = front?.grid ?? grid;
				gl.uniform4f(this.uniform(cell, `uFrontGeom${name}`), g.left, g.top, g.cellWidth, g.cellHeight);
				gl.uniform3i(this.uniform(cell, `uFrontSize${name}`), g.cols, g.rows, g.horizon);
			};
			geometry(fronts[0], 'A');
			geometry(fronts[1], 'B');
			gl.uniform2i(this.uniform(cell, 'uGrid'), grid.cols, grid.rows);
			gl.uniform1i(this.uniform(cell, 'uHorizon'), grid.horizon);
			gl.uniform2f(this.uniform(cell, 'uCell'), grid.cellWidth, grid.cellHeight);
			gl.uniform2f(this.uniform(cell, 'uLeftTop'), grid.left, grid.top);
			gl.uniform1f(this.uniform(cell, 'uUnit'), main.cellHeight);
			gl.uniform1f(this.uniform(cell, 'uTime'), reduced ? 0 : clock);
			gl.uniform1f(this.uniform(cell, 'uMotion'), reduced ? 0 : 1);
			gl.uniform1f(this.uniform(cell, 'uSurface'), id === 'main' ? 1 : 0);
			gl.uniform1f(this.uniform(cell, 'uFade'), fade[id]);
			gl.uniform4fv(this.uniform(cell, 'uRipples'), ripples);
			gl.uniform1i(this.uniform(cell, 'uRippleCount'), reduced ? 0 : this.ripples.length);
			gl.uniform4f(this.uniform(cell, 'uWipe'), wipe?.x ?? 0, wipe?.y ?? 0, radius, wipe ? 1 - 0.6 * radius / wipe.radius : 0);
			gl.uniform1fv(this.uniform(cell, 'uShapes'), atlas.shapes);
			gl.uniform1fv(this.uniform(cell, 'uShapeMeans'), atlas.means);
			gl.uniform1i(this.uniform(cell, 'uToneCount'), atlas.toneCount);
			gl.uniform1i(this.uniform(cell, 'uShapeCount'), atlas.shapeCount);
			gl.uniform1f(this.uniform(cell, 'uGain'), atlas.gain);
			gl.uniform1f(this.uniform(cell, 'uTone'), 0.8);
			gl.uniform3f(this.uniform(cell, 'uWater'), palette.water[0] / 255, palette.water[1] / 255, palette.water[2] / 255);
			gl.uniform3f(this.uniform(cell, 'uGlint'), palette.glint[0] / 255, palette.glint[1] / 255, palette.glint[2] / 255);
			const night = lakeMix(palette.brand, palette.purple, 0.5);
			gl.uniform3f(this.uniform(cell, 'uNight'), night[0] / 255, night[1] / 255, night[2] / 255);
			const shown = this.next && next ? { scene: this.next, frame: next } : { scene: this.scene, frame };
			const light = id === 'main' ? shown.scene?.light?.(shown.frame) : undefined;
			gl.uniform3f(this.uniform(cell, 'uLight'), light?.x ?? 0, light?.radius ?? 0, light?.strength ?? 0);
			gl.drawArrays(gl.TRIANGLES, 0, 3);

			// The pixel pass: each cell's glyph, drawn from the atlas over the layers behind it.
			const pixel = this.pixelProgram;
			gl.useProgram(pixel);
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, this.canvas.width, this.canvas.height);
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			bind(pixel, 'uColor', 0, layer.textures.color);
			bind(pixel, 'uGlyph', 1, layer.textures.glyph);
			bind(pixel, 'uAtlas', 2, layer.textures.atlas);
			gl.uniform2i(this.uniform(pixel, 'uGrid'), grid.cols, grid.rows);
			gl.uniform2i(this.uniform(pixel, 'uCellPixels'), atlas.cellWidth, atlas.cellHeight);
			const drift = Math.round(-this.drift * parallax[id] * this.dpr);
			gl.uniform2i(this.uniform(pixel, 'uOrigin'), layer.origin.x + drift, layer.origin.y);
			gl.uniform1f(this.uniform(pixel, 'uCanvasHeight'), this.canvas.height);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		}
		gl.disable(gl.BLEND);
		if (mainFrame) {
			this.onDidDraw?.(mainFrame);
		}
	}

	private paintScene(canvas: HTMLCanvasElement, scene: ILakeScene | undefined, frame: ILakeFrame): void {
		const ctx = canvas.getContext('2d')!;
		const { grid } = frame;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		if (!scene) {
			return;
		}
		// Scenes draw in CSS pixels; the canvas has 3 by 6 pixels per cell.
		const sx = subColumns / grid.cellWidth;
		const sy = subRows / grid.cellHeight;
		ctx.setTransform(sx, 0, 0, sy, -grid.left * sx, -grid.top * sy);
		ctx.save();
		ctx.beginPath();
		ctx.rect(grid.left, 0, grid.width - 2 * grid.left, grid.horizonY);
		ctx.clip();
		scene.paint(ctx, frame);
		ctx.restore();
	}
}
