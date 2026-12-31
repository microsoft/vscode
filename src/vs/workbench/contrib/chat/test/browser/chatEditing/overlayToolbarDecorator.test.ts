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
import { IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { CellEditState, ICellViewModel, INotebookEditor, INotebookViewModel } from '../../../../notebook/browser/notebookBrowser.js';
import { NotebookCellTextModel } from '../../../../notebook/common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../../../notebook/common/model/notebookTextModel.js';
import { CellKind } from '../../../../notebook/common/notebookCommon.js';
import { ICellDiffInfo } from '../../../browser/chatEditing/notebook/notebookCellChanges.js';
import { OverlayToolbarDecorator } from '../../../browser/chatEditing/notebook/overlayToolbarDecorator.js';

suite('OverlayToolbarDecorator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the previous toolbars and their services when decorating again', () => runWithFakedTimers({}, async () => {
		let services = 0;
		let toolbars = 0;
		const instantiationService = upcastPartial<IInstantiationService>({
			createChild: () => {
				services++;
				return upcastPartial<IInstantiationService>({
					createInstance: () => {
						toolbars++;
						return upcastPartial<MenuWorkbenchToolBar>({ dispose: () => { toolbars--; } });
					},
					dispose: () => { services--; },
				});
			},
		});
		const notebookEditor = upcastPartial<INotebookEditor>({
			changeCellOverlays: () => { },
			getViewModel: () => upcastPartial<INotebookViewModel>({
				viewCells: [upcastPartial<ICellViewModel>({
					handle: 1,
					cellKind: CellKind.Markup,
					getEditState: () => CellEditState.Preview,
					onDidChangeState: Event.None,
				})]
			}),
		});
		const notebookModel = upcastPartial<NotebookTextModel>({ cells: [upcastPartial<NotebookCellTextModel>({ handle: 1 })] });
		const decorator = store.add(new OverlayToolbarDecorator(notebookEditor, notebookModel, instantiationService, upcastPartial<IAccessibilitySignalService>({})));
		const change = upcastPartial<ICellDiffInfo>({ type: 'modified', originalCellIndex: 0, modifiedCellIndex: 0 });

		const counts: { services: number; toolbars: number }[] = [];
		for (let i = 0; i < 2; i++) {
			decorator.decorate([change]);
			await timeout(200);
			counts.push({ services, toolbars });
		}
		decorator.dispose();
		counts.push({ services, toolbars });

		assert.deepStrictEqual(counts, [
			{ services: 1, toolbars: 1 },
			{ services: 1, toolbars: 1 },
			{ services: 0, toolbars: 0 },
		]);
	}));
});
