/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as markedKatexExtension from '../../../markdown/common/markedKatexExtension.js';

export interface IWordCountResult {
	value: string;
	returnedWordCount: number;
	totalWordCount: number;
	isFullString: boolean;
}

/** Options controlling word counting behavior. */
export interface IWordCountOptions {
	readonly backslashDelimiters?: boolean;
}

const r = String.raw;

/**
 * Matches `[text](link title?)` or `[text](<link> title?)`
 *
 * Taken from vscode-markdown-languageservice
 */
const linkPattern =
	r`(?<!\\)` + // Must not start with escape

	// text
	r`(!?\[` + // open prefix match -->
	/**/r`(?:` +
	/*****/r`[^\[\]\\]|` + // Non-bracket chars, or...
	/*****/r`\\.|` + // Escaped char, or...
	/*****/r`\[[^\[\]]*\]` + // Matched bracket pair
	/**/r`)*` +
	r`\])` + // <-- close prefix match

	// Destination
	r`(\(\s*)` + // Pre href
	/**/r`(` +
	/*****/r`[^\s\(\)<](?:[^\s\(\)]|\([^\s\(\)]*?\))*|` + // Link without whitespace, or...
	/*****/r`<(?:\\[<>]|[^<>])+>` + // In angle brackets
	/**/r`)` +

	// Title
	/**/r`\s*(?:"[^"]*"|'[^']*'|\([^\(\)]*\))?\s*` +
	r`\)`;

const backtick = '`';
const nonMathWordPattern = r`(?:` + linkPattern + r`)|\p{sc=Han}|=+|\++|-+|(?<plainWord>[^\s\|\p{sc=Han}|=|\+|\-|` + backtick + r`]+)`;

interface IWordSpan {
	start: number;
	end: number;
	isMath: boolean;
	canMergePrefix: boolean;
}

function appendProseWords(slice: string, offset: number, words: IWordSpan[], proseRegExp: RegExp): void {
	if (!slice) {
		return;
	}
	proseRegExp.lastIndex = 0;
	for (const match of slice.matchAll(proseRegExp)) {
		const start = offset + match.index;
		const end = start + match[0].length;
		const isPlainWord = match.groups?.plainWord !== undefined;
		const prev = words.at(-1);
		if (isPlainWord && prev?.isMath && prev.end === start) {
			prev.end = end;
		} else {
			words.push({
				start,
				end,
				isMath: false,
				canMergePrefix: isPlainWord,
			});
		}
	}
}

export function getNWords(str: string, numWordsToCount: number, options?: IWordCountOptions): IWordCountResult {
	// This regex matches each word and skips over whitespace and separators. A word is:
	// A markdown link
	// Complete inline or display math (plus immediately adjacent wrapping punctuation/suffixes)
	// One chinese character
	// One or more + - =, handled so that code like "a=1+2-3" is broken up better
	// One or more characters that aren't whitespace or any of the above
	const proseRegExp = new RegExp(nonMathWordPattern, 'gu');
	const mathSpans = markedKatexExtension.findMathSpans(str, options);
	const allWords: IWordSpan[] = [];

	let cursor = 0;
	for (const mathSpan of mathSpans) {
		appendProseWords(str.slice(cursor, mathSpan.start), cursor, allWords, proseRegExp);
		const prev = allWords.at(-1);
		if (prev && (prev.canMergePrefix || prev.isMath) && prev.end === mathSpan.start) {
			prev.end = mathSpan.end;
			prev.isMath = true;
			prev.canMergePrefix = false;
		} else {
			allWords.push({
				start: mathSpan.start,
				end: mathSpan.end,
				isMath: true,
				canMergePrefix: false,
			});
		}
		cursor = mathSpan.end;
	}
	appendProseWords(str.slice(cursor), cursor, allWords, proseRegExp);

	const targetWords = allWords.slice(0, numWordsToCount);

	const endIndex = numWordsToCount >= allWords.length
		? str.length // Reached end of string
		: targetWords.length ? targetWords.at(-1)!.end : 0;

	const value = str.substring(0, endIndex);
	return {
		value,
		returnedWordCount: targetWords.length === 0 ? (value.length ? 1 : 0) : targetWords.length,
		isFullString: endIndex >= str.length,
		totalWordCount: allWords.length
	};
}

export function countWords(str: string, options?: IWordCountOptions): number {
	const result = getNWords(str, Number.MAX_SAFE_INTEGER, options);
	return result.returnedWordCount;
}
