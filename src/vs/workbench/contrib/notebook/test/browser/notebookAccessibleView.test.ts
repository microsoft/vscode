/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { getAccessibleOutputProvider } from '../../browser/notebookAccessibleView.js';
import { IActiveNotebookEditor, ICellViewModel } from '../../browser/notebookBrowser.js';
import { CellEditType, CellKind, NOTEBOOK_EDITOR_ID, IOutputDto } from '../../common/notebookCommon.js';
import { INotebookService } from '../../common/notebookService.js';
import { setupInstantiationService, withTestNotebook } from './testNotebookEditor.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';

function textOutput(text: string): IOutputDto {
	return {
		outputId: `out-${text}`,
		outputs: [{ mime: 'text/plain', data: VSBuffer.fromString(text) }],
	};
}

function emptyOutput(id: string): IOutputDto {
	return {
		outputId: id,
		outputs: [],
	};
}

function createEditorService(editor: IActiveNotebookEditor): IEditorService {
	const pane = new class extends mock<IVisibleEditorPane>() {
		override getId() { return NOTEBOOK_EDITOR_ID; }
		override getControl() { return editor; }
	};
	return new class extends mock<IEditorService>() {
		override activeEditorPane = pane;
	};
}

suite('NotebookAccessibleView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;

	setup(() => {
		instantiationService = setupInstantiationService(store);
		instantiationService.stub(INotebookService, new class extends mock<INotebookService>() {
			override getOutputMimeTypeInfo(_textModel: unknown, _kernelProvides: readonly string[] | undefined, output: IOutputDto) {
				return [{
					rendererId: 'plainTextRendererId',
					mimeType: 'text/plain',
					isTrusted: true
				}].filter(info => output.outputs.some(item => item.mime === info.mimeType));
			}
		});
	});

	test('includes 1-based cell index and navigates between cells with outputs', async () => {
		await withTestNotebook(
			[
				['a = 1', 'python', CellKind.Code, [textOutput('first output')], {}],
				['# heading', 'markdown', CellKind.Markup, [], {}],
				['b = 2', 'python', CellKind.Code, [], {}],
				['c = 3', 'python', CellKind.Code, [textOutput('fourth output')], {}],
			],
			(editor) => {
				editor.setSelections([{ start: 0, end: 1 }]);
				let revealedCell: ICellViewModel | undefined;
				let focusedCount = 0;
				editor.revealInView = async (cell: ICellViewModel) => { revealedCell = cell; };
				editor.focus = () => { focusedCount++; };

				const provider = getAccessibleOutputProvider(createEditorService(editor));
				assert.ok(provider);
				store.add(provider);

				assert.deepStrictEqual(
					{
						initial: provider.provideContent(),
						next: provider.provideNextContent?.(),
						nextPastEnd: provider.provideNextContent?.(),
						currentAfterEnd: provider.provideContent(),
						prev: provider.providePreviousContent?.(),
						prevPastStart: provider.providePreviousContent?.(),
						nextAgain: provider.provideNextContent?.(),
					},
					{
						initial: 'Cell 1 of 4\nfirst output',
						next: 'Cell 4 of 4\nfourth output',
						nextPastEnd: undefined,
						currentAfterEnd: 'Cell 4 of 4\nfourth output',
						prev: 'Cell 1 of 4\nfirst output',
						prevPastStart: undefined,
						nextAgain: 'Cell 4 of 4\nfourth output',
					}
				);

				provider.onClose();
				assert.deepStrictEqual(
					{
						focus: editor.getFocus(),
						selections: editor.getSelections(),
						revealedHandle: revealedCell?.handle,
						focusedCount,
					},
					{
						focus: { start: 3, end: 4 },
						selections: [{ start: 3, end: 4 }],
						revealedHandle: editor.cellAt(3).handle,
						focusedCount: 1,
					}
				);
			},
			instantiationService
		);
	});

	test('preserves original focus and selections on close when user did not navigate', async () => {
		await withTestNotebook(
			[
				['a = 1', 'python', CellKind.Code, [textOutput('first output')], {}],
				['b = 2', 'python', CellKind.Code, [textOutput('second output')], {}],
			],
			(editor) => {
				editor.setSelections([{ start: 0, end: 2 }]);
				let focusedCount = 0;
				editor.focus = () => { focusedCount++; };

				const provider = getAccessibleOutputProvider(createEditorService(editor));
				assert.ok(provider);
				store.add(provider);

				assert.strictEqual(provider.provideContent(), 'Cell 1 of 2\nfirst output');
				provider.onClose();

				assert.deepStrictEqual(
					{
						focus: editor.getFocus(),
						selections: editor.getSelections(),
						focusedCount,
					},
					{
						focus: { start: 0, end: 2 },
						selections: [{ start: 0, end: 2 }],
						focusedCount: 1,
					}
				);
			},
			instantiationService
		);
	});

	test('returns undefined when the active cell has no text output', async () => {
		await withTestNotebook(
			[
				['a = 1', 'python', CellKind.Code, [], {}],
				['b = 2', 'python', CellKind.Code, [textOutput('second output')], {}],
			],
			(editor) => {
				editor.setSelections([{ start: 0, end: 1 }]);
				const provider = getAccessibleOutputProvider(createEditorService(editor));
				assert.strictEqual(provider, undefined);
			},
			instantiationService
		);
	});

	test('skips cells with empty output item arrays and reads remaining outputs in mixed cells', async () => {
		await withTestNotebook(
			[
				['a = 1', 'python', CellKind.Code, [textOutput('first')], {}],
				['b = 2', 'python', CellKind.Code, [emptyOutput('empty-only')], {}],
				['c = 3', 'python', CellKind.Code, [emptyOutput('empty-first'), textOutput('mixed readable')], {}],
			],
			(editor) => {
				editor.setSelections([{ start: 0, end: 1 }]);
				const provider = getAccessibleOutputProvider(createEditorService(editor));
				assert.ok(provider);
				store.add(provider);

				assert.deepStrictEqual(
					{
						initial: provider.provideContent(),
						next: provider.provideNextContent?.(),
						prev: provider.providePreviousContent?.(),
					},
					{
						initial: 'Cell 1 of 3\nfirst',
						next: 'Cell 3 of 3\nmixed readable',
						prev: 'Cell 1 of 3\nfirst',
					}
				);
			},
			instantiationService
		);
	});

	test('tracks current cell by handle across insertions, deletions, and cleared outputs', async () => {
		await withTestNotebook(
			[
				['a = 1', 'python', CellKind.Code, [textOutput('first')], {}],
				['b = 2', 'python', CellKind.Code, [textOutput('second')], {}],
				['c = 3', 'python', CellKind.Code, [textOutput('third')], {}],
			],
			(editor) => {
				editor.setSelections([{ start: 0, end: 1 }]);
				let revealedCell: ICellViewModel | undefined;
				editor.revealInView = async (cell: ICellViewModel) => { revealedCell = cell; };
				editor.focus = () => { };

				const provider = getAccessibleOutputProvider(createEditorService(editor));
				assert.ok(provider);
				store.add(provider);

				const secondHandle = editor.cellAt(1).handle;
				assert.strictEqual(provider.provideNextContent?.(), 'Cell 2 of 3\nsecond');

				// Insert a cell at index 0; "second" shifts from index 1 to index 2.
				editor.textModel.applyEdits([{
					editType: CellEditType.Replace,
					index: 0,
					count: 0,
					cells: [{ source: 'inserted = 0', language: 'python', mime: undefined, cellKind: CellKind.Code, outputs: [], metadata: {} }]
				}], true, undefined, () => undefined, undefined, false);

				const contentAfterInsert = provider.provideContent();

				// Clear outputs on "second" (now at index 2); provideContent keeps "second"'s last content, not "first".
				editor.textModel.applyEdits([{
					editType: CellEditType.Output,
					index: 2,
					outputs: []
				}], true, undefined, () => undefined, undefined, false);

				const contentAfterClear = provider.provideContent();

				// Close focuses and reveals the shifted cell by its stable handle.
				provider.onClose();

				assert.deepStrictEqual(
					{
						contentAfterInsert,
						contentAfterClear,
						focusAfterInsert: editor.getFocus(),
						revealedHandle: revealedCell?.handle,
					},
					{
						contentAfterInsert: 'Cell 3 of 4\nsecond',
						contentAfterClear: 'Cell 3 of 4\nsecond',
						focusAfterInsert: { start: 2, end: 3 },
						revealedHandle: secondHandle,
					}
				);

				// Delete the tracked cell at index 2; navigation recovers cleanly and close does not jump to an unrelated cell.
				editor.textModel.applyEdits([{
					editType: CellEditType.Replace,
					index: 2,
					count: 1,
					cells: []
				}], true, undefined, () => undefined, undefined, false);

				editor.setFocus({ start: 0, end: 1 });
				revealedCell = undefined;
				provider.onClose();

				assert.deepStrictEqual(
					{
						focusAfterDeleteClose: editor.getFocus(),
						revealedAfterDeleteClose: revealedCell,
						nextAfterDelete: provider.provideNextContent?.(),
					},
					{
						focusAfterDeleteClose: { start: 0, end: 1 },
						revealedAfterDeleteClose: undefined,
						nextAfterDelete: 'Cell 3 of 3\nthird',
					}
				);
			},
			instantiationService
		);
	});
});
