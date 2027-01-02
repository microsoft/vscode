/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, Dimension } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { registerOverlayAnchor } from '../../../../../base/browser/overlayLayoutElement.js';
import { ScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { CodeEditorWidget } from '../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { DiffEditorWidget } from '../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { RefCounted } from '../../../../../editor/browser/widget/diffEditor/utils.js';
import { IDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { TestDiffProviderFactoryService } from '../../../../../editor/test/browser/diff/testDiffProviderFactoryService.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel, instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { emptyProgressRunner, IEditorProgressService } from '../../../../../platform/progress/common/progress.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { INotebookTextDiffEditor } from '../../../notebook/browser/diff/notebookDiffEditorBrowser.js';
import { NotebookDiffOverviewRuler } from '../../../notebook/browser/diff/notebookDiffOverviewRuler.js';
import { registerEdgeScrollbar } from '../../browser/edgeScrollbar.js';
import '../../../../browser/media/part.css';

suite('Floating panel edge scrollbar', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createFixture(verticalHasArrows = false) {
		const root = append(mainWindow.document.body, $('.monaco-workbench.modern-ui.floating-panels'));
		root.style.cssText = 'position: fixed; left: 10px; top: 10px; width: 400px; height: 200px;';
		store.add(toDisposable(() => root.remove()));
		store.add(registerEdgeScrollbar(root));

		const cell = append(root, $('.split-view-view'));
		cell.style.cssText = 'position: relative; width: 100%; height: 100%;';
		const part = append(cell, $('.part.editor.floating-editor-outer-right'));
		part.style.cssText = 'position: relative; width: calc(100% - 4px); height: 100%; border: 1px solid black;';
		const content = $('div');
		content.style.cssText = 'width: 100%; height: 100%;';
		const scrollable = store.add(new ScrollableElement(content, { vertical: ScrollbarVisibility.Auto, verticalHasArrows, mouseWheelSmoothScroll: false }));
		const scrollableNode = append(part, scrollable.getDomNode());
		scrollableNode.style.cssText = 'position: relative; width: 100%; height: 100%; overflow: hidden;';
		scrollable.setScrollDimensions({ width: 394, height: 198, scrollWidth: 394, scrollHeight: 1000 });

		return { root, cell, part, scrollable, scrollableNode };
	}

	function pointerDown(x: number, y: number): PointerEvent {
		const target = mainWindow.document.elementFromPoint(x, y);
		assert.ok(target);
		const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y });
		target.dispatchEvent(event);
		return event;
	}

	function pointer(target: EventTarget, type: 'pointermove' | 'pointerup', x: number, y: number): void {
		target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: type === 'pointermove' ? 1 : 0, clientX: x, clientY: y }));
	}

	function hover(x: number, y: number): void {
		const target = mainWindow.document.elementFromPoint(x, y);
		assert.ok(target);
		target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
	}

	test('drags the scrollbar from the outer gutter without jumping the thumb', () => {
		const { root, scrollable } = createFixture();
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		const before = scrollable.getScrollPosition().scrollTop;
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const after = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, before, moved: after > before }, { handled: true, before: 0, moved: true });
	});

	test('drags the scrollbar from the outer gutter with a fractional card border', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		root.style.width = '250px';
		root.style.zoom = '1.5';
		root.style.transform = 'scale(1.5)';
		root.style.transformOrigin = 'top left';
		part.style.borderWidth = '0.666667px';
		const track = scrollableNode.querySelector<HTMLElement>('.scrollbar.vertical');
		assert.ok(track);
		const partBounds = part.getBoundingClientRect();
		const oldContentRight = partBounds.left + (part.clientLeft + part.clientWidth) * partBounds.width / part.offsetWidth;
		assert.ok(Math.abs(oldContentRight - track.getBoundingClientRect().right) > 1);
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		const before = scrollable.getScrollPosition().scrollTop;
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const after = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, before, moved: after > before }, { handled: true, before: 0, moved: true });
	});

	test('drags the bottom of a thumb with scrollbar arrows without jumping', () => {
		const { root, scrollable, scrollableNode } = createFixture(true);
		const slider = scrollableNode.querySelector<HTMLElement>('.scrollbar.vertical > .slider');
		assert.ok(slider);
		const x = root.getBoundingClientRect().right - 0.5;
		const y = slider.getBoundingClientRect().bottom - 2;
		const down = pointerDown(x, y);
		const before = scrollable.getScrollPosition().scrollTop;
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const after = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, before, moved: after > before }, { handled: true, before: 0, moved: true });
	});

	test('uses scrollbar arrows at the outer edge', () => {
		const { root, scrollable, scrollableNode } = createFixture(true);
		const arrows = scrollableNode.querySelectorAll<HTMLElement>('.scrollbar.vertical > .arrow-background');
		assert.strictEqual(arrows.length, 2);
		const edgeX = root.getBoundingClientRect().right - 0.5;
		const results = Array.from(arrows, arrow => {
			const bounds = arrow.getBoundingClientRect();
			const y = bounds.top + bounds.height / 2;
			const x = bounds.left + bounds.width / 2;
			scrollable.setScrollPosition({ scrollTop: 400 });
			const direct = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y });
			arrow.dispatchEvent(direct);
			pointer(arrow, 'pointerup', x, y);
			const directTop = scrollable.getScrollPosition().scrollTop;
			scrollable.setScrollPosition({ scrollTop: 400 });
			const edge = pointerDown(edgeX, y);
			assert.ok(edge.target);
			pointer(edge.target, 'pointerup', edgeX, y);
			return { direct: directTop, edge: scrollable.getScrollPosition().scrollTop, handled: edge.defaultPrevented };
		});
		assert.deepStrictEqual(results.map(result => ({ matches: result.edge === result.direct, moved: result.direct !== 400, handled: result.handled })), [
			{ matches: true, moved: true, handled: true },
			{ matches: true, moved: true, handled: true }
		]);
	});

	test('repeats an edge arrow press until the pointer is released', async () => {
		const { root, scrollable, scrollableNode } = createFixture(true);
		const arrows = scrollableNode.querySelectorAll<HTMLElement>('.scrollbar.vertical > .arrow-background');
		assert.strictEqual(arrows.length, 2);
		const bounds = arrows[1].getBoundingClientRect();
		const x = root.getBoundingClientRect().right - 0.5;
		const y = bounds.top + bounds.height / 2;
		scrollable.setScrollPosition({ scrollTop: 400 });
		const down = pointerDown(x, y);
		assert.ok(down.target);
		const initial = scrollable.getScrollPosition().scrollTop;
		await timeout(350);
		const repeated = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y);
		await timeout(120);
		const stopped = scrollable.getScrollPosition().scrollTop;
		assert.deepStrictEqual({ activated: initial > 400, repeated: repeated > initial, stopped: stopped === repeated }, { activated: true, repeated: true, stopped: true });
	});

	test('does not intercept overlays, disabled scrollbars or non-outer cards', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const overlay = append(root, $('.overlay'));
		overlay.style.cssText = 'position: absolute; inset: 0; z-index: 20;';
		const covered = pointerDown(x, y).defaultPrevented;
		overlay.remove();
		const trackOverlay = append(part, $('.overlay'));
		trackOverlay.style.cssText = 'position: absolute; right: 0; top: 0; width: 20px; height: 100%; z-index: 20;';
		const coveredTrack = pointerDown(x, y).defaultPrevented;
		trackOverlay.remove();
		scrollable.updateOptions({ vertical: ScrollbarVisibility.Hidden });
		const hidden = pointerDown(x, y).defaultPrevented;
		scrollable.updateOptions({ vertical: ScrollbarVisibility.Auto });
		part.classList.remove('floating-editor-outer-right');
		const inner = pointerDown(x, y).defaultPrevented;
		part.classList.add('floating-editor-outer-right');
		scrollableNode.style.marginRight = '10px';
		scrollableNode.style.width = 'calc(100% - 10px)';
		const inset = pointerDown(x, y).defaultPrevented;
		root.classList.remove('modern-ui');
		const disabled = pointerDown(x, y).defaultPrevented;
		assert.deepStrictEqual({ covered, coveredTrack, hidden, inner, inset, disabled }, { covered: false, coveredTrack: false, hidden: false, inner: false, inset: false, disabled: false });
	});

	test('uses the scrollbar track behavior outside the thumb', () => {
		const { root, scrollable } = createFixture();
		scrollable.updateOptions({ scrollByPage: true });
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 150;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		const top = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y);
		assert.deepStrictEqual({ handled: down.defaultPrevented, top }, { handled: true, top: 198 });
	});

	test('drags the notebook diff list through its overview ruler at the outer edge', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		const notebook = append(part, $('.notebook-text-diff-editor'));
		notebook.style.cssText = 'position: relative; width: 100%; height: 100%; overflow: hidden;';
		const listContainer = append(notebook, $('.notebook-diff-list-view'));
		listContainer.style.cssText = 'width: calc(100% - 30px); height: 100%;';
		const list = append(listContainer, $('.monaco-list'));
		list.style.cssText = 'width: 100%; height: 100%;';
		list.appendChild(scrollableNode);
		scrollable.setScrollDimensions({ width: 364 });
		const rows = scrollableNode.firstElementChild;
		assert.ok(rows);
		const nested = store.add(new ScrollableElement($('div'), { vertical: ScrollbarVisibility.Auto }));
		const nestedNode = nested.getDomNode();
		nestedNode.style.cssText = 'position: relative; width: 100%; height: 100%;';
		rows.appendChild(nestedNode);
		nested.setScrollDimensions({ width: 364, height: 198, scrollWidth: 364, scrollHeight: 1000 });
		const overview = append(notebook, $('.notebook-overview-ruler-container'));
		overview.style.cssText = 'position: absolute; top: 0; right: 0;';
		const notebookEditor = new class extends mock<INotebookTextDiffEditor>() {
			override readonly onDidScroll = Event.None;
			override delegateVerticalScrollbarPointerDown(event: PointerEvent): void {
				scrollable.delegateVerticalScrollbarPointerDown(event);
			}
		};
		store.add(new NotebookDiffOverviewRuler(notebookEditor, 30, overview, new TestThemeService()));
		const canvas = overview.querySelector('canvas');
		assert.ok(canvas);
		canvas.style.width = '30px';
		canvas.style.height = '198px';

		const x = root.getBoundingClientRect().right - 0.5;
		const y = root.getBoundingClientRect().top + 20;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		const before = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointermove', x, y + 50);
		const after = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		const nestedTop = nested.getScrollPosition().scrollTop;
		scrollable.setScrollPosition({ scrollTop: 0 });
		scrollable.updateOptions({ scrollByPage: true });
		const pageDown = pointerDown(x, y + 130);
		assert.ok(pageDown.target);
		const pageTop = scrollable.getScrollPosition().scrollTop;
		pointer(pageDown.target, 'pointerup', x, y + 130);
		const overlay = append(notebook, $('.overlay'));
		overlay.style.cssText = 'position: absolute; right: 0; top: 0; width: 30px; height: 100%; z-index: 20;';
		const covered = pointerDown(x, y).defaultPrevented;
		overlay.remove();
		scrollable.updateOptions({ vertical: ScrollbarVisibility.Hidden });
		const hidden = pointerDown(x, y).defaultPrevented;
		assert.deepStrictEqual({ handled: down.defaultPrevented, before, moved: after > before, nestedTop, pageTop, covered, hidden }, { handled: true, before: 0, moved: true, nestedTop: 0, pageTop: 198, covered: false, hidden: false });
	});

	test('drags from the compact card border with no left border', () => {
		const { root, part, scrollable } = createFixture();
		root.classList.add('modern-ui-compact');
		part.style.width = '100%';
		part.style.borderLeftWidth = '0';
		scrollable.setScrollDimensions({ width: 399 });
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const top = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, moved: top > 0 }, { handled: true, moved: true });
	});

	test('drags a scrollbar in an overlay anchored to the outer card', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		const overlay = append(root, $('.overlay'));
		overlay.style.cssText = 'position: absolute; left: 1px; top: 1px; width: 394px; height: 198px;';
		overlay.appendChild(scrollableNode);
		store.add(registerOverlayAnchor(part, { element: overlay, setHidden: () => { } }));
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const top = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, moved: top > 0 }, { handled: true, moved: true });
	});

	test('drags a scrollbar in an outer chat part', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		part.className = 'part chat';
		part.style.border = '0';
		const editor = append(part, $('.content'));
		editor.style.cssText = 'box-sizing: border-box; width: 100%; height: 100%; border: 1px solid black;';
		editor.appendChild(scrollableNode);
		scrollable.setScrollDimensions({ width: 394 });
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const top = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, moved: top > 0 }, { handled: true, moved: true });
	});

	test('drags a scrollbar from the nested editor border in compact chat', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		root.classList.add('modern-ui-compact');
		part.className = 'part chat';
		part.style.width = '100%';
		part.style.border = '0';
		const chatContent = append(part, $('.content'));
		chatContent.style.cssText = 'width: 100%; height: 100%;';
		const editor = append(chatContent, $('.part.editor'));
		editor.style.cssText = 'position: relative; width: 100%; height: 100%; border: 1px solid black;';
		editor.appendChild(scrollableNode);
		scrollable.setScrollDimensions({ width: 398 });
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const top = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		const overlay = append(editor, $('.overlay'));
		overlay.style.cssText = 'position: absolute; right: 0; top: 0; width: 20px; height: 100%; z-index: 20;';
		const covered = pointerDown(x, y).defaultPrevented;
		assert.deepStrictEqual({ handled: down.defaultPrevented, moved: top > 0, covered }, { handled: true, moved: true, covered: false });
	});

	test('drags a scrollbar through a wider nested chat editor border', () => {
		const { root, part, scrollable, scrollableNode } = createFixture();
		root.classList.add('modern-ui-compact');
		part.className = 'part chat';
		part.style.width = '100%';
		part.style.border = '0';
		const editor = append(part, $('.part.editor'));
		editor.style.cssText = 'box-sizing: border-box; position: relative; width: 100%; height: 100%; border: 2px solid black;';
		editor.appendChild(scrollableNode);
		scrollable.setScrollDimensions({ width: 396 });
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const top = scrollable.getScrollPosition().scrollTop;
		pointer(down.target, 'pointerup', x, y + 50);
		scrollableNode.style.width = 'calc(100% - 10px)';
		const inset = pointerDown(x, y).defaultPrevented;
		assert.deepStrictEqual({ handled: down.defaultPrevented, moved: top > 0, inset }, { handled: true, moved: true, inset: false });
	});

	test('reveals the scrollbar over the gutter without hiding it when entering its content', async () => {
		const { root, scrollableNode } = createFixture();
		const track = scrollableNode.querySelector<HTMLElement>('.scrollbar.vertical');
		assert.ok(track);
		const bounds = root.getBoundingClientRect();
		hover(bounds.right - 0.5, bounds.top + 20);
		await timeout(10);
		const overEdge = track.classList.contains('visible');
		scrollableNode.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
		hover(bounds.left + 20, bounds.top + 20);
		const overContent = track.classList.contains('visible');
		scrollableNode.dispatchEvent(new MouseEvent('mouseleave'));
		const afterLeave = track.classList.contains('invisible');
		hover(bounds.right - 0.5, bounds.top + 20);
		await timeout(10);
		root.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
		const afterWindowLeave = track.classList.contains('invisible');
		assert.deepStrictEqual({ overEdge, overContent, afterLeave, afterWindowLeave }, { overEdge: true, overContent: true, afterLeave: true, afterWindowLeave: true });
	});

	test('does not reveal a hidden scrollbar at the edge', async () => {
		const { root, scrollable, scrollableNode } = createFixture();
		const track = scrollableNode.querySelector<HTMLElement>('.scrollbar.vertical');
		assert.ok(track);
		scrollable.updateOptions({ vertical: ScrollbarVisibility.Hidden });
		const bounds = root.getBoundingClientRect();
		hover(bounds.right - 0.5, bounds.top + 20);
		await timeout(10);
		assert.strictEqual(track.classList.contains('invisible'), true);
	});

	test('drags a code editor scrollbar with a minimap', () => {
		const { root, part, scrollableNode } = createFixture();
		scrollableNode.remove();
		const editorContainer = append(part, $('div'));
		editorContainer.style.cssText = 'width: 100%; height: 100%;';
		const services = createCodeEditorServices(store);
		const editor = store.add(services.createInstance(CodeEditorWidget, editorContainer, { dimension: { width: 394, height: 198 }, minimap: { enabled: true } }, { contributions: [] }));
		editor.setModel(store.add(createTextModel(Array.from({ length: 100 }, (_, i) => `Line ${i}`).join('\n'))));
		editor.layout({ width: 394, height: 198 });
		editor.render(true);
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 10;
		const down = pointerDown(x, y);
		assert.ok(down.target);
		pointer(down.target, 'pointermove', x, y + 50);
		const top = editor.getScrollTop();
		pointer(down.target, 'pointerup', x, y + 50);
		assert.deepStrictEqual({ handled: down.defaultPrevented, moved: top > 0 }, { handled: true, moved: true });
	});

	test('preserves text focus in the outer gutter of a short code editor', () => {
		const { root, part, scrollableNode } = createFixture();
		scrollableNode.remove();
		const editorContainer = append(part, $('div'));
		editorContainer.style.cssText = 'width: 100%; height: 100%;';
		const services = createCodeEditorServices(store);
		const editor = store.add(services.createInstance(CodeEditorWidget, editorContainer, {
			dimension: { width: 394, height: 198 },
			minimap: { enabled: true },
			scrollBeyondLastLine: false
		}, { contributions: [] }));
		editor.setModel(store.add(createTextModel('short document')));
		editor.layout({ width: 394, height: 198 });
		editor.render(true);
		editor.focus();
		assert.strictEqual(editor.hasTextFocus(), true);
		const bounds = root.getBoundingClientRect();
		const x = bounds.right - 0.5;
		const y = bounds.top + 20;

		const down = pointerDown(x, y);
		assert.strictEqual(down.defaultPrevented, true);
		assert.strictEqual(editor.getScrollTop(), 0);

		// A different focused control must not have its pointer events intercepted.
		const input = append(root, $('input'));
		input.style.cssText = 'position: absolute; left: 0; top: 0; width: 10px;';
		input.focus();
		assert.strictEqual(editor.hasTextFocus(), false);
		assert.strictEqual(pointerDown(x, y).defaultPrevented, false);

		editor.updateOptions({ scrollbar: { vertical: 'hidden' } });
		editor.focus();
		assert.strictEqual(pointerDown(x, y).defaultPrevented, false);
	});

	for (const renderSideBySide of [true, false]) {
		test(`drags the modified scrollbar through the diff overview at the edge (side by side: ${renderSideBySide})`, async () => {
			const { root, part, scrollableNode } = createFixture();
			scrollableNode.remove();
			const editorContainer = append(part, $('div'));
			editorContainer.style.cssText = 'width: 100%; height: 100%;';
			const services = new ServiceCollection();
			services.set(IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() { }());
			services.set(IEditorProgressService, new class extends mock<IEditorProgressService>() {
				override show() { return emptyProgressRunner; }
			}());
			services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
			const instantiationService = createCodeEditorServices(store, services);
			const lines = Array.from({ length: 100 }, (_, i) => `Line ${i}`).join('\n');
			const original = store.add(instantiateTextModel(instantiationService, lines));
			const modified = store.add(instantiateTextModel(instantiationService, lines));
			const editor = store.add(instantiationService.createInstance(DiffEditorWidget, editorContainer, {
				renderSideBySide,
				renderOverviewRuler: true,
				renderGutterMenu: false,
				useInlineViewWhenSpaceIsLimited: false,
			}, { originalEditor: { contributions: [] }, modifiedEditor: { contributions: [] } }));
			const model = store.add(RefCounted.create(editor.createViewModel({ original, modified })));
			editor.layout(new Dimension(394, 198));
			editor.setDiffModel(model);
			try {
				await editor.waitForDiff();
				editor.getModifiedEditor().render(true);

				const bounds = root.getBoundingClientRect();
				const x = bounds.right - 0.5;
				const y = bounds.top + 10;
				const down = pointerDown(x, y);
				assert.ok(down.target);
				const before = editor.getModifiedEditor().getScrollTop();
				pointer(down.target, 'pointermove', x, y + 50);
				const after = editor.getModifiedEditor().getScrollTop();
				pointer(down.target, 'pointerup', x, y + 50);
				const overlay = append(editorContainer, $('.overlay'));
				overlay.style.cssText = 'position: absolute; right: 0; top: 0; width: 20px; height: 100%; z-index: 20;';
				const covered = pointerDown(x, y).defaultPrevented;
				overlay.remove();
				editor.updateOptions({ scrollbar: { vertical: 'hidden' } });
				const hidden = pointerDown(x, y).defaultPrevented;
				assert.deepStrictEqual({ handled: down.defaultPrevented, before, moved: after > before, covered, hidden }, { handled: true, before: 0, moved: true, covered: false, hidden: false });
			} finally {
				editor.setDiffModel(null);
			}
		});
	}
});
