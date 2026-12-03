/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IEditorPane } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { getAccessibleOutputProvider } from '../../browser/notebookAccessibleView.js';
import { IActiveNotebookEditor, ICellViewModel } from '../../browser/notebookBrowser.js';
import { CellKind, NOTEBOOK_EDITOR_ID, IOutputDto } from '../../common/notebookCommon.js';
import { INotebookService } from '../../common/notebookService.js';
import { setupInstantiationService, withTestNotebook } from './testNotebookEditor.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';

function textOutput(text: string): IOutputDto {
	return {
		outputId: `out-${text}`,
		outputs: [{ mime: 'text/plain', data: VSBuffer.fromString(text) }],
	};
}

function createEditorService(editor: IActiveNotebookEditor): IEditorService {
	const pane = new class extends mock<IEditorPane>() {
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
});
