/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IPartsSplash, IPartsSplashPartBounds } from '../../../platform/theme/common/themeService.js';

export function getPartsSplashPartRadius(layoutInfo: NonNullable<IPartsSplash['layoutInfo']>, bounds: IPartsSplashPartBounds | undefined): number {
	return layoutInfo.modernUICompact === true ? 0 : bounds?.cornerRadius ?? 8;
}

export function getPartsSplashLayoutMetrics(layoutInfo: NonNullable<IPartsSplash['layoutInfo']>) {
	const compact = layoutInfo.modernUICompact === true;
	return {
		floatingMargin: compact ? 0 : layoutInfo.panelSpacing ?? 4,
		floatingOuterMargin: compact ? 0 : 4,
		floatingBorderWidth: 1,
		floatingBorderRadius: compact ? 0 : 8,
	};
}

export function getPartsSplashFallbackColumns(layoutInfo: Pick<NonNullable<IPartsSplash['layoutInfo']>, 'sideBarSide' | 'auxiliaryBarSide' | 'activityBarWidth' | 'sideBarWidth' | 'auxiliaryBarWidth'>) {
	const primarySide = layoutInfo.sideBarSide === 'left' ? 'left' : 'right';
	const auxiliarySide = layoutInfo.auxiliaryBarSide ?? (primarySide === 'left' ? 'right' : 'left');
	const widths = {
		activityBar: layoutInfo.activityBarWidth,
		sideBar: layoutInfo.sideBarWidth,
		auxiliaryBar: layoutInfo.auxiliaryBarWidth,
	};
	const left: (keyof typeof widths)[] = [];
	const right: (keyof typeof widths)[] = [];
	(primarySide === 'left' ? left : right).push('activityBar', 'sideBar');
	(auxiliarySide === 'left' ? left : right).push('auxiliaryBar');

	const occupiedWidth = (parts: (keyof typeof widths)[]) => parts.reduce((width, part) => width + widths[part], 0);
	const isVisible = (part: keyof typeof widths) => widths[part] > 0;
	return {
		auxiliarySide,
		auxiliaryOffset: primarySide === auxiliarySide ? widths.activityBar + widths.sideBar : 0,
		editorOffsets: { left: occupiedWidth(left), right: occupiedWidth(right) },
		order: [...left.filter(isVisible), 'editor', ...right.filter(isVisible).reverse()] as const,
	};
}

export function getPartsSplashColors(splash: IPartsSplash, hasFocus: boolean, hasWorkspace: boolean) {
	const { colorInfo } = splash;
	const titleBarBackground = (hasFocus ? colorInfo.titleBarBackground : colorInfo.titleBarInactiveBackground ?? colorInfo.titleBarBackground) ?? colorInfo.background;
	const modernUIShellBackground = hasFocus ? colorInfo.modernUIShellBackground : colorInfo.modernUIInactiveShellBackground ?? colorInfo.modernUIShellBackground;
	const statusBarBackground = hasWorkspace
		? hasFocus ? colorInfo.statusBarBackground : colorInfo.statusBarInactiveBackground ?? colorInfo.statusBarBackground
		: colorInfo.statusBarNoFolderBackground;

	return {
		background: splash.layoutInfo?.modernUI === true ? modernUIShellBackground ?? titleBarBackground : colorInfo.editorBackground,
		titleBarBackground,
		statusBarBackground,
	};
}
