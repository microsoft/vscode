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
	/** 1: text buffers, decorations trees, token stores, monospace line breaks and view model lines. */
	readonly version: number;
	createTextBufferBuilder(): RustTextBufferBuilder;
	createDecorationsTrees(): RustDecorationsTrees;
	createContiguousTokensStore(): RustContiguousTokensStore;
	createSparseTokensStore(): RustSparseTokensStore;
	createMonospaceLineBreaks(breakBeforeCharacters: string, breakAfterCharacters: string): RustMonospaceLineBreaks;
	/** View model lines of a buffer, from the line breaks of all its lines; absent from builds without them. */
	createViewModelLines?<T extends RustInjectedText>(textBuffer: RustTextBuffer, settings: RustViewLinesSettings, versionId: number, lineBreaks: readonly (RustViewLineBreaks<T> | null)[]): RustViewModelLines<T>;
	/** An empty tree-sitter token store over a document of `valueLength` code units; absent from builds without it. */
	createTreeSitterTokenStore?(valueLength: number): RustTreeSitterTokenStore;
	/** A view's vertical layout (`LinesLayout`); absent from builds without it. */
	createLinesLayout?(lineCount: number, defaultLineHeight: number, paddingTop: number, paddingBottom: number, customLineHeights: readonly RustCustomLineHeight[]): RustLinesLayout;
	/** The bracket pair tree of the model whose buffer is `textBuffer`; absent from builds without it. */
	createBracketPairsTree?(textBuffer: RustTextBuffer, host: RustBracketPairsHost, options: RustBracketPairsTreeOptions): RustBracketPairsTree;
	/** The configuration of the cursor operations; absent from builds without them. */
	createCursorConfig?(input: RustCursorConfigInput): RustCursorConfig;
}

/**
 * Cursor states cross as numbers: a single cursor state is its selection start range (4), selection start kind,
 * selection start leftover visible columns, position (2) and leftover visible columns; a cursor state its model
 * then its view state; a result's partial cursor state a tag (0 both, 1 model only, 2 view only) and a cursor state.
 */
export const RUST_SINGLE_CURSOR_STATE_STRIDE = 9;

export interface RustCursorConfigInput {
	readonly tabSize: number;
	readonly indentSize: number;
	readonly stickyTabStops: boolean;
	readonly pageSize: number;
	readonly useTabStops: boolean;
	readonly trimWhitespaceOnDelete: boolean;
	readonly wordSeparators: string;
	readonly emptySelectionClipboard: boolean;
	readonly multiCursorMergeOverlapping: boolean;
	readonly autoClosingBrackets: 'always' | 'languageDefined' | 'beforeWhitespace' | 'never';
	readonly autoClosingQuotes: 'always' | 'languageDefined' | 'beforeWhitespace' | 'never';
	readonly autoClosingDelete: 'always' | 'auto' | 'never';
	readonly autoClosingPairs: readonly (readonly [string, string])[];
}

export interface RustCursorConfig {
	dispose(): void;
}

export interface RustCursorViewHost {
	getTextDirection(viewLineNumber: number): number;
	/** Model ranges, as quads. */
	getHiddenAreas(): Float64Array;
	getCompletelyVisibleViewRange(): Float64Array;
}

/** The numbers of `RustViewModelLines.cursorMoveCommand`'s commands. */
export const enum RustCursorMoveCommand {
	AddCursorDown = 0,
	AddCursorUp = 1,
	MoveToBeginningOfLine = 2,
	MoveToEndOfLine = 3,
	ExpandLineSelection = 4,
	MoveToBeginningOfBuffer = 5,
	MoveToEndOfBuffer = 6,
	SelectAll = 7,
	Line = 8,
	Word = 9,
	CancelSelection = 10,
	MoveTo = 11,
	SimpleMove = 12,
	ViewportMove = 13,
	FindPositionInViewportIfOutside = 14,
}

/** The numbers of `RustViewModelLines.columnSelect`'s operations. */
export const enum RustColumnSelectCommand {
	ColumnSelect = 0,
	Left = 1,
	Right = 2,
	Up = 3,
	Down = 4,
}

/** The numbers of `RustTextBuffer.cursorWordOperation`'s operations. */
export const enum RustCursorWordOperation {
	MoveWordLeft = 0,
	MoveWordRight = 1,
	MoveWordPartLeft = 2,
	MoveWordPartRight = 3,
	DeleteWordLeft = 4,
	DeleteWordRight = 5,
	DeleteWordPartLeft = 6,
	DeleteWordPartRight = 7,
	DeleteInsideWord = 8,
}

export type RustBracketPairsConfiguration = readonly (readonly [string, string])[];

export interface RustBracketPairsHost {
	/** `tokenization.getLineTokens(lineNumber)`'s packed tokens. */
	getLineTokens(lineNumber: number): Uint32Array;
	/** A language's `brackets` and `colorizedBracketPairs` (each `undefined` if not configured), by encoded language id. */
	getLanguageBrackets(languageId: number): { readonly brackets: RustBracketPairsConfiguration | undefined; readonly colorizedBracketPairs: RustBracketPairsConfiguration | undefined } | undefined;
}

export interface RustBracketPairsTreeOptions {
	/** The model's encoded language id. */
	readonly languageId: number;
	readonly tabSize: number;
	readonly hasTokens: boolean;
	readonly backgroundTokenizationCompleted: boolean;
	/** The stores of the model's line tokens, which the tree then reads instead of asking `getLineTokens`; older builds ignore it. */
	readonly tokenStores?: { readonly syntax: RustContiguousTokensStore; readonly semantic: RustSparseTokensStore };
}

/** `IndentGuide` of a bracket pair; its class name is `bracket-indent-guide lvl-${level}`, plus ` indent-active` if `active`. */
export interface RustBracketGuide {
	readonly visibleColumn: number;
	readonly column: number;
	readonly level: number;
	readonly active: boolean;
	readonly horizontalLine: { readonly top: boolean; readonly endColumn: number } | null;
	readonly forWrappedLinesAfterColumn: number;
	readonly forWrappedLinesBeforeOrAtColumn: number;
}

/** A bracket kind: its encoded language id and its index in `openingBrackets` or `closingBrackets` of the language's `bracketsNew`. */
export interface RustBracketKind {
	readonly languageId: number;
	readonly isOpeningBracket: boolean;
	readonly index: number;
}

/** `BracketPairsTree`, reading the text of the buffer each call passes. */
export interface RustBracketPairsTree {
	didLanguageChange(languageId: number): boolean;
	handleContentChanged(changes: readonly { readonly range: RustTextRange; readonly text: string }[]): void;
	/** Returns whether the tree changed. */
	handleDidChangeTokens(ranges: readonly { readonly fromLineNumber: number; readonly toLineNumber: number }[]): boolean;
	/** Returns whether the tree changed. */
	handleDidChangeBackgroundTokenizationState(completed: boolean): boolean;
	getBracketsInRange(textBuffer: RustTextBuffer, range: RustTextRange, onlyColorizedBrackets: boolean): { readonly range: RustTextRange; readonly nestingLevel: number; readonly nestingLevelOfEqualBracketType: number; readonly isInvalid: boolean }[];
	getBracketPairsInRange(textBuffer: RustTextBuffer, range: RustTextRange, includeMinIndentation: boolean): RustBracketPair[];
	hasUnmatchedClosingBracketAfter(textBuffer: RustTextBuffer, position: { readonly lineNumber: number; readonly column: number }, languageId: number, openingBracket: string, hasAccurateTokensForLastLine: boolean): boolean;
	getFirstBracketAfter(textBuffer: RustTextBuffer, position: { readonly lineNumber: number; readonly column: number }): RustFoundBracket | null;
	getFirstBracketBefore(textBuffer: RustTextBuffer, position: { readonly lineNumber: number; readonly column: number }): RustFoundBracket | null;
	/** Read line tokens from these stores instead of `getLineTokens`; absent from older builds. */
	setTokenStores?(syntax: RustContiguousTokensStore, semantic: RustSparseTokensStore): void;
	/** Read line tokens through `getLineTokens` again; absent from older builds. */
	clearTokenStores?(): void;
	/** `GuidesTextModelPart.getLinesBracketGuides` over the tree; absent from older builds. */
	getLinesBracketGuides?(textBuffer: RustTextBuffer, startLineNumber: number, endLineNumber: number, activePosition: { readonly lineNumber: number; readonly column: number } | null, options: { readonly includeInactive: boolean; readonly horizontalGuides: number; readonly highlightActive: boolean; readonly tabSize: number; readonly independentColorPoolPerBracketType: boolean }): RustBracketGuide[][];
	dispose(): void;
}

export interface RustBracketPair {
	readonly range: RustTextRange;
	readonly openingBracketRange: RustTextRange;
	readonly closingBracketRange: RustTextRange | undefined;
	readonly nestingLevel: number;
	readonly nestingLevelOfEqualBracketType: number;
	readonly minVisibleColumnIndentation: number;
	readonly openingBracket: RustBracketKind;
	readonly closingBracket: RustBracketKind | undefined;
}

export interface RustFoundBracket {
	readonly range: RustTextRange;
	readonly bracket: RustBracketKind;
}

export interface RustCustomLineHeight {
	readonly decorationId: number;
	readonly startLineNumber: number;
	readonly endLineNumber: number;
	readonly lineHeight: number;
}

/** `LinesLayout` with numeric whitespace and decoration ids; whitespace changes apply on `commitWhitespaceChanges`. */
export interface RustLinesLayout {
	/** The letter VS Code's whitespace ids of this layout start with. */
	readonly whitespaceIdPrefix: string;
	/** Changes exactly when `getCustomLineHeights` does. */
	readonly customLineHeightsGeneration: number;
	setDefaultLineHeight(lineHeight: number): void;
	setPadding(paddingTop: number, paddingBottom: number): void;
	onFlushed(lineCount: number, customLineHeights: readonly RustCustomLineHeight[]): void;
	insertOrChangeCustomLineHeight(decorationId: number, startLineNumber: number, endLineNumber: number, lineHeight: number): void;
	removeCustomLineHeight(decorationId: number): void;
	insertWhitespace(afterLineNumber: number, ordinal: number, heightInPx: number, minWidth: number): number;
	changeOneWhitespace(id: number, newAfterLineNumber: number, newHeight: number): void;
	removeWhitespace(id: number): void;
	commitWhitespaceChanges(): void;
	onLinesDeleted(fromLineNumber: number, toLineNumber: number): void;
	onLinesInserted(fromLineNumber: number, toLineNumber: number): void;
	getLinesTotalHeight(): number;
	getWhitespaceAccumulatedHeightBeforeLineNumber(lineNumber: number): number;
	getVerticalOffsetForLineNumber(lineNumber: number, includeViewZones?: boolean): number;
	getVerticalOffsetAfterLineNumber(lineNumber: number, includeViewZones?: boolean): number;
	getLineHeightForLineNumber(lineNumber: number): number;
	getCustomLineHeights(): { lineNumber: number; height: number }[];
	getWhitespaceMinWidth(): number;
	isAfterLines(verticalOffset: number): boolean;
	isInTopPadding(verticalOffset: number): boolean;
	isInBottomPadding(verticalOffset: number): boolean;
	getLineNumberAtOrAfterVerticalOffset(verticalOffset: number): number;
	getLinesViewportData(verticalOffset1: number, verticalOffset2: number): { readonly bigNumbersDelta: number; readonly startLineNumber: number; readonly endLineNumber: number; readonly relativeVerticalOffset: number[]; readonly centeredLineNumber: number; readonly completelyVisibleStartLineNumber: number; readonly completelyVisibleEndLineNumber: number; readonly lineHeight: number };
	getWhitespaceAtVerticalOffset(verticalOffset: number): { readonly id: number; readonly afterLineNumber: number; readonly verticalOffset: number; readonly height: number } | null;
	getWhitespaceViewportData(verticalOffset1: number, verticalOffset2: number): { readonly id: number; readonly afterLineNumber: number; readonly verticalOffset: number; readonly height: number }[];
	getWhitespaces(): { readonly id: number; readonly afterLineNumber: number; readonly ordinal: number; readonly height: number; readonly minWidth: number }[];
	dispose(): void;
}

/** What indent guides read of a model besides its text. */
export interface RustIndentGuidesOptions {
	readonly tabSize: number;
	readonly indentSize: number;
	readonly offSide: boolean;
}

/** A document's tree-sitter tokens by offset (`TokenStore`); where VS Code's reads its model's value length, it takes it. */
export interface RustTreeSitterTokenStore {
	/** `{ length, height, token?, tokenQuality?, children? }` per node, read out for tests. */
	readonly root: RustTokenStoreNode;
	buildStore(tokens: readonly RustTokenUpdate[], tokenQuality: number, valueLength: number): void;
	update(length: number, tokens: readonly RustTokenUpdate[], tokenQuality: number): void;
	delete(length: number, startOffset: number, valueLength: number): void;
	getTokenAt(offset: number): RustTokenUpdate | undefined;
	getTokensInRange(startOffsetInclusive: number, endOffsetExclusive: number): RustTokenUpdate[];
	getLineTokens(lineStartOffset: number, lineEndOffset: number): Uint32Array;
	markForRefresh(startOffsetInclusive: number, endOffsetExclusive: number): void;
	rangeHasTokens(startOffsetInclusive: number, endOffsetExclusive: number, minimumTokenQuality: number): boolean;
	rangeNeedsRefresh(startOffsetInclusive: number, endOffsetExclusive: number): boolean;
	getNeedsRefresh(valueLength: number): { startOffset: number; endOffset: number }[];
	deepCopy(): RustTreeSitterTokenStore;
	dispose(): void;
}

export interface RustTokenUpdate {
	readonly startOffsetInclusive: number;
	readonly length: number;
	readonly token: number;
}

export interface RustTokenStoreNode {
	readonly length: number;
	readonly height: number;
	readonly token?: number;
	readonly tokenQuality?: number;
	readonly children?: readonly RustTokenStoreNode[];
}

/** A line's syntax tokens, VS Code's packed `[endOffset, metadata]` pairs; language ids are the codec's numeric ids. */
export interface RustContiguousTokensStore {
	readonly hasTokens: boolean;
	flush(): void;
	getTokens(lineIndex: number): Uint32Array | undefined;
	/** Empty for an empty line, `undefined` when never tokenized; absent from older builds. */
	getRawLineTokens?(lineIndex: number): Uint32Array | undefined;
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
	/** Like `compute` for lines of `textBuffer`, read in place; absent in packages older than this method. */
	computeForBuffer?(options: RustLineBreaksOptions, textBuffer: RustTextBuffer, requests: readonly (Omit<RustLineBreaksRequest, 'lineText'> & { readonly lineNumber: number })[]): (RustLineBreaksResult | null)[];
	dispose(): void;
}

export interface RustTextRange {
	readonly startLineNumber: number;
	readonly startColumn: number;
	readonly endLineNumber: number;
	readonly endColumn: number;
}

export interface RustTextBufferBuilder {
	acceptChunk(chunk: string): void;
	finish(normalizeEOL?: boolean): RustTextBufferFactory;
}

export interface RustTextBufferFactory {
	/** `defaultEOL`: 1 for `\n`, 2 for `\r\n`, used when the text has no line breaks. */
	create(defaultEOL: 1 | 2): RustTextBuffer;
	getFirstLineText(limit: number): string;
}

/** A piece tree; `eol` arguments are 0 (as the text has them), 1 (`\n`) or 2 (`\r\n`). */
export interface RustTextBuffer {
	equals(other: RustTextBuffer): boolean;
	/** Absent in older packages. */
	guessIndentation?(defaultTabSize: number, defaultInsertSpaces: boolean): { tabSize: number; insertSpaces: boolean };
	/** `GuidesTextModelPart.getLinesIndentGuides` over the buffer; absent in older packages. */
	getLinesIndentGuides?(startLineNumber: number, endLineNumber: number, options: RustIndentGuidesOptions): Uint32Array;
	/** `GuidesTextModelPart.getActiveIndentGuide` over the buffer; absent in older packages. */
	getActiveIndentGuide?(lineNumber: number, minLineNumber: number, maxLineNumber: number, options: RustIndentGuidesOptions): { startLineNumber: number; endLineNumber: number; indent: number };
	/** A `WordOperations`/`WordPartOperations` operation by number (see `RustCursorWordOperation`); absent from older builds. */
	cursorWordOperation?(operation: number, wordSeparators: string, args: ArrayLike<number>, autoClosingPairs?: readonly string[]): Float64Array;
	/** `DeleteOperations.deleteLeft`/`deleteRight`: `[shouldPushStackElementBefore, ...per selection [hasCommand, range]]`; absent from older builds. */
	cursorDeleteOperation?(left: boolean, config: RustCursorConfig, prevEditOperationType: number, selections: Float64Array, autoClosedCharacters: Float64Array): Float64Array;
	mightContainRTL(): boolean;
	mightContainUnusualLineTerminators(): boolean;
	resetMightContainUnusualLineTerminators(): void;
	mightContainNonBasicASCII(): boolean;
	getBOM(): string;
	getEOL(): 1 | 2;
	setEOL(eol: 1 | 2): void;
	getOffsetAt(lineNumber: number, column: number): number;
	getPositionAt(offset: number): { readonly lineNumber: number; readonly column: number };
	getRangeAt(offset: number, length: number): RustTextRange;
	/** `getRangeAt(start, end - start)` of each `[start, end]` offset pair, four numbers per range; absent from older builds. */
	getRangesAt?(offsets: Float64Array): Float64Array;
	getValueInRange(range: RustTextRange, eol: 0 | 1 | 2): string;
	getValueLengthInRange(range: RustTextRange, eol: 0 | 1 | 2): number;
	getCharacterCountInRange(range: RustTextRange, eol: 0 | 1 | 2): number;
	getLength(): number;
	getLineCount(): number;
	getLinesContent(startLineNumber?: number, endLineNumber?: number): string[];
	getLineContent(lineNumber: number): string;
	getCharCode(offset: number): number;
	getLineLength(lineNumber: number): number;
	getLineFirstNonWhitespaceColumn(lineNumber: number): number;
	getLineLastNonWhitespaceColumn(lineNumber: number): number;
	getNearestChunk(offset: number): string;
	createSnapshot(preserveBOM: boolean): { read(): string | null };
	applyEdits(edits: readonly { readonly range: RustTextRange; readonly text: string | null; readonly forceMoveMarkers: boolean; readonly isAutoWhitespaceEdit: boolean; readonly isTracked: boolean }[], recordTrimAutoWhitespace: boolean, computeUndoEdits: boolean): {
		readonly reverseEdits: readonly { readonly index: number; readonly range: RustTextRange; readonly text: string; readonly oldPosition: number; readonly newPosition: number; readonly newText: string }[] | null;
		readonly changes: readonly { readonly range: RustTextRange; readonly rangeOffset: number; readonly rangeLength: number; readonly text: string; readonly forceMoveMarkers: boolean }[];
		readonly trimAutoWhitespaceLineNumbers: number[] | null;
	};
	dispose(): void;
}

/**
 * Three interval trees sharing one node arena: tree 0 holds decorations not in the overview
 * ruler, tree 1 those in it and tree 2 those with injected text. Queries return
 * `[nodeId, start, end]` triples in tree order.
 */
export interface RustDecorationsTrees {
	/** `key`: the options key (`decorationOptionsKeys`), which older builds ignore. */
	insert(tree: number, start: number, end: number, ownerId: number, options: number, versionId: number, key?: number): number;
	remove(tree: number, node: number, versionId: number): void;
	resolve(tree: number, node: number, versionId: number): void;
	readonly resolvedStart: number;
	readonly resolvedEnd: number;
	setOptions(node: number, options: number, key?: number): void;
	intervalSearch(treeMask: number, start: number, end: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, versionId: number, onlyMarginDecorations: boolean): Float64Array;
	search(treeMask: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, versionId: number, onlyMarginDecorations: boolean): Float64Array;
	collectNodesFromOwner(ownerId: number): Uint32Array;
	collectNodesPostOrder(): Uint32Array;
	acceptReplace(offset: number, length: number, textLength: number, forceMoveMarkers: boolean): void;
	acceptEOLChange(nodes: Uint32Array, starts: Float64Array, ends: Float64Array, versionId: number): void;
	dispose(): void;
}

export interface RustViewLinesSettings extends RustLineBreaksOptions {
	readonly wrappingStrategy: 'simple' | 'advanced';
}

/** The fields of injected text options that projecting reads; results hand back the host's own objects. */
export interface RustInjectedText {
	readonly content: string;
	readonly widthInEm?: number;
	readonly cursorStops?: number | null;
}

/** A model line's line breaks, shaped like `ModelLineProjectionData`. */
export interface RustViewLineBreaks<T extends RustInjectedText> {
	readonly injectionOffsets: readonly number[] | null;
	readonly injectionOptions: readonly T[] | null;
	readonly breakOffsets: readonly number[];
	readonly breakOffsetsVisibleColumn: readonly number[];
	readonly wrappedTextIndentLength: number;
}

/** Inclusive 1-based view lines. */
export interface RustViewLinesEvent {
	readonly fromLineNumber: number;
	readonly toLineNumber: number;
}

export interface RustViewLineData<T extends RustInjectedText> {
	readonly content: string;
	readonly continuesWithWrappedLine: boolean;
	readonly minColumn: number;
	readonly maxColumn: number;
	readonly startVisibleColumn: number;
	/** Packed `[endOffset, metadata]` pairs; end offsets are `int32` bits, negative past stale tokens like `SliceLineTokens`'. */
	readonly tokens: Uint32Array;
	/** The injected texts on the line, to style if their options have an `inlineClassName`. */
	readonly inlineDecorations: readonly { readonly viewLineNumber: number; readonly startColumn: number; readonly endColumn: number; readonly options: T; readonly isWidthOnly: boolean }[] | null;
}

/** The tokens a batch of view lines reads, from the host's tokenization. */
export interface RustViewLinesTokens<T extends RustInjectedText> {
	/** A model line's packed `[endOffset, metadata]` pairs. */
	getLineTokens(lineNumber: number): Uint32Array;
	/** `[length, metadata]` pairs, or `null` for one default token. */
	getInjectedTextTokens(options: T): ArrayLike<number> | null;
}

/**
 * The view model lines behind a view model and the tokens they read, for a renderer of the same
 * `@vscode/editor-view` module to read in place.
 */
export interface RustViewLinesSource<T extends RustInjectedText = RustInjectedText> {
	readonly lines: RustViewModelLines<T>;
	readonly tokens: RustViewLinesTokens<T>;
	/** The decorations of the lines' text model, when the Rust editor core keeps them. */
	readonly decorations?: RustDecorationsTrees;
}

/**
 * `ViewModelLinesFromProjectedModel` over a Rust text buffer. Conversions publish their result in the
 * `result` getters: a position's line and column, a range's start and end.
 */
export interface RustViewModelLines<T extends RustInjectedText> {
	readonly resultLineNumber: number;
	readonly resultColumn: number;
	readonly resultEndLineNumber: number;
	readonly resultEndColumn: number;
	setTextBuffer(textBuffer: RustTextBuffer): void;
	setTabSize(tabSize: number): boolean;
	setWrappingSettings(settings: RustViewLinesSettings, equalFontInfo: boolean): 'unchanged' | 'changed' | 'onlyWrappingColumnChanged';
	takeLineBreaks(): ({ readonly injectionOffsets: number[] | null; readonly injectionOptions: T[] | null; readonly breakOffsets: number[]; readonly breakOffsetsVisibleColumn: number[]; readonly wrappedTextIndentLength: number } | null)[];
	constructLines(versionId: number, lineBreaks: readonly (RustViewLineBreaks<T> | null)[], hiddenAreas: readonly RustTextRange[]): void;
	onModelFlushed(versionId: number, lineBreaks: readonly (RustViewLineBreaks<T> | null)[]): void;
	setHiddenAreas(ranges: readonly RustTextRange[], currentHiddenAreas: readonly RustTextRange[]): RustTextRange[] | null;
	modelPositionIsVisible(modelLineNumber: number, modelColumn: number): boolean;
	getModelLineViewLineCount(modelLineNumber: number): number;
	onModelLinesDeleted(versionId: number | null, fromLineNumber: number, toLineNumber: number): RustViewLinesEvent | null;
	onModelLinesInserted(versionId: number | null, fromLineNumber: number, toLineNumber: number, lineBreaks: readonly (RustViewLineBreaks<T> | null)[]): RustViewLinesEvent | null;
	onModelLineChanged(versionId: number | null, lineNumber: number, lineBreaks: RustViewLineBreaks<T> | null): {
		readonly lineMappingChanged: boolean;
		readonly changed: { readonly fromLineNumber: number; readonly count: number } | null;
		readonly inserted: RustViewLinesEvent | null;
		readonly deleted: RustViewLinesEvent | null;
	};
	acceptVersionId(versionId: number): void;
	getViewLineCount(): number;
	getActiveIndentGuideModelLines(viewLineNumber: number, minLineNumber: number, maxLineNumber: number): { readonly lineNumber: number; readonly minLineNumber: number; readonly maxLineNumber: number };
	getViewLinesIndentGuides(viewStartLineNumber: number, viewEndLineNumber: number, getModelIndentGuides: (startLineNumber: number, endLineNumber: number) => readonly number[]): number[];
	getViewLineInfosGroupedByModelRanges(viewStartLineNumber: number, viewEndLineNumber: number): { readonly modelRange: RustTextRange; readonly viewLines: readonly { readonly modelLineNumber: number; readonly wrappedLineIndex: number; readonly minColumn: number; readonly maxColumn: number }[] }[];
	/** Per position: `[outputLineIndex, column]` within its model line's view lines, then its view `[lineNumber, column]`. */
	getViewPositionsOfModelPositions(modelLineNumbers: ArrayLike<number>, modelColumns: ArrayLike<number>): Float64Array;
	getViewLineContent(viewLineNumber: number): string;
	/** `strings.getCharContainingOffset` on a view line at `column`: the start column and text of that character; absent from older builds. */
	getViewLineCharContainingColumn?(viewLineNumber: number, column: number): [startColumn: number, text: string];
	getViewLineLength(viewLineNumber: number): number;
	getViewLineMinColumn(viewLineNumber: number): number;
	getViewLineMaxColumn(viewLineNumber: number): number;
	getViewLineContinuesWithWrappedLine(viewLineNumber: number): boolean;
	getViewLinesData(viewStartLineNumber: number, viewEndLineNumber: number, needed: readonly boolean[], tokens: RustViewLinesTokens<T>): (RustViewLineData<T> | null)[];
	/** The metadata of the token at `column` of a view line, as its `getViewLinesData` tokens find it; absent from older builds. */
	getViewLineTokenMetadataAt?(viewLineNumber: number, column: number, tokens: RustViewLinesTokens<T>): number;
	convertViewPositionToModelPosition(viewLineNumber: number, viewColumn: number): void;
	convertViewRangeToModelRange(viewRange: RustTextRange): void;
	validateViewPosition(viewLineNumber: number, viewColumn: number, expectedModelPosition: { readonly lineNumber: number; readonly column: number }): void;
	validateViewRange(viewRange: RustTextRange, expectedModelRange: RustTextRange): void;
	convertModelPositionToViewPosition(modelLineNumber: number, modelColumn: number, affinity: number, allowZeroLineNumber: boolean, belowHiddenRanges: boolean): void;
	convertModelRangeToViewRange(modelRange: RustTextRange, affinity: number): void;
	getViewLineNumberOfModelPosition(modelLineNumber: number, modelColumn: number): number;
	/** `getViewLineNumberOfModelPosition` of each position, in one call; absent from older builds. */
	getViewLineNumbersOfModelPositions?(modelLineNumbers: ArrayLike<number>, modelColumns: ArrayLike<number>): Int32Array;
	/**
	 * `ViewModel.getAllOverviewRulerDecorations` over `trees`, the decorations of these lines' model: groups
	 * of one color id each, holding `[lane, startLine, endLine]` view line triples. A decoration shows by its
	 * options key, which `resolve` resolves once (`null` for keys that don't show) until
	 * `clearOverviewRulerPaints`. Absent from older builds.
	 */
	getOverviewRulerDecorations?(
		trees: RustDecorationsTrees,
		ownerId: number,
		filterOutValidation: boolean,
		filterFontDecorations: boolean,
		versionId: number,
		resolve: (key: number) => { colorId: number; zIndex: number; lane: number } | null,
	): { colorId: number; zIndex: number; data: number[] }[];
	clearOverviewRulerPaints?(): void;
	/** The view ranges of decorations' model ranges, as the view model's decorations compute them, in one call; absent from older builds. */
	convertModelDecorationRangesToViewRanges?(ranges: Float64Array, wholeLine: Uint8Array): Float64Array;
	/** One range from column 1 if the view range has no hidden lines, else the ranges of its visible stretches. */
	getDecorationsModelRanges(viewRange: RustTextRange): RustTextRange | RustTextRange[];
	getInjectedTextAt(viewLineNumber: number, viewColumn: number): T | null;
	normalizePosition(viewLineNumber: number, viewColumn: number, affinity: number): void;
	getLineIndentColumn(viewLineNumber: number): number;
	/** A `CursorMoveCommands` command by number, over these lines (see `RustCursorMoveCommand`); absent from older builds. */
	cursorMoveCommand?(command: number, config: RustCursorConfig, cursors: Float64Array, args: ArrayLike<number>, host: RustCursorViewHost): Float64Array | undefined;
	/** A `ColumnSelection` operation by number, over these lines; absent from older builds. */
	columnSelect?(command: number, config: RustCursorConfig, args: ArrayLike<number>, host: RustCursorViewHost): Float64Array;
	dispose(): void;
}
