/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { INotebookCellActionContext } from '../../browser/controller/coreActions.js';
import { CellEditState } from '../../browser/notebookBrowser.js';
import { CellKind, INotebookTextModel } from '../../common/notebookCommon.js';
import { MockNotebookCell, withTestNotebook } from './testNotebookEditor.js';
import '../../browser/controller/editActions.js';
import '../../browser/controller/executeActions.js';

suite('Notebook markdown execution actions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	async function runAction(id: string, context: INotebookCellActionContext, instantiationService: TestInstantiationService): Promise<void> {
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
			override publicLog2(): void { }
		});
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() { });
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() { });
		const command = CommandsRegistry.getCommand(id);
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, context));
	}

	for (const [id, kind, expectedExecutions] of [
		['notebook.cell.renderMarkdown', CellKind.Markup, 1],
		['notebook.cell.quitEdit', CellKind.Markup, 0],
		['notebook.cell.renderMarkdown', CellKind.Code, 0]
	] as const) {
		test(`${id} on ${kind === CellKind.Markup ? 'markdown' : 'code'}`, async () => {
			await withTestNotebook([['content', 'plaintext', kind, [], {}]], async (editor, viewModel, _disposables, instantiationService) => {
				const cell = viewModel.viewCells[0];
				cell.updateEditState(CellEditState.Editing, 'test');
				let executions = 0;
				editor.executeNotebookCells = async cells => {
					assert.deepStrictEqual(Array.from(cells ?? []), [cell]);
					executions++;
				};
				await runAction(id, { notebookEditor: editor, cell }, instantiationService);
				assert.strictEqual(executions, expectedExecutions);
			});
		});
	}

	for (const [id, cellCount] of [
		['notebook.cell.renderMarkdown', 1],
		['notebook.cell.executeAndSelectBelow', 1],
		['notebook.cell.executeAndSelectBelow', 2]
	] as const) {
		test(`${id} stops when the notebook changes during rendering (${cellCount} cells)`, async () => {
			await withTestNotebook(Array.from({ length: cellCount }, (): MockNotebookCell => ['markdown', 'markdown', CellKind.Markup]), async (editor, viewModel, _disposables, instantiationService) => {
				const originalModel = editor.textModel;
				let currentModel: INotebookTextModel = originalModel;
				sinon.stub(editor, 'textModel').get(() => currentModel);
				const focus = sinon.spy(editor, 'focusNotebookCell');
				editor.executeNotebookCells = async () => {
					currentModel = new class extends mock<INotebookTextModel>() { };
				};
				try {
					await runAction(id, { notebookEditor: editor, cell: viewModel.viewCells[0] }, instantiationService);
					assert.deepStrictEqual({ focuses: focus.callCount, cells: viewModel.length }, { focuses: 0, cells: cellCount });
				} finally {
					currentModel = originalModel;
				}
			});
		});
	}

	for (const [id, cellCount, expectedCells] of [
		['notebook.cell.executeAndSelectBelow', 1, 2],
		['notebook.cell.executeAndSelectBelow', 2, 2],
		['notebook.cell.executeAndInsertBelow', 1, 2]
	] as const) {
		test(`${id} continues normally when the notebook stays open (${cellCount} cells)`, async () => {
			await withTestNotebook(Array.from({ length: cellCount }, (): MockNotebookCell => ['markdown', 'markdown', CellKind.Markup]), async (editor, viewModel, _disposables, instantiationService) => {
				const focus = sinon.spy(editor, 'focusNotebookCell');
				let executions = 0;
				editor.executeNotebookCells = async () => { executions++; };
				await runAction(id, { notebookEditor: editor, cell: viewModel.viewCells[0] }, instantiationService);
				assert.deepStrictEqual({ executions, focuses: focus.callCount, cells: viewModel.length, focusedCell: focus.firstCall.args[0] }, {
					executions: 1, focuses: 1, cells: expectedCells, focusedCell: viewModel.viewCells[1]
				});
			});
		});
	}

	test('insert-below stops when the notebook changes during focus', async () => {
		await withTestNotebook([['markdown', 'markdown', CellKind.Markup, [], {}]], async (editor, viewModel, _disposables, instantiationService) => {
			const originalModel = editor.textModel;
			let currentModel: INotebookTextModel = originalModel;
			sinon.stub(editor, 'textModel').get(() => currentModel);
			sinon.stub(editor, 'focusNotebookCell').callsFake(async () => {
				currentModel = new class extends mock<INotebookTextModel>() { };
			});
			let executions = 0;
			editor.executeNotebookCells = async () => { executions++; };
			try {
				await runAction('notebook.cell.executeAndInsertBelow', { notebookEditor: editor, cell: viewModel.viewCells[0] }, instantiationService);
				assert.deepStrictEqual({ executions, originalCells: viewModel.length }, { executions: 0, originalCells: 2 });
			} finally {
				currentModel = originalModel;
			}
		});
	});
});
