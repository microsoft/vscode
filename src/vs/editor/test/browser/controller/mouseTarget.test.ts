/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../platform/theme/test/common/testThemeService.js';
import { IPointerHandlerHelper } from '../../../browser/controller/mouseHandler.js';
import { MouseTarget, MouseTargetFactory, PointerHandlerLastRenderData } from '../../../browser/controller/mouseTarget.js';
import { MouseTargetType } from '../../../browser/editorBrowser.js';
import { CoordinatesRelativeToEditor, EditorPagePosition, PageCoordinates } from '../../../browser/editorDom.js';
import { HorizontalPosition } from '../../../browser/view/renderingContext.js';
import { PartFingerprint, PartFingerprints } from '../../../browser/view/viewPart.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { testViewModel } from '../viewModel/testViewModel.js';

suite('MouseTargetFactory', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a double click over the caret can hit either adjacent character (#299465)', () => {
		testViewModel([`foo 'bar' baz`], {}, (viewModel, _model, configuration) => {
			const helper = upcastPartial<IPointerHandlerHelper>({
				visibleRangeForPosition: (_line, column) => new HorizontalPosition(false, (column - 1) * 8),
			});
			const factory = new MouseTargetFactory(new ViewContext(configuration, new TestColorTheme(), viewModel), helper);
			const { contentLeft } = configuration.options.get(EditorOption.layoutInfo);
			const hit = (column: number, offset: number) => {
				const target = MouseTarget.createContentText(null, column, new Position(1, column), null, { mightBeForeignElement: false, injectedText: null });
				return factory.getDoubleClickRange(target, new CoordinatesRelativeToEditor(contentLeft + offset, 5));
			};

			// The closing quote spans pixels [64, 72). Check both boundaries and their neighbors.
			assert.deepStrictEqual([hit(9, 63), hit(9, 64), hit(10, 71), hit(10, 72), hit(9, 72), hit(10, 63)], [
				new Range(1, 8, 1, 9), new Range(1, 9, 1, 10), new Range(1, 9, 1, 10), new Range(1, 10, 1, 11), undefined, undefined,
			]);
		});
	});

	test('a renderer hit test on injected text reports it, like the DOM hit test', () => {
		testViewModel(['let y = 1;'], {}, (viewModel, model, configuration) => {
			model.deltaDecorations([], [{
				range: new Range(1, 6, 1, 6),
				options: { description: 'inlay-hint', after: { content: ': number' }, showIfCollapsed: true }
			}]);

			// A renderer such as the GPU editorView paints the text itself, so the event targets the `.view-lines` container
			const viewDomNode = document.createElement('div');
			const overflowGuard = viewDomNode.appendChild(document.createElement('div'));
			PartFingerprints.write(overflowGuard, PartFingerprint.OverflowGuard);
			const scrollableElement = overflowGuard.appendChild(document.createElement('div'));
			PartFingerprints.write(scrollableElement, PartFingerprint.ScrollableElement);
			const linesContent = scrollableElement.appendChild(document.createElement('div'));
			const viewLines = linesContent.appendChild(document.createElement('div'));
			PartFingerprints.write(viewLines, PartFingerprint.ViewLines);

			// Every view column, injected text included, is 10px wide
			const viewHelper: IPointerHandlerHelper = {
				viewDomNode,
				marginDomNode: document.createElement('div'),
				linesContentDomNode: linesContent,
				viewLinesDomNode: viewLines,
				viewLineHitTestProvider: {
					getLineWidth: lineNumber => (viewModel.getLineMaxColumn(lineNumber) - 1) * 10,
					getPositionAtCoordinate: (lineNumber, offset) => new Position(lineNumber, Math.round(offset / 10) + 1),
				},
				focusTextArea: () => { },
				dispatchTextAreaEvent: () => { },
				getLastRenderData: () => new PointerHandlerLastRenderData([], null),
				renderNow: () => { },
				shouldSuppressMouseDownOnViewZone: () => false,
				shouldSuppressMouseDownOnWidget: () => false,
				getPositionFromDOMInfo: () => null,
				visibleRangeForPosition: () => null,
				getLineWidth: lineNumber => (viewModel.getLineMaxColumn(lineNumber) - 1) * 10,
			};
			const factory = new MouseTargetFactory(new ViewContext(configuration, new TestColorTheme(), viewModel), viewHelper);
			const { contentLeft } = configuration.options.get(EditorOption.layoutInfo);

			const hitTest = (offset: number) => {
				const x = contentLeft + offset;
				const target = factory.createMouseTarget(new PointerHandlerLastRenderData([], null), new EditorPagePosition(0, 0, 1000, 100), new PageCoordinates(x, 5), new CoordinatesRelativeToEditor(x, 5), viewLines);
				const detail = target.type === MouseTargetType.CONTENT_TEXT ? target.detail : undefined;
				return {
					type: target.type,
					position: target.position,
					injectedText: detail?.injectedText?.options.content ?? null,
					mightBeForeignElement: detail?.mightBeForeignElement,
				};
			};

			// The view line is `let y: number = 1;`, and `: number` is view columns 6 to 14
			assert.deepStrictEqual([hitTest(22), hitTest(98), hitTest(152)], [
				{ type: MouseTargetType.CONTENT_TEXT, position: new Position(1, 3), injectedText: null, mightBeForeignElement: false },
				{ type: MouseTargetType.CONTENT_TEXT, position: new Position(1, 6), injectedText: ': number', mightBeForeignElement: true },
				{ type: MouseTargetType.CONTENT_TEXT, position: new Position(1, 16), injectedText: null, mightBeForeignElement: false },
			]);
		});
	});
});
