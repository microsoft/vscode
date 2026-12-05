/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type * as marked from '../../../../base/common/marked/marked.js';
import { escape, htmlAttributeEncodeValue } from '../../../../base/common/strings.js';

export const mathDollarsInlineRegExp = /(?<![a-zA-Z0-9])(?<inlineDollars>\${1,2})(?!\.|\(["'])(?<inlineDollarBody>(?:\\.|[^\\\n])*?(?:\\.|[^\\\n\$]))\k<inlineDollars>(?![a-zA-Z0-9])/; // Non-standard, but ensure opening $ is not preceded and closing $ is not followed by word/number characters, opening $ not followed by ., (", ('

// Require even preceding backslash count and non-alphanumeric opener boundaries; disallow crossing lines, &nbsp;, non-math Markdown punctuation escapes, and unescaped/nested delimiter escapes.
const latexInlineAtomPattern = String.raw`(?:\\\\|\\[^\\()[\]*+\x60~\r\n-]|[^\r\n\\&]|&(?!nbsp;))`;
const latexInlineBodyPattern = `${latexInlineAtomPattern}+?`;
const latexFirstLinePattern = `${latexInlineAtomPattern}*`;
const latexParenthesesOpenPattern = String.raw`(?<![a-zA-Z0-9])\\\((?<=(?:^|[^\\])(?:\\\\)*\\\()`;
const latexParenthesesClosePattern = String.raw`(?<!(?:^|[^\\])(?:\\\\)*\\\(\s*)\\\)`;

const latexBracketsOpenPattern = String.raw`(?<![a-zA-Z0-9])\\\[(?<=(?:^|[^\\])(?:\\\\)*\\\[)`;
const latexBracketsClosePattern = String.raw`(?<!(?:^|[^\\])(?:\\\\)*\\\[\s*)\\\]`;

export const mathParenthesesInlineRegExp = new RegExp(`${latexParenthesesOpenPattern}${latexInlineBodyPattern}${latexParenthesesClosePattern}`);
export const mathBracketsInlineRegExp = new RegExp(`${latexBracketsOpenPattern}${latexInlineBodyPattern}${latexBracketsClosePattern}`);
const mathBackslashInlineRegExp = new RegExp(`(?:${mathParenthesesInlineRegExp.source})|(?:${mathBracketsInlineRegExp.source})`);

export const mathInlineRegExp = new RegExp(`(?:${mathDollarsInlineRegExp.source})|(?:${mathParenthesesInlineRegExp.source})|(?:${mathBracketsInlineRegExp.source})`);
export const katexContainerClassName = 'vscode-katex-container';
export const katexContainerLatexAttributeName = 'data-latex';

const dollarInlineRule = new RegExp(`^(?:${mathDollarsInlineRegExp.source})`);
const backslashInlineRule = new RegExp(`^(?:${mathBackslashInlineRegExp.source})`);
const allInlineRule = new RegExp(`^(?:${mathInlineRegExp.source})`);

const latexBlockBodyTailPattern = String.raw`(?:\\\\|\\[^\\()[\]*+\x60~-]|[^\\&]|&(?!nbsp;))*?`;
const dollarSpanBlockPattern = String.raw`(?<=^|\n)(?<blockDollars>\${1,2})\r?\n(?:\\[^]|[^\\])+?\r?\n\k<blockDollars>(?=[ \t]*(?:\r?\n|$))`;
const latexSpanBlockPattern = String.raw`(?<=^|\n) {0,3}\\\[${latexFirstLinePattern}\r?\n${latexBlockBodyTailPattern}${latexBracketsClosePattern}`;

const dollarOnlySpanRegExp = new RegExp(`(?:${dollarSpanBlockPattern})|(?:${mathDollarsInlineRegExp.source})`, 'g');
const allMathSpanRegExp = new RegExp(`(?:${dollarSpanBlockPattern})|(?:${latexSpanBlockPattern})|(?:${mathInlineRegExp.source})`, 'g');

/** Character range of a complete inline or block math expression in Markdown source. */
export interface IMathSpan {
	readonly start: number;
	readonly end: number;
}

/** Returns whether `text` contains delimiters eligible for KaTeX rendering under the given mode. */
export function containsMathSyntax(text: string, options?: { readonly backslashDelimiters?: boolean }): boolean {
	if (text.includes('$')) {
		return true;
	}
	return Boolean(options?.backslashDelimiters && (text.includes('\\(') || text.includes('\\[')));
}

/** Returns non-overlapping character ranges of complete inline and block math spans in `text`. */
export function findMathSpans(text: string, options?: { readonly backslashDelimiters?: boolean }): IMathSpan[] {
	const spanRegExp = options?.backslashDelimiters ? allMathSpanRegExp : dollarOnlySpanRegExp;
	spanRegExp.lastIndex = 0;
	const spans: IMathSpan[] = [];
	for (const match of text.matchAll(spanRegExp)) {
		spans.push({ start: match.index, end: match.index + match[0].length });
	}
	return spans;
}

export namespace MarkedKatexExtension {
	type KatexOptions = import('katex').KatexOptions;

	// From https://github.com/UziTech/marked-katex-extension/blob/main/src/index.js
	export interface MarkedKatexOptions extends KatexOptions {
		readonly backslashDelimiters?: boolean;
		readonly enableDollarHint?: boolean;
	}

	const dollarBlockRuleBody = String.raw`(?<dollarDelim>\${1,2})\n(?<dollarBody>(?:\\[^]|[^\\])+?)\n\k<dollarDelim>(?:\n|$)`;
	const latexMultilineBlockRuleBody = String.raw` {0,3}\\\[(?<multilineBody>${latexFirstLinePattern}\n${latexBlockBodyTailPattern})${latexBracketsClosePattern}(?:[ \t]*(?:\n|$))?`;
	const latexSinglelineBlockRuleBody = String.raw` {0,3}\\\[(?<singlelineBody>${latexInlineBodyPattern})${latexBracketsClosePattern}[ \t]*(?:\n|$)`;
	const allBlockRuleBody = String.raw`(?:${dollarBlockRuleBody}|${latexMultilineBlockRuleBody}|${latexSinglelineBlockRuleBody})`;

	const dollarBlockRule = new RegExp(`^${dollarBlockRuleBody}`);
	const dollarBlockStartRule = new RegExp(`(?<=\\n)${dollarBlockRuleBody}`);
	const allBlockRule = new RegExp(`^${allBlockRuleBody}`);
	const allBlockStartRule = new RegExp(`(?<=\\n)${allBlockRuleBody}`);

	export function extension(katex: typeof import('katex').default, options: MarkedKatexOptions = {}): marked.MarkedExtension {
		return {
			extensions: [
				inlineKatex(options, createRenderer(katex, options, false)),
				blockKatex(options, createRenderer(katex, options, true)),
			],
		};
	}

	function createRenderer(katex: typeof import('katex').default, options: MarkedKatexOptions, isBlock: boolean): marked.RendererExtensionFunction {
		const { backslashDelimiters: _backslashDelimiters, enableDollarHint: _enableDollarHint, ...katexOptions } = options;
		return (token: marked.Tokens.Generic) => {
			let out: string;
			try {
				const html = katex.renderToString(token.text, {
					...katexOptions,
					throwOnError: true,
					displayMode: token.displayMode,
				});

				// Wrap in a container with attribute as a fallback for extracting the original LaTeX source
				// This ensures we can always retrieve the source even if the annotation element is not present.
				// Encode `$` so that theme icon rendering, which runs on the rendered HTML, cannot insert tags into the attribute.
				out = `<span class="${katexContainerClassName}" ${katexContainerLatexAttributeName}="${htmlAttributeEncodeValue(token.text).replaceAll('$', '&#36;')}">${html}</span>`;
			} catch {
				// On failure, just show the original text including the wrapping $ or $$.
				// Escape it: this output is inserted as HTML, also when the Markdown does not support HTML.
				out = escape(token.raw);
			}
			return out + (isBlock ? '\n' : '');
		};
	}

	function inlineKatex(options: MarkedKatexOptions, renderer: marked.RendererExtensionFunction): marked.TokenizerAndRendererExtension {
		const allowBackslash = Boolean(options.backslashDelimiters);
		const useDollarHint = options.enableDollarHint !== false;
		const ruleReg = allowBackslash
			? (useDollarHint ? allInlineRule : backslashInlineRule)
			: dollarInlineRule;
		return {
			name: 'inlineKatex',
			level: 'inline',
			...(useDollarHint ? {
				start(src: string) {
					// Marked's inlineText already stops at `\`, so only `$`-delimited math needs a start hint.
					let offset = 0;

					while (offset < src.length) {
						const index = src.indexOf('$', offset);
						if (index === -1) {
							return;
						}

						if (ruleReg.test(src.substring(index))) {
							return index;
						}

						offset = index + 1;
						while (offset < src.length && src[offset] === '$') {
							offset++;
						}
					}
					return;
				},
			} : {}),
			tokenizer(src: string, tokens: marked.Token[]) {
				if (!allowBackslash && !useDollarHint) {
					return;
				}
				const match = src.match(ruleReg);
				if (match) {
					const raw = match[0];
					if (allowBackslash && (raw.startsWith('\\(') || raw.startsWith('\\['))) {
						const prevRaw = tokens.at(-1)?.raw;
						if (prevRaw && /[a-zA-Z0-9]$/.test(prevRaw)) {
							return;
						}
						return {
							type: 'inlineKatex',
							raw,
							text: raw.slice(2, -2).trim(),
							displayMode: raw.startsWith('\\['),
						};
					} else if (match.groups?.inlineDollars && match.groups?.inlineDollarBody !== undefined) {
						return {
							type: 'inlineKatex',
							raw,
							text: match.groups.inlineDollarBody.trim(),
							displayMode: match.groups.inlineDollars.length === 2,
						};
					}
				}
				return;
			},
			renderer,
		};
	}

	function blockKatex(options: MarkedKatexOptions, renderer: marked.RendererExtensionFunction): marked.TokenizerAndRendererExtension {
		const allowBackslash = Boolean(options.backslashDelimiters);
		const rule = allowBackslash ? allBlockRule : dollarBlockRule;
		const startRule = allowBackslash ? allBlockStartRule : dollarBlockStartRule;
		return {
			name: 'blockKatex',
			level: 'block',
			start(src: string) {
				const match = src.match(startRule);
				return match?.index;
			},
			tokenizer(src: string, tokens: marked.Token[]) {
				const match = src.match(rule);
				if (match) {
					const latexBody = match.groups?.multilineBody ?? match.groups?.singlelineBody;
					if (latexBody !== undefined) {
						const text = latexBody.trim();
						if (!text) {
							return;
						}
						return {
							type: 'blockKatex',
							raw: match[0],
							text,
							displayMode: true,
						};
					}
					const dollarDelim = match.groups?.dollarDelim;
					const dollarBody = match.groups?.dollarBody;
					if (dollarDelim && dollarBody !== undefined) {
						return {
							type: 'blockKatex',
							raw: match[0],
							text: dollarBody.trim(),
							displayMode: dollarDelim.length === 2,
						};
					}
				}
				return;
			},
			renderer,
		};
	}
}
