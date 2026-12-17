/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { QueryCapture } from '@vscode/tree-sitter-wasm';

type SyntaxNode = QueryCapture['node'];

/**
 * The words a shell passes to a command after quote removal, as far as they
 * can be determined statically from a tree-sitter parse.
 *
 * Auto-approve rules match raw command text, but shells remove quotes and
 * escapes, expand variables, globs and braces, and split words before the
 * command sees its arguments. This describes what the command receives so
 * rules can be checked against the effective words, and identifies the cases
 * where that is not knowable without running the shell.
 */
export interface IEffectiveShellCommand {
	/** The effective command name, or undefined when it depends on runtime expansion. */
	readonly name: string | undefined;
	/** The effective arguments, or undefined when any argument depends on runtime expansion. */
	readonly args: readonly string[] | undefined;
}

const unclassifiable: IEffectiveShellCommand = { name: undefined, args: undefined };

// #region Bash

/**
 * Computes the effective words of a tree-sitter-bash `command` node.
 * @param source The full text that was parsed, used to inspect the gaps between words.
 */
export function getBashEffectiveCommand(command: SyntaxNode, source: string): IEffectiveShellCommand {
	return withoutLineTerminatorArgs(computeBashEffectiveCommand(command, source));
}

function computeBashEffectiveCommand(command: SyntaxNode, source: string): IEffectiveShellCommand {
	if (command.hasError) {
		return unclassifiable;
	}
	let nameNode: SyntaxNode | undefined;
	const argNodes: SyntaxNode[] = [];
	for (let i = 0; i < command.childCount; i++) {
		const child = command.child(i);
		if (!child) {
			continue;
		}
		const field = command.fieldNameForChild(i);
		if (field === 'name') {
			nameNode = child;
		} else if (field === 'argument') {
			argNodes.push(child);
		} else if (field === 'redirect') {
			// A heredoc's start line can carry further arguments to the command.
			if (child.type === 'heredoc_redirect') {
				const heredocWords = getBashHeredocWords(child);
				if (!heredocWords) {
					return unclassifiable;
				}
				argNodes.push(...heredocWords);
			}
		} else if (child.type !== 'variable_assignment' && child.isNamed) {
			return unclassifiable;
		}
	}

	const trailingWords = getBashRedirectTrailingWords(command);
	if (!trailingWords) {
		return unclassifiable;
	}
	argNodes.push(...trailingWords);

	if (!nameNode || nameNode.namedChildCount !== 1) {
		return unclassifiable;
	}
	// tree-sitter treats a line continuation as whitespace, but bash removes it,
	// joining the words on either side when neither side has whitespace.
	const words = [nameNode, ...argNodes].sort((a, b) => a.startIndex - b.startIndex);
	for (let i = 1; i < words.length; i++) {
		const gap = source.substring(words[i - 1].endIndex, words[i].startIndex);
		if (gap.length > 0 && gap.replace(/\\\r?\n/g, '').length === 0) {
			return unclassifiable;
		}
	}

	const name = getBashLiteralArgument(nameNode.namedChild(0)!);
	const args: string[] = [];
	for (const argNode of argNodes) {
		const arg = getBashLiteralArgument(argNode);
		if (arg === undefined) {
			return { name, args: undefined };
		}
		args.push(arg);
	}
	return { name, args };
}

/**
 * The tree-sitter-bash grammar attaches every word following a file redirect
 * operator to the redirect (`cmd > out a b` yields destinations `out`, `a`,
 * `b`), but bash only uses the first as the destination and passes the rest
 * to the command. Returns those words for the command that ends its
 * redirected statement, or undefined when the statement cannot be analyzed.
 */
function getBashRedirectTrailingWords(command: SyntaxNode): SyntaxNode[] | undefined {
	const words: SyntaxNode[] = [];
	let node: SyntaxNode = command;
	while (node.parent && (node.parent.type === 'redirected_statement' || node.parent.type === 'pipeline' || node.parent.type === 'negated_command')) {
		const parent = node.parent;
		if (parent.type === 'redirected_statement' && parent.childForFieldName('body')?.id === node.id) {
			if (parent.hasError) {
				return undefined;
			}
			if (node.endIndex === command.endIndex) {
				for (const redirect of parent.childrenForFieldName('redirect')) {
					if (redirect?.type === 'file_redirect') {
						words.push(...redirect.childrenForFieldName('destination').filter(isNode).slice(1));
					} else if (redirect?.type === 'heredoc_redirect') {
						const heredocWords = getBashHeredocWords(redirect);
						if (!heredocWords) {
							return undefined;
						}
						words.push(...heredocWords);
					}
				}
			}
		}
		node = parent;
	}
	return words;
}

/**
 * Returns the words on a heredoc's start line that bash passes to the command.
 * The grammar nests redirects that follow the heredoc start inside it, with
 * the same trailing-word shape as a statement-level file redirect. Returns
 * undefined for other nested redirects, which are not modeled.
 */
function getBashHeredocWords(heredoc: SyntaxNode): SyntaxNode[] | undefined {
	const words = heredoc.childrenForFieldName('argument').filter(isNode);
	for (const redirect of heredoc.childrenForFieldName('redirect')) {
		if (redirect?.type === 'file_redirect') {
			words.push(...redirect.childrenForFieldName('destination').filter(isNode).slice(1));
		} else if (redirect) {
			return undefined;
		}
	}
	return words;
}

/**
 * Whether an interactive bash could apply history expansion to the text,
 * which rewrites it (including inserting arbitrary words) before it is
 * parsed. This scans the raw text the way history expansion does rather than
 * the parse tree: single quotes only protect outside double quotes, and a `!`
 * is expanded unless escaped or followed by whitespace, `=` or the line end.
 * A `!` within `$'…'` is treated as possibly expanded.
 * A line starting with `^` repeats the previous line with a substitution.
 */
export function mayUseBashHistoryExpansion(source: string): boolean {
	if (/^[ \t]*\^/m.test(source)) {
		return true;
	}
	let inDoubleQuotes = false;
	for (let i = 0; i < source.length; i++) {
		const char = source.charAt(i);
		if (char === '\\') {
			i++;
		} else if (char === '"') {
			inDoubleQuotes = !inDoubleQuotes;
		} else if (char === `'` && !inDoubleQuotes && source.charAt(i - 1) === '$') {
			// Like readline, let backslashes escape within `$'…'`, but do not treat it as protecting `!`.
			let j = i + 1;
			for (; j < source.length && source.charAt(j) !== `'`; j++) {
				if (source.charAt(j) === '\\') {
					j++;
				} else if (source.charAt(j) === '!') {
					return true;
				}
			}
			if (j >= source.length) {
				return true;
			}
			i = j;
		} else if (char === `'` && !inDoubleQuotes) {
			const close = source.indexOf(`'`, i + 1);
			if (close === -1) {
				return true;
			}
			i = close;
		} else if (char === '!' && !/^(?:[\s=]|$)/.test(source.charAt(i + 1))) {
			return true;
		}
	}
	return false;
}

/**
 * Returns the single word bash passes for an argument node after quote and
 * escape removal, or undefined when the argument depends on expansion (of a
 * variable, command, glob or brace) or uses syntax that is not modeled here.
 */
function getBashLiteralArgument(node: SyntaxNode): string | undefined {
	const parts = node.type === 'concatenation' ? node.namedChildren.filter(isNode) : [node];
	// The unquoted text of the argument, with quoted and escaped characters
	// masked, to detect pathname and brace expansion.
	let unquoted = '';
	let value = '';
	for (const part of parts) {
		switch (part.type) {
			case 'word':
			case 'number': {
				unquoted += part.text.replace(/\\[\s\S]/g, '_');
				value += part.text.replace(/\\\r?\n/g, '').replace(/\\([\s\S])/g, '$1');
				break;
			}
			case 'raw_string': {
				unquoted += '_';
				value += part.text.slice(1, -1);
				break;
			}
			case 'string': {
				if (part.namedChildren.some(child => child?.type !== 'string_content')) {
					return undefined;
				}
				unquoted += '_';
				value += part.text.slice(1, -1).replace(/\\\r?\n/g, '').replace(/\\([$`"\\])/g, '$1');
				break;
			}
			default:
				return undefined;
		}
	}
	// A leading tilde expands to an absolute home directory path, which cannot
	// introduce an option, so it is kept as written.
	if (/[*?[]/.test(unquoted) || hasBraceExpansion(unquoted)) {
		return undefined;
	}
	return value;
}

/**
 * Whether unquoted text contains a `,` or `..` inside braces, which bash may
 * brace-expand. Groups can nest (`{a,{b}}`), so depth is tracked; braces
 * without either, like `@{u}..HEAD`, are left to pass through literally.
 */
function hasBraceExpansion(unquoted: string): boolean {
	let depth = 0;
	for (let i = 0; i < unquoted.length; i++) {
		const char = unquoted.charAt(i);
		if (char === '{') {
			depth++;
		} else if (char === '}') {
			depth = Math.max(0, depth - 1);
		} else if (depth > 0 && (char === ',' || unquoted.startsWith('..', i))) {
			return true;
		}
	}
	return false;
}

// #endregion

// #region PowerShell

/**
 * Computes the effective words of a tree-sitter-powershell `command` node.
 * Quoted strings are only treated as literal when they contain no expansion
 * or escape, and any element whose value PowerShell computes at runtime makes
 * the arguments unclassifiable.
 */
export function getPowerShellEffectiveCommand(command: SyntaxNode, noSpaceRedirectRegex: RegExp, maskedEqualsOffsets?: ReadonlyMap<number, boolean>): IEffectiveShellCommand {
	return withoutLineTerminatorArgs(computePowerShellEffectiveCommand(command, noSpaceRedirectRegex, maskedEqualsOffsets));
}

function computePowerShellEffectiveCommand(command: SyntaxNode, noSpaceRedirectRegex: RegExp, maskedEqualsOffsets?: ReadonlyMap<number, boolean>): IEffectiveShellCommand {
	if (command.hasError || command.children.some(child => child?.type === 'command_invokation_operator')) {
		return unclassifiable;
	}
	const nameNode = command.childForFieldName('command_name');
	const name = nameNode?.type === 'command_name' && /^[^\s`'"$@(){};,|&<>\u2018-\u201e]+$/.test(nameNode.text) ? nameNode.text : undefined;
	// Backticks escape characters and continue lines, which can join or
	// change words in ways the grammar does not model.
	if (command.text.includes('`')) {
		return { name, args: undefined };
	}
	const elements = command.childForFieldName('command_elements');
	if (!elements) {
		return { name, args: [] };
	}
	const args: string[] = [];
	let appendNextArgument = false;
	for (const element of elements.children) {
		if (!element) {
			continue;
		}
		if (element.type === 'command_argument_sep') {
			let equalsOffset: number | undefined;
			for (const offset of maskedEqualsOffsets?.keys() ?? []) {
				if (offset >= element.startIndex && offset < element.endIndex) {
					equalsOffset = offset;
					break;
				}
			}
			if (equalsOffset !== undefined) {
				if (args.length === 0) {
					return unclassifiable;
				}
				args[args.length - 1] += '=';
				appendNextArgument = maskedEqualsOffsets?.get(equalsOffset) ?? false;
				continue;
			}
			// A `:` separator binds a value to a parameter (`-Flag:value`).
			if (element.text.trim().length > 0) {
				return { name, args: undefined };
			}
			continue;
		}
		if (element.type === 'redirection' || (element.type === 'generic_token' && noSpaceRedirectRegex.test(element.text))) {
			continue;
		}
		const arg = getPowerShellLiteralArgument(element);
		if (arg === undefined) {
			return { name, args: undefined };
		}
		if (appendNextArgument) {
			args[args.length - 1] += arg;
			appendNextArgument = false;
		} else {
			args.push(arg);
		}
	}
	return { name, args };
}

const powerShellDynamicTokenRegex = /[`$@'"(){};,*?[\]\u2018-\u201e]/;

function getPowerShellLiteralArgument(node: SyntaxNode): string | undefined {
	if (node.type === 'command_parameter' || node.type === 'generic_token') {
		return powerShellDynamicTokenRegex.test(node.text) ? undefined : node.text;
	}
	if (node.type !== 'array_literal_expression' || node.namedChildCount !== 1) {
		return undefined;
	}
	// Plain decimal integers (including negated ones like `-5`) are passed as written.
	if (/^-?[0-9]+$/.test(node.text)) {
		return node.text;
	}
	const unary = node.namedChild(0);
	if (unary?.type !== 'unary_expression' || unary.namedChildCount !== 1) {
		return undefined;
	}
	const literal = unary.namedChild(0);
	if (literal?.type !== 'string_literal' || literal.namedChildCount !== 1) {
		return undefined;
	}
	const str = literal.namedChild(0)!;
	const text = str.text;
	if (str.type === 'verbatim_string_characters' && /^'(?:[^'\u2018-\u201b]|'')*'$/.test(text)) {
		return text.slice(1, -1).replace(/''/g, `'`);
	}
	if (str.type === 'expandable_string_literal' && str.namedChildCount === 0 && /^"(?:[^"`$\u201c-\u201e]|"")*"$/.test(text)) {
		return text.slice(1, -1).replace(/""/g, '"');
	}
	return undefined;
}

// #endregion

/**
 * Rules match the words joined into one line, and `.` in a rule does not
 * match line terminators, so a word containing one could hide the words
 * after it from the rules.
 */
function withoutLineTerminatorArgs(command: IEffectiveShellCommand): IEffectiveShellCommand {
	const hasLineTerminator = (value: string) => /[\r\n\u2028\u2029]/.test(value);
	if (command.name !== undefined && hasLineTerminator(command.name)) {
		return unclassifiable;
	}
	return command.args?.some(hasLineTerminator) ? { name: command.name, args: undefined } : command;
}

function isNode(node: SyntaxNode | null): node is SyntaxNode {
	return !!node;
}
