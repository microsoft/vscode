/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { PastePayload } from '../../../../../../editor/browser/editorBrowser.js';
import { CodeEditorWidget } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { IEditorOptions } from '../../../../../../editor/common/config/editorOptions.js';
import { Selection } from '../../../../../../editor/common/core/selection.js';
import { CursorsController } from '../../../../../../editor/common/cursor/cursor.js';
import { Handler, ITriggerEditorOperationEvent } from '../../../../../../editor/common/editorCommon.js';
import { InputMode } from '../../../../../../editor/common/inputMode.js';
import { IModelDeltaDecoration } from '../../../../../../editor/common/model.js';
import { createCodeEditorServices } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NotebookMultiCursorController } from '../../../browser/contrib/multicursor/notebookMulticursor.js';
import '../../../browser/media/notebook.css';
import { ICellViewModel, INotebookEditor } from '../../../browser/notebookBrowser.js';
import { NotebookOptions } from '../../../browser/notebookOptions.js';

interface TestNotebookMultiCursorController {
	handleEditorOperationEvent(event: ITriggerEditorOperationEvent): void;
	updateTrackedCell(cell: ICellViewModel, selections: Selection[]): Promise<void>;
	updateLazyDecorations(): void;
}

suite('NotebookMultiCursorController', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('updates mirrored caret shape without restarting its blink and respects overtype style', async () => {
		const previousInputMode = InputMode.getInputMode();
		const store = disposables.add(new DisposableStore());
		const trackedCellOptions = store.add(new DisposableStore());
		const onDidChange = store.add(new Emitter<void>());
		const model = store.add(createTextModel('abc'));
		const selection = new Selection(1, 2, 1, 2);
		let options: IEditorOptions = { cursorStyle: 'block', overtypeCursorStyle: 'line', cursorBlinking: 'blink' };
		const cell = new class extends mock<ICellViewModel>() {
			override readonly handle = 1;
			override readonly uri = model.uri;
			override getSelections() { return [selection]; }
			override async resolveTextModel() { return model; }
			override deltaModelDecorations(old: readonly string[], decorations: readonly IModelDeltaDecoration[]) {
				return model.deltaDecorations([...old], [...decorations]);
			}
		};
		const notebookEditor = new class extends mock<INotebookEditor>() {
			override readonly notebookOptions = new class extends mock<NotebookOptions>() {
				override getDisplayOptions() { return { editorOptionsCustomizations: {} } as ReturnType<NotebookOptions['getDisplayOptions']>; }
				override getLayoutConfiguration() { return { disableRulers: false } as ReturnType<NotebookOptions['getLayoutConfiguration']>; }
				override computeEditorPadding() { return { top: 0, bottom: 0 }; }
			};
			override getBaseCellEditorOptions() {
				return { get value() { return options; }, onDidChange: onDidChange.event, dispose() { } };
			}
		};
		const cursorsControllers = new ResourceMap<CursorsController>();
		cursorsControllers.set(cell.uri, new class extends mock<CursorsController>() {
			override getSelections() { return [selection]; }
		});
		const controller: TestNotebookMultiCursorController = Object.assign(Object.create(NotebookMultiCursorController.prototype), {
			notebookEditor,
			trackedCellOptions,
			trackedCells: [],
			cursorsControllers,
			configurationService: new TestConfigurationService(),
			accessibilityService: new TestAccessibilityService(),
			undoRedoService: { getElements: () => ({ past: [], future: [] }) },
		});
		try {
			InputMode.setInputMode('overtype');
			const container = document.createElement('div');
			document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const editor = store.add(createCodeEditorServices(store).createInstance(CodeEditorWidget, container, options, { contributions: [] }));
			editor.setModel(model);
			editor.layout({ width: 300, height: 100 });
			await controller.updateTrackedCell(cell, [selection]);
			controller.updateLazyDecorations();
			editor.render();

			const getCaret = () => container.querySelector('.view-overlays .nb-multicursor-cursor');
			const caret = getCaret();
			assert.ok(caret);
			const [blink] = caret.getAnimations();
			assert.ok(blink);
			blink.pause();
			blink.currentTime = 750;
			const radii = [mainWindow.getComputedStyle(caret).borderRadius];

			options = { ...options, cursorShape: 'rounded' };
			onDidChange.fire();
			editor.updateOptions(options);
			editor.render();
			const roundedCaret = getCaret();
			assert.ok(roundedCaret);
			radii.push(mainWindow.getComputedStyle(roundedCaret).borderRadius);
			const [roundedBlink] = roundedCaret.getAnimations();
			const blinkState = {
				sameAnimation: roundedBlink === blink,
				opacity: mainWindow.getComputedStyle(roundedCaret).opacity,
			};

			InputMode.setInputMode('insert');
			editor.render();
			const blockCaret = getCaret();
			assert.ok(blockCaret && blockCaret.classList.contains('nb-cursor-block-style'));
			radii.push(mainWindow.getComputedStyle(blockCaret).borderRadius);

			options = { ...options, cursorStyle: 'line-thin' };
			onDidChange.fire();
			editor.updateOptions(options);
			editor.render();
			const thinCaret = getCaret();
			assert.ok(thinCaret);
			radii.push(mainWindow.getComputedStyle(thinCaret).borderRadius);

			assert.deepStrictEqual({ radii, blinkState }, {
				radii: ['0px', '9999px', '0px', '9999px'],
				blinkState: { sameAnimation: true, opacity: '0' },
			});
		} finally {
			store.dispose();
			InputMode.setInputMode(previousInputMode);
		}
	});

	test('forwards block paste to mirrored cells', () => {
		const anchorCell = new class extends mock<ICellViewModel>() {
			override readonly handle = 1;
			override readonly uri = URI.parse('test:///notebook/cell1');
		};
		const mirroredCell = new class extends mock<ICellViewModel>() {
			override readonly handle = 2;
			override readonly uri = URI.parse('test:///notebook/cell2');
		};
		const mirroredController: CursorsController = Object.create(CursorsController.prototype);
		let mirroredIsBlock: boolean | undefined;
		mirroredController.paste = (_eventsCollector, _text, _pasteOnNewLine, _multicursorText, _source, isBlock) => {
			mirroredIsBlock = isBlock;
		};

		const cursorsControllers = new ResourceMap<CursorsController>();
		cursorsControllers.set(mirroredCell.uri, mirroredController);
		const controller: TestNotebookMultiCursorController = Object.assign(
			Object.create(NotebookMultiCursorController.prototype),
			{
				anchorCell: [anchorCell, Object.create(null)],
				trackedCells: [{ cellViewModel: anchorCell }, { cellViewModel: mirroredCell }],
				cursorsControllers,
			}
		);

		const event: ITriggerEditorOperationEvent = {
			handlerId: Handler.Paste,
			payload: {
				text: 'A\nBC\nD',
				pasteOnNewLine: false,
				multicursorText: ['A', 'BC', 'D'],
				mode: null,
				isBlock: true,
			} satisfies PastePayload,
			source: 'keyboard',
		};
		controller.handleEditorOperationEvent(event);

		assert.strictEqual(mirroredIsBlock, true);
	});
});
