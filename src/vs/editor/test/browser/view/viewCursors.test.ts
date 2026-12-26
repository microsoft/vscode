/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../platform/theme/test/common/testThemeService.js';
import { HorizontalPosition, HorizontalRange, IViewLines, LineVisibleRanges, RenderingContext } from '../../../browser/view/renderingContext.js';
import { ViewCursors } from '../../../browser/viewParts/viewCursors/viewCursors.js';
import { IEditorOptions } from '../../../common/config/editorOptions.js';
import { Selection } from '../../../common/core/selection.js';
import { CursorChangeReason } from '../../../common/cursorEvents.js';
import { ViewCursorStateChangedEvent, ViewTokensChangedEvent } from '../../../common/viewEvents.js';
import { ViewportData } from '../../../common/viewLayout/viewLinesViewportData.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { ViewModel } from '../../../common/viewModel/viewModelImpl.js';
import { testViewModel } from '../viewModel/testViewModel.js';

suite('ViewCursors', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const lineHeight = 19;

	/** Measures every line, also those outside the viewport, as a GPU text renderer can. */
	const viewLines: IViewLines = {
		linesVisibleRangesForRange: range => [new LineVisibleRanges(false, range.startLineNumber, [new HorizontalRange(range.startColumn * 10, 10)], false)],
		visibleRangeForPosition: position => new HorizontalPosition(false, position.column * 10)
	};

	/** Puts a cursor on each of the lines, with the first one as the primary cursor. */
	function withCursors(cursorLines: number[], options: IEditorOptions, callback: (viewCursors: ViewCursors, viewModel: ViewModel) => void): void {
		testViewModel(Array.from({ length: 100 }, () => 'text'), { lineHeight, ...options }, (viewModel, _model, configuration) => {
			const viewCursors = new ViewCursors(new ViewContext(configuration, new TestColorTheme(), viewModel));
			try {
				const selections = cursorLines.map(lineNumber => new Selection(lineNumber, 2, lineNumber, 2));
				viewCursors.onCursorStateChanged(new ViewCursorStateChangedEvent(selections, selections, CursorChangeReason.NotSet));
				callback(viewCursors, viewModel);
			} finally {
				viewCursors.dispose();
			}
		});
	}

	/** Renders the viewport, and returns the lines on which a cursor is shown. */
	function render(viewCursors: ViewCursors, viewModel: ViewModel, startLineNumber: number, endLineNumber: number): number[] {
		const viewportData = new ViewportData([], {
			bigNumbersDelta: 0,
			startLineNumber,
			endLineNumber,
			relativeVerticalOffset: Array.from({ length: endLineNumber - startLineNumber + 1 }, (_, i) => (startLineNumber - 1 + i) * lineHeight),
			centeredLineNumber: startLineNumber,
			completelyVisibleStartLineNumber: startLineNumber,
			completelyVisibleEndLineNumber: endLineNumber,
			lineHeight
		}, [], viewModel);
		const ctx = new RenderingContext(viewModel.viewLayout, viewportData, viewLines);
		viewCursors.prepareRender(ctx);
		viewCursors.render(ctx);
		return viewCursors.getLastRenderData().map(data => data.position.lineNumber);
	}

	for (const cursorStyle of ['line', 'block'] as const) {
		test(`renders only the ${cursorStyle} cursors in the viewport, without reading other lines`, () => {
			withCursors([1, 9, 10, 15, 20, 21, 100], { cursorStyle }, (viewCursors, viewModel) => {
				const getLineContent = sinon.spy(viewModel, 'getLineContent');
				const rendered = render(viewCursors, viewModel, 10, 20);
				const linesRead = [...new Set(getLineContent.args.map(([lineNumber]) => lineNumber))];
				const displayed = Array.from(viewCursors.getDomNode().domNode.children).filter(node => (node as HTMLElement).style.display === 'block').length;
				const renderedAfterScrolling = render(viewCursors, viewModel, 21, 100);
				assert.deepStrictEqual(
					{ rendered, linesRead, displayed, renderedAfterScrolling },
					{ rendered: [10, 15, 20], linesRead: [10, 15, 20], displayed: 3, renderedAfterScrolling: [21, 100] }
				);
			});
		});
	}

	test('renders for token changes only on the lines of cursors in the viewport', () => {
		withCursors([1, 10, 20, 50], {}, (viewCursors, viewModel) => {
			const onTokensChanged = (...ranges: [number, number][]) => viewCursors.onTokensChanged(
				new ViewTokensChangedEvent(ranges.map(([fromLineNumber, toLineNumber]) => ({ fromLineNumber, toLineNumber })))
			);
			const beforeFirstRender = onTokensChanged([50, 50]);
			render(viewCursors, viewModel, 10, 20);
			const actual = {
				beforeFirstRender,
				primaryOutside: onTokensChanged([1, 9]),
				secondaryOutside: onTokensChanged([21, 100]),
				visibleLineWithoutCursor: onTokensChanged([11, 19]),
				overlapsViewportButNotItsCursors: onTokensChanged([1, 1], [12, 13], [50, 50]),
				firstVisibleLine: onTokensChanged([1, 10]),
				lastVisibleLine: onTokensChanged([20, 100]),
				oneOfSeveralRanges: onTokensChanged([1, 1], [20, 20])
			};
			render(viewCursors, viewModel, 40, 60);
			assert.deepStrictEqual({ ...actual, afterScrolling: onTokensChanged([50, 50]) }, {
				beforeFirstRender: true,
				primaryOutside: false,
				secondaryOutside: false,
				visibleLineWithoutCursor: false,
				overlapsViewportButNotItsCursors: false,
				firstVisibleLine: true,
				lastVisibleLine: true,
				oneOfSeveralRanges: true,
				afterScrolling: true
			});
		});
	});
});
