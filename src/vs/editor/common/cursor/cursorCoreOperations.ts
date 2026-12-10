/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IPosition, Position } from '../core/position.js';
import type { Range } from '../core/range.js';
import type { Selection } from '../core/selection.js';
import type { CursorConfiguration, CursorState, EditOperationType, IColumnSelectData, PartialCursorState } from '../cursorCommon.js';
import type { ICommand } from '../editorCommon.js';
import type { TextDirection } from '../model.js';
import type { IColumnSelectResult } from './cursorColumnSelection.js';
import type { CursorMove } from './cursorMoveCommands.js';
import type { DeleteWordContext, WordNavigationType } from './cursorWordOperations.js';

/**
 * What the cursor operations of a view model read of it besides its lines.
 */
export interface IViewCursorHost {
	readonly cursorConfig: CursorConfiguration;
	getTextDirection(viewLineNumber: number): TextDirection;
	getHiddenAreas(): Range[];
	getCompletelyVisibleViewRange(): Range;
}

/**
 * `CursorMoveCommands` and `ColumnSelection` computed by the editor core over the view lines it keeps, instead of
 * reading them line by line. Each method is the static method of the same name, on the view model these operations
 * belong to; it answers `undefined` for input the core does not take (such as fractional numbers), which the static
 * method then handles itself.
 */
export interface IViewCursorOperations {
	addCursorDown(cursors: CursorState[], useLogicalLine: boolean): PartialCursorState[] | undefined;
	addCursorUp(cursors: CursorState[], useLogicalLine: boolean): PartialCursorState[] | undefined;
	moveToBeginningOfLine(cursors: CursorState[], inSelectionMode: boolean): PartialCursorState[] | undefined;
	moveToEndOfLine(cursors: CursorState[], inSelectionMode: boolean, sticky: boolean): PartialCursorState[] | undefined;
	expandLineSelection(cursors: CursorState[]): PartialCursorState[] | undefined;
	moveToBeginningOfBuffer(cursors: CursorState[], inSelectionMode: boolean): PartialCursorState[] | undefined;
	moveToEndOfBuffer(cursors: CursorState[], inSelectionMode: boolean): PartialCursorState[] | undefined;
	selectAll(cursor: CursorState): PartialCursorState | undefined;
	line(cursor: CursorState, inSelectionMode: boolean, position: IPosition, viewPosition: IPosition | undefined): PartialCursorState | undefined;
	word(cursor: CursorState, inSelectionMode: boolean, position: IPosition): PartialCursorState | undefined;
	cancelSelection(cursor: CursorState): PartialCursorState | undefined;
	moveTo(cursor: CursorState, inSelectionMode: boolean, position: IPosition, viewPosition: IPosition | undefined): PartialCursorState | undefined;
	simpleMove(cursors: CursorState[], direction: CursorMove.SimpleMoveDirection, inSelectionMode: boolean, value: number, unit: CursorMove.Unit): PartialCursorState[] | null | undefined;
	viewportMove(cursors: CursorState[], direction: CursorMove.ViewportDirection, inSelectionMode: boolean, value: number): PartialCursorState[] | null | undefined;
	findPositionInViewportIfOutside(cursor: CursorState, visibleViewRange: Range, inSelectionMode: boolean): PartialCursorState | undefined;
	columnSelect(config: CursorConfiguration, fromLineNumber: number, fromVisibleColumn: number, toLineNumber: number, toVisibleColumn: number): IColumnSelectResult | undefined;
	columnSelectLeft(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData): IColumnSelectResult | undefined;
	columnSelectRight(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData): IColumnSelectResult | undefined;
	columnSelectUp(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData, isPaged: boolean): IColumnSelectResult | undefined;
	columnSelectDown(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData, isPaged: boolean): IColumnSelectResult | undefined;
}

/**
 * `WordOperations`, `WordPartOperations` and `DeleteOperations` computed by the editor core over the text it keeps,
 * instead of reading it line by line. Each method is the static method of the same name, on the text model these
 * operations belong to; it answers `undefined` for input the core does not take (such as `Intl.Segmenter` word
 * segmentation), which the static method then handles itself.
 */
export interface ITextCursorOperations {
	moveWordLeft(wordSeparators: WordSeparatorsInput, position: Position, wordNavigationType: WordNavigationType, hasMulticursor: boolean): Position | undefined;
	moveWordRight(wordSeparators: WordSeparatorsInput, position: Position, wordNavigationType: WordNavigationType): Position | undefined;
	moveWordPartLeft(wordSeparators: WordSeparatorsInput, position: Position, hasMulticursor: boolean): Position | undefined;
	moveWordPartRight(wordSeparators: WordSeparatorsInput, position: Position): Position | undefined;
	/** `null` when there is nothing to delete, as `deleteWordLeft` answers. */
	deleteWordLeft(ctx: DeleteWordContext, wordNavigationType: WordNavigationType): Range | null | undefined;
	deleteWordRight(ctx: DeleteWordContext, wordNavigationType: WordNavigationType): Range | null | undefined;
	deleteWordPartLeft(ctx: DeleteWordContext): Range | undefined;
	deleteWordPartRight(ctx: DeleteWordContext): Range | undefined;
	deleteInsideWord(wordSeparators: WordSeparatorsInput, selection: Selection, onlyWord: boolean): Range | undefined;
	deleteLeft(prevEditOperationType: EditOperationType, config: CursorConfiguration, selections: Selection[], autoClosedCharacters: Range[]): [boolean, Array<ICommand | null>] | undefined;
	deleteRight(prevEditOperationType: EditOperationType, config: CursorConfiguration, selections: Selection[]): [boolean, Array<ICommand | null>] | undefined;
}

/** What the core's word operations read of a `WordCharacterClassifier`. */
export interface WordSeparatorsInput {
	readonly wordSeparators: string;
	readonly intlSegmenterLocales: readonly string[];
}

/** Whether a number can cross to the core's cursor operations: an integer they can add to without overflow. */
export function isCursorCoreNumber(value: number): boolean {
	return Number.isInteger(value) && Math.abs(value) <= 2 ** 30;
}
