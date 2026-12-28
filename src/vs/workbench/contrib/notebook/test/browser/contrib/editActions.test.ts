/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../../../base/common/marshallingIds.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Selection } from '../../../../../../editor/common/core/selection.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { ILanguageConfigurationService } from '../../../../../../editor/common/languages/languageConfigurationRegistry.js';
import { createModelServices, instantiateTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { COMMENT_SELECTED_CELLS_ID } from '../../../browser/controller/editActions.js';
import { ICellViewModel, INotebookEditor } from '../../../browser/notebookBrowser.js';

suite('Notebook edit actions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('commenting selected cells does not leave tracked ranges in the cells', async () => {
		const instantiationService = createModelServices(disposables.add(new DisposableStore()), [[ITelemetryService, NullTelemetryService]]);
		disposables.add(instantiationService.get(ILanguageService).registerLanguage({ id: 'testLang' }));
		disposables.add(instantiationService.get(ILanguageConfigurationService).register('testLang', { comments: { lineComment: '//' } }));

		const model = disposables.add(instantiateTextModel(instantiationService, 'a = 1\nb = 2', 'testLang'));
		let selectionsSet = new DeferredPromise<void>();
		let selections = [new Selection(1, 1, 1, 2), new Selection(2, 1, 2, 2)];
		const cell = new class extends mock<ICellViewModel>() {
			override readonly commentOptions = { insertSpace: true, ignoreEmptyLines: true };
			override async resolveTextModel() { return model; }
			override getSelections() { return selections; }
			override setSelections(newSelections: Selection[]) {
				selections = newSelections;
				selectionsSet.complete();
			}
		};
		const context = {
			$mid: MarshalledId.NotebookCellActionContext,
			notebookEditor: new class extends mock<INotebookEditor>() { },
			cell,
			selectedCells: [cell]
		};
		const run = async () => {
			selectionsSet = new DeferredPromise();
			instantiationService.invokeFunction(CommandsRegistry.getCommand(COMMENT_SELECTED_CELLS_ID)!.handler, context);
			await selectionsSet.p;
			return { value: model.getValue(), selections: selections.map(String), decorations: model.getAllDecorations().length };
		};

		assert.deepStrictEqual([await run(), await run()], [
			{ value: '// a = 1\n// b = 2', selections: ['[1,4 -> 1,5]', '[2,4 -> 2,5]'], decorations: 0 },
			{ value: 'a = 1\nb = 2', selections: ['[1,1 -> 1,2]', '[2,1 -> 2,2]'], decorations: 0 }
		]);
	});
});
