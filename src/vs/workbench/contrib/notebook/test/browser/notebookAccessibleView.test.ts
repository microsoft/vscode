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
import { IActiveNotebookEditor, ICellOutputViewModel, ICellViewModel, INotebookViewModel } from '../../browser/notebookBrowser.js';
import { NotebookCellTextModel } from '../../common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../common/model/notebookTextModel.js';
import { ICellOutput, IOrderedMimeType, IOutputDto, NOTEBOOK_EDITOR_ID } from '../../common/notebookCommon.js';
import { ICellRange } from '../../common/notebookRange.js';

function textOutput(text: string, mime = 'text/plain'): IOutputDto {
	return {
		outputId: `out-${mime}-${text}`,
		outputs: [{ mime, data: VSBuffer.fromString(text) }],
	};
}

function emptyOutput(id: string): IOutputDto {
	return {
		outputId: id,
		outputs: [],
	};
}

let nextCellHandle = 1;

interface ITestCell {
	readonly cell: ICellViewModel;
	setOutputs(outputs: IOutputDto[]): void;
}

function createTestCell(initialOutputs: IOutputDto[]): ITestCell {
	const handle = nextCellHandle++;
	let outputModels: ICellOutput[] = [];
	let outputsViewModels: ICellOutputViewModel[] = [];

	const cellModel = new class extends mock<NotebookCellTextModel>() {
		override get outputs(): ICellOutput[] { return outputModels; }
	};

	const cell = new class extends mock<ICellViewModel>() {
		override readonly handle = handle;
		override readonly model = cellModel;
		override get outputsViewModels(): ICellOutputViewModel[] { return outputsViewModels; }
	};

	const setOutputs = (outputs: IOutputDto[]) => {
		outputModels = outputs.map(output => new class extends mock<ICellOutput>() {
			override readonly outputId = output.outputId;
			override readonly outputs = output.outputs;
		});
		outputsViewModels = outputModels.map(outputModel => new class extends mock<ICellOutputViewModel>() {
			override readonly cellViewModel = cell;
			override readonly model = outputModel;
			override resolveMimeTypes(): [readonly IOrderedMimeType[], number] {
				const mimeTypes: IOrderedMimeType[] = outputModel.outputs.map(item => ({
					rendererId: `${item.mime}-renderer`,
					mimeType: item.mime,
					isTrusted: true,
				}));
				return [mimeTypes, 0];
			}
		});
	};

	setOutputs(initialOutputs);
	return { cell, setOutputs };
}

function createTestNotebookHarness(initialCells: ITestCell[], initialSelections: ICellRange[] = [{ start: 0, end: 1 }]) {
	const viewCells: ICellViewModel[] = initialCells.map(c => c.cell);
	const notebookDocument = new class extends mock<NotebookTextModel>() { };
	let focus: ICellRange = initialSelections[0] ?? { start: 0, end: 1 };
	let selections: ICellRange[] = initialSelections;
	let revealedCell: ICellViewModel | undefined;
	let focusedCount = 0;

	const viewModel = new class extends mock<INotebookViewModel>() {
		override readonly notebookDocument = notebookDocument;
		override readonly viewCells = viewCells;
		override getSelections(): ICellRange[] { return selections; }
		override getCellIndex(cell: ICellViewModel): number { return viewCells.indexOf(cell); }
	};

	const editor = new class extends mock<IActiveNotebookEditor>() {
		override readonly textModel = notebookDocument;
		override hasModel(): this is IActiveNotebookEditor { return true; }
		override getViewModel(): INotebookViewModel { return viewModel; }
		override getFocus(): ICellRange { return focus; }
		override setFocus(range: ICellRange): void { focus = range; }
		override getSelections(): ICellRange[] { return selections; }
		override setSelections(ranges: ICellRange[]): void { selections = ranges; }
		override async revealInView(cell: ICellViewModel): Promise<void> { revealedCell = cell; }
		override focus(): void { focusedCount++; }
	};

	const pane = new class extends mock<IVisibleEditorPane>() {
		override getId() { return NOTEBOOK_EDITOR_ID; }
		override getControl() { return editor; }
	};

	const editorService = new class extends mock<IEditorService>() {
		override activeEditorPane = pane;
	};

	return {
		editor,
		editorService,
		viewCells,
		get revealedCell() { return revealedCell; },
		set revealedCell(value: ICellViewModel | undefined) { revealedCell = value; },
		get focusedCount() { return focusedCount; },
	};
}

suite('NotebookAccessibleView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('includes 1-based cell index and navigates between cells with outputs', () => {
		const cells = [
			createTestCell([textOutput('first output')]),
			createTestCell([]),
			createTestCell([]),
			createTestCell([textOutput('fourth output')]),
		];
		const harness = createTestNotebookHarness(cells);

		const provider = getAccessibleOutputProvider(harness.editorService);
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
				focus: harness.editor.getFocus(),
				selections: harness.editor.getSelections(),
				revealedHandle: harness.revealedCell?.handle,
				focusedCount: harness.focusedCount,
			},
			{
				focus: { start: 3, end: 4 },
				selections: [{ start: 3, end: 4 }],
				revealedHandle: cells[3].cell.handle,
				focusedCount: 1,
			}
		);
	});

	test('preserves original focus and selections on close when user did not navigate', () => {
		const cells = [
			createTestCell([textOutput('first output')]),
			createTestCell([textOutput('second output')]),
		];
		const harness = createTestNotebookHarness(cells, [{ start: 0, end: 2 }]);

		const provider = getAccessibleOutputProvider(harness.editorService);
		assert.ok(provider);
		store.add(provider);

		assert.strictEqual(provider.provideContent(), 'Cell 1 of 2\nfirst output');
		provider.onClose();

		assert.deepStrictEqual(
			{
				focus: harness.editor.getFocus(),
				selections: harness.editor.getSelections(),
				focusedCount: harness.focusedCount,
			},
			{
				focus: { start: 0, end: 2 },
				selections: [{ start: 0, end: 2 }],
				focusedCount: 1,
			}
		);
	});

	test('returns undefined when the active cell has no text output', () => {
		const cells = [
			createTestCell([]),
			createTestCell([textOutput('second output')]),
		];
		const harness = createTestNotebookHarness(cells);
		const provider = getAccessibleOutputProvider(harness.editorService);
		assert.strictEqual(provider, undefined);
	});

	test('skips cells with empty output item arrays and formats multi-output cells', () => {
		const cells = [
			createTestCell([textOutput('first')]),
			createTestCell([emptyOutput('empty-only')]),
			createTestCell([
				emptyOutput('empty-first'),
				textOutput('stdout ', 'application/vnd.code.notebook.stdout'),
				textOutput('stderr', 'application/vnd.code.notebook.stderr'),
				textOutput('plain output'),
			]),
		];
		const harness = createTestNotebookHarness(cells);

		const provider = getAccessibleOutputProvider(harness.editorService);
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
				next: 'Cell 3 of 3\nCell output 1 of 2\nstdout stderr\nCell output 2 of 2\nplain output',
				prev: 'Cell 1 of 3\nfirst',
			}
		);
	});

	test('tracks current cell across insertions, deletions, and cleared outputs', () => {
		const cells = [
			createTestCell([textOutput('first')]),
			createTestCell([textOutput('second')]),
			createTestCell([textOutput('third')]),
		];
		const harness = createTestNotebookHarness(cells);

		const provider = getAccessibleOutputProvider(harness.editorService);
		assert.ok(provider);
		store.add(provider);

		assert.strictEqual(provider.provideNextContent?.(), 'Cell 2 of 3\nsecond');

		// Insert a cell at index 0; "second" shifts from index 1 to index 2.
		harness.viewCells.unshift(createTestCell([]).cell);
		const contentAfterInsert = provider.provideContent();

		// Clear outputs on "second"; provideContent keeps "second"'s last content, not "first".
		cells[1].setOutputs([]);
		const contentAfterClear = provider.provideContent();

		// Close focuses and reveals the shifted cell.
		provider.onClose();

		assert.deepStrictEqual(
			{
				contentAfterInsert,
				contentAfterClear,
				focusAfterInsert: harness.editor.getFocus(),
				revealedHandle: harness.revealedCell?.handle,
			},
			{
				contentAfterInsert: 'Cell 3 of 4\nsecond',
				contentAfterClear: 'Cell 3 of 4\nsecond',
				focusAfterInsert: { start: 2, end: 3 },
				revealedHandle: cells[1].cell.handle,
			}
		);

		// Delete the tracked cell at index 2; navigation recovers cleanly and close does not jump to an unrelated cell.
		harness.viewCells.splice(2, 1);
		harness.editor.setFocus({ start: 0, end: 1 });
		harness.revealedCell = undefined;
		provider.onClose();

		assert.deepStrictEqual(
			{
				focusAfterDeleteClose: harness.editor.getFocus(),
				revealedAfterDeleteClose: harness.revealedCell,
				nextAfterDelete: provider.provideNextContent?.(),
			},
			{
				focusAfterDeleteClose: { start: 0, end: 1 },
				revealedAfterDeleteClose: undefined,
				nextAfterDelete: 'Cell 3 of 3\nthird',
			}
		);
	});
});
