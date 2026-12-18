/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../base/common/codicons.js';
import { localize } from '../../../nls.js';
import { getIconRegistry } from '../../../platform/theme/common/iconRegistry.js';

export type AppearanceIconKind = 'default' | 'codicon' | 'emoji' | 'other';
export type AppearanceColorKind = 'default' | 'ansi' | 'hex' | 'other';

/** A theme color an appearance can use, identified by its color id. */
export interface IAppearanceColor {
	readonly id: string;
	readonly label: string;
}

/**
 * The preset colors of session groups, workspaces and terminals, in order: the bright ANSI colors, except gray, which
 * the neutral default color already stands for.
 */
export const APPEARANCE_PRESET_COLORS: readonly IAppearanceColor[] = [
	{ id: 'terminal.ansiBrightRed', label: localize('appearanceColor.red', "Red") },
	{ id: 'terminal.ansiBrightYellow', label: localize('appearanceColor.yellow', "Yellow") },
	{ id: 'terminal.ansiBrightGreen', label: localize('appearanceColor.green', "Green") },
	{ id: 'terminal.ansiBrightCyan', label: localize('appearanceColor.cyan', "Cyan") },
	{ id: 'terminal.ansiBrightBlue', label: localize('appearanceColor.blue', "Blue") },
	{ id: 'terminal.ansiBrightMagenta', label: localize('appearanceColor.magenta', "Magenta") },
	{ id: 'terminal.ansiBrightWhite', label: localize('appearanceColor.white', "White") },
];

/**
 * The normal ANSI colors and bright gray, which are not presets but which a target can already have, for example from
 * before the presets. They only name the current color, for example in the accessible view.
 */
export const APPEARANCE_OTHER_COLORS: readonly IAppearanceColor[] = [
	{ id: 'terminal.ansiBlack', label: localize('appearanceColor.black', "Black") },
	{ id: 'terminal.ansiBrightBlack', label: localize('appearanceColor.gray', "Gray") },
	{ id: 'terminal.ansiRed', label: localize('appearanceColor.darkRed', "Dark Red") },
	{ id: 'terminal.ansiGreen', label: localize('appearanceColor.darkGreen', "Dark Green") },
	{ id: 'terminal.ansiYellow', label: localize('appearanceColor.darkYellow', "Dark Yellow") },
	{ id: 'terminal.ansiBlue', label: localize('appearanceColor.darkBlue', "Dark Blue") },
	{ id: 'terminal.ansiMagenta', label: localize('appearanceColor.darkMagenta', "Dark Magenta") },
	{ id: 'terminal.ansiCyan', label: localize('appearanceColor.darkCyan', "Dark Cyan") },
	{ id: 'terminal.ansiWhite', label: localize('appearanceColor.lightGray', "Light Gray") },
];

export function isSingleEmoji(text: string): boolean {
	return /^(?:\p{RGI_Emoji}|[\p{Emoji}&&\p{Extended_Pictographic}])$/v.test(text);
}

/**
 * Returns the one emoji that {@link text} holds, or `undefined` when it holds anything else. Surrounding whitespace
 * and a missing or stray emoji presentation selector (U+FE0F), as input methods, pickers and remote input may send,
 * are accepted; the result is the fully-qualified emoji when one exists.
 */
export function toSingleEmoji(text: string): string | undefined {
	const trimmed = text.trim();
	if (/^\p{RGI_Emoji}$/v.test(trimmed)) {
		return trimmed;
	}
	const bare = trimmed.replace(/\uFE0F/g, '');
	// Text-default characters take the selector, unless a skin tone modifier follows
	const qualified = bare.replace(/[\p{Emoji}--\p{Emoji_Presentation}](?!\p{Emoji_Modifier})/gv, '$&\uFE0F');
	if (/^\p{RGI_Emoji}$/v.test(qualified)) {
		return qualified;
	}
	return isSingleEmoji(bare) ? bare : undefined;
}

export function getAppearanceIconKind(icon: string | undefined): AppearanceIconKind {
	if (icon === undefined) {
		return 'default';
	}
	if (getIconRegistry().getIcon(icon)?.id === icon) {
		return 'codicon';
	}
	return isSingleEmoji(icon) ? 'emoji' : 'other';
}

export function normalizeHexColor(text: string): string | undefined {
	return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : undefined;
}

export function getAppearanceColorKind(color: string | undefined): AppearanceColorKind {
	if (color === undefined) {
		return 'default';
	}
	if (/^terminal\.ansi(?:Bright)?(?:Black|Red|Green|Yellow|Blue|Magenta|Cyan|White)$/.test(color)) {
		return 'ansi';
	}
	return normalizeHexColor(color) ? 'hex' : 'other';
}

/**
 * Preset icons that suit a new item without a common reserved meaning, such as errors, notifications, favorites or
 * terminals, so that a random one reads as the item's own. They are among the first presets, which the appearance
 * choices show even in a narrow editor, so that the one picked shows as selected.
 */
export const RANDOM_APPEARANCE_ICONS: readonly string[] = [Codicon.rocket, Codicon.beaker, Codicon.globe, Codicon.flame, Codicon.book].map(icon => icon.id);

/**
 * The theme-aware ANSI hues, without adding swatches to the presets. The neutrals are left out: black and white can
 * vanish against a dark or light background, and gray reads as the default.
 */
const NEUTRAL_APPEARANCE_COLORS = new Set(['terminal.ansiBlack', 'terminal.ansiBrightBlack', 'terminal.ansiWhite', 'terminal.ansiBrightWhite']);
export const RANDOM_APPEARANCE_COLORS: readonly string[] = [...APPEARANCE_PRESET_COLORS, ...APPEARANCE_OTHER_COLORS].map(color => color.id).filter(id => !NEUTRAL_APPEARANCE_COLORS.has(id));

export interface IRandomAppearance {
	readonly icon: string;
	readonly color: string;
}

/**
 * An icon and color for a new item, such as a workspace or group, each picked at random from a curated pool, which
 * shows that its look can be changed. Avoids repeating the previous suggestion's icon or color family.
 * @param random Returns a number in [0, 1), as `Math.random` does.
 */
export function getRandomAppearance(previous?: IRandomAppearance, random: () => number = Math.random): IRandomAppearance {
	const pick = <T>(items: readonly T[]): T => items[Math.min(Math.floor(random() * items.length), items.length - 1)];
	const icon = pick(RANDOM_APPEARANCE_ICONS.filter(icon => icon !== previous?.icon));
	const previousFamily = previous && getColorFamily(previous.color);
	return { icon, color: pick(RANDOM_APPEARANCE_COLORS.filter(color => getColorFamily(color) !== previousFamily)) };
}

let lastSuggestedAppearance: IRandomAppearance | undefined;

/**
 * The random appearance to offer an item being created, from any surface, so that successive new items, such as a
 * workspace and then a group, do not look alike.
 */
export function suggestRandomAppearance(): IRandomAppearance {
	return lastSuggestedAppearance = getRandomAppearance(lastSuggestedAppearance);
}

/** Forgets the previous suggestion, so that tests and fixtures suggest the same appearance whatever ran before them. */
export function resetSuggestedAppearance(): void {
	lastSuggestedAppearance = undefined;
}

/**
 * The hue of a theme color, where the bright and normal ANSI variants are alike, and black, gray, light gray and white
 * are one neutral family, so that successive suggestions do not look the same.
 */
function getColorFamily(color: string): string {
	const hue = /^terminal\.ansi(?:Bright)?(?<hue>\w+)$/.exec(color)?.groups?.hue ?? color;
	return hue === 'Black' || hue === 'White' ? 'neutral' : hue;
}

/**
 * The first name of the form `format` returns, numbered from 01, that is not among `existingNames`, ignoring case and
 * surrounding whitespace, such as New Workspace 01 or New Group 02.
 */
export function getNumberedDefaultName(existingNames: Iterable<string>, format: (number: string) => string): string {
	const taken = new Set(Array.from(existingNames, name => name.trim().toLocaleLowerCase()));
	let index = 1;
	let name: string;
	do {
		name = format(String(index++).padStart(2, '0'));
	} while (taken.has(name.toLocaleLowerCase()));
	return name;
}
