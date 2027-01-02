/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { TextRange } from './state/protocol/state.js';

/**
 * Convert a {@link TextRange} (zero-based line/character positions into `text`)
 * to offsets into `text`. Returns `undefined` when there is no range or it ends
 * before it starts.
 */
export function textRangeToOffsetRange(text: string, range: TextRange | undefined): { readonly start: number; readonly endExclusive: number } | undefined {
	if (!range) {
		return undefined;
	}
	const start = positionToOffset(text, range.start.line, range.start.character);
	const endExclusive = positionToOffset(text, range.end.line, range.end.character);
	return start <= endExclusive ? { start, endExclusive } : undefined;
}

/**
 * Map a zero-based `line`/`character` position to an absolute offset into `text`,
 * clamping to the end of the text when the position runs past it.
 */
function positionToOffset(text: string, line: number, character: number): number {
	let offset = 0;
	for (let currentLine = 0; currentLine < line; currentLine++) {
		const newline = text.indexOf('\n', offset);
		if (newline === -1) {
			return text.length;
		}
		offset = newline + 1;
	}
	return Math.min(offset + Math.max(0, character), text.length);
}
