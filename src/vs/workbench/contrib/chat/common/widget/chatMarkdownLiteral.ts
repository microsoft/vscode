/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Escapes plain text before concatenating it into authored chat Markdown.
 * Encodes delimiters and syntax characters (such as `(`, `)`, `[`, `]`, `\`, `$`, `#`, `&`, `<`, `>`)
 * as HTML character references so literal UI fragments never trigger LaTeX math or Markdown syntax
 * without suppressing adjacent math expressions.
 */
export function escapeChatMarkdownLiteralText(text: string): string {
	return text.replace(
		/(^|\n)([ \t]*)-|[&\\$()[\]<>#]|[*_`+!~{}]/g,
		(match, lineStart: string | undefined, indent: string | undefined) => {
			if (lineStart !== undefined) {
				return `${lineStart}${indent}&#45;`;
			}
			if ('&\\$()[]<>#'.includes(match)) {
				return `&#${match.charCodeAt(0)};`;
			}
			return `\\${match}`;
		},
	);
}
