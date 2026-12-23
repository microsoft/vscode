/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { registerTestIframe } from '../../../../../base/test/browser/testWindow.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { RestrictedRenderingContext } from '../../../../browser/view/renderingContext.js';
import { editorViewFontSmoothing, EditorViewGpu, inlineDecorationMouseCursors } from '../../../../browser/viewParts/editorViewGpu/editorViewGpu.js';
import { EditorViewDecorationResolver } from '../../../../browser/viewParts/editorViewGpu/editorViewDecorations.js';
import { EditorView, EditorViewModule } from '../../../../browser/viewParts/editorViewGpu/editorViewTypes.js';
import { Range } from '../../../../common/core/range.js';
import { ViewScrollChangedEvent } from '../../../../common/viewEvents.js';
import { InlineDecoration, InlineDecorationType } from '../../../../common/viewModel/inlineDecorations.js';
import { ViewContext } from '../../../../common/viewModel/viewContext.js';
import { createTextModel } from '../../../common/testTextModel.js';
import { TestConfiguration } from '../../config/testConfiguration.js';
import { createTestCodeEditor } from '../../testCodeEditor.js';

suite('EditorViewGpu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createGpu(backend: string, outerWidth: number, outerHeight: number, root = mainWindow.document.createElement('div'), beforeLoad?: () => void) {
		const editor = store.add(createTestCodeEditor(store.add(createTextModel('hello'))));
		const configuration = store.add(new TestConfiguration({ envConfig: { outerWidth, outerHeight } }));
		const context = new ViewContext(configuration, new TestColorTheme(), editor.getViewModel()!);
		const initialized = new DeferredPromise<void>();
		const calls: string[] = [];
		const failures: unknown[] = [];
		let loseRenderer: () => void;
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
				beforeLoad?.();
				return {
					EditorView: {
						create: async (canvas, { width, height, onRendererLost }) => {
							loseRenderer = () => onRendererLost!('device lost');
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
		return { gpu, renderer, calls, failures, loseRenderer: loseRenderer! };
	}

	test('re-presents unchanged content on visibility restoration and stops listening on disposal', async () => {
		const { gpu, renderer, calls } = await createGpu('Gl', 100, 100);
		renderer.presentNextFrame = () => calls.push('force');
		let state: DocumentVisibilityState = 'hidden';
		const visibility = sinon.stub(mainWindow.document, 'visibilityState').get(() => state);
		try {
			calls.length = 0;
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			assert.deepStrictEqual(calls, []);
			state = 'visible';
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			gpu.dispose();
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			assert.deepStrictEqual(calls, ['force', 'render', 'dispose']);
		} finally {
			visibility.restore();
		}
	});

	test('retries an unavailable restored surface once without waiting for input', async () => {
		const { renderer, calls } = await createGpu('BrowserWebGpu', 100, 100);
		renderer.presentNextFrame = () => calls.push('force');
		renderer.render = () => { calls.push('unavailable'); return false; };
		const visibility = sinon.stub(mainWindow.document, 'visibilityState').get(() => 'visible');
		try {
			calls.length = 0;
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			assert.deepStrictEqual(calls, ['force', 'unavailable']);
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
			assert.deepStrictEqual(calls, ['force', 'unavailable', 'force', 'unavailable']);
		} finally {
			visibility.restore();
		}
	});

	test('keeps forcing frames after a restore until one shows', async () => {
		const { gpu, renderer, calls } = await createGpu('BrowserWebGpu', 100, 100);
		let available = false;
		renderer.presentNextFrame = () => calls.push('force');
		renderer.render = () => { calls.push(available ? 'render' : 'unavailable'); return available; };
		const visibility = sinon.stub(mainWindow.document, 'visibilityState').get(() => 'visible');
		try {
			calls.length = 0;
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			available = true;
			// An ordinary frame before the retry must reach the canvas as well, and then replaces the retry.
			const frame = upcastPartial<RestrictedRenderingContext>({});
			gpu.render(frame);
			gpu.onScrollChanged(upcastPartial<ViewScrollChangedEvent>({ scrollLeftChanged: true }));
			gpu.render(frame);
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
			assert.deepStrictEqual(calls, ['force', 'unavailable', 'force', 'render', 'render']);
		} finally {
			visibility.restore();
		}
	});

	test('tells the auxiliary surfaces to repaint when the window shows again', async () => {
		const { gpu } = await createGpu('BrowserWebGpu', 100, 100);
		const events: string[] = [];
		store.add(gpu.onDidRestore(() => events.push('restore')));
		store.add(gpu.minimapPainter.onDidChangeCanPaint(() => events.push('minimap')));
		store.add(gpu.overviewRulerPainter.onDidChangeCanPaint(() => events.push('overviewRuler')));
		let state: DocumentVisibilityState = 'hidden';
		const visibility = sinon.stub(mainWindow.document, 'visibilityState').get(() => state);
		try {
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			assert.deepStrictEqual(events, []);
			state = 'visible';
			mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
			assert.deepStrictEqual(events.sort(), ['minimap', 'overviewRuler', 'restore']);
		} finally {
			visibility.restore();
		}
	});

	for (const attached of ['before construction', 'before the renderer loads']) {
		test(`restores in the auxiliary window it was attached to ${attached}`, async () => {
			const iframe = mainWindow.document.body.appendChild(mainWindow.document.createElement('iframe'));
			store.add(toDisposable(() => iframe.remove()));
			store.add(registerTestIframe(iframe));
			const auxiliaryDocument = iframe.contentDocument!;
			// As `AuxiliaryWindowService` does.
			auxiliaryDocument.createElement = () => { throw new Error('Not allowed to create elements in child window'); };
			const root = mainWindow.document.createElement('div');
			const attach = () => { auxiliaryDocument.body.appendChild(root); };
			if (attached === 'before construction') {
				attach();
			}
			const { renderer, calls } = await createGpu('BrowserWebGpu', 100, 100, root, attach);
			renderer.presentNextFrame = () => calls.push('force');
			const mainVisibility = sinon.stub(mainWindow.document, 'visibilityState').get(() => 'visible');
			const auxiliaryVisibility = sinon.stub(auxiliaryDocument, 'visibilityState').get(() => 'visible');
			try {
				calls.length = 0;
				mainWindow.document.dispatchEvent(new mainWindow.Event('visibilitychange'));
				assert.deepStrictEqual(calls, []);
				auxiliaryDocument.dispatchEvent(new mainWindow.Event('visibilitychange'));
				assert.deepStrictEqual(calls, ['force', 'render']);
			} finally {
				mainVisibility.restore();
				auxiliaryVisibility.restore();
			}
		});
	}

	test('waits for the latest renderer recovery before drawing again', async () => {
		const { gpu, renderer, calls, loseRenderer } = await createGpu('BrowserWebGpu', 100, 100);
		const first = new DeferredPromise<void>();
		const last = new DeferredPromise<void>();
		renderer.presentNextFrame = () => calls.push('force');
		renderer.recoverRenderer = () => first.p;
		calls.length = 0;
		loseRenderer();
		renderer.recoverRenderer = () => last.p;
		loseRenderer();
		await first.complete();
		gpu.render(upcastPartial<RestrictedRenderingContext>({}));
		assert.strictEqual(gpu.editorClassName, '');
		assert.deepStrictEqual(calls, []);
		await last.complete();
		assert.ok(gpu.editorClassName);
		assert.deepStrictEqual(calls, ['force', 'render']);
	});

	test('retires a renderer that cannot recover and falls back once', async () => {
		const { gpu, renderer, calls, loseRenderer } = await createGpu('Gl', 100, 100);
		const recovery = new DeferredPromise<void>();
		renderer.recoverRenderer = () => recovery.p;
		calls.length = 0;
		loseRenderer();
		await recovery.error(new Error('recovery failed'));
		await Promise.resolve();
		gpu.render(upcastPartial<RestrictedRenderingContext>({}));
		assert.deepStrictEqual(calls, ['dispose', 'fallback']);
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
