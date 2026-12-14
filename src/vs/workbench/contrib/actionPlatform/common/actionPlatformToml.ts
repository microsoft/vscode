/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const PLATFORM_TOML_FILENAME = 'platform.toml';

export interface IPlatformTomlSection {
	readonly name: string;
	readonly array: boolean;
	readonly keys?: readonly string[];
}

export const PLATFORM_TOML_SECTIONS: readonly IPlatformTomlSection[] = [
	{ name: 'project', array: false, keys: ['name', 'type', 'stack', 'template', 'language', 'ci', 'description'] },
	{ name: 'source_host', array: false, keys: ['kind', 'repo', 'base_url'] },
	{ name: 'release', array: false, keys: ['strategy', 'changelog'] },
	{ name: 'components.*', array: false, keys: ['path'] },
	{ name: 'deploy', array: false, keys: ['target'] },
	{ name: 'deploy.targets', array: true, keys: ['name', 'kind', 'run_by', 'workflow', 'job', 'stages', 'package'] },
	{ name: 'scopes', array: true, keys: ['name', 'kind', 'criticality'] },
	{ name: 'services', array: false },
	{ name: 'services.*', array: false },
];

export interface IPlatformTomlProblem {
	readonly line: number;
	readonly startColumn: number;
	readonly endColumn: number;
	readonly message: string;
}

export interface IPlatformTomlMessages {
	unknownSection(name: string): string;
	unknownKey(key: string, section: string): string;
	arrayMismatch(name: string, array: boolean): string;
}

export function sectionFor(name: string): IPlatformTomlSection | undefined {
	return PLATFORM_TOML_SECTIONS.find(section => section.name === name)
		?? PLATFORM_TOML_SECTIONS.find(section => section.name.endsWith('.*') && name.startsWith(section.name.slice(0, -1)) && !name.slice(section.name.length - 1).includes('.'));
}

const HEADER = /^\s*(?<open>\[\[?)\s*(?<name>[A-Za-z0-9_.-]+)\s*\]\]?/;
const KEY = /^\s*(?<key>[A-Za-z0-9_-]+)\s*=/;

function stripComment(line: string): string {
	let quote: string | undefined;

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];

		if (quote) {
			if (ch === '\\' && quote === '"') {
				i++;
			} else if (ch === quote) {
				quote = undefined;
			}
		} else if (ch === '"' || ch === '\'') {
			quote = ch;
		} else if (ch === '#') {
			return line.slice(0, i);
		}
	}

	return line;
}

function bracketDelta(text: string): number {
	let depth = 0;
	let quote: string | undefined;

	for (const ch of text) {
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			}
		} else if (ch === '"' || ch === '\'') {
			quote = ch;
		} else if (ch === '[' || ch === '{') {
			depth++;
		} else if (ch === ']' || ch === '}') {
			depth--;
		}
	}

	return depth;
}

export interface IPlatformTomlLine {
	readonly section: string | undefined;
	readonly inValue: boolean;
}

export function scanPlatformToml(text: string, visit: (line: number, content: string, state: IPlatformTomlLine) => void): void {
	let section: string | undefined;
	let multiline: string | undefined;
	let depth = 0;
	const lines = text.split(/\r?\n/);

	for (let index = 0; index < lines.length; index++) {
		const raw = lines[index];

		if (multiline) {
			if (raw.includes(multiline)) {
				multiline = undefined;
			}

			visit(index + 1, raw, { section, inValue: true });
			continue;
		}

		if (depth > 0) {
			depth = Math.max(0, depth + bracketDelta(stripComment(raw)));
			visit(index + 1, raw, { section, inValue: true });
			continue;
		}

		const content = stripComment(raw);
		const header = HEADER.exec(content);

		if (header?.groups) {
			section = header.groups.name;
		} else {
			const equals = content.indexOf('=');
			const value = equals >= 0 ? content.slice(equals + 1) : '';
			const triple = /"""|'''/.exec(value);

			if (triple && value.split(triple[0]).length === 2) {
				multiline = triple[0];
			} else if (equals >= 0) {
				depth = Math.max(0, bracketDelta(value));
			}
		}

		visit(index + 1, content, { section, inValue: false });
	}
}

export function validatePlatformToml(text: string, messages: IPlatformTomlMessages): IPlatformTomlProblem[] {
	const problems: IPlatformTomlProblem[] = [];

	scanPlatformToml(text, (line, content, state) => {
		if (state.inValue) {
			return;
		}

		const header = HEADER.exec(content);

		if (header?.groups) {
			const name = header.groups.name;
			const known = sectionFor(name);
			const startColumn = content.indexOf(name) + 1;
			const endColumn = startColumn + name.length;
			const array = header.groups.open === '[[';

			if (!known) {
				problems.push({ line, startColumn, endColumn, message: messages.unknownSection(name) });
			} else if (known.array !== array) {
				problems.push({ line, startColumn, endColumn, message: messages.arrayMismatch(name, known.array) });
			}

			return;
		}

		const key = KEY.exec(content);

		if (!key?.groups || !state.section) {
			return;
		}

		const known = sectionFor(state.section);

		if (known?.keys && !known.keys.includes(key.groups.key)) {
			const startColumn = content.indexOf(key.groups.key) + 1;

			problems.push({ line, startColumn, endColumn: startColumn + key.groups.key.length, message: messages.unknownKey(key.groups.key, state.section) });
		}
	});

	return problems;
}

export function sectionAt(text: string, lineNumber: number): string | undefined {
	let found: string | undefined;

	scanPlatformToml(text, (line, _content, state) => {
		if (line <= lineNumber) {
			found = state.section;
		}
	});

	return found;
}

export function keysForSection(name: string | undefined): readonly string[] {
	return name ? sectionFor(name)?.keys ?? [] : [];
}

export function sectionHeaders(): string[] {
	return PLATFORM_TOML_SECTIONS.filter(section => !section.name.endsWith('.*')).map(section => section.array ? `[[${section.name}]]` : `[${section.name}]`);
}
