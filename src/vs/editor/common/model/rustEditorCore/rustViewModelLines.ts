/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BugIndicatingError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { WrappingIndent } from '../../config/editorOptions.js';
import { FontInfo } from '../../config/fontInfo.js';
import { ICoordinatesConverter } from '../../coordinatesConverter.js';
import { IPosition, Position } from '../../core/position.js';
import { Range } from '../../core/range.js';
import { ColorId, ITokenPresentation, StandardTokenType, TokenMetadata } from '../../encodedTokenAttributes.js';
import { ILanguageIdCodec } from '../../languages.js';
import { IModelDecoration, IModelDeltaDecoration, InjectedTextOptions, ITextModel, PositionAffinity } from '../../model.js';
import { ILineBreaksComputer, ILineBreaksComputerContext, ILineBreaksComputerFactory, InjectedText, ModelLineProjectionData } from '../../modelLineProjectionData.js';
import { LineInjectedText } from '../../textModelEvents.js';
import { BracketGuideOptions, IActiveIndentGuideInfo, IndentGuide, IndentGuideHorizontalLine } from '../../textModelGuides.js';
import { IViewLineTokens, LineTokens } from '../../tokens/lineTokens.js';
import * as viewEvents from '../../viewEvents.js';
import { OverviewRulerDecorationsGroup, ViewLineData } from '../../viewModel.js';
import { InlineDecoration, InlineDecorationType } from '../../viewModel/inlineDecorations.js';
import { IViewModelLines } from '../../viewModel/viewModelLines.js';
import { ModelDecorationOptions } from '../textModel.js';
import { decorationOptionsKeys } from './rustDecorationKeys.js';
import type { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { RustEditorCore, RustViewLineData, RustViewLinesSettings, RustViewLinesSource, RustViewLinesTokens, RustViewModelLines as RustLines } from './rustEditorCoreTypes.js';
import { RustTextBuffer } from './rustTextBuffer.js';
import { RustCursorCore, RustViewCursorOperations } from './rustCursorOperations.js';
import type { IViewCursorHost, IViewCursorOperations } from '../../cursor/cursorCoreOperations.js';

const NO_POSITIONS = new Float64Array(0);

/**
 * `ViewModelLinesFromProjectedModel` computed by the Rust editor core over the model's Rust text buffer. As
 * there, hidden areas are model decorations, and guides, decorations and line breaks come from the model.
 */
export class RustViewModelLines implements IViewModelLines {

	private readonly _lines: RustLines<InjectedTextOptions>;
	private readonly _cursorCore: RustCursorCore | undefined;
	private readonly _cursorOperations = new DisposableStore();
	private _textBuffer: RustTextBuffer;
	private _hiddenAreasDecorationIds: string[] = [];
	/** The overview ruler colors of `_rulerTheme`, by the ids the Rust lines know them by. */
	private _rulerColors: string[] = [];
	private readonly _rulerColorIds = new Map<string, number>();
	private _rulerTheme: IColorTheme | undefined;
	/** The codec of the tokens {@link _tokens} last read. */
	private _languageIdCodec: ILanguageIdCodec | undefined;
	private readonly _tokens: RustViewLinesTokens<InjectedTextOptions> = {
		getLineTokens: lineNumber => {
			const lineTokens = this._model.tokenization.getLineTokens(lineNumber);
			this._languageIdCodec = lineTokens.languageIdCodec;
			return lineTokens.getRawTokens();
		},
		getInjectedTextTokens: options => {
			if (!options.tokens) {
				return null;
			}
			const pairs: number[] = [];
			options.tokens.forEach((range, info) => pairs.push(range.length, info.metadata));
			return pairs;
		},
	};

	constructor(
		core: RustEditorCore,
		private readonly _editorId: number,
		private readonly _model: ITextModel,
		private readonly _domLineBreaksComputerFactory: ILineBreaksComputerFactory,
		private readonly _monospaceLineBreaksComputerFactory: ILineBreaksComputerFactory,
		private _fontInfo: FontInfo,
		private _tabSize: number,
		private _wrappingStrategy: 'simple' | 'advanced',
		private _wrappingColumn: number,
		private _wrappingIndent: WrappingIndent,
		private _wordBreak: 'normal' | 'keepAll',
		private readonly _wrapOnEscapedLineFeeds: boolean,
		private _useTwoCellFullwidthCharacters: boolean,
	) {
		if (!core.createViewModelLines) {
			throw new BugIndicatingError('This @vscode/editor-view has no view model lines');
		}
		this._textBuffer = this._modelTextBuffer();
		this._lines = core.createViewModelLines(this._textBuffer.buffer, this._settings(), _model.getVersionId(), this._computeLineBreaks(null));
		this._cursorCore = core.createCursorConfig && { createCursorConfig: core.createCursorConfig.bind(core) };
	}

	public dispose(): void {
		this._cursorOperations.dispose();
		this._hiddenAreasDecorationIds = this._model.deltaDecorations(this._hiddenAreasDecorationIds, []);
		this._lines.dispose();
	}

	public createCursorOperations(host: IViewCursorHost): IViewCursorOperations | undefined {
		const { cursorMoveCommand, columnSelect } = this._lines;
		if (!this._cursorCore || !cursorMoveCommand || !columnSelect) {
			return undefined;
		}
		return this._cursorOperations.add(new RustViewCursorOperations(this._cursorCore, this._lines as Required<Pick<RustLines<InjectedTextOptions>, 'cursorMoveCommand' | 'columnSelect'>>, host));
	}

	public createCoordinatesConverter(): ICoordinatesConverter {
		return new RustCoordinatesConverter(this);
	}

	private _modelTextBuffer(): RustTextBuffer {
		const textBuffer = this._model.getTextBuffer();
		if (!(textBuffer instanceof RustTextBuffer)) {
			throw new BugIndicatingError('Rust view model lines need a Rust text buffer');
		}
		return textBuffer;
	}

	private _settings(): RustViewLinesSettings {
		return {
			typicalHalfwidthCharacterWidth: this._fontInfo.typicalHalfwidthCharacterWidth,
			typicalFullwidthCharacterWidth: this._fontInfo.typicalFullwidthCharacterWidth,
			fontSize: this._fontInfo.fontSize,
			tabSize: this._tabSize,
			wrappingColumn: this._wrappingColumn,
			wrappingIndent: this._wrappingIndent,
			wordBreak: this._wordBreak,
			wrapOnEscapedLineFeeds: this._wrapOnEscapedLineFeeds,
			useTwoCellFullwidthCharacters: this._useTwoCellFullwidthCharacters,
			wrappingStrategy: this._wrappingStrategy,
		};
	}

	private _computeLineBreaks(previousLineBreaks: (ModelLineProjectionData | null)[] | null): (ModelLineProjectionData | null)[] {
		const lineCount = this._model.getLineCount();
		const lineBreaksComputer = this.createLineBreaksComputer();
		for (let i = 0; i < lineCount; i++) {
			lineBreaksComputer.addRequest(i + 1, previousLineBreaks ? previousLineBreaks[i] : null);
		}
		return lineBreaksComputer.finalize();
	}

	private _constructLines(resetHiddenAreas: boolean, previousLineBreaks: (ModelLineProjectionData | null)[] | null): void {
		if (resetHiddenAreas) {
			this._hiddenAreasDecorationIds = this._model.deltaDecorations(this._hiddenAreasDecorationIds, []);
		}
		const lineBreaks = this._computeLineBreaks(previousLineBreaks);
		this._lines.constructLines(this._model.getVersionId(), lineBreaks, this.getHiddenAreas());
	}

	public getHiddenAreas(): Range[] {
		return this._hiddenAreasDecorationIds.map(id => this._model.getDecorationRange(id)!);
	}

	public setHiddenAreas(ranges: readonly Range[]): boolean {
		const newRanges = this._lines.setHiddenAreas(ranges, this.getHiddenAreas());
		if (!newRanges) {
			return false;
		}
		const newDecorations = newRanges.map<IModelDeltaDecoration>(range => ({ range, options: ModelDecorationOptions.EMPTY }));
		this._hiddenAreasDecorationIds = this._model.deltaDecorations(this._hiddenAreasDecorationIds, newDecorations);
		return true;
	}

	public modelPositionIsVisible(modelLineNumber: number, modelColumn: number): boolean {
		return this._lines.modelPositionIsVisible(modelLineNumber, modelColumn);
	}

	public getModelLineViewLineCount(modelLineNumber: number): number {
		return this._lines.getModelLineViewLineCount(modelLineNumber);
	}

	public setTabSize(newTabSize: number): boolean {
		if (!this._lines.setTabSize(newTabSize)) {
			return false;
		}
		this._tabSize = newTabSize;
		this._constructLines(false, null);
		return true;
	}

	public setWrappingSettings(fontInfo: FontInfo, wrappingStrategy: 'simple' | 'advanced', wrappingColumn: number, wrappingIndent: WrappingIndent, wordBreak: 'normal' | 'keepAll', useTwoCellFullwidthCharacters: boolean): boolean {
		const settings: RustViewLinesSettings = {
			...this._settings(),
			typicalHalfwidthCharacterWidth: fontInfo.typicalHalfwidthCharacterWidth,
			typicalFullwidthCharacterWidth: fontInfo.typicalFullwidthCharacterWidth,
			fontSize: fontInfo.fontSize,
			wrappingStrategy,
			wrappingColumn,
			wrappingIndent,
			wordBreak,
			useTwoCellFullwidthCharacters,
		};
		const change = this._lines.setWrappingSettings(settings, this._fontInfo.equals(fontInfo));
		if (change === 'unchanged') {
			return false;
		}

		this._fontInfo = fontInfo;
		this._wrappingStrategy = wrappingStrategy;
		this._wrappingColumn = wrappingColumn;
		this._wrappingIndent = wrappingIndent;
		this._wordBreak = wordBreak;
		this._useTwoCellFullwidthCharacters = useTwoCellFullwidthCharacters;

		let previousLineBreaks: (ModelLineProjectionData | null)[] | null = null;
		if (change === 'onlyWrappingColumnChanged') {
			previousLineBreaks = this._lines.takeLineBreaks().map(data => data && new ModelLineProjectionData(data.injectionOffsets, data.injectionOptions, data.breakOffsets, data.breakOffsetsVisibleColumn, data.wrappedTextIndentLength));
		}
		this._constructLines(false, previousLineBreaks);
		return true;
	}

	public createLineBreaksComputer(_context?: ILineBreaksComputerContext): ILineBreaksComputer {
		const lineBreaksComputerFactory = (
			this._wrappingStrategy === 'advanced'
				? this._domLineBreaksComputerFactory
				: this._monospaceLineBreaksComputerFactory
		);
		const context: ILineBreaksComputerContext = _context ?? {
			getLineContent: (lineNumber: number): string => this._model.getLineContent(lineNumber),
			getLineInjectedText: (lineNumber: number): LineInjectedText[] => this._model.getLineInjectedText(lineNumber, this._editorId),
			getTextBuffer: () => this._model.getTextBuffer(),
		};
		return lineBreaksComputerFactory.createLineBreaksComputer(context, this._fontInfo, this._tabSize, this._wrappingColumn, this._wrappingIndent, this._wordBreak, this._wrapOnEscapedLineFeeds, this._useTwoCellFullwidthCharacters);
	}

	public onModelFlushed(): void {
		this._hiddenAreasDecorationIds = this._model.deltaDecorations(this._hiddenAreasDecorationIds, []);
		const textBuffer = this._modelTextBuffer();
		if (textBuffer !== this._textBuffer) {
			this._textBuffer = textBuffer;
			this._lines.setTextBuffer(textBuffer.buffer);
		}
		this._lines.onModelFlushed(this._model.getVersionId(), this._computeLineBreaks(null));
	}

	public onModelLinesDeleted(versionId: number | null, fromLineNumber: number, toLineNumber: number): viewEvents.ViewLinesDeletedEvent | null {
		const event = this._lines.onModelLinesDeleted(versionId, fromLineNumber, toLineNumber);
		return event && new viewEvents.ViewLinesDeletedEvent(event.fromLineNumber, event.toLineNumber);
	}

	public onModelLinesInserted(versionId: number | null, fromLineNumber: number, toLineNumber: number, lineBreaks: (ModelLineProjectionData | null)[]): viewEvents.ViewLinesInsertedEvent | null {
		const event = this._lines.onModelLinesInserted(versionId, fromLineNumber, toLineNumber, lineBreaks);
		return event && new viewEvents.ViewLinesInsertedEvent(event.fromLineNumber, event.toLineNumber);
	}

	public onModelLineChanged(versionId: number | null, lineNumber: number, lineBreakData: ModelLineProjectionData | null): [boolean, viewEvents.ViewLinesChangedEvent | null, viewEvents.ViewLinesInsertedEvent | null, viewEvents.ViewLinesDeletedEvent | null] {
		const result = this._lines.onModelLineChanged(versionId, lineNumber, lineBreakData);
		return [
			result.lineMappingChanged,
			result.changed && new viewEvents.ViewLinesChangedEvent(result.changed.fromLineNumber, result.changed.count),
			result.inserted && new viewEvents.ViewLinesInsertedEvent(result.inserted.fromLineNumber, result.inserted.toLineNumber),
			result.deleted && new viewEvents.ViewLinesDeletedEvent(result.deleted.fromLineNumber, result.deleted.toLineNumber),
		];
	}

	public acceptVersionId(versionId: number): void {
		this._lines.acceptVersionId(versionId);
	}

	public getViewLineCount(): number {
		return this._lines.getViewLineCount();
	}

	public getActiveIndentGuide(viewLineNumber: number, minLineNumber: number, maxLineNumber: number): IActiveIndentGuideInfo {
		const modelLines = this._lines.getActiveIndentGuideModelLines(viewLineNumber, minLineNumber, maxLineNumber);
		const result = this._model.guides.getActiveIndentGuide(modelLines.lineNumber, modelLines.minLineNumber, modelLines.maxLineNumber);

		const viewStartPosition = this.convertModelPositionToViewPosition(result.startLineNumber, 1);
		const viewEndPosition = this.convertModelPositionToViewPosition(result.endLineNumber, this._model.getLineMaxColumn(result.endLineNumber));
		return {
			startLineNumber: viewStartPosition.lineNumber,
			endLineNumber: viewEndPosition.lineNumber,
			indent: result.indent
		};
	}

	public getViewLinesBracketGuides(viewStartLineNumber: number, viewEndLineNumber: number, activeViewPosition: IPosition | null, options: BracketGuideOptions): IndentGuide[][] {
		const modelActivePosition = activeViewPosition ? this.convertViewPositionToModelPosition(activeViewPosition.lineNumber, activeViewPosition.column) : null;
		const groups = this._lines.getViewLineInfosGroupedByModelRanges(viewStartLineNumber, viewEndLineNumber);

		// Project every column the guides of the groups' view lines need in one call: four per guide.
		const guidesPerGroup: IndentGuide[][][] = [];
		const firstPositionPerGroup: number[][] = [];
		const modelLineNumbers: number[] = [];
		const modelColumns: number[] = [];
		for (const group of groups) {
			const startLineNumber = group.modelRange.startLineNumber;
			const guidesPerModelLine = this._model.guides.getLinesBracketGuides(startLineNumber, group.modelRange.endLineNumber, modelActivePosition, options);
			const firstPosition = new Array<number>(guidesPerModelLine.length).fill(-1);
			for (const viewLine of group.viewLines) {
				const index = viewLine.modelLineNumber - startLineNumber;
				if (firstPosition[index] !== -1) {
					continue;
				}
				firstPosition[index] = modelLineNumbers.length;
				for (const g of guidesPerModelLine[index]) {
					modelLineNumbers.push(viewLine.modelLineNumber, viewLine.modelLineNumber, viewLine.modelLineNumber, viewLine.modelLineNumber);
					modelColumns.push(g.forWrappedLinesAfterColumn, g.forWrappedLinesBeforeOrAtColumn, g.column, g.horizontalLine ? g.horizontalLine.endColumn : 1);
				}
			}
			guidesPerGroup.push(guidesPerModelLine);
			firstPositionPerGroup.push(firstPosition);
		}
		const positions = modelLineNumbers.length > 0 ? this._lines.getViewPositionsOfModelPositions(modelLineNumbers, modelColumns) : NO_POSITIONS;

		const resultPerViewLine: IndentGuide[][] = [];
		for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
			const group = groups[groupIndex];
			for (const viewLineInfo of group.viewLines) {
				const index = viewLineInfo.modelLineNumber - group.modelRange.startLineNumber;
				const bracketGuides = guidesPerGroup[groupIndex][index];
				const firstPosition = firstPositionPerGroup[groupIndex][index];
				const wrappedLineIndex = viewLineInfo.wrappedLineIndex;

				// `[outputLineIndex, column, viewLineNumber, viewColumn]` of the guide's `which`th column.
				const position = (guideIndex: number, which: number) => 4 * (firstPosition + 4 * guideIndex + which);

				// visibleColumns stay as they are (this is a bug and needs to be fixed, but it is not a regression)
				// model-columns must be converted to view-model columns.
				const result = bracketGuides.map((g, guideIndex) => {
					if (g.forWrappedLinesAfterColumn !== -1) {
						if (positions[position(guideIndex, 0)] >= wrappedLineIndex) {
							return undefined;
						}
					}

					if (g.forWrappedLinesBeforeOrAtColumn !== -1) {
						if (positions[position(guideIndex, 1)] < wrappedLineIndex) {
							return undefined;
						}
					}

					if (!g.horizontalLine) {
						return g;
					}

					let column = -1;
					if (g.column !== -1) {
						const p = position(guideIndex, 2);
						if (positions[p] === wrappedLineIndex) {
							column = positions[p + 1];
						} else if (positions[p] < wrappedLineIndex) {
							column = viewLineInfo.minColumn;
						} else if (positions[p] > wrappedLineIndex) {
							return undefined;
						}
					}

					const p = position(guideIndex, 3);
					const viewPositionColumn = positions[p + 3];
					if (positions[p] === wrappedLineIndex) {
						return new IndentGuide(g.visibleColumn, column, g.className,
							new IndentGuideHorizontalLine(g.horizontalLine.top,
								viewPositionColumn),
							-1,
							-1,
						);
					} else if (positions[p] < wrappedLineIndex) {
						return undefined;
					} else {
						if (g.visibleColumn !== -1) {
							// Don't repeat horizontal lines that use visibleColumn for unrelated lines.
							return undefined;
						}
						return new IndentGuide(g.visibleColumn, column, g.className,
							new IndentGuideHorizontalLine(g.horizontalLine.top,
								viewLineInfo.maxColumn
							),
							-1,
							-1,
						);
					}
				});
				resultPerViewLine.push(result.filter((r): r is IndentGuide => !!r));
			}
		}

		return resultPerViewLine;
	}

	public getViewLinesIndentGuides(viewStartLineNumber: number, viewEndLineNumber: number): number[] {
		return this._lines.getViewLinesIndentGuides(viewStartLineNumber, viewEndLineNumber, (startLineNumber, endLineNumber) => this._model.guides.getLinesIndentGuides(startLineNumber, endLineNumber));
	}

	public getViewLineContent(viewLineNumber: number): string {
		return this._lines.getViewLineContent(viewLineNumber);
	}

	public getViewLineCharContainingColumn(viewLineNumber: number, column: number): [startColumn: number, text: string] | undefined {
		// The cursor asks at valid columns; `getCharContainingOffset` at negative offsets is left to the TS.
		return column >= 1 ? this._lines.getViewLineCharContainingColumn?.(viewLineNumber, column) : undefined;
	}

	public getViewLineLength(viewLineNumber: number): number {
		return this._lines.getViewLineLength(viewLineNumber);
	}

	public getViewLineMinColumn(viewLineNumber: number): number {
		return this._lines.getViewLineMinColumn(viewLineNumber);
	}

	public getViewLineMaxColumn(viewLineNumber: number): number {
		return this._lines.getViewLineMaxColumn(viewLineNumber);
	}

	public getViewLineContinuesWithWrappedLine(viewLineNumber: number): boolean {
		return this._lines.getViewLineContinuesWithWrappedLine(viewLineNumber);
	}

	public getViewLineData(viewLineNumber: number): ViewLineData {
		return this.getViewLinesData(viewLineNumber, viewLineNumber, [true])[0]!;
	}

	public getViewLineTokenMetadataAt(viewLineNumber: number, column: number): number | undefined {
		return column >= 1 ? this._lines.getViewLineTokenMetadataAt?.(viewLineNumber, column, this._tokens) : undefined;
	}

	public getViewLinesData(viewStartLineNumber: number, viewEndLineNumber: number, needed: boolean[]): Array<ViewLineData | null> {
		const lines = this._lines.getViewLinesData(viewStartLineNumber, viewEndLineNumber, needed, this._tokens);
		return lines.map(line => line && toViewLineData(line, this._languageIdCodec!));
	}

	/** The lines and their tokens, for a renderer of the same `@vscode/editor-view` module to read in place. */
	public getRustSource(): RustViewLinesSource<InjectedTextOptions> {
		return { lines: this._lines, tokens: this._tokens, decorations: this._model.getRustDecorationsTrees?.() };
	}

	public validateViewPosition(viewLineNumber: number, viewColumn: number, expectedModelPosition: Position): Position {
		this._lines.validateViewPosition(viewLineNumber, viewColumn, expectedModelPosition);
		return this._resultPosition();
	}

	public validateViewRange(viewRange: Range, expectedModelRange: Range): Range {
		this._lines.validateViewRange(viewRange, expectedModelRange);
		return this._resultRange();
	}

	public convertViewPositionToModelPosition(viewLineNumber: number, viewColumn: number): Position {
		this._lines.convertViewPositionToModelPosition(viewLineNumber, viewColumn);
		return this._resultPosition();
	}

	public convertViewRangeToModelRange(viewRange: Range): Range {
		this._lines.convertViewRangeToModelRange(viewRange);
		return this._resultRange();
	}

	public convertModelPositionToViewPosition(modelLineNumber: number, modelColumn: number, affinity: PositionAffinity = PositionAffinity.None, allowZeroLineNumber: boolean = false, belowHiddenRanges: boolean = false): Position {
		this._lines.convertModelPositionToViewPosition(modelLineNumber, modelColumn, affinity, allowZeroLineNumber, belowHiddenRanges);
		return this._resultPosition();
	}

	public convertModelRangeToViewRange(modelRange: Range, affinity: PositionAffinity = PositionAffinity.Left): Range {
		this._lines.convertModelRangeToViewRange(modelRange, affinity);
		return this._resultRange();
	}

	public getViewLineNumberOfModelPosition(modelLineNumber: number, modelColumn: number): number {
		return this._lines.getViewLineNumberOfModelPosition(modelLineNumber, modelColumn);
	}

	public getViewLineNumbersOfModelPositions(modelLineNumbers: readonly number[], modelColumns: readonly number[]): ArrayLike<number> | undefined {
		return this._lines.getViewLineNumbersOfModelPositions?.(modelLineNumbers, modelColumns);
	}

	public getOverviewRulerDecorations(ownerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, theme: IColorTheme): OverviewRulerDecorationsGroup[] | undefined {
		const trees = this._model.getRustDecorationsTrees?.();
		if (!trees || !this._lines.getOverviewRulerDecorations) {
			return undefined;
		}
		if (theme !== this._rulerTheme) {
			this.invalidateOverviewRulerColors();
			this._rulerTheme = theme;
		}
		const groups = this._lines.getOverviewRulerDecorations(trees, ownerId, filterOutValidation, filterFontDecorations, this._model.getVersionId(), key => {
			const options = decorationOptionsKeys.optionsOf(key);
			const ruler = options?.overviewRuler;
			if (!ruler || <number>ruler.position === 0) {
				return null;
			}
			const color = ruler.resolveColor(theme);
			let colorId = this._rulerColorIds.get(color);
			if (colorId === undefined) {
				colorId = this._rulerColors.length;
				this._rulerColors.push(color);
				this._rulerColorIds.set(color, colorId);
			}
			return { colorId, zIndex: options.zIndex, lane: ruler.position };
		});
		return groups.map(group => new OverviewRulerDecorationsGroup(this._rulerColors[group.colorId], group.zIndex, group.data));
	}

	public invalidateOverviewRulerColors(): void {
		this._lines.clearOverviewRulerPaints?.();
		this._rulerColors = [];
		this._rulerColorIds.clear();
		this._rulerTheme = undefined;
	}

	public convertModelDecorationRangesToViewRanges(ranges: Float64Array, wholeLine: Uint8Array): Float64Array | undefined {
		return this._lines.convertModelDecorationRangesToViewRanges?.(ranges, wholeLine);
	}

	public getDecorationsModelRange(range: Range): Range | null {
		const modelRanges = this._lines.getDecorationsModelRanges(range);
		return Array.isArray(modelRanges) ? null : Range.lift(modelRanges);
	}

	public getDecorationsInRange(range: Range, ownerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, onlyMinimapDecorations: boolean, onlyMarginDecorations: boolean): IModelDecoration[] {
		const modelRanges = this._lines.getDecorationsModelRanges(range);
		if (!Array.isArray(modelRanges)) {
			return this._model.getDecorationsInRange(modelRanges, ownerId, filterOutValidation, filterFontDecorations, onlyMinimapDecorations, onlyMarginDecorations);
		}

		let result: IModelDecoration[] = [];
		for (const modelRange of modelRanges) {
			result = result.concat(this._model.getDecorationsInRange(modelRange, ownerId, filterOutValidation, filterFontDecorations, onlyMinimapDecorations));
		}

		result.sort((a, b) => {
			const res = Range.compareRangesUsingStarts(a.range, b.range);
			if (res === 0) {
				if (a.id < b.id) {
					return -1;
				}
				if (a.id > b.id) {
					return 1;
				}
				return 0;
			}
			return res;
		});

		// Eliminate duplicate decorations that might have intersected our visible ranges multiple times
		const finalResult: IModelDecoration[] = [];
		let finalResultLen = 0;
		let prevDecId: string | null = null;
		for (const dec of result) {
			const decId = dec.id;
			if (prevDecId === decId) {
				continue;
			}
			prevDecId = decId;
			finalResult[finalResultLen++] = dec;
		}

		return finalResult;
	}

	public getInjectedTextAt(position: Position): InjectedText | null {
		const options = this._lines.getInjectedTextAt(position.lineNumber, position.column);
		return options ? new InjectedText(options) : null;
	}

	public normalizePosition(position: Position, affinity: PositionAffinity): Position {
		this._lines.normalizePosition(position.lineNumber, position.column, affinity);
		return this._resultPosition();
	}

	public getLineIndentColumn(lineNumber: number): number {
		return this._lines.getLineIndentColumn(lineNumber);
	}

	private _resultPosition(): Position {
		return new Position(this._lines.resultLineNumber, this._lines.resultColumn);
	}

	private _resultRange(): Range {
		const lines = this._lines;
		return new Range(lines.resultLineNumber, lines.resultColumn, lines.resultEndLineNumber, lines.resultEndColumn);
	}
}

function toViewLineData(line: RustViewLineData<InjectedTextOptions>, languageIdCodec: ILanguageIdCodec): ViewLineData {
	let inlineDecorations: InlineDecoration[] | null = null;
	for (const decoration of line.inlineDecorations ?? []) {
		const options = decoration.options;
		if (!options.inlineClassName) {
			continue;
		}
		const type = (
			decoration.isWidthOnly
				? InlineDecorationType.WidthOnly
				: options.inlineClassNameAffectsLetterSpacing
					? InlineDecorationType.RegularAffectingLetterSpacing
					: InlineDecorationType.Regular
		);
		const range = new Range(decoration.viewLineNumber, decoration.startColumn, decoration.viewLineNumber, decoration.endColumn);
		(inlineDecorations ??= []).push(new InlineDecoration(range, options.inlineClassName, type));
	}
	const tokens = line.tokens;
	const tokensLength = tokens.length > 1 ? tokens[tokens.length - 2] : 0;
	return new ViewLineData(
		line.content,
		line.continuesWithWrappedLine,
		line.minColumn,
		line.maxColumn,
		line.startVisibleColumn,
		tokensLength === line.content.length ? new LineTokens(tokens, line.content, languageIdCodec) : new StaleViewLineTokens(tokens, line.content, languageIdCodec),
		inlineDecorations
	);
}

/**
 * The tokens of a view line whose model line's tokens are stale, not as long as its text. The model already
 * reported that when it read them, and VS Code's view lines take them as they are: a wrapped line past them
 * gets the last token, which `SliceLineTokens.getEndOffset` reports ending before the line's start, negative.
 * `LineTokens` over them would report the mismatch again, and read negative end offsets as large ones.
 */
class StaleViewLineTokens implements IViewLineTokens {

	constructor(
		private readonly _tokens: Uint32Array,
		private readonly _text: string,
		public readonly languageIdCodec: ILanguageIdCodec,
	) { }

	public equals(other: IViewLineTokens): boolean {
		if (!(other instanceof StaleViewLineTokens) || this._text !== other._text || this._tokens.length !== other._tokens.length) {
			return false;
		}
		return this._tokens.every((value, i) => value === other._tokens[i]);
	}

	public getCount(): number {
		return this._tokens.length >>> 1;
	}

	public getEndOffset(tokenIndex: number): number {
		return this._tokens[tokenIndex << 1] | 0;
	}

	public getMetadata(tokenIndex: number): number {
		return this._tokens[(tokenIndex << 1) + 1];
	}

	public getStandardTokenType(tokenIndex: number): StandardTokenType {
		return TokenMetadata.getTokenType(this.getMetadata(tokenIndex));
	}

	public getForeground(tokenIndex: number): ColorId {
		return TokenMetadata.getForeground(this.getMetadata(tokenIndex));
	}

	public getClassName(tokenIndex: number): string {
		return TokenMetadata.getClassNameFromMetadata(this.getMetadata(tokenIndex));
	}

	public getInlineStyle(tokenIndex: number, colorMap: string[]): string {
		return TokenMetadata.getInlineStyleFromMetadata(this.getMetadata(tokenIndex), colorMap);
	}

	public getPresentation(tokenIndex: number): ITokenPresentation {
		return TokenMetadata.getPresentationFromMetadata(this.getMetadata(tokenIndex));
	}

	public getLanguageId(tokenIndex: number): string {
		return this.languageIdCodec.decodeLanguageId(TokenMetadata.getLanguageId(this.getMetadata(tokenIndex)));
	}

	/** `LineTokens.findIndexInTokensArray` over the signed end offsets. */
	public findTokenIndexAtOffset(offset: number): number {
		let low = 0;
		let high = this.getCount() - 1;
		while (low < high) {
			const mid = low + Math.floor((high - low) / 2);
			const endOffset = this.getEndOffset(mid);
			if (endOffset === offset) {
				return mid + 1;
			} else if (endOffset < offset) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}
		return low;
	}

	public getLineContent(): string {
		return this._text;
	}

	public getTokenText(tokenIndex: number): string {
		return this._text.substring(tokenIndex > 0 ? this.getEndOffset(tokenIndex - 1) : 0, this.getEndOffset(tokenIndex));
	}

	public forEach(callback: (tokenIndex: number) => void): void {
		for (let tokenIndex = 0; tokenIndex < this.getCount(); tokenIndex++) {
			callback(tokenIndex);
		}
	}
}

class RustCoordinatesConverter implements ICoordinatesConverter {

	constructor(private readonly _lines: RustViewModelLines) { }

	// View -> Model conversion and related methods

	public convertViewPositionToModelPosition(viewPosition: Position): Position {
		return this._lines.convertViewPositionToModelPosition(viewPosition.lineNumber, viewPosition.column);
	}

	public convertViewRangeToModelRange(viewRange: Range): Range {
		return this._lines.convertViewRangeToModelRange(viewRange);
	}

	public validateViewPosition(viewPosition: Position, expectedModelPosition: Position): Position {
		return this._lines.validateViewPosition(viewPosition.lineNumber, viewPosition.column, expectedModelPosition);
	}

	public validateViewRange(viewRange: Range, expectedModelRange: Range): Range {
		return this._lines.validateViewRange(viewRange, expectedModelRange);
	}

	// Model -> View conversion and related methods

	public convertModelPositionToViewPosition(modelPosition: Position, affinity?: PositionAffinity, allowZero?: boolean, belowHiddenRanges?: boolean): Position {
		return this._lines.convertModelPositionToViewPosition(modelPosition.lineNumber, modelPosition.column, affinity, allowZero, belowHiddenRanges);
	}

	public convertModelRangeToViewRange(modelRange: Range, affinity?: PositionAffinity): Range {
		return this._lines.convertModelRangeToViewRange(modelRange, affinity);
	}

	public modelPositionIsVisible(modelPosition: Position): boolean {
		return this._lines.modelPositionIsVisible(modelPosition.lineNumber, modelPosition.column);
	}

	public getModelLineViewLineCount(modelLineNumber: number): number {
		return this._lines.getModelLineViewLineCount(modelLineNumber);
	}

	public getViewLineNumberOfModelPosition(modelLineNumber: number, modelColumn: number): number {
		return this._lines.getViewLineNumberOfModelPosition(modelLineNumber, modelColumn);
	}

	public convertModelDecorationRangesToViewRanges(ranges: Float64Array, wholeLine: Uint8Array): Float64Array | undefined {
		return this._lines.convertModelDecorationRangesToViewRanges(ranges, wholeLine);
	}
}
