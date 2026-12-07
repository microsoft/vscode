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
import { APPEARANCE_PRESET_COLORS } from '../../../common/appearanceCustomization/appearanceValue.js';
import { SIDE_BAR_BACKGROUND } from '../../../common/theme.js';

/** A color that a workspace's icon can have. */
export interface ISessionWorkspaceColor {
	/** The theme color ID that the workspace file keeps. */
	readonly id: string;
	readonly label: string;
}

/** The colors that the Workspace editor offers, besides a custom color, without the appearance items. */
export const SESSION_WORKSPACE_COLORS: readonly ISessionWorkspaceColor[] = [
	{ id: 'terminal.ansiRed', label: localize('workspaceColor.red', "Red") },
	{ id: 'terminal.ansiYellow', label: localize('workspaceColor.yellow', "Yellow") },
	{ id: 'terminal.ansiGreen', label: localize('workspaceColor.green', "Green") },
	{ id: 'terminal.ansiCyan', label: localize('workspaceColor.cyan', "Cyan") },
	{ id: 'terminal.ansiBlue', label: localize('workspaceColor.blue', "Blue") },
	{ id: 'terminal.ansiMagenta', label: localize('workspaceColor.magenta', "Magenta") },
];

/**
 * The colors that the Workspace and Group editors offer, besides a custom color: the appearance presets when session
 * groups offer the appearance items (`workbench.appearanceCustomization.enabled`), else {@link SESSION_WORKSPACE_COLORS}.
 */
export function getSessionWorkspaceColors(appearanceCustomizationEnabled: boolean): readonly ISessionWorkspaceColor[] {
	return appearanceCustomizationEnabled ? APPEARANCE_PRESET_COLORS : SESSION_WORKSPACE_COLORS;
}

/** Whether a workspace color is a custom `#rrggbb` color rather than a theme color ID. */
export function isCustomSessionWorkspaceColor(color: string): boolean {
	return /^#[0-9a-f]{6}$/i.test(color);
}

/**
 * A background layer that CSS paints as `color-mix(in srgb, <color> <percent>%, <with>)`: mixed with premultiplied
 * alpha, as CSS mixes, and then painted over the layers below it like any other layer.
 */
export interface ISessionWorkspaceMixedLayer {
	/** The theme color ID that is mixed in at `percent`. */
	readonly color: string;
	readonly percent: number;
	/** The theme color ID that it is mixed with, at the rest. */
	readonly with: string;
}

/** The least contrast that an icon needs against its background (WCAG 1.4.11). */
const MIN_ICON_CONTRAST = 3;

/**
 * The CSS color to draw a workspace icon in: a theme color, or a custom color where it is readable on the surfaces
 * that workspace icons show on. Otherwise, and always in high contrast themes, `whenUnreadable` decides: `'foreground'`
 * draws the icon in the foreground color, `'none'` returns no color so the icon keeps the color of where it shows.
 * Each surface lists the background colors painted there, from top to bottom; translucent and mixed layers are
 * composited onto the layers below them. What shows through a translucent bottom layer is not known, so a surface
 * that is not opaque once composited counts as unreadable; one with no colors at all has nothing to check.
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
	// Composited and measured without rounding, unlike Color, so that a color just short of readable never passes
	type Paint = { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
	const transparent: Paint = { r: 0, g: 0, b: 0, a: 0 };
	const combine = (first: Paint, firstWeight: number, second: Paint, secondWeight: number): Paint => {
		const a = Math.min(1, firstWeight + secondWeight);
		if (a === 0) {
			return transparent;
		}
		const channel = (x: number, y: number) => (x * firstWeight + y * secondWeight) / a;
		return { r: channel(first.r, second.r), g: channel(first.g, second.g), b: channel(first.b, second.b), a };
	};
	const paintOf = (spec: string | ISessionWorkspaceMixedLayer): Paint | undefined => {
		if (typeof spec === 'string') {
			return theme.getColor(spec)?.rgba;
		}
		const [first, second] = [theme.getColor(spec.color)?.rgba, theme.getColor(spec.with)?.rgba];
		if (!first || !second) {
			// CSS cannot mix a missing color, so it paints no background there
			return first || second ? transparent : undefined;
		}
		const weight = spec.percent / 100;
		return combine(first, first.a * weight, second, second.a * (1 - weight));
	};
	const luminance = ({ r, g, b }: Paint) => {
		const linear = (channel: number) => {
			const value = Math.min(255, Math.max(0, channel)) / 255;
			return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
		};
		return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
	};
	const icon = luminance(Color.fromHex(color).rgba);
	const readable = surfaces.every(layers => {
		let background: Paint | undefined;
		let painted = 0;
		for (let i = layers.length - 1; i >= 0; i--) {
			const layer = paintOf(layers[i]);
			if (layer) {
				background = background ? combine(layer, layer.a, background, background.a * (1 - layer.a)) : layer;
				if (layer.a > 0) {
					painted++;
				}
			}
		}
		if (!background) {
			return true;
		}
		if (background.a < 0.9999) {
			return false;
		}
		// Browsers round each painted layer to whole channel values, so the background can be up to a step lighter or darker per layer.
		// The color must read on every luminance in that range: none if the range holds the color's own, otherwise on the nearest end.
		const darkest = luminance({ r: background.r - painted, g: background.g - painted, b: background.b - painted, a: 1 });
		const lightest = luminance({ r: background.r + painted, g: background.g + painted, b: background.b + painted, a: 1 });
		if (icon >= darkest && icon <= lightest) {
			return false;
		}
		const nearest = icon < darkest ? darkest : lightest;
		return (Math.max(icon, nearest) + 0.05) / (Math.min(icon, nearest) + 0.05) >= MIN_ICON_CONTRAST;
	});
	return readable ? color : fallback;
}

/** The icon of a workspace: the registered icon it keeps, otherwise a folder. */
export function getSessionWorkspaceIcon(icon: string | undefined): ThemeIcon {
	return icon && getIconRegistry().getIcon(icon) ? ThemeIcon.fromId(icon) : Codicon.folder;
}
