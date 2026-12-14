/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IAnsiSegment {
	readonly text: string;
	readonly classes: string[];
}

const COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

const ANSI_PATTERN = /\u001b(?:\[(?<params>[0-9;:?<=>]*)(?<final>[ -/]*[@-~])|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])/g;

function colorClass(code: number): string | undefined {
	if (code >= 30 && code <= 37) {
		return `ap-ansi-${COLORS[code - 30]}`;
	}

	if (code >= 90 && code <= 97) {
		return `ap-ansi-bright-${COLORS[code - 90]}`;
	}

	return undefined;
}

function skipExtended(codes: readonly number[], index: number): number {
	if (codes[index + 1] === 5) {
		return index + 2;
	}

	if (codes[index + 1] === 2) {
		return index + 4;
	}

	return index;
}

/**
 * Splits text into segments styled by SGR escape sequences. Unknown escape sequences are removed.
 */
export function parseAnsi(text: string): IAnsiSegment[] {
	const segments: IAnsiSegment[] = [];
	let color: string | undefined;
	let bold = false;
	let last = 0;

	const push = (value: string) => {
		const clean = value.replace(/\u001b/g, '');

		if (!clean) {
			return;
		}

		const classes = [...(color ? [color] : []), ...(bold ? ['ap-ansi-bold'] : [])];
		const previous = segments[segments.length - 1];

		if (previous && previous.classes.join(' ') === classes.join(' ')) {
			segments[segments.length - 1] = { text: previous.text + clean, classes };
		} else {
			segments.push({ text: clean, classes });
		}
	};

	for (const match of text.matchAll(ANSI_PATTERN)) {
		push(text.slice(last, match.index));
		last = match.index + match[0].length;

		if (match.groups?.final !== 'm') {
			continue;
		}

		const codes = match.groups.params.split(';').map(value => value === '' ? 0 : Number(value));

		for (let i = 0; i < codes.length; i++) {
			const code = codes[i];

			if (code === 0) {
				color = undefined;
				bold = false;
			} else if (code === 1) {
				bold = true;
			} else if (code === 22) {
				bold = false;
			} else if (code === 39) {
				color = undefined;
			} else if (code === 38 || code === 48) {
				i = skipExtended(codes, i);
			} else if (colorClass(code)) {
				color = colorClass(code);
			}
		}
	}

	push(text.slice(last));

	return segments;
}
