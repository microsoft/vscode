/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../base/browser/window.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestColorTheme } from '../../../../platform/theme/test/common/testThemeService.js';
import { HorizontalRange, IViewLines, LineVisibleRanges, RenderingContext } from '../../../browser/view/renderingContext.js';
import { DecorationDomPaint, DecorationsOverlay } from '../../../browser/viewParts/decorations/decorations.js';
import { Range } from '../../../common/core/range.js';
import { ModelDecorationOptions } from '../../../common/model/textModel.js';
import { ViewportData } from '../../../common/viewLayout/viewLinesViewportData.js';
import { IViewLayout, IViewModel, Viewport } from '../../../common/viewModel.js';
import { ViewContext } from '../../../common/viewModel/viewContext.js';
import { ViewModelDecoration } from '../../../common/viewModel/viewModelDecoration.js';
import { TestConfiguration } from '../config/testConfiguration.js';

suite('DecorationsOverlay', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('renders each decoration as another renderer leaves it, without the backgrounds that renderer paints', () => {
		const viewLayout = new class extends mock<IViewLayout>() {
			override getScrollWidth() { return 0; }
			override getScrollHeight() { return 0; }
			override getCurrentViewport() { return new Viewport(0, 0, 0, 0); }
		};
		const viewModel = new class extends mock<IViewModel>() {
			override readonly viewLayout = viewLayout;
			override addViewEventHandler() { }
			override removeViewEventHandler() { }
		};
		const decoration = (className: string, isWholeLine: boolean) => new ViewModelDecoration(
			new Range(1, 1, 1, 5), ModelDecorationOptions.register({ description: 'test', className, isWholeLine }));
		const viewportData = new class extends mock<ViewportData>() {
			override readonly visibleRange = new Range(1, 1, 1, 5);
			override readonly bigNumbersDelta = 0;
			override getDecorationsInViewport() {
				return [
					decoration('all', false),
					decoration('split', false),
					decoration('split-line', true),
					decoration('none', false),
				];
			}
		};
		const viewLines: IViewLines = {
			linesVisibleRangesForRange: range => [new LineVisibleRanges(false, range.startLineNumber, [new HorizontalRange(0, 40)], false)],
			visibleRangeForPosition: () => null,
		};
		const context = new ViewContext(store.add(new TestConfiguration({})), new TestColorTheme(), viewModel);
		const domPaints: Record<string, DecorationDomPaint> = {
			'all': DecorationDomPaint.All,
			'split': DecorationDomPaint.ExceptBackground,
			'split-line': DecorationDomPaint.ExceptBackground,
			'none': DecorationDomPaint.None,
		};

		const render = (getDomPaint?: (decoration: ViewModelDecoration) => DecorationDomPaint) => {
			const overlay = store.add(new DecorationsOverlay(context, getDomPaint));
			overlay.prepareRender(new RenderingContext(viewLayout, viewportData, viewLines));
			const style = mainWindow.document.createElement('style');
			// `!important`, as an extension's CSS can be.
			style.textContent = '.decorations-overlay-test .cdr { background-color: rgb(1, 2, 3) !important; border: 1px solid rgb(4, 5, 6); }';
			const container = mainWindow.document.createElement('div');
			container.className = 'decorations-overlay-test';
			for (const [, className, css] of overlay.render(1, 1).matchAll(/<div class="cdr ([^"]*)" style="([^"]*)"><\/div>/g)) {
				const element = mainWindow.document.createElement('div');
				element.className = `cdr ${className}`;
				element.style.cssText = css;
				container.append(element);
			}
			mainWindow.document.body.append(style, container);
			try {
				return Array.from(container.children, element => {
					const computed = mainWindow.getComputedStyle(element);
					return [element.className, computed.backgroundColor, computed.borderTopColor];
				});
			} finally {
				style.remove();
				container.remove();
			}
		};

		const border = 'rgb(4, 5, 6)';
		assert.deepStrictEqual({
			alone: render(),
			beside: render(decoration => domPaints[decoration.options.className!]),
		}, {
			alone: [
				['cdr split-line', 'rgb(1, 2, 3)', border],
				['cdr all', 'rgb(1, 2, 3)', border],
				['cdr none', 'rgb(1, 2, 3)', border],
				['cdr split', 'rgb(1, 2, 3)', border],
			],
			beside: [
				['cdr split-line', 'rgba(0, 0, 0, 0)', border],
				['cdr all', 'rgb(1, 2, 3)', border],
				['cdr split', 'rgba(0, 0, 0, 0)', border],
			],
		});
	});
});
