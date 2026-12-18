/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MainThreadDocumentsAndEditors } from '../../browser/mainThreadDocumentsAndEditors.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { ModelService } from '../../../../editor/common/services/modelService.js';
import { TestCodeEditorService } from '../../../../editor/test/browser/editorTestServices.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { IDocumentsAndEditorsDelta } from '../../common/extHost.protocol.js';
import { createTestCodeEditor, ITestCodeEditor } from '../../../../editor/test/browser/testCodeEditor.js';
import { mock } from '../../../../base/test/common/mock.js';
import { TestEditorService, TestEditorGroupsService, TestEnvironmentService, TestPathService } from '../../../test/browser/workbenchTestServices.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { IFileService, IFileSystemProviderCapabilitiesChangeEvent } from '../../../../platform/files/common/files.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { UndoRedoService } from '../../../../platform/undoRedo/common/undoRedoService.js';
import { TestDialogService } from '../../../../platform/dialogs/test/common/testDialogService.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { TestTextResourcePropertiesService, TestWorkingCopyFileService } from '../../../test/common/workbenchTestServices.js';
import { UriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { LanguageService } from '../../../../editor/common/services/languageService.js';
import { ILanguageConfigurationService } from '../../../../editor/common/languages/languageConfigurationRegistry.js';
import { TestLanguageConfigurationService } from '../../../../editor/test/common/modes/testLanguageConfigurationService.js';
import { IUndoRedoService } from '../../../../platform/undoRedo/common/undoRedo.js';
import { IQuickDiffModelService } from '../../../contrib/scm/browser/quickDiffModel.js';
import { ITextEditorDiffInformation } from '../../../../platform/editor/common/editor.js';
import { ITreeSitterLibraryService } from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { TestTreeSitterLibraryService } from '../../../../editor/test/common/services/testTreeSitterLibraryService.js';
import { URI } from '../../../../base/common/uri.js';

suite('MainThreadDocumentsAndEditors', () => {

	let disposables: DisposableStore;

	let modelService: ModelService;
	let codeEditorService: TestCodeEditorService;
	let textFileService: ITextFileService;
	let mainThreadDocumentsAndEditors: MainThreadDocumentsAndEditors;
	let propertyChanges: number;
	let readonlyByUri: Map<string, boolean>;
	let onDidChangeFilesConfigReadonly: Emitter<void>;
	let onDidChangeTextFileReadonly: Emitter<{ resource: URI }>;
	let onDidChangeFileSystemProviderCapabilities: Emitter<IFileSystemProviderCapabilitiesChangeEvent>;
	const deltas: IDocumentsAndEditorsDelta[] = [];
	const readonlyChanges: { uri: string; isReadonly: boolean }[] = [];

	function myCreateTestCodeEditor(model: ITextModel | undefined): ITestCodeEditor {
		return createTestCodeEditor(model, {
			hasTextFocus: false,
			serviceCollection: new ServiceCollection(
				[ICodeEditorService, codeEditorService]
			)
		});
	}

	setup(() => {
		disposables = new DisposableStore();

		deltas.length = 0;
		readonlyChanges.length = 0;
		propertyChanges = 0;
		readonlyByUri = new Map();
		onDidChangeFilesConfigReadonly = disposables.add(new Emitter<void>());
		onDidChangeTextFileReadonly = disposables.add(new Emitter<{ resource: URI }>());
		onDidChangeFileSystemProviderCapabilities = disposables.add(new Emitter<IFileSystemProviderCapabilitiesChangeEvent>());
		const configService = new TestConfigurationService();
		configService.setUserConfiguration('editor', { 'detectIndentation': false });
		const dialogService = new TestDialogService();
		const notificationService = new TestNotificationService();
		const undoRedoService = new UndoRedoService(dialogService, notificationService);
		const themeService = new TestThemeService();
		const instantiationService = new TestInstantiationService();
		instantiationService.set(ILanguageService, disposables.add(new LanguageService()));
		instantiationService.set(ILanguageConfigurationService, new TestLanguageConfigurationService());
		instantiationService.set(ITreeSitterLibraryService, new TestTreeSitterLibraryService());
		instantiationService.set(IUndoRedoService, undoRedoService);
		modelService = new ModelService(
			configService,
			new TestTextResourcePropertiesService(configService),
			undoRedoService,
			instantiationService
		);
		codeEditorService = new TestCodeEditorService(themeService);
		textFileService = new class extends mock<ITextFileService>() {
			override isDirty() { return false; }
			// eslint-disable-next-line local/code-no-any-casts
			override files = <any>{
				onDidSave: Event.None,
				onDidRevert: Event.None,
				onDidChangeDirty: Event.None,
				onDidChangeReadonly: onDidChangeTextFileReadonly.event,
				onDidChangeEncoding: Event.None,
				get: () => undefined
			};
			// eslint-disable-next-line local/code-no-any-casts
			override untitled = <any>{
				onDidChangeDirty: Event.None,
				onDidChangeEncoding: Event.None
			};
			override getEncoding() { return 'utf8'; }
		};
		const workbenchEditorService = disposables.add(new TestEditorService());
		const editorGroupService = new TestEditorGroupsService();

		const fileService = new class extends mock<IFileService>() {
			override onDidRunOperation = Event.None;
			override onDidChangeFileSystemProviderCapabilities = onDidChangeFileSystemProviderCapabilities.event;
			override onDidChangeFileSystemProviderRegistrations = Event.None;
		};
		const filesConfigurationService = new class extends mock<IFilesConfigurationService>() {
			override onDidChangeReadonly = onDidChangeFilesConfigReadonly.event;
			override isReadonly(resource: URI) { return readonlyByUri.get(resource.toString()) ?? false; }
		};

		mainThreadDocumentsAndEditors = disposables.add(new MainThreadDocumentsAndEditors(
			SingleProxyRPCProtocol({
				$acceptDocumentsAndEditorsDelta: (delta: IDocumentsAndEditorsDelta) => { deltas.push(delta); },
				$acceptReadonlyStateChanged: (uri: URI, isReadonly: boolean) => { readonlyChanges.push({ uri: URI.revive(uri).toString(), isReadonly }); },
				$acceptEditorDiffInformation: (id: string, diffInformation: ITextEditorDiffInformation | undefined) => { },
				$acceptEditorPropertiesChanged: () => { propertyChanges++; }
			}),
			modelService,
			textFileService,
			workbenchEditorService,
			codeEditorService,
			fileService,
			null!,
			editorGroupService,
			new class extends mock<IPaneCompositePartService>() implements IPaneCompositePartService {
				override onDidPaneCompositeOpen = Event.None;
				override onDidPaneCompositeClose = Event.None;
				override getActivePaneComposite() {
					return undefined;
				}
			},
			TestEnvironmentService,
			new TestWorkingCopyFileService(),
			new UriIdentityService(fileService),
			new class extends mock<IClipboardService>() {
				override readText() {
					return Promise.resolve('clipboard_contents');
				}
			},
			new TestPathService(),
			new TestConfigurationService(),
			new class extends mock<IQuickDiffModelService>() {
				override createQuickDiffModelReference() {
					return undefined;
				}
			},
			filesConfigurationService
		));
	});

	teardown(() => {
		disposables.dispose();
	});

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Model#add', () => {
		deltas.length = 0;

		disposables.add(modelService.createModel('farboo', null));

		assert.strictEqual(deltas.length, 1);
		const [delta] = deltas;

		assert.strictEqual(delta.addedDocuments!.length, 1);
		assert.strictEqual(delta.removedDocuments, undefined);
		assert.strictEqual(delta.addedEditors, undefined);
		assert.strictEqual(delta.removedEditors, undefined);
		assert.strictEqual(delta.newActiveEditor, undefined);
	});

	test('Model#remove', () => {
		disposables.add(modelService.createModel('farboo', null));
		const model = modelService.createModel('boofar', null);
		deltas.length = 0;

		model.dispose();

		assert.deepStrictEqual(deltas.map(delta => ({ ...delta, removedDocuments: delta.removedDocuments?.map(uri => URI.revive(uri).toString()) })), [
			{ removedDocuments: [model.uri.toString()] }
		]);
	});

	test('ignore huge model', function () {

		const oldLimit = TextModel._MODEL_SYNC_LIMIT;
		store.add(toDisposable(() => { TextModel._MODEL_SYNC_LIMIT = oldLimit; }));
		const largeModelString = 'abc'.repeat(1024);
		TextModel._MODEL_SYNC_LIMIT = largeModelString.length / 2;

		const model = modelService.createModel(largeModelString, null);
		disposables.add(model);
		assert.ok(model.isTooLargeForSyncing());

		assert.strictEqual(deltas.length, 1);
		const [delta] = deltas;
		assert.strictEqual(delta.newActiveEditor, null);
		assert.strictEqual(delta.addedDocuments, undefined);
		assert.strictEqual(delta.removedDocuments, undefined);
		assert.strictEqual(delta.addedEditors, undefined);
		assert.strictEqual(delta.removedEditors, undefined);
	});

	test('ignore huge model from editor', function () {

		const oldLimit = TextModel._MODEL_SYNC_LIMIT;
		store.add(toDisposable(() => { TextModel._MODEL_SYNC_LIMIT = oldLimit; }));
		const largeModelString = 'abc'.repeat(1024);
		TextModel._MODEL_SYNC_LIMIT = largeModelString.length / 2;

		const model = modelService.createModel(largeModelString, null);
		const editor = myCreateTestCodeEditor(model);

		assert.strictEqual(deltas.length, 1);
		deltas.length = 0;
		assert.strictEqual(deltas.length, 0);
		editor.dispose();
		model.dispose();
	});

	test('ignore simple widget model', function () {
		this.timeout(1000 * 60); // increase timeout for this one test

		const model = modelService.createModel('test', null, undefined, true);
		disposables.add(model);
		assert.ok(model.isForSimpleWidget);

		assert.strictEqual(deltas.length, 1);
		const [delta] = deltas;
		assert.strictEqual(delta.newActiveEditor, null);
		assert.strictEqual(delta.addedDocuments, undefined);
		assert.strictEqual(delta.removedDocuments, undefined);
		assert.strictEqual(delta.addedEditors, undefined);
		assert.strictEqual(delta.removedEditors, undefined);
	});

	test('ignore editor w/o model', () => {
		const editor = myCreateTestCodeEditor(undefined);
		assert.strictEqual(deltas.length, 1);
		const [delta] = deltas;
		assert.strictEqual(delta.newActiveEditor, null);
		assert.strictEqual(delta.addedDocuments, undefined);
		assert.strictEqual(delta.removedDocuments, undefined);
		assert.strictEqual(delta.addedEditors, undefined);
		assert.strictEqual(delta.removedEditors, undefined);

		editor.dispose();
	});

	test('editor with model', () => {
		deltas.length = 0;

		const model = modelService.createModel('farboo', null);
		const editor = myCreateTestCodeEditor(model);

		assert.strictEqual(deltas.length, 2);
		const [first, second] = deltas;
		assert.strictEqual(first.addedDocuments!.length, 1);
		assert.strictEqual(first.newActiveEditor, undefined);
		assert.strictEqual(first.removedDocuments, undefined);
		assert.strictEqual(first.addedEditors, undefined);
		assert.strictEqual(first.removedEditors, undefined);

		assert.strictEqual(second.addedEditors!.length, 1);
		assert.strictEqual(second.addedDocuments, undefined);
		assert.strictEqual(second.removedDocuments, undefined);
		assert.strictEqual(second.removedEditors, undefined);
		assert.strictEqual(second.newActiveEditor, undefined);

		editor.dispose();
		model.dispose();
	});

	test('fires expected add/remove events on editor lifecycle', () => {
		deltas.length = 0;

		const removedEditorEventsFromService: string[] = [];
		const removedViaEditorDispose: string[] = [];

		const model = modelService.createModel('farboo', null);
		const editor = myCreateTestCodeEditor(model);
		const editorId = `${editor.getId()},${model.id}`;

		disposables.add(codeEditorService.onCodeEditorRemove((editorToRemove) => {
			removedEditorEventsFromService.push(editorToRemove.getId());
		}));
		disposables.add(editor.onDidDispose(() => {
			removedViaEditorDispose.push(editor.getId());
		}));

		assert.strictEqual(deltas.length, 2);

		const addedDocumentDelta = deltas.find((delta) => delta.addedDocuments?.length === 1);
		assert.ok(addedDocumentDelta);
		assert.strictEqual(URI.revive(addedDocumentDelta.addedDocuments![0].uri).toString(), model.uri.toString());
		assert.strictEqual(addedDocumentDelta.addedEditors, undefined);
		assert.strictEqual(addedDocumentDelta.removedEditors, undefined);
		assert.strictEqual(addedDocumentDelta.removedDocuments, undefined);

		const addedEditorDelta = deltas.find((delta) => delta.addedEditors?.some((editorDto) => editorDto.id === editorId));
		assert.ok(addedEditorDelta);
		assert.strictEqual(mainThreadDocumentsAndEditors.getIdOfCodeEditor(editor), editorId);
		assert.strictEqual(addedEditorDelta.addedEditors?.length, 1);
		assert.strictEqual(addedEditorDelta.addedEditors![0].id, editorId);
		assert.strictEqual(URI.revive(addedEditorDelta.addedEditors![0].documentUri).toString(), model.uri.toString());

		editor.dispose();

		assert.deepStrictEqual(removedViaEditorDispose, [editor.getId()]);
		assert.deepStrictEqual(removedEditorEventsFromService, [editor.getId()]);
		const removedEditorDelta = deltas.find((delta) => delta.removedEditors?.includes(editorId));
		assert.ok(removedEditorDelta);
		assert.deepStrictEqual(removedEditorDelta.removedEditors, [editorId]);
		assert.strictEqual(removedEditorDelta.removedDocuments, undefined);

		assert.strictEqual(mainThreadDocumentsAndEditors.getIdOfCodeEditor(editor), undefined);
		assert.strictEqual(mainThreadDocumentsAndEditors.getEditor(editorId), undefined);

		model.dispose();

		const removedDocumentDelta = deltas.find((delta) => delta.removedDocuments?.some((uri) => URI.revive(uri).toString() === model.uri.toString()));
		assert.ok(removedDocumentDelta);
		assert.deepStrictEqual(removedDocumentDelta.removedDocuments?.map((uri) => URI.revive(uri).toString()), [model.uri.toString()]);
	});

	test('editor with dispos-ed/-ing model', () => {
		const model = modelService.createModel('farboo', null);
		const editor = myCreateTestCodeEditor(model);

		// ignore things until now
		deltas.length = 0;

		modelService.destroyModel(model.uri);
		assert.strictEqual(deltas.length, 1);
		const [first] = deltas;

		assert.strictEqual(first.newActiveEditor, undefined);
		assert.strictEqual(first.removedEditors!.length, 1);
		assert.strictEqual(first.removedDocuments!.length, 1);
		assert.strictEqual(first.addedDocuments, undefined);
		assert.strictEqual(first.addedEditors, undefined);

		editor.dispose();
		model.dispose();
	});

	test('dispose removes editor listeners', () => {
		const model = modelService.createModel('farboo', null);
		const editor = myCreateTestCodeEditor(model);
		const mainThreadTextEditor = mainThreadDocumentsAndEditors.getEditor(`${editor.getId()},${model.id}`);
		assert.ok(mainThreadTextEditor);

		let directPropertyChanges = 0;
		disposables.add(mainThreadTextEditor.onPropertiesChanged(() => directPropertyChanges++));
		const propertyChangesBeforeUpdate = propertyChanges;
		const directPropertyChangesBeforeUpdate = directPropertyChanges;
		editor.updateOptions({ lineNumbers: 'off' });
		assert.ok(propertyChanges > propertyChangesBeforeUpdate);
		assert.ok(directPropertyChanges > directPropertyChangesBeforeUpdate);
		const propertyChangesAfterUpdate = propertyChanges;
		const directPropertyChangesAfterUpdate = directPropertyChanges;

		mainThreadDocumentsAndEditors.dispose();
		editor.updateOptions({ lineNumbers: 'on' });
		assert.strictEqual(propertyChanges, propertyChangesAfterUpdate);
		assert.strictEqual(directPropertyChanges, directPropertyChangesAfterUpdate);

		editor.dispose();
		model.dispose();
	});

	test('propagates initial and dynamic document read-only state', () => {
		const uri = URI.file('/workspace/readonly.md');
		readonlyByUri.set(uri.toString(), true);
		deltas.length = 0;

		const model = modelService.createModel('# Read-only', null, uri);
		assert.strictEqual(deltas.length, 1);
		assert.strictEqual(deltas[0].addedDocuments?.[0].isReadonly, true);

		// FilesConfigurationService change (e.g., files.readonlyInclude / session toggle)
		readonlyByUri.set(uri.toString(), false);
		onDidChangeFilesConfigReadonly.fire();
		// Duplicate notification with unchanged value should not fire again
		onDidChangeFilesConfigReadonly.fire();

		// TextFileEditorModel readonly change
		readonlyByUri.set(uri.toString(), true);
		onDidChangeTextFileReadonly.fire({ resource: uri });

		// FileSystemProviderCapabilities change: unrelated scheme ignored, matching scheme updates
		readonlyByUri.set(uri.toString(), false);
		onDidChangeFileSystemProviderCapabilities.fire({ scheme: 'other', provider: {} as never });
		onDidChangeFileSystemProviderCapabilities.fire({ scheme: uri.scheme, provider: {} as never });

		// Untitled documents always report isReadonly: false
		const untitledUri = URI.from({ scheme: 'untitled', path: '/Untitled-1' });
		readonlyByUri.set(untitledUri.toString(), true);
		const untitledModel = modelService.createModel('', null, untitledUri);
		assert.strictEqual(deltas[deltas.length - 1].addedDocuments?.[0].isReadonly, false);

		// Disposed models stop firing read-only changes
		model.dispose();
		untitledModel.dispose();
		readonlyByUri.set(uri.toString(), true);
		onDidChangeFilesConfigReadonly.fire();
		onDidChangeFileSystemProviderCapabilities.fire({ scheme: uri.scheme, provider: {} as never });

		assert.deepStrictEqual(readonlyChanges, [
			{ uri: uri.toString(), isReadonly: false },
			{ uri: uri.toString(), isReadonly: true },
			{ uri: uri.toString(), isReadonly: false },
		]);
	});
});
