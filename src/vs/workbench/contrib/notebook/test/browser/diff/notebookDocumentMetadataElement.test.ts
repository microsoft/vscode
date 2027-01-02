/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { IReference } from '../../../../../../base/common/lifecycle.js';
import { mock, upcastDeepPartial, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { DiffEditorWidget } from '../../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../../editor/common/services/resolverService.js';
import { ITextResourceConfigurationService } from '../../../../../../editor/common/services/textResourceConfiguration.js';
import { WorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NotebookDocumentMetadataElement } from '../../../browser/diff/diffComponents.js';
import { NotebookDocumentMetadataViewModel, PropertyFoldingState } from '../../../browser/diff/diffElementViewModel.js';
import { INotebookTextDiffEditor, NotebookDocumentDiffElementRenderTemplate } from '../../../browser/diff/notebookDiffEditorBrowser.js';

suite('NotebookDocumentMetadataElement', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('creates the diff once and updates its layout on every expand', async () => {
		let references = 0;
		let viewModels = 0;
		let listeners = 0;
		let layouts = 0;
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
			layout: () => { layouts++; },
			onDidContentSizeChange: () => {
				listeners++;
				return { dispose: () => listeners-- };
			},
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
			originalMetadata: { getHash: () => 'original' },
			modifiedMetadata: { getHash: () => 'original', onDidChange: Event.None, textBuffer: { getLineCount: () => 1 } },
			getSourceEditorViewState: () => null,
		});
		const createDiv = () => document.createElement('div');
		const templateData = upcastPartial<NotebookDocumentDiffElementRenderTemplate>({
			sourceEditor,
			toolbar: upcastPartial<WorkbenchToolBar>({ setActions: () => { } }),
			body: createDiv(), cellHeaderContainer: createDiv(), editorContainer: createDiv(),
			leftBorder: createDiv(), rightBorder: createDiv(), bottomBorder: createDiv(),
		});
		let render!: () => void;
		const instantiationService = upcastPartial<IInstantiationService>({
			createInstance: (_ctor: unknown, ...args: unknown[]) => {
				render = (args[3] as { updateInfoRendering: () => void }).updateInfoRendering;
				return { buildHeader: render, dispose: () => { } } as never;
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
		await timeout(0);
		const opened = { references, viewModels, listeners, layouts };

		viewModel.cellFoldingState = PropertyFoldingState.Collapsed;
		render();
		viewModel.cellFoldingState = PropertyFoldingState.Expanded;
		render();
		await timeout(0);
		const toggled = { references, viewModels, listeners, layouts };
		element.dispose();

		assert.deepStrictEqual({ opened, toggled, disposed: { references, viewModels, listeners } }, {
			opened: { references: 2, viewModels: 1, listeners: 1, layouts: 2 },
			toggled: { references: 2, viewModels: 1, listeners: 1, layouts: 3 },
			disposed: { references: 0, viewModels: 0, listeners: 0 },
		});
	});
});
