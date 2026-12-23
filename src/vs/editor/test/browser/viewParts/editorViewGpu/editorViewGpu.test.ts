/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../../browser/view/renderingContext.js';
import { editorViewFontSmoothing, EditorViewGpu, inlineDecorationMouseCursors, RendererLossListener } from '../../../../browser/viewParts/editorViewGpu/editorViewGpu.js';
import { EditorViewDecorationResolver } from '../../../../browser/viewParts/editorViewGpu/editorViewDecorations.js';
import { EditorView, EditorViewModule } from '../../../../browser/viewParts/editorViewGpu/editorViewTypes.js';
import type { IMinimapPainterFrame } from '../../../../browser/viewParts/minimap/minimap.js';
import type { IOverviewRulerPainterFrame } from '../../../../browser/viewParts/overviewRuler/decorationsOverviewRuler.js';
import { RGBA8 } from '../../../../common/core/misc/rgba.js';
import { Range } from '../../../../common/core/range.js';
import { InlineDecoration, InlineDecorationType } from '../../../../common/viewModel/inlineDecorations.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { createTextModel } from '../../../common/testTextModel.js';
import { TestConfiguration } from '../../config/testConfiguration.js';
import { createTestCodeEditor } from '../../testCodeEditor.js';

suite('EditorViewGpu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function startGpu(backend: string, outerWidth: number, outerHeight: number, created: Promise<void> = Promise.resolve()) {
		const editor = store.add(createTestCodeEditor(store.add(createTextModel('hello'))));
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth, outerHeight } }));
		const context = new ViewContext(configuration, new TestColorTheme(), editor.getViewModel()!);
		const root = mainWindow.document.createElement('div');
		const initialized = new DeferredPromise<void>();
		const calls: string[] = [];
		const failures: unknown[] = [];
		let loseRenderer: (() => void) | undefined;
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
						create: async (canvas, { width, height, onRendererLost }) => {
							loseRenderer = () => onRendererLost?.('unknown');
							calls.push(`create ${width}x${height}`);
							canvas.width = width;
							canvas.height = height;
							await created;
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
		return { gpu, renderer, calls, failures, initialized: initialized.p, loseRenderer: () => loseRenderer!() };
	}

	async function createGpu(backend: string, outerWidth: number, outerHeight: number) {
		const result = startGpu(backend, outerWidth, outerHeight);
		await result.initialized;
		return result;
	}

	/** Give `canvas` a WebGPU context, or none as a WebGL2 canvas has, and log what frees its memory. */
	function traceCanvas(canvas: HTMLCanvasElement, name: string, calls: string[], webGPU = true): void {
		const context = upcastPartial<GPUCanvasContext>({ unconfigure() { calls.push(`unconfigure ${name} at ${canvas.width}x${canvas.height}`); } });
		Object.defineProperty(canvas, 'getContext', { value: (type: string) => webGPU && type === 'webgpu' ? context : null });
	}

	/** Paint the minimap and the overview ruler of `gpu`, on canvases of their own. */
	function paintSurfaces(gpu: EditorViewGpu, renderer: EditorView, calls: string[]) {
		const attachSurface = (id: string, canvas: HTMLCanvasElement | OffscreenCanvas, width: number, height: number) => {
			calls.push(`attach ${id}`);
			canvas.width = width;
			canvas.height = height;
		};
		Object.assign(renderer, upcastPartial<EditorView>({
			supportsSurfaces: true,
			attachSurface,
			detachSurface: id => { calls.push(`detach ${id}`); },
			setMinimap() { },
			renderMinimap: () => true,
			setOverviewRuler() { },
			setOverviewRulerDecorations() { },
			renderOverviewRuler: () => true,
		}));
		const minimap = mainWindow.document.createElement('canvas');
		const ruler = mainWindow.document.createElement('canvas');
		traceCanvas(minimap, 'minimap', calls);
		traceCanvas(ruler, 'overviewRuler', calls);
		const color = new RGBA8(0, 0, 0, 255);
		const paint = () => {
			assert.ok(gpu.minimapPainter.paint(minimap, upcastPartial<IMinimapPainterFrame>({
				width: 60, height: 200, background: color, defaultForeground: color, renderCharacters: false, startLineNumber: 1, endLineNumber: 1
			})));
			assert.ok(gpu.overviewRulerPainter.paint(ruler, upcastPartial<IOverviewRulerPainterFrame>({
				width: 14, height: 200, border: null, decorations: [], cursors: []
			})));
		};
		paint();
		return { minimap, ruler, paint };
	}

	const size = (canvas: HTMLCanvasElement) => `${canvas.width}x${canvas.height}`;

	test('frees the memory of every canvas in a task after the renderer is disposed', async () => {
		const { gpu, renderer, calls } = await createGpu('BrowserWebGpu', 100, 100);
		const canvas = gpu.canvas.domNode;
		const { minimap, ruler } = paintSurfaces(gpu, renderer, calls);
		traceCanvas(canvas, 'editor', calls);
		const before = size(canvas);
		calls.length = 0;

		gpu.dispose();
		// The renderer submits the frames of this task when it ends.
		await Promise.resolve();
		assert.deepStrictEqual({ calls: [...calls], canvas: size(canvas) }, { calls: ['dispose'], canvas: before });

		await timeout(0);
		assert.deepStrictEqual({ calls, sizes: [canvas, minimap, ruler].map(size) }, {
			calls: ['dispose', `unconfigure editor at ${before}`, 'unconfigure minimap at 60x200', 'unconfigure overviewRuler at 14x200'],
			sizes: ['1x1', '1x1', '1x1']
		});
	});

	test('frees a surface that a part stopped painting before disposal', async () => {
		const { gpu, renderer, calls } = await createGpu('BrowserWebGpu', 100, 100);
		const { minimap, ruler } = paintSurfaces(gpu, renderer, calls);
		calls.length = 0;
		gpu.minimapPainter.release(minimap);
		gpu.minimapPainter.release(minimap);
		assert.deepStrictEqual({ calls, minimap: size(minimap) }, { calls: ['detach minimap'], minimap: '60x200' });
		gpu.dispose();
		await timeout(0);
		assert.deepStrictEqual([minimap, ruler].map(size), ['1x1', '1x1']);
	});

	test('shrinks a WebGL2 canvas, which has no WebGPU context', async () => {
		const { gpu, calls } = await createGpu('Gl', 100, 100);
		traceCanvas(gpu.canvas.domNode, 'editor', calls, false);
		gpu.dispose();
		await timeout(0);
		assert.strictEqual(size(gpu.canvas.domNode), '1x1');
	});

	for (const outcome of ['resolves', 'rejects'] as const) {
		test(`leaves the canvas alone until a pending creation ${outcome} after disposal`, async () => {
			const created = new DeferredPromise<void>();
			const { gpu, calls } = startGpu('BrowserWebGpu', 100, 100, created.p);
			const canvas = gpu.canvas.domNode;
			traceCanvas(canvas, 'editor', calls);
			await timeout(0);
			const [create] = calls;
			const before = size(canvas);

			gpu.dispose();
			await timeout(0);
			assert.deepStrictEqual({ calls: [...calls], canvas: size(canvas) }, { calls: [create], canvas: before });

			if (outcome === 'resolves') {
				created.complete();
			} else {
				created.error(new Error('no adapter'));
			}
			await timeout(0);
			await timeout(0);
			assert.deepStrictEqual({ calls, canvas: size(canvas) }, {
				calls: [create, ...(outcome === 'resolves' ? ['dispose'] : []), `unconfigure editor at ${before}`],
				canvas: '1x1'
			});
		});
	}

	test('keeps the canvases through a device loss and frees them again if a recovery outlives disposal', async () => {
		const { gpu, renderer, calls, loseRenderer } = await createGpu('BrowserWebGpu', 100, 100);
		const canvas = gpu.canvas.domNode;
		const { minimap, ruler, paint } = paintSurfaces(gpu, renderer, calls);
		traceCanvas(canvas, 'editor', calls);
		const before = size(canvas);
		renderer.recoverRenderer = async () => { };
		calls.length = 0;
		loseRenderer();
		await timeout(0);
		paint();
		assert.deepStrictEqual({ calls: [...calls], sizes: [canvas, minimap, ruler].map(size) }, {
			calls: ['render', 'attach minimap', 'attach overviewRuler'],
			sizes: [before, '60x200', '14x200']
		});

		const recovery = new DeferredPromise<void>();
		renderer.recoverRenderer = () => recovery.p;
		loseRenderer();
		gpu.dispose();
		await timeout(0);
		assert.deepStrictEqual([canvas, minimap, ruler].map(size), ['1x1', '1x1', '1x1']);
		// The superseded recovery configures the canvas before it rejects.
		canvas.width = 100;
		canvas.height = 100;
		recovery.error(new Error('disposed'));
		await timeout(0);
		await timeout(0);
		assert.strictEqual(size(canvas), '1x1');
	});

	test('drops the loss handler, which holds the adapter, on disposal', () => {
		let losses = 0;
		const listener = store.add(new RendererLossListener(() => losses++));
		const { onRendererLost } = listener;
		onRendererLost();
		listener.dispose();
		onRendererLost();
		assert.strictEqual(losses, 1);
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
			const { minimap, ruler } = paintSurfaces(gpu, renderer, calls);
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
			await timeout(0);
			assert.deepStrictEqual([gpu.canvas.domNode, minimap, ruler].map(size), ['1x1', '1x1', '1x1']);
		});
	}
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
