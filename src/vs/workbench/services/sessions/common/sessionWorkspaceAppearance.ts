/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Color } from '../../../../base/common/color.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { asCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { foreground } from '../../../../platform/theme/common/colors/baseColors.js';
import { editorBackground } from '../../../../platform/theme/common/colors/editorColors.js';
import { inputBackground } from '../../../../platform/theme/common/colors/inputColors.js';
import { quickInputBackground } from '../../../../platform/theme/common/colors/quickpickColors.js';
import { getIconRegistry } from '../../../../platform/theme/common/iconRegistry.js';
import { isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { SIDE_BAR_BACKGROUND } from '../../../common/theme.js';

/** A color that a workspace's icon can have. */
export interface ISessionWorkspaceColor {
	/** The theme color ID that the workspace file keeps. */
	readonly id: string;
	readonly label: string;
}

/** The colors that the Workspace editor offers, besides a custom color. */
export const SESSION_WORKSPACE_COLORS: readonly ISessionWorkspaceColor[] = [
	{ id: 'terminal.ansiRed', label: localize('workspaceColor.red', "Red") },
	{ id: 'terminal.ansiYellow', label: localize('workspaceColor.yellow', "Yellow") },
	{ id: 'terminal.ansiGreen', label: localize('workspaceColor.green', "Green") },
	{ id: 'terminal.ansiCyan', label: localize('workspaceColor.cyan', "Cyan") },
	{ id: 'terminal.ansiBlue', label: localize('workspaceColor.blue', "Blue") },
	{ id: 'terminal.ansiMagenta', label: localize('workspaceColor.magenta', "Magenta") },
];

/** Whether a workspace color is a custom `#rrggbb` color rather than a theme color ID. */
export function isCustomSessionWorkspaceColor(color: string): boolean {
	return /^#[0-9a-f]{6}$/i.test(color);
}

/**
 * A background layer that CSS paints as `color-mix(in srgb, <color> <percent>%, <the layers below>)`. Over the opaque
 * layers below it, that paints the same as the color at `percent` opacity.
 */
export interface ISessionWorkspaceMixedLayer {
	/** The theme color ID that is mixed in. */
	readonly color: string;
	readonly percent: number;
}

/** The least contrast that an icon needs against its background (WCAG 1.4.11). */
const MIN_ICON_CONTRAST = 3;

/**
 * The CSS color to draw a workspace icon in: a theme color, or a custom color where it is readable on the surfaces
 * that workspace icons show on. Otherwise, and always in high contrast themes, `whenUnreadable` decides: `'foreground'`
 * draws the icon in the foreground color, `'none'` returns no color so the icon keeps the color of where it shows.
 * Each surface lists the background colors painted there, from top to bottom; translucent and mixed layers are
 * composited onto the layers below them and finally onto the editor background.
 */
export function getSessionWorkspaceCssColor(color: string | undefined, theme: IColorTheme, surfaces: readonly (readonly (string | ISessionWorkspaceMixedLayer)[])[] = [[SIDE_BAR_BACKGROUND], [quickInputBackground], [inputBackground], [editorBackground]], whenUnreadable: 'foreground' | 'none' = 'foreground'): string | undefined {
	if (!color) {
		return undefined;
	}
	if (!isCustomSessionWorkspaceColor(color)) {
		return asCssVariable(color);
	}
	const fallback = whenUnreadable === 'foreground' ? asCssVariable(foreground) : undefined;
	if (isHighContrast(theme.type)) {
		return fallback;
	}
	const value = Color.fromHex(color);
	const editor = theme.getColor(editorBackground);
	const readable = surfaces.every(layers => {
		let background: Color | undefined;
		for (let i = layers.length - 1; i >= 0; i--) {
			const spec = layers[i];
			const layer = typeof spec === 'string' ? theme.getColor(spec) : theme.getColor(spec.color)?.transparent(spec.percent / 100);
			if (layer) {
				const below = background ?? editor;
				background = below && !layer.isOpaque() ? layer.makeOpaque(below) : layer;
			}
		}
		return !background || value.getContrastRatio(background) >= MIN_ICON_CONTRAST;
	});
	return readable ? color : fallback;
}

/** The icon of a workspace: the registered icon it keeps, otherwise a folder. */
export function getSessionWorkspaceIcon(icon: string | undefined): ThemeIcon {
	return icon && getIconRegistry().getIcon(icon) ? ThemeIcon.fromId(icon) : Codicon.folder;
}
