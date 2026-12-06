/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ReplaceCommand } from '../../commands/replaceCommand.js';
import { IPosition, Position } from '../../core/position.js';
import { Range } from '../../core/range.js';
import { Selection } from '../../core/selection.js';
import { IColumnSelectResult } from '../../cursor/cursorColumnSelection.js';
import { isCursorCoreNumber, ITextCursorOperations, IViewCursorHost, IViewCursorOperations, WordSeparatorsInput } from '../../cursor/cursorCoreOperations.js';
import { CursorMove } from '../../cursor/cursorMoveCommands.js';
import { DeleteWordContext, WordNavigationType } from '../../cursor/cursorWordOperations.js';
import { CursorConfiguration, CursorState, EditOperationType, IColumnSelectData, PartialCursorState, SingleCursorState } from '../../cursorCommon.js';
import { ICommand } from '../../editorCommon.js';
import { AutoClosingPairs } from '../../languages/languageConfiguration.js';
import { RustColumnSelectCommand, RustCursorConfig, RustCursorConfigInput, RustCursorMoveCommand, RustCursorViewHost, RustCursorWordOperation, RustEditorCore, RustInjectedText, RustTextBuffer, RustViewModelLines } from './rustEditorCoreTypes.js';

export type RustCursorCore = Required<Pick<RustEditorCore, 'createCursorConfig'>>;

const SINGLE_STATE = 9;
const PARTIAL_STATE = 1 + 2 * SINGLE_STATE;

const autoClosingStrategies = ['always', 'languageDefined', 'beforeWhitespace', 'never'];
const autoClosingEditStrategies = ['always', 'auto', 'never'];

const flattenedPairs = new WeakMap<AutoClosingPairs, [string, string][]>();

/**
 * A language's auto-closing pairs as `[open, close]` pairs: for each last character of an opening, its pairs in
 * configuration order, which is what the operations look up.
 */
function flattenAutoClosingPairs(pairs: AutoClosingPairs): [string, string][] {
	let result = flattenedPairs.get(pairs);
	if (!result) {
		result = [];
		for (const candidates of pairs.autoClosingPairsOpenByEnd.values()) {
			for (const pair of candidates) {
				result.push([pair.open, pair.close]);
			}
		}
		flattenedPairs.set(pairs, result);
	}
	return result;
}

function toConfigInput(config: CursorConfiguration): RustCursorConfigInput {
	return {
		tabSize: config.tabSize,
		indentSize: config.indentSize,
		stickyTabStops: config.stickyTabStops,
		pageSize: config.pageSize,
		useTabStops: config.useTabStops,
		trimWhitespaceOnDelete: config.trimWhitespaceOnDelete,
		wordSeparators: config.wordSeparators,
		emptySelectionClipboard: config.emptySelectionClipboard,
		multiCursorMergeOverlapping: config.multiCursorMergeOverlapping,
		autoClosingBrackets: config.autoClosingBrackets,
		autoClosingQuotes: config.autoClosingQuotes,
		autoClosingDelete: config.autoClosingDelete,
		autoClosingPairs: flattenAutoClosingPairs(config.autoClosingPairs),
	};
}

/** The core's configuration for the last `CursorConfiguration` asked for (a view model replaces its own on changes). */
class RustCursorConfigCache implements IDisposable {
	private _source: CursorConfiguration | undefined;
	private _config: RustCursorConfig | undefined;

	constructor(private readonly _core: RustCursorCore) { }

	public get(config: CursorConfiguration): RustCursorConfig {
		if (config !== this._source || !this._config) {
			this._config?.dispose();
			this._config = this._core.createCursorConfig(toConfigInput(config));
			this._source = config;
		}
		return this._config;
	}

	public dispose(): void {
		this._config?.dispose();
		this._config = undefined;
		this._source = undefined;
	}
}

function pushSingleCursorState(out: number[], state: SingleCursorState): void {
	const start = state.selectionStart;
	out.push(start.startLineNumber, start.startColumn, start.endLineNumber, start.endColumn, state.selectionStartKind, state.selectionStartLeftoverVisibleColumns, state.position.lineNumber, state.position.column, state.leftoverVisibleColumns);
}

/** The cursor states as numbers, or `undefined` if one does not fit the core. */
function packCursorStates(cursors: readonly CursorState[]): Float64Array | undefined {
	const out: number[] = [];
	for (const cursor of cursors) {
		pushSingleCursorState(out, cursor.modelState);
		pushSingleCursorState(out, cursor.viewState);
	}
	return out.every(isCursorCoreNumber) ? new Float64Array(out) : undefined;
}

function readSingleCursorState(data: Float64Array, i: number): SingleCursorState {
	return new SingleCursorState(new Range(data[i], data[i + 1], data[i + 2], data[i + 3]), data[i + 4], data[i + 5], new Position(data[i + 6], data[i + 7]), data[i + 8]);
}

function readPartialCursorStates(data: Float64Array): PartialCursorState[] {
	const result: PartialCursorState[] = [];
	for (let i = 0; i < data.length; i += PARTIAL_STATE) {
		const tag = data[i];
		if (tag === 0) {
			result.push(new CursorState(readSingleCursorState(data, i + 1), readSingleCursorState(data, i + 1 + SINGLE_STATE)));
		} else if (tag === 1) {
			result.push(CursorState.fromModelState(readSingleCursorState(data, i + 1)));
		} else {
			result.push(CursorState.fromViewState(readSingleCursorState(data, i + 1 + SINGLE_STATE)));
		}
	}
	return result;
}

function packRanges(ranges: readonly Range[]): Float64Array {
	const out = new Float64Array(ranges.length * 4);
	ranges.forEach((range, i) => out.set([range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn], 4 * i));
	return out;
}

function readRange(data: Float64Array, i: number): Range {
	return new Range(data[i], data[i + 1], data[i + 2], data[i + 3]);
}

function packSelection(selection: Selection): number[] {
	return [selection.selectionStartLineNumber, selection.selectionStartColumn, selection.positionLineNumber, selection.positionColumn];
}

function allNumbers(values: readonly number[]): boolean {
	return values.every(isCursorCoreNumber);
}

function readColumnSelectResult(data: Float64Array): IColumnSelectResult {
	const viewStates: SingleCursorState[] = [];
	for (let i = 5; i < data.length; i += SINGLE_STATE) {
		viewStates.push(readSingleCursorState(data, i));
	}
	return { viewStates, reversed: data[0] === 1, fromLineNumber: data[1], fromVisualColumn: data[2], toLineNumber: data[3], toVisualColumn: data[4] };
}

function columnSelectData(data: IColumnSelectData): number[] {
	return [data.isReal ? 1 : 0, data.fromViewLineNumber, data.fromViewVisualColumn, data.toViewLineNumber, data.toViewVisualColumn];
}

/**
 * `CursorMoveCommands` and `ColumnSelection` computed by the Rust editor core over its view model lines, one call
 * each. What the view model reads besides its lines (text direction, hidden areas, the visible range) is asked of
 * `host` when an operation needs it.
 */
export class RustViewCursorOperations implements IViewCursorOperations, IDisposable {

	private readonly _configs: RustCursorConfigCache;
	private readonly _host: RustCursorViewHost;

	constructor(
		core: RustCursorCore,
		private readonly _lines: Required<Pick<RustViewModelLines<RustInjectedText>, 'cursorMoveCommand' | 'columnSelect'>>,
		private readonly _viewHost: IViewCursorHost,
	) {
		this._configs = new RustCursorConfigCache(core);
		this._host = {
			getTextDirection: viewLineNumber => _viewHost.getTextDirection(viewLineNumber),
			getHiddenAreas: () => packRanges(_viewHost.getHiddenAreas()),
			getCompletelyVisibleViewRange: () => packRanges([_viewHost.getCompletelyVisibleViewRange()]),
		};
	}

	public dispose(): void {
		this._configs.dispose();
	}

	/** Whether word operations of the view model's configuration can run in the core, which has no `Intl.Segmenter`. */
	private _canSegmentWords(): boolean {
		return this._viewHost.cursorConfig.wordSegmenterLocales.length === 0;
	}

	private _run(command: RustCursorMoveCommand, cursors: readonly CursorState[], args: number[]): PartialCursorState[] | null | undefined {
		const packed = packCursorStates(cursors);
		if (!packed || !allNumbers(args)) {
			return undefined;
		}
		const result = this._lines.cursorMoveCommand(command, this._configs.get(this._viewHost.cursorConfig), packed, args, this._host);
		return result ? readPartialCursorStates(result) : null;
	}

	private _runOne(command: RustCursorMoveCommand, cursor: CursorState, args: number[]): PartialCursorState | undefined {
		const result = this._run(command, [cursor], args);
		return result ? result[0] : undefined;
	}

	private _runMany(command: RustCursorMoveCommand, cursors: readonly CursorState[], args: number[]): PartialCursorState[] | undefined {
		return this._run(command, cursors, args) ?? undefined;
	}

	public addCursorDown(cursors: CursorState[], useLogicalLine: boolean): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.AddCursorDown, cursors, [useLogicalLine ? 1 : 0]);
	}

	public addCursorUp(cursors: CursorState[], useLogicalLine: boolean): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.AddCursorUp, cursors, [useLogicalLine ? 1 : 0]);
	}

	public moveToBeginningOfLine(cursors: CursorState[], inSelectionMode: boolean): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.MoveToBeginningOfLine, cursors, [inSelectionMode ? 1 : 0]);
	}

	public moveToEndOfLine(cursors: CursorState[], inSelectionMode: boolean, sticky: boolean): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.MoveToEndOfLine, cursors, [inSelectionMode ? 1 : 0, sticky ? 1 : 0]);
	}

	public expandLineSelection(cursors: CursorState[]): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.ExpandLineSelection, cursors, []);
	}

	public moveToBeginningOfBuffer(cursors: CursorState[], inSelectionMode: boolean): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.MoveToBeginningOfBuffer, cursors, [inSelectionMode ? 1 : 0]);
	}

	public moveToEndOfBuffer(cursors: CursorState[], inSelectionMode: boolean): PartialCursorState[] | undefined {
		return this._runMany(RustCursorMoveCommand.MoveToEndOfBuffer, cursors, [inSelectionMode ? 1 : 0]);
	}

	public selectAll(cursor: CursorState): PartialCursorState | undefined {
		return this._runOne(RustCursorMoveCommand.SelectAll, cursor, []);
	}

	public line(cursor: CursorState, inSelectionMode: boolean, position: IPosition, viewPosition: IPosition | undefined): PartialCursorState | undefined {
		return this._runOne(RustCursorMoveCommand.Line, cursor, [inSelectionMode ? 1 : 0, position.lineNumber, position.column, viewPosition ? 1 : 0, viewPosition?.lineNumber ?? 0, viewPosition?.column ?? 0]);
	}

	public word(cursor: CursorState, inSelectionMode: boolean, position: IPosition): PartialCursorState | undefined {
		if (!this._canSegmentWords()) {
			return undefined;
		}
		return this._runOne(RustCursorMoveCommand.Word, cursor, [inSelectionMode ? 1 : 0, position.lineNumber, position.column]);
	}

	public cancelSelection(cursor: CursorState): PartialCursorState | undefined {
		return this._runOne(RustCursorMoveCommand.CancelSelection, cursor, []);
	}

	public moveTo(cursor: CursorState, inSelectionMode: boolean, position: IPosition, viewPosition: IPosition | undefined): PartialCursorState | undefined {
		if (!this._canSegmentWords()) {
			return undefined;
		}
		return this._runOne(RustCursorMoveCommand.MoveTo, cursor, [inSelectionMode ? 1 : 0, position.lineNumber, position.column, viewPosition ? 1 : 0, viewPosition?.lineNumber ?? 0, viewPosition?.column ?? 0]);
	}

	public simpleMove(cursors: CursorState[], direction: CursorMove.SimpleMoveDirection, inSelectionMode: boolean, value: number, unit: CursorMove.Unit): PartialCursorState[] | null | undefined {
		return this._run(RustCursorMoveCommand.SimpleMove, cursors, [direction, inSelectionMode ? 1 : 0, value, unit]);
	}

	public viewportMove(cursors: CursorState[], direction: CursorMove.ViewportDirection, inSelectionMode: boolean, value: number): PartialCursorState[] | null | undefined {
		return this._run(RustCursorMoveCommand.ViewportMove, cursors, [direction, inSelectionMode ? 1 : 0, value]);
	}

	public findPositionInViewportIfOutside(cursor: CursorState, visibleViewRange: Range, inSelectionMode: boolean): PartialCursorState | undefined {
		return this._runOne(RustCursorMoveCommand.FindPositionInViewportIfOutside, cursor, [visibleViewRange.startLineNumber, visibleViewRange.startColumn, visibleViewRange.endLineNumber, visibleViewRange.endColumn, inSelectionMode ? 1 : 0]);
	}

	private _columnSelect(command: RustColumnSelectCommand, config: CursorConfiguration, args: number[]): IColumnSelectResult | undefined {
		if (!allNumbers(args)) {
			return undefined;
		}
		return readColumnSelectResult(this._lines.columnSelect(command, this._configs.get(config), args, this._host));
	}

	public columnSelect(config: CursorConfiguration, fromLineNumber: number, fromVisibleColumn: number, toLineNumber: number, toVisibleColumn: number): IColumnSelectResult | undefined {
		return this._columnSelect(RustColumnSelectCommand.ColumnSelect, config, [fromLineNumber, fromVisibleColumn, toLineNumber, toVisibleColumn]);
	}

	public columnSelectLeft(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData): IColumnSelectResult | undefined {
		return this._columnSelect(RustColumnSelectCommand.Left, config, columnSelectData(prevColumnSelectData));
	}

	public columnSelectRight(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData): IColumnSelectResult | undefined {
		return this._columnSelect(RustColumnSelectCommand.Right, config, columnSelectData(prevColumnSelectData));
	}

	public columnSelectUp(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData, isPaged: boolean): IColumnSelectResult | undefined {
		return this._columnSelect(RustColumnSelectCommand.Up, config, [...columnSelectData(prevColumnSelectData), isPaged ? 1 : 0]);
	}

	public columnSelectDown(config: CursorConfiguration, prevColumnSelectData: IColumnSelectData, isPaged: boolean): IColumnSelectResult | undefined {
		return this._columnSelect(RustColumnSelectCommand.Down, config, [...columnSelectData(prevColumnSelectData), isPaged ? 1 : 0]);
	}
}

/**
 * `WordOperations`, `WordPartOperations` and `DeleteOperations` computed by the Rust editor core over a Rust text
 * buffer, one call each. Word segmentation with `Intl.Segmenter` stays with VS Code's own.
 */
export class RustTextCursorOperations implements ITextCursorOperations, IDisposable {

	private readonly _configs: RustCursorConfigCache;

	constructor(
		core: RustCursorCore,
		private readonly _buffer: Required<Pick<RustTextBuffer, 'cursorWordOperation' | 'cursorDeleteOperation'>>,
	) {
		this._configs = new RustCursorConfigCache(core);
	}

	public dispose(): void {
		this._configs.dispose();
	}

	private _position(operation: RustCursorWordOperation, wordSeparators: WordSeparatorsInput, args: number[]): Position | undefined {
		if (wordSeparators.intlSegmenterLocales.length > 0 || !allNumbers(args)) {
			return undefined;
		}
		const result = this._buffer.cursorWordOperation(operation, wordSeparators.wordSeparators, args);
		return new Position(result[0], result[1]);
	}

	/** The range a delete operation answers, `null` for none; `undefined` if the core does not take the context. */
	private _delete(operation: RustCursorWordOperation, ctx: DeleteWordContext, wordNavigationType: WordNavigationType): Range | null | undefined {
		if (!ctx.selection.isEmpty()) {
			// As VS Code's, which deletes a selection itself.
			return ctx.selection;
		}
		const args = [
			...packSelection(ctx.selection),
			ctx.whitespaceHeuristics ? 1 : 0,
			autoClosingEditStrategies.indexOf(ctx.autoClosingDelete),
			autoClosingStrategies.indexOf(ctx.autoClosingBrackets),
			autoClosingStrategies.indexOf(ctx.autoClosingQuotes),
			wordNavigationType,
			...packRanges(ctx.autoClosedCharacters),
		];
		if (ctx.wordSeparators.intlSegmenterLocales.length > 0 || !allNumbers(args)) {
			return undefined;
		}
		const result = this._buffer.cursorWordOperation(operation, ctx.wordSeparators.wordSeparators, args, flattenAutoClosingPairs(ctx.autoClosingPairs).flat());
		return result.length ? readRange(result, 0) : null;
	}

	public moveWordLeft(wordSeparators: WordSeparatorsInput, position: Position, wordNavigationType: WordNavigationType, hasMulticursor: boolean): Position | undefined {
		return this._position(RustCursorWordOperation.MoveWordLeft, wordSeparators, [position.lineNumber, position.column, wordNavigationType, hasMulticursor ? 1 : 0]);
	}

	public moveWordRight(wordSeparators: WordSeparatorsInput, position: Position, wordNavigationType: WordNavigationType): Position | undefined {
		return this._position(RustCursorWordOperation.MoveWordRight, wordSeparators, [position.lineNumber, position.column, wordNavigationType]);
	}

	public moveWordPartLeft(wordSeparators: WordSeparatorsInput, position: Position, hasMulticursor: boolean): Position | undefined {
		return this._position(RustCursorWordOperation.MoveWordPartLeft, wordSeparators, [position.lineNumber, position.column, hasMulticursor ? 1 : 0]);
	}

	public moveWordPartRight(wordSeparators: WordSeparatorsInput, position: Position): Position | undefined {
		return this._position(RustCursorWordOperation.MoveWordPartRight, wordSeparators, [position.lineNumber, position.column]);
	}

	public deleteWordLeft(ctx: DeleteWordContext, wordNavigationType: WordNavigationType): Range | null | undefined {
		return this._delete(RustCursorWordOperation.DeleteWordLeft, ctx, wordNavigationType);
	}

	public deleteWordRight(ctx: DeleteWordContext, wordNavigationType: WordNavigationType): Range | null | undefined {
		return this._delete(RustCursorWordOperation.DeleteWordRight, ctx, wordNavigationType);
	}

	public deleteWordPartLeft(ctx: DeleteWordContext): Range | undefined {
		// Without a range, VS Code's answers `undefined` too.
		return this._delete(RustCursorWordOperation.DeleteWordPartLeft, ctx, WordNavigationType.WordStart) ?? undefined;
	}

	public deleteWordPartRight(ctx: DeleteWordContext): Range | undefined {
		return this._delete(RustCursorWordOperation.DeleteWordPartRight, ctx, WordNavigationType.WordStart) ?? undefined;
	}

	public deleteInsideWord(wordSeparators: WordSeparatorsInput, selection: Selection, onlyWord: boolean): Range | undefined {
		if (!selection.isEmpty()) {
			return selection;
		}
		const args = [...packSelection(selection), onlyWord ? 1 : 0];
		if (wordSeparators.intlSegmenterLocales.length > 0 || !allNumbers(args)) {
			return undefined;
		}
		return readRange(this._buffer.cursorWordOperation(RustCursorWordOperation.DeleteInsideWord, wordSeparators.wordSeparators, args), 0);
	}

	private _deleteCharacters(left: boolean, prevEditOperationType: EditOperationType, config: CursorConfiguration, selections: readonly Selection[], autoClosedCharacters: readonly Range[]): [boolean, Array<ICommand | null>] | undefined {
		const packedSelections = selections.flatMap(packSelection);
		const packedAutoClosed = packRanges(autoClosedCharacters);
		if (!allNumbers(packedSelections) || !packedAutoClosed.every(isCursorCoreNumber)) {
			return undefined;
		}
		const result = this._buffer.cursorDeleteOperation(left, this._configs.get(config), prevEditOperationType, new Float64Array(packedSelections), packedAutoClosed);
		const commands: Array<ICommand | null> = [];
		for (let i = 1; i < result.length; i += 5) {
			commands.push(result[i] === 1 ? new ReplaceCommand(readRange(result, i + 1), '') : null);
		}
		return [result[0] === 1, commands];
	}

	public deleteLeft(prevEditOperationType: EditOperationType, config: CursorConfiguration, selections: Selection[], autoClosedCharacters: Range[]): [boolean, Array<ICommand | null>] | undefined {
		return this._deleteCharacters(true, prevEditOperationType, config, selections, autoClosedCharacters);
	}

	public deleteRight(prevEditOperationType: EditOperationType, config: CursorConfiguration, selections: Selection[]): [boolean, Array<ICommand | null>] | undefined {
		return this._deleteCharacters(false, prevEditOperationType, config, selections, []);
	}
}
