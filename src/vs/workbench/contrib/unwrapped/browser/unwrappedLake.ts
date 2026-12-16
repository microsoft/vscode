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

/** Every printable ASCII character, in code order: glyph `i` is character `32 + i`. */
const glyphCount = 95;
const atlasColumns = 16;
const atlasRows = Math.ceil(glyphCount / atlasColumns);
/** Glyphs that stand for an amount of ink. They are sorted by how much ink they really have in the font, at runtime. */
const fillCandidates = '.`\',:;+*ocvxzaenusmwXZOQ0kdbpqhB8%&#MW@';
const waterCandidates = '.-~=';
const maxRamp = 24;
const maxWaterRamp = 6;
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
	readonly grid: ILakeGrid;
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
 * One page's art. It paints the sky into a canvas with one pixel per cell, in CSS pixel coordinates: a pixel's color
 * becomes its glyph's color and its alpha becomes how much ink the glyph has. The water reflects whatever the sky shows.
 */
export interface ILakeScene {
	paint(ctx: CanvasRenderingContext2D, frame: ILakeFrame): void;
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

	/** Shades a cell with ink from the art's ramp, as if it were part of the art. */
	shade(c: number, r: number, color: LakeRgb, ink: number): void {
		this.set(c, r, color, 255, ink);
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

/** Picks every cell's glyph and color: the sky with line glyphs on its edges, the water reflecting it, ripples, page turns and the overlay. */
const cellSource = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uScene;
uniform sampler2D uNext;
uniform sampler2D uGlyphs;
uniform sampler2D uInk;
uniform sampler2D uCalm;
uniform ivec2 uGrid;
uniform int uHorizon;
uniform vec2 uCell;
uniform float uTime;
uniform float uMotion;
uniform vec4 uRipples[${maxRipples}];
uniform int uRippleCount;
uniform vec4 uWipe;
uniform float uRamp[${maxRamp}];
uniform int uRampLength;
uniform float uWaterRamp[${maxWaterRamp}];
uniform int uWaterLength;
uniform vec4 uEdges;
uniform float uFloor;
uniform vec3 uWater;
uniform vec3 uGlint;
uniform vec3 uLight;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outGlyph;

const float bayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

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

float dither(ivec2 cell) {
	// Half ordered, half random, so flat areas get an even texture without a visible grid of repeating letters.
	return 0.55 * ((bayer[(cell.y & 3) * 4 + (cell.x & 3)] + 0.5) / 16.0 - 0.5) + 0.45 * (hash(vec2(cell)) - 0.5);
}

vec4 sky(ivec2 cell, bool next) {
	if (cell.y < 0 || cell.y >= uHorizon) {
		return vec4(0.0);
	}
	cell.x = clamp(cell.x, 0, uGrid.x - 1);
	return next ? texelFetch(uNext, cell, 0) : texelFetch(uScene, cell, 0);
}

float ramp(float ink, ivec2 cell, out float level) {
	float n = float(uRampLength);
	float k = ink * (n + 1.0) + dither(cell) * 0.95;
	if (k < 1.0) {
		level = 0.0;
		return -1.0;
	}
	int i = min(int(k) - 1, uRampLength - 1);
	level = (float(i) + 1.0) / n;
	return uRamp[i];
}

float waterRamp(float ink, ivec2 cell, out float level) {
	float n = float(uWaterLength);
	float k = ink * (n + 1.0) + dither(cell) * 0.95;
	if (k < 1.0) {
		level = 0.0;
		return -1.0;
	}
	int i = min(int(k) - 1, uWaterLength - 1);
	level = (float(i) + 1.0) / n;
	return uWaterRamp[i];
}

void main() {
	ivec2 cell = ivec2(gl_FragCoord.xy);
	vec2 px = (vec2(cell) + 0.5) * uCell;
	float calm = texelFetch(uCalm, cell, 0).r;
	bool next = false;
	float front = 0.0;
	if (uWipe.w > 0.0) {
		float d = distance(px, uWipe.xy);
		next = d < uWipe.z;
		front = exp(-sq((d - uWipe.z) / 26.0)) * uWipe.w;
	}
	vec3 color = vec3(0.0);
	float glyph = -1.0;
	float strength = 0.0;
	bool flip = false;
	float level;

	if (cell.y < uHorizon) {
		ivec2 at = cell;
		at.x += int(round(sin(float(cell.y) * 0.8 + uTime * 9.0) * front * 2.5));
		vec4 s = sky(at, next);
		// Faint ink fades a little more, so haze stays a fine stipple instead of a pattern of mid glyphs.
		float ink = pow(s.a, 1.2) * (1.0 - 0.86 * calm);
		color = s.rgb;
		float tl = sky(at + ivec2(-1, -1), next).a;
		float t = sky(at + ivec2(0, -1), next).a;
		float tr = sky(at + ivec2(1, -1), next).a;
		float l = sky(at + ivec2(-1, 0), next).a;
		float r = sky(at + ivec2(1, 0), next).a;
		float bl = sky(at + ivec2(-1, 1), next).a;
		float b = sky(at + ivec2(0, 1), next).a;
		float br = sky(at + ivec2(1, 1), next).a;
		float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
		float gy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
		float edge = length(vec2(gx, gy));
		float around = (tl + t + tr + l + r + bl + b + br) / 8.0;
		// Line glyphs go on the inner side of an edge only, so outlines are one glyph thick.
		if (edge > 1.3 && ink > 0.3 && s.a >= around && calm < 0.4) {
			float ax = abs(gx);
			float ay = abs(gy);
			if (ay > ax * 2.2) {
				glyph = gy > 0.0 ? uEdges.y : uFloor;
			} else if (ax > ay * 2.2) {
				glyph = uEdges.x;
			} else {
				glyph = gx * gy > 0.0 ? uEdges.z : uEdges.w;
			}
			strength = clamp(0.62 + 0.38 * ink, 0.0, 1.0);
		} else {
			glyph = ramp(ink, cell, level);
			strength = 0.34 + 0.66 * level;
		}
	} else {
		float rows = max(1.0, float(uGrid.y - uHorizon));
		float depth = (float(cell.y - uHorizon) + 0.5) / rows;
		float amplitude = uMotion * (0.35 + 2.8 * depth * depth);
		float w1 = sin(float(cell.y) * (2.2 - 1.4 * depth) + uTime * 1.5 + float(cell.x) * 0.031);
		float w2 = sin(float(cell.y) * 0.73 - uTime * 0.85 + float(cell.x) * 0.017 + 1.7);
		float shift = amplitude * (0.65 * w1 + 0.35 * w2);
		float ripple = 0.0;
		float push = 0.0;
		float horizonY = float(uHorizon) * uCell.y;
		float waterHeight = rows * uCell.y;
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
			vec2 offset = vec2(px.x - rp.x, (px.y - rp.y) / roundness);
			float dist = length(offset);
			float radius = age * (60.0 + 110.0 * at);
			float width = 5.0 + 10.0 * age;
			float fade = 1.0 - age / ${rippleLife.toFixed(1)};
			fade *= fade;
			float ring = exp(-sq((dist - radius) / width));
			float inner = exp(-sq((dist - radius * 0.62) / (width * 0.8))) * 0.55;
			ripple += (ring + inner) * fade * rp.w;
			push += (ring - inner) * fade * rp.w * sign(offset.x) * 1.8;
		}
		ripple = min(ripple, 1.4);
		int mirror = 2 * uHorizon - 1 - cell.y;
		int sx = int(floor(float(cell.x) + 0.5 + shift + push));
		vec4 s = sky(ivec2(sx, mirror), next);
		float reflected = s.a * mix(0.8, 0.4, depth) * (1.0 - 0.86 * calm);
		float streaks = noise(vec2(float(cell.x) * 0.06 + uTime * 0.1 * uMotion, float(cell.y) * 1.4));
		float surface = ((0.09 + 0.16 * depth) * smoothstep(0.3, 0.92, streaks) + ripple * 0.72) * (1.0 - 0.86 * calm);
		// A light in the sky lays a path of glints on the wave crests, widening as it comes closer.
		float glitter = 0.0;
		if (uLight.z > 0.0) {
			float spread = uLight.y * (0.5 + 2.6 * depth);
			float across = abs(px.x - uLight.x - shift * uCell.x * 1.5);
			float crest = 0.6 * w1 + 0.4 * w2 + (hash(vec2(cell) + floor(uTime * 3.0) * uMotion) - 0.5) * 0.7;
			glitter = exp(-sq(across / spread)) * smoothstep(0.35, 0.95, crest) * uLight.z * (1.0 - 0.86 * calm);
			surface = max(surface, glitter);
		}
		// Moonlight glints over the reflection where they are strong.
		if (reflected > surface && glitter < 0.3) {
			glyph = ramp(reflected, cell, level);
			flip = true;
			color = mix(s.rgb, uWater, 0.18 + 0.34 * depth);
			if (uMotion > 0.0 && w1 > 0.94) {
				color = mix(color, uGlint, 0.5);
			}
			strength = (0.34 + 0.66 * level) * mix(0.96, 0.72, depth);
		} else {
			glyph = waterRamp(surface, cell, level);
			color = mix(uWater, uGlint, clamp(ripple * 0.65 + glitter * 1.4, 0.0, 0.9));
			strength = 0.3 + 0.62 * level + 0.3 * glitter;
		}
	}

	if (front > 0.22 && calm < 0.4) {
		float g = waterRamp(min(1.0, front), cell, level);
		if (g >= 0.0) {
			glyph = g;
			color = mix(color, uGlint, 0.75);
			strength = max(strength, 0.45 + 0.55 * front);
			flip = false;
		}
	}

	vec4 o = texelFetch(uGlyphs, cell, 0);
	float code = floor(o.a * 255.0 + 0.5);
	if (code > 0.5) {
		float amount = texelFetch(uInk, cell, 0).r;
		if (code > 254.5) {
			float g = ramp(amount, cell, level);
			if (g >= 0.0) {
				glyph = g;
				color = o.rgb;
				strength = 0.42 + 0.58 * level;
				flip = false;
			}
		} else {
			glyph = code - 1.0;
			color = o.rgb;
			strength = amount * (1.0 - 0.75 * calm);
			flip = false;
		}
	}

	if (glyph < 0.0 || strength <= 0.003) {
		outColor = vec4(0.0);
		outGlyph = vec4(0.0);
		return;
	}
	outColor = vec4(color * strength, strength);
	outGlyph = vec4((glyph + 1.0 + (flip ? 128.0 : 0.0)) / 255.0, 0.0, 0.0, 1.0);
}`;

/** Draws each cell's glyph from the atlas, pixel by pixel. Reflected glyphs are drawn upside down. */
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
	bool flip = code > 128.5;
	int glyph = int(flip ? code - 128.0 : code) - 1;
	ivec2 local = p - cell * uCellPixels;
	if (flip) {
		local.y = uCellPixels.y - 1 - local.y;
	}
	ivec2 at = ivec2((glyph % ${atlasColumns}) * uCellPixels.x, (glyph / ${atlasColumns}) * uCellPixels.y) + local;
	outColor = texelFetch(uAtlas, at, 0).a * texelFetch(uColor, cell, 0);
}`;

interface IAtlas {
	readonly cellWidth: number;
	readonly cellHeight: number;
	readonly ramp: Float32Array;
	readonly rampLength: number;
	readonly water: Float32Array;
	readonly waterLength: number;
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
 * A lake of glyphs, drawn on the GPU: every cell of a fine grid holds one character, chosen from a ramp measured in the
 * editor font, so the art is dense from edge to edge. The sky is painted by a scene; the water below the horizon
 * mirrors it, glyphs and all, with calm waves, ripples, and page turns that spread across it like a ripple.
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
	private readonly textures: Record<'scene' | 'next' | 'glyphs' | 'ink' | 'calm' | 'atlas' | 'color' | 'glyph', WebGLTexture | null> = { scene: null, next: null, glyphs: null, ink: null, calm: null, atlas: null, color: null, glyph: null };
	private framebuffer: WebGLFramebuffer | null = null;
	private atlas: IAtlas | undefined;
	private gridValue: ILakeGrid | undefined;
	private dpr = 1;
	private originPixels = { x: 0, y: 0 };
	private readonly sceneCanvas: HTMLCanvasElement;
	private readonly nextCanvas: HTMLCanvasElement;
	/** A fixed, fine variation in ink, one value per cell, so even flat color comes out as varied glyphs, like ink on paper. */
	private readonly grain: HTMLCanvasElement;
	private overlayValue: LakeOverlay | undefined;
	private calm: Uint8Array | undefined;
	private calmRects: readonly ILakeRect[] = [];
	private scene: ILakeScene | undefined;
	private sceneStart = 0;
	private next: ILakeScene | undefined;
	private nextStart = 0;
	private wipe: IWipe | undefined;
	private ripples: IRipple[] = [];
	private readonly epoch: number;
	private pointer: { x: number; y: number } | undefined;
	private safeTop = 0;
	private font = 'system-ui, sans-serif';
	private paletteValue: ILakePalette | undefined;
	private visible = true;
	private horizonFraction = 0.62;
	private fontSize: number | undefined;
	private readonly frame = this._register(new MutableDisposable());
	private lastDraw = 0;
	private dirty = true;
	private contextLost = false;
	/** Draws glyphs over every frame, after the scene's own, such as a game's pieces. */
	overlayPainter: ((overlay: LakeOverlay, frame: ILakeFrame) => void) | undefined;
	/** Runs after each frame is drawn. */
	onDidDraw: ((frame: ILakeFrame) => void) | undefined;

	constructor(container: HTMLElement, private readonly reduced: () => boolean) {
		super();
		this.window = DOM.getWindow(container);
		this.epoch = this.now();
		this.canvas = DOM.append(container, DOM.$<HTMLCanvasElement>('canvas.unwrapped-lake-canvas', { 'aria-hidden': 'true' }));
		this.sceneCanvas = this.window.document.createElement('canvas');
		this.nextCanvas = this.window.document.createElement('canvas');
		this.grain = this.window.document.createElement('canvas');
		this._register(DOM.addDisposableListener(this.canvas, 'webglcontextlost', e => {
			e.preventDefault();
			this.contextLost = true;
			this.frame.clear();
		}));
		this._register(DOM.addDisposableListener(this.canvas, 'webglcontextrestored', () => {
			this.contextLost = false;
			this.initialize();
			if (this.gridValue) {
				this.layout(this.gridValue.width, this.gridValue.height);
			}
		}));
		this.initialize();
		this._register(toDisposable(() => {
			const gl = this.gl;
			if (gl) {
				for (const texture of Object.values(this.textures)) {
					gl.deleteTexture(texture);
				}
				gl.deleteFramebuffer(this.framebuffer);
				gl.deleteProgram(this.cellProgram ?? null);
				gl.deleteProgram(this.pixelProgram ?? null);
			}
		}));
	}

	get grid(): ILakeGrid | undefined {
		return this.gridValue;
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
		for (const key of Object.keys(this.textures) as (keyof UnwrappedLake['textures'])[]) {
			const texture = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			this.textures[key] = texture;
		}
		this.framebuffer = gl.createFramebuffer();
		this.atlas = undefined;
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
	 * Measures the font and draws every glyph into the atlas once, at the device's pixel size. The ramps come from how
	 * much ink each glyph really has, so they stay smooth whatever the platform's monospace font is.
	 */
	private buildAtlas(dpr: number, fontSize: number): IAtlas {
		const canvas = this.window.document.createElement('canvas');
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const fontFamily = EDITOR_FONT_DEFAULTS.fontFamily;
		const cellHeight = Math.max(6, Math.round(fontSize * lineHeight * dpr));
		const fontPixels = cellHeight / lineHeight;
		const font = `500 ${fontPixels}px ${fontFamily}`;
		context.font = font;
		const cellWidth = Math.max(4, Math.round(context.measureText('M').width));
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
			let sum = 0;
			for (let y = y0; y < y0 + cellHeight; y++) {
				for (let x = x0; x < x0 + cellWidth; x++) {
					sum += pixels[(y * canvas.width + x) * 4 + 3];
				}
			}
			return sum / (cellWidth * cellHeight * 255);
		};
		const pick = (candidates: string, length: number) => {
			const sorted = [...candidates].map(ch => ({ ch, ink: coverage(ch) })).filter(item => item.ink > 0).sort((a, b) => a.ink - b.ink);
			const result: number[] = [];
			if (!sorted.length) {
				return result;
			}
			const low = sorted[0].ink;
			const high = sorted[sorted.length - 1].ink;
			let from = 0;
			for (let k = 0; k < length; k++) {
				const target = low + (high - low) * (k / Math.max(1, length - 1));
				let best = from;
				for (let j = from; j < sorted.length; j++) {
					if (Math.abs(sorted[j].ink - target) < Math.abs(sorted[best].ink - target)) {
						best = j;
					}
				}
				if (!result.length || result[result.length - 1] !== glyphIndex(sorted[best].ch)) {
					result.push(glyphIndex(sorted[best].ch));
				}
				from = Math.min(sorted.length - 1, best + 1);
			}
			return result;
		};
		const ramp = pick(fillCandidates, 20);
		const water = pick(waterCandidates, waterCandidates.length);
		const gl = this.gl!;
		gl.bindTexture(gl.TEXTURE_2D, this.textures.atlas);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
		const rampArray = new Float32Array(maxRamp);
		rampArray.set(ramp.slice(0, maxRamp));
		const waterArray = new Float32Array(maxWaterRamp);
		waterArray.set(water.slice(0, maxWaterRamp));
		return { cellWidth, cellHeight, ramp: rampArray, rampLength: Math.min(maxRamp, ramp.length), water: waterArray, waterLength: Math.min(maxWaterRamp, water.length) };
	}

	setPalette(palette: ILakePalette): void {
		this.paletteValue = palette;
		this.requestDraw();
	}

	/** The workbench font, for type drawn into the art. */
	setFont(font: string): void {
		this.font = font;
		this.requestDraw();
	}

	/** The glyphs' size in CSS pixels, for small surfaces like the invitation. Leave out to pick one from the width. */
	setFontSize(size: number | undefined): void {
		this.fontSize = size;
	}

	/** Where the water starts, as a share of the height. */
	setHorizon(fraction: number): void {
		this.horizonFraction = fraction;
		if (this.gridValue) {
			this.layout(this.gridValue.width, this.gridValue.height);
		}
	}

	/** The art stays below this line, in CSS pixels. */
	setSafeTop(y: number): void {
		if (this.safeTop !== y) {
			this.safeTop = y;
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

	layout(width: number, height: number): void {
		const gl = this.gl;
		if (!gl || width <= 0 || height <= 0) {
			return;
		}
		const dpr = this.window.devicePixelRatio || 1;
		// Smaller screens get slightly larger glyphs, so a narrow panel is still a picture rather than noise.
		const fontSize = this.fontSize ?? (width < 520 ? 10 : width > 1800 ? 9.5 : 9);
		if (!this.atlas || this.dpr !== dpr || this.atlas.cellHeight !== Math.max(6, Math.round(fontSize * lineHeight * dpr))) {
			this.dpr = dpr;
			this.atlas = this.buildAtlas(dpr, fontSize);
		}
		const atlas = this.atlas;
		const pixelWidth = Math.max(1, Math.round(width * dpr));
		const pixelHeight = Math.max(1, Math.round(height * dpr));
		this.canvas.width = pixelWidth;
		this.canvas.height = pixelHeight;
		this.canvas.style.width = `${width}px`;
		this.canvas.style.height = `${height}px`;
		const cols = Math.max(1, Math.floor(pixelWidth / atlas.cellWidth));
		const rows = Math.max(2, Math.floor(pixelHeight / atlas.cellHeight));
		this.originPixels = { x: Math.floor((pixelWidth - cols * atlas.cellWidth) / 2), y: Math.floor((pixelHeight - rows * atlas.cellHeight) / 2) };
		const cellWidth = atlas.cellWidth / dpr;
		const cellHeight = atlas.cellHeight / dpr;
		const horizon = Math.max(1, Math.min(rows - 1, Math.round(rows * this.horizonFraction)));
		const top = this.originPixels.y / dpr;
		this.gridValue = { cols, rows, cellWidth, cellHeight, left: this.originPixels.x / dpr, top, horizon, horizonY: top + horizon * cellHeight, width, height };
		for (const canvas of [this.sceneCanvas, this.nextCanvas]) {
			canvas.width = cols;
			canvas.height = rows;
		}
		if (this.grain.width !== cols || this.grain.height !== rows) {
			this.grain.width = cols;
			this.grain.height = rows;
			const context = this.grain.getContext('2d')!;
			const image = context.createImageData(cols, rows);
			let seed = 7;
			for (let i = 0; i < cols * rows; i++) {
				seed = (seed * 16807) % 2147483647;
				image.data[i * 4 + 3] = Math.round(255 * (0.8 + 0.2 * (seed / 2147483647)));
			}
			context.putImageData(image, 0, 0);
		}
		if (this.overlayValue?.cols !== cols || this.overlayValue.rows !== rows) {
			this.overlayValue = new LakeOverlay(cols, rows);
		}
		this.calm = new Uint8Array(cols * rows);
		this.paintCalm();
		for (const [texture, internal] of [[this.textures.color, gl.RGBA8], [this.textures.glyph, gl.RGBA8]] as const) {
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(gl.TEXTURE_2D, 0, internal, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.textures.color, 0);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.textures.glyph, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		this.draw();
	}

	/** Shows a scene. From a point, it spreads across the lake like a ripple, and the returned time is how long that takes. */
	show(scene: ILakeScene, from?: { readonly x: number; readonly y: number }): number {
		const now = this.now();
		if (!from || this.reduced() || !this.scene || !this.gridValue) {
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
		const { width, height } = this.gridValue;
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
		const grid = this.gridValue;
		if (!grid || this.reduced() || y < grid.horizonY) {
			return;
		}
		const at = (this.now() - this.epoch) / 1000;
		this.ripples = this.ripples.filter(ripple => at - ripple.at < rippleLife);
		this.ripples.push({ x: x - grid.left, y: y - grid.top, at, strength });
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
		const grid = this.gridValue;
		const calm = this.calm;
		if (!grid || !calm) {
			return;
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
					const value = inside ? 255 : 120;
					const i = r * grid.cols + c;
					calm[i] = Math.max(calm[i], value);
				}
			}
		}
		const gl = this.gl;
		if (gl) {
			gl.bindTexture(gl.TEXTURE_2D, this.textures.calm);
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, grid.cols, grid.rows, 0, gl.RED, gl.UNSIGNED_BYTE, calm);
		}
	}

	/** Where the pointer is, in CSS pixels, or undefined once it leaves. */
	setPointer(point: { readonly x: number; readonly y: number } | undefined): void {
		this.pointer = point ? { x: point.x, y: point.y } : undefined;
		this.requestDraw();
	}

	/** The cell at a point, in CSS pixels. */
	cellAt(x: number, y: number): { c: number; r: number } | undefined {
		const grid = this.gridValue;
		if (!grid) {
			return undefined;
		}
		const c = Math.floor((x - grid.left) / grid.cellWidth);
		const r = Math.floor((y - grid.top) / grid.cellHeight);
		return c >= 0 && r >= 0 && c < grid.cols && r < grid.rows ? { c, r } : undefined;
	}

	/** The current frame's moment for the scene being shown. */
	currentFrame(): ILakeFrame | undefined {
		const grid = this.gridValue;
		const palette = this.paletteValue;
		if (!grid || !palette) {
			return undefined;
		}
		const now = this.now();
		const reduced = this.reduced();
		const scene = this.wipe && this.next ? this.next : this.scene;
		const start = scene === this.next ? this.nextStart : this.sceneStart;
		return this.frameFor(scene, start, now, reduced);
	}

	private frameFor(scene: ILakeScene | undefined, start: number, now: number, reduced: boolean): ILakeFrame {
		const grid = this.gridValue!;
		const cell = this.pointer && this.cellAt(this.pointer.x, this.pointer.y);
		return {
			grid,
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

	/** Busy moments draw every frame. Once everything settles, the water keeps moving at half the frame rate, which is plenty for calm waves. */
	busy = false;

	private schedule(): void {
		if (this.frame.value || !this.visible || this.contextLost) {
			return;
		}
		this.frame.value = DOM.scheduleAtNextAnimationFrame(this.window, () => {
			this.frame.clear();
			const now = this.now();
			const busy = this.busy || !!this.wipe || this.ripples.length > 0 || !!this.pointer || now - this.sceneStart < (this.scene?.settle ?? 0) + 500;
			if (this.dirty || busy || now - this.lastDraw > 30) {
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
		const grid = this.gridValue;
		const atlas = this.atlas;
		const palette = this.paletteValue;
		if (!gl || !grid || !atlas || !palette || !this.cellProgram || !this.pixelProgram || this.contextLost) {
			return;
		}
		const now = this.now();
		this.lastDraw = now;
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
		const frame = this.frameFor(this.scene, this.sceneStart, now, reduced);
		this.paintScene(this.sceneCanvas, this.scene, frame);
		const nextFrame = this.next ? this.frameFor(this.next, this.nextStart, now, reduced) : undefined;
		if (this.next && nextFrame) {
			this.paintScene(this.nextCanvas, this.next, nextFrame);
		}
		const overlay = this.overlayValue!;
		overlay.clear();
		const wipe = this.wipe;
		const radius = wipe ? Math.min(1, (now - wipe.start) / wipe.duration) * wipe.radius : 0;
		const shown = nextFrame && this.next ? { scene: this.next, frame: nextFrame } : { scene: this.scene, frame };
		if (wipe && this.next && nextFrame) {
			const inside = (c: number, r: number) => Math.hypot(grid.left + (c + 0.5) * grid.cellWidth - wipe.x, grid.top + (r + 0.5) * grid.cellHeight - wipe.y) < radius;
			overlay.mask = (c, r) => !inside(c, r);
			this.scene?.overlay?.(overlay, frame);
			overlay.mask = inside;
			this.next.overlay?.(overlay, nextFrame);
			overlay.mask = undefined;
		} else {
			this.scene?.overlay?.(overlay, frame);
		}
		this.overlayPainter?.(overlay, shown.frame);

		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		const upload = (texture: WebGLTexture | null, source: HTMLCanvasElement) => {
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
		};
		upload(this.textures.scene, this.sceneCanvas);
		if (this.next) {
			upload(this.textures.next, this.nextCanvas);
		}
		gl.bindTexture(gl.TEXTURE_2D, this.textures.glyphs);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, grid.cols, grid.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, overlay.glyphs);
		gl.bindTexture(gl.TEXTURE_2D, this.textures.ink);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, grid.cols, grid.rows, 0, gl.RED, gl.UNSIGNED_BYTE, overlay.ink);

		// The cell pass: one fragment per cell picks its glyph and color.
		const cell = this.cellProgram;
		gl.useProgram(cell);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
		gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
		gl.viewport(0, 0, grid.cols, grid.rows);
		const bind = (program: WebGLProgram, name: string, unit: number, texture: WebGLTexture | null) => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.uniform1i(this.uniform(program, name), unit);
		};
		bind(cell, 'uScene', 0, this.textures.scene);
		bind(cell, 'uNext', 1, this.next ? this.textures.next : this.textures.scene);
		bind(cell, 'uGlyphs', 2, this.textures.glyphs);
		bind(cell, 'uInk', 3, this.textures.ink);
		bind(cell, 'uCalm', 4, this.textures.calm);
		gl.uniform2i(this.uniform(cell, 'uGrid'), grid.cols, grid.rows);
		gl.uniform1i(this.uniform(cell, 'uHorizon'), grid.horizon);
		gl.uniform2f(this.uniform(cell, 'uCell'), grid.cellWidth, grid.cellHeight);
		gl.uniform1f(this.uniform(cell, 'uTime'), reduced ? 0 : clock);
		gl.uniform1f(this.uniform(cell, 'uMotion'), reduced ? 0 : 1);
		const ripples = new Float32Array(maxRipples * 4);
		this.ripples.forEach((ripple, i) => ripples.set([ripple.x, ripple.y, ripple.at, ripple.strength], i * 4));
		gl.uniform4fv(this.uniform(cell, 'uRipples'), ripples);
		gl.uniform1i(this.uniform(cell, 'uRippleCount'), reduced ? 0 : this.ripples.length);
		if (wipe) {
			gl.uniform4f(this.uniform(cell, 'uWipe'), wipe.x - grid.left, wipe.y - grid.top, radius, 1 - 0.6 * radius / wipe.radius);
		} else {
			gl.uniform4f(this.uniform(cell, 'uWipe'), 0, 0, 0, 0);
		}
		gl.uniform1fv(this.uniform(cell, 'uRamp'), atlas.ramp);
		gl.uniform1i(this.uniform(cell, 'uRampLength'), atlas.rampLength);
		gl.uniform1fv(this.uniform(cell, 'uWaterRamp'), atlas.water);
		gl.uniform1i(this.uniform(cell, 'uWaterLength'), atlas.waterLength);
		gl.uniform4f(this.uniform(cell, 'uEdges'), glyphIndex('|'), glyphIndex('-'), glyphIndex('/'), glyphIndex('\\'));
		gl.uniform1f(this.uniform(cell, 'uFloor'), glyphIndex('_'));
		gl.uniform3f(this.uniform(cell, 'uWater'), palette.water[0] / 255, palette.water[1] / 255, palette.water[2] / 255);
		gl.uniform3f(this.uniform(cell, 'uGlint'), palette.glint[0] / 255, palette.glint[1] / 255, palette.glint[2] / 255);
		const light = shown.scene?.light?.(shown.frame);
		gl.uniform3f(this.uniform(cell, 'uLight'), light ? light.x - grid.left : 0, light?.radius ?? 0, light?.strength ?? 0);
		gl.drawArrays(gl.TRIANGLES, 0, 3);

		// The pixel pass: each cell's glyph, drawn from the atlas.
		const pixel = this.pixelProgram;
		gl.useProgram(pixel);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, this.canvas.width, this.canvas.height);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
		bind(pixel, 'uColor', 0, this.textures.color);
		bind(pixel, 'uGlyph', 1, this.textures.glyph);
		bind(pixel, 'uAtlas', 2, this.textures.atlas);
		gl.uniform2i(this.uniform(pixel, 'uGrid'), grid.cols, grid.rows);
		gl.uniform2i(this.uniform(pixel, 'uCellPixels'), atlas.cellWidth, atlas.cellHeight);
		gl.uniform2i(this.uniform(pixel, 'uOrigin'), this.originPixels.x, this.originPixels.y);
		gl.uniform1f(this.uniform(pixel, 'uCanvasHeight'), this.canvas.height);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		this.onDidDraw?.(shown.frame);
	}

	private paintScene(canvas: HTMLCanvasElement, scene: ILakeScene | undefined, frame: ILakeFrame): void {
		const ctx = canvas.getContext('2d')!;
		const { grid } = frame;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		if (!scene) {
			return;
		}
		// Scenes draw in CSS pixels; each canvas pixel is one cell.
		ctx.setTransform(1 / grid.cellWidth, 0, 0, 1 / grid.cellHeight, -grid.left / grid.cellWidth, -grid.top / grid.cellHeight);
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, 0, grid.width, grid.horizonY);
		ctx.clip();
		scene.paint(ctx, frame);
		ctx.restore();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalCompositeOperation = 'destination-in';
		ctx.drawImage(this.grain, 0, 0);
		ctx.globalCompositeOperation = 'source-over';
	}
}
