/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { DisposableStore, IReference } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IBulkEditResult, IBulkEditService } from '../../../../../../editor/browser/services/bulkEditService.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../../../editor/common/services/languageFeaturesService.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../../../editor/common/services/resolverService.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { Progress } from '../../../../../../platform/progress/common/progress.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { SaveReason } from '../../../../../common/editor.js';
import { IStoredFileWorkingCopy, IStoredFileWorkingCopyModel } from '../../../../../services/workingCopy/common/storedFileWorkingCopy.js';
import { TestWorkspaceTrustManagementService } from '../../../../../test/common/workbenchTestServices.js';
import { CodeActionOnSaveParticipant, CodeActionParticipantUtils } from '../../../browser/contrib/saveParticipants/saveParticipants.js';
import { IActiveNotebookEditorDelegate } from '../../../browser/notebookBrowser.js';
import { CellKind, NotebookSetting } from '../../../common/notebookCommon.js';
import { NotebookFileWorkingCopyModel } from '../../../common/notebookEditorModel.js';
import { INotebookLoggingService } from '../../../common/notebookLoggingService.js';
import { INotebookService } from '../../../common/notebookService.js';
import { setupInstantiationService, withTestNotebook } from '../testNotebookEditor.js';

suite('Notebook code actions on save', function () {

	let disposables: DisposableStore;
	let instantiationService: TestInstantiationService;
	let languageFeaturesService: LanguageFeaturesService;
	let requestedModels: string[];

	teardown(() => disposables.dispose());

	ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		requestedModels = [];
		disposables = new DisposableStore();
		instantiationService = setupInstantiationService(disposables);
		languageFeaturesService = new LanguageFeaturesService();
		instantiationService.set(ILanguageFeaturesService, languageFeaturesService);
		instantiationService.set(IBulkEditService, new class extends mock<IBulkEditService>() {
			override async apply(): Promise<IBulkEditResult> {
				return { ariaSummary: '', isApplied: true };
			}
		});
		instantiationService.set(ICommandService, new class extends mock<ICommandService>() { });
		instantiationService.set(ITelemetryService, NullTelemetryService);
		instantiationService.set(INotificationService, new TestNotificationService());
		instantiationService.set(IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() {
			override async playSignal() { }
		});
		instantiationService.set(IWorkspaceTrustManagementService, disposables.add(new TestWorkspaceTrustManagementService(true)));
	});

	/**
	 * Registers a Python code action provider for `kind` that records which text model it is asked about.
	 */
	function registerPythonProvider(kind: string) {
		disposables.add(languageFeaturesService.codeActionProvider.register('python', {
			providedCodeActionKinds: [kind],
			provideCodeActions(model: ITextModel) {
				requestedModels.push(model.uri.toString());
				return { actions: [{ title: 'Test Action', kind }], dispose() { } };
			}
		}));
	}

	/**
	 * Makes `ITextModelService` resolve each cell to a text model in the cell's language.
	 */
	function stubCellTextModels(editor: IActiveNotebookEditorDelegate, store: DisposableStore) {
		const models = new Map<string, ITextModel>();
		for (const cell of editor.textModel.cells) {
			models.set(cell.uri.toString(), store.add(createTextModel(cell.getValue(), cell.language, undefined, cell.uri)));
		}
		instantiationService.set(ITextModelService, new class extends mock<ITextModelService>() {
			override async createModelReference(uri: URI): Promise<IReference<IResolvedTextEditorModel>> {
				const textEditorModel = models.get(uri.toString())!;
				return { object: { textEditorModel } as IResolvedTextEditorModel, dispose() { } };
			}
		});
	}

	test('format code action runs on the first code cell when the first cell is markdown', async function () {
		await withTestNotebook([
			['# Title', 'markdown', CellKind.Markup, [], {}],
			['import sys', 'python', CellKind.Code, [], {}],
		], async (editor, _viewModel, store) => {
			stubCellTextModels(editor, store);
			registerPythonProvider('notebook.format');

			const result = await instantiationService.invokeFunction(CodeActionParticipantUtils.checkAndRunFormatCodeAction, editor.textModel, Progress.None, CancellationToken.None);

			assert.deepStrictEqual({ result, requestedModels }, { result: true, requestedModels: [editor.textModel.cells[1].uri.toString()] });
		}, instantiationService);
	});

	test('format code action is skipped when the notebook has no code cell', async function () {
		await withTestNotebook([
			['# Title', 'markdown', CellKind.Markup, [], {}],
		], async (editor, _viewModel, store) => {
			stubCellTextModels(editor, store);
			registerPythonProvider('notebook.format');

			const result = await instantiationService.invokeFunction(CodeActionParticipantUtils.checkAndRunFormatCodeAction, editor.textModel, Progress.None, CancellationToken.None);

			assert.deepStrictEqual({ result, requestedModels }, { result: false, requestedModels: [] });
		}, instantiationService);
	});

	test('notebook code actions on explicit save run on the first code cell when the first cell is markdown', async function () {
		await withTestNotebook([
			['# Title', 'markdown', CellKind.Markup, [], {}],
			['import sys', 'python', CellKind.Code, [], {}],
		], async (editor, _viewModel, store) => {
			stubCellTextModels(editor, store);
			registerPythonProvider('notebook.source.organizeImports');

			const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(NotebookSetting.codeActionsOnSave, { 'notebook.source.organizeImports': 'explicit' });

			const workingCopyModel = store.add(new NotebookFileWorkingCopyModel(
				editor.textModel,
				new class extends mock<INotebookService>() { },
				configurationService,
				NullTelemetryService,
				new class extends mock<INotebookLoggingService>() { }
			));
			const workingCopy = new class extends mock<IStoredFileWorkingCopy<IStoredFileWorkingCopyModel>>() {
				override readonly model = workingCopyModel;
			};

			const participant = instantiationService.createInstance(CodeActionOnSaveParticipant);
			await participant.participate(workingCopy, { reason: SaveReason.EXPLICIT }, Progress.None, CancellationToken.None);

			assert.deepStrictEqual(requestedModels, [editor.textModel.cells[1].uri.toString()]);
		}, instantiationService);
	});
});
