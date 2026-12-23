/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ScrollEvent } from '../../../../../base/common/scrollable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../../browser/view/renderingContext.js';
import { editorViewFontSmoothing, EditorViewGpu, inlineDecorationMouseCursors } from '../../../../browser/viewParts/editorViewGpu/editorViewGpu.js';
import { EditorViewDecorationResolver } from '../../../../browser/viewParts/editorViewGpu/editorViewDecorations.js';
import { EditorView, EditorViewModule } from '../../../../browser/viewParts/editorViewGpu/editorViewTypes.js';
import { EditOperation } from '../../../../common/core/editOperation.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { ScrollType } from '../../../../common/editorCommon.js';
import { ViewFocusChangedEvent, ViewScrollChangedEvent, ViewThemeChangedEvent, ViewTokensChangedEvent } from '../../../../common/viewEvents.js';
import { InlineDecoration, InlineDecorationType } from '../../../../common/viewModel/inlineDecorations.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { createTextModel } from '../../../common/testTextModel.js';
import { TestConfiguration } from '../../config/testConfiguration.js';
import { createTestCodeEditor } from '../../testCodeEditor.js';

suite('EditorViewGpu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createGpu(backend: string, outerWidth: number, outerHeight: number, text = 'hello') {
		const editor = store.add(createTestCodeEditor(store.add(createTextModel(text))));
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth, outerHeight } }));
		const context = new ViewContext(configuration, new TestColorTheme(), editor.getViewModel()!);
		const root = mainWindow.document.createElement('div');
		const initialized = new DeferredPromise<void>();
		const calls: string[] = [];
		const failures: unknown[] = [];
		const sentText: string[] = [];
		const renderer = upcastPartial<EditorView>({
			backend,
			setConfig() { },
			setLines() { },
			applyDelta(delta) {
				if (delta.type === 'replaceLines') {
					sentText.push(...delta.insert.map(line => line.text));
				}
			},
			spliceLines() { },
			setViewport() { },
			resize(width, height) { calls.push(`resize ${width}x${height}`); },
			render() { calls.push('render'); return true; },
			dispose() { calls.push('dispose'); }
		});
		const gpu = store.add(new class extends EditorViewGpu {
			protected override async _loadEditorViewModule(): Promise<EditorViewModule> {
				return {
					EditorView: {
						create: async (canvas, { width, height }) => {
							calls.push(`create ${width}x${height}`);
							canvas.width = width;
							canvas.height = height;
							return renderer;
						}
					}
				};
			}
			protected override _disableEditorView(error: unknown): void {
				failures.push(error);
				calls.push('fallback');
				initialized.complete();
			}
		}(context, root, root, new TestConfigurationService()));
		store.add(gpu.onDidChangeReady(() => initialized.complete()));
		await initialized.p;
		return { gpu, renderer, calls, failures, editor, root, viewModel: context.viewModel, sentText, viewLayout: context.viewModel.viewLayout };
	}

	const frame = upcastPartial<RestrictedRenderingContext>({});

	function scrolled(changed: Partial<ScrollEvent>): ViewScrollChangedEvent {
		return new ViewScrollChangedEvent(upcastPartial<ScrollEvent>({ scrollWidthChanged: false, scrollLeftChanged: false, scrollHeightChanged: false, scrollTopChanged: false, ...changed }));
	}

	test('limits standalone creation and rejects oversized WebGL2 surfaces without limiting WebGPU', async () => {
		const dpr = mainWindow.devicePixelRatio;
		const at = Math.floor(2048 / dpr);
		const above = Math.ceil(2049 / dpr);
		const size = Math.round(at * dpr);
		const larger = Math.round(above * dpr);
		const atLimit = await createGpu('Gl', at, at);
		const tooWide = await createGpu('Gl', above, at);
		const tooTall = await createGpu('Gl', at, above);
		const webGPU = await createGpu('BrowserWebGpu', above, above);
		assert.deepStrictEqual({
			atLimit: atLimit.calls,
			tooWide: tooWide.calls,
			tooTall: tooTall.calls,
			webGPU: webGPU.calls
		}, {
			atLimit: [`create ${size}x${size}`, 'render'],
			tooWide: [`create 2048x${size}`, 'dispose', 'fallback'],
			tooTall: [`create ${size}x2048`, 'dispose', 'fallback'],
			webGPU: ['create 2048x2048', `resize ${larger}x${larger}`, 'render']
		});
	});

	test('does not draw when only lines the canvas does not paint are tokenized', async () => {
		const text = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n');
		const { gpu, renderer, calls, sentText, viewLayout } = await createGpu('Gl', 100, 100, text);
		// As `View` does each frame.
		const frame = () => {
			calls.length = 0;
			sentText.length = 0;
			if (gpu.shouldRender()) {
				gpu.render(upcastPartial<RestrictedRenderingContext>({}));
				gpu.onDidRender();
			}
			return calls.length;
		};
		const tokenize = (fromLineNumber: number, toLineNumber: number) => gpu.handleEvents([new ViewTokensChangedEvent([{ fromLineNumber, toLineNumber }])]);
		const scrollToLine = (lineNumber: number) => viewLayout.setScrollPosition({ scrollTop: viewLayout.getVerticalOffsetForLineNumber(lineNumber) }, ScrollType.Immediate);

		// Shows line 500, so the renderer holds its tokens, and scrolls back.
		scrollToLine(500);
		frame();
		assert.ok(sentText.includes('line 500'));
		scrollToLine(1);
		frame();

		let offScreen = 0;
		for (let line = 100; line < 1000; line += 100) {
			tokenize(line, line + 99);
			offScreen += frame();
		}
		tokenize(1, 1);
		const visible = frame();
		const visibleSent = [...sentText];
		tokenize(2, 1000);
		const partlyVisible = frame();
		tokenize(500, 500);
		scrollToLine(500);
		const scrolled = frame();
		assert.deepStrictEqual(
			{ offScreen, visible, visibleSent, partlyVisible, scrolled, resent: sentText.includes('line 500') },
			{ offScreen: 0, visible: 1, visibleSent: ['line 1'], partlyVisible: 1, scrolled: 1, resent: true });

		// A frame that did not show is drawn again at the next chance.
		renderer.render = () => { calls.push('unavailable'); return false; };
		tokenize(500, 500);
		assert.strictEqual(frame(), 1);
		tokenize(1, 1);
		assert.strictEqual(frame(), 1);
	});

	for (const operation of ['resize', 'render'] as const) {
		test(`retires the renderer after a ${operation} failure`, async () => {
			const { gpu, renderer, calls, failures } = await createGpu('Gl', 100, 100);
			calls.length = 0;
			const trap = new WebAssembly.RuntimeError('unreachable');
			const disposeError = new Error('renderer still borrowed');
			if (operation === 'resize') {
				gpu.canvas.domNode.width = 1;
				renderer.dispose = () => {
					calls.push('dispose');
					throw disposeError;
				};
			}
			renderer[operation] = () => {
				calls.push(operation);
				throw trap;
			};
			gpu.render(frame);
			gpu.render(frame);
			await Promise.resolve();
			assert.deepStrictEqual({ calls, classes: gpu.editorClassName }, { calls: [operation, 'dispose', 'fallback'], classes: '' });
			const [failure] = failures;
			if (operation === 'resize') {
				assert.ok(failure instanceof AggregateError);
				assert.deepStrictEqual(failure.errors, [trap, disposeError]);
				assert.ok(failure.stack?.includes(trap.stack!) && failure.stack.includes(disposeError.stack!));
			} else {
				assert.strictEqual(failure, trap);
			}
		});
	}

	test('reads the view zones only in frames after they moved or changed', async () => {
		const { gpu, renderer, editor, viewModel } = await createGpu('BrowserWebGpu', 100, 100, 'line\n'.repeat(2000));
		const viewLayout = viewModel.viewLayout;
		const getWhitespaces = viewLayout.getWhitespaces.bind(viewLayout);
		let reads = 0;
		viewLayout.getWhitespaces = () => {
			reads++;
			return getWhitespaces();
		};
		let sent: { beforeLine: number; height: number }[][] = [];
		renderer.setVerticalLayout = layout => { sent.push(layout.whitespaces); };
		gpu.render(frame);
		const draw = (change?: () => void) => {
			reads = 0;
			sent = [];
			change?.();
			gpu.render(frame);
			return { reads, sent: sent.map(zones => [zones.length, zones[0]?.beforeLine, zones[0]?.height]) };
		};

		const ids: string[] = [];
		const actual = {
			added: draw(() => viewModel.changeWhitespace(accessor => {
				for (let i = 0; i < 500; i++) {
					ids.push(accessor.insertWhitespace(2 * i + 5, 0, 10, 0));
				}
			})),
			scrolled: draw(() => gpu.handleEvents([scrolled({ scrollTopChanged: true })])),
			scrolledHorizontally: draw(() => gpu.handleEvents([scrolled({ scrollLeftChanged: true })])),
			cursorMoved: draw(() => editor.setPosition(new Position(3, 2))),
			typed: draw(() => editor.getModel()!.applyEdits([EditOperation.insert(new Position(1, 1), 'a')])),
			lineInserted: draw(() => editor.getModel()!.applyEdits([EditOperation.insert(new Position(1, 1), '\n')])),
			linesDeleted: draw(() => editor.getModel()!.applyEdits([EditOperation.delete(new Range(1, 1, 3, 1))])),
			resized: draw(() => viewModel.changeWhitespace(accessor => accessor.changeOneWhitespace(ids[0], 4, 20))),
			removed: draw(() => viewModel.changeWhitespace(accessor => accessor.removeWhitespace(ids[0]))),
		};
		assert.deepStrictEqual(actual, {
			added: { reads: 1, sent: [[500, 5, 10]] },
			scrolled: { reads: 0, sent: [] },
			scrolledHorizontally: { reads: 0, sent: [] },
			cursorMoved: { reads: 0, sent: [] },
			typed: { reads: 0, sent: [] },
			lineInserted: { reads: 1, sent: [[500, 6, 10]] },
			linesDeleted: { reads: 1, sent: [[500, 4, 10]] },
			resized: { reads: 1, sent: [[500, 4, 20]] },
			removed: { reads: 1, sent: [[499, 6, 10]] },
		});
	});

	test('sends the configuration only in frames after something it holds changed', async () => {
		const { gpu, renderer, editor, root, viewModel } = await createGpu('BrowserWebGpu', 100, 100, 'line\n'.repeat(100));
		let sent = 0;
		renderer.setConfig = () => { sent++; };
		gpu.render(frame);
		const draw = (change?: () => void) => {
			sent = 0;
			change?.();
			gpu.render(frame);
			return sent;
		};
		const margin = root.appendChild(mainWindow.document.createElement('div'));
		margin.className = 'margin-view-overlays';

		const actual = {
			unchanged: draw(),
			scrolled: draw(() => gpu.handleEvents([scrolled({ scrollTopChanged: true })])),
			scrolledHorizontally: draw(() => gpu.handleEvents([scrolled({ scrollLeftChanged: true })])),
			decorated: draw(() => editor.createDecorationsCollection([{ range: new Range(1, 1, 1, 3), options: { description: 'test', className: 'test' } }])),
			contentWidened: draw(() => gpu.handleEvents([scrolled({ scrollWidthChanged: true })])),
			cursorMoved: draw(() => editor.setPosition(new Position(3, 2))),
			focused: draw(() => gpu.handleEvents([new ViewFocusChangedEvent(true)])),
			themeChanged: draw(() => gpu.handleEvents([new ViewThemeChangedEvent(new TestColorTheme())])),
			linesFolded: draw(() => viewModel.setHiddenAreas([new Range(5, 1, 6, 1)])) > 0,
			indentSizeChanged: draw(() => editor.getModel()!.updateOptions({ indentSize: 3 })),
			// Draws at once; the next frame has nothing to send.
			marginHovered: draw(() => margin.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))),
			forced: draw(() => gpu.forceShouldRender()),
			unchangedAgain: draw(),
		};
		assert.deepStrictEqual(actual, {
			unchanged: 0,
			scrolled: 0,
			scrolledHorizontally: 0,
			decorated: 0,
			contentWidened: 1,
			cursorMoved: 1,
			focused: 1,
			themeChanged: 1,
			linesFolded: true,
			indentSizeChanged: 1,
			marginHovered: 1,
			forced: 1,
			unchangedAgain: 0,
		});
	});

	test('computes guides only for other lines or after something besides the scroll position changed', async () => {
		const { gpu, editor, viewModel } = await createGpu('BrowserWebGpu', 100, 100, '\t\tline\n'.repeat(1000));
		const getLinesIndentGuides = viewModel.getLinesIndentGuides.bind(viewModel);
		let computed = 0;
		viewModel.getLinesIndentGuides = (start, end) => {
			computed++;
			return getLinesIndentGuides(start, end);
		};
		gpu.render(frame);
		const draw = (change?: () => void) => {
			computed = 0;
			change?.();
			gpu.render(frame);
			return computed;
		};

		const actual = {
			unchanged: draw(),
			scrolledHorizontally: draw(() => gpu.handleEvents([scrolled({ scrollLeftChanged: true })])),
			scrolledToOtherLines: draw(() => viewModel.viewLayout.setScrollPosition({ scrollTop: 5000 }, ScrollType.Immediate)),
			cursorMoved: draw(() => editor.setPosition(new Position(3, 2))),
			edited: draw(() => editor.getModel()!.applyEdits([EditOperation.insert(new Position(1, 1), '\t')])),
			indentSizeChanged: draw(() => editor.getModel()!.updateOptions({ indentSize: 3 })),
			unchangedAgain: draw(),
		};
		assert.deepStrictEqual(actual, {
			unchanged: 0,
			scrolledHorizontally: 0,
			scrolledToOtherLines: 1,
			cursorMoved: 1,
			edited: 1,
			indentSizeChanged: 1,
			unchangedAgain: 0,
		});
	});
});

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

suite('inlineDecorationMouseCursors', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('combines separate overlapping decorations and injected text as the DOM does', () => {
		const editorRoot = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		editorRoot.className = 'monaco-editor';
		const style = mainWindow.document.head.appendChild(mainWindow.document.createElement('style'));
		style.textContent = `
			.monaco-mouse-cursor-text { cursor: text; }
			.monaco-editor .detected-link-active { cursor: pointer; }
			.monaco-editor .detected-link-active.plain-link { cursor: inherit; }
			.monaco-editor .hint-with-edits { cursor: default; }
		`;
		try {
			const resolver = new EditorViewDecorationResolver(editorRoot);
			// `edit` stands in for an inlay hint's injected text.
			const content = 'see Direction now edit';
			const decoration = (startColumn: number, endColumn: number, className: string) => new InlineDecoration(new Range(1, startColumn, 1, endColumn), className, InlineDecorationType.Regular);
			assert.deepStrictEqual(inlineDecorationMouseCursors(1, {
				content,
				minColumn: 1,
				maxColumn: content.length + 1,
				inlineDecorations: [
					decoration(5, 14, 'detected-link-active'),
					// Sets no cursor on its own, but with the link the span inherits the view lines' one.
					decoration(9, 14, 'plain-link'),
					decoration(18, 23, 'hint-with-edits'),
				],
			}, className => resolver.resolveMouseCursor(className)), [
				{ start: 4, end: 7, cursor: 'pointer' },
				{ start: 17, end: 21, cursor: 'default' },
			]);
		} finally {
			style.remove();
			editorRoot.remove();
		}
	});
});
