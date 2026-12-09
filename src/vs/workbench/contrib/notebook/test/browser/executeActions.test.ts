/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { CellEditState } from '../../browser/notebookBrowser.js';
import { CellKind } from '../../common/notebookCommon.js';
import { withTestNotebook } from './testNotebookEditor.js';
import '../../browser/controller/editActions.js';
import '../../browser/controller/executeActions.js';

suite('Notebook markdown execution actions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const [id, kind, expectedExecutions] of [
		['notebook.cell.renderMarkdown', CellKind.Markup, 1],
		['notebook.cell.quitEdit', CellKind.Markup, 0],
		['notebook.cell.renderMarkdown', CellKind.Code, 0]
	] as const) {
		test(`${id} on ${kind === CellKind.Markup ? 'markdown' : 'code'}`, async () => {
			await withTestNotebook([['content', 'plaintext', kind, [], {}]], async (editor, viewModel, _disposables, instantiationService) => {
				instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
					override publicLog2(): void { }
				});
				const cell = viewModel.viewCells[0];
				cell.updateEditState(CellEditState.Editing, 'test');
				let executions = 0;
				editor.executeNotebookCells = async cells => {
					assert.deepStrictEqual(Array.from(cells ?? []), [cell]);
					executions++;
				};
				const command = CommandsRegistry.getCommand(id);
				assert.ok(command);
				await instantiationService.invokeFunction(accessor => command.handler(accessor, { notebookEditor: editor, cell }));
				assert.strictEqual(executions, expectedExecutions);
			});
		});
	}
});
