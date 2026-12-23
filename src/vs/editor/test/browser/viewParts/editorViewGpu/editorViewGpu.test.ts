/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../../browser/view/renderingContext.js';
import { editorViewFontSmoothing, EditorViewGpu, inlineDecorationMouseCursors } from '../../../../browser/viewParts/editorViewGpu/editorViewGpu.js';
import { EditorViewDecorationResolver } from '../../../../browser/viewParts/editorViewGpu/editorViewDecorations.js';
import { EditorView, EditorViewModule, LineInput } from '../../../../browser/viewParts/editorViewGpu/editorViewTypes.js';
import { Range } from '../../../../common/core/range.js';
import { ScrollType } from '../../../../common/editorCommon.js';
import { InlineDecoration, InlineDecorationType } from '../../../../common/viewModel/inlineDecorations.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { createTextModel } from '../../../common/testTextModel.js';
import { TestConfiguration } from '../../config/testConfiguration.js';
import { createTestCodeEditor, TestCodeEditorInstantiationOptions } from '../../testCodeEditor.js';

suite('EditorViewGpu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createGpu(backend: string, outerWidth: number, outerHeight: number) {
		const editor = store.add(createTestCodeEditor(store.add(createTextModel('hello'))));
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth, outerHeight } }));
		const context = new ViewContext(configuration, new TestColorTheme(), editor.getViewModel()!);
		const root = mainWindow.document.createElement('div');
		const initialized = new DeferredPromise<void>();
		const calls: string[] = [];
		const failures: unknown[] = [];
		const renderer = upcastPartial<EditorView>({
			backend,
			setConfig() { },
			setLines() { },
			applyDelta() { },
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
		return { gpu, renderer, calls, failures };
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

suite('EditorViewGpu before content', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const CELL = 10;

	/** A renderer with 10px cells and the inline box geometry that `InlineBoxInput` documents. */
	class CellRenderer {
		readonly supportsInlineBoxes = true;
		readonly supportsSurfaces = true;
		readonly lines: LineInput[] = [];
		frames = 0;
		setConfig() { }
		setViewport() { }
		setVerticalLayout() { }
		setBracketGuides() { }
		setFoldingControls() { }
		presentNextFrame() { }
		resize() { }
		dispose() { }
		scrollAnchor(scrollTop: number, devicePixelRatio: number) { return Math.round(scrollTop * devicePixelRatio); }
		render() { this.frames++; return true; }
		setLines(lines: LineInput[]) { this.lines.splice(0, this.lines.length, ...lines); }
		spliceLines(start: number, deleteCount: number, insertCount: number) {
			this.lines.splice(start, deleteCount, ...Array.from({ length: insertCount }, () => ({ text: '' })));
		}
		applyDelta(delta: Parameters<EditorView['applyDelta']>[0]) {
			if (delta.type === 'replaceLines') {
				this.lines.splice(delta.start, delta.deleteCount, ...delta.insert);
			}
		}
		columnOffset(line: number, column: number) {
			const { text, inlineBoxes = [] } = this.lines[line];
			let offset = Math.min(column, text.length) * CELL;
			for (const box of inlineBoxes) {
				if (box.startColumn === box.endColumn) {
					offset += box.startColumn <= column && box.startColumn < text.length ? box.width ?? 0 : 0;
				} else {
					offset += box.startColumn <= column ? box.paddingLeft ?? 0 : 0;
					offset += box.endColumn <= column && box.endColumn < text.length ? box.paddingRight ?? 0 : 0;
				}
			}
			return offset;
		}
		columnAtOffset(line: number, offset: number) {
			let nearest = 0;
			for (let column = 1; column <= this.lines[line].text.length; column++) {
				if (Math.abs(this.columnOffset(line, column) - offset) < Math.abs(this.columnOffset(line, nearest) - offset)) {
					nearest = column;
				}
			}
			return nearest;
		}
		maxLineWidth(startLine: number, endLine: number) {
			return Math.max(...this.lines.slice(startLine, endLine + 1).map(({ text, inlineBoxes = [] }) =>
				text.length * CELL + inlineBoxes.reduce((sum, box) => sum + (box.width ?? 0) + (box.paddingLeft ?? 0) + (box.paddingRight ?? 0), 0)));
		}
	}

	async function createGpu(text: string, options: TestCodeEditorInstantiationOptions = {}) {
		const model = store.add(createTextModel(text));
		const editor = store.add(createTestCodeEditor(model, options));
		const viewModel = editor.getViewModel()!;
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth: 400, outerHeight: 100 } }));
		const context = new ViewContext(configuration, new TestColorTheme(), viewModel);
		const root = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		root.className = 'monaco-editor';
		const style = mainWindow.document.head.appendChild(mainWindow.document.createElement('style'));
		style.textContent = `
			.monaco-editor .blame::before { content: 'x'; display: inline-block; width: 50px; }
			.monaco-editor .blame-after::after { content: 'x'; }
			.monaco-editor .padded { padding: 0 3px; }
		`;
		store.add(toDisposable(() => {
			root.remove();
			style.remove();
		}));
		const renderer = new CellRenderer();
		const failures: unknown[] = [];
		const ready = new DeferredPromise<void>();
		const gpu = store.add(new class extends EditorViewGpu {
			protected override async _loadEditorViewModule(): Promise<EditorViewModule> {
				return { EditorView: { create: async () => upcastPartial<EditorView>(renderer) } };
			}
			protected override _disableEditorView(error: unknown): void {
				failures.push(error);
				ready.complete();
			}
		}(context, root, root, new TestConfigurationService()));
		store.add(gpu.onDidChangeReady(() => ready.complete()));
		root.append(gpu.canvas.domNode, gpu.contentLabelsDomNode.domNode);
		await ready.p;
		assert.deepStrictEqual(failures, []);

		const layer = gpu.contentLabelsDomNode.domNode;
		return {
			gpu, renderer, viewModel, layer,
			decorate: (decorations: { range: Range; before?: string; after?: string; inline?: string }[]) => model.deltaDecorations([], decorations.map(({ range, before, after, inline }) => ({
				range,
				options: { description: 'test', beforeContentClassName: before, afterContentClassName: after, inlineClassName: inline },
			}))),
			render: () => gpu.render(upcastPartial<RestrictedRenderingContext>({})),
			/** Where the labels are: from the start of the text and from the canvas's top. */
			labels: () => Array.from(layer.querySelectorAll<HTMLElement>('.blame'), span => {
				const { left, top } = span.parentElement!.style;
				return { left: Number.parseFloat(left), top: Number.parseFloat(top) };
			}).sort((a, b) => a.top - b.top || a.left - b.left),
		};
	}

	test('draws content at column 1 of every line, also of empty ones, and measures it before the frame presents', async () => {
		const { gpu, renderer, viewModel, decorate, render, labels } = await createGpu('hello\n\nworld');
		assert.strictEqual(gpu.getColumnOffset(1, 1), 0);
		decorate([1, 2, 3].map(line => ({ range: new Range(line, 1, line, 1), before: 'blame' })));

		// As the cursors do, before `render`.
		const carets = [gpu.getColumnOffset(1, 1), gpu.getColumnOffset(1, 6), gpu.getColumnOffset(2, 1), gpu.getColumnOffset(3, 1)];
		const width = gpu.getMaxLineWidth(1, 3);
		render();
		assert.deepStrictEqual({
			carets,
			width,
			texts: renderer.lines.map(line => line.text),
			boxes: renderer.lines.map(line => line.inlineBoxes),
			endLabels: renderer.lines.map(line => line.endLabels),
			labels: labels(),
			clicks: [0, 49, 54, 56].map(x => gpu.getPositionAtCoordinate(1, x)?.column),
		}, {
			carets: [50, 100, 50, 50],
			width: 100,
			texts: ['hello', '', 'world'],
			boxes: [1, 2, 3].map(() => [{ startColumn: 0, endColumn: 0, width: 50 }]),
			endLabels: [undefined, undefined, undefined],
			labels: [1, 2, 3].map(line => ({ left: 0, top: viewModel.viewLayout.getVerticalOffsetForLineNumber(line) })),
			clicks: [1, 1, 1, 2],
		});

		viewModel.model.deltaDecorations(viewModel.model.getAllDecorations().map(decoration => decoration.id), []);
		assert.deepStrictEqual([gpu.getColumnOffset(1, 1), gpu.getColumnOffset(2, 1)], [0, 0]);
		render();
		assert.deepStrictEqual(labels(), []);
	});

	test('draws content in the middle of a line before the padding of the text after it', async () => {
		const { gpu, decorate, render, labels } = await createGpu('hello world');
		decorate([{ range: new Range(1, 6, 1, 6), before: 'blame' }, { range: new Range(1, 6, 1, 12), inline: 'padded' }]);
		render();
		assert.deepStrictEqual({
			offsets: [5, 6, 7].map(column => gpu.getColumnOffset(1, column)),
			labels: labels(),
			// The character before the content ends at 50, and the content at 100.
			clicks: [44, 46, 60, 99, 107, 109].map(x => gpu.getPositionAtCoordinate(1, x)?.column),
		}, {
			offsets: [40, 103, 113],
			labels: [{ left: 50, top: 0 }],
			clicks: [5, 6, 6, 6, 6, 7],
		});
	});

	test('leaves out content in right-to-left lines and after content before a line\'s end', async () => {
		const { gpu, renderer, decorate, render, labels } = await createGpu('\u05d0\u05d1\u05d2 abc\nhello world');
		decorate([
			{ range: new Range(1, 1, 1, 1), before: 'blame' },
			{ range: new Range(2, 1, 2, 6), after: 'blame-after' },
		]);
		render();
		assert.deepStrictEqual({
			boxes: renderer.lines.map(line => line.inlineBoxes),
			offsets: [gpu.getColumnOffset(1, 1), gpu.getColumnOffset(2, 6)],
			labels: labels(),
		}, { boxes: [undefined, undefined], offsets: [0, 50], labels: [] });
	});

	test('draws content once on a wrapped line', async () => {
		const { gpu, viewModel, decorate, render, labels } = await createGpu('aaaa bbbb cccc', { wordWrap: 'wordWrapColumn', wordWrapColumn: 6 });
		assert.ok(viewModel.getLineCount() > 1);
		decorate([{ range: new Range(1, 1, 1, 15), before: 'blame' }]);
		render();
		assert.deepStrictEqual({ labels: labels(), offsets: [gpu.getColumnOffset(1, 1), gpu.getColumnOffset(2, 1)] }, { labels: [{ left: 0, top: 0 }], offsets: [50, 0] });
	});

	test('keeps content on its line below view zones and while the canvas scrolls by compositor', async () => {
		const lineCount = 200;
		const { gpu, renderer, viewModel, layer, decorate, render, labels } = await createGpu(Array(lineCount).fill('text').join('\n'));
		viewModel.viewLayout.changeWhitespace(accessor => accessor.insertWhitespace(2, 0, 30, 0));
		decorate(Array.from({ length: lineCount }, (_, i) => ({ range: new Range(i + 1, 1, i + 1, 1), before: 'blame' })));
		render();

		/** The scroll-space tops of the labels, and whether they are where lines are and cover the viewport. */
		const check = () => {
			const viewLayout = viewModel.viewLayout;
			const scrollTop = viewLayout.getCurrentScrollTop();
			const translate = Number.parseFloat(/translate3d\(0px, (?<y>[^p]+)px/.exec(layer.style.transform)?.groups?.y ?? '0');
			const tops = new Set(labels().map(label => Math.round(label.top + translate + scrollTop)));
			const { startLineNumber, endLineNumber } = viewLayout.getLinesViewportData();
			const missing: number[] = [];
			for (let line = startLineNumber; line <= endLineNumber; line++) {
				if (!tops.has(viewLayout.getVerticalOffsetForLineNumber(line))) {
					missing.push(line);
				}
			}
			assert.deepStrictEqual({ missing, sameTransform: layer.style.transform === gpu.canvas.domNode.style.transform }, { missing: [], sameTransform: true });
		};
		check();
		// The first scroll after decorations changed draws the lines beyond the viewport again.
		viewModel.viewLayout.setScrollPosition({ scrollTop: 5 }, ScrollType.Immediate);
		render();
		check();
		const frames = renderer.frames;
		viewModel.viewLayout.setScrollPosition({ scrollTop: 10 }, ScrollType.Immediate);
		gpu.getMaxLineWidth(1, 5);
		render();
		assert.strictEqual(renderer.frames, frames, 'moved the canvas without drawing');
		check();

		// A caret on a line that scrolled into view is measured before the frame presents.
		viewModel.viewLayout.setScrollPosition({ scrollTop: 1500 }, ScrollType.Immediate);
		const { startLineNumber } = viewModel.viewLayout.getLinesViewportData();
		assert.strictEqual(gpu.getColumnOffset(startLineNumber, 1), 50);
		render();
		check();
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
