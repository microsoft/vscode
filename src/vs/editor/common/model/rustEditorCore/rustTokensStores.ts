/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IRange, Range } from '../../core/range.js';
import { ILanguageIdCodec } from '../../languages.js';
import { ITextModel } from '../../model.js';
import { toUint32Array } from '../../tokens/contiguousTokensEditing.js';
import { ContiguousMultilineTokens } from '../../tokens/contiguousMultilineTokens.js';
import { getDefaultMetadata, IContiguousTokensStore } from '../../tokens/contiguousTokensStore.js';
import { LineTokens } from '../../tokens/lineTokens.js';
import { SparseMultilineTokens } from '../../tokens/sparseMultilineTokens.js';
import { ISparseTokensStore } from '../../tokens/sparseTokensStore.js';
import { RustContiguousTokensStore as RustContiguous, RustSemanticTokensPiece, RustSparseTokensStore as RustSparse } from './rustEditorCoreTypes.js';

/**
 * A text model's syntax tokens kept in the Rust editor core.
 */
export class RustContiguousTokensStore implements IContiguousTokensStore {

	constructor(
		private readonly _store: RustContiguous,
		private readonly _languageIdCodec: ILanguageIdCodec,
	) { }

	/** The Rust store. */
	public get store(): RustContiguous {
		return this._store;
	}

	public get hasTokens(): boolean {
		return this._store.hasTokens;
	}

	public dispose(): void {
		this._store.dispose();
	}

	public flush(): void {
		this._store.flush();
	}

	public getTokens(topLevelLanguageId: string, lineIndex: number, lineText: string): LineTokens {
		const tokens = this._store.getTokens(lineIndex);
		if (tokens) {
			return new LineTokens(tokens, lineText, this._languageIdCodec);
		}
		const defaultTokens = new Uint32Array(2);
		defaultTokens[0] = lineText.length;
		defaultTokens[1] = getDefaultMetadata(this._languageIdCodec.encodeLanguageId(topLevelLanguageId));
		return new LineTokens(defaultTokens, lineText, this._languageIdCodec);
	}

	public setTokens(topLevelLanguageId: string, lineIndex: number, lineTextLength: number, tokens: Uint32Array | ArrayBuffer | null, checkEquality: boolean): boolean {
		const languageId = this._languageIdCodec.encodeLanguageId(topLevelLanguageId);
		return this._store.setTokens(languageId, lineIndex, lineTextLength, tokens ? toUint32Array(tokens) : undefined, checkEquality);
	}

	public acceptEdit(range: IRange, eolCount: number, firstLineLength: number): void {
		this._store.acceptEdit(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn, eolCount, firstLineLength);
	}

	public setMultilineTokens(tokens: ContiguousMultilineTokens[], textModel: ITextModel): { changes: { fromLineNumber: number; toLineNumber: number }[] } {
		const changes: { fromLineNumber: number; toLineNumber: number }[] = [];
		const languageId = textModel.getLanguageId();
		for (const element of tokens) {
			let fromLineNumber = 0;
			let toLineNumber = 0;
			for (let lineNumber = element.startLineNumber; lineNumber <= element.endLineNumber; lineNumber++) {
				const changed = this.setTokens(languageId, lineNumber - 1, textModel.getLineLength(lineNumber), element.getLineTokens(lineNumber), fromLineNumber === 0);
				if (fromLineNumber !== 0) {
					toLineNumber = lineNumber;
				} else if (changed) {
					fromLineNumber = toLineNumber = lineNumber;
				}
			}
			if (fromLineNumber !== 0) {
				changes.push({ fromLineNumber, toLineNumber });
			}
		}
		return { changes };
	}

	public getRawLineTokens(lineIndex: number): Uint32Array | ArrayBuffer | null {
		return (this._store.getRawLineTokens ?? this._store.getTokens).call(this._store, lineIndex) ?? null;
	}
}

/**
 * A text model's semantic tokens kept in the Rust editor core.
 */
export class RustSparseTokensStore implements ISparseTokensStore {

	/** Mirrors the store's emptiness, so lines without semantic tokens skip WASM entirely. */
	private _isEmpty = true;

	constructor(
		private readonly _store: RustSparse,
		private readonly _languageIdCodec: ILanguageIdCodec,
	) { }

	/** The Rust store. */
	public get store(): RustSparse {
		return this._store;
	}

	public dispose(): void {
		this._store.dispose();
	}

	public flush(): void {
		this._store.flush();
		this._isEmpty = true;
	}

	public isEmpty(): boolean {
		return this._isEmpty;
	}

	public set(pieces: SparseMultilineTokens[] | null, isComplete: boolean, textModel?: ITextModel): void {
		if (textModel && pieces) {
			for (const piece of pieces) {
				piece.reportIfInvalid(textModel);
			}
		}
		this._store.set(pieces ? pieces.map(toPiece) : null, isComplete);
		this._isEmpty = this._store.isEmpty();
	}

	public setPartial(range: Range, pieces: SparseMultilineTokens[]): Range {
		const changed = this._store.setPartial(range, pieces.map(toPiece));
		this._isEmpty = this._store.isEmpty();
		return new Range(changed.startLineNumber, changed.startColumn, changed.endLineNumber, changed.endColumn);
	}

	public isComplete(): boolean {
		return this._store.isComplete();
	}

	public addSparseTokens(lineNumber: number, aTokens: LineTokens): LineTokens {
		if (this._isEmpty) {
			return aTokens;
		}
		const lineContent = aTokens.getLineContent();
		const merged = this._store.addSparseTokens(lineNumber, aTokens.getRawTokens(), lineContent.length);
		return merged ? new LineTokens(merged, lineContent, this._languageIdCodec) : aTokens;
	}

	public acceptEdit(range: IRange, eolCount: number, firstLineLength: number, lastLineLength: number, firstCharCode: number): void {
		if (this._isEmpty) {
			return;
		}
		this._store.acceptEdit(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn, eolCount, firstLineLength, lastLineLength, firstCharCode);
		this._isEmpty = this._store.isEmpty();
	}

	public getPieces(): SparseMultilineTokens[] {
		return this._store.getPieces().map(piece => SparseMultilineTokens.create(piece.startLineNumber, piece.tokens));
	}
}

function toPiece(piece: SparseMultilineTokens): RustSemanticTokensPiece {
	return { startLineNumber: piece.startLineNumber, tokens: piece.getRawTokens() };
}
