/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../platform/theme/test/common/testThemeService.js';
import { IPointerHandlerHelper } from '../../../browser/controller/mouseHandler.js';
import { MouseTargetFactory, PointerHandlerLastRenderData } from '../../../browser/controller/mouseTarget.js';
import { MouseTargetType } from '../../../browser/editorBrowser.js';
import { CoordinatesRelativeToEditor, EditorPagePosition, PageCoordinates } from '../../../browser/editorDom.js';
import { PartFingerprint, PartFingerprints } from '../../../browser/view/viewPart.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { instantiateTextModel } from '../../common/testTextModel.js';
import { createCodeEditorServices } from '../testCodeEditor.js';
import { testViewModel } from '../viewModel/testViewModel.js';

suite('MouseTargetFactory', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the DOM hit test snaps to the same document position at both edges of decoration text', () => {
		const container = document.body.appendChild(document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const style = container.appendChild(document.createElement('style'));
		style.textContent = '.test-injected-text::before { content: "____________"; }';
		const instantiationService = createCodeEditorServices(store);
		const editor = store.add(instantiationService.createInstance(CodeEditorWidget, container, {
			dimension: { width: 800, height: 100 },
			fontFamily: 'monospace',
		}, { contributions: [] }));
		const model = store.add(instantiateTextModel(instantiationService, 'abc=def'));
		editor.setModel(model);
		model.deltaDecorations([], [{
			range: new Range(1, 4, 1, 4),
			options: { description: 'injected text', beforeContentClassName: 'test-injected-text', showIfCollapsed: true }
		}]);
		editor.render(true);

		const span = container.querySelector('.test-injected-text');
		assert.ok(span);
		const { left, right, top, height, width } = span.getBoundingClientRect();
		assert.ok(width > 0);
		const y = top + height / 2;
		const charWidth = width / 12;
		const hits = [
			{ x: left - charWidth * 0.75, column: 3 },
			{ x: left - charWidth * 0.25, column: 4 },
			{ x: left + charWidth * 0.25, column: 4 },
			{ x: right - charWidth * 0.25, column: 4 },
			{ x: right + charWidth * 0.25, column: 4 },
			{ x: right + charWidth * 0.75, column: 5 },
		];
		for (const { x, column } of hits) {
			const target = editor.getTargetAtClientPoint(x, y);
			assert.strictEqual(target?.type, MouseTargetType.CONTENT_TEXT);
			assert.deepStrictEqual(target.position, new Position(1, column));
		}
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
