/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../../browser/view/renderingContext.js';
import { editorViewFontSmoothing, EditorViewGpu, inlineDecorationMouseCursors } from '../../../../browser/viewParts/editorViewGpu/editorViewGpu.js';
import { EditorViewDecorationResolver } from '../../../../browser/viewParts/editorViewGpu/editorViewDecorations.js';
import { EditorView, EditorViewModule, LineInput } from '../../../../browser/viewParts/editorViewGpu/editorViewTypes.js';
import { Range } from '../../../../common/core/range.js';
import { ScrollType } from '../../../../common/editorCommon.js';
import { ViewportData } from '../../../../common/viewLayout/viewLinesViewportData.js';
import { InlineDecoration, InlineDecorationType } from '../../../../common/viewModel/inlineDecorations.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { createTextModel } from '../../../common/testTextModel.js';
import { TestConfiguration } from '../../config/testConfiguration.js';
import { createTestCodeEditor } from '../../testCodeEditor.js';

suite('EditorViewGpu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createGpu(backend: string, outerWidth: number, outerHeight: number, text = 'hello', root = mainWindow.document.createElement('div')) {
		const model = store.add(createTextModel(text));
		const editor = store.add(createTestCodeEditor(model, { envConfig: { outerWidth, outerHeight }, scrollBeyondLastLine: false }));
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth, outerHeight } }));
		const context = new ViewContext(configuration, new TestColorTheme(), editor.getViewModel()!);
		const initialized = new DeferredPromise<void>();
		const calls: string[] = [];
		const failures: unknown[] = [];
		let lines: LineInput[] = [];
		const renderer = upcastPartial<EditorView>({
			backend,
			setConfig() { },
			setLines(newLines) { lines = newLines; },
			applyDelta(delta) {
				if (delta.type === 'replaceLines') {
					lines.splice(delta.start, delta.deleteCount, ...delta.insert);
				}
			},
			setBracketGuides() { },
			setVerticalLayout() { },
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
		const viewModel = editor.getViewModel()!;
		const frame = () => {
			gpu.onBeforeRender(new ViewportData([], viewModel.viewLayout.getLinesViewportData(), [], viewModel));
			gpu.render(upcastPartial<RestrictedRenderingContext>({}));
		};
		/** What the renderer draws a 1-based line's tokens in. */
		const paint = (lineNumber: number) => lines[lineNumber - 1].tokens?.map(token => ({
			text: lines[lineNumber - 1].text.substring(token.startColumn, token.endColumn),
			alpha: token.foreground & 0xff,
			fontFamily: token.fontFamily,
		}));
		return { gpu, renderer, calls, failures, model, editor, viewModel, frame, paint };
	}

	function createStyledRoot(css: string) {
		const style = mainWindow.document.createElement('style');
		style.textContent = css;
		mainWindow.document.head.append(style);
		store.add(toDisposable(() => style.remove()));
		const root = mainWindow.document.createElement('div');
		root.className = 'monaco-editor';
		store.add(toDisposable(() => root.remove()));
		return { root, style };
	}

	test('draws ghost text in the font the inline suggestion options change to', async () => {
		const css = (fontFamily: string) => `.monaco-editor .test-ghost-text { font-family: ${fontFamily}; }`;
		const { root, style } = createStyledRoot(css('Courier'));
		mainWindow.document.body.append(root);
		const { model, editor, frame, paint } = await createGpu('BrowserWebGpu', 400, 200, 'hello', root);
		model.deltaDecorations([], [{ range: new Range(1, 1, 1, 1), options: { description: 'test', showIfCollapsed: true, after: { content: 'ghost', inlineClassName: 'test-ghost-text' } } }]);
		frame();
		const before = paint(1);
		editor.updateOptions({ inlineSuggest: { fontFamily: 'Georgia' } });
		style.textContent = css('Georgia');
		frame();
		assert.deepStrictEqual([before, paint(1)].map(tokens => tokens?.map(token => [token.text, token.fontFamily])), [
			[['ghost', 'Courier'], ['hello', undefined]],
			[['ghost', 'Georgia'], ['hello', undefined]],
		]);
	});

	test('keeps faded code faded after a tab size change, also once scrolled to', async () => {
		const { root } = createStyledRoot('.monaco-editor .test-unused { opacity: 0.4; }');
		mainWindow.document.body.append(root);
		const { model, viewModel, frame, paint } = await createGpu('Gl', 400, 200, '', root);
		// Just taller than the viewport: the renderer's range is the whole
		// document at every scroll position.
		const visible = viewModel.viewLayout.getLinesViewportData();
		const lineHeight = visible.lineHeight;
		const lineCount = Math.floor(200 / lineHeight) + 3;
		model.setValue(Array.from({ length: lineCount }, () => '\tunused').join('\n'));
		model.deltaDecorations([], Array.from({ length: lineCount }, (_, i) => ({ range: new Range(i + 1, 2, i + 1, 8), options: { description: 'test', inlineClassName: 'test-unused' } })));
		frame();
		model.updateOptions({ tabSize: 8 });
		frame();
		const first = paint(1);
		viewModel.viewLayout.setScrollPosition({ scrollTop: 10000 }, ScrollType.Immediate);
		frame();
		assert.deepStrictEqual({
			lastVisible: viewModel.viewLayout.getLinesViewportData().endLineNumber,
			alphas: [first, paint(lineCount)].map(tokens => tokens?.map(token => token.alpha)),
		}, {
			lastVisible: lineCount,
			alphas: [[255, 102], [255, 102]],
		});
	});

	test('resolves decorations again that it resolved before the editor was in a document', async () => {
		const { root } = createStyledRoot('.monaco-editor .test-unused { opacity: 0.4; }');
		const { model, frame, paint } = await createGpu('BrowserWebGpu', 400, 200, 'unused', root);
		model.deltaDecorations([], [{ range: new Range(1, 1, 1, 7), options: { description: 'test', inlineClassName: 'test-unused' } }]);
		frame();
		mainWindow.document.body.append(root);
		frame();
		assert.deepStrictEqual(paint(1)?.map(token => token.alpha), [102]);
	});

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
			const frame = upcastPartial<RestrictedRenderingContext>({});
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
});

suite('EditorViewGpu measurements', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('use the styles of changed decorations, and send nothing when none changed', async () => {
		const style = mainWindow.document.head.appendChild(mainWindow.document.createElement('style'));
		style.textContent = '.test-big-text { font-size: 30px; } .test-hidden-text { font-size: 0; }';
		const root = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => {
			style.remove();
			root.remove();
		}));
		const model = store.add(createTextModel('hello world'));
		const editor = store.add(createTestCodeEditor(model));
		const context = new ViewContext(store.add(new TestConfiguration({ guides: { indentation: false }, envConfig: { outerWidth: 500, outerHeight: 100 } })), new TestColorTheme(), editor.getViewModel()!);
		const lines: LineInput[] = [];
		const sent: string[] = [];
		// Ten pixels a character, unless its token says otherwise.
		const offset = (line: number, column: number) => (lines[line].tokens ?? []).reduce((sum, token) =>
			sum + Math.max(0, Math.min(column, token.endColumn) - token.startColumn) * (token.collapsed ? 0 : token.fontSize ?? 10), 0);
		const renderer = upcastPartial<EditorView>({
			setConfig() { },
			setLines() { lines.length = 0; },
			applyDelta(delta) {
				sent.push(delta.type);
				if (delta.type === 'replaceLines') {
					lines.splice(delta.start, delta.deleteCount, ...delta.insert);
				}
			},
			setViewport() { },
			setFoldingControls() { },
			resize() { },
			render() { return true; },
			columnOffset: (line, column) => offset(line, column),
			maxLineWidth: start => offset(start, lines[start].text.length),
			dispose() { }
		});
		const ready = new DeferredPromise<void>();
		const gpu = store.add(new class extends EditorViewGpu {
			protected override async _loadEditorViewModule(): Promise<EditorViewModule> {
				return { EditorView: { create: async () => renderer } };
			}
		}(context, root, root, new TestConfigurationService()));
		store.add(gpu.onDidChangeReady(() => ready.complete()));
		await ready.p;

		const measure = () => {
			sent.length = 0;
			const widths = [gpu.getColumnOffset(1, 12), gpu.getLineWidth(1), gpu.getMaxLineWidth(1, 1)];
			return { widths, sent: [...sent] };
		};
		const decorate = (inlineClassName: string) => model.deltaDecorations([], [{ range: new Range(1, 7, 1, 12), options: { description: 'test', inlineClassName } }]);
		const results = [measure()];
		const big = decorate('test-big-text');
		results.push(measure(), measure());
		model.deltaDecorations(big, []);
		results.push(measure());
		decorate('test-hidden-text');
		results.push(measure());
		sent.length = 0;
		gpu.render(upcastPartial<RestrictedRenderingContext>({}));
		assert.deepStrictEqual({ results, sentByFrame: sent }, {
			results: [
				{ widths: [110, 110, 110], sent: [] },
				{ widths: [210, 210, 210], sent: ['setDecorations', 'replaceLines'] },
				{ widths: [210, 210, 210], sent: [] },
				{ widths: [110, 110, 110], sent: ['setDecorations', 'replaceLines'] },
				{ widths: [60, 60, 60], sent: ['setDecorations', 'replaceLines'] },
			],
			sentByFrame: []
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
