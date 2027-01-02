/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Event } from '../../../../base/common/event.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../browser/view/renderingContext.js';
import { DecorationsOverviewRuler, IOverviewRulerPainterFrame } from '../../../browser/viewParts/overviewRuler/decorationsOverviewRuler.js';
import { Range } from '../../../common/core/range.js';
import { Selection } from '../../../common/core/selection.js';
import { OverviewRulerLane } from '../../../common/model.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { testViewModel } from '../viewModel/testViewModel.js';

suite('DecorationsOverviewRuler', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createRuler(context: ViewContext, frames: IOverviewRulerPainterFrame[]) {
		const ruler = store.add(new DecorationsOverviewRuler(context, {
			canPaint: true,
			onDidChangeCanPaint: Event.None,
			paint(_canvas, frame) {
				frames.push(frame);
				return true;
			},
			release() { }
		}));
		const render = () => {
			if (ruler.shouldRender()) {
				ruler.render(upcastPartial<RestrictedRenderingContext>({}));
				ruler.onDidRender();
			}
		};
		return { ruler, render };
	}

	const marker = (line: number, column = 1) => ({
		range: new Range(line, column, line, column + 1),
		options: { description: 'test', overviewRuler: { color: '#ff0000', position: OverviewRulerLane.Right } }
	});

	test('cursor-only frames reuse decoration groups without masking pending changes', () => {
		const frames: IOverviewRulerPainterFrame[] = [];
		const queries: number[] = [];
		testViewModel(['abc', 'def', 'ghi', 'jkl'], {}, (viewModel, model, configuration) => {
			const { ruler, render } = createRuler(new ViewContext(configuration, new TestColorTheme(), viewModel), frames);
			const reads = sinon.spy(viewModel, 'getAllOverviewRulerDecorations');
			const renderAndCount = () => {
				render();
				queries.push(reads.callCount);
			};
			const move = (line: number, column: number) => viewModel.setSelections('test', [new Selection(line, column, line, column)]);

			try {
				const ids = model.deltaDecorations([], [marker(3)]);
				renderAndCount();
				move(1, 2);
				renderAndCount();
				move(2, 2);
				renderAndCount();

				model.deltaDecorations(ids, [marker(4)]);
				move(2, 3);
				renderAndCount();
				viewModel.setHiddenAreas([new Range(1, 1, 1, 1)]);
				renderAndCount();
				ruler.forceShouldRender();
				move(2, 1);
				renderAndCount();
			} finally {
				reads.restore();
				ruler.dispose();
			}
		});
		assert.deepStrictEqual(queries, [1, 1, 1, 2, 3, 4]);
		assert.deepStrictEqual(frames.map(frame => ({
			cursor: frame.cursors[0].position.lineNumber,
			marker: frame.decorations[0].data[1],
			changed: frame.decorationsChanged
		})), [
			{ cursor: 1, marker: 3, changed: true },
			{ cursor: 2, marker: 3, changed: false },
			{ cursor: 2, marker: 4, changed: true },
			{ cursor: 1, marker: 3, changed: true },
			{ cursor: 1, marker: 3, changed: false },
		]);
	});

	test('injected text can move a marker within a wrapped line or rewrap an earlier line', () => {
		const frames: IOverviewRulerPainterFrame[] = [];
		const hint = (line: number, column: number) => ({
			range: new Range(line, column, line, column),
			options: { description: 'inlay', before: { content: 'xyz' }, showIfCollapsed: true }
		});
		testViewModel(['abcdefghi', 'abcdefghijklmn'], { wordWrap: 'wordWrapColumn', wordWrapColumn: 10, scrollBeyondLastLine: false }, (viewModel, model, configuration) => {
			const { ruler, render } = createRuler(new ViewContext(configuration, new TestColorTheme(), viewModel), frames);
			try {
				model.deltaDecorations([], [marker(2, 9)]);
				render();
				const injected = model.deltaDecorations([], [hint(2, 2)]);
				render();
				model.deltaDecorations(injected, []);
				render();
				model.deltaDecorations([], [hint(1, 2), hint(2, 13)]);
				render();
			} finally {
				ruler.dispose();
			}
		});
		assert.deepStrictEqual(frames.map(frame => frame.decorations[0].data[1]), [2, 3, 2, 3]);
	});
});
