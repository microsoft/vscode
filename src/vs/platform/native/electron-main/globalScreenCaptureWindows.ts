/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow } from 'electron';
import { IRectangle } from '../../window/common/window.js';

export interface IScreenWindowRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly title?: string;
}

export function getOwnElectronWindowRects(excludeWindows: ReadonlySet<BrowserWindow>): IScreenWindowRect[] {
	const result: IScreenWindowRect[] = [];
	for (const w of BrowserWindow.getAllWindows()) {
		if (excludeWindows.has(w) || w.isDestroyed() || !w.isVisible() || w.isMinimized()) {
			continue;
		}
		const b = w.getBounds();
		if (b.width >= 24 && b.height >= 24) {
			result.push({ x: b.x, y: b.y, width: b.width, height: b.height, title: w.getTitle() });
		}
	}
	return result;
}

export function clipWindowRectsToDisplay(windows: readonly IScreenWindowRect[], displayBounds: IRectangle): IScreenWindowRect[] {
	const result: IScreenWindowRect[] = [];
	const dw = displayBounds.width;
	const dh = displayBounds.height;
	for (const w of windows) {
		const left = Math.max(0, w.x - displayBounds.x);
		const top = Math.max(0, w.y - displayBounds.y);
		const right = Math.min(dw, w.x + w.width - displayBounds.x);
		const bottom = Math.min(dh, w.y + w.height - displayBounds.y);
		if (right - left >= 24 && bottom - top >= 24) {
			result.push({ x: left, y: top, width: right - left, height: bottom - top, title: w.title });
		}
	}
	return result;
}
