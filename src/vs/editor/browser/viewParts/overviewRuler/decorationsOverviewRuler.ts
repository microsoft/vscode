/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { FastDomNode, createFastDomNode } from '../../../../base/browser/fastDomNode.js';
import { Color } from '../../../../base/common/color.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ViewPart } from '../../view/viewPart.js';
import { Position } from '../../../common/core/position.js';
import { IEditorConfiguration } from '../../../common/config/editorConfiguration.js';
import { TokenizationRegistry } from '../../../common/languages.js';
import { editorCursorForeground, editorOverviewRulerBorder, editorOverviewRulerBackground, editorMultiCursorSecondaryForeground, editorMultiCursorPrimaryForeground } from '../../../common/core/editorColorRegistry.js';
import { RenderingContext, RestrictedRenderingContext } from '../../view/renderingContext.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { EditorTheme } from '../../../common/editorTheme.js';
import * as viewEvents from '../../../common/viewEvents.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { OverviewRulerDecorationsGroup } from '../../../common/viewModel.js';
import { equals } from '../../../../base/common/arrays.js';
import type { Event } from '../../../../base/common/event.js';

/** One overview ruler frame for an {@link IOverviewRulerPainter}. Lengths are canvas pixels. */
export interface IOverviewRulerPainterFrame {
	/** Canvas backing-store size. */
	readonly width: number;
	readonly height: number;
	readonly lanes: number;
	readonly pixelRatio: number;
	readonly background: Color | null;
	/** CSS color of the border, or `null` for none. */
	readonly border: string | null;
	readonly hideCursor: boolean;
	/** The editor's scroll height in CSS pixels. */
	readonly scrollHeight: number;
	/** Decoration groups in paint order. */
	readonly decorations: readonly OverviewRulerDecorationsGroup[];
	/** Whether {@link decorations} changed since the last frame. */
	readonly decorationsChanged: boolean;
	/** Cursor marks sorted by position; a `null` color paints none. */
	readonly cursors: readonly { readonly position: Position; readonly color: string | null }[];
}

/**
 * Paints the overview ruler into a canvas the ruler mounts in place of its 2D
 * canvas (`editorView` GPU acceleration).
 */
export interface IOverviewRulerPainter {
	/** Fires when {@link canPaint} may have changed. */
	readonly onDidChangeCanPaint: Event<void>;
	readonly canPaint: boolean;
	/**
	 * Paint `frame` into `canvas`. Returns `false` when it cannot this frame;
	 * the ruler then paints with its 2D canvas.
	 */
	paint(canvas: HTMLCanvasElement, frame: IOverviewRulerPainterFrame): boolean;
	/** Stop painting into `canvas`. */
	release(canvas: HTMLCanvasElement): void;
}

class Settings {

	public readonly lineHeight: number;
	public readonly pixelRatio: number;
	public readonly overviewRulerLanes: number;

	public readonly renderBorder: boolean;
	public readonly borderColor: string | null;

	public readonly hideCursor: boolean;
	public readonly cursorColorSingle: string | null;
	public readonly cursorColorPrimary: string | null;
	public readonly cursorColorSecondary: string | null;

	public readonly themeType: 'light' | 'dark' | 'hcLight' | 'hcDark';
	public readonly backgroundColor: Color | null;

	public readonly top: number;
	public readonly right: number;
	public readonly domWidth: number;
	public readonly domHeight: number;
	public readonly canvasWidth: number;
	public readonly canvasHeight: number;

	public readonly x: number[];
	public readonly w: number[];

	constructor(config: IEditorConfiguration, theme: EditorTheme) {
		const options = config.options;
		this.lineHeight = options.get(EditorOption.lineHeight);
		this.pixelRatio = options.get(EditorOption.pixelRatio);
		this.overviewRulerLanes = options.get(EditorOption.overviewRulerLanes);

		this.renderBorder = options.get(EditorOption.overviewRulerBorder);
		const borderColor = theme.getColor(editorOverviewRulerBorder);
		this.borderColor = borderColor ? borderColor.toString() : null;

		this.hideCursor = options.get(EditorOption.hideCursorInOverviewRuler);
		const cursorColorSingle = theme.getColor(editorCursorForeground);
		this.cursorColorSingle = cursorColorSingle ? cursorColorSingle.transparent(0.7).toString() : null;
		const cursorColorPrimary = theme.getColor(editorMultiCursorPrimaryForeground);
		this.cursorColorPrimary = cursorColorPrimary ? cursorColorPrimary.transparent(0.7).toString() : null;
		const cursorColorSecondary = theme.getColor(editorMultiCursorSecondaryForeground);
		this.cursorColorSecondary = cursorColorSecondary ? cursorColorSecondary.transparent(0.7).toString() : null;

		this.themeType = theme.type;

		const minimapOpts = options.get(EditorOption.minimap);
		const minimapEnabled = minimapOpts.enabled;
		const minimapSide = minimapOpts.side;
		const themeColor = theme.getColor(editorOverviewRulerBackground);
		const defaultBackground = TokenizationRegistry.getDefaultBackground();

		if (themeColor) {
			this.backgroundColor = themeColor;
		} else if (minimapEnabled && minimapSide === 'right') {
			this.backgroundColor = defaultBackground;
		} else {
			this.backgroundColor = null;
		}

		const layoutInfo = options.get(EditorOption.layoutInfo);
		const position = layoutInfo.overviewRuler;
		this.top = position.top;
		this.right = position.right;
		this.domWidth = position.width;
		this.domHeight = position.height;
		if (this.overviewRulerLanes === 0) {
			// overview ruler is off
			this.canvasWidth = 0;
			this.canvasHeight = 0;
		} else {
			this.canvasWidth = (this.domWidth * this.pixelRatio) | 0;
			this.canvasHeight = (this.domHeight * this.pixelRatio) | 0;
		}

		const [x, w] = this._initLanes(1, this.canvasWidth, this.overviewRulerLanes);
		this.x = x;
		this.w = w;
	}

	private _initLanes(canvasLeftOffset: number, canvasWidth: number, laneCount: number): [number[], number[]] {
		const remainingWidth = canvasWidth - canvasLeftOffset;

		if (laneCount >= 3) {
			const leftWidth = Math.floor(remainingWidth / 3);
			const rightWidth = Math.floor(remainingWidth / 3);
			const centerWidth = remainingWidth - leftWidth - rightWidth;
			const leftOffset = canvasLeftOffset;
			const centerOffset = leftOffset + leftWidth;
			const rightOffset = leftOffset + leftWidth + centerWidth;

			return [
				[
					0,
					leftOffset, // Left
					centerOffset, // Center
					leftOffset, // Left | Center
					rightOffset, // Right
					leftOffset, // Left | Right
					centerOffset, // Center | Right
					leftOffset, // Left | Center | Right
				], [
					0,
					leftWidth, // Left
					centerWidth, // Center
					leftWidth + centerWidth, // Left | Center
					rightWidth, // Right
					leftWidth + centerWidth + rightWidth, // Left | Right
					centerWidth + rightWidth, // Center | Right
					leftWidth + centerWidth + rightWidth, // Left | Center | Right
				]
			];
		} else if (laneCount === 2) {
			const leftWidth = Math.floor(remainingWidth / 2);
			const rightWidth = remainingWidth - leftWidth;
			const leftOffset = canvasLeftOffset;
			const rightOffset = leftOffset + leftWidth;

			return [
				[
					0,
					leftOffset, // Left
					leftOffset, // Center
					leftOffset, // Left | Center
					rightOffset, // Right
					leftOffset, // Left | Right
					leftOffset, // Center | Right
					leftOffset, // Left | Center | Right
				], [
					0,
					leftWidth, // Left
					leftWidth, // Center
					leftWidth, // Left | Center
					rightWidth, // Right
					leftWidth + rightWidth, // Left | Right
					leftWidth + rightWidth, // Center | Right
					leftWidth + rightWidth, // Left | Center | Right
				]
			];
		} else {
			const offset = canvasLeftOffset;
			const width = remainingWidth;

			return [
				[
					0,
					offset, // Left
					offset, // Center
					offset, // Left | Center
					offset, // Right
					offset, // Left | Right
					offset, // Center | Right
					offset, // Left | Center | Right
				], [
					0,
					width, // Left
					width, // Center
					width, // Left | Center
					width, // Right
					width, // Left | Right
					width, // Center | Right
					width, // Left | Center | Right
				]
			];
		}
	}

	public equals(other: Settings): boolean {
		return (
			this.lineHeight === other.lineHeight
			&& this.pixelRatio === other.pixelRatio
			&& this.overviewRulerLanes === other.overviewRulerLanes
			&& this.renderBorder === other.renderBorder
			&& this.borderColor === other.borderColor
			&& this.hideCursor === other.hideCursor
			&& this.cursorColorSingle === other.cursorColorSingle
			&& this.cursorColorPrimary === other.cursorColorPrimary
			&& this.cursorColorSecondary === other.cursorColorSecondary
			&& this.themeType === other.themeType
			&& Color.equals(this.backgroundColor, other.backgroundColor)
			&& this.top === other.top
			&& this.right === other.right
			&& this.domWidth === other.domWidth
			&& this.domHeight === other.domHeight
			&& this.canvasWidth === other.canvasWidth
			&& this.canvasHeight === other.canvasHeight
		);
	}
}

const enum Constants {
	MIN_DECORATION_HEIGHT = 6
}

const enum OverviewRulerLane {
	Left = 1,
	Center = 2,
	Right = 4,
	Full = 7
}

type Cursor = {
	position: Position;
	color: string | null;
};

const enum RenderReason {
	Cursor,
	Decorations,
	Full
}

export class DecorationsOverviewRuler extends ViewPart {

	private _renderReason: RenderReason = RenderReason.Full;

	private readonly _tokensColorTrackerListener: IDisposable;
	private readonly _domNode: FastDomNode<HTMLCanvasElement>;
	private _settings!: Settings;
	private _cursorPositions: Cursor[];

	private _renderedDecorations: OverviewRulerDecorationsGroup[] = [];
	private _renderedCursorPositions: Cursor[] = [];

	private readonly _painter: IOverviewRulerPainter | undefined;
	/** Where {@link _painter} paints, beside `_domNode`. */
	private readonly _painterCanvas: FastDomNode<HTMLCanvasElement> | null = null;
	/** Whether {@link _painter} paints the ruler. */
	private _paintsWithPainter = false;

	constructor(context: ViewContext, painter?: IOverviewRulerPainter) {
		super(context);

		this._domNode = createFastDomNode(document.createElement('canvas'));
		this._domNode.setClassName('decorationsOverviewRuler');
		this._domNode.setPosition('absolute');
		this._domNode.setLayerHinting(true);
		// Not 'strict': with paint containment, Chromium rounds the layer down at fractional zoom,
		// leaving the last device pixel column unpainted, and the editor text shows through it (#213309)
		this._domNode.setContain('size');
		this._domNode.setAttribute('aria-hidden', 'true');

		this._painter = painter;
		if (painter) {
			// The same class, so rules that style or hide the ruler apply to both canvases.
			this._painterCanvas = createFastDomNode(document.createElement('canvas'));
			this._painterCanvas.setClassName('decorationsOverviewRuler');
			this._painterCanvas.setPosition('absolute');
			this._painterCanvas.setLayerHinting(true);
			this._painterCanvas.setContain('size');
			this._painterCanvas.setAttribute('aria-hidden', 'true');
			this._painterCanvas.setDisplay('none');
			this._register(painter.onDidChangeCanPaint(() => {
				// Repaint everything with whichever paints next.
				this._renderedDecorations = [];
				this.forceShouldRender();
			}));
		}

		this._updateSettings(false);

		this._tokensColorTrackerListener = TokenizationRegistry.onDidChange((e) => {
			if (e.changedColorMap) {
				this._updateSettings(true);
			}
		});

		this._cursorPositions = [{ position: new Position(1, 1), color: this._settings.cursorColorSingle }];
	}

	public override dispose(): void {
		super.dispose();
		this._tokensColorTrackerListener.dispose();
	}

	private _updateSettings(renderNow: boolean): boolean {
		const newSettings = new Settings(this._context.configuration, this._context.theme);
		if (this._settings && this._settings.equals(newSettings)) {
			// nothing to do
			return false;
		}

		this._settings = newSettings;

		this._domNode.setTop(this._settings.top);
		this._domNode.setRight(this._settings.right);
		this._domNode.setWidth(this._settings.domWidth);
		this._domNode.setHeight(this._settings.domHeight);
		this._domNode.domNode.width = this._settings.canvasWidth;
		this._domNode.domNode.height = this._settings.canvasHeight;
		// The painter sizes its canvas's backing store when it paints.
		this._painterCanvas?.setTop(this._settings.top);
		this._painterCanvas?.setRight(this._settings.right);
		this._painterCanvas?.setWidth(this._settings.domWidth);
		this._painterCanvas?.setHeight(this._settings.domHeight);

		if (renderNow) {
			this._render(RenderReason.Full);
		}

		return true;
	}

	// ---- begin view event handlers

	private _requestRender(reason: RenderReason): true {
		// A cursor event must not mask an earlier invalidation in the same frame.
		this._renderReason = Math.max(this._renderReason, reason);
		return true;
	}

	public override forceShouldRender(): void {
		this._renderReason = RenderReason.Full;
		super.forceShouldRender();
	}

	public override onConfigurationChanged(e: viewEvents.ViewConfigurationChangedEvent): boolean {
		if (this._updateSettings(false)) {
			return this._requestRender(RenderReason.Full);
		}
		return e.hasChanged(EditorOption.effectiveAllowVariableFonts) && this._requestRender(RenderReason.Decorations);
	}
	public override onCursorStateChanged(e: viewEvents.ViewCursorStateChangedEvent): boolean {
		this._cursorPositions = [];
		for (let i = 0, len = e.selections.length; i < len; i++) {
			let color = this._settings.cursorColorSingle;
			if (len > 1) {
				color = i === 0 ? this._settings.cursorColorPrimary : this._settings.cursorColorSecondary;
			}
			this._cursorPositions.push({ position: e.selections[i].getPosition(), color });
		}
		this._cursorPositions.sort((a, b) => Position.compare(a.position, b.position));
		return this._requestRender(RenderReason.Cursor);
	}
	public override onDecorationsChanged(e: viewEvents.ViewDecorationsChangedEvent): boolean {
		if (e.affectsOverviewRuler) {
			return this._requestRender(RenderReason.Decorations);
		}
		return false;
	}
	public override onFlushed(e: viewEvents.ViewFlushedEvent): boolean {
		return this._requestRender(RenderReason.Full);
	}
	public override onLinesChanged(e: viewEvents.ViewLinesChangedEvent): boolean {
		// Injected text can move a marker across a wrap boundary without changing the line count.
		return this._context.configuration.options.get(EditorOption.wrappingInfo).wrappingColumn !== -1 && this._requestRender(RenderReason.Decorations);
	}
	public override onScrollChanged(e: viewEvents.ViewScrollChangedEvent): boolean {
		return e.scrollHeightChanged && this._requestRender(RenderReason.Full);
	}
	public override onZonesChanged(e: viewEvents.ViewZonesChangedEvent): boolean {
		return this._requestRender(RenderReason.Full);
	}
	public override onThemeChanged(e: viewEvents.ViewThemeChangedEvent): boolean {
		return this._requestRender(this._updateSettings(false) ? RenderReason.Full : RenderReason.Decorations);
	}

	// ---- end view event handlers

	public getDomNode(): HTMLElement {
		return this._domNode.domNode;
	}

	/** The canvas the painter paints into; mount it right after {@link getDomNode}. */
	public getPainterDomNode(): HTMLElement | undefined {
		return this._painterCanvas?.domNode;
	}

	public prepareRender(ctx: RenderingContext): void {
		// Nothing to read
	}

	public render(editorCtx: RestrictedRenderingContext): void {
		this._render(this._renderReason);
		this._renderReason = RenderReason.Cursor;
	}

	/** Paint with {@link _painter}. Returns `false` when the 2D canvas must paint this frame. */
	private _renderWithPainter(decorations: readonly OverviewRulerDecorationsGroup[], decorationsChanged: boolean): boolean {
		const painter = this._painter;
		const canvas = this._painterCanvas;
		const settings = this._settings;
		if (!painter?.canPaint || !canvas || settings.canvasWidth === 0 || settings.canvasHeight === 0) {
			this._setPaintsWithPainter(false);
			return false;
		}
		const wasPainting = this._paintsWithPainter;
		this._setPaintsWithPainter(true);
		const painted = painter.paint(canvas.domNode, {
			width: settings.canvasWidth,
			height: settings.canvasHeight,
			lanes: settings.overviewRulerLanes,
			pixelRatio: settings.pixelRatio,
			background: settings.backgroundColor,
			border: settings.renderBorder ? settings.borderColor : null,
			hideCursor: settings.hideCursor,
			scrollHeight: this._context.viewLayout.getScrollHeight(),
			decorations,
			decorationsChanged: decorationsChanged || !wasPainting,
			cursors: this._cursorPositions,
		});
		if (!painted) {
			this._setPaintsWithPainter(false);
		}
		return painted;
	}

	private _setPaintsWithPainter(paints: boolean): void {
		if (this._paintsWithPainter === paints) {
			return;
		}
		this._paintsWithPainter = paints;
		this._domNode.setDisplay(paints ? 'none' : 'block');
		this._painterCanvas?.setDisplay(paints ? 'block' : 'none');
		if (!paints && this._painterCanvas) {
			this._painter?.release(this._painterCanvas.domNode);
		}
	}

	private _render(reason: RenderReason): void {
		const backgroundColor = this._settings.backgroundColor;
		if (this._settings.overviewRulerLanes === 0) {
			// overview ruler is off
			this._setPaintsWithPainter(false);
			this._domNode.setBackgroundColor(backgroundColor ? Color.Format.CSS.formatHexA(backgroundColor) : '');
			this._domNode.setDisplay('none');
			return;
		}

		let decorations = this._renderedDecorations;
		let decorationsChanged = false;
		if (reason !== RenderReason.Cursor) {
			decorations = this._context.viewModel.getAllOverviewRulerDecorations(this._context.theme);
			decorations.sort(OverviewRulerDecorationsGroup.compareByRenderingProps);
			decorationsChanged = !OverviewRulerDecorationsGroup.equalsArr(this._renderedDecorations, decorations);
		}
		if (reason !== RenderReason.Full && !decorationsChanged && equals(this._renderedCursorPositions, this._cursorPositions, (a, b) => a.position.lineNumber === b.position.lineNumber && a.color === b.color)) {
			// both decorations and cursor positions are unchanged, nothing to do
			return;
		}
		this._renderedDecorations = decorations;
		this._renderedCursorPositions = this._cursorPositions;

		if (this._renderWithPainter(decorations, decorationsChanged)) {
			return;
		}

		this._domNode.setDisplay('block');
		const canvasWidth = this._settings.canvasWidth;
		const canvasHeight = this._settings.canvasHeight;
		const lineHeight = this._settings.lineHeight;
		const viewLayout = this._context.viewLayout;
		const outerHeight = this._context.viewLayout.getScrollHeight();
		const heightRatio = canvasHeight / outerHeight;

		const minDecorationHeight = (Constants.MIN_DECORATION_HEIGHT * this._settings.pixelRatio) | 0;
		const halfMinDecorationHeight = (minDecorationHeight / 2) | 0;

		const canvasCtx = this._domNode.domNode.getContext('2d')!;
		if (backgroundColor) {
			if (backgroundColor.isOpaque()) {
				// We have a background color which is opaque, we can just paint the entire surface with it
				canvasCtx.fillStyle = Color.Format.CSS.formatHexA(backgroundColor);
				canvasCtx.fillRect(0, 0, canvasWidth, canvasHeight);
			} else {
				// We have a background color which is transparent, we need to first clear the surface and
				// then fill it
				canvasCtx.clearRect(0, 0, canvasWidth, canvasHeight);
				canvasCtx.fillStyle = Color.Format.CSS.formatHexA(backgroundColor);
				canvasCtx.fillRect(0, 0, canvasWidth, canvasHeight);
			}
		} else {
			// We don't have a background color
			canvasCtx.clearRect(0, 0, canvasWidth, canvasHeight);
		}

		const x = this._settings.x;
		const w = this._settings.w;



		for (const decorationGroup of decorations) {
			const color = decorationGroup.color;
			const decorationGroupData = decorationGroup.data;

			canvasCtx.fillStyle = color;

			let prevLane = 0;
			let prevY1 = 0;
			let prevY2 = 0;
			for (let i = 0, len = decorationGroupData.length / 3; i < len; i++) {
				const lane = decorationGroupData[3 * i];
				const startLineNumber = decorationGroupData[3 * i + 1];
				const endLineNumber = decorationGroupData[3 * i + 2];

				let y1 = (viewLayout.getVerticalOffsetForLineNumber(startLineNumber) * heightRatio) | 0;
				let y2 = ((viewLayout.getVerticalOffsetForLineNumber(endLineNumber) + lineHeight) * heightRatio) | 0;
				const height = y2 - y1;
				if (height < minDecorationHeight) {
					let yCenter = ((y1 + y2) / 2) | 0;
					if (yCenter < halfMinDecorationHeight) {
						yCenter = halfMinDecorationHeight;
					} else if (yCenter + halfMinDecorationHeight > canvasHeight) {
						yCenter = canvasHeight - halfMinDecorationHeight;
					}
					y1 = yCenter - halfMinDecorationHeight;
					y2 = yCenter + halfMinDecorationHeight;
				}

				if (y1 > prevY2 + 1 || lane !== prevLane) {
					// flush prev
					if (i !== 0) {
						canvasCtx.fillRect(x[prevLane], prevY1, w[prevLane], prevY2 - prevY1);
					}
					prevLane = lane;
					prevY1 = y1;
					prevY2 = y2;
				} else {
					// merge into prev
					if (y2 > prevY2) {
						prevY2 = y2;
					}
				}
			}
			canvasCtx.fillRect(x[prevLane], prevY1, w[prevLane], prevY2 - prevY1);
		}

		// Draw cursors
		if (!this._settings.hideCursor) {
			const cursorHeight = (2 * this._settings.pixelRatio) | 0;
			const halfCursorHeight = (cursorHeight / 2) | 0;
			const cursorX = this._settings.x[OverviewRulerLane.Full];
			const cursorW = this._settings.w[OverviewRulerLane.Full];

			let prevY1 = -100;
			let prevY2 = -100;
			let prevColor: string | null = null;
			for (let i = 0, len = this._cursorPositions.length; i < len; i++) {
				const color = this._cursorPositions[i].color;
				if (!color) {
					continue;
				}
				const cursor = this._cursorPositions[i].position;

				let yCenter = (viewLayout.getVerticalOffsetForLineNumber(cursor.lineNumber) * heightRatio) | 0;
				if (yCenter < halfCursorHeight) {
					yCenter = halfCursorHeight;
				} else if (yCenter + halfCursorHeight > canvasHeight) {
					yCenter = canvasHeight - halfCursorHeight;
				}
				const y1 = yCenter - halfCursorHeight;
				const y2 = y1 + cursorHeight;

				if (y1 > prevY2 + 1 || color !== prevColor) {
					// flush prev
					if (i !== 0 && prevColor) {
						canvasCtx.fillRect(cursorX, prevY1, cursorW, prevY2 - prevY1);
					}
					prevY1 = y1;
					prevY2 = y2;
				} else {
					// merge into prev
					if (y2 > prevY2) {
						prevY2 = y2;
					}
				}
				prevColor = color;
				canvasCtx.fillStyle = color;
			}
			if (prevColor) {
				canvasCtx.fillRect(cursorX, prevY1, cursorW, prevY2 - prevY1);
			}
		}

		if (this._settings.renderBorder && this._settings.borderColor && this._settings.overviewRulerLanes > 0) {
			canvasCtx.beginPath();
			canvasCtx.lineWidth = 1;
			canvasCtx.strokeStyle = this._settings.borderColor;
			canvasCtx.moveTo(0, 0);
			canvasCtx.lineTo(0, canvasHeight);
			canvasCtx.moveTo(1, 0);
			canvasCtx.lineTo(canvasWidth, 0);
			canvasCtx.stroke();
		}
	}
}
