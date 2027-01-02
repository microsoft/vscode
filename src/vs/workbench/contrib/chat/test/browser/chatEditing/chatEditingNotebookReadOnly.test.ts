/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IEditorPane } from '../../../../../common/editor.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { INotebookEditor } from '../../../../notebook/browser/notebookBrowser.js';
import { NotebookEditorWidget } from '../../../../notebook/browser/notebookEditorWidget.js';
import { INotebookEditorService } from '../../../../notebook/browser/services/notebookEditorService.js';
import { NotebookTextModel } from '../../../../notebook/common/model/notebookTextModel.js';
import { NOTEBOOK_EDITOR_ID } from '../../../../notebook/common/notebookCommon.js';
import { ChatEditingModifiedNotebookEntry } from '../../../browser/chatEditing/chatEditingModifiedNotebookEntry.js';
import { ChatEditingNotebookEditorIntegration } from '../../../browser/chatEditing/notebook/chatEditingNotebookEditorIntegration.js';
import { ICellDiffInfo } from '../../../browser/chatEditing/notebook/notebookCellChanges.js';

suite('ChatEditingNotebookEditorIntegration - read-only state', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const model = upcastPartial<NotebookTextModel>({});
		let isReadOnly = false;
		const editor = upcastPartial<INotebookEditor>({
			textModel: model,
			visibleRanges: [],
			onDidChangeVisibleRanges: Event.None,
			get isReadOnly() { return isReadOnly; },
			setOptions: async options => { isReadOnly = options?.isReadOnly ?? isReadOnly; }
		});
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(INotebookEditorService, upcastPartial<INotebookEditorService>({
			retrieveExistingWidgetFromURI: () => ({ value: editor as NotebookEditorWidget })
		}));
		const isCurrentlyBeingModifiedBy = observableValue<{ responseModel: undefined; undoStopId: undefined } | undefined>('isCurrentlyBeingModifiedBy', undefined);
		const entry = upcastPartial<ChatEditingModifiedNotebookEntry>({ isCurrentlyBeingModifiedBy, isProcessingResponse: constObservable(false) });
		const createIntegration = () => store.add(instantiationService.createInstance(
			ChatEditingNotebookEditorIntegration,
			entry,
			upcastPartial<IEditorPane>({ getId: () => NOTEBOOK_EDITOR_ID, getControl: () => editor, onDidChangeControl: Event.None }),
			model,
			model,
			constObservable<ICellDiffInfo[]>([])
		));
		const startEdit = () => isCurrentlyBeingModifiedBy.set({ responseModel: undefined, undoStopId: undefined }, undefined);
		const endEdit = () => isCurrentlyBeingModifiedBy.set(undefined, undefined);
		return { createIntegration, startEdit, endEdit, isReadOnly: () => isReadOnly };
	}

	test('notebook is editable after an edit when the integration of another group was disposed', () => {
		const { createIntegration, startEdit, endEdit, isReadOnly } = setup();
		const first = createIntegration();
		createIntegration();
		startEdit();
		endEdit();
		first.dispose(); // as when its group is closed
		startEdit();
		endEdit();

		assert.strictEqual(isReadOnly(), false);
	});

	test('notebook stays read-only until the edit ends when the integration of another group is disposed during the edit', () => {
		const { createIntegration, startEdit, endEdit, isReadOnly } = setup();
		const first = createIntegration();
		createIntegration();
		startEdit();
		first.dispose();
		const duringEdit = isReadOnly();
		endEdit();

		assert.deepStrictEqual({ duringEdit, afterEdit: isReadOnly() }, { duringEdit: true, afterEdit: false });
	});

	test('notebook is editable again when its only integration is disposed during an edit', () => {
		const { createIntegration, startEdit, isReadOnly } = setup();
		const integration = createIntegration();
		startEdit();
		const duringEdit = isReadOnly();
		integration.dispose();

		assert.deepStrictEqual({ duringEdit, afterDispose: isReadOnly() }, { duringEdit: true, afterDispose: false });
	});
});
