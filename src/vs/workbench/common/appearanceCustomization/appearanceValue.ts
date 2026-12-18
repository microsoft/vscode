/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
