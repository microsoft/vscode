/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorViewGpu, editorViewFontSmoothing } from '../../../../browser/viewParts/editorViewGpu/editorViewGpu.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RenderingContext } from '../../../../browser/view/renderingContext.js';
import { DecorationsOverlay } from '../../../../browser/viewParts/decorations/decorations.js';
import { LineNumbersOverlay } from '../../../../browser/viewParts/lineNumbers/lineNumbers.js';
import { Range } from '../../../../common/core/range.js';
import { Selection } from '../../../../common/core/selection.js';
import { CursorChangeReason } from '../../../../common/cursorEvents.js';
import { ViewCursorStateChangedEvent, ViewFocusChangedEvent } from '../../../../common/viewEvents.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { testViewModel } from '../../viewModel/testViewModel.js';

suite('editorViewFontSmoothing', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the smoothing the editor inherits, with the browser\'s own as default', () => {
		// The workbench sets `workbench.fontAliasing` on its container, above the editor.
		const workbench = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		const editor = workbench.appendChild(mainWindow.document.createElement('div'));
		try {
			const smoothing = (css: string) => {
				workbench.style.setProperty('-webkit-font-smoothing', css);
				return editorViewFontSmoothing(editor);
			};
			// CSS `auto` is the browser's smoothing: the renderer's `default`, not its `auto`, which is antialiased on macOS.
			assert.deepStrictEqual(
				['auto', 'antialiased', 'subpixel-antialiased', 'none'].map(smoothing),
				['default', 'antialiased', 'subpixel-antialiased', 'none'],
			);
		} finally {
			workbench.remove();
		}
	});
});

suite('EditorViewGpu gutter', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('refreshes DOM decoration ownership when focus changes', () => {
		testViewModel(['one'], {}, (viewModel, _model, configuration) => {
			const context = new ViewContext(configuration, new TestColorTheme(), viewModel);
			const overlay = store.add(new DecorationsOverlay(context, () => true));
			const focus = new ViewFocusChangedEvent(true);

			assert.strictEqual(overlay.onFocusChanged(focus), true);
			overlay.dispose();
		});
	});

	test('hands the current relative line to the DOM overlay as the cursor moves', () => {
		testViewModel(['one', 'two', 'three'], { lineNumbers: 'relative' }, (viewModel, _model, configuration) => {
			const context = new ViewContext(configuration, new TestColorTheme(), viewModel);
			const overlay = store.add(new LineNumbersOverlay(context, true));
			const gpu = Object.assign(Object.create(EditorViewGpu.prototype), {
				_context: context,
				_decoratedGutterLines: new Set<number>(),
				_cursorPositions: [{ lineNumber: 1, column: 1 }],
			}) as EditorViewGpu;
			const gpuLabel = Reflect.get(gpu, '_getGutterLabel') as (lineNumber: number) => string;
			const render = (cursorLine: number) => {
				const cursor = new Selection(cursorLine, 1, cursorLine, 1);
				Reflect.set(gpu, '_cursorPositions', [{ lineNumber: cursorLine, column: 1 }]);
				overlay.onCursorStateChanged(new ViewCursorStateChangedEvent([cursor], [cursor], CursorChangeReason.Explicit));
				overlay.prepareRender(upcastPartial<RenderingContext>({ visibleRange: new Range(1, 1, 3, 1) }));
				return [1, 2, 3].map(lineNumber => ({
					gpu: gpuLabel.call(gpu, lineNumber),
					dom: overlay.render(1, lineNumber).match(/relative-current-line-number">(\d+)/)?.[1] ?? '',
				}));
			};

			assert.deepStrictEqual(render(2), [
				{ gpu: '1', dom: '' },
				{ gpu: '', dom: '2' },
				{ gpu: '1', dom: '' },
			]);
			assert.deepStrictEqual(render(3), [
				{ gpu: '2', dom: '' },
				{ gpu: '1', dom: '' },
				{ gpu: '', dom: '3' },
			]);
			overlay.dispose();
		});
	});
});
