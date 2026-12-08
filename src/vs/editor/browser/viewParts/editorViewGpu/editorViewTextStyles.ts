/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { TokenInput } from './editorViewTypes.js';

/** The `text-decoration` lines drawn across text. */
export interface ITextDecorationLines {
	readonly underline: boolean;
	readonly strikethrough: boolean;
	/** Packed `0xRRGGBBAA` `text-decoration-color`; absent follows the text color (`currentcolor`). */
	readonly color?: number;
	/** `text-decoration-style`; absent is solid. */
	readonly style?: 'dotted';
}

/** Text paint applied over a token's own; absent fields keep the token's value. */
export interface ITextStylePatch {
	/** Packed `0xRRGGBBAA`. */
	readonly foreground?: number;
	/** Multiplies the (possibly replaced) foreground alpha. */
	readonly opacity?: number;
	readonly bold?: true;
	readonly italic?: true;
	/** Replace the token's underline and line-through. */
	readonly lines?: ITextDecorationLines;
	/** CSS `font-family` to draw the text in. */
	readonly fontFamily?: string;
	/** Font size in CSS px to draw the text at. */
	readonly fontSize?: number;
	/** The text takes no space and draws nothing (`font-size: 0`, `display: none`). */
	readonly collapsed?: true;
}

/** A patch over 0-based UTF-16 columns `[start, end)`. */
export interface ITextStyleRun {
	readonly start: number;
	readonly end: number;
	readonly style: ITextStylePatch;
}

/**
 * Split `tokens` at run edges and apply each run's patch to the pieces it
 * covers, as the DOM splits token spans for inline decorations. `runs` must be
 * sorted and non-overlapping.
 */
export function applyTextStyleRuns(tokens: readonly TokenInput[], runs: readonly ITextStyleRun[]): TokenInput[] {
	if (runs.length === 0) {
		return tokens.slice();
	}
	const result: TokenInput[] = [];
	let run = 0;
	for (const token of tokens) {
		let column = token.startColumn;
		while (column < token.endColumn) {
			while (run < runs.length && runs[run].end <= column) {
				run++;
			}
			const next = runs[run];
			const covered = next !== undefined && next.start <= column;
			const pieceEnd = Math.min(token.endColumn, covered ? next.end : next?.start ?? Infinity);
			const piece = { ...token, startColumn: column, endColumn: pieceEnd };
			result.push(covered ? patchToken(piece, next.style) : piece);
			column = pieceEnd;
		}
	}
	return result;
}

function patchToken(token: TokenInput, style: ITextStylePatch): TokenInput {
	const { decorationColor: tokenDecorationColor, ...rest } = token;
	let foreground = style.foreground ?? token.foreground;
	let decorationColor = style.lines ? style.lines.color : tokenDecorationColor;
	if (style.opacity !== undefined) {
		foreground = withOpacity(foreground, style.opacity);
		if (decorationColor !== undefined) {
			decorationColor = withOpacity(decorationColor, style.opacity);
		}
	}
	return {
		...rest,
		foreground,
		// The minimap paints the token's own color, like the DOM minimap.
		...(foreground !== token.foreground ? { baseForeground: token.baseForeground ?? token.foreground } : {}),
		...(style.bold ? { bold: true } : {}),
		...(style.italic ? { italic: true } : {}),
		...(style.lines ? { underline: style.lines.underline, strikethrough: style.lines.strikethrough } : {}),
		...(style.lines?.style ? { decorationStyle: style.lines.style } : {}),
		...(decorationColor !== undefined ? { decorationColor } : {}),
		...(style.fontFamily !== undefined ? { fontFamily: style.fontFamily } : {}),
		...(style.fontSize !== undefined ? { fontSize: style.fontSize } : {}),
		...(style.collapsed ? { collapsed: true } : {}),
	};
}

function withOpacity(color: number, opacity: number): number {
	const alpha = Math.round((color & 0xff) * opacity);
	return ((color & ~0xff) | Math.max(0, Math.min(255, alpha))) >>> 0;
}
