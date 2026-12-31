/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { DiffEditorWidget } from '../../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { createModelServices } from '../../../../../../editor/test/common/testTextModel.js';
import { ModifiedElement } from '../../../browser/diff/diffComponents.js';
import { OutputComparison } from '../../../browser/diff/diffElementViewModel.js';
import { DiffNestedCellViewModel } from '../../../browser/diff/diffNestedCellViewModel.js';
import { NotebookCellTextModel } from '../../../common/model/notebookCellTextModel.js';
import { ICellOutput } from '../../../common/notebookCommon.js';

suite('Notebook diff components', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createCell(metadata: Record<string, unknown>): DiffNestedCellViewModel {
		return upcastPartial<DiffNestedCellViewModel>({
			outputs: [upcastPartial<ICellOutput>({ outputs: [{ mime: 'text/plain', data: VSBuffer.fromString('same') }], metadata })],
			textModel: upcastPartial<NotebookCellTextModel>({ onDidChangeOutputs: Event.None })
		});
	}

	test('disposes the output metadata models with the cell', () => {
		const services = createModelServices(store.add(new DisposableStore()));
		const modelService = services.get(IModelService);
		const elementStore = store.add(new DisposableStore());
		let modelsAtWidgetDispose: number | undefined;
		let editorModel: unknown;
		let viewModelDisposed = false;
		const viewModel = toDisposable(() => viewModelDisposed = true);

		const element: ModifiedElement = Object.assign(Object.create(ModifiedElement.prototype), {
			_store: elementStore,
			_outputInfoContainer: document.createElement('div'),
			languageService: services.get(ILanguageService),
			modelService,
			notebookEditor: { getOverflowContainerDomNode: () => undefined, getLayoutInfo: () => undefined },
			cell: {
				original: createCell({ version: 1 }),
				modified: createCell({ version: 2 }),
				layoutInfo: { rawOutputHeight: 0 },
				layoutChange: () => { },
				getComputedCellContainerWidth: () => 100,
				checkIfOutputsModified: () => ({ reason: undefined, kind: OutputComparison.Metadata })
			},
			instantiationService: {
				createInstance: (ctor: unknown) => ctor === DiffEditorWidget
					? Object.assign(toDisposable(() => modelsAtWidgetDispose = modelService.getModels().length), {
						createViewModel: () => viewModel,
						setModel: (model: unknown) => editorModel = model,
						getContentHeight: () => 0,
						onDidContentSizeChange: Event.None
					})
					: Object.assign(toDisposable(() => { }), { render: () => { } })
			}
		});

		element._buildOutputRendererContainer();
		assert.deepStrictEqual(modelService.getModels().map(model => model.getValue()), ['{\n\t"version": 1\n}', '{\n\t"version": 2\n}']);

		elementStore.dispose();
		assert.deepStrictEqual(
			{ modelsAtWidgetDispose, usesViewModel: editorModel === viewModel, viewModelDisposed, models: modelService.getModels().length },
			{ modelsAtWidgetDispose: 2, usesViewModel: true, viewModelDisposed: true, models: 0 }
		);
	});
});
