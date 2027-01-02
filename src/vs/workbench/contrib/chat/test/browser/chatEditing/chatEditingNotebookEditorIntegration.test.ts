/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable, observableValue, ObservablePromise } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { nullDocumentDiff } from '../../../../../../editor/common/diff/documentDiffProvider.js';
import { IModelChangedEvent } from '../../../../../../editor/common/editorCommon.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IEditorPane } from '../../../../../common/editor.js';
import { ICellViewModel, INotebookEditor } from '../../../../notebook/browser/notebookBrowser.js';
import { INotebookEditorService } from '../../../../notebook/browser/services/notebookEditorService.js';
import { NotebookCellTextModel } from '../../../../notebook/common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../../../notebook/common/model/notebookTextModel.js';
import { CellKind, NOTEBOOK_EDITOR_ID } from '../../../../notebook/common/notebookCommon.js';
import { ChatEditingCodeEditorIntegration } from '../../../browser/chatEditing/chatEditingCodeEditorIntegration.js';
import { ChatEditingModifiedNotebookEntry } from '../../../browser/chatEditing/chatEditingModifiedNotebookEntry.js';
import { ChatEditingNotebookEditorIntegration } from '../../../browser/chatEditing/notebook/chatEditingNotebookEditorIntegration.js';
import { ICellDiffInfo } from '../../../browser/chatEditing/notebook/notebookCellChanges.js';

suite('ChatEditingNotebookEditorIntegration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases the integration and the listeners of a cell editor that no longer shows the cell', async () => {
		const onDidDispose = store.add(new Emitter<void>());
		const onDidChangeModel = store.add(new Emitter<IModelChangedEvent>());
		const editor = upcastPartial<ICodeEditor>({ onDidDispose: onDidDispose.event, onDidChangeModel: onDidChangeModel.event, getModel: () => null });
		const codeEditors: [ICellViewModel, ICodeEditor][] = [[upcastPartial<ICellViewModel>({ handle: 1 }), editor]];
		const notebookModel = upcastPartial<NotebookTextModel>({ cells: [upcastPartial<NotebookCellTextModel>({ handle: 1, cellKind: CellKind.Code })] });
		const notebookEditor = upcastPartial<INotebookEditor>({ textModel: notebookModel, codeEditors, visibleRanges: [], onDidChangeVisibleRanges: Event.None });
		const pane = upcastPartial<IEditorPane>({ getId: () => NOTEBOOK_EDITOR_ID, getControl: () => notebookEditor, onDidChangeControl: Event.None });

		const model = ObservablePromise.resolved(upcastPartial<ITextModel>({}));
		await model.promise;
		const change = upcastPartial<ICellDiffInfo>({ type: 'insert', modifiedCellIndex: 0, diff: observableValue('diff', nullDocumentDiff), modifiedModel: model, originalModel: model });
		const cellChanges = observableValue('cellChanges', [change]);
		const entry = upcastPartial<ChatEditingModifiedNotebookEntry>({ isCurrentlyBeingModifiedBy: constObservable(undefined), isProcessingResponse: constObservable(true) });

		let disposed = 0;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(INotebookEditorService, { retrieveExistingWidgetFromURI: () => undefined });
		instantiationService.stubInstance(ChatEditingCodeEditorIntegration, { dispose: () => { disposed++; } });
		const integration = store.add(instantiationService.createInstance(ChatEditingNotebookEditorIntegration, entry, pane, notebookModel, notebookModel, cellChanges));
		const getState = () => [onDidDispose.hasListeners(), onDidChangeModel.hasListeners(), disposed];

		const visible = getState();
		onDidChangeModel.fire({ oldModelUrl: null, newModelUrl: null }); // the editor is reused for another cell
		const modelChanged = getState();
		cellChanges.set([change], undefined); // the cell is shown again
		onDidDispose.fire();
		const editorDisposed = getState();
		cellChanges.set([change], undefined); // the cell is shown again
		const shown = codeEditors.pop()!;
		cellChanges.set([change], undefined); // the cell has no editor any more
		const hidden = getState();
		codeEditors.push(shown);
		cellChanges.set([change], undefined); // the cell is shown again
		integration.dispose();

		assert.deepStrictEqual({ visible, modelChanged, editorDisposed, hidden, closed: getState() }, {
			visible: [true, true, 0],
			modelChanged: [false, false, 1],
			editorDisposed: [false, false, 2],
			hidden: [false, false, 3],
			closed: [false, false, 4],
		});
	});
});
