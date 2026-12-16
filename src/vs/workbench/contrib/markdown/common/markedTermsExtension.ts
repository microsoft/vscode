/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type * as marked from '../../../../base/common/marked/marked.js';
import { htmlAttributeEncodeValue } from '../../../../base/common/strings.js';

/**
 * Hoverable terms in Markdown: text and math annotated with term ids, plus a table of term definitions.
 *
 * ```markdown
 * [$p_{\Delta=0}$]{#p0} is computed from $\term{t}{t} = \frac{\bar{x} - \mu_0}{s / \sqrt{n}}$.
 *
 * :::terms
 * p0: p-value under the null hypothesis $\Delta = 0$.
 * xbar = $\bar{x}$: Sample mean.
 * n = $n$: Sample size.
 * :::
 * ```
 *
 * - `[text]{#id}` annotates Markdown text (which may contain math).
 * - `\term{id}{body}` annotates a math subexpression.
 * - `id = $latex$: ...` also annotates every math subexpression that is the given LaTeX.
 *
 * Math terms are rendered without KaTeX's `trust` option: every occurrence of a term becomes `\textcolor` with a
 * reserved marker color, and {@link TermTable.replaceMarkerColors} turns these colors in KaTeX's output into
 * {@link termOccurrenceAttributeName} attributes. The id of the term and its enclosing occurrence are only kept in
 * the {@link TermTable}, never in the rendered HTML.
 */
export const termAttributeName = 'data-term';
export const termOccurrenceAttributeName = 'data-term-occ';
export const termDefinitionAttributeName = 'data-term-def';
export const termClassName = 'vscode-term';
export const termDefinitionsClassName = 'vscode-term-definitions';

export interface ITermDefinition {
	readonly id: string;
	/** Math that is annotated with this term wherever it occurs. */
	readonly latex: string | undefined;
	readonly description: string;
}

/** One annotated subexpression in the math of a document. */
export interface ITermOccurrence {
	readonly id: string;
	/** The occurrence this one is nested in, as in `n` within `s / \sqrt{n}`. */
	readonly parent: number | undefined;
}

const markerColorPrefix = '#7e5';
const maxOccurrences = 0xfff;

/** The term definitions of one Markdown document, filled while it is lexed and used while it is rendered. */
export class TermTable {
	private readonly _definitions = new Map<string, ITermDefinition>();
	private readonly _occurrences: ITermOccurrence[] = [];

	get definitions(): readonly ITermDefinition[] {
		return [...this._definitions.values()];
	}

	add(definition: ITermDefinition): void {
		this._definitions.set(definition.id, definition);
	}

	getOccurrence(index: number): ITermOccurrence | undefined {
		return this._occurrences[index];
	}

	/** Adds `\term` annotations around every subexpression of `latex` that is the LaTeX of a term. */
	annotateLatex(latex: string): string {
		return serializeLatex(this._annotate(tokenizeLatex(latex)));
	}

	/**
	 * Returns the LaTeX to render for `latex`, with every term occurrence (implicit or `\term`) replaced by a marker
	 * color. Math that already uses a marker color is returned unchanged, so it cannot be mistaken for a term.
	 */
	prepareLatex(latex: string): string {
		if (latex.toLowerCase().includes(markerColorPrefix)) {
			return latex;
		}
		return serializeLatex(this._replaceTermCommands(this._annotate(tokenizeLatex(latex)), undefined));
	}

	/** Replaces the marker colors in KaTeX's HTML for {@link prepareLatex} output with occurrence attributes. */
	replaceMarkerColors(html: string): string {
		const markerRe = new RegExp(`(?:[a-z-]*color):${markerColorPrefix}([0-9a-f]{3});?`, 'gi');
		return html
			.replace(/ style="([^"]*)"/g, (attribute, style: string) => {
				let occurrence: number | undefined;
				const rest = style.replace(markerRe, (_, index: string) => {
					occurrence ??= parseInt(index, 16);
					return '';
				});
				if (occurrence === undefined) {
					return attribute;
				}
				return (rest ? ` style="${rest}"` : '') + ` ${termOccurrenceAttributeName}="${occurrence}"`;
			})
			.replace(new RegExp(` mathcolor="${markerColorPrefix}[0-9a-f]{3}"`, 'gi'), '');
	}

	private _annotate(tokens: LatexToken[]): LatexToken[] {
		const patterns = this.definitions.flatMap(d => {
			if (!d.latex) {
				return [];
			}
			const keys = significantTokens(tokenizeLatex(d.latex)).map(tokenKey);
			return keys.length ? [{ id: d.id, keys }] : [];
		});
		if (!patterns.length) {
			return tokens;
		}
		patterns.sort((a, b) => b.keys.length - a.keys.length);
		return annotateTokens(tokens, patterns, undefined);
	}

	private _replaceTermCommands(tokens: readonly LatexToken[], parent: number | undefined): LatexToken[] {
		const result: LatexToken[] = [];
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i];
			const idGroup = tokens[i + 1];
			const body = tokens[i + 2];
			if (token.kind === 'command' && token.text === '\\term' && idGroup?.kind === 'group' && body?.kind === 'group') {
				const id = idGroup.children.map(t => t.kind === 'group' ? '' : t.text).join('').trim();
				if (this._occurrences.length < maxOccurrences && termIdPattern.test(id)) {
					const index = this._occurrences.length;
					this._occurrences.push({ id, parent });
					const color = markerColorPrefix + index.toString(16).padStart(3, '0');
					result.push(
						{ kind: 'command', text: '\\textcolor' },
						{ kind: 'group', children: [{ kind: 'char', text: color }] },
						{ kind: 'group', children: this._replaceTermCommands(body.children, index) },
					);
				} else {
					result.push({ kind: 'group', children: this._replaceTermCommands(body.children, parent) });
				}
				i += 2;
			} else if (token.kind === 'group') {
				result.push({ kind: 'group', children: this._replaceTermCommands(token.children, parent) });
			} else {
				result.push(token);
			}
		}
		return result;
	}
}

export const termIdPattern = /^[A-Za-z0-9_.\-]+$/;
const termIdSource = '[A-Za-z0-9_.\\-]+';

export function parseTermDefinitions(text: string): ITermDefinition[] {
	const definitionRe = new RegExp(`^\\s*(${termIdSource})\\s*(?:=\\s*\\$((?:\\\\.|[^$\\\\])+)\\$\\s*)?:\\s?(.*)$`);
	const result: { id: string; latex: string | undefined; description: string }[] = [];
	for (const line of text.split('\n')) {
		const match = line.match(definitionRe);
		if (match) {
			result.push({ id: match[1], latex: match[2]?.trim(), description: match[3].trim() });
		} else if (line.trim() && result.length) {
			// Continuation line of the previous description
			result[result.length - 1].description += '\n' + line.trim();
		}
	}
	return result;
}

export namespace MarkedTermsExtension {
	interface ITermsBlockToken extends marked.Tokens.Generic {
		readonly type: 'termsBlock';
		readonly definitions: readonly { readonly id: string; readonly tokens: marked.Token[] }[];
	}

	interface ITermToken extends marked.Tokens.Generic {
		readonly type: 'term';
		readonly id: string;
		readonly tokens: marked.Token[];
	}

	// An unterminated block (while streaming) extends to the end.
	const blockRule = /^:::terms[ \t]*(?:\n([^]*?))?(?:\n:::[ \t]*(?:\n|$)|$)/;
	const inlineRule = new RegExp(`^\\[((?:\\\\.|[^\\[\\]\\\\])+)\\]\\{#(${termIdSource})\\}`);

	export function extension(table: TermTable): marked.MarkedExtension {
		return {
			extensions: [
				{
					name: 'termsBlock',
					level: 'block',
					start(src: string) {
						return src.match(/^:::terms/m)?.index;
					},
					tokenizer(src: string): ITermsBlockToken | undefined {
						const match = src.match(blockRule);
						if (!match) {
							return undefined;
						}
						const definitions = parseTermDefinitions(match[1] ?? '');
						definitions.forEach(d => table.add(d));
						return {
							type: 'termsBlock',
							raw: match[0],
							definitions: definitions.map(d => ({ id: d.id, tokens: this.lexer.inlineTokens(d.description) })),
						};
					},
					renderer(token) {
						const definitions = (token as ITermsBlockToken).definitions
							.map(d => `<div ${termDefinitionAttributeName}="${htmlAttributeEncodeValue(d.id)}">${this.parser.parseInline(d.tokens)}</div>`);
						return `<div class="${termDefinitionsClassName}">${definitions.join('')}</div>`;
					},
				},
				{
					name: 'term',
					level: 'inline',
					start(src: string) {
						for (let index = src.indexOf('['); index !== -1; index = src.indexOf('[', index + 1)) {
							if (inlineRule.test(src.substring(index))) {
								return index;
							}
						}
						return undefined;
					},
					tokenizer(src: string): ITermToken | undefined {
						const match = src.match(inlineRule);
						if (!match) {
							return undefined;
						}
						return { type: 'term', raw: match[0], id: match[2], tokens: this.lexer.inlineTokens(match[1]) };
					},
					renderer(token) {
						const term = token as ITermToken;
						return `<span class="${termClassName}" ${termAttributeName}="${htmlAttributeEncodeValue(term.id)}">${this.parser.parseInline(term.tokens)}</span>`;
					},
				},
			],
		};
	}
}

//#region LaTeX annotation

type LatexToken =
	| { readonly kind: 'command'; readonly text: string }
	| { readonly kind: 'char'; readonly text: string }
	| { readonly kind: 'space'; readonly text: string }
	| { readonly kind: 'group'; readonly children: readonly LatexToken[] };

interface ITermPattern {
	readonly id: string;
	readonly keys: readonly string[];
}

/** Commands whose next group is not math that terms can occur in. */
const opaqueArgumentCommands = new Set([
	'\\term', '\\htmlData', '\\htmlId', '\\htmlClass', '\\htmlStyle', '\\text', '\\textrm', '\\textbf', '\\textit', '\\textsf', '\\texttt', '\\mathrm', '\\operatorname',
	'\\begin', '\\end', '\\color', '\\textcolor', '\\colorbox', '\\label', '\\href', '\\url',
]);
/** Commands whose next token is a delimiter, not a term. */
const delimiterCommands = new Set(['\\left', '\\right', '\\middle', '\\big', '\\Big', '\\bigg', '\\Bigg', '\\bigl', '\\bigr', '\\Bigl', '\\Bigr', '\\biggl', '\\biggr', '\\Biggl', '\\Biggr']);

function tokenizeLatex(latex: string): LatexToken[] {
	let pos = 0;
	const parseSequence = (inGroup: boolean): LatexToken[] => {
		const tokens: LatexToken[] = [];
		while (pos < latex.length) {
			const ch = latex[pos];
			if (ch === '}' && inGroup) {
				pos++;
				return tokens;
			} else if (ch === '{') {
				pos++;
				tokens.push({ kind: 'group', children: parseSequence(true) });
			} else if (ch === '\\') {
				const name = latex.substring(pos).match(/^\\(?:[a-zA-Z]+|.?)/)![0];
				pos += name.length;
				tokens.push({ kind: 'command', text: name });
			} else if (/\s/.test(ch)) {
				const space = latex.substring(pos).match(/^\s+/)![0];
				pos += space.length;
				tokens.push({ kind: 'space', text: space });
			} else {
				pos++;
				tokens.push({ kind: 'char', text: ch });
			}
		}
		return tokens;
	};
	return parseSequence(false);
}

function serializeLatex(tokens: readonly LatexToken[]): string {
	let result = '';
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token.kind === 'group') {
			result += `{${serializeLatex(token.children)}}`;
		} else {
			result += token.text;
			// Keep `\alpha x` from becoming `\alphax`
			if (token.kind === 'command' && /^\\[a-zA-Z]+$/.test(token.text) && tokens[i + 1]?.kind === 'char' && /^[a-zA-Z]$/.test((tokens[i + 1] as { text: string }).text)) {
				result += ' ';
			}
		}
	}
	return result;
}

function significantTokens(tokens: readonly LatexToken[]): LatexToken[] {
	return tokens.filter(t => t.kind !== 'space');
}

/** Identifies a token regardless of spacing and redundant braces, so that `\bar x` matches `\bar{x}`. */
function tokenKey(token: LatexToken): string {
	if (token.kind !== 'group') {
		return token.text;
	}
	const children = significantTokens(token.children);
	return children.length === 1 ? tokenKey(children[0]) : `{${children.map(tokenKey).join(' ')}}`;
}

function annotateTokens(tokens: readonly LatexToken[], patterns: readonly ITermPattern[], excludedId: string | undefined): LatexToken[] {
	const significant = significantTokens(tokens);
	const keys = significant.map(tokenKey);
	const indexInTokens = significant.map(t => tokens.indexOf(t));
	const result: LatexToken[] = [];
	let copiedUntil = 0;

	for (let i = 0; i < significant.length;) {
		const previous = significant[i - 1];
		const isScript = previous?.kind === 'char' && (previous.text === '^' || previous.text === '_');
		const isDelimiter = previous?.kind === 'command' && delimiterCommands.has(previous.text);
		const isOpaque = previous?.kind === 'command' && opaqueArgumentCommands.has(previous.text);
		const match = isDelimiter || isOpaque ? undefined : patterns.find(p =>
			p.id !== excludedId
			&& (!isScript || p.keys.length === 1)
			&& p.keys.every((key, k) => keys[i + k] === key)
			&& !endsInsideCommand(significant, i + p.keys.length - 1));

		if (match) {
			const start = indexInTokens[i];
			const end = indexInTokens[i + match.keys.length - 1] + 1;
			result.push(...tokens.slice(copiedUntil, start));
			const body = annotateTokens(tokens.slice(start, end), patterns, match.id);
			result.push({ kind: 'group', children: [{ kind: 'command', text: '\\term' }, { kind: 'group', children: [{ kind: 'char', text: match.id }] }, { kind: 'group', children: body }] });
			copiedUntil = end;
			i += match.keys.length;
			continue;
		}

		const token = significant[i];
		if (token.kind === 'group' && !isOpaque) {
			const index = indexInTokens[i];
			result.push(...tokens.slice(copiedUntil, index));
			result.push({ kind: 'group', children: annotateTokens(token.children, patterns, excludedId) });
			copiedUntil = index + 1;
		}
		i++;
	}
	result.push(...tokens.slice(copiedUntil));
	return result;
}

/** Whether a match ending at `last` would cut a command or script from its argument, as in `\sqrt` of `\sqrt{n}`. */
function endsInsideCommand(significant: readonly LatexToken[], last: number): boolean {
	const token = significant[last];
	if (token.kind === 'char') {
		return token.text === '^' || token.text === '_';
	}
	return token.kind === 'command' && /^\\[a-zA-Z]+$/.test(token.text) && significant[last + 1]?.kind === 'group';
}

//#endregion
