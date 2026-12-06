/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../base/common/errors.js';
import { IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { WrappingIndent } from '../config/editorOptions.js';
import { FontInfo } from '../config/fontInfo.js';
import { ILanguageIdCodec } from '../languages.js';
import { ResolvedLanguageConfiguration } from '../languages/languageConfigurationRegistry.js';
import { DefaultEndOfLine, ITextBuffer, ITextBufferBuilder, ITextModel } from '../model.js';
import { ILineBreaksComputerFactory } from '../modelLineProjectionData.js';
import { ContiguousTokensStore, IContiguousTokensStore } from '../tokens/contiguousTokensStore.js';
import { ISparseTokensStore, SparseTokensStore } from '../tokens/sparseTokensStore.js';
import { IViewModelLines } from '../viewModel/viewModelLines.js';
import { IBracketPairsTree } from './bracketPairsTextModelPart/bracketPairsTree/bracketPairsTree.js';
import { DecorationsTrees, IDecorationsTrees } from './decorationsTrees.js';
import { PieceTreeTextBuffer } from './pieceTreeTextBuffer/pieceTreeTextBuffer.js';
import { PieceTreeTextBufferBuilder } from './pieceTreeTextBuffer/pieceTreeTextBufferBuilder.js';
import { ITokenStore, TokenStore } from './tokens/treeSitter/tokenStore.js';
import { CustomLineHeightData } from '../viewLayout/lineHeights.js';
import { ILinesLayout, LinesLayout } from '../viewLayout/linesLayout.js';

/**
 * The data structures behind text models and view models: VS Code's own, or the
 * Rust/WASM ones of the optional `@vscode/editor-view` package.
 */
export interface IEditorCore {
	readonly id: string;
	createTextBufferBuilder(): ITextBufferBuilder;
	isOwnTextBuffer(textBuffer: ITextBuffer): boolean;
	createDecorationsTrees(): IDecorationsTrees;
	createContiguousTokensStore(languageIdCodec: ILanguageIdCodec): IContiguousTokensStore;
	createSparseTokensStore(languageIdCodec: ILanguageIdCodec): ISparseTokensStore;
	/** Soft wrapping for monospace text breaking around the given characters; without it, VS Code's own wraps. */
	createMonospaceLineBreaksComputerFactory?(breakBeforeChars: string, breakAfterChars: string): ILineBreaksComputerFactory;
	/** View model lines of a model whose text buffer is this core's; without it, VS Code's own project the lines. */
	createViewModelLines?(editorId: number, model: ITextModel, domLineBreaksComputerFactory: ILineBreaksComputerFactory, monospaceLineBreaksComputerFactory: ILineBreaksComputerFactory, fontInfo: FontInfo, tabSize: number, wrappingStrategy: 'simple' | 'advanced', wrappingColumn: number, wrappingIndent: WrappingIndent, wordBreak: 'normal' | 'keepAll', wrapOnEscapedLineFeeds: boolean, useTwoCellFullwidthCharacters: boolean): IViewModelLines;
	/** Tree-sitter tokens of `textModel`; without it, VS Code's own store holds them. */
	createTreeSitterTokenStore?(textModel: ITextModel): ITokenStore;
	/** A view's vertical layout; without it, VS Code's own lays out the lines. */
	createLinesLayout?(lineCount: number, defaultLineHeight: number, paddingTop: number, paddingBottom: number, customLineHeightData: CustomLineHeightData[]): ILinesLayout;
	/**
	 * The bracket pairs of `textModel`, or `undefined` if its text buffer is not this core's; without it,
	 * VS Code's own tree holds them.
	 */
	createBracketPairsTree?(textModel: ITextModel, languageIdCodec: ILanguageIdCodec, getLanguageConfiguration: (languageId: string) => ResolvedLanguageConfiguration): IBracketPairsTree | undefined;
}

export const typeScriptEditorCore: IEditorCore = {
	id: 'typescript',
	createTextBufferBuilder: () => new PieceTreeTextBufferBuilder(),
	isOwnTextBuffer: textBuffer => textBuffer instanceof PieceTreeTextBuffer,
	createDecorationsTrees: () => new DecorationsTrees(),
	createContiguousTokensStore: languageIdCodec => new ContiguousTokensStore(languageIdCodec),
	createSparseTokensStore: languageIdCodec => new SparseTokensStore(languageIdCodec),
	createTreeSitterTokenStore: textModel => new TokenStore(textModel),
};

/**
 * A tree-sitter token store of the active core. Stores keep their tokens when the core changes: they read
 * only offsets and lengths of their model, which every core's buffers give alike.
 */
export function createTreeSitterTokenStore(textModel: ITextModel): ITokenStore {
	return getEditorCore().createTreeSitterTokenStore?.(textModel) ?? new TokenStore(textModel);
}

/**
 * A view's vertical layout from the active core. A layout keeps its core when the core changes: it holds no
 * text, and its whitespace ids are its own.
 */
export function createLinesLayout(lineCount: number, defaultLineHeight: number, paddingTop: number, paddingBottom: number, customLineHeightData: CustomLineHeightData[]): ILinesLayout {
	return getEditorCore().createLinesLayout?.(lineCount, defaultLineHeight, paddingTop, paddingBottom, customLineHeightData)
		?? new LinesLayout(lineCount, defaultLineHeight, paddingTop, paddingBottom, customLineHeightData);
}

/**
 * Holds editor core data structures and moves them to another core when the active one changes.
 */
export interface IEditorCoreUser {
	switchEditorCore(core: IEditorCore): void;
}

let activeEditorCore: IEditorCore = typeScriptEditorCore;
const editorCoreUsers = new Set<IEditorCoreUser>();

export function getEditorCore(): IEditorCore {
	return activeEditorCore;
}

/**
 * Make `core` the one new data structures come from, and move every registered user's to it.
 */
export function setEditorCore(core: IEditorCore): void {
	if (core === activeEditorCore) {
		return;
	}
	activeEditorCore = core;
	for (const user of [...editorCoreUsers]) {
		try {
			user.switchEditorCore(core);
		} catch (err) {
			onUnexpectedError(err);
		}
	}
}

export function registerEditorCoreUser(user: IEditorCoreUser): IDisposable {
	editorCoreUsers.add(user);
	return toDisposable(() => editorCoreUsers.delete(user));
}

export function createTextBufferBuilder(): ITextBufferBuilder {
	return activeEditorCore.createTextBufferBuilder();
}

/**
 * A buffer of `core` holding exactly `textBuffer`'s text, BOM and EOL.
 */
export function convertTextBuffer(textBuffer: ITextBuffer, core: IEditorCore, defaultEOL: DefaultEndOfLine): { textBuffer: ITextBuffer; disposable: IDisposable } {
	const builder = core.createTextBufferBuilder();
	const snapshot = textBuffer.createSnapshot(true);
	let chunk: string | null;
	while ((chunk = snapshot.read()) !== null) {
		builder.acceptChunk(chunk);
	}
	const result = builder.finish().create(defaultEOL);
	const eol = textBuffer.getEOL();
	if (result.textBuffer.getEOL() !== eol) {
		// Text without line breaks takes the default EOL instead.
		result.textBuffer.setEOL(eol as '\r\n' | '\n');
	}
	if (!textBuffer.mightContainUnusualLineTerminators()) {
		result.textBuffer.resetMightContainUnusualLineTerminators();
	}
	return result;
}
