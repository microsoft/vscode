/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ExecutionStateCellStatusBarContrib, formatCellDuration, NotebookStatusBarController } from '../../../browser/contrib/cellStatusBar/executionStatusBarItemController.js';
import { IActiveNotebookEditor, INotebookEditor } from '../../../browser/notebookBrowser.js';
import { NotebookTextModel } from '../../../common/model/notebookTextModel.js';
import { CellKind, CellUri } from '../../../common/notebookCommon.js';
import { ICellExecutionStateChangedEvent, IExecutionStateChangedEvent, INotebookCellExecution, INotebookExecutionStateService, NotebookExecutionType } from '../../../common/notebookExecutionStateService.js';
import { TestNotebookExecutionStateService, withTestNotebook } from '../testNotebookEditor.js';

suite('notebookBrowser', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('execution status shares one listener and updates only the matching notebook cell', async () => {
		await withTestNotebook([
			['a', 'javascript', CellKind.Code],
			['b', 'javascript', CellKind.Code],
			['heading', 'markdown', CellKind.Markup],
		], (editor, vm, store, accessor) => {
			let listeners = 0;
			const changes = store.add(new Emitter<ICellExecutionStateChangedEvent | IExecutionStateChangedEvent>({
				onDidAddListener: () => listeners++,
				onWillRemoveListener: () => listeners--,
			}));
			const service = new TestNotebookExecutionStateService();
			service.onDidChangeExecution = changes.event;
			accessor.stub(INotebookExecutionStateService, service);
			const contribution = store.add(accessor.createInstance(ExecutionStateCellStatusBarContrib, editor));
			assert.strictEqual(listeners, 1);

			const updates: number[] = [];
			vm.viewCells.forEach((cell, index) => cell.onDidChangeCellStatusBarItems(() => updates.push(index), undefined, store));
			const cell = vm.viewCells[1];
			const fire = (notebook: URI, changed?: INotebookCellExecution) => changes.fire({
				type: NotebookExecutionType.cell, notebook, cellHandle: cell.handle, changed,
				affectsNotebook: uri => isEqual(uri, notebook),
				affectsCell: uri => isEqual(uri, CellUri.generate(notebook, cell.handle))
			});
			const execution = service.createCellExecution(vm.uri, cell.handle);
			fire(vm.uri.with({ path: '/other' }));
			fire(vm.uri, execution);
			const pending = cell.getCellStatusBarItems().length;
			execution.complete({});
			fire(vm.uri);
			const completed = cell.getCellStatusBarItems().length;
			assert.deepStrictEqual({ updates, pending, completed }, { updates: [1, 1], pending: 1, completed: 0 });

			contribution.dispose();
			assert.strictEqual(listeners, 0);
		});
	});

	test('disposes visible status items when the editor detaches its model', async () => {
		await withTestNotebook([['a', 'javascript', CellKind.Code]], (_, vm, store) => {
			const modelChanged = store.add(new Emitter<NotebookTextModel | undefined>());
			let attached = true;
			const editor = new class extends mock<INotebookEditor>() {
				override readonly onDidChangeModel = modelChanged.event;
				override readonly onDidChangeVisibleRanges = Event.None;
				override readonly visibleRanges = [{ start: 0, end: 1 }];
				override hasModel(): this is IActiveNotebookEditor { return attached; }
				override getViewModel() { return attached ? vm : undefined; }
				override cellAt(index: number) { return vm.cellAt(index); }
				override getCellByHandle(handle: number) { return vm.getCellByHandle(handle); }
			};
			let disposed = 0;
			store.add(new NotebookStatusBarController(editor, () => toDisposable(() => disposed++)));
			attached = false;
			modelChanged.fire(undefined);
			assert.strictEqual(disposed, 1);
		});
	});

	test('formatCellDuration', function () {
		assert.strictEqual(formatCellDuration(0, false), '0.0s');
		assert.strictEqual(formatCellDuration(0), '0ms');
		assert.strictEqual(formatCellDuration(10, false), '0.0s');
		assert.strictEqual(formatCellDuration(10), '10ms');
		assert.strictEqual(formatCellDuration(100, false), '0.1s');
		assert.strictEqual(formatCellDuration(100), '100ms');
		assert.strictEqual(formatCellDuration(200, false), '0.2s');
		assert.strictEqual(formatCellDuration(200), '200ms');
		assert.strictEqual(formatCellDuration(3300), '3.3s');
		assert.strictEqual(formatCellDuration(180000), '3m 0.0s');
		assert.strictEqual(formatCellDuration(189412), '3m 9.4s');
	});
});
