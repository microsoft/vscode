/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color } from '../../../../base/common/color.js';
import { hash } from '../../../../base/common/hash.js';
import { URI } from '../../../../base/common/uri.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IExtensionTerminalProfile, ITerminalProfile } from '../../../../platform/terminal/common/terminal.js';
import { getIconRegistry } from '../../../../platform/theme/common/iconRegistry.js';
import { listHoverBackground, listInactiveFocusBackground, listInactiveSelectionBackground } from '../../../../platform/theme/common/colors/listColors.js';
import { ColorScheme, isDark, isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ITerminalInstance } from './terminal.js';
import { ITerminalProfileResolverService } from '../common/terminal.js';
import { ansiColorMap } from '../common/terminalColorRegistry.js';
import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { isString } from '../../../../base/common/types.js';
import { PANEL_BACKGROUND, SIDE_BAR_BACKGROUND } from '../../../common/theme.js';


/** A custom color: a hex value, which needs its own style rule, unlike a theme color. */
const hexColor = /^#(?<value>[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function getColorClass(colorKey: string): string;
export function getColorClass(profile: ITerminalProfile): string;
export function getColorClass(terminal: ITerminalInstance): string | undefined;
export function getColorClass(extensionTerminalProfile: IExtensionTerminalProfile): string | undefined;
export function getColorClass(terminalOrColorKey: ITerminalInstance | IExtensionTerminalProfile | ITerminalProfile | string): string | undefined {
	let color = undefined;
	if (isString(terminalOrColorKey)) {
		color = terminalOrColorKey;
	} else if (terminalOrColorKey.color) {
		color = terminalOrColorKey.color.replace(/\./g, '_');
	} else if (ThemeIcon.isThemeIcon(terminalOrColorKey.icon) && terminalOrColorKey.icon.color) {
		color = terminalOrColorKey.icon.color.id.replace(/\./g, '_');
	}
	if (color) {
		const hex = hexColor.exec(color)?.groups?.value;
		return hex ? `terminal-icon-hex-${hex.toLowerCase()}` : `terminal-icon-${color.replace(/\./g, '_')}`;
	}
	return undefined;
}

/**
 * @param includeBright Whether to include the bright ANSI colors, which the appearance items offer but the
 * Change Color... quick pick doesn't.
 */
export function getStandardColors(colorTheme: IColorTheme, includeBright = true): string[] {
	return Object.keys(ansiColorMap).filter(colorKey => colorTheme.getColor(colorKey) && (includeBright || !colorKey.toLowerCase().includes('bright')));
}

export function createColorStyleElement(colorTheme: IColorTheme): IDisposable {
	const disposable = new DisposableStore();
	const styleElement = createStyleSheet(undefined, undefined, disposable);
	styleElement.textContent = getColorStyleContent(colorTheme);
	return disposable;
}

export function getColorStyleContent(colorTheme: IColorTheme, editor?: boolean): string {
	let css = '';
	for (const colorKey of getStandardColors(colorTheme)) {
		const color = colorTheme.getColor(colorKey);
		if (color) {
			const colorClass = getColorClass(colorKey);
			css += getColorRule(colorClass, color.toString(), editor);
			if (editor) {
				css += getTabNameColorRules(colorClass, color, colorTheme);
			}
		}
	}
	return css;
}

/** The style rules of the custom hex colors that terminals use, for their tabs, icons and quick picks alike. */
export function getCustomColorStyleContent(colors: Iterable<string | undefined>, theme: IColorTheme): string {
	let css = '';
	for (const color of new Set(colors)) {
		// Only a valid hex value reaches the style sheet
		if (color && hexColor.test(color)) {
			const colorClass = getColorClass(color);
			css += getColorRule(colorClass, color, true) + getColorRule(colorClass, color, false);
			css += getTabNameColorRules(colorClass, Color.fromHex(color), theme);
		}
	}
	return css;
}

function getTabNameColorRules(colorClass: string, color: Color, theme: IColorTheme): string {
	if (isHighContrast(theme.type)) {
		return '';
	}
	const list = '.tabs-list .monaco-list:not(.drop-target, .dragging)';
	const name = `.terminal-tabs-entry .monaco-icon-label.${colorClass} .label-name`;
	const states = [
		['', ':not(.selected, .focused)', undefined],
		['', ':is(:hover, .hovered):not(.selected, .focused)', listHoverBackground],
		[':not(:focus)', '.focused:not(.selected)', listInactiveFocusBackground],
		[':not(:focus)', '.selected', listInactiveSelectionBackground],
	] as const;
	let css = '';
	for (const [part, backgroundId] of [['', PANEL_BACKGROUND], [' .part:is(.sidebar, .auxiliarybar)', SIDE_BAR_BACKGROUND]]) {
		const surface = theme.getColor(backgroundId);
		for (const [listState, rowState, background] of states) {
			const overlay = background && theme.getColor(background);
			const base = overlay && surface ? overlay.makeOpaque(surface) : overlay || surface;
			const foreground = base?.isOpaque() ? base.ensureConstrast(color.makeOpaque(base), 4.5).toString() : 'inherit';
			css += `.monaco-workbench${part} ${list}${listState} .monaco-list-row${rowState} ${name} { color: ${foreground}; }`;
		}
	}
	return css;
}

function getColorRule(colorClass: string, color: string, editor?: boolean): string {
	return editor
		? `.monaco-workbench .show-file-icons .predefined-file-icon.terminal-tab.${colorClass}::before,` +
		`.monaco-workbench .show-file-icons .file-icon.terminal-tab.${colorClass}::before` +
		`{ color: ${color} !important; }`
		: `.monaco-workbench .${colorClass} .codicon:first-child:not(.codicon-split-horizontal):not(.codicon-trashcan):not(.file-icon)` +
		`{ color: ${color} !important; }`;
}

export function getUriClasses(terminal: ITerminalInstance | IExtensionTerminalProfile | ITerminalProfile, colorScheme: ColorScheme, extensionContributed?: boolean): string[] | undefined {
	const icon = terminal.icon;
	if (!icon) {
		return undefined;
	}
	const iconClasses: string[] = [];
	let uri = undefined;

	if (extensionContributed) {
		if (isString(icon) && (icon.startsWith('$(') || getIconRegistry().getIcon(icon))) {
			return iconClasses;
		} else if (isString(icon)) {
			uri = URI.parse(icon);
		}
	}

	if (URI.isUri(icon)) {
		uri = icon;
	} else if (!ThemeIcon.isThemeIcon(icon) && !isString(icon)) {
		uri = isDark(colorScheme) ? icon.dark : icon.light;
	}
	if (uri instanceof URI) {
		const uriIconKey = hash(uri.path).toString(36);
		const className = `terminal-uri-icon-${uriIconKey}`;
		iconClasses.push(className);
		iconClasses.push(`terminal-uri-icon`);
	}
	return iconClasses;
}

export function getIconId(accessor: ServicesAccessor, terminal: ITerminalInstance | IExtensionTerminalProfile | ITerminalProfile): string {
	if (isString(terminal.icon)) {
		return terminal.icon;
	}
	if (ThemeIcon.isThemeIcon(terminal.icon)) {
		return terminal.icon.id;
	}
	return accessor.get(ITerminalProfileResolverService).getDefaultIcon().id;
}
