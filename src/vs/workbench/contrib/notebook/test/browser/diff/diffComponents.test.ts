/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { DiffEditorWidget } from '../../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { IDiffEditorModel } from '../../../../../../editor/common/editorCommon.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { createModelServices } from '../../../../../../editor/test/common/testTextModel.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ModifiedElement } from '../../../browser/diff/diffComponents.js';
import { DiffNestedCellViewModel } from '../../../browser/diff/diffNestedCellViewModel.js';
import { OutputComparison, SideBySideDiffElementViewModel } from '../../../browser/diff/diffElementViewModel.js';
import { INotebookTextDiffEditor } from '../../../browser/diff/notebookDiffEditorBrowser.js';
import { NotebookCellTextModel } from '../../../common/model/notebookCellTextModel.js';
import { ICellOutput } from '../../../common/notebookCommon.js';

suite('Notebook diff components', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type TestElement = IDisposable & {
		_store: DisposableStore;
		_outputInfoContainer: HTMLElement;
		cell: SideBySideDiffElementViewModel;
		notebookEditor: INotebookTextDiffEditor;
		instantiationService: Pick<IInstantiationService, 'createInstance'>;
		languageService: ILanguageService;
		modelService: IModelService;
		_buildOutputRendererContainer(): void;
	};

	function createCell(metadata: Record<string, unknown>): DiffNestedCellViewModel {
		const output = { outputId: 'output', outputs: [{ mime: 'text/plain', data: VSBuffer.fromString('same') }], metadata } as unknown as ICellOutput;
		return new class extends mock<DiffNestedCellViewModel>() {
			override get outputs() { return [output]; }
			override textModel = new class extends mock<NotebookCellTextModel>() {
				override onDidChangeOutputs = Event.None;
			};
		};
	}

	test('disposes the output metadata models with the cell', () => {
		const services = createModelServices(store.add(new DisposableStore()));
		const modelService = services.get(IModelService);
		let editorModel: IDiffEditorModel | undefined;

		const element = Object.create(ModifiedElement.prototype) as TestElement;
		element._store = store.add(new DisposableStore());
		element._outputInfoContainer = document.createElement('div');
		element.languageService = services.get(ILanguageService);
		element.modelService = modelService;
		element.notebookEditor = new class extends mock<INotebookTextDiffEditor>() {
			override getOverflowContainerDomNode() { return document.createElement('div'); }
			override getLayoutInfo() { return undefined!; }
		};
		element.cell = {
			original: createCell({ version: 1 }),
			modified: createCell({ version: 2 }),
			layoutInfo: { rawOutputHeight: 0 },
			layoutChange: () => { },
			getComputedCellContainerWidth: () => 100,
			checkIfOutputsModified: () => ({ reason: undefined, kind: OutputComparison.Metadata })
		} as unknown as SideBySideDiffElementViewModel;
		element.instantiationService = {
			createInstance: stub().callsFake(ctor => ctor === DiffEditorWidget
				? Object.assign(new class extends Disposable { }, {
					setModel: (model: IDiffEditorModel) => editorModel = model,
					getContentHeight: () => 0,
					onDidContentSizeChange: Event.None
				})
				: Object.assign(new class extends Disposable { }, { render() { } }))
		};

		element._buildOutputRendererContainer();

		const models: ITextModel[] = [editorModel!.original, editorModel!.modified];
		assert.deepStrictEqual(models.map(model => model.getValue()), ['{\n\t"version": 1\n}', '{\n\t"version": 2\n}']);
		assert.strictEqual(modelService.getModels().length, 2);

		element._store.dispose();
		assert.deepStrictEqual({ disposed: models.map(model => model.isDisposed()), models: modelService.getModels().length }, { disposed: [true, true], models: 0 });
	});
});
