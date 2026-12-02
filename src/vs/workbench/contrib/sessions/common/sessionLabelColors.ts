/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';

/** A standard color of session labels. */
export interface ISessionLabelColor {
	/** The lower-case `#rrggbb` color that a label keeps. */
	readonly color: string;
	readonly label: string;
}

/**
 * The colors that labels are offered, besides a custom color. Each has a contrast of at least 3:1 on the default light and
 * dark sidebar and editor backgrounds, so that one value serves every theme; high contrast themes draw labels in their
 * foreground color.
 */
export const SESSION_LABEL_COLORS: readonly ISessionLabelColor[] = [
	{ color: '#e5484d', label: localize('sessionLabelColor.red', "Red") },
	{ color: '#d5681d', label: localize('sessionLabelColor.orange', "Orange") },
	{ color: '#b57c09', label: localize('sessionLabelColor.amber', "Amber") },
	{ color: '#968910', label: localize('sessionLabelColor.yellow', "Yellow") },
	{ color: '#67951c', label: localize('sessionLabelColor.lime', "Lime") },
	{ color: '#2d9b41', label: localize('sessionLabelColor.green', "Green") },
	{ color: '#139883', label: localize('sessionLabelColor.teal', "Teal") },
	{ color: '#1294af', label: localize('sessionLabelColor.cyan', "Cyan") },
	{ color: '#2d8cd5', label: localize('sessionLabelColor.sky', "Sky") },
	{ color: '#4d7cf0', label: localize('sessionLabelColor.blue', "Blue") },
	{ color: '#7b6ff0', label: localize('sessionLabelColor.indigo', "Indigo") },
	{ color: '#a05ce0', label: localize('sessionLabelColor.purple', "Purple") },
	{ color: '#c74ec2', label: localize('sessionLabelColor.magenta', "Magenta") },
	{ color: '#e04f8f', label: localize('sessionLabelColor.pink', "Pink") },
	{ color: '#a87148', label: localize('sessionLabelColor.brown', "Brown") },
	{ color: '#828893', label: localize('sessionLabelColor.gray', "Gray") },
];

/** A color as the user enters it, `#rrggbb` or `rrggbb` in any case, as a lower-case `#rrggbb`; `undefined` for anything else. */
export function parseSessionLabelColor(value: string): string | undefined {
	const match = /^#?(?<hex>[0-9a-f]{6})$/i.exec(value.trim());
	return match?.groups ? `#${match.groups.hex.toLowerCase()}` : undefined;
}

/** The name of a standard color, else the color itself. */
export function getSessionLabelColorName(color: string): string {
	return SESSION_LABEL_COLORS.find(standard => standard.color === color.toLowerCase())?.label ?? color;
}

/**
 * The standard color that a new label gets among labels of the colors `used`: the first that no label has, else the first
 * of those that the fewest labels have, so that labels stay apart for as long as the colors allow.
 */
export function getNextSessionLabelColor(used: Iterable<string | undefined>): string {
	const counts = new Map(SESSION_LABEL_COLORS.map(standard => [standard.color, 0]));
	for (const color of used) {
		const key = color?.toLowerCase();
		const count = key === undefined ? undefined : counts.get(key);
		if (key !== undefined && count !== undefined) {
			counts.set(key, count + 1);
		}
	}
	let next = SESSION_LABEL_COLORS[0].color;
	for (const [color, count] of counts) {
		if (count < counts.get(next)!) {
			next = color;
		}
	}
	return next;
}

/** An image of a dot in the `#rrggbb` `color`, for quick picks, whose icons can't take a custom color. */
export function getSessionLabelColorSwatch(color: string): URI {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5" fill="${color}"/></svg>`;
	return URI.parse(`data:image/svg+xml;base64,${encodeBase64(VSBuffer.fromString(svg))}`);
}
