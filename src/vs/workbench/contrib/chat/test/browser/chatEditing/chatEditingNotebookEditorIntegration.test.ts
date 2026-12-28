/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable, observableValue, ObservablePromise } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { LineRange } from '../../../../../../editor/common/core/ranges/lineRange.js';
import { IDocumentDiff } from '../../../../../../editor/common/diff/documentDiffProvider.js';
import { DetailedLineRangeMapping } from '../../../../../../editor/common/diff/rangeMapping.js';
import { IModelChangedEvent } from '../../../../../../editor/common/editorCommon.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IEditorPane } from '../../../../../common/editor.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ICellViewModel, INotebookEditor } from '../../../../notebook/browser/notebookBrowser.js';
import { INotebookEditorService } from '../../../../notebook/browser/services/notebookEditorService.js';
import { NotebookCellTextModel } from '../../../../notebook/common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../../../notebook/common/model/notebookTextModel.js';
import { CellKind, NOTEBOOK_EDITOR_ID } from '../../../../notebook/common/notebookCommon.js';
import { ICellRange } from '../../../../notebook/common/notebookRange.js';
import { ChatEditingCodeEditorIntegration } from '../../../browser/chatEditing/chatEditingCodeEditorIntegration.js';
import { ChatEditingModifiedNotebookEntry } from '../../../browser/chatEditing/chatEditingModifiedNotebookEntry.js';
import { ChatEditingNotebookEditorIntegration } from '../../../browser/chatEditing/notebook/chatEditingNotebookEditorIntegration.js';
import { ICellDiffInfo } from '../../../browser/chatEditing/notebook/notebookCellChanges.js';

suite('ChatEditingNotebookEditorIntegration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('stops listening to the editor of a changed cell when the cell is scrolled out of view', () => runWithFakedTimers({}, async () => {
		const modifiedModel = store.add(createTextModel('modified'));
		const originalModel = store.add(createTextModel('original'));
		const cell = upcastPartial<NotebookCellTextModel>({ handle: 1, cellKind: CellKind.Code, textModel: modifiedModel });
		const notebookModel = upcastPartial<NotebookTextModel>({ cells: [cell] });
		const onDidChangeVisibleRanges = store.add(new Emitter<void>());

		let visibleRanges: ICellRange[] = [];
		let codeEditors: [ICellViewModel, ICodeEditor][] = [];
		const notebookEditor = new class extends mock<INotebookEditor>() {
			override readonly onDidChangeVisibleRanges = onDidChangeVisibleRanges.event;
			override readonly textModel = notebookModel;
			override get visibleRanges() { return visibleRanges; }
			override get codeEditors() { return codeEditors; }
			override getViewModel() { return undefined; }
		}();

		const change = upcastPartial<ICellDiffInfo>({
			type: 'modified',
			originalCellIndex: 0,
			modifiedCellIndex: 0,
			diff: observableValue<IDocumentDiff>('diff', {
				identical: false,
				quitEarly: false,
				changes: [new DetailedLineRangeMapping(new LineRange(1, 2), new LineRange(1, 2), undefined)],
				moves: [],
			}),
			modifiedModel: ObservablePromise.resolved(modifiedModel),
			originalModel: ObservablePromise.resolved(originalModel),
		});
		const entry = upcastPartial<ChatEditingModifiedNotebookEntry>({
			modifiedURI: URI.file('/notebook.ipynb'),
			isCurrentlyBeingModifiedBy: constObservable(undefined),
			isProcessingResponse: constObservable(true),
		});

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IEditorService, {});
		instantiationService.stub(INotebookEditorService, upcastPartial<INotebookEditorService>({ retrieveExistingWidgetFromURI: () => undefined }));
		instantiationService.stub(IAccessibilitySignalService, {});
		instantiationService.stub(ILogService, new NullLogService());
		let disposed = 0;
		instantiationService.stubInstance(ChatEditingCodeEditorIntegration, { dispose: () => { disposed++; } });
		const pane = upcastPartial<IEditorPane>({ getId: () => NOTEBOOK_EDITOR_ID, getControl: () => notebookEditor, onDidChangeControl: Event.None });
		store.add(instantiationService.createInstance(ChatEditingNotebookEditorIntegration, entry, pane, notebookModel, notebookModel, constObservable([change])));

		const scroll = async (editor: ICodeEditor | undefined) => {
			codeEditors = editor ? [[upcastPartial<ICellViewModel>({ handle: cell.handle }), editor]] : [];
			visibleRanges = editor ? [{ start: 0, end: 1 }] : [{ start: 1, end: 2 }];
			onDidChangeVisibleRanges.fire();
			await timeout(100);
		};
		const states: { visible: boolean[]; hidden: boolean[]; disposed: number }[] = [];
		for (let i = 0; i < 2; i++) {
			const onDidDispose = store.add(new Emitter<void>());
			const onDidChangeModel = store.add(new Emitter<IModelChangedEvent>());
			const editor = upcastPartial<ICodeEditor>({ onDidDispose: onDidDispose.event, onDidChangeModel: onDidChangeModel.event, getModel: () => modifiedModel });
			await scroll(editor);
			const visible = [onDidDispose.hasListeners(), onDidChangeModel.hasListeners()];
			await scroll(undefined);
			states.push({ visible, hidden: [onDidDispose.hasListeners(), onDidChangeModel.hasListeners()], disposed });
		}

		assert.deepStrictEqual(states, [
			{ visible: [true, true], hidden: [false, false], disposed: 1 },
			{ visible: [true, true], hidden: [false, false], disposed: 2 },
		]);
	}));
});
