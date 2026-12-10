/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CallbackIterable } from '../../../../base/common/arrays.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IPosition, Position } from '../../core/position.js';
import { Range } from '../../core/range.js';
import { ResolvedLanguageConfiguration } from '../../languages/languageConfigurationRegistry.js';
import { ILanguageIdCodec } from '../../languages.js';
import { ClosingBracketKind, OpeningBracketKind } from '../../languages/supports/languageBracketsConfiguration.js';
import { ITextModel } from '../../model.js';
import { BracketInfo, BracketPairWithMinIndentationInfo, IFoundBracket } from '../../textModelBracketPairs.js';
import { BracketGuideOptions, IndentGuide, IndentGuideHorizontalLine } from '../../textModelGuides.js';
import { IModelContentChangedEvent, IModelTokensChangedEvent } from '../../textModelEvents.js';
import { BackgroundTokenizationState } from '../../tokenizationTextModelPart.js';
import { IBracketPairsTree } from '../bracketPairsTextModelPart/bracketPairsTree/bracketPairsTree.js';
import { RustBracketKind, RustBracketPairsTree as RustTree, RustContiguousTokensStore as RustContiguous, RustEditorCore, RustSparseTokensStore as RustSparse, RustTextBuffer as RustBuffer, RustTextRange } from './rustEditorCoreTypes.js';
import { RustTextBuffer } from './rustTextBuffer.js';
import { RustContiguousTokensStore, RustSparseTokensStore } from './rustTokensStores.js';

function toRange(range: RustTextRange): Range {
	return new Range(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn);
}

const bracketGuideClassNames: string[] = [];

/** `BracketPairGuidesClassNames`' class name of a level, with the active class name if `active`. */
function bracketGuideClassName(level: number, active: boolean): string {
	const index = 2 * level + (active ? 1 : 0);
	return bracketGuideClassNames[index] ??= `bracket-indent-guide lvl-${level}${active ? ' indent-active' : ''}`;
}

interface IRustLineTokensStores {
	readonly syntax: RustContiguous;
	readonly semantic: RustSparse;
}

/** The Rust stores of the model's line tokens, if its line tokens come from Rust stores. */
function rustLineTokensStores(textModel: ITextModel): IRustLineTokensStores | undefined {
	const stores = textModel.tokenization.getLineTokensStores();
	return stores && stores.syntax instanceof RustContiguousTokensStore && stores.semantic instanceof RustSparseTokensStore
		? { syntax: stores.syntax.store, semantic: stores.semantic.store }
		: undefined;
}

/**
 * The bracket pair tree of a text model with a Rust text buffer, held by the Rust editor core. Bracket kinds are
 * the ones of each language's `bracketsNew` when the tree first read the language's brackets: a change of its
 * configuration rebuilds the tree (see `didLanguageChange`). When the model's line tokens come from the core's
 * token stores, the tree reads them there; otherwise it asks the model for each line's tokens.
 */
export class RustBracketPairsTree extends Disposable implements IBracketPairsTree {

	private readonly _onDidChange = this._register(new Emitter<void>());
	public readonly onDidChange = this._onDidChange.event;

	private readonly _tree: RustTree;
	private readonly _bracketKinds = new Map<number, { readonly opening: readonly OpeningBracketKind[]; readonly closing: readonly ClosingBracketKind[] }>();
	private _tokenStores: IRustLineTokensStores | undefined;

	/** A tree over `textModel`, which must have a Rust text buffer. */
	constructor(
		core: Required<Pick<RustEditorCore, 'createBracketPairsTree'>>,
		private readonly _textModel: ITextModel,
		private readonly _languageIdCodec: ILanguageIdCodec,
		getLanguageConfiguration: (languageId: string) => ResolvedLanguageConfiguration,
	) {
		super();
		const tokenization = _textModel.tokenization;
		const tokenStores = rustLineTokensStores(_textModel);
		this._tree = core.createBracketPairsTree((_textModel.getTextBuffer() as RustTextBuffer).buffer, {
			getLineTokens: lineNumber => tokenization.getLineTokens(lineNumber).getRawTokens(),
			getLanguageBrackets: languageId => {
				const configuration = getLanguageConfiguration(_languageIdCodec.decodeLanguageId(languageId));
				this._bracketKinds.set(languageId, { opening: configuration.bracketsNew.openingBrackets, closing: configuration.bracketsNew.closingBrackets });
				return { brackets: configuration.underlyingConfig.brackets, colorizedBracketPairs: configuration.underlyingConfig.colorizedBracketPairs };
			},
		}, {
			languageId: _languageIdCodec.encodeLanguageId(_textModel.getLanguageId()),
			tabSize: _textModel.getOptions().tabSize,
			hasTokens: tokenization.hasTokens,
			backgroundTokenizationCompleted: tokenization.backgroundTokenizationState === BackgroundTokenizationState.Completed,
			tokenStores,
		});
		this._tokenStores = this._tree.setTokenStores ? tokenStores : undefined;
		this._register(toDisposable(() => this._tree.dispose()));
	}

	/** Whether the tree reads line tokens from the core's token stores rather than asking the model for each line. */
	public get readsTokenStores(): boolean {
		return this._tokenStores !== undefined;
	}

	/** Points the tree at the model's current token stores, which it replaces when its tokenization changes. */
	private _syncTokenStores(): void {
		if (!this._tree.setTokenStores || !this._tree.clearTokenStores) {
			return;
		}
		const stores = rustLineTokensStores(this._textModel);
		if (stores?.syntax === this._tokenStores?.syntax && stores?.semantic === this._tokenStores?.semantic) {
			return;
		}
		this._tokenStores = stores;
		if (stores) {
			this._tree.setTokenStores(stores.syntax, stores.semantic);
		} else {
			this._tree.clearTokenStores();
		}
	}

	/** The model's buffer, with the tree reading the model's current token stores; not a Rust buffer only while the model moves to another core, which rebuilds the tree. */
	private _buffer(): RustBuffer | undefined {
		const buffer = this._textModel.getTextBuffer();
		if (!(buffer instanceof RustTextBuffer)) {
			return undefined;
		}
		this._syncTokenStores();
		return buffer.buffer;
	}

	private _bracketKind(kind: RustBracketKind): OpeningBracketKind | ClosingBracketKind {
		const kinds = this._bracketKinds.get(kind.languageId)!;
		return kind.isOpeningBracket ? kinds.opening[kind.index] : kinds.closing[kind.index];
	}

	public didLanguageChange(languageId: string): boolean {
		return this._tree.didLanguageChange(this._languageIdCodec.encodeLanguageId(languageId));
	}

	public handleDidChangeBackgroundTokenizationState(): void {
		const completed = this._textModel.tokenization.backgroundTokenizationState === BackgroundTokenizationState.Completed;
		if (this._tree.handleDidChangeBackgroundTokenizationState(completed)) {
			this._onDidChange.fire();
		}
	}

	public handleDidChangeTokens({ ranges }: IModelTokensChangedEvent): void {
		if (this._tree.handleDidChangeTokens(ranges)) {
			this._onDidChange.fire();
		}
	}

	public handleContentChanged(change: IModelContentChangedEvent): void {
		this._tree.handleContentChanged(change.changes);
	}

	public getBracketsInRange(range: Range, onlyColorizedBrackets: boolean): CallbackIterable<BracketInfo> {
		const buffer = this._buffer();
		if (!buffer) {
			return CallbackIterable.empty;
		}
		const brackets = this._tree.getBracketsInRange(buffer, range, onlyColorizedBrackets);
		return new CallbackIterable(cb => {
			for (const bracket of brackets) {
				if (!cb(new BracketInfo(toRange(bracket.range), bracket.nestingLevel, bracket.nestingLevelOfEqualBracketType, bracket.isInvalid))) {
					return;
				}
			}
		});
	}

	public getBracketPairsInRange(range: Range, includeMinIndentation: boolean): CallbackIterable<BracketPairWithMinIndentationInfo> {
		const buffer = this._buffer();
		if (!buffer) {
			return CallbackIterable.empty;
		}
		const pairs = this._tree.getBracketPairsInRange(buffer, range, includeMinIndentation);
		return new CallbackIterable(cb => {
			for (const pair of pairs) {
				const node = {
					openingBracket: { bracketInfo: this._bracketKind(pair.openingBracket) },
					closingBracket: pair.closingBracket ? { bracketInfo: this._bracketKind(pair.closingBracket) } : null,
				};
				const info = new BracketPairWithMinIndentationInfo(
					toRange(pair.range),
					toRange(pair.openingBracketRange),
					pair.closingBracketRange && toRange(pair.closingBracketRange),
					pair.nestingLevel,
					pair.nestingLevelOfEqualBracketType,
					node,
					pair.minVisibleColumnIndentation,
				);
				if (!cb(info)) {
					return;
				}
			}
		});
	}

	public hasUnmatchedClosingBracketAfter(position: Position, openingBracket: OpeningBracketKind): boolean {
		const buffer = this._buffer();
		if (!buffer) {
			return false;
		}
		const languageId = this._languageIdCodec.encodeLanguageId(openingBracket.languageId);
		const hasAccurateTokens = this._textModel.tokenization.hasAccurateTokensForLine(this._textModel.getLineCount());
		return this._tree.hasUnmatchedClosingBracketAfter(buffer, position, languageId, openingBracket.bracketText, hasAccurateTokens);
	}

	public getFirstBracketAfter(position: Position): IFoundBracket | null {
		const buffer = this._buffer();
		const found = buffer && this._tree.getFirstBracketAfter(buffer, position);
		return found ? { range: toRange(found.range), bracketInfo: this._bracketKind(found.bracket) } : null;
	}

	public getFirstBracketBefore(position: Position): IFoundBracket | null {
		const buffer = this._buffer();
		const found = buffer && this._tree.getFirstBracketBefore(buffer, position);
		return found ? { range: toRange(found.range), bracketInfo: this._bracketKind(found.bracket) } : null;
	}

	public getLinesBracketGuides(startLineNumber: number, endLineNumber: number, activePosition: IPosition | null, options: BracketGuideOptions): IndentGuide[][] | undefined {
		const buffer = this._tree.getLinesBracketGuides && this._buffer();
		if (!buffer) {
			return undefined;
		}
		const modelOptions = this._textModel.getOptions();
		const guides = this._tree.getLinesBracketGuides!(buffer, startLineNumber, endLineNumber, activePosition, {
			includeInactive: options.includeInactive,
			horizontalGuides: options.horizontalGuides,
			highlightActive: options.highlightActive,
			tabSize: modelOptions.tabSize,
			independentColorPoolPerBracketType: modelOptions.bracketPairColorizationOptions.independentColorPoolPerBracketType,
		});
		return guides.map(line => line.map(guide => new IndentGuide(
			guide.visibleColumn,
			guide.column,
			bracketGuideClassName(guide.level, guide.active),
			guide.horizontalLine && new IndentGuideHorizontalLine(guide.horizontalLine.top, guide.horizontalLine.endColumn),
			guide.forWrappedLinesAfterColumn,
			guide.forWrappedLinesBeforeOrAtColumn,
		)));
	}
}
