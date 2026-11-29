/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type * as marked from '../../../../base/common/marked/marked.js';
import { escape, htmlAttributeEncodeValue } from '../../../../base/common/strings.js';

export const mathDollarsInlineRegExp = /(?<![a-zA-Z0-9])(?<dollars>\${1,2})(?!\.|\(["'])((?:\\.|[^\\\n])*?(?:\\.|[^\\\n\$]))\k<dollars>(?![a-zA-Z0-9])/; // Non-standard, but ensure opening $ is not preceded and closing $ is not followed by word/number characters, opening $ not followed by ., (", ('

// Require even preceding backslash count and non-alphanumeric boundaries; disallow crossing lines, &nbsp;, non-math Markdown punctuation escapes, and unescaped/nested delimiter escapes.
const latexInlineBodyPattern = String.raw`(?:\\\\|\\[^\\()[\]*+\x60~\r\n-]|[^\r\n\\&]|&(?!nbsp;))+?`;
const latexParenthesesOpenPattern = String.raw`(?<![a-zA-Z0-9])\\\((?<=(?:^|[^\\])(?:\\\\)*\\\()`;
const latexParenthesesClosePattern = String.raw`(?<!(?:^|[^\\])(?:\\\\)*\\\(\s*)\\\)(?![a-zA-Z0-9])`;

const latexBracketsOpenPattern = String.raw`(?<![a-zA-Z0-9])\\\[(?<=(?:^|[^\\])(?:\\\\)*\\\[)`;
const latexBracketsClosePattern = String.raw`(?<!(?:^|[^\\])(?:\\\\)*\\\[\s*)\\\](?![a-zA-Z0-9])`;

export const mathParenthesesInlineRegExp = new RegExp(`${latexParenthesesOpenPattern}${latexInlineBodyPattern}${latexParenthesesClosePattern}`);
export const mathBracketsInlineRegExp = new RegExp(`${latexBracketsOpenPattern}${latexInlineBodyPattern}${latexBracketsClosePattern}`);

export const mathInlineRegExp = new RegExp(`(?:${mathDollarsInlineRegExp.source})|(?:${mathParenthesesInlineRegExp.source})|(?:${mathBracketsInlineRegExp.source})`);
export const katexContainerClassName = 'vscode-katex-container';
export const katexContainerLatexAttributeName = 'data-latex';

const inlineRule = new RegExp(`^(?:${mathInlineRegExp.source})`);

const plainBracketsLabelRegExp = /^(?:\d+(?:(?:\.\d+)+|(?:\s*[-,\u2013]\s*\d+)*)|[vV]\d+(?:\.\d+)*|#[a-zA-Z0-9_-]+|(?:[a-zA-Z]{2,}|[a-zA-Z]\d+)(?:-[a-zA-Z0-9.]+)*(?:[\s,.;:/]+[a-zA-Z0-9]+(?:-[a-zA-Z0-9.]+)*)*!?)$/;
const plainParenWordPattern = String.raw`(?:[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*[.,:;'"!?]*|etc\.|[a-zA-Z]\.(?:[a-zA-Z]\.)+)`;
const plainParenthesesLabelRegExp = new RegExp(
	`^(?:[a-z]{4,}|[A-Z][a-z]{2,}|[A-Z]{4,}|[a-zA-Z]{2,}(?:-[a-zA-Z0-9]+)+|[vV]\\d+(?:\\.\\d+)+|\\d+(?:\\.\\d+){2,}|#(?:\\d+|[a-zA-Z][a-zA-Z0-9-]*)|[a-zA-Z]{2,}!|[a-zA-Z]\\.(?:[a-zA-Z]\\.)+|etc\\.|(?:[a-zA-Z0-9-]*[a-zA-Z]{2,}[a-zA-Z0-9-]*|[a-zA-Z0-9]+-[a-zA-Z0-9-]+)(?:\\.[a-zA-Z0-9-]+)*\\.[a-zA-Z]{2,4}|(?=[a-zA-Z0-9.,:;'"!?\\s-]*[a-zA-Z]{3})${plainParenWordPattern}(?:\\s+${plainParenWordPattern})+)$`
);

function isEscapedPlainLabel(rawBody: string, isBrackets: boolean): boolean {
	if (rawBody.includes('\n')) {
		return false;
	}
	const trimmed = rawBody.trim();
	if (!trimmed) {
		return true;
	}
	// Reject unescaped underscores (math subscripts like `x_1`) or genuine LaTeX commands (`\sin`, `\{`, `\|`, `\.{o}`),
	// while normalizing Markdown-escaped punctuation emitted by `escapeMarkdownSyntaxTokens` (`\.`, `\_`, `\#`, `\!`).
	if (/(?<!\\)_/.test(trimmed) || /\\(?![.#_!])/.test(trimmed) || /\\\.(?=\{)/.test(trimmed)) {
		return false;
	}
	// Convert escaped `\_` to `-` for word-pattern matching after verifying no unescaped `_` exists.
	const normalized = trimmed.replace(/\\([.#!])/g, '$1').replace(/\\_/g, '-');
	return isBrackets ? plainBracketsLabelRegExp.test(normalized) : plainParenthesesLabelRegExp.test(normalized);
}

/**
 * Returns whether a matched inline `inlineKatex` raw token represents math rather than
 * Markdown-escaped user text such as `Retry \(optional\)` or `\[1\]`.
 */
export function isInlineKatexMath(raw: string): boolean {
	if (raw.startsWith('\\(') && raw.endsWith('\\)')) {
		return !isEscapedPlainLabel(raw.slice(2, -2), false);
	}
	if (raw.startsWith('\\[') && raw.endsWith('\\]')) {
		return !isEscapedPlainLabel(raw.slice(2, -2), true);
	}
	return true;
}

export namespace MarkedKatexExtension {
	type KatexOptions = import('katex').KatexOptions;

	// From https://github.com/UziTech/marked-katex-extension/blob/main/src/index.js
	export interface MarkedKatexOptions extends KatexOptions { }

	const latexBlockBodyPattern = String.raw`(?:\\\\|\\[^\\()[\]*+\x60~-]|[^\\&]|&(?!nbsp;))+?`;
	const blockRuleBody = String.raw`(?:(\${1,2})\n((?:\\[^]|[^\\])+?)\n\1| {0,3}\\\[(${latexBlockBodyPattern})\\\][ \t]*)(?:\n|$)`;
	const blockRule = new RegExp(`^${blockRuleBody}`);
	const blockStartRule = new RegExp(`(?<=\\n)${blockRuleBody}`);

	export function extension(katex: typeof import('katex').default, options: MarkedKatexOptions = {}): marked.MarkedExtension {
		return {
			extensions: [
				inlineKatex(options, createRenderer(katex, options, false)),
				blockKatex(options, createRenderer(katex, options, true)),
			],
		};
	}

	function createRenderer(katex: typeof import('katex').default, options: MarkedKatexOptions, isBlock: boolean): marked.RendererExtensionFunction {
		return (token: marked.Tokens.Generic) => {
			let out: string;
			try {
				const html = katex.renderToString(token.text, {
					...options,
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
		const ruleReg = inlineRule;
		return {
			name: 'inlineKatex',
			level: 'inline',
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
			tokenizer(src: string, tokens: marked.Token[]) {
				const match = src.match(ruleReg);
				if (match) {
					const raw = match[0];
					if (raw.startsWith('\\(') || raw.startsWith('\\[')) {
						const prevRaw = tokens.at(-1)?.raw;
						if (prevRaw && /[a-zA-Z0-9]$/.test(prevRaw)) {
							return;
						}
						if (!isInlineKatexMath(raw)) {
							return;
						}
						return {
							type: 'inlineKatex',
							raw,
							text: raw.slice(2, -2).trim(),
							displayMode: raw.startsWith('\\['),
						};
					} else {
						return {
							type: 'inlineKatex',
							raw,
							text: match[2].trim(),
							displayMode: match[1].length === 2,
						};
					}
				}
				return;
			},
			renderer,
		};
	}

	function blockKatex(options: MarkedKatexOptions, renderer: marked.RendererExtensionFunction): marked.TokenizerAndRendererExtension {
		return {
			name: 'blockKatex',
			level: 'block',
			start(src: string) {
				let offset = 0;
				while (offset < src.length) {
					const match = src.slice(offset).match(blockStartRule);
					if (!match || match.index === undefined) {
						return;
					}
					if (match[3] === undefined || !isEscapedPlainLabel(match[3], true)) {
						return offset + match.index;
					}
					offset += match.index + 1;
				}
				return;
			},
			tokenizer(src: string, tokens: marked.Token[]) {
				const match = src.match(blockRule);
				if (match) {
					const isLatexBlock = match[3] !== undefined;
					if (isLatexBlock && isEscapedPlainLabel(match[3], true)) {
						return;
					}
					return {
						type: 'blockKatex',
						raw: match[0],
						text: (isLatexBlock ? match[3] : match[2]).trim(),
						displayMode: isLatexBlock ? true : match[1].length === 2,
					};
				}
				return;
			},
			renderer,
		};
	}
}
