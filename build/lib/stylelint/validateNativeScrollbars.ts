/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

interface CssDeclaration {
	readonly offset: number;
	readonly property: string;
	readonly value: string;
}

interface CssRule {
	readonly isScrollbarPseudoElement: boolean;
	readonly declarations: readonly CssDeclaration[];
}

export function findColorSchemeDeclaration(contents: string): number | undefined {
	for (const rule of parseCssRules(contents)) {
		const declaration = rule.declarations.find(declaration => declaration.property === 'color-scheme');
		if (declaration) {
			return declaration.offset;
		}
	}
	return undefined;
}

export function findHardcodedNativeScrollbarColor(contents: string): number | undefined {
	for (const rule of parseCssRules(contents)) {
		for (const declaration of rule.declarations) {
			if (declaration.property === 'scrollbar-color') {
				if (!isThemeAwareScrollbarColor(declaration.value)) {
					return declaration.offset;
				}
			} else if (rule.isScrollbarPseudoElement
				&& isBackgroundProperty(declaration.property)
				&& !isThemeAwareColor(declaration.value)) {
				return declaration.offset;
			}
		}
	}
	return undefined;
}

function parseCssRules(contents: string): CssRule[] {
	const css = stripComments(contents);
	const rules: CssRule[] = [];
	scanCssBlock(css, 0, css.length, undefined, rules);
	return rules;
}

/**
 * @param isScrollbarPseudoElement `undefined` outside any style rule; otherwise whether
 * the enclosing selector chain targets a `::-webkit-scrollbar*` pseudo-element.
 */
function scanCssBlock(css: string, start: number, end: number, isScrollbarPseudoElement: boolean | undefined, rules: CssRule[]): void {
	const declarations: CssDeclaration[] = [];
	let statementStart = start;

	for (let index = start; index < end; index++) {
		const character = css[index];
		if (character === '"' || character === '\'') {
			index = skipString(css, index + 1, character);
		} else if (character === '(') {
			index = skipBalanced(css, index + 1, end, '(', ')');
		} else if (character === '[') {
			index = skipBalanced(css, index + 1, end, '[', ']');
		} else if (character === '{') {
			const selectorStart = skipWhitespace(css, statementStart);
			const prelude = css.slice(selectorStart, index).trim();
			const blockEnd = skipBalanced(css, index + 1, end, '{', '}');
			if (isCustomPropertyPrelude(prelude)) {
				index = blockEnd;
				statementStart = blockEnd + 1;
				continue;
			}

			const isNestedScrollbarPseudoElement = prelude.startsWith('@')
				? isScrollbarPseudoElement
				: !!isScrollbarPseudoElement || prelude.includes('::-webkit-scrollbar');
			scanCssBlock(css, index + 1, blockEnd, isNestedScrollbarPseudoElement, rules);
			index = blockEnd;
			statementStart = blockEnd + 1;
		} else if (character === ';') {
			const declaration = parseDeclaration(css, statementStart, index);
			if (declaration) {
				declarations.push(declaration);
			}
			statementStart = index + 1;
		}
	}

	const declaration = parseDeclaration(css, statementStart, end);
	if (declaration) {
		declarations.push(declaration);
	}
	if (isScrollbarPseudoElement !== undefined && declarations.length > 0) {
		rules.push({ isScrollbarPseudoElement, declarations });
	}
}

function parseDeclaration(css: string, start: number, end: number): CssDeclaration | undefined {
	const offset = skipWhitespace(css, start);
	const separator = css.indexOf(':', offset);
	if (separator < 0 || separator >= end) {
		return undefined;
	}
	const property = css.slice(offset, separator).trim();
	if (!/^[-\w]+$/.test(property)) {
		return undefined;
	}
	return {
		offset,
		property: property.toLowerCase(),
		value: css.slice(separator + 1, end),
	};
}

function isCustomPropertyPrelude(prelude: string): boolean {
	return /^--[-\w]+\s*:/.test(prelude);
}

function stripComments(contents: string): string {
	const result = contents.split('');
	for (let index = 0; index < contents.length; index++) {
		const character = contents[index];
		if (character === '"' || character === '\'') {
			index = skipString(contents, index + 1, character);
		} else if (character === '/' && contents[index + 1] === '*') {
			result[index++] = ' ';
			result[index] = ' ';
			while (++index < contents.length) {
				if (contents[index] === '*' && contents[index + 1] === '/') {
					result[index] = ' ';
					result[++index] = ' ';
					break;
				}
				if (contents[index] !== '\r' && contents[index] !== '\n') {
					result[index] = ' ';
				}
			}
		}
	}
	return result.join('');
}

function skipString(contents: string, start: number, quote: string): number {
	for (let index = start; index < contents.length; index++) {
		if (contents[index] === '\\') {
			index++;
		} else if (contents[index] === quote) {
			return index;
		}
	}
	return contents.length;
}

function skipBalanced(contents: string, start: number, end: number, open: string, close: string): number {
	let depth = 1;
	for (let index = start; index < end; index++) {
		const character = contents[index];
		if (character === '"' || character === '\'') {
			index = skipString(contents, index + 1, character);
		} else if (character === open) {
			depth++;
		} else if (character === close && --depth === 0) {
			return index;
		}
	}
	return end;
}

function skipWhitespace(contents: string, start: number): number {
	let index = start;
	while (index < contents.length && /\s/.test(contents[index])) {
		index++;
	}
	return index;
}

function isBackgroundProperty(property: string): boolean {
	return property === 'background' || property === 'background-color';
}

function isThemeAwareColor(value: string): boolean {
	const normalized = normalizeCssValue(value);
	return normalized === 'none' || isThemeScrollbarColor(normalized);
}

function isThemeScrollbarColor(value: string): boolean {
	if (value === 'transparent') {
		return true;
	}
	const match = /^var\(\s*--vscode-[\w-]+\s*(?:,\s*(.+))?\)$/.exec(value);
	return !!match && (!match[1] || isThemeScrollbarColor(match[1].trim()));
}

function isThemeAwareScrollbarColor(value: string): boolean {
	const normalized = normalizeCssValue(value);
	if (normalized === 'auto') {
		return true;
	}
	const colors = splitTopLevelWhitespace(normalized);
	return colors.length === 2 && colors.every(isThemeScrollbarColor);
}

function normalizeCssValue(value: string): string {
	return value.replace(/\s*!important\s*$/, '').trim().replace(/\s+/g, ' ');
}

function splitTopLevelWhitespace(value: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let partStart = 0;
	for (let index = 0; index < value.length; index++) {
		const character = value[index];
		if (character === '"' || character === '\'') {
			index = skipString(value, index + 1, character);
		} else if (character === '(') {
			depth++;
		} else if (character === ')') {
			depth--;
		} else if (depth === 0 && /\s/.test(character)) {
			if (partStart < index) {
				parts.push(value.slice(partStart, index));
			}
			partStart = index + 1;
		}
	}
	if (partStart < value.length) {
		parts.push(value.slice(partStart));
	}
	return parts;
}
