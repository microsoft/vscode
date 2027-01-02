/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { NullCommandService } from '../../../../../../platform/commands/test/common/nullCommandService.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { CellEditState, ICellViewModel, INotebookEditor, INotebookViewModel } from '../../../../notebook/browser/notebookBrowser.js';
import { NotebookCellTextModel } from '../../../../notebook/common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../../../notebook/common/model/notebookTextModel.js';
import { CellKind } from '../../../../notebook/common/notebookCommon.js';
import { ICellDiffInfo } from '../../../browser/chatEditing/notebook/notebookCellChanges.js';
import { OverlayToolbarDecorator } from '../../../browser/chatEditing/notebook/overlayToolbarDecorator.js';

suite('OverlayToolbarDecorator', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('markdown cell toolbar can be removed after its notebook editor was disposed', () => runWithFakedTimers({}, async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ICommandService, NullCommandService);
		const viewCell = upcastPartial<ICellViewModel>({ handle: 1, cellKind: CellKind.Markup, getEditState: () => CellEditState.Preview, onDidChangeState: Event.None });
		let isDisposed = false;
		let overlays = 0;
		const editor = upcastPartial<INotebookEditor>({
			get isDisposed() { return isDisposed; },
			scopedContextKeyService: store.add(new MockContextKeyService()),
			getViewModel: () => upcastPartial<INotebookViewModel>({ viewCells: [viewCell] }),
			changeCellOverlays: callback => {
				if (isDisposed) {
					throw new Error('notebook editor is disposed');
				}
				callback({ addOverlay: () => { overlays++; return 'overlay'; }, removeOverlay: () => { }, layoutOverlay: () => { } });
			}
		});
		const model = upcastPartial<NotebookTextModel>({ cells: [upcastPartial<NotebookCellTextModel>({ handle: 1 })] });
		const decorator = store.add(instantiationService.createInstance(OverlayToolbarDecorator, editor, model));
		decorator.decorate([upcastPartial<ICellDiffInfo>({ type: 'modified', modifiedCellIndex: 0 })]);
		await timeout(100);
		isDisposed = true;

		decorator.dispose();

		assert.strictEqual(overlays, 1);
	}));
});
