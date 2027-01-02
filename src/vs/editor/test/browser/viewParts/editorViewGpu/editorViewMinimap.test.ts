/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../../browser/view/renderingContext.js';
import { IMinimapPainterFrame, Minimap } from '../../../../browser/viewParts/minimap/minimap.js';
import { CursorChangeReason } from '../../../../common/cursorEvents.js';
import { Range } from '../../../../common/core/range.js';
import { Selection } from '../../../../common/core/selection.js';
import { MinimapPosition } from '../../../../common/model.js';
import { ViewCursorStateChangedEvent, ViewDecorationsChangedEvent } from '../../../../common/viewEvents.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { createTextModel } from '../../../common/testTextModel.js';
import { TestConfiguration } from '../../config/testConfiguration.js';
import { createTestCodeEditor } from '../../testCodeEditor.js';

suite('EditorView minimap', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a cursor move repaints without collecting decorations again', () => {
		const model = store.add(createTextModel('one\ntwo\nthree'));
		const editor = store.add(createTestCodeEditor(model));
		model.deltaDecorations([], [{ range: new Range(2, 1, 2, 4), options: { description: 'test', minimap: { color: '#ff0000', position: MinimapPosition.Inline } } }]);
		const viewModel = editor.getViewModel()!;
		let queries = 0;
		const getMinimapDecorationsInRange = viewModel.getMinimapDecorationsInRange.bind(viewModel);
		viewModel.getMinimapDecorationsInRange = range => {
			queries++;
			return getMinimapDecorationsInRange(range);
		};
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth: 1000, outerHeight: 500 } }));
		const context = new ViewContext(configuration, new TestColorTheme(), viewModel);

		const frames: IMinimapPainterFrame[] = [];
		const minimap = store.add(new Minimap(context, {
			onDidChangeCanPaint: Event.None,
			canPaint: true,
			canOverscan: () => false,
			paint: (_canvas, frame) => {
				frames.push(frame);
				return true;
			},
			release: () => { },
		}));
		const renderingContext = upcastPartial<RestrictedRenderingContext>({
			visibleRange: new Range(1, 1, 3, 6),
			viewportData: upcastPartial<RestrictedRenderingContext['viewportData']>({ whitespaceViewportData: [] }),
			scrollTop: 0,
			scrollLeft: 0,
			scrollWidth: 1000,
			scrollHeight: 500,
			viewportWidth: 1000,
			viewportHeight: 500,
			getVerticalOffsetForLineNumber: () => 0,
			getLineHeightForLineNumber: () => 20,
		});
		const render = () => {
			queries = 0;
			minimap.render(renderingContext);
			const frame = frames[frames.length - 1];
			return { invalidated: frame.invalidated, decorations: frame.decorations?.length, queried: queries > 0 };
		};

		const first = render();
		const selections = [new Selection(3, 1, 3, 1)];
		minimap.onCursorStateChanged(new ViewCursorStateChangedEvent(selections, selections, CursorChangeReason.Explicit));
		const cursorMove = render();
		minimap.onDecorationsChanged(new ViewDecorationsChangedEvent(null));
		const decorationsChange = render();

		assert.deepStrictEqual({ first, cursorMove, decorationsChange }, {
			first: { invalidated: true, decorations: 1, queried: true },
			cursorMove: { invalidated: true, decorations: undefined, queried: false },
			decorationsChange: { invalidated: false, decorations: 1, queried: true },
		});
	});
});
