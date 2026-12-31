/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { ValidAnnotatedEditOperation } from '../../../../../../editor/common/model.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IMarkerData, IMarkerService } from '../../../../../../platform/markers/common/markers.js';
import { IChatAgent, IChatAgentData, IChatAgentService } from '../../../../chat/common/participants/chatAgents.js';
import { CellDiagnostics } from '../../../browser/contrib/cellDiagnostics/cellDiagnosticEditorContrib.js';
import { IActiveNotebookEditorDelegate } from '../../../browser/notebookBrowser.js';
import { CodeCellViewModel } from '../../../browser/viewModel/codeCellViewModel.js';
import { NotebookViewModel } from '../../../browser/viewModel/notebookViewModelImpl.js';
import { CellEditType, CellKind, NotebookSetting } from '../../../common/notebookCommon.js';
import { ICellExecutionStateChangedEvent, IExecutionStateChangedEvent, INotebookCellExecution, INotebookExecutionStateService, NotebookExecutionType } from '../../../common/notebookExecutionStateService.js';
import { setupInstantiationService, TestNotebookExecutionStateService, withTestNotebook } from '../testNotebookEditor.js';
import { nullExtensionDescription } from '../../../../../services/extensions/common/extensions.js';
import { ChatAgentLocation, ChatModeKind } from '../../../../chat/common/constants.js';


suite('notebookCellDiagnostics', () => {

	let instantiationService: TestInstantiationService;
	let disposables: DisposableStore;
	let testExecutionService: TestExecutionService;
	let markerService: ITestMarkerService;

	teardown(() => {
		disposables.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	class TestExecutionService extends TestNotebookExecutionStateService {
		private _onDidChangeExecution = new Emitter<ICellExecutionStateChangedEvent | IExecutionStateChangedEvent>();
		override onDidChangeExecution = this._onDidChangeExecution.event;

		fireExecutionChanged(notebook: URI, cellHandle: number, changed?: INotebookCellExecution) {
			this._onDidChangeExecution.fire({
				type: NotebookExecutionType.cell,
				cellHandle,
				notebook,
				affectsNotebook: () => true,
				affectsCell: () => true,
				changed: changed
			});
		}
	}

	interface ITestMarkerService extends IMarkerService {
		markers: ResourceMap<IMarkerData[]>;
		readonly onMarkersUpdated: Event<void>;
	}

	setup(function () {

		disposables = new DisposableStore();

		instantiationService = setupInstantiationService(disposables);
		testExecutionService = new TestExecutionService();
		instantiationService.stub(INotebookExecutionStateService, testExecutionService);

		const agentData = {
			extensionId: nullExtensionDescription.identifier,
			extensionVersion: undefined,
			extensionDisplayName: '',
			extensionPublisherId: '',
			name: 'testEditorAgent',
			isDefault: true,
			locations: [ChatAgentLocation.Notebook],
			modes: [ChatModeKind.Ask],
			metadata: {},
			slashCommands: [],
			disambiguation: [],
		};
		const chatAgentService = new class extends mock<IChatAgentService>() {
			override getAgents(): IChatAgentData[] {
				return [{
					id: 'testEditorAgent',
					...agentData
				}];
			}
			override onDidChangeAgents: Event<IChatAgent | undefined> = Event.None;
		};
		instantiationService.stub(IChatAgentService, chatAgentService);

		markerService = new class extends mock<ITestMarkerService>() {
			private _onMarkersUpdated = new Emitter<void>();
			override onMarkersUpdated = this._onMarkersUpdated.event;
			override markers: ResourceMap<IMarkerData[]> = new ResourceMap();
			override changeOne(owner: string, resource: URI, markers: IMarkerData[]) {
				this.markers.set(resource, markers);
				this._onMarkersUpdated.fire();
			}
		};
		instantiationService.stub(IMarkerService, markerService);

		const config = instantiationService.get<IConfigurationService>(IConfigurationService) as TestConfigurationService;
		config.setUserConfiguration(NotebookSetting.cellFailureDiagnostics, true);
	});

	test('diagnostic is added for cell execution failure', async function () {
		await withTestNotebook([
			['print(x)', 'python', CellKind.Code, [], {}]
		], async (editor, viewModel, store, accessor) => {
			const cell = viewModel.viewCells[0] as CodeCellViewModel;

			disposables.add(instantiationService.createInstance(CellDiagnostics, editor));

			cell.model.internalMetadata.lastRunSuccess = false;
			cell.model.internalMetadata.error = {
				name: 'error',
				message: 'something bad happened',
				stack: 'line 1 : print(x)',
				uri: cell.uri,
				location: { startColumn: 1, endColumn: 5, startLineNumber: 1, endLineNumber: 1 }
			};
			testExecutionService.fireExecutionChanged(editor.textModel.uri, cell.handle);
			await new Promise<void>(resolve => Event.once(markerService.onMarkersUpdated)(resolve));

			assert.strictEqual(cell?.executionErrorDiagnostic.get()?.message, 'something bad happened');
			assert.equal(markerService.markers.get(cell.uri)?.length, 1);
		}, instantiationService);
	});

	test('diagnostics are cleared only for cell with new execution', async function () {
		await withTestNotebook([
			['print(x)', 'python', CellKind.Code, [], {}],
			['print(y)', 'python', CellKind.Code, [], {}]
		], async (editor, viewModel, store, accessor) => {
			const cell = viewModel.viewCells[0] as CodeCellViewModel;
			const cell2 = viewModel.viewCells[1] as CodeCellViewModel;

			disposables.add(instantiationService.createInstance(CellDiagnostics, editor));

			cell.model.internalMetadata.lastRunSuccess = false;
			cell.model.internalMetadata.error = {
				name: 'error',
				message: 'something bad happened',
				stack: 'line 1 : print(x)',
				uri: cell.uri,
				location: { startColumn: 1, endColumn: 5, startLineNumber: 1, endLineNumber: 1 }
			};
			cell2.model.internalMetadata.lastRunSuccess = false;
			cell2.model.internalMetadata.error = {
				name: 'error',
				message: 'another bad thing happened',
				stack: 'line 1 : print(y)',
				uri: cell.uri,
				location: { startColumn: 1, endColumn: 5, startLineNumber: 1, endLineNumber: 1 }
			};
			testExecutionService.fireExecutionChanged(editor.textModel.uri, cell.handle);
			testExecutionService.fireExecutionChanged(editor.textModel.uri, cell2.handle);

			await new Promise<void>(resolve => Event.once(markerService.onMarkersUpdated)(resolve));

			const clearMarkers = new Promise<void>(resolve => Event.once(markerService.onMarkersUpdated)(resolve));
			// on NotebookCellExecution value will make it look like its currently running
			testExecutionService.fireExecutionChanged(editor.textModel.uri, cell.handle, {} as INotebookCellExecution);

			await clearMarkers;

			assert.strictEqual(cell?.executionErrorDiagnostic.get(), undefined);
			assert.strictEqual(cell2?.executionErrorDiagnostic.get()?.message, 'another bad thing happened', 'cell that was not executed should still have an error');
			assert.equal(markerService.markers.get(cell.uri)?.length, 0);
			assert.equal(markerService.markers.get(cell2.uri)?.length, 1);
		}, instantiationService);
	});

	async function withFailedCells(callback: (editor: IActiveNotebookEditorDelegate, viewModel: NotebookViewModel, markerCounts: () => (number | undefined)[]) => Promise<void>): Promise<void> {
		await withTestNotebook([
			['print(x)', 'python', CellKind.Code, [], {}],
			['print(y)', 'python', CellKind.Code, [], {}]
		], async (editor, viewModel) => {
			const cells = viewModel.viewCells;
			const uris = cells.map(cell => cell.uri);

			disposables.add(instantiationService.createInstance(CellDiagnostics, editor));

			for (const cell of cells) {
				cell.model.internalMetadata.lastRunSuccess = false;
				cell.model.internalMetadata.error = {
					name: 'error',
					message: 'something bad happened',
					stack: 'line 1 : print(x)',
					uri: cell.uri,
					location: { startColumn: 1, endColumn: 5, startLineNumber: 1, endLineNumber: 1 }
				};
				testExecutionService.fireExecutionChanged(editor.textModel.uri, cell.handle);
			}
			await new Promise<void>(resolve => Event.once(markerService.onMarkersUpdated)(resolve));

			await callback(editor, viewModel, () => uris.map(uri => markerService.markers.get(uri)?.length));
		}, instantiationService);
	}

	function editFirstCell(viewModel: NotebookViewModel): void {
		viewModel.viewCells[0].model.textBuffer.applyEdits([new ValidAnnotatedEditOperation(null, new Range(1, 1, 1, 1), '# ', false, false, false)], false, false);
	}

	function deleteFirstCell(editor: IActiveNotebookEditorDelegate): void {
		editor.textModel.applyEdits([{ editType: CellEditType.Replace, index: 0, count: 1, cells: [] }], true, undefined, () => undefined, undefined, true);
	}

	function moveFirstCell(editor: IActiveNotebookEditorDelegate): void {
		editor.textModel.applyEdits([{ editType: CellEditType.Move, index: 0, length: 1, newIdx: 1 }], true, undefined, () => undefined, undefined, true);
	}

	test('diagnostics of a deleted cell are removed and added again on undo', async function () {
		await withFailedCells(async (editor, viewModel, markerCounts) => {
			const afterRun = markerCounts();
			deleteFirstCell(editor);
			const afterDelete = markerCounts();
			await viewModel.undo();
			const restoredCell = viewModel.viewCells[0] as CodeCellViewModel;

			assert.deepStrictEqual(
				{ afterRun, afterDelete, afterUndo: markerCounts(), message: restoredCell.executionErrorDiagnostic.get()?.message },
				{ afterRun: [1, 1], afterDelete: [0, 1], afterUndo: [1, 1], message: 'something bad happened' }
			);
		});
	});

	test('diagnostics cleared by an edit are not added again when the deletion of the cell is undone', async function () {
		await withFailedCells(async (editor, viewModel, markerCounts) => {
			editFirstCell(viewModel);
			const afterEdit = markerCounts();
			deleteFirstCell(editor);
			await viewModel.undo();

			assert.deepStrictEqual({ afterEdit, afterUndo: markerCounts() }, { afterEdit: [0, 1], afterUndo: [0, 1] });
		});
	});

	test('diagnostics cleared by an edit are not added again when the cell is moved', async function () {
		await withFailedCells(async (editor, viewModel, markerCounts) => {
			editFirstCell(viewModel);
			const afterEdit = markerCounts();
			moveFirstCell(editor);

			assert.deepStrictEqual({ afterEdit, afterMove: markerCounts() }, { afterEdit: [0, 1], afterMove: [0, 1] });
		});
	});

	test('a moved cell keeps its diagnostics', async function () {
		await withFailedCells(async (editor, viewModel, markerCounts) => {
			moveFirstCell(editor);
			const movedCell = viewModel.viewCells[1] as CodeCellViewModel;

			assert.deepStrictEqual(
				{ markers: markerCounts(), message: movedCell.executionErrorDiagnostic.get()?.message },
				{ markers: [1, 1], message: 'something bad happened' }
			);
		});
	});
});
