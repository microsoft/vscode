/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Position, Uri, workspace, WorkspaceEdit } from 'vscode';
import { getCellId } from '../../../../platform/notebook/common/helpers';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionTestingServices } from '../../../test/vscode-node/services';
import { EditNotebookTool } from '../../node/editNotebookTool';

suite('Streamless notebook edits', () => {
	test('preserves a dirty cell through tool edits, save and reopen', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'copilot-notebook-edit-'));
		const services = createExtensionTestingServices();
		try {
			const uri = Uri.file(join(dir, 'sample.ipynb'));
			const contents = Buffer.from(JSON.stringify({
				nbformat: 4, nbformat_minor: 5, metadata: {},
				cells: [
					{ cell_type: 'code', id: 'existing', metadata: {}, source: ['x = 1'], outputs: [], execution_count: null },
					{ cell_type: 'markdown', id: 'placeholder', metadata: {}, source: ['TODO'] },
				],
			}));
			await workspace.fs.writeFile(uri, contents);
			const notebook = await workspace.openNotebookDocument(uri);
			const userEdit = new WorkspaceEdit();
			userEdit.insert(notebook.cellAt(0).document.uri, new Position(0, 0), '# unsaved\n');
			assert.ok(await workspace.applyEdit(userEdit));
			assert.ok(notebook.isDirty);

			const tool = services.createTestingAccessor().get(IInstantiationService).createInstance(EditNotebookTool);
			await tool.invoke({
				input: { filePath: uri.fsPath, editType: 'insert', cellId: 'BOTTOM', language: 'python', newCode: 'print(x)' },
				toolInvocationToken: undefined,
			}, CancellationToken.None);
			await tool.invoke({
				input: { filePath: uri.fsPath, editType: 'edit', cellId: getCellId(notebook.cellAt(2)), newCode: 'print(2 * x)' },
				toolInvocationToken: undefined,
			}, CancellationToken.None);
			await tool.invoke({
				input: { filePath: uri.fsPath, editType: 'delete', cellId: getCellId(notebook.cellAt(1)) },
				toolInvocationToken: undefined,
			}, CancellationToken.None);

			const expected = ['# unsaved\nx = 1', 'print(2 * x)'];
			assert.deepStrictEqual(notebook.getCells().map(cell => cell.document.getText().replace(/\r\n/g, '\n')), expected);
			assert.deepStrictEqual(Buffer.from(await workspace.fs.readFile(uri)), contents);
			assert.ok(await notebook.save());

			// A fresh URI forces the serializer to read the saved file rather than return the cached document.
			const saved = Uri.file(join(dir, 'reopened.ipynb'));
			await workspace.fs.copy(uri, saved);
			const reopened = await workspace.openNotebookDocument(saved);
			assert.deepStrictEqual(reopened.getCells().map(cell => cell.document.getText().replace(/\r\n/g, '\n')), expected);
		} finally {
			services.dispose();
			await rm(dir, { recursive: true, force: true });
		}
	});
});
