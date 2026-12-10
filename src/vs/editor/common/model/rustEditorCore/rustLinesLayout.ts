/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IEditorWhitespace, ILineHeightChangeAccessor, IPartialViewLinesViewportData, IViewWhitespaceViewportData, IWhitespaceChangeAccessor } from '../../viewModel.js';
import { CustomLineHeightData, ICustomLineHeight } from '../../viewLayout/lineHeights.js';
import { ILinesLayout } from '../../viewLayout/linesLayout.js';
import { RustCustomLineHeight, RustEditorCore, RustLinesLayout as RustLayout } from './rustEditorCoreTypes.js';

/**
 * `LinesLayout` computed by the Rust editor core. Its whitespace ids are VS Code's: the layout's letter and
 * a number. Decoration ids map to numbers for as long as the line heights they were given with.
 */
export class RustLinesLayout implements ILinesLayout {

	private readonly _layout: RustLayout;
	private readonly _whitespaceIdPrefix: string;
	private _decorationIds = new Map<string, number>();
	private _customLineHeights: { readonly generation: number; readonly heights: readonly ICustomLineHeight[] } | undefined;

	constructor(core: Required<Pick<RustEditorCore, 'createLinesLayout'>>, lineCount: number, defaultLineHeight: number, paddingTop: number, paddingBottom: number, customLineHeightData: CustomLineHeightData[]) {
		this._layout = core.createLinesLayout(lineCount, defaultLineHeight, paddingTop, paddingBottom, this._customLineHeightsOf(customLineHeightData));
		this._whitespaceIdPrefix = this._layout.whitespaceIdPrefix;
	}

	public dispose(): void {
		this._layout.dispose();
	}

	private _decorationId(id: string): number {
		let result = this._decorationIds.get(id);
		if (result === undefined) {
			result = this._decorationIds.size + 1;
			this._decorationIds.set(id, result);
		}
		return result;
	}

	private _customLineHeightsOf(data: CustomLineHeightData[]): RustCustomLineHeight[] {
		return data.map(d => ({ decorationId: this._decorationId(d.decorationId), startLineNumber: d.startLineNumber, endLineNumber: d.endLineNumber, lineHeight: d.lineHeight }));
	}

	private _whitespaceId(id: number): string {
		return this._whitespaceIdPrefix + id;
	}

	/** The number of a whitespace id of this layout; 0, which matches no whitespace, for any other. */
	private _whitespaceNumber(id: string): number {
		if (!id.startsWith(this._whitespaceIdPrefix)) {
			return 0;
		}
		const number = Number(id.substring(this._whitespaceIdPrefix.length));
		return Number.isInteger(number) && number > 0 && number <= 0xFFFFFFFF ? number : 0;
	}

	public setDefaultLineHeight(lineHeight: number): void {
		this._layout.setDefaultLineHeight(lineHeight);
	}

	public setPadding(paddingTop: number, paddingBottom: number): void {
		this._layout.setPadding(paddingTop, paddingBottom);
	}

	public onFlushed(lineCount: number, customLineHeightData: CustomLineHeightData[]): void {
		// The line heights of the ids known so far are gone.
		this._decorationIds = new Map();
		this._layout.onFlushed(lineCount, this._customLineHeightsOf(customLineHeightData));
	}

	public changeLineHeights(callback: (accessor: ILineHeightChangeAccessor) => void): boolean {
		let hadAChange = false;
		callback({
			insertOrChangeCustomLineHeight: (decorationId, startLineNumber, endLineNumber, lineHeight) => {
				hadAChange = true;
				this._layout.insertOrChangeCustomLineHeight(this._decorationId(decorationId), startLineNumber, endLineNumber, lineHeight);
			},
			removeCustomLineHeight: decorationId => {
				hadAChange = true;
				this._layout.removeCustomLineHeight(this._decorationId(decorationId));
			},
		});
		return hadAChange;
	}

	public changeWhitespace(callback: (accessor: IWhitespaceChangeAccessor) => void): boolean {
		let hadAChange = false;
		try {
			callback({
				insertWhitespace: (afterLineNumber, ordinal, heightInPx, minWidth) => {
					hadAChange = true;
					return this._whitespaceId(this._layout.insertWhitespace(afterLineNumber, ordinal, heightInPx, minWidth));
				},
				changeOneWhitespace: (id, newAfterLineNumber, newHeight) => {
					hadAChange = true;
					this._layout.changeOneWhitespace(this._whitespaceNumber(id), newAfterLineNumber, newHeight);
				},
				removeWhitespace: id => {
					hadAChange = true;
					this._layout.removeWhitespace(this._whitespaceNumber(id));
				},
			});
		} finally {
			this._layout.commitWhitespaceChanges();
		}
		return hadAChange;
	}

	public onLinesDeleted(fromLineNumber: number, toLineNumber: number): void {
		this._layout.onLinesDeleted(fromLineNumber, toLineNumber);
	}

	public onLinesInserted(fromLineNumber: number, toLineNumber: number): void {
		this._layout.onLinesInserted(fromLineNumber, toLineNumber);
	}

	public getLinesTotalHeight(): number {
		return this._layout.getLinesTotalHeight();
	}

	public getWhitespaceAccumulatedHeightBeforeLineNumber(lineNumber: number): number {
		return this._layout.getWhitespaceAccumulatedHeightBeforeLineNumber(lineNumber);
	}

	public getVerticalOffsetForLineNumber(lineNumber: number, includeViewZones = false): number {
		return this._layout.getVerticalOffsetForLineNumber(lineNumber, includeViewZones);
	}

	public getVerticalOffsetAfterLineNumber(lineNumber: number, includeViewZones = false): number {
		return this._layout.getVerticalOffsetAfterLineNumber(lineNumber, includeViewZones);
	}

	public getLineHeightForLineNumber(lineNumber: number): number {
		return this._layout.getLineHeightForLineNumber(lineNumber);
	}

	public getCustomLineHeights(): readonly ICustomLineHeight[] {
		const generation = this._layout.customLineHeightsGeneration;
		if (this._customLineHeights?.generation !== generation) {
			this._customLineHeights = { generation, heights: this._layout.getCustomLineHeights() };
		}
		return this._customLineHeights.heights;
	}

	public getWhitespaceMinWidth(): number {
		return this._layout.getWhitespaceMinWidth();
	}

	public isAfterLines(verticalOffset: number): boolean {
		return this._layout.isAfterLines(verticalOffset);
	}

	public isInTopPadding(verticalOffset: number): boolean {
		return this._layout.isInTopPadding(verticalOffset);
	}

	public isInBottomPadding(verticalOffset: number): boolean {
		return this._layout.isInBottomPadding(verticalOffset);
	}

	public getLineNumberAtOrAfterVerticalOffset(verticalOffset: number): number {
		return this._layout.getLineNumberAtOrAfterVerticalOffset(verticalOffset);
	}

	public getLinesViewportData(verticalOffset1: number, verticalOffset2: number): IPartialViewLinesViewportData {
		return this._layout.getLinesViewportData(verticalOffset1, verticalOffset2);
	}

	public getWhitespaceAtVerticalOffset(verticalOffset: number): IViewWhitespaceViewportData | null {
		const whitespace = this._layout.getWhitespaceAtVerticalOffset(verticalOffset);
		return whitespace && { ...whitespace, id: this._whitespaceId(whitespace.id) };
	}

	public getWhitespaceViewportData(verticalOffset1: number, verticalOffset2: number): IViewWhitespaceViewportData[] {
		return this._layout.getWhitespaceViewportData(verticalOffset1, verticalOffset2).map(whitespace => ({ ...whitespace, id: this._whitespaceId(whitespace.id) }));
	}

	public getWhitespaces(): IEditorWhitespace[] {
		return this._layout.getWhitespaces().map(whitespace => ({ ...whitespace, id: this._whitespaceId(whitespace.id) }));
	}
}
