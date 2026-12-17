/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { ILakeRect, UnwrappedLake, lakePalette } from './unwrappedLake.js';
import { lakeInvitationScene } from './unwrappedLakeScenes.js';

/** How often the pointer can drop a ripple on the invitation, in milliseconds, and how far it has to move. */
const rippleInterval = 140;
const rippleDistance = 14;

/**
 * The invitation to Reflections: the same lake of glyphs the story is drawn on, so the banner, the mirage that floods
 * the window and the story are one material. The banner shows a small moonlit lake; the window shows the lake the
 * year rises out of. The lake animates itself; drawing only lays it out again when its size changes.
 */
export class UnwrappedWater extends Disposable {
	readonly canvas: HTMLCanvasElement;
	private readonly lake: UnwrappedLake;
	private width = 0;
	private height = 0;
	private laidOut = '';
	private lastRipple = { x: -1e4, y: -1e4, at: 0 };

	constructor(theme: IColorTheme, reduced: () => boolean, kind: 'banner' | 'window' = 'banner', calm: readonly ILakeRect[] = []) {
		super();
		this.lake = this._register(new UnwrappedLake(DOM.$('div'), reduced));
		this.canvas = this.lake.canvas;
		this.canvas.classList.add('unwrapped-water');
		if (kind === 'banner') {
			this.lake.setHorizon(0.56);
			this.lake.setFontSizes({ far: 4, main: 5.5, near: 7 });
		}
		this.lake.setPalette(lakePalette(theme));
		this.lake.setCalm(calm);
		this.lake.show(lakeInvitationScene(kind));
	}

	setTheme(theme: IColorTheme): void {
		this.lake.setPalette(lakePalette(theme));
	}

	resize(width: number, height: number): void {
		this.width = width;
		this.height = height;
	}

	setVisible(visible: boolean): void {
		this.lake.setVisible(visible);
	}

	/** Lays the lake out for its current size and lets the pointer ripple the water. */
	draw(time: number, pointer?: { x: number; y: number }): void {
		const width = Math.round(this.width);
		const height = Math.round(this.height);
		if (!width || !height) {
			return;
		}
		const size = `${width}x${height}`;
		if (size !== this.laidOut) {
			this.laidOut = size;
			this.lake.layout(width, height);
			// The canvas follows its container's size, so the lake can be laid out again when that changes.
			this.canvas.style.width = '';
			this.canvas.style.height = '';
		}
		const grid = this.lake.grid;
		if (pointer && grid && time - this.lastRipple.at > rippleInterval && Math.hypot(pointer.x - this.lastRipple.x, pointer.y - this.lastRipple.y) > rippleDistance) {
			this.lastRipple = { x: pointer.x, y: pointer.y, at: time };
			this.lake.ripple(pointer.x, Math.max(pointer.y, grid.horizonY + grid.cellHeight), 0.5);
		}
		this.lake.requestDraw();
	}
}
