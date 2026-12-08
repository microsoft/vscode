/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function formatCssUrl(value: string): string {
	const escaped = value.replace(/["\\\n\r\f]/g, char =>
		char === '"' || char === '\\' ? '\\' + char : '\\' + char.charCodeAt(0).toString(16) + ' ');
	return 'url("' + escaped + '")';
}

export function isInsideCssUrl(line: string, character: number): boolean {
	// Keep the check line-local; parentheses inside a quoted path are not delimiters.
	const urls = line.matchAll(/url\((?:[^"'\\)]|\\.|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*\)/gi);
	for (const match of urls) {
		if (character > match.index && character < match.index + match[0].length) {
			return true;
		}
	}
	return false;
}
