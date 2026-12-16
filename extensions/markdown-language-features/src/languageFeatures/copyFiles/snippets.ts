/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Resolves variables in a VS Code snippet style string
 *
 * @param transformValue Called with each resolved variable value, after any `${name/pattern/replacement/}`
 * transform has been applied to it.
 */
export function resolveSnippet(snippetString: string, vars: ReadonlyMap<string, string>, transformValue: (name: string, value: string) => string = (_name, value) => value): string {
	return snippetString.replaceAll(/(?<escape>\\\$)|(?<!\\)\$\{(?<name>\w+)(?:\/(?<pattern>(?:\\\/|[^\}])+?)\/(?<replacement>(?:\\\/|[^\}])+?)\/)?\}/g, (match, _escape, name, pattern, replacement, _offset, _str, groups) => {
		if (groups?.escape) {
			return '$';
		}

		const entry = vars.get(name);
		if (typeof entry !== 'string') {
			return match;
		}

		if (pattern && replacement) {
			return transformValue(name, entry.replace(new RegExp(replaceTransformEscapes(pattern)), replaceTransformEscapes(replacement)));
		}

		return transformValue(name, entry);
	});
}


function replaceTransformEscapes(str: string): string {
	return str.replaceAll(/\\\//g, '/');
}

