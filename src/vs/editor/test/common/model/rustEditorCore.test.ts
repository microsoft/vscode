/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { env } from '../../../../base/common/process.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AccessibilitySupport } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { TestColorTheme, TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { IEditorConfiguration } from '../../../common/config/editorConfiguration.js';
import { ConfigurationChangedEvent, EditorFontLigatures, EditorFontVariations, EditorOption, editorOptionsRegistry, FindComputedEditorOptionValueById, IComputedEditorOptions, IEditorOptions, IEnvironmentalOptions } from '../../../common/config/editorOptions.js';
import { FontInfo } from '../../../common/config/fontInfo.js';
import { Position } from '../../../common/core/position.js';
import { IRange, Range } from '../../../common/core/range.js';
import { Selection } from '../../../common/core/selection.js';
import { getMapForWordSeparators } from '../../../common/core/wordCharacterClassifier.js';
import { ColumnSelection, IColumnSelectResult } from '../../../common/cursor/cursorColumnSelection.js';
import { DeleteOperations } from '../../../common/cursor/cursorDeleteOperations.js';
import { CursorMove, CursorMoveCommands } from '../../../common/cursor/cursorMoveCommands.js';
import { DeleteWordContext, WordNavigationType, WordOperations, WordPartOperations } from '../../../common/cursor/cursorWordOperations.js';
import { EditOperationType, IColumnSelectData, PartialCursorState, SingleCursorState } from '../../../common/cursorCommon.js';
import { ICommand } from '../../../common/editorCommon.js';
import { MetadataConsts, StandardTokenType } from '../../../common/encodedTokenAttributes.js';
import { EncodedTokenizationResult, IState, ITokenizationSupport, TokenizationRegistry } from '../../../common/languages.js';
import { ILanguageService } from '../../../common/languages/language.js';
import { ILanguageConfigurationService } from '../../../common/languages/languageConfigurationRegistry.js';
import { ClosingBracketKind, OpeningBracketKind } from '../../../common/languages/supports/languageBracketsConfiguration.js';
import { EndOfLinePreference, EndOfLineSequence, IIdentifiedSingleEditOperation, IModelDecorationOptions, IModelDeltaDecoration, InjectedTextCursorStops, InjectedTextOptions, ITextModel, OverviewRulerLane, PositionAffinity, TrackedRangeStickiness } from '../../../common/model.js';
import { EditorTheme } from '../../../common/editorTheme.js';
import { getEditorCore, IEditorCore, setEditorCore, typeScriptEditorCore } from '../../../common/model/editorCore.js';
import { loadRustEditorCore } from '../../../common/model/rustEditorCore/rustEditorCore.js';
import { RustBracketPairsTree } from '../../../common/model/rustEditorCore/rustBracketPairsTree.js';
import { RustTextBuffer } from '../../../common/model/rustEditorCore/rustTextBuffer.js';
import { ModelDecorationOptions, TextModel } from '../../../common/model/textModel.js';
import { decorationOptionsKeys } from '../../../common/model/rustEditorCore/rustDecorationKeys.js';
import { isModelDecorationVisible } from '../../../common/viewModel/viewModelDecoration.js';
import { resolveAmdNodeModulePath } from '../../../../amdX.js';
import { ITokenStore, LeafNode, ListNode, TokenQuality, TokenStore, TokenUpdate } from '../../../common/model/tokens/treeSitter/tokenStore.js';
import { CustomLineHeightData } from '../../../common/viewLayout/lineHeights.js';
import { ILinesLayout, LinesLayout } from '../../../common/viewLayout/linesLayout.js';
import { HorizontalGuidesState } from '../../../common/textModelGuides.js';
import { IFoundBracket } from '../../../common/textModelBracketPairs.js';
import { BackgroundTokenizationState } from '../../../common/tokenizationTextModelPart.js';
import { IViewLineTokens, TokenArray, TokenInfo } from '../../../common/tokens/lineTokens.js';
import { SparseMultilineTokens } from '../../../common/tokens/sparseMultilineTokens.js';
import { IViewWhitespaceViewportData, ViewLineData } from '../../../common/viewModel.js';
import { InlineDecoration } from '../../../common/viewModel/inlineDecorations.js';
import { MonospaceLineBreaksComputerFactory } from '../../../common/viewModel/monospaceLineBreaksComputer.js';
import { ViewModel } from '../../../common/viewModel/viewModelImpl.js';
import { IViewModelLines } from '../../../common/viewModel/viewModelLines.js';
import { TestLanguageConfigurationService } from '../modes/testLanguageConfigurationService.js';
import { createModelServices, createTextModel, instantiateTextModel } from '../testTextModel.js';

// `VSCODE_TEST_EDITOR_CORE=rust` runs every suite of the test run on the Rust editor core.
if (env.VSCODE_TEST_EDITOR_CORE === 'rust') {
	suiteSetup(async () => setEditorCore(await loadRustEditorCore()));
	suiteTeardown(() => setEditorCore(typeScriptEditorCore));
}

/** Deterministic random numbers, so a failing run can be replayed. */
function createRandom(seed: number) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		int: (max: number) => Math.floor(next() * max),
		pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
		chance: (p: number) => next() < p,
	};
}

type Random = ReturnType<typeof createRandom>;

const TEXTS = ['', 'a', 'xy', ' ', '\t', '\n', '\r\n', '\r', 'hello\nworld', '😀', '\uD83D', 'é\n\n', 'abc abc'];

function randomRange(random: Random, model: TextModel): Range {
	const lineCount = model.getLineCount();
	const startLine = 1 + random.int(lineCount);
	const endLine = startLine + random.int(lineCount - startLine + 1);
	const startColumn = 1 + random.int(model.getLineMaxColumn(startLine));
	const endColumn = startLine === endLine
		? startColumn + random.int(model.getLineMaxColumn(endLine) - startColumn + 1)
		: 1 + random.int(model.getLineMaxColumn(endLine));
	return new Range(startLine, startColumn, endLine, endColumn);
}

/** Non-overlapping ranges, in random order. */
function randomEdits(random: Random, model: TextModel, texts: readonly string[] = TEXTS): IIdentifiedSingleEditOperation[] {
	const edits: IIdentifiedSingleEditOperation[] = [];
	for (let i = 1 + random.int(4); i > 0; i--) {
		const range = randomRange(random, model);
		if (edits.every(edit => !Range.areIntersectingOrTouching(edit.range, range))) {
			edits.push({ range, text: random.pick(texts), forceMoveMarkers: random.chance(0.2) });
		}
	}
	return edits;
}

function randomOptions(random: Random): IModelDecorationOptions {
	return {
		description: 'test',
		stickiness: random.pick([TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges, TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges, TrackedRangeStickiness.GrowsOnlyWhenTypingBefore, TrackedRangeStickiness.GrowsOnlyWhenTypingAfter]),
		className: random.pick([undefined, 'squiggly-error', 'squiggly-warning', 'some-class']),
		glyphMarginClassName: random.chance(0.2) ? 'glyph' : undefined,
		overviewRuler: random.chance(0.3) ? { color: 'red', position: 1 } : undefined,
		after: random.chance(0.15) ? { content: 'after' } : undefined,
		before: random.chance(0.1) ? { content: 'before' } : undefined,
		showIfCollapsed: random.chance(0.5),
		collapseOnReplaceEdit: random.chance(0.2),
	};
}

/** Everything observable about a model, with decoration ids replaced by their creation index. */
function observe(model: TextModel, ids: string[], random: Random) {
	const index = new Map(ids.map((id, i) => [id, i]));
	const describe = (decorations: { id: string; range: Range }[]) => decorations.map(d => `${index.get(d.id)}${d.range}`).sort();
	const lineCount = model.getLineCount();
	const range = randomRange(random, model);
	const offset = random.int(model.getValueLength() + 1);
	const line = 1 + random.int(lineCount);
	return {
		value: model.getValue(undefined, true),
		eol: model.getEOL(),
		lines: model.getLinesContent(),
		length: model.getValueLength(),
		inRange: [model.getValueInRange(range, EndOfLinePreference.LF), model.getValueInRange(range, EndOfLinePreference.CRLF), model.getValueLengthInRange(range), model.getCharacterCountInRange(range)],
		positions: [model.getPositionAt(offset).toString(), model.getOffsetAt(range.getStartPosition())],
		line: [model.getLineFirstNonWhitespaceColumn(line), model.getLineLastNonWhitespaceColumn(line), model.getLineMaxColumn(line)],
		find: [
			model.findMatches('a', false, false, true, null, true).map(m => m.range.toString()),
			model.findMatches('b+c', true, false, false, null, true).map(m => m.range.toString()),
		],
		all: describe(model.getAllDecorations()),
		inRangeDecorations: describe(model.getDecorationsInRange(new Range(1, 1, Math.max(1, lineCount >> 1), 1))),
		ownerOne: describe(model.getAllDecorations(1, true)),
		overviewRuler: describe(model.getOverviewRulerDecorations()),
		margin: describe(model.getAllMarginDecorations()),
		injected: describe(model.getInjectedTextDecorations()),
	};
}

/** The monospace font the browser tests' `TestConfiguration` reads. */
const TEST_FONT_INFO = new FontInfo({
	pixelRatio: 1, fontFamily: 'mockFont', fontWeight: 'normal', fontSize: 14, fontFeatureSettings: EditorFontLigatures.OFF, fontVariationSettings: EditorFontVariations.OFF,
	lineHeight: 19, letterSpacing: 1.5, isMonospace: true, typicalHalfwidthCharacterWidth: 10, typicalFullwidthCharacterWidth: 20, canUseHalfwidthRightwardsArrow: true,
	spaceWidth: 10, middotWidth: 10, wsmiddotWidth: 10, maxDigitWidth: 10,
}, true);

class TestComputedEditorOptions implements IComputedEditorOptions {
	private readonly _values: unknown[] = [];

	public get<T extends EditorOption>(id: T): FindComputedEditorOptionValueById<T> {
		return this._values[id] as FindComputedEditorOptionValueById<T>;
	}

	public set(id: EditorOption, value: unknown): void {
		this._values[id] = value;
	}
}

function computeEditorOptions(options: IEditorOptions): TestComputedEditorOptions {
	const environment: IEnvironmentalOptions = {
		memory: null, outerWidth: 1000, outerHeight: 1000, fontInfo: TEST_FONT_INFO, extraEditorClassName: '', isDominatedByLongLines: false, viewLineCount: 1,
		lineNumbersDigitCount: 1, emptySelectionClipboard: true, pixelRatio: 1, tabFocusMode: false, inputMode: 'insert', accessibilitySupport: AccessibilitySupport.Unknown,
		glyphMarginDecorationLaneCount: 1, editContextSupported: true,
	};
	const result = new TestComputedEditorOptions();
	for (const option of editorOptionsRegistry) {
		const value = option.name === '_never_' ? undefined : (options as Record<string, unknown>)[option.name];
		result.set(option.id, option.compute(environment, result, option.validate(value)));
	}
	return result;
}

/**
 * Editor options computed like the browser tests' `TestConfiguration` computes them, without a DOM, for view models
 * in this common test.
 */
class TestEditorConfiguration extends Disposable implements IEditorConfiguration {
	public readonly isSimpleWidget = false;
	public readonly contextMenuId = MenuId.EditorContext;
	public readonly editorViewBackgrounds = undefined;
	private readonly _onDidChange = this._register(new Emitter<ConfigurationChangedEvent>());
	public readonly onDidChangeFast = this._onDidChange.event;
	public readonly onDidChange = this._onDidChange.event;
	public options: TestComputedEditorOptions;

	constructor(private _rawOptions: IEditorOptions) {
		super();
		this.options = computeEditorOptions(_rawOptions);
	}

	public getRawOptions(): IEditorOptions {
		return this._rawOptions;
	}

	public updateOptions(newOptions: Readonly<IEditorOptions>): void {
		const oldOptions = this.options;
		this._rawOptions = { ...this._rawOptions, ...newOptions };
		this.options = computeEditorOptions(this._rawOptions);
		const changed: boolean[] = [];
		for (const option of editorOptionsRegistry) {
			changed[option.id] = !equals(oldOptions.get(option.id), this.options.get(option.id));
		}
		this._onDidChange.fire(new ConfigurationChangedEvent(changed));
	}

	public observeContainer(): void { }
	public setIsDominatedByLongLines(): void { }
	public setModelLineCount(): void { }
	public setViewLineCount(): void { }
	public setReservedHeight(): void { }
	public setGlyphMarginDecorationLaneCount(): void { }
}

function createViewModel(model: TextModel, configuration: IEditorConfiguration, languageConfigurationService: ILanguageConfigurationService): ViewModel {
	const lineBreaksComputerFactory = MonospaceLineBreaksComputerFactory.create(configuration.options);
	return new ViewModel(1, configuration, model, lineBreaksComputerFactory, lineBreaksComputerFactory, null!, languageConfigurationService, new TestThemeService(), {
		setVisibleLines: () => { },
	}, {
		batchChanges: callback => callback(),
	});
}

/** `core` counting the view model lines it creates. */
function countingViewModelLines(core: IEditorCore): { core: IEditorCore; readonly created: number; readonly lines: IViewModelLines | undefined } {
	const result: { core: IEditorCore; created: number; lines: IViewModelLines | undefined } = {
		created: 0,
		lines: undefined,
		core: {
			...core,
			createViewModelLines: (...args: Parameters<NonNullable<IEditorCore['createViewModelLines']>>) => {
				result.created++;
				return result.lines = core.createViewModelLines!(...args);
			},
		},
	};
	return result;
}

const VIEW_TEXTS = ['', ' ', '\t', 'ab', 'word ', '{', '}', '(x)', '😀', '\uD83D', 'e\u0301', '👨\u200D👩\u200D👧', '中文字', ' a long line of words that wraps ', '\n', '\n\t', '\r\n  '];

function randomViewText(random: Random): string {
	return Array.from({ length: 2 + random.int(12) }, () => random.pick(VIEW_TEXTS)).join('');
}

function randomTokenMetadata(random: Random): number {
	return (((1 + random.int(8)) << MetadataConsts.FOREGROUND_OFFSET) | MetadataConsts.SEMANTIC_USE_FOREGROUND) >>> 0;
}

function randomInjectedText(random: Random): InjectedTextOptions {
	return {
		content: random.pick(['', 'x', ' hint ', '😀', 'injected words']),
		inlineClassName: random.chance(0.7) ? 'injected' : undefined,
		inlineClassNameAffectsLetterSpacing: random.chance(0.3),
		cursorStops: random.chance(0.4) ? random.pick([InjectedTextCursorStops.Both, InjectedTextCursorStops.Right, InjectedTextCursorStops.Left, InjectedTextCursorStops.None]) : undefined,
		widthInEm: random.chance(0.3) ? random.int(3) : undefined,
		tokens: random.chance(0.3) ? TokenArray.create([new TokenInfo(1 + random.int(3), randomTokenMetadata(random)), new TokenInfo(1 + random.int(5), randomTokenMetadata(random))]) : undefined,
	};
}

/** Decoration options of the paints the GPU view resolves, and of the paint it draws itself. */
const PAINTED_DECORATIONS: IModelDecorationOptions[] = [
	{ description: 'background', className: 'paint-background', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
	{ description: 'border', className: 'paint-border', isWholeLine: true, zIndex: 3 },
	{ description: 'find', className: 'findMatch', showIfCollapsed: true },
	{ description: 'folding', className: 'paint-background', shouldFillLineOnLineBreak: true, firstLineDecorationClassName: 'codicon-folding-expanded', isWholeLine: true },
	{ description: 'line number', lineNumberClassName: 'line-number' },
	{ description: 'inline', inlineClassName: 'inline-paint', className: 'not-painted' },
	{ description: 'hidden in comments', className: 'paint-background', hideInCommentTokens: true },
	{ description: 'before', beforeContentClassName: 'before-content', isWholeLine: true },
];

/** The content paint the GPU view would resolve each class to. */
const CLASS_PAINTS: Record<string, { styleId: number; kinds: ({ kind: 'background'; color: number } | { kind: 'border'; color: number; style: 'solid'; width: number })[] }> = {
	'paint-background': { styleId: 1, kinds: [{ kind: 'background', color: 0x11223344 }] },
	'paint-border': { styleId: 2, kinds: [{ kind: 'border', color: 0x55667788, style: 'solid', width: 2 }, { kind: 'background', color: 0x99aabbcc }] },
	'findMatch': { styleId: 3, kinds: [{ kind: 'background', color: 0xddeeff00 }] },
};

function paintsDecorationItself(options: IModelDecorationOptions): boolean {
	return !!(options.firstLineDecorationClassName || options.lineNumberClassName || options.inlineClassName || options.beforeContentClassName || options.afterContentClassName);
}

/** The `@vscode/editor-view` renderer, as the in-place decoration paint test drives it. */
interface HeadlessEditorView {
	syncDecorations(
		trees: unknown,
		source: unknown,
		query: { viewRange: IRange; ownerId: number; filterOutValidation: boolean; filterFontDecorations: boolean; versionId: number },
		resolvePaint: (key: number) => object | null,
		isVisible: (range: IRange, hideIn: { comments: boolean; strings: boolean }) => boolean,
	): { records: { range: IRange; key: number }[]; modelRanges: IRange[] };
	debugDecorations(): { id: number }[];
	dispose(): void;
}

async function createHeadlessEditorView(): Promise<HeadlessEditorView> {
	const url = resolveAmdNodeModulePath('@vscode/editor-view', 'dist/index.js');
	const module = await import(/* webpackIgnore: true */ /* @vite-ignore */ `${url}`) as { EditorView: { createHeadless(options: object): Promise<HeadlessEditorView> } };
	return module.EditorView.createHeadless({
		config: { fontFamily: 'monospace', fontSize: 14, lineHeight: 19, background: 0x1e1e1eff, foreground: 0xd4d4d4ff, gutterWidth: 60 },
		rasterProvider: (request: { text: string }) => {
			const width = Math.max(1, [...request.text].length) * 8;
			return { width, height: 14, bearingX: 0, bearingY: 14, advance: width, format: 'a8', pixels: new Uint8Array(width * 14) };
		},
	});
}

/** One semantic token on some lines, as quads for `SparseMultilineTokens.create(1, ...)`. */
function randomSemanticTokens(random: Random, model: TextModel): number[] {
	const quads: number[] = [];
	for (let lineNumber = 1; lineNumber <= model.getLineCount(); lineNumber++) {
		const length = model.getLineLength(lineNumber);
		if (length > 0 && random.chance(0.5)) {
			const start = random.int(length);
			quads.push(lineNumber - 1, start, start + 1 + random.int(length - start), randomTokenMetadata(random));
		}
	}
	return quads;
}

const BRACKET_TEXTS = ['', 'x', ' ', '\t', '\n', '\r\n', '\n\t', '{', '}', '(', ')', '[', ']', '<', '>', '{\n\t', '\n}', '"', '//', '/*', '*/', '`', 'begin', 'END', 'f(a[1])', '😀'];

/**
 * Tokens for the bracket pair tests: brackets in strings (`"…"`), line comments and block comments, which span
 * lines, do not count; text between backticks is the inner language. Background tokenization finishes when the
 * test calls the model's `finish`.
 */
function bracketsTokenizationSupport(outerLanguageId: number, innerLanguageId: number, finish: Map<ITextModel, () => void>): ITokenizationSupport {
	class State implements IState {
		constructor(public readonly inComment: boolean) { }
		clone(): IState {
			return this;
		}
		equals(other: IState): boolean {
			return other instanceof State && other.inComment === this.inComment;
		}
	}
	const metadata = (languageId: number, type: StandardTokenType) => (languageId << MetadataConsts.LANGUAGEID_OFFSET) | (type << MetadataConsts.TOKEN_TYPE_OFFSET) | MetadataConsts.BALANCED_BRACKETS_MASK;
	return {
		getInitialState: () => new State(false),
		tokenize: () => { throw new Error('Method not implemented.'); },
		tokenizeEncoded: (line: string, _hasEOL: boolean, state: IState): EncodedTokenizationResult => {
			let inComment = (state as State).inComment;
			const tokens: number[] = [];
			let i = 0;
			while (i < line.length) {
				const start = i;
				let languageId = outerLanguageId;
				let type = StandardTokenType.Other;
				if (inComment || line.startsWith('/*', i)) {
					const end = line.indexOf('*/', inComment ? i : i + 2);
					inComment = end < 0;
					i = end < 0 ? line.length : end + 2;
					type = StandardTokenType.Comment;
				} else if (line.startsWith('//', i)) {
					i = line.length;
					type = StandardTokenType.Comment;
				} else if (line[i] === '"' || line[i] === '`') {
					const end = line.indexOf(line[i], i + 1);
					i = end < 0 ? line.length : end + 1;
					if (line[start] === '"') {
						type = StandardTokenType.String;
					} else {
						languageId = innerLanguageId;
					}
				} else {
					while (i < line.length && line[i] !== '"' && line[i] !== '`' && !line.startsWith('//', i) && !line.startsWith('/*', i)) {
						i++;
					}
				}
				tokens.push(start, metadata(languageId, type));
			}
			return new EncodedTokenizationResult(new Uint32Array(tokens), [], new State(inComment));
		},
		createBackgroundTokenizer: (textModel, store) => {
			finish.set(textModel, () => store.backgroundTokenizationFinished());
			return { dispose: () => finish.delete(textModel), requestTokens: () => { } };
		},
	};
}

/** The whole model and a random range of lines, as bracket guides are asked for. */
function guideLines(random: Random, model: TextModel): [number, number][] {
	const lineCount = model.getLineCount();
	const start = 1 + random.int(lineCount);
	return [[1, lineCount], [start, start + random.int(lineCount - start + 1)]];
}

/** Everything the bracket pairs part answers about a model. */
function observeBrackets(model: TextModel, random: Random) {
	const kind = (k: OpeningBracketKind | ClosingBracketKind | undefined) => k && `${k.languageId}:${k.bracketText}:${k.isOpeningBracket}`;
	const found = (f: IFoundBracket | null) => f && `${f.range} ${kind(f.bracketInfo)}`;
	const range = randomRange(random, model);
	const position = randomRange(random, model).getStartPosition();
	return {
		tokens: Array.from({ length: model.getLineCount() }, (_, i) => model.tokenization.getLineTokens(i + 1)).map(describeTokens),
		brackets: model.bracketPairs.getBracketsInRange(model.getFullModelRange(), random.chance(0.5))
			.map(b => `${b.range} ${b.nestingLevel} ${b.nestingLevelOfEqualBracketType} ${b.isInvalid}`).toArray(),
		pairs: model.bracketPairs.getBracketPairsInRangeWithMinIndentation(range)
			.map(p => `${p.range} ${p.openingBracketRange} ${p.closingBracketRange} ${p.nestingLevel} ${p.nestingLevelOfEqualBracketType} ${p.minVisibleColumnIndentation} ${kind(p.openingBracketInfo)} ${kind(p.closingBracketInfo)} ${p.closingBracketInfo?.closes(p.openingBracketInfo)}`).toArray(),
		match: String(model.bracketPairs.matchBracket(position)),
		matchUp: String(model.bracketPairs.findMatchingBracketUp(random.pick(['}', ')', 'end']), position)),
		previous: found(model.bracketPairs.findPrevBracket(position)),
		next: found(model.bracketPairs.findNextBracket(position)),
		enclosing: String(model.bracketPairs.findEnclosingBrackets(position)),
		unmatched: model.bracketPairs.hasUnmatchedClosingBracketAfter(position, random.pick(['{', '(', 'begin'])),
		guides: JSON.stringify(guideLines(random, model).map(([start, end]) => model.guides.getLinesBracketGuides(start, end, random.chance(0.8) ? position : null, {
			highlightActive: random.chance(0.5),
			horizontalGuides: random.pick([HorizontalGuidesState.Disabled, HorizontalGuidesState.EnabledForActive, HorizontalGuidesState.Enabled]),
			includeInactive: random.chance(0.7),
		}))),
	};
}

function describeTokens(tokens: IViewLineTokens): string {
	const parts: string[] = [];
	for (let i = 0; i < tokens.getCount(); i++) {
		parts.push(`${tokens.getEndOffset(i)}:${tokens.getMetadata(i)}`);
	}
	return parts.join(',');
}

function describeInlineDecorations(decorations: readonly InlineDecoration[] | null): string[] {
	return (decorations ?? []).map(d => `${d.range}${d.inlineClassName}:${d.type}`);
}

function describeViewLine(data: ViewLineData | null) {
	return data && {
		content: data.content,
		continuesWithWrappedLine: data.continuesWithWrappedLine,
		minColumn: data.minColumn,
		maxColumn: data.maxColumn,
		startVisibleColumn: data.startVisibleColumn,
		tokens: describeTokens(data.tokens),
		inlineDecorations: describeInlineDecorations(data.inlineDecorations),
	};
}

/** Everything observable about a view model's lines: their data and guides, and conversions of random positions. */
function observeViewLines(viewModel: ViewModel, random: Random) {
	const model = viewModel.model;
	const converter = viewModel.coordinatesConverter;
	const lineCount = viewModel.getLineCount();
	const modelLineCount = model.getLineCount();
	const randomModelPosition = () => {
		const lineNumber = random.int(modelLineCount + 2);
		return new Position(lineNumber, random.int(model.getLineMaxColumn(Math.min(Math.max(1, lineNumber), modelLineCount)) + 2));
	};
	const randomViewPosition = () => {
		const lineNumber = 1 + random.int(lineCount);
		return new Position(lineNumber, 1 + random.int(viewModel.getLineMaxColumn(lineNumber)));
	};
	const randomAffinity = () => random.pick([PositionAffinity.Left, PositionAffinity.Right, PositionAffinity.None, PositionAffinity.LeftOfInjectedText, PositionAffinity.RightOfInjectedText]);
	// VS Code's TypeScript throws for a position below hidden ranges when no line below it is visible.
	const hasVisibleLineFrom = (lineNumber: number) => {
		for (let l = Math.min(Math.max(1, lineNumber), modelLineCount); l <= modelLineCount; l++) {
			if (converter.modelPositionIsVisible(new Position(l, 1))) {
				return true;
			}
		}
		return false;
	};

	const conversions: string[] = [];
	for (let i = 0; i < 8; i++) {
		const modelPosition = randomModelPosition();
		const viewPosition = randomViewPosition();
		const modelLineNumber = 1 + random.int(modelLineCount);
		const belowHiddenRanges = random.chance(0.5) && hasVisibleLineFrom(modelPosition.lineNumber);
		conversions.push([
			converter.convertModelPositionToViewPosition(modelPosition, randomAffinity(), random.chance(0.5), belowHiddenRanges),
			converter.convertModelRangeToViewRange(Range.fromPositions(modelPosition, randomModelPosition()), randomAffinity()),
			converter.convertViewPositionToModelPosition(viewPosition),
			converter.convertViewRangeToModelRange(Range.fromPositions(viewPosition, randomViewPosition())),
			converter.validateViewPosition(viewPosition, model.validatePosition(randomModelPosition())),
			converter.validateViewRange(Range.fromPositions(viewPosition), model.validateRange(Range.fromPositions(randomModelPosition(), randomModelPosition()))),
			converter.modelPositionIsVisible(modelPosition),
			converter.getModelLineViewLineCount(modelPosition.lineNumber),
			converter.getViewLineNumberOfModelPosition(modelLineNumber, 1 + random.int(model.getLineMaxColumn(modelLineNumber))),
			viewModel.normalizePosition(viewPosition, randomAffinity()),
			viewModel.getInjectedTextAt(viewPosition)?.options.content,
			viewModel.getLineIndentColumn(viewPosition.lineNumber),
		].join(' '));
	}

	const batchStart = 1 + random.int(lineCount);
	const batchEnd = batchStart + random.int(lineCount - batchStart + 1);
	const needed = Array.from({ length: batchEnd - batchStart + 1 }, () => random.chance(0.7));
	const bracketGuideOptions = { includeInactive: true, horizontalGuides: HorizontalGuidesState.Enabled, highlightActive: true };
	return {
		lineCount,
		lines: Array.from({ length: lineCount }, (_, i) => describeViewLine(viewModel.getViewLineData(i + 1))),
		batch: viewModel.getMinimapLinesRenderingData(batchStart, batchEnd, needed).data.map(describeViewLine),
		rendering: Array.from({ length: lineCount }, (_, i) => {
			const data = viewModel.getViewLineRenderingData(i + 1);
			return `${data.content}|${describeTokens(data.tokens)}|${describeInlineDecorations(data.inlineDecorations)}`;
		}),
		conversions,
		hiddenAreas: viewModel.getHiddenAreas().map(String),
		// VS Code's TypeScript leaves out view lines no model line covers (trailing injected text); Rust gives them 0.
		indentGuides: Array.from(viewModel.getLinesIndentGuides(1, lineCount), indent => indent ?? 0),
		activeIndentGuide: viewModel.getActiveIndentGuide(1 + random.int(lineCount), 1, lineCount),
		bracketGuides: JSON.stringify(viewModel.getBracketGuidesInRangeByLine(1, lineCount, randomViewPosition(), bracketGuideOptions)),
		decorations: viewModel.getDecorationsInViewport(new Range(1, 1, lineCount, viewModel.getLineMaxColumn(lineCount))).map(d => `${d.range}${d.options.description}`).sort(),
		overviewRuler: viewModel.getAllOverviewRulerDecorations(new EditorTheme(new TestColorTheme())).map(group => `${group.color}:${group.data.join(',')}`),
		// What a rendered cursor reads at a column of each line.
		cursorCharacters: Array.from({ length: lineCount }, (_, i) => {
			const column = 1 + random.int(viewModel.getLineMaxColumn(i + 1));
			return `${column} ${viewModel.getLineCharContainingColumn(i + 1, column).join(':')} ${viewModel.getLineTokenMetadataAt(i + 1, column)}`;
		}),
	};
}

suite('Rust editor core', () => {

	ensureNoDisposablesAreLeakedInTestSuite();
	let core: IEditorCore | undefined;

	suiteSetup(async function () {
		try {
			core = await loadRustEditorCore();
		} catch {
			// @vscode/editor-view is optional; Code - OSS does not have it.
			this.skip();
		}
	});

	test('runs the test run on the Rust editor core when asked', function () {
		if (env.VSCODE_TEST_EDITOR_CORE !== 'rust') {
			this.skip();
		}
		assert.strictEqual(getEditorCore().id, 'rust');
		const model = createTextModel('text');
		assert.ok(model.getTextBuffer() instanceof RustTextBuffer);
		model.dispose();
	});

	test('a model made from a buffer factory of another core takes the active core', () => {
		const builder = typeScriptEditorCore.createTextBufferBuilder();
		builder.acceptChunk('a file read\r\nwhile the core loaded');
		const factory = builder.finish();
		const previous = getEditorCore();
		setEditorCore(core!);
		try {
			const model = createTextModel(factory);
			assert.ok(model.getTextBuffer() instanceof RustTextBuffer);
			assert.deepStrictEqual([model.getValue(), model.getEOL()], ['a file read\r\nwhile the core loaded', '\r\n']);
			model.dispose();
		} finally {
			setEditorCore(previous);
		}
	});

	test('models match VS Code\'s through random edits', () => {
		for (let seed = 1; seed <= 80; seed++) {
			const random = createRandom(seed);
			const text = Array.from({ length: 1 + random.int(8) }, () => random.pick(TEXTS)).join('');
			const models = [createTextModel(text), createTextModel(text)];
			models[0].switchEditorCore(typeScriptEditorCore);
			models[1].switchEditorCore(core!);
			const ids: string[][] = [[], []];
			const log: string[] = [];
			const both = (action: (model: TextModel, ids: string[], i: number) => void) => models.forEach((model, i) => action(model, ids[i], i));

			for (let step = 0; step < 60; step++) {
				const action = random.int(8);
				log.push(`${step}: action ${action}`);
				if (action === 0) {
					const decorations: IModelDeltaDecoration[] = Array.from({ length: 1 + random.int(4) }, () => ({ range: randomRange(random, models[0]), options: randomOptions(random) }));
					const ownerId = random.int(3);
					const removed = ids[0].map((_, i) => i).filter(() => random.chance(0.3));
					both((model, modelIds, i) => {
						const added = model.deltaDecorations(removed.map(r => modelIds[r]), decorations, ownerId);
						ids[i] = modelIds.map((id, r) => removed.includes(r) ? '' : id).concat(added);
					});
				} else if (action <= 2) {
					const edits = randomEdits(random, models[0]);
					let rejected = false;
					try {
						models[0].applyEdits(edits);
					} catch {
						// Validation can move random ranges onto each other (off surrogate pairs).
						rejected = true;
					}
					if (!rejected) {
						models[1].applyEdits(edits);
					}
				} else if (action === 3 && ids[0].length) {
					const i = random.int(ids[0].length);
					const options = randomOptions(random);
					both((model, modelIds) => model.changeDecorations(accessor => accessor.changeDecorationOptions(modelIds[i], options)));
				} else if (action === 4 && ids[0].length) {
					const i = random.int(ids[0].length);
					const range = randomRange(random, models[0]);
					both((model, modelIds) => model.changeDecorations(accessor => accessor.changeDecoration(modelIds[i], range)));
				} else if (action === 5) {
					const eol = random.pick([EndOfLineSequence.LF, EndOfLineSequence.CRLF]);
					both(model => model.setEOL(eol));
				} else if (action === 6) {
					both(model => model.undo());
				} else {
					both(model => model.redo());
				}
				const seedOf = random.int(1 << 30);
				const [expected, actual] = models.map((model, i) => observe(model, ids[i], createRandom(seedOf)));
				assert.deepStrictEqual(actual, expected, `seed ${seed}, step ${step}\n${log.slice(-6).join('\n')}`);
			}
			models.forEach(model => model.dispose());
		}
	});

	test('view model lines match VS Code\'s through random edits, wrapping, hidden areas and injected text', () => {
		const seen = { wrappedLines: 0, injectedTexts: 0, hiddenAreas: 0, overviewRulerGroups: 0 };
		for (let seed = 1; seed <= 60; seed++) {
			const modelStore = new DisposableStore();
			const viewStore = new DisposableStore();
			try {
				const random = createRandom(seed);
				const instantiationService = createModelServices(modelStore);
				const languageId = 'rustEditorCoreTest';
				modelStore.add(instantiationService.get(ILanguageService).registerLanguage({ id: languageId }));
				const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
				modelStore.add(languageConfigurationService.register(languageId, { brackets: [['{', '}'], ['(', ')']] }));

				const text = randomViewText(random);
				const options: IEditorOptions = {
					wordWrap: 'wordWrapColumn',
					wordWrapColumn: 4 + random.int(30),
					wrappingIndent: random.pick(['none', 'same', 'indent', 'deepIndent'] as const),
				};
				const models = [0, 1].map(() => modelStore.add(instantiateTextModel(instantiationService, text, languageId)));
				const configurations = models.map(() => viewStore.add(new TestEditorConfiguration(options)));
				const viewModels = models.map((model, i) => viewStore.add(createViewModel(model, configurations[i], languageConfigurationService)));
				const rust = countingViewModelLines(core!);
				models[0].switchEditorCore(typeScriptEditorCore);
				models[1].switchEditorCore(rust.core);
				assert.strictEqual(rust.created, 1, 'the view model moved to the Rust view model lines');

				const injectedIds: string[][] = [[], []];
				const rulerIds: string[][] = [[], []];
				const log: string[] = [];
				const both = (action: (model: TextModel, i: number) => void) => models.forEach(action);

				for (let step = 0; step < 40; step++) {
					const action = random.int(9);
					log.push(`${step}: action ${action}`);
					if (action <= 1) {
						const edits = randomEdits(random, models[0], VIEW_TEXTS);
						let rejected = false;
						try {
							models[0].applyEdits(edits);
						} catch {
							// Validation can move random ranges onto each other (off surrogate pairs).
							rejected = true;
						}
						if (!rejected) {
							models[1].applyEdits(edits);
						}
					} else if (action === 2) {
						const wordWrapColumn = 4 + random.int(30);
						configurations.forEach(configuration => configuration.updateOptions({ wordWrapColumn }));
					} else if (action === 3) {
						const change: IEditorOptions = random.pick<IEditorOptions>([
							{ wrappingIndent: random.pick(['none', 'same', 'indent', 'deepIndent'] as const) },
							{ wordWrap: random.pick(['off', 'wordWrapColumn'] as const) },
							{ wrappingStrategy: random.pick(['simple', 'advanced'] as const) },
							{ wordBreak: random.pick(['normal', 'keepAll'] as const) },
						]);
						configurations.forEach(configuration => configuration.updateOptions(change));
					} else if (action === 4) {
						const tabSize = 1 + random.int(8);
						both(model => model.updateOptions({ tabSize }));
					} else if (action === 5) {
						const lineCount = models[0].getLineCount();
						const ranges = Array.from({ length: random.int(3) }, () => {
							const startLineNumber = 1 + random.int(lineCount);
							return new Range(startLineNumber, 1, startLineNumber + random.int(3), 1);
						});
						if (random.chance(0.1)) {
							ranges.push(new Range(1, 1, lineCount, 1));
						}
						viewModels.forEach(viewModel => viewModel.setHiddenAreas(ranges));
					} else if (action === 6) {
						const decorations: IModelDeltaDecoration[] = Array.from({ length: random.int(3) }, () => ({
							range: Range.fromPositions(randomRange(random, models[0]).getStartPosition()),
							options: {
								description: 'injected',
								before: random.chance(0.5) ? randomInjectedText(random) : undefined,
								after: random.chance(0.5) ? randomInjectedText(random) : undefined,
							},
						}));
						// Overview ruler decorations over two more lines than each, without drawing more random
						// numbers, which would change the scenarios of every later step.
						const lineCount = models[0].getLineCount();
						const rulerDecorations: IModelDeltaDecoration[] = decorations.map(({ range, options }) => ({
							range: new Range(range.startLineNumber, range.startColumn, Math.min(lineCount, range.startLineNumber + 2), 1),
							options: {
								description: 'ruler',
								isWholeLine: !options.before,
								overviewRuler: { color: options.before ? 'red' : 'blue', position: options.after ? OverviewRulerLane.Left : OverviewRulerLane.Center },
							},
						}));
						both((model, i) => rulerIds[i] = model.deltaDecorations(rulerIds[i], rulerDecorations));
						const removed = injectedIds[0].map((_, i) => i).filter(() => random.chance(0.4));
						both((model, i) => {
							const added = model.deltaDecorations(removed.map(r => injectedIds[i][r]), decorations);
							injectedIds[i] = injectedIds[i].filter((_, r) => !removed.includes(r)).concat(added);
						});
					} else if (action === 7) {
						const quads = randomSemanticTokens(random, models[0]);
						both(model => model.tokenization.setSemanticTokens(quads.length ? [SparseMultilineTokens.create(1, new Uint32Array(quads))] : null, true));
					} else {
						const which = random.int(3);
						const newText = randomViewText(random);
						both(model => which === 0 ? model.undo() : which === 1 ? model.redo() : model.setValue(newText));
						// A new value comes in a buffer of the active core; move each model back to its core.
						models[0].switchEditorCore(typeScriptEditorCore);
						models[1].switchEditorCore(rust.core);
					}
					const seedOf = random.int(1 << 30);
					const [expected, actual] = viewModels.map(viewModel => observeViewLines(viewModel, createRandom(seedOf)));
					assert.deepStrictEqual(actual, expected, `seed ${seed}, step ${step}\n${log.slice(-6).join('\n')}`);
					seen.wrappedLines += actual.lines.filter(line => line?.continuesWithWrappedLine).length;
					seen.injectedTexts += actual.lines.filter(line => line?.inlineDecorations.length).length;
					seen.hiddenAreas += actual.hiddenAreas.length;
					seen.overviewRulerGroups += actual.overviewRuler.length;
				}
				const rustLines = rust.lines!;
				assert.ok(rustLines.getViewLineCharContainingColumn?.(1, 1) && rustLines.getViewLineTokenMetadataAt?.(1, 1) !== undefined, 'the Rust view lines answer what a rendered cursor reads');
				assert.ok(rustLines.getOverviewRulerDecorations?.(1, false, false, new TestColorTheme()), 'the Rust view lines compute the overview ruler');
			} finally {
				viewStore.dispose();
				modelStore.dispose();
			}
		}
		assert.ok(seen.wrappedLines > 0 && seen.injectedTexts > 0 && seen.hiddenAreas > 0 && seen.overviewRulerGroups > 0, JSON.stringify(seen));
	});

	test('the renderer paints decorations from the Rust trees as the view model gives them', async function () {
		const view = await createHeadlessEditorView();
		const seen = { content: 0, records: 0, multiRange: 0, hidden: 0 };
		for (let seed = 1; seed <= 40; seed++) {
			const store = new DisposableStore();
			const viewStore = new DisposableStore();
			try {
				const random = createRandom(seed);
				const instantiationService = createModelServices(store);
				const languageId = 'rustEditorCoreTest';
				store.add(instantiationService.get(ILanguageService).registerLanguage({ id: languageId }));
				const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
				store.add(languageConfigurationService.register(languageId, { brackets: [['{', '}'], ['(', ')']] }));
				const model = store.add(instantiateTextModel(instantiationService, randomViewText(random) + randomViewText(random), languageId));
				const configuration = viewStore.add(new TestEditorConfiguration({ wordWrap: 'wordWrapColumn', wordWrapColumn: 6 + random.int(20) }));
				const viewModel = viewStore.add(createViewModel(model, configuration, languageConfigurationService));
				model.switchEditorCore(core!);
				const owned: string[][] = [[], [], []];

				for (let step = 0; step < 25; step++) {
					const action = random.int(6);
					if (action <= 1) {
						const owner = random.int(3);
						const decorations: IModelDeltaDecoration[] = Array.from({ length: random.int(6) }, () => ({ range: randomRange(random, model), options: random.pick(PAINTED_DECORATIONS) }));
						const removed = owned[owner].filter(() => random.chance(0.4));
						owned[owner] = owned[owner].filter(id => !removed.includes(id)).concat(model.deltaDecorations(removed, decorations, owner));
					} else if (action === 2) {
						const edits = randomEdits(random, model, VIEW_TEXTS);
						try {
							model.applyEdits(edits);
						} catch {
							// Validation can move random ranges onto each other (off surrogate pairs).
						}
					} else if (action === 3) {
						const lineCount = model.getLineCount();
						const startLineNumber = 1 + random.int(lineCount);
						viewModel.setHiddenAreas(random.chance(0.5) ? [new Range(startLineNumber, 1, Math.min(lineCount, startLineNumber + random.int(2)), 1)] : []);
					} else if (action === 4) {
						model.deltaDecorations([], [{ range: Range.fromPositions(randomRange(random, model).getStartPosition()), options: { description: 'injected', after: randomInjectedText(random) } }]);
					} else {
						configuration.updateOptions({ wordWrapColumn: 6 + random.int(20) });
					}

					const lineCount = viewModel.getLineCount();
					const start = 1 + random.int(lineCount);
					const end = start + random.int(lineCount - start + 1);
					const viewRange = new Range(start, viewModel.getLineMinColumn(start), end, viewModel.getLineMaxColumn(end));

					// What the GPU view paints and records from VS Code's view model.
					const content: string[] = [];
					const records: string[] = [];
					for (const decoration of viewModel.getDecorationsInViewport(viewRange)) {
						const options = decoration.options;
						const paint = options.className ? CLASS_PAINTS[options.className] : undefined;
						for (const kind of paint?.kinds ?? []) {
							content.push(JSON.stringify({
								styleId: paint!.styleId, zIndex: options.zIndex ?? 0,
								startLine: decoration.range.startLineNumber - 1, startColumn: decoration.range.startColumn - 1,
								endLine: decoration.range.endLineNumber - 1, endColumn: decoration.range.endColumn - 1,
								wholeLine: !!options.isWholeLine, fillLineBreak: !!options.shouldFillLineOnLineBreak,
								includeNewLines: options.className === 'findMatch', showIfCollapsed: !!options.showIfCollapsed, kind,
							}));
						}
						if (options instanceof ModelDecorationOptions && paintsDecorationItself(options)) {
							records.push(`${decoration.range} ${decorationOptionsKeys.keyOf(options)}`);
						}
					}

					// What the renderer paints and records, read in place.
					const filters = viewModel.getDecorationsFilters();
					const synced = view.syncDecorations(model.getRustDecorationsTrees(), viewModel.getRustViewLines()!.lines, { viewRange, versionId: model.getVersionId(), ...filters },
						key => {
							const options = decorationOptionsKeys.optionsOf(key)!;
							const paint = options.className ? CLASS_PAINTS[options.className] : undefined;
							return {
								kinds: paint?.kinds ?? [], styleId: paint?.styleId, zIndex: options.zIndex, wholeLine: options.isWholeLine,
								fillLineBreak: !!options.shouldFillLineOnLineBreak, includeNewLines: options.className === 'findMatch',
								showIfCollapsed: options.showIfCollapsed, hostRecord: paintsDecorationItself(options),
								hideInComments: !!options.hideInCommentTokens, hideInStrings: !!options.hideInStringTokens,
							};
						},
						(range, hideIn) => {
							seen.hidden++;
							return isModelDecorationVisible(model, { id: '', ownerId: 0, range: Range.lift(range), options: { description: '', hideInCommentTokens: hideIn.comments, hideInStringTokens: hideIn.strings } });
						});
					const actualContent = view.debugDecorations().map(({ id, ...decoration }) => JSON.stringify(decoration));
					const actualRecords = synced.records.map(record => `${Range.lift(record.range)} ${record.key}`);
					assert.deepStrictEqual([actualContent.sort(), actualRecords.sort()], [content.sort(), records.sort()], `seed ${seed}, step ${step}, ${viewRange}`);
					seen.content += content.length;
					seen.records += records.length;
					seen.multiRange += synced.modelRanges.length > 1 ? 1 : 0;
				}
			} finally {
				viewStore.dispose();
				store.dispose();
			}
		}
		view.dispose();
		assert.ok(seen.content > 0 && seen.records > 0 && seen.multiRange > 0 && seen.hidden > 0, JSON.stringify(seen));
	});

	test('a live view model keeps its view lines when its model switches editor core', () => {
		const modelStore = new DisposableStore();
		const viewStore = new DisposableStore();
		try {
			const text = 'function f(a) {\n\tif (a) {\n\t\treturn \'a long line of words that wraps around\';\n\t}\n}\n😀 中文字 end';
			const models = [0, 1].map(() => modelStore.add(createTextModel(text)));
			const languageConfigurationService = modelStore.add(new TestLanguageConfigurationService());
			const viewModels = models.map(model => {
				const configuration = viewStore.add(new TestEditorConfiguration({ wordWrap: 'wordWrapColumn', wordWrapColumn: 12, wrappingIndent: 'indent' }));
				return viewStore.add(createViewModel(model, configuration, languageConfigurationService));
			});
			models.forEach(model => model.deltaDecorations([], [{ range: new Range(3, 10, 3, 10), options: { description: 'hint', after: { content: ' hint ', inlineClassName: 'hint' } } }]));
			viewModels.forEach(viewModel => {
				viewModel.setHiddenAreas([new Range(2, 1, 2, 1)]);
				viewModel.setSelections('test', [new Selection(3, 20, 3, 24)]);
			});
			// The first view model stays on VS Code's view model lines, for reference.
			models[0].switchEditorCore(typeScriptEditorCore);
			const assertSameViewLines = (message: string) => {
				const [expected, actual] = viewModels.map(viewModel => ({ ...observeViewLines(viewModel, createRandom(7)), selections: viewModel.getSelections().map(String) }));
				assert.deepStrictEqual(actual, expected, message);
			};

			const rust = countingViewModelLines(core!);
			models[1].switchEditorCore(rust.core);
			assert.strictEqual(rust.created, 1);
			assertSameViewLines('after moving to the Rust core');

			models.forEach(model => model.applyEdits([{ range: new Range(3, 5, 3, 5), text: 'xx\nyy ' }]));
			assertSameViewLines('after an edit on the Rust core');

			models[1].switchEditorCore(typeScriptEditorCore);
			assertSameViewLines('after moving back to the TypeScript core');

			models[1].switchEditorCore(rust.core);
			assert.strictEqual(rust.created, 2);
			assertSameViewLines('after moving to the Rust core again');

			// The new value's buffer is the active core's: the view model reads it with view model lines that can.
			models.forEach(model => model.setValue('a new value\n\twith a line of words that wraps around'));
			assertSameViewLines('after a new value');
		} finally {
			viewStore.dispose();
			modelStore.dispose();
		}
	});

	test('tree-sitter token stores match VS Code\'s through random updates, deletions and refreshes', () => {
		const createStore = core!.createTreeSitterTokenStore!;
		const shape = (node: ListNode | LeafNode): unknown => node instanceof ListNode
			? { length: node.length, height: node.height, children: node.children.map(shape) }
			: { length: node.length, token: node.token, tokenQuality: node.tokenQuality };
		const randomTokens = (random: Random, start: number, length: number): TokenUpdate[] => {
			const tokens: TokenUpdate[] = [];
			for (let offset = start, end = start + length; offset < end;) {
				const tokenLength = Math.min(end - offset, 1 + random.int(6));
				tokens.push({ startOffsetInclusive: offset, length: tokenLength, token: random.int(5) });
				offset += tokenLength;
			}
			return tokens;
		};
		for (let seed = 1; seed <= 30; seed++) {
			const random = createRandom(seed);
			let valueLength = random.int(60);
			const textModel = { getValueLength: () => valueLength } as ITextModel;
			const stores: ITokenStore[] = [new TokenStore(textModel), createStore(textModel)];
			try {
				const quality = () => random.int(4) as TokenQuality;
				const initial = randomTokens(random, 0, valueLength);
				const initialQuality = quality();
				stores.forEach(store => store.buildStore(initial, initialQuality));
				for (let step = 0; step < 100; step++) {
					const at = `seed ${seed}, step ${step}`;
					const kind = random.int(3);
					if (kind === 0 && valueLength > 0) {
						// Tokens for an edit: `length` old code units at `start` become the tokens' total length.
						const start = random.int(valueLength);
						const length = random.int(valueLength - start + 1);
						const tokens = randomTokens(random, start, 1 + random.int(12));
						const tokenQuality = quality();
						stores.forEach(store => store.update(length, tokens, tokenQuality));
						valueLength += tokens.reduce((sum, token) => sum + token.length, 0) - length;
					} else if (kind === 1 && valueLength > 0) {
						const start = random.int(valueLength);
						const length = random.int(valueLength - start + 1);
						valueLength -= length;
						stores.forEach(store => store.delete(length, start));
					} else {
						const start = random.int(valueLength + 1);
						const end = start + random.int(valueLength - start + 1);
						stores.forEach(store => store.markForRefresh(start, end));
					}
					const [expected, actual] = stores;
					assert.deepStrictEqual(shape(actual.root), shape(expected.root), at);
					assert.deepStrictEqual(actual.getTokensInRange(0, valueLength), expected.getTokensInRange(0, valueLength), at);
					assert.deepStrictEqual(actual.getNeedsRefresh(), expected.getNeedsRefresh(), at);
					const start = random.int(valueLength + 1);
					const end = start + random.int(valueLength - start + 1);
					const minimumQuality = quality();
					assert.deepStrictEqual(actual.getTokenAt(start), expected.getTokenAt(start), at);
					assert.strictEqual(actual.rangeHasTokens(start, end, minimumQuality), expected.rangeHasTokens(start, end, minimumQuality), at);
					assert.strictEqual(actual.rangeNeedsRefresh(start, end), expected.rangeNeedsRefresh(start, end), at);
					// A "line" of the range, read as TreeSitterTokenizationImpl.getTokens reads one.
					const lineTokens = expected.getTokensInRange(start, end).flatMap(token => [token.startOffsetInclusive - start + token.length, token.token]);
					assert.deepStrictEqual(Array.from(actual.getLineTokens!(start, end)), lineTokens, at);
				}
				const copy = stores[1].deepCopy();
				assert.deepStrictEqual(shape(copy.root), shape(stores[0].root));
				copy.dispose();
			} finally {
				stores.forEach(store => store.dispose());
			}
		}
	});

	test('lines layouts match VS Code\'s through random view zones, line heights and line changes', () => {
		for (let seed = 1; seed <= 40; seed++) {
			const random = createRandom(seed);
			let lineCount = 1 + random.int(40);
			const lineHeights = () => Array.from({ length: random.int(4) }, () => {
				const start = 1 + random.int(lineCount);
				return new CustomLineHeightData(`d${random.int(6)}`, start, Math.min(lineCount, start + random.int(3)), 10 + random.int(30));
			});
			const initialHeights = lineHeights();
			const expected = new LinesLayout(lineCount, 19, 3, 7, initialHeights);
			const actual = core!.createLinesLayout!(lineCount, 19, 3, 7, initialHeights);
			// Each layout's whitespace ids, in the order they were given.
			const ids: [string, string][] = [];
			const toExpectedId = new Map<string, string>();
			const whitespaces = (layout: ILinesLayout, mapIds: boolean) => layout.getWhitespaces().map(w => ({ id: mapIds ? toExpectedId.get(w.id) : w.id, afterLineNumber: w.afterLineNumber, height: w.height }));
			const viewport = (data: IViewWhitespaceViewportData | null, mapIds: boolean) => data && { ...data, id: mapIds ? toExpectedId.get(data.id) : data.id };
			try {
				for (let step = 0; step < 80; step++) {
					const at = `seed ${seed}, step ${step}`;
					switch (random.int(7)) {
						case 0: {
							const afterLineNumber = random.int(lineCount + 1), ordinal = random.int(3), height = random.int(50), minWidth = random.int(200);
							let pair: [string, string] = ['', ''];
							for (const [i, layout] of [expected, actual].entries()) {
								layout.changeWhitespace(accessor => pair[i] = accessor.insertWhitespace(afterLineNumber, ordinal, height, minWidth));
							}
							ids.push(pair);
							toExpectedId.set(pair[1], pair[0]);
							pair = ['', ''];
							break;
						}
						case 1: {
							if (ids.length) {
								const index = random.int(ids.length), afterLineNumber = random.int(lineCount + 1), height = random.int(50), remove = random.chance(0.4);
								for (const [i, layout] of [expected, actual].entries()) {
									layout.changeWhitespace(accessor => remove ? accessor.removeWhitespace(ids[index][i]) : accessor.changeOneWhitespace(ids[index][i], afterLineNumber, height));
								}
							}
							break;
						}
						case 2: {
							const decorationId = `d${random.int(6)}`, start = 1 + random.int(lineCount), end = Math.min(lineCount, start + random.int(3)), height = 10 + random.int(30), remove = random.chance(0.3);
							for (const layout of [expected, actual]) {
								layout.changeLineHeights(accessor => remove ? accessor.removeCustomLineHeight(decorationId) : accessor.insertOrChangeCustomLineHeight(decorationId, start, end, height));
							}
							break;
						}
						case 3: {
							const from = 1 + random.int(lineCount + 1), count = 1 + random.int(5);
							lineCount += count;
							[expected, actual].forEach(layout => layout.onLinesInserted(from, from + count - 1));
							break;
						}
						case 4: {
							if (lineCount > 1) {
								const from = 1 + random.int(lineCount), to = Math.min(lineCount, from + random.int(4));
								lineCount -= to - from + 1;
								[expected, actual].forEach(layout => layout.onLinesDeleted(from, to));
							}
							break;
						}
						case 5: {
							const lineHeight = 12 + random.int(20), top = random.int(20), bottom = random.int(20);
							[expected, actual].forEach(layout => { layout.setDefaultLineHeight(lineHeight); layout.setPadding(top, bottom); });
							break;
						}
						default: {
							if (random.chance(0.2)) {
								lineCount = 1 + random.int(40);
								const heights = lineHeights();
								[expected, actual].forEach(layout => layout.onFlushed(lineCount, heights));
							}
						}
					}
					const totalHeight = expected.getLinesTotalHeight();
					assert.strictEqual(actual.getLinesTotalHeight(), totalHeight, at);
					assert.deepStrictEqual(whitespaces(actual, true), whitespaces(expected, false), at);
					assert.deepStrictEqual(actual.getCustomLineHeights(), expected.getCustomLineHeights(), at);
					assert.strictEqual(actual.getWhitespaceMinWidth(), expected.getWhitespaceMinWidth(), at);
					const top = random.int(totalHeight + 30) - 10;
					const bottom = top + random.int(200);
					assert.deepStrictEqual(actual.getLinesViewportData(top, bottom), expected.getLinesViewportData(top, bottom), at);
					assert.deepStrictEqual(actual.getWhitespaceViewportData(top, bottom).map(w => viewport(w, true)), expected.getWhitespaceViewportData(top, bottom).map(w => viewport(w, false)), at);
					assert.deepStrictEqual(viewport(actual.getWhitespaceAtVerticalOffset(top), true), viewport(expected.getWhitespaceAtVerticalOffset(top), false), at);
					assert.strictEqual(actual.getLineNumberAtOrAfterVerticalOffset(top), expected.getLineNumberAtOrAfterVerticalOffset(top), at);
					assert.deepStrictEqual([actual.isAfterLines(top), actual.isInTopPadding(top), actual.isInBottomPadding(top)], [expected.isAfterLines(top), expected.isInTopPadding(top), expected.isInBottomPadding(top)], at);
					const lineNumber = 1 + random.int(lineCount);
					const includeViewZones = random.chance(0.5);
					assert.deepStrictEqual(
						[actual.getVerticalOffsetForLineNumber(lineNumber, includeViewZones), actual.getVerticalOffsetAfterLineNumber(lineNumber, includeViewZones), actual.getLineHeightForLineNumber(lineNumber), actual.getWhitespaceAccumulatedHeightBeforeLineNumber(lineNumber)],
						[expected.getVerticalOffsetForLineNumber(lineNumber, includeViewZones), expected.getVerticalOffsetAfterLineNumber(lineNumber, includeViewZones), expected.getLineHeightForLineNumber(lineNumber), expected.getWhitespaceAccumulatedHeightBeforeLineNumber(lineNumber)],
						at,
					);
				}
				// The same array until the heights change, as VS Code's.
				assert.strictEqual(actual.getCustomLineHeights(), actual.getCustomLineHeights());
			} finally {
				actual.dispose?.();
			}
		}
	});

	test('a model keeps the tokens of its empty lines when it switches editor core', () => {
		const store = new DisposableStore();
		try {
			const instantiationService = createModelServices(store);
			const languageService = instantiationService.get(ILanguageService);
			store.add(languageService.registerLanguage({ id: 'rustTokensEmptyLines' }));
			const languageId = languageService.languageIdCodec.encodeLanguageId('rustTokensEmptyLines');
			store.add(TokenizationRegistry.register('rustTokensEmptyLines', bracketsTokenizationSupport(languageId, languageId, new Map())));
			const model = store.add(instantiateTextModel(instantiationService, '\nx', 'rustTokensEmptyLines'));
			// Only the empty first line has tokens.
			model.tokenization.forceTokenization(1);
			assert.strictEqual(model.tokenization.hasTokens, true);
			for (const target of [core!, core!, typeScriptEditorCore]) {
				model.switchEditorCore(target);
				assert.strictEqual(model.tokenization.hasTokens, true, `after moving to ${target.id}`);
			}
		} finally {
			store.dispose();
		}
	});

	test('bracket pairs match VS Code\'s through random edits, tokens and configuration changes', function () {
		const createBracketPairsTree = core!.createBracketPairsTree;
		if (!createBracketPairsTree) {
			this.skip();
		}
		const seen = { brackets: 0, innerLanguage: 0, invalid: 0, completed: 0, rustTrees: 0, readingTokenStores: 0, guides: 0 };
		const rustCore: IEditorCore = {
			...core!,
			createBracketPairsTree: (...args) => {
				const tree = createBracketPairsTree(...args);
				seen.rustTrees += tree ? 1 : 0;
				seen.readingTokenStores += tree instanceof RustBracketPairsTree && tree.readsTokenStores ? 1 : 0;
				return tree;
			},
		};
		for (let seed = 1; seed <= 50; seed++) {
			const store = new DisposableStore();
			try {
				const random = createRandom(seed);
				const instantiationService = createModelServices(store);
				const languageService = instantiationService.get(ILanguageService);
				const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
				const [outer, inner] = ['rustBracketsOuter', 'rustBracketsInner'];
				store.add(languageService.registerLanguage({ id: outer }));
				store.add(languageService.registerLanguage({ id: inner }));
				const codec = languageService.languageIdCodec;
				const finish = new Map<ITextModel, () => void>();
				store.add(TokenizationRegistry.register(outer, bracketsTokenizationSupport(codec.encodeLanguageId(outer), codec.encodeLanguageId(inner), finish)));
				const outerConfiguration = store.add(new MutableDisposable());
				const configureOuter = () => outerConfiguration.value = languageConfigurationService.register(outer, {
					brackets: [['{', '}'], ['(', ')'], ['[', ']'], ['<', '>']],
					colorizedBracketPairs: random.chance(0.5) ? undefined : random.pick([[['{', '}']], [['(', ')'], ['<', '>']], []] as [string, string][][]),
				});
				configureOuter();
				store.add(languageConfigurationService.register(inner, { brackets: [['begin', 'end'], ['(', ')']] }));

				const text = Array.from({ length: 2 + random.int(20) }, () => random.pick(BRACKET_TEXTS)).join('');
				const models = [0, 1].map(() => store.add(instantiateTextModel(instantiationService, text, outer)));
				const cores = [typeScriptEditorCore, rustCore];
				const switchCores = () => models.forEach((model, i) => model.switchEditorCore(cores[i]));
				switchCores();
				const changes = [0, 0];
				models.forEach((model, i) => store.add(model.bracketPairs.onDidChange(() => changes[i]++)));
				// Edited lines get their tokens again, as the tokenizer gives them soon after an edit: VS Code's
				// stores can leave tokens of edited lines shorter than their text, which its bracket tokenizer never
				// gets past (an empty line that gains text keeps `EMPTY_LINE_TOKENS`).
				const lastChangedLine = [0, 0];
				const lineBreaks = (text: string) => text.split(/\r\n|\r|\n/).length - 1;
				models.forEach((model, i) => store.add(model.onDidChangeContent(e => {
					if (!e.isFlush) {
						const growth = e.changes.reduce((sum, c) => sum + Math.max(0, lineBreaks(c.text) - (c.range.endLineNumber - c.range.startLineNumber)), 0);
						const last = Math.max(...e.changes.map(c => Math.max(c.range.endLineNumber, c.range.startLineNumber + lineBreaks(c.text))));
						lastChangedLine[i] = Math.max(lastChangedLine[i], last + growth);
					}
				})));
				const log: string[] = [];
				const both = (action: (model: TextModel) => void) => models.forEach(action);

				for (let step = 0; step < 40; step++) {
					const action = random.int(10);
					log.push(`${step}: action ${action}`);
					if (action <= 2) {
						const edits = randomEdits(random, models[0], BRACKET_TEXTS);
						let rejected = false;
						try {
							models[0].applyEdits(edits);
						} catch {
							// Validation can move random ranges onto each other (off surrogate pairs).
							rejected = true;
						}
						if (!rejected) {
							models[1].applyEdits(edits);
						}
					} else if (action === 3) {
						const lineNumber = 1 + random.int(models[0].getLineCount());
						both(model => model.tokenization.forceTokenization(lineNumber));
					} else if (action === 4) {
						both(model => finish.get(model)?.());
					} else if (action === 5) {
						const quads = randomSemanticTokens(random, models[0]);
						both(model => model.tokenization.setSemanticTokens(quads.length ? [SparseMultilineTokens.create(1, new Uint32Array(quads))] : null, true));
					} else if (action === 6) {
						const tabSize = 1 + random.int(8);
						const independentColorPoolPerBracketType = random.chance(0.5);
						both(model => model.updateOptions({ tabSize, bracketColorizationOptions: { enabled: true, independentColorPoolPerBracketType } }));
					} else if (action === 7) {
						configureOuter();
					} else if (action === 8) {
						const which = random.int(3);
						const newText = Array.from({ length: 2 + random.int(20) }, () => random.pick(BRACKET_TEXTS)).join('');
						both(model => which === 0 ? model.undo() : which === 1 ? model.redo() : model.setValue(newText));
						// A new value comes in a buffer of the active core; move each model back to its core.
						switchCores();
					} else {
						// A round trip through the other core rebuilds each tree.
						models.forEach((model, i) => model.switchEditorCore(cores[1 - i]));
						switchCores();
					}
					models.forEach((model, i) => {
						if (lastChangedLine[i] > 0) {
							model.tokenization.forceTokenization(Math.min(lastChangedLine[i], model.getLineCount()));
							lastChangedLine[i] = 0;
						}
					});
					const seedOf = random.int(1 << 30);
					const [expected, actual] = models.map(model => observeBrackets(model, createRandom(seedOf)));
					const at = `seed ${seed}, step ${step}\n${log.slice(-6).join('\n')}`;
					assert.deepStrictEqual(actual, expected, at);
					assert.strictEqual(changes[1], changes[0], at);
					seen.brackets += actual.brackets.length;
					seen.innerLanguage += actual.pairs.filter(p => p.includes(`${inner}:`)).length;
					seen.invalid += actual.brackets.filter(b => b.endsWith('true')).length;
					seen.completed += models[1].tokenization.backgroundTokenizationState === BackgroundTokenizationState.Completed ? 1 : 0;
					seen.guides += (actual.guides.match(/bracket-indent-guide/g) ?? []).length;
				}
			} finally {
				store.dispose();
			}
		}
		assert.ok(seen.brackets > 0 && seen.innerLanguage > 0 && seen.invalid > 0 && seen.completed > 0 && seen.rustTrees > 0 && seen.readingTokenStores === seen.rustTrees && seen.guides > 0, JSON.stringify(seen));
	});

	test('cursor operations match VS Code\'s through random documents, wrapping, hidden areas and injected text', function () {
		const answered = new Map<string, number>();
		for (let seed = 1; seed <= 40; seed++) {
			const modelStore = new DisposableStore();
			const viewStore = new DisposableStore();
			try {
				const random = createRandom(seed);
				const instantiationService = createModelServices(modelStore);
				const languageId = 'rustCursorTest';
				modelStore.add(instantiationService.get(ILanguageService).registerLanguage({ id: languageId }));
				const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
				modelStore.add(languageConfigurationService.register(languageId, {
					brackets: [['{', '}'], ['(', ')']],
					autoClosingPairs: [{ open: '(', close: ')' }, { open: '{', close: '}' }, { open: '"', close: '"' }, { open: '/*', close: '*/' }],
				}));

				const options: IEditorOptions = {
					wordWrap: random.pick(['off', 'wordWrapColumn'] as const),
					wordWrapColumn: 4 + random.int(30),
					wrappingIndent: random.pick(['none', 'same', 'indent', 'deepIndent'] as const),
					stickyTabStops: random.chance(0.5),
					useTabStops: random.chance(0.8),
					wordSeparators: random.pick(['`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?', ' ', '()']),
					autoClosingDelete: random.pick(['always', 'auto', 'never'] as const),
					autoClosingBrackets: random.pick(['always', 'languageDefined', 'beforeWhitespace', 'never'] as const),
					autoClosingQuotes: random.pick(['always', 'languageDefined', 'beforeWhitespace', 'never'] as const),
				};
				const text = randomViewText(random) + random.pick(['', '\n\tfoo_barBaz(1, "two") {}', '\nCamelCase snake_case 42 ()']);
				const models = [0, 1].map(() => modelStore.add(instantiateTextModel(instantiationService, text, languageId)));
				const tabSize = 1 + random.int(8);
				models.forEach(model => model.updateOptions({ tabSize, indentSize: tabSize, insertSpaces: random.chance(0.5) }));
				const configurations = models.map(() => viewStore.add(new TestEditorConfiguration(options)));
				const viewModels = models.map((model, i) => viewStore.add(createViewModel(model, configurations[i], languageConfigurationService)));
				const sameViewLines = (when: string) => assert.deepStrictEqual(
					viewModels.map(vm => [vm.getLineCount(), vm.getHiddenAreas().join()]),
					[0, 0].map(() => [viewModels[0].getLineCount(), viewModels[0].getHiddenAreas().join()]),
					`seed ${seed}: the view lines ${when}`,
				);
				models[0].switchEditorCore(typeScriptEditorCore);
				models[1].switchEditorCore(core!);
				sameViewLines('after switching cores');
				assert.strictEqual(viewModels[0].getViewCursorOperations(), undefined);
				assert.strictEqual(models[0].getTextCursorOperations(), undefined);
				const viewOperations = viewModels[1].getViewCursorOperations();
				const textOperations = models[1].getTextCursorOperations();
				if (!viewOperations || !textOperations) {
					// Older builds of @vscode/editor-view have no cursor operations.
					this.skip();
				}

				if (random.chance(0.5)) {
					const decorations: IModelDeltaDecoration[] = Array.from({ length: 1 + random.int(3) }, () => ({
						range: Range.fromPositions(randomRange(random, models[0]).getStartPosition()),
						options: { description: 'injected', before: random.chance(0.5) ? randomInjectedText(random) : undefined, after: randomInjectedText(random) },
					}));
					models.forEach(model => model.deltaDecorations([], decorations));
					sameViewLines('after injecting text');
				}
				if (random.chance(0.4)) {
					const lineCount = models[0].getLineCount();
					const startLineNumber = 1 + random.int(lineCount);
					const hidden = [new Range(startLineNumber, 1, startLineNumber + random.int(2), 1)];
					viewModels.forEach(viewModel => viewModel.setHiddenAreas(hidden));
					sameViewLines('after hiding lines');
				}

				const describeState = (state: SingleCursorState | null) => state && `${state.selectionStart} ${state.selectionStartKind} ${state.selectionStartLeftoverVisibleColumns} ${state.position} ${state.leftoverVisibleColumns}`;
				const describeStates = (states: readonly PartialCursorState[] | PartialCursorState | null) => states === null ? null : (Array.isArray(states) ? states : [states]).map(s => [describeState(s.modelState), describeState(s.viewState)]);
				const describeColumns = (result: IColumnSelectResult) => ({ ...result, viewStates: result.viewStates.map(describeState) });
				const describeDeletes = ([pushStackElement, commands]: [boolean, Array<ICommand | null>]) => [pushStackElement, commands.map(c => c && `${Range.lift((c as unknown as { _range: Range })._range)}`)];
				/** The Rust core's answer, which must not be the "not handled" `undefined`. */
				const answer = <T>(value: T | undefined, at: string): T => {
					assert.notStrictEqual(value, undefined, `the Rust core answers, ${at}`);
					return value!;
				};
				const separators = getMapForWordSeparators(configurations[0].options.get(EditorOption.wordSeparators), []);
				const autoClosingPairs = languageConfigurationService.getLanguageConfiguration(languageId).getAutoClosingPairs();
				const log: string[] = [];

				for (let step = 0; step < 30; step++) {
					const selections = Array.from({ length: 1 + random.int(3) }, () => {
						const range = randomRange(random, models[0]);
						return random.chance(0.5) ? new Selection(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn) : new Selection(range.endLineNumber, range.endColumn, range.startLineNumber, range.startColumn);
					});
					viewModels.forEach(viewModel => viewModel.setSelections('test', selections));
					const [tsStates, rustStates] = viewModels.map(viewModel => viewModel.getCursorStates());
					const inSelectionMode = random.chance(0.5);
					const viewLineCount = viewModels[0].getLineCount();
					const position = randomRange(random, models[0]).getStartPosition();
					const wordNavigationType = random.int(4) as WordNavigationType;
					const name = random.pick(['simpleMove', 'viewportMove', 'lineMoves', 'oneCursor', 'columnSelect', 'wordMoves', 'wordDeletes', 'deletes']);
					log.push(`${step}: ${name} ${selections.join(' ')} in ${JSON.stringify(models[0].getValue())}, hidden ${viewModels[0].getHiddenAreas().join(' ')}`);
					const at = `seed ${seed}, step ${step}\n${log.slice(-4).join('\n')}`;

					let expected: unknown;
					let actual: unknown;
					switch (name) {
						case 'simpleMove': {
							const direction = random.int(11) as CursorMove.SimpleMoveDirection;
							const value = 1 + random.int(3);
							const unit = random.int(6) as CursorMove.Unit;
							log.push(`  direction ${direction}, unit ${unit}, value ${value}, inSelectionMode ${inSelectionMode}`);
							expected = describeStates(CursorMoveCommands.simpleMove(viewModels[0], tsStates, direction, inSelectionMode, value, unit));
							actual = describeStates(answer(viewOperations.simpleMove(rustStates, direction, inSelectionMode, value, unit), at + '\n' + log[log.length - 1]));
							break;
						}
						case 'viewportMove': {
							const direction = (CursorMove.Direction.ViewPortTop + random.int(4)) as CursorMove.ViewportDirection;
							const value = 1 + random.int(3);
							expected = describeStates(CursorMoveCommands.viewportMove(viewModels[0], tsStates, direction, inSelectionMode, value));
							actual = describeStates(answer(viewOperations.viewportMove(rustStates, direction, inSelectionMode, value), at));
							break;
						}
						case 'lineMoves': {
							const which = random.int(7);
							const sticky = random.chance(0.5);
							const vm = viewModels[0];
							expected = describeStates([
								() => CursorMoveCommands.addCursorDown(vm, tsStates, inSelectionMode),
								() => CursorMoveCommands.addCursorUp(vm, tsStates, inSelectionMode),
								() => CursorMoveCommands.moveToBeginningOfLine(vm, tsStates, inSelectionMode),
								() => CursorMoveCommands.moveToEndOfLine(vm, tsStates, inSelectionMode, sticky),
								() => CursorMoveCommands.expandLineSelection(vm, tsStates),
								() => CursorMoveCommands.moveToBeginningOfBuffer(vm, tsStates, inSelectionMode),
								() => CursorMoveCommands.moveToEndOfBuffer(vm, tsStates, inSelectionMode),
							][which]());
							actual = describeStates(answer([
								() => viewOperations.addCursorDown(rustStates, inSelectionMode),
								() => viewOperations.addCursorUp(rustStates, inSelectionMode),
								() => viewOperations.moveToBeginningOfLine(rustStates, inSelectionMode),
								() => viewOperations.moveToEndOfLine(rustStates, inSelectionMode, sticky),
								() => viewOperations.expandLineSelection(rustStates),
								() => viewOperations.moveToBeginningOfBuffer(rustStates, inSelectionMode),
								() => viewOperations.moveToEndOfBuffer(rustStates, inSelectionMode),
							][which](), at));
							break;
						}
						case 'oneCursor': {
							const which = random.int(6);
							// Positions outside the model too, which the commands validate.
							const target = new Position(random.int(models[0].getLineCount() + 2), random.int(12));
							const viewTarget = random.chance(0.5) ? undefined : new Position(1 + random.int(viewLineCount), 1 + random.int(10));
							const visible = new Range(1 + random.int(viewLineCount), 1, 1 + random.int(viewLineCount), 1);
							const vm = viewModels[0];
							expected = describeStates([
								() => CursorMoveCommands.selectAll(vm, tsStates[0]),
								() => CursorMoveCommands.line(vm, tsStates[0], inSelectionMode, target, viewTarget),
								() => CursorMoveCommands.word(vm, tsStates[0], inSelectionMode, target),
								() => CursorMoveCommands.cancelSelection(vm, tsStates[0]),
								() => CursorMoveCommands.moveTo(vm, tsStates[0], inSelectionMode, target, viewTarget),
								() => CursorMoveCommands.findPositionInViewportIfOutside(vm, tsStates[0], visible, inSelectionMode),
							][which]());
							actual = describeStates(answer([
								() => viewOperations.selectAll(rustStates[0]),
								() => viewOperations.line(rustStates[0], inSelectionMode, target, viewTarget),
								() => viewOperations.word(rustStates[0], inSelectionMode, target),
								() => viewOperations.cancelSelection(rustStates[0]),
								() => viewOperations.moveTo(rustStates[0], inSelectionMode, target, viewTarget),
								() => viewOperations.findPositionInViewportIfOutside(rustStates[0], visible, inSelectionMode),
							][which](), at));
							break;
						}
						case 'columnSelect': {
							const which = random.int(5);
							const data: IColumnSelectData = { isReal: random.chance(0.5), fromViewLineNumber: 1 + random.int(viewLineCount), fromViewVisualColumn: random.int(20), toViewLineNumber: 1 + random.int(viewLineCount), toViewVisualColumn: random.int(20) };
							const isPaged = random.chance(0.3);
							const [config0, config1] = viewModels.map(vm => vm.cursorConfig);
							expected = describeColumns([
								() => ColumnSelection.columnSelect(config0, viewModels[0], data.fromViewLineNumber, data.fromViewVisualColumn, data.toViewLineNumber, data.toViewVisualColumn),
								() => ColumnSelection.columnSelectLeft(config0, viewModels[0], data),
								() => ColumnSelection.columnSelectRight(config0, viewModels[0], data),
								() => ColumnSelection.columnSelectUp(config0, viewModels[0], data, isPaged),
								() => ColumnSelection.columnSelectDown(config0, viewModels[0], data, isPaged),
							][which]());
							actual = describeColumns(answer([
								() => viewOperations.columnSelect(config1, data.fromViewLineNumber, data.fromViewVisualColumn, data.toViewLineNumber, data.toViewVisualColumn),
								() => viewOperations.columnSelectLeft(config1, data),
								() => viewOperations.columnSelectRight(config1, data),
								() => viewOperations.columnSelectUp(config1, data, isPaged),
								() => viewOperations.columnSelectDown(config1, data, isPaged),
							][which](), at));
							break;
						}
						case 'wordMoves': {
							const which = random.int(4);
							const multicursor = random.chance(0.3);
							expected = String([
								() => WordOperations.moveWordLeft(separators, models[0], position, wordNavigationType, multicursor),
								() => WordOperations.moveWordRight(separators, models[0], position, wordNavigationType),
								() => WordPartOperations.moveWordPartLeft(separators, models[0], position, multicursor),
								() => WordPartOperations.moveWordPartRight(separators, models[0], position),
							][which]());
							actual = String(answer([
								() => textOperations.moveWordLeft(separators, position, wordNavigationType, multicursor),
								() => textOperations.moveWordRight(separators, position, wordNavigationType),
								() => textOperations.moveWordPartLeft(separators, position, multicursor),
								() => textOperations.moveWordPartRight(separators, position),
							][which](), at));
							break;
						}
						case 'wordDeletes': {
							const which = random.int(5);
							const onlyWord = random.chance(0.5);
							const whitespaceHeuristics = random.chance(0.5);
							const autoClosed = selections.filter(() => random.chance(0.5)).map(s => Range.fromPositions(s.getPosition(), s.getPosition().delta(0, 1)));
							const [ts, rust] = models.map((model, i): DeleteWordContext => ({
								wordSeparators: separators,
								model,
								selection: selections[0],
								whitespaceHeuristics,
								autoClosingDelete: viewModels[i].cursorConfig.autoClosingDelete,
								autoClosingBrackets: viewModels[i].cursorConfig.autoClosingBrackets,
								autoClosingQuotes: viewModels[i].cursorConfig.autoClosingQuotes,
								autoClosingPairs,
								autoClosedCharacters: autoClosed,
							}));
							expected = String([
								() => WordOperations.deleteWordLeft(ts, wordNavigationType),
								() => WordOperations.deleteWordRight(ts, wordNavigationType),
								() => WordPartOperations.deleteWordPartLeft(ts),
								() => WordPartOperations.deleteWordPartRight(ts),
								() => WordOperations.deleteInsideWord(separators, models[0], selections[0], onlyWord),
							][which]());
							// A word part delete without a range answers `undefined` in both.
							actual = String([
								() => answer(textOperations.deleteWordLeft(rust, wordNavigationType), at),
								() => answer(textOperations.deleteWordRight(rust, wordNavigationType), at),
								() => textOperations.deleteWordPartLeft(rust),
								() => textOperations.deleteWordPartRight(rust),
								() => answer(textOperations.deleteInsideWord(separators, selections[0], onlyWord), at),
							][which]());
							break;
						}
						default: {
							const left = random.chance(0.5);
							const previous = random.pick([EditOperationType.Other, EditOperationType.DeletingLeft, EditOperationType.DeletingRight, EditOperationType.TypingOther]);
							const autoClosed = selections.filter(() => random.chance(0.5)).map(s => Range.fromPositions(s.getPosition(), s.getPosition().delta(0, 1)));
							expected = describeDeletes(left ? DeleteOperations.deleteLeft(previous, viewModels[0].cursorConfig, models[0], selections, autoClosed) : DeleteOperations.deleteRight(previous, viewModels[0].cursorConfig, models[0], selections));
							actual = describeDeletes(answer(left ? textOperations.deleteLeft(previous, viewModels[1].cursorConfig, selections, autoClosed) : textOperations.deleteRight(previous, viewModels[1].cursorConfig, selections), at));
						}
					}
					assert.deepStrictEqual(actual, expected, `${at}\n${log[log.length - 1]}`);
					answered.set(name, (answered.get(name) ?? 0) + 1);
				}
			} finally {
				viewStore.dispose();
				modelStore.dispose();
			}
		}
		assert.strictEqual(answered.size, 8, JSON.stringify([...answered]));
	});
});
