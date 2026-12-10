/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { Position } from '../../core/position.js';
import { Range } from '../../core/range.js';
import { TextChange } from '../../core/textChange.js';
import { ApplyEditsResult, DefaultEndOfLine, EndOfLinePreference, FindMatch, IIndentGuidesOptions, IInternalModelContentChange, ITextBuffer, ITextBufferBuilder, ITextBufferFactory, ITextSnapshot, IValidEditOperation, SearchData, ValidAnnotatedEditOperation } from '../../model.js';
import { IActiveIndentGuideInfo } from '../../textModelGuides.js';
import { textBuffersEqual } from '../textBufferEquality.js';
import { findMatchesLineByLine } from '../textModelSearch.js';
import { RustTextBuffer as RustBuffer, RustTextBufferBuilder as RustBuilder, RustTextBufferFactory as RustFactory, RustTextRange } from './rustEditorCoreTypes.js';
import { RustCursorCore, RustTextCursorOperations } from './rustCursorOperations.js';
import type { ITextCursorOperations } from '../../cursor/cursorCoreOperations.js';

/** Lines read at once while searching. */
const SEARCH_BLOCK_LINES = 256;

/**
 * A piece tree text buffer of the Rust editor core.
 *
 * Disposing releases listeners only: notebook cells keep using a disposed model's buffer, so its
 * WASM memory is freed when the buffer is collected.
 */
export class RustTextBuffer extends Disposable implements ITextBuffer {

	private readonly _onDidChangeContent = this._register(new Emitter<void>());
	public readonly onDidChangeContent = this._onDidChangeContent.event;

	private readonly _bom: string;
	private _eol: '\r\n' | '\n';
	private _lineCount = -1;
	private _length = -1;
	private _lastLineNumber = 0;
	private _lastLineContent = '';
	private _cursorOperations: RustTextCursorOperations | undefined;

	constructor(public readonly buffer: RustBuffer, private readonly _cursorCore?: RustCursorCore) {
		super();
		this._bom = buffer.getBOM();
		this._eol = buffer.getEOL() === 2 ? '\r\n' : '\n';
	}

	public getCursorOperations(): ITextCursorOperations | undefined {
		const { cursorWordOperation, cursorDeleteOperation } = this.buffer;
		if (!this._cursorOperations && this._cursorCore && cursorWordOperation && cursorDeleteOperation) {
			this._cursorOperations = this._register(new RustTextCursorOperations(this._cursorCore, this.buffer as Required<Pick<RustBuffer, 'cursorWordOperation' | 'cursorDeleteOperation'>>));
		}
		return this._cursorOperations;
	}

	private _contentChanged(): void {
		this._lineCount = -1;
		this._length = -1;
		this._lastLineNumber = 0;
		this._lastLineContent = '';
	}

	public equals(other: ITextBuffer): boolean {
		if (other instanceof RustTextBuffer) {
			return this._bom === other._bom && this._eol === other._eol && this.buffer.equals(other.buffer);
		}
		return textBuffersEqual(this, other);
	}

	public mightContainRTL(): boolean {
		return this.buffer.mightContainRTL();
	}

	public guessIndentation(defaultTabSize: number, defaultInsertSpaces: boolean): { tabSize: number; insertSpaces: boolean } | undefined {
		return this.buffer.guessIndentation?.(defaultTabSize, defaultInsertSpaces);
	}

	public getLinesIndentGuides(startLineNumber: number, endLineNumber: number, options: IIndentGuidesOptions): number[] | undefined {
		return this.buffer.getLinesIndentGuides && Array.from(this.buffer.getLinesIndentGuides(startLineNumber, endLineNumber, options));
	}

	public getActiveIndentGuide(lineNumber: number, minLineNumber: number, maxLineNumber: number, options: IIndentGuidesOptions): IActiveIndentGuideInfo | undefined {
		return this.buffer.getActiveIndentGuide?.(lineNumber, minLineNumber, maxLineNumber, options);
	}

	public mightContainUnusualLineTerminators(): boolean {
		return this.buffer.mightContainUnusualLineTerminators();
	}

	public resetMightContainUnusualLineTerminators(): void {
		this.buffer.resetMightContainUnusualLineTerminators();
	}

	public mightContainNonBasicASCII(): boolean {
		return this.buffer.mightContainNonBasicASCII();
	}

	public getBOM(): string {
		return this._bom;
	}

	public getEOL(): string {
		return this._eol;
	}

	public setEOL(newEOL: '\r\n' | '\n'): void {
		this.buffer.setEOL(newEOL === '\r\n' ? 2 : 1);
		this._eol = newEOL;
		this._contentChanged();
	}

	public getOffsetAt(lineNumber: number, column: number): number {
		return this.buffer.getOffsetAt(lineNumber, column);
	}

	public getPositionAt(offset: number): Position {
		const position = this.buffer.getPositionAt(offset);
		return new Position(position.lineNumber, position.column);
	}

	public getRangeAt(offset: number, length: number): Range {
		return toRange(this.buffer.getRangeAt(offset, length));
	}

	public getRangesAt(offsets: Float64Array): Float64Array | undefined {
		return this.buffer.getRangesAt?.(offsets);
	}

	public getValueInRange(range: Range, eol: EndOfLinePreference = EndOfLinePreference.TextDefined): string {
		if (range.isEmpty()) {
			return '';
		}
		return this.buffer.getValueInRange(range, eol);
	}

	public createSnapshot(preserveBOM: boolean): ITextSnapshot {
		return this.buffer.createSnapshot(preserveBOM);
	}

	public getValueLengthInRange(range: Range, eol: EndOfLinePreference = EndOfLinePreference.TextDefined): number {
		return this.buffer.getValueLengthInRange(range, eol);
	}

	public getCharacterCountInRange(range: Range, eol: EndOfLinePreference = EndOfLinePreference.TextDefined): number {
		return this.buffer.getCharacterCountInRange(range, eol);
	}

	public getLength(): number {
		if (this._length < 0) {
			this._length = this.buffer.getLength();
		}
		return this._length;
	}

	public getLineCount(): number {
		if (this._lineCount < 0) {
			this._lineCount = this.buffer.getLineCount();
		}
		return this._lineCount;
	}

	public getLinesContent(): string[] {
		return this.buffer.getLinesContent();
	}

	public getLineContent(lineNumber: number): string {
		if (lineNumber !== this._lastLineNumber) {
			this._lastLineContent = this.buffer.getLineContent(lineNumber);
			this._lastLineNumber = lineNumber;
		}
		return this._lastLineContent;
	}

	public getLineCharCode(lineNumber: number, index: number): number {
		return this.getLineContent(lineNumber).charCodeAt(index);
	}

	public getCharCode(offset: number): number {
		return this.buffer.getCharCode(offset);
	}

	public getLineLength(lineNumber: number): number {
		if (lineNumber === this._lastLineNumber) {
			return this._lastLineContent.length;
		}
		return this.buffer.getLineLength(lineNumber);
	}

	public getLineMinColumn(lineNumber: number): number {
		return 1;
	}

	public getLineMaxColumn(lineNumber: number): number {
		return this.getLineLength(lineNumber) + 1;
	}

	public getLineFirstNonWhitespaceColumn(lineNumber: number): number {
		return this.buffer.getLineFirstNonWhitespaceColumn(lineNumber);
	}

	public getLineLastNonWhitespaceColumn(lineNumber: number): number {
		return this.buffer.getLineLastNonWhitespaceColumn(lineNumber);
	}

	public findMatchesLineByLine(searchRange: Range, searchData: SearchData, captureMatches: boolean, limitResultCount: number): FindMatch[] {
		let blockStart = 0;
		let block: string[] = [];
		const getLineContent = (lineNumber: number) => {
			if (lineNumber < blockStart || lineNumber >= blockStart + block.length) {
				blockStart = lineNumber;
				block = this.buffer.getLinesContent(lineNumber, Math.min(searchRange.endLineNumber, lineNumber + SEARCH_BLOCK_LINES - 1));
			}
			return block[lineNumber - blockStart];
		};
		return findMatchesLineByLine(getLineContent, searchRange, searchData, captureMatches, limitResultCount);
	}

	public getNearestChunk(offset: number): string {
		return this.buffer.getNearestChunk(offset);
	}

	public applyEdits(rawOperations: ValidAnnotatedEditOperation[], recordTrimAutoWhitespace: boolean, computeUndoEdits: boolean): ApplyEditsResult {
		const edits = rawOperations.map(op => ({
			range: op.range,
			text: op.text,
			forceMoveMarkers: op.forceMoveMarkers,
			isAutoWhitespaceEdit: op.isAutoWhitespaceEdit,
			isTracked: op._isTracked,
		}));
		const result = this.buffer.applyEdits(edits, recordTrimAutoWhitespace, computeUndoEdits);
		this._contentChanged();

		const reverseEdits: IValidEditOperation[] | null = result.reverseEdits && result.reverseEdits.map(edit => ({
			identifier: rawOperations[edit.index]?.identifier ?? null,
			range: toRange(edit.range),
			text: edit.text,
			textChange: new TextChange(edit.oldPosition, edit.text, edit.newPosition, edit.newText),
		}));
		const changes: IInternalModelContentChange[] = result.changes.map(change => ({
			range: toRange(change.range),
			rangeLength: change.rangeLength,
			text: change.text,
			rangeOffset: change.rangeOffset,
			forceMoveMarkers: change.forceMoveMarkers,
		}));
		this._onDidChangeContent.fire();
		return new ApplyEditsResult(reverseEdits, changes, result.trimAutoWhitespaceLineNumbers);
	}
}

function toRange(range: RustTextRange): Range {
	return new Range(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn);
}

export class RustTextBufferBuilder implements ITextBufferBuilder {

	constructor(private readonly _builder: RustBuilder, private readonly _cursorCore?: RustCursorCore) { }

	public acceptChunk(chunk: string): void {
		this._builder.acceptChunk(chunk);
	}

	public finish(normalizeEOL: boolean = true): ITextBufferFactory {
		return new RustTextBufferFactory(this._builder.finish(normalizeEOL), this._cursorCore);
	}
}

class RustTextBufferFactory implements ITextBufferFactory {

	constructor(private readonly _factory: RustFactory, private readonly _cursorCore: RustCursorCore | undefined) { }

	public create(defaultEOL: DefaultEndOfLine): { textBuffer: ITextBuffer; disposable: IDisposable } {
		const textBuffer = new RustTextBuffer(this._factory.create(defaultEOL === DefaultEndOfLine.CRLF ? 2 : 1), this._cursorCore);
		return { textBuffer, disposable: textBuffer };
	}

	public getFirstLineText(lengthLimit: number): string {
		return this._factory.getFirstLineText(lengthLimit);
	}
}
