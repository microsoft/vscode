/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, IReference } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastDeepPartial, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { DiffEditorWidget } from '../../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../../editor/common/services/resolverService.js';
import { ITextResourceConfigurationService } from '../../../../../../editor/common/services/textResourceConfiguration.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NotebookDocumentMetadataElement } from '../../../browser/diff/diffComponents.js';
import { NotebookDocumentMetadataViewModel, PropertyFoldingState } from '../../../browser/diff/diffElementViewModel.js';
import { INotebookTextDiffEditor, NotebookDocumentDiffElementRenderTemplate } from '../../../browser/diff/notebookDiffEditorBrowser.js';

suite('NotebookDocumentMetadataElement', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function flushPromises(): Promise<void> {
		for (let i = 0; i < 10; i++) {
			await Promise.resolve();
		}
	}

	test('creates the diff once when the metadata is collapsed and expanded', async () => {
		let references = 0;
		let viewModels = 0;
		const textModelService = new class extends mock<ITextModelService>() {
			override async createModelReference(): Promise<IReference<IResolvedTextEditorModel>> {
				references++;
				return { object: upcastPartial<IResolvedTextEditorModel>({}), dispose: () => references-- };
			}
		};
		const codeEditor = { onDidChangeCursorSelection: Event.None, onDidScrollChange: Event.None };
		const sourceEditor = upcastDeepPartial<DiffEditorWidget>({
			getContentHeight: () => 20,
			updateOptions: () => { },
			layout: () => { },
			onDidContentSizeChange: Event.None,
			createViewModel: () => {
				viewModels++;
				return { waitForDiff: async () => { }, dispose: () => viewModels-- };
			},
			setModel: () => { },
			getModel: () => null,
			getOriginalEditor: () => codeEditor,
			getModifiedEditor: () => codeEditor,
		});
		const viewModel = upcastDeepPartial<NotebookDocumentMetadataViewModel>({
			cellFoldingState: PropertyFoldingState.Expanded,
			layoutInfo: { editorHeight: 20, totalHeight: 100 },
			onDidLayoutChange: Event.None,
			originalMetadata: { uri: URI.file('/original'), getHash: () => 'original' },
			modifiedMetadata: { uri: URI.file('/modified'), getHash: () => 'original', onDidChange: Event.None, textBuffer: { getLineCount: () => 1 } },
			getSourceEditorViewState: () => null,
		});
		const createDiv = () => document.createElement('div');
		const templateData = upcastDeepPartial<NotebookDocumentDiffElementRenderTemplate>({ toolbar: { setActions: () => { } } });
		Object.assign(templateData, {
			sourceEditor,
			body: createDiv(), diffEditorContainer: createDiv(), cellHeaderContainer: createDiv(), editorContainer: createDiv(), inputToolbarContainer: createDiv(),
			leftBorder: createDiv(), rightBorder: createDiv(), topBorder: createDiv(), bottomBorder: createDiv(),
		});
		let render!: () => void;
		const instantiationService = upcastPartial<IInstantiationService>({
			createInstance: (_ctor: unknown, ...args: unknown[]) => {
				render = (args[3] as { updateInfoRendering: () => void }).updateInfoRendering;
				return Object.assign(new class extends Disposable { }, { buildHeader: () => { } }) as never;
			}
		});
		const element = store.add(new NotebookDocumentMetadataElement(
			upcastDeepPartial<INotebookTextDiffEditor>({ getLayoutInfo: () => ({ width: 100, fontInfo: { lineHeight: 10 } }) }),
			viewModel,
			templateData,
			instantiationService,
			textModelService,
			new class extends mock<IMenuService>() { },
			store.add(new MockContextKeyService()),
			new class extends mock<ITextResourceConfigurationService>() { },
			new TestConfigurationService(),
		));
		await flushPromises();
		const opened = { references, viewModels };

		for (let i = 0; i < 2; i++) {
			viewModel.cellFoldingState = PropertyFoldingState.Collapsed;
			render();
			viewModel.cellFoldingState = PropertyFoldingState.Expanded;
			render();
			await flushPromises();
		}
		const toggled = { references, viewModels };
		element.dispose();

		assert.deepStrictEqual({ opened, toggled, disposed: { references, viewModels } }, {
			opened: { references: 2, viewModels: 1 },
			toggled: { references: 2, viewModels: 1 },
			disposed: { references: 0, viewModels: 0 },
		});
	});
});
