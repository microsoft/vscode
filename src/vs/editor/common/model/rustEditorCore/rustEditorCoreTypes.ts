/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Host-owned contract for the editor core of the optional `@vscode/editor-view` package
 * (`loadEditorCore()`). Keep it independent of npm so OSS and Monaco compile without it.
 * Offsets and lengths are UTF-16 code units.
 */
export interface RustEditorCoreModule {
	loadEditorCore(): Promise<RustEditorCore>;
}

export interface RustEditorCore {
	/** 1: decorations trees, token stores and monospace line breaks. */
	readonly version: number;
	createDecorationsTrees(): RustDecorationsTrees;
	createContiguousTokensStore(): RustContiguousTokensStore;
	createSparseTokensStore(): RustSparseTokensStore;
	createMonospaceLineBreaks(breakBeforeCharacters: string, breakAfterCharacters: string): RustMonospaceLineBreaks;
}

/** A line's syntax tokens, VS Code's packed `[endOffset, metadata]` pairs; language ids are the codec's numeric ids. */
export interface RustContiguousTokensStore {
	readonly hasTokens: boolean;
	flush(): void;
	getTokens(lineIndex: number): Uint32Array | undefined;
	setTokens(languageId: number, lineIndex: number, lineLength: number, tokens: Uint32Array | undefined, checkEquality: boolean): boolean;
	acceptEdit(startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, eolCount: number, firstLineLength: number): void;
	dispose(): void;
}

export interface RustSemanticTokensPiece {
	readonly startLineNumber: number;
	readonly tokens: Uint32Array;
}

export interface RustTokensRange {
	readonly startLineNumber: number;
	readonly startColumn: number;
	readonly endLineNumber: number;
	readonly endColumn: number;
}

export interface RustSparseTokensStore {
	flush(): void;
	isEmpty(): boolean;
	isComplete(): boolean;
	set(pieces: readonly RustSemanticTokensPiece[] | null, isComplete: boolean): void;
	setPartial(range: RustTokensRange, pieces: readonly RustSemanticTokensPiece[]): RustTokensRange;
	addSparseTokens(lineNumber: number, tokens: Uint32Array, textLength: number): Uint32Array | undefined;
	acceptEdit(startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, eolCount: number, firstLineLength: number, lastLineLength: number, firstCharCode: number): void;
	getPieces(): RustSemanticTokensPiece[];
	dispose(): void;
}

export interface RustLineBreaksOptions {
	readonly typicalHalfwidthCharacterWidth: number;
	readonly typicalFullwidthCharacterWidth: number;
	readonly fontSize: number;
	readonly tabSize: number;
	readonly wrappingColumn: number;
	readonly wrappingIndent: number;
	readonly wordBreak: 'normal' | 'keepAll';
	readonly wrapOnEscapedLineFeeds: boolean;
	readonly useTwoCellFullwidthCharacters: boolean;
}

export interface RustLineBreaksRequest {
	readonly lineText: string;
	readonly injectedText: readonly { readonly column: number; readonly content: string; readonly widthInEm?: number; readonly cursorStops?: number }[] | null;
	readonly previous: { readonly breakOffsets: readonly number[]; readonly breakOffsetsVisibleColumn: readonly number[]; readonly wrappedTextIndentLength: number } | null;
}

export interface RustLineBreaksResult {
	readonly breakOffsets: number[];
	readonly breakOffsetsVisibleColumn: number[];
	readonly wrappedTextIndentLength: number;
	readonly injectionOffsets: number[] | null;
	/** Index in the request's `injectedText` of each injection. */
	readonly injectionIndices: number[] | null;
}

export interface RustMonospaceLineBreaks {
	compute(options: RustLineBreaksOptions, requests: readonly RustLineBreaksRequest[]): (RustLineBreaksResult | null)[];
	dispose(): void;
}

/**
 * Three interval trees sharing one node arena: tree 0 holds decorations not in the overview
 * ruler, tree 1 those in it and tree 2 those with injected text. Queries return
 * `[nodeId, start, end]` triples in tree order.
 */
export interface RustDecorationsTrees {
	insert(tree: number, start: number, end: number, ownerId: number, options: number, versionId: number): number;
	remove(tree: number, node: number, versionId: number): void;
	resolve(tree: number, node: number, versionId: number): void;
	readonly resolvedStart: number;
	readonly resolvedEnd: number;
	setOptions(node: number, options: number): void;
	intervalSearch(treeMask: number, start: number, end: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, versionId: number, onlyMarginDecorations: boolean): Float64Array;
	search(treeMask: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, versionId: number, onlyMarginDecorations: boolean): Float64Array;
	collectNodesFromOwner(ownerId: number): Uint32Array;
	collectNodesPostOrder(): Uint32Array;
	acceptReplace(offset: number, length: number, textLength: number, forceMoveMarkers: boolean): void;
	acceptEOLChange(nodes: Uint32Array, starts: Float64Array, ends: Float64Array, versionId: number): void;
	dispose(): void;
}
