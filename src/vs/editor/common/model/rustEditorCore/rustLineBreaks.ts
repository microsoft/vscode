/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WrappingIndent } from '../../config/editorOptions.js';
import { FontInfo } from '../../config/fontInfo.js';
import { ILineBreaksComputer, ILineBreaksComputerContext, ILineBreaksComputerFactory, ModelLineProjectionData } from '../../modelLineProjectionData.js';
import { LineInjectedText } from '../../textModelEvents.js';
import { RustLineBreaksRequest, RustMonospaceLineBreaks } from './rustEditorCoreTypes.js';
import { RustTextBuffer } from './rustTextBuffer.js';

/**
 * Soft wrapping of monospace text computed by the Rust editor core, a batch of lines per call.
 */
export class RustMonospaceLineBreaksComputerFactory implements ILineBreaksComputerFactory {

	constructor(private readonly _lineBreaks: RustMonospaceLineBreaks) { }

	public createLineBreaksComputer(context: ILineBreaksComputerContext, fontInfo: FontInfo, tabSize: number, wrappingColumn: number, wrappingIndent: WrappingIndent, wordBreak: 'normal' | 'keepAll', wrapOnEscapedLineFeeds: boolean, useTwoCellFullwidthCharacters: boolean): ILineBreaksComputer {
		const lineNumbers: number[] = [];
		const previousBreakingData: (ModelLineProjectionData | null)[] = [];
		return {
			addRequest: (lineNumber: number, previousLineBreakData: ModelLineProjectionData | null) => {
				lineNumbers.push(lineNumber);
				previousBreakingData.push(previousLineBreakData);
			},
			finalize: () => {
				const injectedTexts: (LineInjectedText[] | null)[] = [];
				const requests: (Omit<RustLineBreaksRequest, 'lineText'> & { lineNumber: number })[] = [];
				for (let i = 0; i < lineNumbers.length; i++) {
					const injectedText = context.getLineInjectedText(lineNumbers[i]);
					const previous = previousBreakingData[i];
					injectedTexts.push(injectedText);
					requests.push({
						lineNumber: lineNumbers[i],
						injectedText: injectedText && injectedText.map(text => ({
							column: text.column,
							content: text.options.content,
							widthInEm: text.options.widthInEm,
							cursorStops: text.options.cursorStops ?? undefined,
						})),
						// Break data with injected text is never reused.
						previous: previous && !previous.injectionOptions ? previous : null,
					});
				}
				const options = {
					typicalHalfwidthCharacterWidth: fontInfo.typicalHalfwidthCharacterWidth,
					typicalFullwidthCharacterWidth: fontInfo.typicalFullwidthCharacterWidth,
					fontSize: fontInfo.fontSize,
					tabSize,
					wrappingColumn,
					wrappingIndent,
					wordBreak,
					wrapOnEscapedLineFeeds,
					useTwoCellFullwidthCharacters,
				};
				const textBuffer = context.getTextBuffer?.();
				const results = textBuffer instanceof RustTextBuffer && this._lineBreaks.computeForBuffer
					? this._lineBreaks.computeForBuffer(options, textBuffer.buffer, requests)
					: this._lineBreaks.compute(options, requests.map(request => ({ ...request, lineText: context.getLineContent(request.lineNumber) })));
				return results.map((result, i) => {
					if (!result) {
						return null;
					}
					const injectionOptions = result.injectionIndices && result.injectionIndices.map(index => injectedTexts[i]![index].options);
					return new ModelLineProjectionData(result.injectionOffsets, injectionOptions, result.breakOffsets, result.breakOffsetsVisibleColumn, result.wrappedTextIndentLength);
				});
			}
		};
	}
}
